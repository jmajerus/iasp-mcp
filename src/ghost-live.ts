import {
  type GhostEssayTarget,
  type GhostRenderOptions,
  ghostAdminApi,
  ghostBodySha256,
  ghostConfigFromEnv,
  ghostPostDetails,
  ghostPostFields,
  inTurn,
  lexicalMarkdownDocument,
  renderGhostBody,
  targetTag,
} from "./ghost-publish.js";
import { firstPersonWarning } from "./first-person.js";
import { WHOLE_POST, firstTextDifference, type GhostPostSummary, getGhostPost, markdownCard, postSummary, visibleText } from "./ghost-rerender.js";

/**
 * Publishing a Ghost post, and changing one that is published. A person decides that, in the application that keeps
 * the source, so only that application's server can ask for it (ghost-api.ts). There is no MCP tool for it, and there
 * never should be one.
 *
 * Only what the person approved is ever written. They saw the post at some moment (its `updated_at`) and a render
 * (its fingerprint), and nothing is written once either is another.
 */

/** A version of a source, with all that changes how it renders. */
export interface GhostVersion extends Omit<GhostRenderOptions, "bibliography"> {
  markdown: string;
  for?: GhostEssayTarget;
  notFor?: GhostEssayTarget[];
}

interface Where {
  postId: string;
  env?: NodeJS.ProcessEnv;
  fetchImpl?: typeof fetch;
}

/** Why nothing was written: what the person approved isn't what would happen. */
export class NotAsApproved extends Error {}

const GONE = "The post isn't in Ghost any more.";
const CHANGED = "The post was changed in Ghost in the meantime.";

const details = (v: GhostVersion) => ghostPostDetails(v.markdown);
const fieldsOf = (v: GhostVersion, post: Pick<GhostPostSummary, "tags">) => ghostPostFields(details(v), v.for ? targetTag(v.for) : null, v.notFor, post);

/**
 * What publishing `version` in place of a post's text would write, for a person to decide on. Nothing is changed.
 *
 * `live` is the version that the post has now, with its fingerprint. When it renders to other words than the post has,
 * the post will change where the new version didn't, because of the renderer or of something that it looked up.
 */
export async function prepareGhostPost({ version, live, ...where }: Where & { version: GhostVersion; live?: { version: GhostVersion; renderedSha256: string } }) {
  const env = where.env ?? process.env;
  const config = ghostConfigFromEnv(env);
  const { api, failure } = ghostAdminApi(config, where.fetchImpl ?? fetch);
  const found = await api(`/posts/${encodeURIComponent(where.postId)}/${WHOLE_POST}`);
  if (found.status === 404) throw new NotAsApproved(GONE);
  if (found.status !== 200) throw failure("post lookup", found);
  const post = postSummary(found.body?.posts?.[0]);

  const { title, excerpt, warnings } = details(version);
  const fields = fieldsOf(version, post);
  const { artifact } = await renderGhostBody({ ...version, env });
  const firstPerson = firstPersonWarning(version.markdown, { stage: version.stage, credit: version.credit, title, excerpt, keptExcerpt: excerpt ? null : post.custom_excerpt });
  let elsewhere: ReturnType<typeof firstTextDifference> = null;
  if (live && post.body_sha256 === live.renderedSha256) {
    const now = markdownCard((found.body!.posts![0] as { lexical?: string }).lexical)!;
    elsewhere = firstTextDifference(visibleText(now), visibleText((await renderGhostBody({ ...live.version, env })).artifact.content));
  }
  return {
    id: post.id,
    title,
    editor_url: `${config.adminUrl}/ghost/#/editor/post/${post.id}`,
    rendered_sha256: ghostBodySha256(artifact.content),
    /** What the post will have besides the body. */
    details: { title, excerpt: fields.custom_excerpt ?? post.custom_excerpt, tags: (fields.tags ?? post.tags).map((t) => t.name) },
    /** The post as it is, which this would replace. */
    replaces: post,
    /** Where its words will change though the source didn't there: the first such place. */
    changes_elsewhere: elsewhere,
    warnings: [...warnings, ...artifact.warnings, ...(firstPerson ? [firstPerson] : [])],
  };
}

/**
 * Publish a post, as a person approved it. Without `version`, the post's own text is what they approved, and only its
 * status changes. With it, that version takes the place of what the post has, whether the post is published or not.
 * Ghost sends an email only when it is asked to, and this never asks.
 */
export async function publishGhostPost({ updatedAt, renderedSha256, version, ...where }: Where & { updatedAt: string; renderedSha256: string; version?: GhostVersion }): Promise<GhostPostSummary> {
  const env = where.env ?? process.env;
  const { api, failure } = ghostAdminApi(ghostConfigFromEnv(env), where.fetchImpl ?? fetch);
  const body = version ? (await renderGhostBody({ ...version, env })).artifact.content : null;
  if (body !== null && ghostBodySha256(body) !== renderedSha256) {
    throw new NotAsApproved("This version doesn't come out as it did when it was sent for review. The renderer changed since, or something that the text cites.");
  }
  return inTurn(async () => {
    const post = await getGhostPost(where);
    if (!("updated_at" in post)) throw new NotAsApproved(GONE);
    if (post.updated_at !== updatedAt || (body === null && post.body_sha256 !== renderedSha256)) throw new NotAsApproved(CHANGED);
    if (post.status !== "draft" && post.status !== "published") throw new NotAsApproved(`The post is '${post.status}' in Ghost.`);
    const saved = await api(`/posts/${encodeURIComponent(where.postId)}/${WHOLE_POST}`, {
      method: "PUT",
      body: { posts: [{ status: "published", updated_at: updatedAt, ...(version ? { ...fieldsOf(version, post), lexical: lexicalMarkdownDocument(body!) } : {}) }] },
    });
    if (saved.status === 409) throw new NotAsApproved(CHANGED);
    if (saved.status !== 200) throw failure("publishing", saved);
    return postSummary(saved.body?.posts?.[0]);
  });
}
