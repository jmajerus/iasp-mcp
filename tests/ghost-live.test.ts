import { once } from "node:events";
import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { ghostRoutes } from "../src/ghost-api.js";
import { ghostBodySha256, lexicalMarkdownDocument, renderGhostBody } from "../src/ghost-publish.js";
import { markdownCard } from "../src/ghost-rerender.js";
import { openDb } from "../src/db.js";
import { serveHttp } from "../src/server.js";

const KEY = "k".repeat(64);
const OLD = "---\ntitle: Tides\n---\n\n# Tides\n\nThe sea rises twice a day.\n";
const NEW = "---\ntitle: The Tides\nsummary: Why the sea rises.\ntags: [Sea, Moon]\n---\n\n# The Tides\n\nThe sea rises twice a day, and the Moon is why.\n";

/** One post, in a Ghost that keeps its rules: a write names the `updated_at` it is based on, and gets another. */
type Post = { id: string; title: string; slug: string; status: string; url: string; updated_at: string; custom_excerpt: string | null; tags: { name: string }[]; lexical: string };
let post: Post | null;
let writes: { url: string; body: Partial<Post> }[];
let beforeWrite: () => void;
const ghost = http.createServer((req, res) => {
  const chunks: Buffer[] = [];
  req.on("data", (c: Buffer) => chunks.push(c)).on("end", () => {
    const reply = (status: number, body: object) => void res.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(body));
    if (!post || !req.url!.startsWith(`/ghost/api/admin/posts/${post.id}/`)) return reply(404, { errors: [{ message: "Post not found." }] });
    if (req.method === "PUT") {
      beforeWrite();
      const body = JSON.parse(Buffer.concat(chunks).toString()).posts[0] as Partial<Post>;
      writes.push({ url: req.url!, body });
      if (body.updated_at !== post.updated_at) return reply(409, { errors: [{ message: "Saving failed! Someone else is editing this post." }] });
      post = { ...post, ...body, updated_at: new Date(Date.parse(post.updated_at) + 1000).toISOString() };
    }
    reply(200, { posts: [post] });
  });
});
const servers: http.Server[] = [ghost];
const listen = async (server: http.Server) => {
  await once(server.listen(0, "127.0.0.1"), "listening");
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
};
afterAll(() => servers.forEach((s) => s.close()));

let env: NodeJS.ProcessEnv;
let base: string;
let via = "lan";
let old: string;
beforeAll(async () => {
  env = { ...process.env, GHOST_ADMIN_URL: "https://lesson.example.org/", GHOST_ADMIN_API_KEY: `abc123:${"0f".repeat(32)}`, GHOST_API_URL: await listen(ghost), GHOST_PUBLISH_KEY: KEY };
  const routes = ghostRoutes(openDb(":memory:"), env);
  const server = http.createServer(async (req, res) => void ((await routes(req, res, req.url!, via)) || res.writeHead(404).end()));
  servers.push(server);
  base = await listen(server);
  old = (await renderGhostBody({ markdown: OLD, env })).artifact.content;
});
beforeEach(() => {
  via = "lan";
  writes = [];
  beforeWrite = () => {};
  post = { id: "p1", title: "Tides", slug: "tides", status: "published", url: "https://lesson.example.org/tides/", updated_at: "2027-01-01T00:00:00.000Z", custom_excerpt: null, tags: [{ name: "Ocean" }, { name: "#cc-catalogue-seas" }], lexical: lexicalMarkdownDocument(old) };
});

const call = async (job: string, body: unknown, headers: Record<string, string> = { authorization: `Bearer ${KEY}` }) => {
  const res = await fetch(`${base}/api/ghost/${job}`, { method: "POST", headers: { "content-type": "application/json", ...headers }, body: typeof body === "string" ? body : JSON.stringify(body) });
  return { status: res.status, body: (await res.json()) as any };
};
const prepare = (more = {}) => call("prepare", { post_id: "p1", version: { markdown: NEW }, ...more });
const publish = (more = {}) => call("publish", { post_id: "p1", updated_at: post!.updated_at, rendered_sha256: ghostBodySha256(old), ...more });
const text = () => markdownCard(post!.lexical)!;

describe("preparing a change of a published post", () => {
  it("says what it would write, and writes nothing", async () => {
    const { status, body } = await prepare({ version: { markdown: NEW, for: { kind: "catalogue", id: "tides" }, not_for: [{ kind: "catalogue", id: "seas" }] } });
    expect(status).toBe(200);
    expect(body).toMatchObject({
      id: "p1",
      title: "The Tides",
      editor_url: "https://lesson.example.org/ghost/#/editor/post/p1",
      details: { title: "The Tides", excerpt: "Why the sea rises.", tags: ["Sea", "Moon", "#cc-catalogue-tides"] },
      replaces: { status: "published", url: "https://lesson.example.org/tides/", body_sha256: ghostBodySha256(old), title: "Tides", updated_at: post!.updated_at },
      changes_elsewhere: null,
      iasp: expect.any(Object),
    });
    expect(body.rendered_sha256).toBe(ghostBodySha256((await renderGhostBody({ markdown: NEW, env })).artifact.content));
    expect(writes).toEqual([]);
  });

  it("keeps what the source doesn't give, less the tags of former targets", async () => {
    post!.custom_excerpt = "Written in Ghost.";
    const { body } = await prepare({ version: { markdown: OLD, not_for: [{ kind: "catalogue", id: "seas" }] } });
    expect(body.details).toEqual({ title: "Tides", excerpt: "Written in Ghost.", tags: ["Ocean"] });
  });

  it("says where the words change though the source didn't there", async () => {
    const live = { version: { markdown: OLD }, rendered_sha256: ghostBodySha256(old) };
    expect((await prepare({ live })).body.changes_elsewhere).toBeNull();
    // What an older renderer, or another record of a source, had made of the same version.
    const before = old.replace("twice", "thrice");
    post!.lexical = lexicalMarkdownDocument(before);
    const { body } = await prepare({ live: { ...live, rendered_sha256: ghostBodySha256(before) } });
    expect([body.changes_elsewhere.before, body.changes_elsewhere.after]).toEqual([expect.stringContaining("thrice"), expect.stringContaining("twice")]);
    // Someone's edit in Ghost is no such change: the application sees that one by the fingerprint.
    expect((await prepare({ live })).body.changes_elsewhere).toBeNull();
  });
});

describe("publishing", () => {
  it("makes a reviewed draft public as it is, and asks for no email", async () => {
    post!.status = "draft";
    const seen = post!.updated_at;
    const { status, body } = await publish();
    expect([status, body.status, body.url, body.body_sha256]).toEqual([200, "published", "https://lesson.example.org/tides/", ghostBodySha256(old)]);
    expect(writes.map((w) => w.body)).toEqual([{ status: "published", updated_at: seen }]);
    expect(writes[0].url).not.toMatch(/newsletter|email/);
  });

  it("puts an approved version in place of a published one", async () => {
    const version = { markdown: NEW, not_for: [{ kind: "catalogue", id: "seas" }] };
    const planned = (await prepare({ version })).body;
    const { status, body } = await publish({ version, rendered_sha256: planned.rendered_sha256 });
    expect(status).toBe(200);
    expect(body).toMatchObject({ status: "published", body_sha256: planned.rendered_sha256, title: planned.details.title, custom_excerpt: planned.details.excerpt, tags: planned.details.tags.map((name: string) => ({ name })) });
    expect(text()).toContain("the Moon is why");
  });

  it("writes nothing when the post changed since", async () => {
    const seen = post!.updated_at;
    const refused = async (more: object) => {
      const { status, body } = await publish(more);
      expect([status, body.error]).toEqual([409, "The post was changed in Ghost in the meantime."]);
    };
    // Another text than the approved one.
    post!.status = "draft";
    await refused({ rendered_sha256: "0".repeat(64) });
    post!.updated_at = "2027-01-02T00:00:00.000Z";
    await refused({ updated_at: seen });
    expect(writes).toEqual([]);
    // Between the look and the write: Ghost itself refuses.
    beforeWrite = () => void (post!.updated_at = "2027-01-03T00:00:00.000Z");
    await refused({});
    expect(post).toMatchObject({ status: "draft", updated_at: "2027-01-03T00:00:00.000Z" });
  });

  it("writes nothing when the version no longer comes out as approved", async () => {
    const { status, body } = await publish({ version: { markdown: NEW }, rendered_sha256: "0".repeat(64) });
    expect([status, body.error.includes("doesn't come out as it did")]).toEqual([409, true]);
    expect(writes).toEqual([]);
  });

  it("leaves a post alone that Ghost will publish itself or only sent by email, or that is gone", async () => {
    for (const status of ["scheduled", "sent"]) {
      post!.status = status;
      expect(await publish()).toMatchObject({ status: 409, body: { error: `The post is '${status}' in Ghost.` } });
    }
    const gone = { post_id: "p2", updated_at: "x" };
    for (const got of [await publish(gone), await prepare({ post_id: "p2" })]) expect(got).toMatchObject({ status: 409, body: { error: "The post isn't in Ghost any more." } });
    expect(writes).toEqual([]);
  });
});

describe("rendering for an application that has its own Ghost site", () => {
  const render = (body: object) => call("render", body, {});
  it("gives the finished post without a key, and asks no Ghost", async () => {
    post = null;
    const { status, body } = await render({ version: { markdown: NEW } });
    expect(status).toBe(200);
    expect(body).toMatchObject({ title: "The Tides", slug: "the-tides", excerpt: "Why the sea rises.", tags: ["Sea", "Moon"], credit: null, changes_elsewhere: null, warnings: [], iasp: { renderer: null } });
    expect(body.markdown).toContain("the Moon is why");
    expect(body.rendered_sha256).toBe(ghostBodySha256(body.markdown));
    const site = { GHOST_ADMIN_URL: env.GHOST_ADMIN_URL, GHOST_API_URL: env.GHOST_API_URL, GHOST_ADMIN_API_KEY: env.GHOST_ADMIN_API_KEY, GHOST_PUBLISH_KEY: env.GHOST_PUBLISH_KEY };
    try {
      for (const name of Object.keys(site)) delete env[name];
      const routes = ghostRoutes(openDb(":memory:"), env);
      const server = http.createServer(async (req, res) => void (await routes(req, res, req.url!, "lan")));
      servers.push(server);
      const res = await fetch(`${await listen(server)}/api/ghost/render`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ version: { markdown: NEW } }) });
      expect([res.status, (await res.json()).markdown]).toEqual([200, body.markdown]);
    } finally {
      Object.assign(env, site);
    }
  });

  it("leaves no copy behind, where the whole network could read it", async () => {
    const before = process.env.IASP_RENDER_DIR;
    const folder = (process.env.IASP_RENDER_DIR = mkdtempSync(join(tmpdir(), "renders-")));
    try {
      expect((await render({ version: { markdown: NEW } })).status).toBe(200);
      expect(readdirSync(folder)).toEqual([]);
    } finally {
      if (before === undefined) delete process.env.IASP_RENDER_DIR;
      else process.env.IASP_RENDER_DIR = before;
      rmSync(folder, { recursive: true });
    }
  });

  it("says what the source doesn't give, and what readers should know", async () => {
    const { body } = await render({ version: { markdown: "# Tides\n\nI saw the sea.\n" } });
    expect(body).toMatchObject({ title: "Tides", excerpt: null, tags: null, warnings: [expect.stringContaining("I saw the sea.")] });
  });

  it("says where the published version comes out in other words now", async () => {
    const live = { version: { markdown: OLD }, markdown: old };
    expect((await render({ version: { markdown: NEW }, live })).body.changes_elsewhere).toBeNull();
    expect((await render({ version: { markdown: NEW }, live: { ...live, markdown: old.replace("twice a day", "once a day") } })).body.changes_elsewhere).toMatchObject({ before: expect.stringContaining("once"), after: expect.stringContaining("twice") });
  });

  it("refuses what it can't render or doesn't know, and whoever is outside", async () => {
    expect((await render({ version: { markdown: "No title.\n" } })).status).toBe(422);
    // A post's tag for what it is for is only on the site set up here.
    expect((await render({ version: { markdown: NEW, for: { kind: "catalogue", id: "tides" } } })).status).toBe(400);
    via = "access";
    expect((await render({ version: { markdown: NEW } })).status).toBe(403);
  });
});

describe("who may ask", () => {
  it("is an application on the local network that has the key", async () => {
    for (const headers of [{}, { authorization: KEY }, { authorization: `Bearer ${"x".repeat(64)}` }] as Record<string, string>[]) expect((await call("publish", {}, headers)).status).toBe(401);
    via = "access";
    expect((await publish()).status).toBe(403);
    expect(writes).toEqual([]);
  });

  it("sends a request that fits", async () => {
    const version = { markdown: NEW };
    for (const [job, body] of [["publish", "{"], ["publish", "[]"], ["publish", { post_id: "p1", rendered_sha256: "0".repeat(64) }], ["publish", { post_id: "p1", updated_at: "x", rendered_sha256: "0" }], ["prepare", { post_id: "p1" }], ["prepare", { post_id: "p1", version: { ...version, post_id: "p2" } }]] as const)
      expect((await call(job, body)).status, JSON.stringify(body)).toBe(400);
    expect((await fetch(`${base}/api/ghost/publish`)).status).toBe(405);
    expect((await fetch(`${base}/api/ghost/other`, { method: "POST" })).status).toBe(404);
    expect((await call("prepare", { post_id: "p1", version: { markdown: "No title.\n" } })).status).toBe(422);
  });

  it("is nobody without a key that is long enough, nor through Cloudflare", async () => {
    const before = process.env.GHOST_PUBLISH_KEY;
    const ask = async (key: string, headers: Record<string, string> = {}) => {
      process.env.GHOST_PUBLISH_KEY = key;
      const server = await serveHttp(openDb(":memory:"), { host: "127.0.0.1", port: 0 });
      const res = await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}/api/ghost/publish`, { method: "POST", headers: { authorization: `Bearer ${key}`, ...headers } });
      server.close();
      return res.status;
    };
    try {
      expect([await ask(""), await ask("short"), await ask(KEY), await ask(KEY, { "cf-ray": "1" })]).toEqual([503, 503, 415, 401]);
    } finally {
      if (before === undefined) delete process.env.GHOST_PUBLISH_KEY;
      else process.env.GHOST_PUBLISH_KEY = before;
    }
  });
});
