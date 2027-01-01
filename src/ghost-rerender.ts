import {
  type GhostEssayTarget,
  type GhostRenderOptions,
  LIVE_STATUSES,
  ghostAdminApi,
  ghostBodySha256,
  ghostConfigFromEnv,
  lexicalMarkdownDocument,
  renderGhostBody,
  targetsOf,
} from "./ghost-publish.js";
import { ToolError } from "./queries.js";

/**
 * Rendering one Ghost post again from its IASP source, which the caller keeps (for a Concept Clusters
 * essay, Concept Clusters). This server keeps no source: the renderer is not where content lives.
 *
 * A re-render never overwrites work done in Ghost: the caller passes the fingerprint publish_to_ghost
 * returned (rendered_sha256), and a post whose body no longer matches it is left alone. A published post
 * is changed only when its words and links come out the same, so a re-render can't slip a change of
 * content past the person who published it; a change of content goes through unpublish, revise, publish.
 */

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
  // Markdown autolinks (<https://…>) before tags, which they look like.
  s = s.replace(/<((?:https?|mailto):[^\s<>]+)>/g, " $1 ");
  // A tag's link targets count, however quoted; the rest of it doesn't.
  s = s.replace(/<[^>]+>/g, (tag) =>
    ` ${[...tag.matchAll(/\b(?:href|src)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+))/gi)].map((m) => m[1] ?? m[2] ?? m[3]).join(" ")} `,
  );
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

export type RerenderOutcome = "updated" | "would update" | "unchanged" | "not in Ghost" | "edited in Ghost" | "text would change";

export interface RerenderResult {
  post_id: string;
  title?: string;
  status?: string;
  outcome: RerenderOutcome;
  /**
   * The body's fingerprint after this call: the new one when updated, else the one passed in. Absent for
   * "edited in Ghost": the hand-edited body is never offered as a baseline, so a later re-render can't
   * overwrite it by accident. Adopting a person's edit is the source keeper's call, made in the source.
   */
  rendered_sha256?: string;
  note?: string;
  difference?: { before: string; after: string };
}

export interface RerenderOptions extends GhostRenderOptions {
  postId: string;
  markdown: string;
  /** The rendered_sha256 publish_to_ghost (or an earlier re-render) returned for this post. */
  expectedSha256: string;
  /** Save the new render (default false: only report what would change). */
  apply?: boolean;
  env?: NodeJS.ProcessEnv;
  fetchImpl?: typeof fetch;
  rootDir?: string;
}

export async function rerenderGhostPost(options: RerenderOptions): Promise<RerenderResult> {
  const env = options.env ?? process.env;
  const { api, failure } = ghostAdminApi(ghostConfigFromEnv(env), options.fetchImpl ?? fetch);
  const id = options.postId;

  const found = await api(`/posts/${encodeURIComponent(id)}/?formats=lexical&fields=id,title,status,updated_at,lexical`);
  if (found.status === 404) return { post_id: id, outcome: "not in Ghost", note: "Ghost has no post with this id any more." };
  if (found.status !== 200) throw failure("post lookup", found);
  const post = found.body?.posts?.[0] as { id: string; title: string; status: string; updated_at: string; lexical?: string } | undefined;
  if (!post) throw new ToolError("Ghost answered without the post.");
  const base = { post_id: id, title: post.title, status: post.status };

  const current = markdownCard(post.lexical);
  if (current === null || ghostBodySha256(current) !== options.expectedSha256) {
    return {
      ...base,
      outcome: "edited in Ghost",
      note: "The post's body is not what was last saved from its source, so a person changed it in Ghost; it is left alone.",
    };
  }

  const { stage, bibliography, bibtexContent, csl, credit } = options;
  const { artifact } = await renderGhostBody({
    markdown: options.markdown,
    stage,
    bibliography,
    bibtexContent,
    csl,
    credit,
    env,
    rootDir: options.rootDir,
  });
  const next = artifact.content;
  if (next === current) return { ...base, outcome: "unchanged", rendered_sha256: options.expectedSha256 };

  if (LIVE_STATUSES.has(post.status)) {
    const difference = firstTextDifference(visibleText(current), visibleText(next));
    if (difference) {
      return {
        ...base,
        outcome: "text would change",
        rendered_sha256: options.expectedSha256,
        difference,
        note: "A re-render may change only how a published post looks. To change its words, a person unpublishes it, it is saved again, and the person publishes it again.",
      };
    }
  }

  if (options.apply !== true) return { ...base, outcome: "would update", rendered_sha256: options.expectedSha256 };
  const saved = await api(`/posts/${encodeURIComponent(id)}/`, {
    method: "PUT",
    body: { posts: [{ lexical: lexicalMarkdownDocument(next), updated_at: post.updated_at }] },
  });
  if (saved.status !== 200) throw failure("post update", saved);
  return { ...base, outcome: "updated", rendered_sha256: ghostBodySha256(next) };
}

export interface GhostPostSummary {
  id: string;
  title: string;
  slug: string;
  status: string;
  /** The public URL once published; Ghost's preview URL (/p/<uuid>/) before. */
  url: string;
  custom_excerpt: string | null;
  reading_time: number | null;
  tags: { name: string }[];
  /** What the tags say it was written for, so that whoever asks needn't know how a tag says it. */
  for: GhostEssayTarget[];
  updated_at: string;
  /** The fingerprint of the post's single Markdown card, comparable with rendered_sha256; null for any other body. */
  body_sha256: string | null;
}

/**
 * One Ghost post, as whoever keeps its source needs it: whether it is published, the details a link to it
 * shows, and its body's fingerprint (to tell whether it is still the body sent). Read-only.
 */
export async function getGhostPost(options: {
  postId: string;
  env?: NodeJS.ProcessEnv;
  fetchImpl?: typeof fetch;
}): Promise<GhostPostSummary | { post_id: string; outcome: "not in Ghost" }> {
  const env = options.env ?? process.env;
  const { api, failure } = ghostAdminApi(ghostConfigFromEnv(env), options.fetchImpl ?? fetch);
  const id = options.postId;
  const found = await api(`/posts/${encodeURIComponent(id)}/${WHOLE_POST}`);
  if (found.status === 404) return { post_id: id, outcome: "not in Ghost" };
  if (found.status !== 200) throw failure("post lookup", found);
  return postSummary(found.body?.posts?.[0]);
}

/** Asks for everything that `postSummary` reads. */
export const WHOLE_POST = "?formats=lexical&include=tags";

export function postSummary(found: object | undefined): GhostPostSummary {
  const post = found as Record<string, unknown> | undefined;
  if (!post) throw new ToolError("Ghost answered without the post.");
  const card = markdownCard(post.lexical as string | undefined);
  const minutes = Number(post.reading_time);
  const tags = Array.isArray(post.tags) ? (post.tags as { name?: unknown }[]).map((t) => ({ name: String(t.name ?? "") })) : [];
  return {
    id: String(post.id),
    title: String(post.title ?? ""),
    slug: String(post.slug ?? ""),
    status: String(post.status ?? ""),
    url: String(post.url ?? ""),
    custom_excerpt: typeof post.custom_excerpt === "string" ? post.custom_excerpt : null,
    reading_time: Number.isFinite(minutes) ? minutes : null,
    tags,
    for: targetsOf(tags),
    updated_at: String(post.updated_at ?? ""),
    body_sha256: card === null ? null : ghostBodySha256(card),
  };
}
