import { createHash, createHmac } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { type DocumentCredit, readFrontMatter } from "./ai-credit.js";
import { ghostCsl } from "./csl.js";
import { PROJECT_ROOT } from "./db.js";
import { firstPersonWarning } from "./first-person.js";
import { ToolError } from "./queries.js";
import { GHOST_STYLESHEET_PATH, ghostStylesheetSnippet } from "./ghost-stylesheet.js";
import { type RenderDocumentOptions, renderDocument } from "./render.js";

/**
 * Publishing a rendered article to Ghost through its Admin API.
 *
 * The `ghost` render (the same Markdown a person would paste into Ghost's Markdown card) goes into a post
 * whose Lexical document holds exactly one Markdown card, so Ghost renders it the way a manual paste does.
 * Its IASP blocks carry classes, styled by the site stylesheet the site header loads (checkGhostStylesheet). Ghost makes the slug from the title. A draft is updated by its post id (returned by the first save), else
 * found by its target tag or its title's slug. A published post is never changed from here: that is ghost-live.ts.
 */

/** Ghost's limit on a post's custom excerpt. */
export const GHOST_EXCERPT_MAX = 300;

export interface GhostConfig {
  /** The site's public address without a trailing slash, e.g. https://lesson.example.org; post and editor links are built from it. */
  adminUrl: string;
  /** Where Admin API calls go: GHOST_API_URL, else adminUrl. */
  apiUrl: string;
  /** Headers every Admin API call needs at apiUrl. */
  apiHeaders: Record<string, string>;
  /** Admin API key from a Custom Integration: `<id>:<hex secret>`. */
  key: string;
}

/**
 * GHOST_ADMIN_URL and GHOST_ADMIN_API_KEY, or a ToolError naming what is missing. GHOST_API_URL (blank is
 * unset) sends the API calls straight to Ghost when a login such as Cloudflare Access covers the public address.
 */
export function ghostConfigFromEnv(env: NodeJS.ProcessEnv): GhostConfig {
  const adminUrl = env.GHOST_ADMIN_URL?.trim().replace(/\/+$/, "");
  const directUrl = env.GHOST_API_URL?.trim().replace(/\/+$/, "");
  const key = env.GHOST_ADMIN_API_KEY?.trim();
  const missing = [!adminUrl && "GHOST_ADMIN_URL", !key && "GHOST_ADMIN_API_KEY"].filter(Boolean);
  if (missing.length) {
    throw new ToolError(`Ghost publishing is not configured on this server: set ${missing.join(" and ")} (from a Ghost Custom Integration).`);
  }
  if (!/^[0-9a-f]+:[0-9a-f]+$/i.test(key!)) {
    throw new ToolError("GHOST_ADMIN_API_KEY must be the Admin API key in the form <id>:<secret> (hex), not the Content API key.");
  }
  return {
    adminUrl: adminUrl!,
    apiUrl: directUrl || adminUrl!,
    // Reached without its HTTPS proxy, Ghost redirects to its public address unless told the request was HTTPS.
    apiHeaders: directUrl ? { "X-Forwarded-Proto": "https" } : {},
    key: key!,
  };
}

export type GhostStylesheetStatus = "linked" | "not linked" | `unchecked: ${string}`;

/**
 * Whether the site header loads the IASP stylesheet, which the ghost render's classes rely on. Read only:
 * API keys can't write site settings, so a missing link is for a person to add (ghostStylesheetSnippet).
 * Never throws. Its time limit is short because saves wait for it, and a draft is saved whatever it finds.
 */
export async function checkGhostStylesheet(config: GhostConfig, fetchImpl: typeof fetch = fetch, timeoutMs = 10_000): Promise<GhostStylesheetStatus> {
  try {
    const res = await fetchImpl(`${config.apiUrl}/ghost/api/admin/settings/`, {
      redirect: "manual",
      signal: AbortSignal.timeout(timeoutMs),
      headers: { ...config.apiHeaders, Authorization: `Ghost ${ghostAdminToken(config.key)}`, "Accept-Version": "v6.0" },
    });
    if (res.status !== 200) return `unchecked: reading Ghost settings answered HTTP ${res.status}`;
    const json = (await res.json()) as { settings?: { key: string; value: unknown }[] };
    const head = json.settings?.find((s) => s.key === "codeinjection_head")?.value;
    return typeof head === "string" && head.includes(GHOST_STYLESHEET_PATH) ? "linked" : "not linked";
  } catch (error) {
    if ((error as Error | null)?.name === "TimeoutError") return `unchecked: Ghost didn't answer within ${timeoutMs / 1000} seconds`;
    return `unchecked: ${error instanceof Error ? error.message : String(error)}`;
  }
}

/** A short-lived Admin API token (HS256 JWT, audience `/admin/`), signed with the key's hex secret. */
export function ghostAdminToken(key: string, nowSeconds = Math.floor(Date.now() / 1000)): string {
  const [id, secret] = key.split(":");
  const part = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64url");
  const unsigned = `${part({ alg: "HS256", kid: id, typ: "JWT" })}.${part({ iat: nowSeconds, exp: nowSeconds + 300, aud: "/admin/" })}`;
  const signature = createHmac("sha256", Buffer.from(secret, "hex")).update(unsigned).digest("base64url");
  return `${unsigned}.${signature}`;
}

/** A Lexical document with one Markdown card holding `markdown`. */
export function lexicalMarkdownDocument(markdown: string): string {
  return JSON.stringify({
    root: {
      children: [{ type: "markdown", version: 1, markdown }],
      direction: null,
      format: "",
      indent: 0,
      type: "root",
      version: 1,
    },
  });
}

export function slugify(text: string): string {
  return text
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

/** The text of the first `# Heading` before any other content (blank lines and HTML comments may precede it). */
export function leadingTitleH1(markdown: string): string | undefined {
  const body = markdown.replace(/^---\r?\n[\s\S]*?\r?\n(?:---|\.\.\.)\s*(?:\r?\n|$)/, "");
  for (const line of body.split(/\r?\n/)) {
    const t = line.trim();
    if (!t || /^<!--.*-->$/.test(t)) continue;
    const m = /^#[ \t]+(.+?)[ \t#]*$/.exec(t);
    return m ? m[1].trim() : undefined;
  }
  return undefined;
}

function stringList(value: unknown): string[] {
  if (typeof value === "string") return value.split(",").map((s) => s.trim()).filter(Boolean);
  if (Array.isArray(value)) return value.filter((v): v is string => typeof v === "string").map((s) => s.trim()).filter(Boolean);
  return [];
}

function firstString(...values: unknown[]): string | undefined {
  for (const v of values) if (typeof v === "string" && v.trim()) return v.trim();
  return undefined;
}

/**
 * Title, excerpt, and tags for the post: explicit options, then front matter, then the leading H1.
 * `slug` is the title's slug as this module makes it, used only to find an existing draft by its
 * title (empty when the title has no Latin letters or digits). Ghost makes the post's real slug.
 */
export function ghostPostDetails(
  markdown: string,
  options: { title?: string; excerpt?: string; tags?: string[] } = {},
): { title: string; slug: string; excerpt?: string; tags: string[]; setTags: boolean; warnings: string[] } {
  const { data, error } = readFrontMatter(markdown);
  const warnings: string[] = error ? [error] : [];
  const title = firstString(options.title, data.title, leadingTitleH1(markdown));
  if (!title) {
    throw new ToolError("The article has no title: add front-matter `title`, a leading `# Title` heading, or pass title.");
  }
  const slug = slugify(title);
  let excerpt = firstString(options.excerpt, data.summary, data.description, data.excerpt);
  if (excerpt && excerpt.length > GHOST_EXCERPT_MAX) {
    warnings.push(`The excerpt is ${excerpt.length} characters; Ghost allows ${GHOST_EXCERPT_MAX}, so it was cut.`);
    excerpt = `${excerpt.slice(0, GHOST_EXCERPT_MAX - 1).trimEnd()}…`;
  }
  // Explicit tags (even an empty list, which clears them) win over front matter.
  const tags = [...new Set(options.tags !== undefined ? options.tags.map((t) => t.trim()).filter(Boolean) : stringList(data.tags))];
  // Send tags when the caller gave them or the front matter has some; otherwise leave Ghost's alone.
  const setTags = options.tags !== undefined || tags.length > 0;
  return { title, slug, ...(excerpt ? { excerpt } : {}), tags, setTags, warnings };
}

export interface GhostPost {
  id: string;
  uuid: string;
  slug: string;
  title: string;
  status: string;
  url: string;
  updated_at: string;
  custom_excerpt?: string | null;
  reading_time?: number;
  tags?: { name: string }[];
}

type GhostApiBody = { posts?: GhostPost[]; errors?: { message?: string; context?: string }[] } | undefined;
export type GhostApiResult = { status: number; body: GhostApiBody; text: string };

/** Saves wait for one another, so one that Ghost never answers must end. */
const GHOST_TIMEOUT_MS = 30_000;

/** Admin API calls with a fresh token each time, and a ToolError that says what failed and why. */
export function ghostAdminApi(config: GhostConfig, doFetch: typeof fetch, timeoutMs = GHOST_TIMEOUT_MS) {
  async function api(path: string, init: { method?: string; body?: unknown } = {}) {
    try {
      return await ask(path, init);
    } catch (error) {
      if ((error as Error | null)?.name !== "TimeoutError") throw error;
      throw new ToolError(`Ghost didn't answer within ${timeoutMs / 1000} seconds.${init.body ? " The post may or may not have been saved: look in Ghost before trying again." : ""}`);
    }
  }
  async function ask(path: string, init: { method?: string; body?: unknown }) {
    const res = await doFetch(`${config.apiUrl}/ghost/api/admin${path}`, {
      method: init.method ?? "GET",
      redirect: "manual",
      signal: AbortSignal.timeout(timeoutMs),
      headers: {
        ...config.apiHeaders,
        Authorization: `Ghost ${ghostAdminToken(config.key)}`,
        "Accept-Version": "v6.0",
        ...(init.body ? { "Content-Type": "application/json" } : {}),
      },
      ...(init.body ? { body: JSON.stringify(init.body) } : {}),
    });
    const text = await res.text();
    let body: unknown;
    try {
      body = JSON.parse(text);
    } catch {
      body = undefined;
    }
    return { status: res.status, body: body as GhostApiBody, text } as GhostApiResult;
  }
  const failure = (what: string, r: { status: number; body?: { errors?: { message?: string; context?: string }[] }; text: string }) => {
    const e = r.body?.errors?.[0];
    const reason = e ? [e.message, e.context].filter(Boolean).join(": ") : r.text.slice(0, 200).trim() || "no response body";
    const hint =
      r.status >= 300 && r.status < 400
        ? " (a redirect: is something such as Cloudflare Access in front of /ghost/api/admin? GHOST_API_URL can name an address that reaches Ghost directly)"
        : r.status === 401 || r.status === 403
          ? " (check GHOST_ADMIN_API_KEY)"
          : "";
    return new ToolError(`Ghost ${what} failed with HTTP ${r.status}${hint}: ${reason}`);
  };
  return { api, failure };
}

/** What an essay is written for: a Concept Clusters catalogue, or a puzzle's extended lesson. */
export interface GhostEssayTarget {
  kind: "catalogue" | "puzzle";
  id: string;
}

const TARGET_ID = /^[a-z0-9][a-z0-9-]*$/;

/**
 * The Ghost internal tag that names the target. Concept Clusters' /hooks/ghost
 * reads it when a person publishes the post, and links the essay as that
 * catalogue's article or that puzzle's learningIntroduction.article.
 */
export function targetTag(target: GhostEssayTarget): string {
  if (!TARGET_ID.test(target.id)) {
    throw new ToolError(`'for.id' must be a Concept Clusters ${target.kind} id (lowercase letters, digits, hyphens): ${target.id}`);
  }
  return `#cc-${target.kind}-${target.id}`;
}

/** What a post's tags say it was written for: `targetTag`, read back. */
export const targetsOf = (tags: { name: string }[]): GhostEssayTarget[] =>
  tags.flatMap(({ name }) => {
    const [, kind, id] = /^#cc-(catalogue|puzzle)-([a-z0-9][a-z0-9-]*)$/.exec(name.trim().toLowerCase()) ?? [];
    return id ? [{ kind: kind as GhostEssayTarget["kind"], id }] : [];
  });

// Statuses at which the post is (or will be) live: an agent may not change those.
export const LIVE_STATUSES = new Set(["published", "scheduled", "sent"]);

export interface PublishToGhostOptions
  extends Pick<RenderDocumentOptions, "source" | "markdown" | "stage" | "bibliography" | "bibtexContent" | "csl" | "credit" | "rootDir"> {
  title?: string;
  /** The draft to update, as returned by an earlier save; without it a draft is found by its title's slug. */
  postId?: string;
  /** Only ever make a new post: an existing one for this target or title is left alone, and named in the refusal. */
  createOnly?: boolean;
  excerpt?: string;
  tags?: string[];
  /** The catalogue or puzzle the essay is for; adds its #cc-… internal tag to the tags the post gets anyway. */
  for?: GhostEssayTarget;
  /** What the essay was for before. Those tags come off the post, or publishing it would link it there as well. */
  notFor?: GhostEssayTarget[];
  env?: NodeJS.ProcessEnv;
  fetchImpl?: typeof fetch;
}

/** The fingerprint of a post body (the Markdown card's content) as sent to Ghost. */
export const ghostBodySha256 = (markdown: string) => createHash("sha256").update(markdown).digest("hex");

/** The render options a post's source is kept with, to render it again the same way. */
export interface GhostRenderOptions {
  stage?: "final" | "draft";
  bibliography?: string;
  bibtexContent?: string;
  csl?: string;
  credit?: DocumentCredit;
}

/** The ghost render of an article: the Markdown card's content, with the render's report. */
export async function renderGhostBody(
  options: GhostRenderOptions & { source?: string; markdown?: string; rootDir?: string; env?: NodeJS.ProcessEnv },
) {
  const env = options.env ?? process.env;
  // Only the content is wanted. In the render folder, anyone on the network could read the last draft at /renders/.
  const outputDir = mkdtempSync(join(tmpdir(), "iasp-ghost-"));
  const rendered = await renderDocument({
    source: options.source,
    markdown: options.markdown,
    stage: options.stage,
    bibliography: options.bibliography,
    bibtexContent: options.bibtexContent,
    // Essays cite in footnotes unless the caller (or IASP_GHOST_CSL) names another style.
    csl: ghostCsl(options.csl, env),
    credit: options.credit,
    rootDir: options.rootDir,
    env,
    formats: ["ghost"],
    returnContent: true,
    outputDir,
  }).finally(() => rmSync(outputDir, { recursive: true, force: true }));
  const artifact = rendered.artifacts.find((a) => a.format === "ghost");
  if (!artifact?.content) throw new ToolError("The ghost render produced no content.");
  return { rendered, artifact: artifact as typeof artifact & { content: string } };
}

/**
 * One save at a time looks for its post and writes it. Two at once for a new essay would each find none, and make two.
 * This is the only process that writes drafts for the site; Ghost itself has no way to say "only if there is none".
 */
let lastSave: Promise<unknown> = Promise.resolve();
export function inTurn<T>(save: () => Promise<T>): Promise<T> {
  const mine = lastSave.then(save);
  lastSave = mine.catch(() => {}); // the next one goes on after a failure
  return mine;
}

/** What a save writes besides the body, given what the post has now. Ghost keeps what isn't given. */
export function ghostPostFields(
  details: Pick<ReturnType<typeof ghostPostDetails>, "title" | "excerpt" | "tags" | "setTags">,
  target: string | null,
  notFor: GhostEssayTarget[] | undefined,
  existing: Pick<GhostPost, "tags"> | undefined,
): { title: string; custom_excerpt?: string; tags?: { name: string }[] } {
  // Tags: the article's (or the existing post's), plus the target's internal tag, less those of former targets. Any
  // other target's tag stays: a person may have added it, as one essay can be for several.
  let tagNames: string[] | null = details.setTags ? [...details.tags] : null;
  const has = () => tagNames ?? (existing?.tags ?? []).map((t) => t.name);
  // Not checked like 'for': an id that could never be a tag has none to take off.
  const former = new Set((notFor ?? []).map(({ kind, id }) => `#cc-${kind}-${id}`.toLowerCase()));
  const kept = has().filter((name) => !former.has(name.toLowerCase()));
  if (kept.length < has().length) tagNames = kept;
  if (target) tagNames = has().some((name) => name.toLowerCase() === target) ? has() : [...has(), target];
  return {
    title: details.title,
    // Only when the article has one, so an excerpt written in Ghost's editor survives a re-publish.
    ...(details.excerpt ? { custom_excerpt: details.excerpt } : {}),
    ...(tagNames ? { tags: tagNames.map((name) => ({ name })) } : {}),
  };
}

export async function publishToGhost(options: PublishToGhostOptions) {
  if (options.createOnly && options.postId !== undefined) throw new ToolError("Pass 'post_id' to revise a post, or 'create_only' to make a new one, not both.");
  const env = options.env ?? process.env;
  const config = ghostConfigFromEnv(env);
  const doFetch = options.fetchImpl ?? fetch;

  const { rendered, artifact } = await renderGhostBody({ ...options, env });
  return inTurn(() => saveDraft(options, env, config, doFetch, rendered, artifact));
}

async function saveDraft(
  options: PublishToGhostOptions,
  env: NodeJS.ProcessEnv,
  config: ReturnType<typeof ghostConfigFromEnv>,
  doFetch: typeof fetch,
  rendered: Awaited<ReturnType<typeof renderGhostBody>>["rendered"],
  artifact: Awaited<ReturnType<typeof renderGhostBody>>["artifact"],
) {
  // `source` in the render result is relative to the root, whatever the caller passed ("demo", a path, ...).
  const rawMarkdown = options.markdown ?? readFileSync(resolve(options.rootDir ?? PROJECT_ROOT, rendered.source), "utf8");
  const details = ghostPostDetails(rawMarkdown, options);

  const { api, failure } = ghostAdminApi(config, doFetch);

  const target = options.for ? targetTag(options.for) : null;
  const fields = "?formats=html&include=tags&fields=id,uuid,slug,title,status,url,updated_at,custom_excerpt,reading_time";
  let existing: GhostPost | undefined;
  if (options.postId) {
    const found = await api(`/posts/${encodeURIComponent(options.postId)}/${fields}`);
    if (found.status === 404) throw new ToolError(`Ghost has no post with id '${options.postId}'; leave post_id out to create a new draft.`);
    if (found.status !== 200) throw failure("post lookup", found);
    existing = found.body?.posts?.[0];
  } else if (target) {
    // The essay already written for this target, found by its tag: how an agent in a later
    // conversation, with no post id, revises it even under a new title.
    const tagSlug = `hash-${target.slice(1)}`;
    const found = await api(`/posts/${fields}&limit=all&filter=${encodeURIComponent(`tag:${tagSlug}`)}`);
    if (found.status !== 200) throw failure("post lookup", found);
    const tagged = found.body?.posts ?? [];
    const drafts = tagged.filter((p) => !LIVE_STATUSES.has(p.status));
    if (drafts.length > 1 && !options.createOnly) {
      throw new ToolError(
        `Several Ghost drafts are tagged ${target} (${drafts.map((p) => `'${p.title}' id ${p.id}`).join(", ")}); pass the one to revise as post_id.`,
      );
    }
    existing = drafts[0] ?? tagged[0];
  }
  if (!existing && !options.postId && details.slug) {
    const found = await api(`/posts/slug/${encodeURIComponent(details.slug)}/${fields}`);
    if (found.status !== 200 && found.status !== 404) throw failure("post lookup", found);
    existing = found.status === 200 ? found.body?.posts?.[0] : undefined;
  }
  if (existing && options.createOnly) {
    const { id, title, status } = existing;
    throw new ToolError(
      `Ghost already has a post ${target && existing.tags?.some((t) => t.name.toLowerCase() === target) ? `tagged ${target}` : "with this title's address"}: '${title}' (${status}, id ${id}). ` +
        "Nothing was changed. It may belong to someone else's source: check it in Ghost before revising it by its id.",
    );
  }
  // Publishing is a person's step in Ghost; an agent never changes a live essay.
  if (existing && LIVE_STATUSES.has(existing.status)) {
    throw new ToolError(
      `The Ghost post '${existing.slug}' is ${existing.status}, and publish_to_ghost only writes drafts. ` +
        `To correct it, ask a person to unpublish it in Ghost (its Concept Clusters link is removed until it is published again), ` +
        `then call again: the unpublished draft is revised, keeping its URL, for the person to review and publish.`,
    );
  }
  const firstPerson = firstPersonWarning(rawMarkdown, {
    ...options,
    title: details.title,
    excerpt: details.excerpt,
    keptExcerpt: details.excerpt ? null : existing?.custom_excerpt,
  });
  // The render's classes need the site stylesheet; without it the draft is unstyled, not unsaved.
  const stylesheet = await checkGhostStylesheet(config, doFetch);

  // No slug is sent: Ghost makes it from the title, and on a retitled draft makes a new one unless a
  // person customised it or the post has ever been published (core/server/models/post.js). So the URL
  // always names the essay, any script works, and a published essay keeps its URL.
  const written = ghostPostFields(details, target, options.notFor, existing);
  const post: Record<string, unknown> = {
    ...written,
    lexical: lexicalMarkdownDocument(artifact.content),
  };
  let saved;
  if (existing) {
    post.updated_at = existing.updated_at;
    saved = await api(`/posts/${existing.id}/`, { method: "PUT", body: { posts: [post] } });
    if (saved.status !== 200) throw failure("post update", saved);
  } else {
    post.status = "draft";
    saved = await api(`/posts/`, { method: "POST", body: { posts: [post] } });
    if (saved.status !== 201) throw failure("post creation", saved);
  }
  const p = saved.body?.posts?.[0];
  if (!p) throw new ToolError("Ghost answered without the saved post.");

  const publicUrl = `${config.adminUrl}/${p.slug}/`;
  return {
    action: existing ? "updated" : "created",
    id: p.id,
    slug: p.slug,
    title: p.title,
    status: p.status,
    editor_url: `${config.adminUrl}/ghost/#/editor/post/${p.id}`,
    preview_url: p.url,
    url_when_published: publicUrl,
    ...(options.for ? { for: { ...options.for, tag: target } } : {}),
    next: options.for
      ? `This is a draft. A person reviews it at preview_url and publishes it in Ghost; publishing links it as the ${options.for.kind === "catalogue" ? `article of catalogue '${options.for.id}'` : `extended lesson (learningIntroduction.article) of puzzle '${options.for.id}'`} in Concept Clusters automatically. Don't set that article yourself.`
      : "This is a draft. A person reviews it at preview_url and publishes it in Ghost.",
    ...(written.tags ? { tags: written.tags.map((t) => t.name) } : {}),
    // What was sent, for whoever keeps the source: rerender_ghost_post tells their own body from an edit in Ghost by it.
    rendered_sha256: ghostBodySha256(artifact.content),
    stylesheet,
    warnings: [
      ...details.warnings,
      ...artifact.warnings,
      ...(firstPerson ? [firstPerson] : []),
      ...(stylesheet === "not linked"
        ? [
            `The site header doesn't load the IASP stylesheet, so IASP blocks show unstyled. A person adds this once in Ghost's Settings > Code injection > Site header: ${ghostStylesheetSnippet()}`,
          ]
        : []),
    ],
    provenance: rendered.provenance,
    ai_disclosure: rendered.ai_disclosure,
  };
}
