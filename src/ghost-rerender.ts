import { createHash } from "node:crypto";
import type { DB } from "./db.js";
import {
  type GhostRenderOptions,
  LIVE_STATUSES,
  ghostAdminApi,
  ghostConfigFromEnv,
  lexicalMarkdownDocument,
  renderGhostBody,
} from "./ghost-publish.js";
import { ToolError } from "./queries.js";

/**
 * Rendering Ghost posts again from their kept IASP source, after the renderer changes in a way the site
 * stylesheet can't carry (new markup, a different element).
 *
 * publish_to_ghost keeps each post's source (ghost_sources). A re-render never overwrites work done in
 * Ghost: a post whose Markdown card no longer matches what was last sent is skipped. A published post is
 * changed only when its words and links come out the same, so a re-render can't slip a change of content
 * past the person who published it; a change of content goes through unpublish, revise, publish.
 */

export interface GhostSource {
  postId: string;
  markdown: string;
  options: GhostRenderOptions;
  renderedSha256: string;
  savedAt: string;
}

export const sha256 = (text: string) => createHash("sha256").update(text).digest("hex");

export function saveGhostSource(db: DB, postId: string, markdown: string, options: GhostRenderOptions, rendered: string): void {
  const kept: GhostRenderOptions = {};
  if (options.stage) kept.stage = options.stage;
  if (options.bibliography) kept.bibliography = options.bibliography;
  if (options.bibtexContent) kept.bibtexContent = options.bibtexContent;
  if (options.csl) kept.csl = options.csl;
  db.prepare(
    `INSERT INTO ghost_sources (post_id, markdown, render_options, rendered_sha256, saved_at) VALUES (?, ?, ?, ?, ?)
     ON CONFLICT (post_id) DO UPDATE SET markdown = excluded.markdown, render_options = excluded.render_options,
       rendered_sha256 = excluded.rendered_sha256, saved_at = excluded.saved_at`,
  ).run(postId, markdown, JSON.stringify(kept), sha256(rendered), new Date().toISOString());
}

function rowToSource(row: { post_id: string; markdown: string; render_options: string; rendered_sha256: string; saved_at: string }): GhostSource {
  return {
    postId: row.post_id,
    markdown: row.markdown,
    options: JSON.parse(row.render_options) as GhostRenderOptions,
    renderedSha256: row.rendered_sha256,
    savedAt: row.saved_at,
  };
}

export function getGhostSource(db: DB, postId: string): GhostSource | undefined {
  const row = db.prepare("SELECT * FROM ghost_sources WHERE post_id = ?").get(postId) as Parameters<typeof rowToSource>[0] | undefined;
  return row ? rowToSource(row) : undefined;
}

export function listGhostSources(db: DB): GhostSource[] {
  return (db.prepare("SELECT * FROM ghost_sources ORDER BY saved_at").all() as Parameters<typeof rowToSource>[0][]).map(rowToSource);
}

function setRenderedSha(db: DB, postId: string, rendered: string): void {
  db.prepare("UPDATE ghost_sources SET rendered_sha256 = ? WHERE post_id = ?").run(sha256(rendered), postId);
}

/**
 * What a reader can read in a ghost render: its words and numbers, and the URLs it links to. Comments,
 * markup, attributes, punctuation, and anything marked aria-hidden (decorative glyphs) are left out, so
 * two renders that differ only in how they look give the same list.
 */
export function visibleText(markdown: string): string[] {
  let s = markdown.replace(/<!--[\s\S]*?-->/g, " ");
  // Decorative elements, with their content.
  for (let prev = ""; prev !== s; ) {
    prev = s;
    s = s.replace(/<(\w+)\b[^>]*\baria-hidden="true"[^>]*>[\s\S]*?<\/\1>/g, " ");
  }
  // A tag's link targets count; the rest of it doesn't.
  s = s.replace(/<[^>]+>/g, (tag) => ` ${[...tag.matchAll(/\b(?:href|src)="([^"]*)"/g)].map((m) => m[1]).join(" ")} `);
  // Markdown links and images: their text and their target.
  s = s.replace(/!?\[([^\]]*)\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g, " $1 $2 ");
  return s.match(/https?:\/\/[^\s<>"')\]]+|[\p{L}\p{N}]+/gu) ?? [];
}

/** The first place two token lists part, with a little of each side for a person to read. */
export function firstTextDifference(before: string[], after: string[]): { before: string; after: string } | null {
  const n = Math.min(before.length, after.length);
  let i = 0;
  while (i < n && before[i] === after[i]) i++;
  if (i === before.length && i === after.length) return null;
  const from = Math.max(0, i - 6);
  return { before: before.slice(from, i + 8).join(" "), after: after.slice(from, i + 8).join(" ") };
}

/** The Markdown of the post's single Markdown card, or null when the body is anything else. */
export function markdownCard(lexical: string | null | undefined): string | null {
  if (!lexical) return null;
  try {
    const children = JSON.parse(lexical)?.root?.children;
    if (!Array.isArray(children) || children.length !== 1 || children[0]?.type !== "markdown") return null;
    return typeof children[0].markdown === "string" ? children[0].markdown : null;
  } catch {
    return null;
  }
}

export type RerenderOutcome =
  | "updated"
  | "would update"
  | "unchanged"
  | "no source"
  | "not in Ghost"
  | "edited in Ghost"
  | "text would change";

export interface RerenderResult {
  post_id: string;
  title?: string;
  status?: string;
  outcome: RerenderOutcome;
  note?: string;
  difference?: { before: string; after: string };
}

export interface RerenderOptions {
  db: DB;
  /** The posts to render again; omitted, every post with a kept source. */
  postIds?: string[];
  /** Save the new renders (default false: only report what would change). */
  apply?: boolean;
  env?: NodeJS.ProcessEnv;
  fetchImpl?: typeof fetch;
  rootDir?: string;
}

export async function rerenderGhostPosts(options: RerenderOptions) {
  const env = options.env ?? process.env;
  const config = ghostConfigFromEnv(env);
  const { api, failure } = ghostAdminApi(config, options.fetchImpl ?? fetch);
  const apply = options.apply === true;

  const ids = options.postIds?.length ? [...new Set(options.postIds)] : listGhostSources(options.db).map((s) => s.postId);
  const results: RerenderResult[] = [];
  for (const id of ids) {
    const source = getGhostSource(options.db, id);
    if (!source) {
      results.push({
        post_id: id,
        outcome: "no source",
        note: "No IASP source is kept for this post: it was saved before sources were kept, or not by publish_to_ghost.",
      });
      continue;
    }
    const found = await api(`/posts/${encodeURIComponent(id)}/?formats=lexical&fields=id,title,status,updated_at,lexical`);
    if (found.status === 404) {
      results.push({ post_id: id, outcome: "not in Ghost", note: "Ghost has no post with this id any more; its kept source stays." });
      continue;
    }
    if (found.status !== 200) throw failure("post lookup", found);
    const post = found.body?.posts?.[0] as { id: string; title: string; status: string; updated_at: string; lexical?: string } | undefined;
    if (!post) throw new ToolError("Ghost answered without the post.");
    const base = { post_id: id, title: post.title, status: post.status };

    const current = markdownCard(post.lexical);
    if (current === null || sha256(current) !== source.renderedSha256) {
      results.push({
        ...base,
        outcome: "edited in Ghost",
        note: "The post's body is no longer what publish_to_ghost last saved, so a person changed it in Ghost; it is left alone.",
      });
      continue;
    }

    const { artifact } = await renderGhostBody({ markdown: source.markdown, ...source.options, env, rootDir: options.rootDir });
    const next = artifact.content;
    if (next === current) {
      results.push({ ...base, outcome: "unchanged" });
      continue;
    }

    if (LIVE_STATUSES.has(post.status)) {
      const difference = firstTextDifference(visibleText(current), visibleText(next));
      if (difference) {
        results.push({
          ...base,
          outcome: "text would change",
          difference,
          note: "A re-render may change only how a published post looks. To change its words, a person unpublishes it, it is saved again with publish_to_ghost, and the person publishes it again.",
        });
        continue;
      }
    }

    if (!apply) {
      results.push({ ...base, outcome: "would update" });
      continue;
    }
    const saved = await api(`/posts/${encodeURIComponent(id)}/`, {
      method: "PUT",
      body: { posts: [{ lexical: lexicalMarkdownDocument(next), updated_at: post.updated_at }] },
    });
    if (saved.status !== 200) throw failure("post update", saved);
    setRenderedSha(options.db, id, next);
    results.push({ ...base, outcome: "updated" });
  }

  const counts: Partial<Record<RerenderOutcome, number>> = {};
  for (const r of results) counts[r.outcome] = (counts[r.outcome] ?? 0) + 1;
  return {
    applied: apply,
    counts,
    posts: results,
    ...(apply || !counts["would update"] ? {} : { next: "Nothing was saved. Call again with apply: true to save the posts marked 'would update'." }),
  };
}
