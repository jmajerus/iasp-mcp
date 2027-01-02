import { createHash, timingSafeEqual } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";
import { z } from "zod";
import type { DB } from "./db.js";
import { iaspEdition } from "./edition.js";
import { type Answer, JSON_HEADERS, readBody, refusal } from "./editor-api.js";
import { type GhostVersion, NotAsApproved, prepareGhostPost, publishGhostPost } from "./ghost-live.js";
import { type GhostSource, renderGhostPost } from "./ghost-render.js";
import { ToolError } from "./queries.js";

/**
 * POST /api/ghost/render, for an application that publishes to a Ghost site of its own; and /api/ghost/prepare and
 * /api/ghost/publish, for the one that publishes on the site set up here. An agent reaches this server too, so for those
 * two being on the local network isn't enough: the application shows GHOST_PUBLISH_KEY, which no agent has. See
 * docs/ghost-api.md.
 */

const TARGET = z.strictObject({ kind: z.enum(["catalogue", "puzzle"]), id: z.string().min(1) });
const SHA256 = z.string().regex(/^[0-9a-f]{64}$/, "a fingerprint is 64 hexadecimal digits");
const SOURCE = z.strictObject({
  markdown: z.string().min(1),
  stage: z.enum(["final", "draft"]).optional(),
  csl: z.string().optional(),
  bibtex_content: z.string().optional(),
  credit: z.strictObject({ provenance: z.record(z.string(), z.unknown()), placement: z.enum(["copyright", "titlepage", "inline", "none"]).optional() }).optional(),
});
const VERSION = SOURCE.extend({ for: TARGET.optional(), not_for: z.array(TARGET).optional() });
const RENDER = z.strictObject({ version: SOURCE, live: z.strictObject({ version: SOURCE, markdown: z.string() }).optional() });
const PREPARE = z.strictObject({ post_id: z.string().min(1), version: VERSION, live: z.strictObject({ version: VERSION, rendered_sha256: SHA256 }).optional() });
const PUBLISH = z.strictObject({ post_id: z.string().min(1), updated_at: z.string().min(1), rendered_sha256: SHA256, version: VERSION.optional() });

const asSource = ({ bibtex_content, ...rest }: z.infer<typeof SOURCE>): GhostSource => ({ ...rest, bibtexContent: bibtex_content });
const asVersion = ({ not_for, ...rest }: z.infer<typeof VERSION>): GhostVersion => ({ ...asSource(rest), notFor: not_for });

/** Changes nothing anywhere, so it needs no key. */
const RENDER_PATH = "/api/ghost/render";

const JOBS: Record<string, (body: unknown, at: { db: DB; env: NodeJS.ProcessEnv }) => Promise<object>> = {
  [RENDER_PATH]: async (body, { db, env }) => {
    const { version, live } = RENDER.parse(body);
    // Read before rendering: the terminology sync can move the vocabulary meanwhile.
    const iasp = iaspEdition(db);
    return { ...(await renderGhostPost({ env, version: asSource(version), ...(live ? { live: { version: asSource(live.version), markdown: live.markdown } } : {}) })), iasp };
  },
  "/api/ghost/prepare": async (body, { db, env }) => {
    const { post_id: postId, version, live } = PREPARE.parse(body);
    const iasp = iaspEdition(db);
    return { ...(await prepareGhostPost({ postId, env, version: asVersion(version), ...(live ? { live: { version: asVersion(live.version), renderedSha256: live.rendered_sha256 } } : {}) })), iasp };
  },
  "/api/ghost/publish": async (body, { env }) => {
    const { post_id: postId, updated_at: updatedAt, rendered_sha256: renderedSha256, version } = PUBLISH.parse(body);
    const post = await publishGhostPost({ postId, env, updatedAt, renderedSha256, ...(version ? { version: asVersion(version) } : {}) });
    console.error(`Published the Ghost post ${post.id} at ${post.url}${version ? ", with a new text" : ""}.`);
    return post;
  },
};

async function answerFor(job: (typeof JOBS)[string], json: string, at: { db: DB; env: NodeJS.ProcessEnv }): Promise<Answer> {
  let body: unknown;
  try {
    body = JSON.parse(json);
  } catch {
    return refusal(400, "The request is not JSON.");
  }
  try {
    return { status: 200, json: JSON.stringify(await job(body, at)) };
  } catch (error) {
    if (error instanceof z.ZodError) return refusal(400, error.issues.map((i) => `${i.path.join(".") || "request"}: ${i.message}`).join("; "));
    if (error instanceof NotAsApproved) return refusal(409, error.message);
    if (error instanceof ToolError) return refusal(422, error.message);
    console.error(error);
    return refusal(500, "The server failed to answer.");
  }
}

const digest = (text: string) => createHash("sha256").update(text).digest();

/** A handler for these paths. It answers false, and does nothing, for any other. */
export function ghostRoutes(db: DB, env: NodeJS.ProcessEnv = process.env) {
  const given = env.GHOST_PUBLISH_KEY?.trim() ?? "";
  const key = /^[\w-]{32,}$/.test(given) ? digest(`Bearer ${given}`) : null;
  if (given && !key) console.error("GHOST_PUBLISH_KEY: use 32 letters and digits or more, such as from 'openssl rand -hex 32'. Until then nothing can be published to Ghost from here.");

  return async (req: IncomingMessage, res: ServerResponse, pathname: string, via: string): Promise<boolean> => {
    const job = Object.hasOwn(JOBS, pathname) ? JOBS[pathname] : null;
    if (!job) return false;
    const send = ({ status, json }: Answer, headers: Record<string, string> = {}) => void res.writeHead(status, { ...JSON_HEADERS, ...headers }).end(json);
    // The body isn't read, so the connection can't be used again.
    const close = { connection: "close" };
    if (via !== "lan") send(refusal(403, "Only an application on the local network can use this."), close);
    else if (req.method !== "POST") send(refusal(405, "Use POST."), { allow: "POST", ...close });
    else if (pathname !== RENDER_PATH && !key) send(refusal(503, "iasp-mcp isn't set up to publish to Ghost: it has no GHOST_PUBLISH_KEY."), close);
    else if (pathname !== RENDER_PATH && !timingSafeEqual(digest(req.headers.authorization ?? ""), key!)) send(refusal(401, "The key isn't the one that iasp-mcp has as GHOST_PUBLISH_KEY."), close);
    else {
      const body = await readBody(req);
      if ("refused" in body) send(body.refused, close);
      else send(await answerFor(job, body.json, { db, env }));
    }
    return true;
  };
}
