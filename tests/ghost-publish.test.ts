import { createHmac } from "node:crypto";
import { once } from "node:events";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { describe, expect, it } from "vitest";
import {
  ghostAdminApi,
  ghostAdminToken,
  ghostConfigFromEnv,
  ghostPostDetails,
  lexicalMarkdownDocument,
  checkGhostStylesheet,
  publishToGhost,
  slugify,
} from "../src/ghost-publish.js";
import { leadingTitleH1 } from "../src/ghost.js";
import {
  GHOST_BOX_STYLES,
  GHOST_DECLARATIONS,
  GHOST_STYLESHEET_PATH,
  ghostStylesheet,
  ghostStylesheetSnippet,
  inlineStyle,
} from "../src/ghost-stylesheet.js";
import { NOTE_VARIANT_SPECS } from "../src/rendering-profile.js";

const KEY = `abc123:${"0f".repeat(32)}`;
// GHOST_API_URL is blanked because npm run deploy runs these tests with .env loaded.
const ENV = { ...process.env, GHOST_ADMIN_URL: "https://lesson.example.org/", GHOST_ADMIN_API_KEY: KEY, GHOST_API_URL: "" };

const ARTICLE = `---
title: Reading Images
summary: Why a real photograph can still say something false.
tags: [media literacy, images]
---

# Reading Images

::: note.insight
A real photo, a false caption.
:::

Body text.
`;

type Call = { method: string; url: string; body?: any; auth: string };

/**
 * A Ghost stand-in: `existing` is the post already at the slug, if any. Settings calls (the site
 * stylesheet) go to `settingsCalls`, so `calls` holds only the post traffic; `site.head` is the
 * code injection, and `site.settingsStatus` what the settings endpoint answers.
 */
function stubGhost(existing?: Record<string, unknown>, site: { head: string; settingsStatus?: number } = { head: "" }) {
  const calls: Call[] = [];
  const settingsCalls: Call[] = [];
  const fetchImpl = (async (url: string, init: RequestInit) => {
    if (/\/admin\/settings\/$/.test(url)) {
      const call: Call = { method: init.method ?? "GET", url, auth: "", ...(init.body ? { body: JSON.parse(String(init.body)) } : {}) };
      settingsCalls.push(call);
      if (site.settingsStatus && site.settingsStatus !== 200) return new Response("{}", { status: site.settingsStatus });
      if (call.method !== "GET") throw new Error("settings are read-only for API keys");
      return new Response(JSON.stringify({ settings: [{ key: "title", value: "Site" }, { key: "codeinjection_head", value: site.head }] }), { status: 200 });
    }
    const call: Call = {
      method: init.method ?? "GET",
      url,
      auth: String((init.headers as Record<string, string>).Authorization),
      ...(init.body ? { body: JSON.parse(String(init.body)) } : {}),
    };
    calls.push(call);
    const reply = (status: number, body: unknown) => new Response(JSON.stringify(body), { status });
    if (call.method === "GET") {
      // A filtered list answers 200, empty or not; a lookup by slug or id answers 404 when absent.
      if (/\/admin\/posts\/\?/.test(url)) return reply(200, { posts: existing ? [existing] : [] });
      return existing ? reply(200, { posts: [existing] }) : reply(404, { errors: [{ message: "Post not found." }] });
    }
    const sent = call.body.posts[0];
    const status = sent.status ?? existing?.status;
    // Ghost's rule (core/server/models/post.js): a new post's slug comes from its title; a retitled
    // draft that was never published gets a new one unless its old slug was customised.
    const automatic = existing && !existing.published_at && existing.slug === slugify(String(existing.title ?? ""));
    const ghostSlug = sent.slug
      ?? (!existing ? slugify(sent.title) || "ghost-made"
        : automatic && sent.title !== existing.title ? slugify(sent.title) || "ghost-made"
          : existing.slug);
    const saved = {
      id: existing?.id ?? "p1",
      uuid: "u1",
      slug: ghostSlug,
      title: sent.title,
      status,
      url: status === "published" ? `https://lesson.example.org/${sent.slug}/` : "https://lesson.example.org/p/u1/",
      updated_at: "2026-12-03T00:00:01.000Z",
      custom_excerpt: sent.custom_excerpt ?? existing?.custom_excerpt ?? null,
      reading_time: 4,
    };
    return reply(call.method === "POST" ? 201 : 200, { posts: [saved] });
  }) as unknown as typeof fetch;
  return { calls, settingsCalls, site, fetchImpl };
}

describe("publish_to_ghost: what the draft's reader should know", () => {
  const warningsFor = async (markdown: string, more: Partial<Parameters<typeof publishToGhost>[0]> = {}) =>
    (await publishToGhost({ markdown, env: ENV, fetchImpl: stubGhost().fetchImpl, ...more })).warnings;
  const firstPerson = (warnings: string[]) => warnings.filter((w) => w.startsWith("First person"));

  it("lists the first-person sentences the draft shows, and saves it anyway", async () => {
    const markdown = "---\ntitle: T\n---\n\nI suspect so.\n\n[I doubt it.]{.draft} It was my idea.\n";
    const { calls, fetchImpl } = stubGhost();
    const result = await publishToGhost({ markdown, env: ENV, fetchImpl });
    expect(result.action).toBe("created");
    expect(calls.at(-1)?.method).toBe("POST");
    const found = firstPerson(result.warnings);
    expect(found).toHaveLength(1);
    expect(found[0]).toContain("First person in 2 sentences.");
    expect(found[0]).toContain('Line 5: "I suspect so."');
    expect(found[0]).toMatch(/Line 7: ".*It was my idea\."/);
    expect(found[0]).not.toContain("I doubt it");
    expect(firstPerson(await warningsFor(markdown, { stage: "draft" }))[0]).toContain("I doubt it.");
    expect(firstPerson(await warningsFor(ARTICLE))).toEqual([]);
  });

  it("reads the title and excerpt the draft was saved with", async () => {
    const front = "---\ntitle: T\nsummary: My summary.\n---\n\nPlain.\n";
    expect(firstPerson(await warningsFor(front))[0]).toMatch(/^First person in 1 sentence\..* Excerpt: "My summary\."$/);
    expect(firstPerson(await warningsFor(front, { excerpt: "A summary." }))).toEqual([]);
    expect(firstPerson(await warningsFor(front, { title: "What I Saw", excerpt: "A summary." }))[0]).toMatch(/ Title: "What I Saw"$/);
    const credit = { provenance: { collaboration: "human", contributors: [] } };
    expect(firstPerson(await warningsFor(front, { credit }))).toEqual([]);
  });

  it("reads the excerpt already in Ghost when the save keeps it", async () => {
    const existing = { id: "p9", slug: "t", title: "T", status: "draft", updated_at: "2026-12-01T00:00:00.000Z", custom_excerpt: "I wrote this." };
    const save = async (more: { excerpt?: string } = {}) =>
      firstPerson(await warningsFor("# T\n\nPlain.\n", { fetchImpl: stubGhost(existing).fetchImpl, postId: "p9", ...more }));
    expect((await save())[0]).toMatch(/ Excerpt already in Ghost: "I wrote this\."$/);
    expect(await save({ excerpt: "A summary." })).toEqual([]);
  });

  it("lists words once when the title or excerpt repeats the article", async () => {
    const found = firstPerson(await warningsFor("# What I Saw {.x}\n\nI was there. It rained.\n", { title: "What I Saw", excerpt: "I was there." }));
    expect(found[0]).toMatch(/^First person in 2 sentences\..* Title, line 1: "What I Saw" Excerpt, line 3: "I was there\."$/);
    expect(firstPerson(await warningsFor("# What I Saw\n\nPlain.\n"))[0]).toMatch(/ Title, line 1: "What I Saw"$/);
  });

  it("goes by the caller's credit when there is one, as the credit line does", async () => {
    const doc = (mode: string) => `---\ntitle: T\nprovenance:\n  collaboration: ${mode}\n---\n\nI think so.\n`;
    const credit = (collaboration: string) => ({ credit: { provenance: { collaboration, contributors: [] } } });
    expect(firstPerson(await warningsFor(doc("human")))).toEqual([]);
    expect(firstPerson(await warningsFor(doc("human"), credit("humanPrimary")))).toHaveLength(1);
    expect(firstPerson(await warningsFor(doc("humanPrimary"), credit("human")))).toEqual([]);
  });

  it("says when span markup is mistyped, unless the build leaves it out", async () => {
    const mistyped = (warnings: string[]) => warnings.filter((w) => w.includes("isn't a span"));
    const found = mistyped(await warningsFor('# T\n\n[They asked why.] {voice="conveyed"}\n'));
    expect(found).toHaveLength(1);
    expect(found[0]).toContain('[They asked why.] {voice="conveyed"} Remove the space.');
    expect(mistyped(await warningsFor("# T\n\nText.\n\n::: {.draft}\n[a] {.x}\n:::\n"))).toEqual([]);
  });
});

describe("publish_to_ghost", () => {
  it("signs an Admin API token Ghost can verify", () => {
    const token = ghostAdminToken(KEY, 1_000);
    const [header, payload, signature] = token.split(".");
    expect(JSON.parse(Buffer.from(header, "base64url").toString())).toEqual({ alg: "HS256", kid: "abc123", typ: "JWT" });
    expect(JSON.parse(Buffer.from(payload, "base64url").toString())).toEqual({ iat: 1_000, exp: 1_300, aud: "/admin/" });
    const expected = createHmac("sha256", Buffer.from("0f".repeat(32), "hex")).update(`${header}.${payload}`).digest("base64url");
    expect(signature).toBe(expected);
  });

  it("says what is missing or malformed in the settings", () => {
    expect(() => ghostConfigFromEnv({})).toThrow(/GHOST_ADMIN_URL and GHOST_ADMIN_API_KEY/);
    expect(() => ghostConfigFromEnv({ GHOST_ADMIN_URL: "https://x", GHOST_ADMIN_API_KEY: "contentkey" })).toThrow(/<id>:<secret>/);
    expect(ghostConfigFromEnv(ENV).adminUrl).toBe("https://lesson.example.org");
  });

  it("calls the API at GHOST_API_URL when it is set, as a forwarded HTTPS request", () => {
    const direct = ghostConfigFromEnv({ ...ENV, GHOST_API_URL: " http://ghost.example.org:2368/ " });
    expect(direct).toMatchObject({
      adminUrl: "https://lesson.example.org",
      apiUrl: "http://ghost.example.org:2368",
      apiHeaders: { "X-Forwarded-Proto": "https" },
    });
    for (const GHOST_API_URL of [undefined, "", "  "]) {
      expect(ghostConfigFromEnv({ ...ENV, GHOST_API_URL })).toMatchObject({ apiUrl: "https://lesson.example.org", apiHeaders: {} });
    }
  });

  it("sends every call to GHOST_API_URL and keeps the links public", async () => {
    const { fetchImpl } = stubGhost();
    const seen: { url: string; proto?: string }[] = [];
    const recording = ((url: string, init: RequestInit) => {
      seen.push({ url, proto: (init.headers as Record<string, string>)["X-Forwarded-Proto"] });
      return fetchImpl(url, init);
    }) as unknown as typeof fetch;
    const env = { ...ENV, GHOST_API_URL: "http://ghost.example.org:2368" };
    const result = await publishToGhost({ markdown: ARTICLE, env, fetchImpl: recording });
    expect(seen.some((c) => c.url.endsWith("/settings/"))).toBe(true);
    expect(seen.some((c) => c.url.includes("/posts/"))).toBe(true);
    for (const call of seen) {
      expect(call.url.startsWith("http://ghost.example.org:2368/ghost/api/admin/")).toBe(true);
      expect(call.proto).toBe("https");
    }
    expect(result.url_when_published).toBe("https://lesson.example.org/reading-images/");
    expect(result.editor_url).toContain("https://lesson.example.org/ghost/#/editor/post/");
  });

  it("wraps the render in a single Markdown card", () => {
    const doc = JSON.parse(lexicalMarkdownDocument("# Hi\n\ntext"));
    expect(doc.root.children).toEqual([{ type: "markdown", version: 1, markdown: "# Hi\n\ntext" }]);
  });

  it("takes title, excerpt, and tags from options, then front matter, then the H1; the slug always from the title", () => {
    expect(ghostPostDetails(ARTICLE)).toMatchObject({
      title: "Reading Images",
      slug: "reading-images",
      excerpt: "Why a real photograph can still say something false.",
      tags: ["media literacy", "images"],
    });
    expect(ghostPostDetails(ARTICLE, { title: "Other Title!", tags: ["x"] })).toMatchObject({
      title: "Other Title!",
      slug: "other-title",
      tags: ["x"],
    });
    // A front-matter slug no longer overrides the title.
    expect(ghostPostDetails(`---\ntitle: Whoever Must Play\nslug: the-uses-of-attention\n---\n`).slug).toBe("whoever-must-play");
    expect(leadingTitleH1("<!-- c -->\n\n# Only Heading\n\ntext")).toBe("Only Heading");
    expect(ghostPostDetails("# Only Heading\n\ntext")).toMatchObject({ title: "Only Heading", slug: "only-heading", tags: [] });
    expect(() => ghostPostDetails("just text")).toThrow(/no title/);
    const long = ghostPostDetails(`---\ntitle: T\nsummary: ${"a".repeat(400)}\n---\n`);
    expect(long.excerpt).toHaveLength(300);
    expect(long.warnings[0]).toMatch(/cut/);
  });

  it("creates a new slug as a draft, with the H1 left to Ghost's title field", async () => {
    const { calls, fetchImpl } = stubGhost();
    const result = await publishToGhost({ markdown: ARTICLE, env: ENV, fetchImpl });
    expect(calls.map((c) => `${c.method} ${c.url.replace(/\?.*/, "")}`)).toEqual([
      "GET https://lesson.example.org/ghost/api/admin/posts/slug/reading-images/",
      "POST https://lesson.example.org/ghost/api/admin/posts/",
    ]);
    expect(calls[1].auth).toMatch(/^Ghost [\w-]+\.[\w-]+\.[\w-]+$/);
    const sent = calls[1].body.posts[0];
    expect(sent).toMatchObject({ title: "Reading Images", status: "draft" });
    expect(sent).not.toHaveProperty("slug"); // Ghost makes it from the title
    expect(sent.tags).toEqual([{ name: "media literacy" }, { name: "images" }]);
    const card = JSON.parse(sent.lexical).root.children[0];
    expect(card.type).toBe("markdown");
    expect(card.markdown).toContain('<div class="iasp-box note insight"');
    expect(card.markdown).not.toMatch(/^# Reading Images/m);
    expect(result).toMatchObject({ action: "created", status: "draft", preview_url: "https://lesson.example.org/p/u1/" });
    expect(result).not.toHaveProperty("article");
  });

  it("updates a known draft in place, keeping its status", async () => {
    const { calls, fetchImpl } = stubGhost({
      id: "p9",
      slug: "reading-images",
      status: "draft",
      updated_at: "2026-12-01T00:00:00.000Z",
      custom_excerpt: "Written in Ghost.",
    });
    const result = await publishToGhost({ markdown: ARTICLE.replace(/^summary:.*\n/m, ""), env: ENV, fetchImpl });
    const put = calls[1];
    expect(put.method).toBe("PUT");
    expect(put.url).toBe("https://lesson.example.org/ghost/api/admin/posts/p9/");
    expect(put.body.posts[0].updated_at).toBe("2026-12-01T00:00:00.000Z");
    expect(put.body.posts[0]).not.toHaveProperty("status");
    expect(put.body.posts[0]).not.toHaveProperty("custom_excerpt"); // Ghost's own excerpt is left alone
    expect(put.body.posts[0].tags).toEqual([{ name: "media literacy" }, { name: "images" }]);
    expect(result).toMatchObject({
      action: "updated",
      status: "draft",
      url_when_published: "https://lesson.example.org/reading-images/",
    });
    expect(result).not.toHaveProperty("article");
  });

  it("revises a draft by post_id, the slug following a new title unless it was customised", async () => {
    const auto = stubGhost({ id: "p9", slug: "reading-images", title: "Reading Images", status: "draft", updated_at: "x" });
    const moved = await publishToGhost({ markdown: ARTICLE, title: "Reading Pictures", postId: "p9", env: ENV, fetchImpl: auto.fetchImpl });
    expect(moved.url_when_published).toBe("https://lesson.example.org/reading-pictures/");
    expect(auto.calls[0].url).toMatch(/\/ghost\/api\/admin\/posts\/p9\/\?/);
    expect(auto.calls[1].url).toBe("https://lesson.example.org/ghost/api/admin/posts/p9/");
    expect(auto.calls[1].body.posts[0]).toMatchObject({ title: "Reading Pictures" });
    expect(auto.calls[1].body.posts[0]).not.toHaveProperty("slug");

    const custom = stubGhost({ id: "p9", slug: "my-own-slug", title: "Reading Images", status: "draft", updated_at: "x" });
    const kept = await publishToGhost({ markdown: ARTICLE, title: "Reading Pictures", postId: "p9", env: ENV, fetchImpl: custom.fetchImpl });
    expect(custom.calls[1].body.posts[0]).not.toHaveProperty("slug");
    expect(kept.url_when_published).toBe("https://lesson.example.org/my-own-slug/");

    // A title with no Latin letters or digits: still no slug sent, so Ghost makes one (not the old URL).
    const cjk = stubGhost({ id: "p9", slug: "reading-images", title: "Reading Images", status: "draft", updated_at: "x" });
    const retitled = await publishToGhost({ markdown: ARTICLE, title: "你好", postId: "p9", env: ENV, fetchImpl: cjk.fetchImpl });
    expect(cjk.calls[1].body.posts[0]).not.toHaveProperty("slug");
    expect(retitled.url_when_published).toBe("https://lesson.example.org/ghost-made/");
  });

  it("finds the essay for a target by its tag, and keeps the URL of one that was published", async () => {
    // An unpublished essay (published before) found by its tag: revised under a new title, URL kept.
    const essay = { id: "p7", slug: "whoever-must-play", title: "Whoever Must Play", status: "draft", updated_at: "x",
      published_at: "2026-12-04T23:05:56.000Z", tags: [{ name: "#cc-catalogue-the-uses-of-attention" }] };
    const { calls, fetchImpl } = stubGhost(essay);
    const result = await publishToGhost({
      markdown: "# Who Gets to Play\n\nCorrected text.", for: { kind: "catalogue", id: "the-uses-of-attention" }, env: ENV, fetchImpl,
    });
    expect(decodeURIComponent(calls[0].url)).toMatch(/\/posts\/\?.*filter=tag:hash-cc-catalogue-the-uses-of-attention/);
    expect(calls[1].url).toBe("https://lesson.example.org/ghost/api/admin/posts/p7/");
    expect(calls[1].body.posts[0].title).toBe("Who Gets to Play");
    expect(calls[1].body.posts[0]).not.toHaveProperty("slug");
    expect(result).toMatchObject({ action: "updated", url_when_published: "https://lesson.example.org/whoever-must-play/" });

    // Still published: refused, with the way to correct it.
    const live = stubGhost({ ...essay, status: "published" });
    await expect(
      publishToGhost({ markdown: "# Whoever Must Play\n\nx", for: { kind: "catalogue", id: "the-uses-of-attention" }, env: ENV, fetchImpl: live.fetchImpl }),
    ).rejects.toThrow(/unpublish it in Ghost .* then call again/);
  });

  it("with create_only, makes a new draft and never touches one that is there", async () => {
    const target = { kind: "catalogue", id: "images" } as const;
    const fresh = stubGhost();
    expect((await publishToGhost({ markdown: ARTICLE, for: target, createOnly: true, env: ENV, fetchImpl: fresh.fetchImpl })).action).toBe("created");
    for (const status of ["draft", "published"]) {
      const post = { id: "p9", title: "Theirs", slug: "reading-images", status, updated_at: "x" };
      const tagged = stubGhost({ ...post, tags: [{ name: "#cc-catalogue-images" }] });
      await expect(publishToGhost({ markdown: ARTICLE, for: target, createOnly: true, env: ENV, fetchImpl: tagged.fetchImpl })).rejects.toThrow(`tagged #cc-catalogue-images: 'Theirs' (${status}, id p9). Nothing was changed.`);
      const titled = stubGhost(post);
      await expect(publishToGhost({ markdown: ARTICLE, createOnly: true, env: ENV, fetchImpl: titled.fetchImpl })).rejects.toThrow("with this title's address: 'Theirs'");
      for (const { calls } of [tagged, titled]) expect(calls.map((c) => c.method)).toEqual(["GET"]);
    }
    await expect(publishToGhost({ markdown: ARTICLE, postId: "p9", createOnly: true, env: ENV, fetchImpl: fresh.fetchImpl })).rejects.toThrow("not both");
    await expect(publishToGhost({ markdown: ARTICLE, postId: "", createOnly: true, env: ENV, fetchImpl: fresh.fetchImpl })).rejects.toThrow("not both");
  });

  it("makes one draft when two saves of a new essay come at once", async () => {
    // A Ghost that keeps what it is sent, and is slow enough for two saves to overlap.
    const posts: Record<string, unknown>[] = [];
    const fetchImpl = (async (url: string, init: RequestInit) => {
      await new Promise((r) => setTimeout(r, 20));
      if (url.includes("/settings/")) return new Response("{}", { status: 403 });
      if (init.method === "GET") return new Response(JSON.stringify({ posts }), { status: posts.length ? 200 : url.includes("/slug/") ? 404 : 200 });
      const sent = JSON.parse(String(init.body)).posts[0];
      const saved = { ...sent, id: `p${posts.length + 1}`, slug: "reading-images", updated_at: "x" };
      if (init.method === "POST") posts.push(saved);
      return new Response(JSON.stringify({ posts: [saved] }), { status: init.method === "POST" ? 201 : 200 });
    }) as unknown as typeof fetch;
    const save = () => publishToGhost({ markdown: ARTICLE, for: { kind: "catalogue", id: "images" }, createOnly: true, env: ENV, fetchImpl });
    const results = await Promise.allSettled([save(), save(), save()]);
    expect(results.map((r) => r.status).sort()).toEqual(["fulfilled", "rejected", "rejected"]);
    expect(posts).toHaveLength(1);
    // A refusal doesn't hold up the next save.
    expect((await publishToGhost({ markdown: ARTICLE, for: { kind: "catalogue", id: "images" }, env: ENV, fetchImpl })).action).toBe("updated");
  });

  it("gives up on a Ghost that doesn't answer, and says when a post may have been saved", async () => {
    const silent = ((_: string, init: RequestInit) => new Promise((_, fail) => init.signal!.addEventListener("abort", () => fail(init.signal!.reason)))) as unknown as typeof fetch;
    const { api } = ghostAdminApi(ghostConfigFromEnv(ENV), silent, 50);
    await expect(api("/posts/")).rejects.toThrow(/didn't answer within 0\.05 seconds\.$/);
    await expect(api("/posts/", { method: "POST", body: {} })).rejects.toThrow("may or may not have been saved");
  });

  it("gives up on the stylesheet check too, before or after Ghost starts to answer", async () => {
    let started = false;
    const server = http.createServer((_, res) => void (started && res.writeHead(200).write('{"settings":'))).listen(0, "127.0.0.1");
    await once(server, "listening");
    try {
      const config = { ...ghostConfigFromEnv(ENV), apiUrl: `http://127.0.0.1:${(server.address() as AddressInfo).port}` };
      for (started of [false, true]) expect(await checkGhostStylesheet(config, fetch, 100)).toBe("unchecked: Ghost didn't answer within 0.1 seconds");
    } finally {
      server.closeAllConnections();
      server.close();
    }
  });

  it("puts a time limit on every request of a save, as later saves wait for it", async () => {
    const { fetchImpl } = stubGhost();
    const limited: [string, boolean][] = [];
    const watched = ((url: string, init: RequestInit) => (limited.push([url, init.signal instanceof AbortSignal]), fetchImpl(url, init))) as unknown as typeof fetch;
    await publishToGhost({ markdown: ARTICLE, for: { kind: "catalogue", id: "images" }, env: ENV, fetchImpl: watched });
    expect(limited.some(([url]) => url.includes("/settings/"))).toBe(true);
    expect(limited.filter(([, has]) => !has)).toEqual([]);
  });

  it("refuses to change a published or scheduled post", async () => {
    for (const status of ["published", "scheduled"]) {
      const { calls, fetchImpl } = stubGhost({ id: "p9", slug: "reading-images", status, updated_at: "x" });
      await expect(publishToGhost({ markdown: ARTICLE, env: ENV, fetchImpl })).rejects.toThrow(
        new RegExp(`is ${status}, and publish_to_ghost only writes drafts`),
      );
      expect(calls.map((c) => c.method)).toEqual(["GET"]);
    }
  });

  it("tags the draft for a catalogue or puzzle, keeping its other tags", async () => {
    const fresh = stubGhost();
    const created = await publishToGhost({ markdown: ARTICLE, for: { kind: "catalogue", id: "verification" }, env: ENV, fetchImpl: fresh.fetchImpl });
    expect(fresh.calls.at(-1)!.body.posts[0].tags).toEqual([
      { name: "media literacy" },
      { name: "images" },
      { name: "#cc-catalogue-verification" },
    ]);
    expect(created).toMatchObject({ for: { kind: "catalogue", id: "verification", tag: "#cc-catalogue-verification" } });
    expect(created.next).toMatch(/publishing links it as the article of catalogue 'verification'/);

    // An existing draft with Ghost-only tags and no tags in the article: those tags are kept.
    const existing = stubGhost({ id: "p9", slug: "only-heading", status: "draft", updated_at: "x", tags: [{ name: "set in ghost" }] });
    await publishToGhost({ markdown: "# Only Heading\n\ntext", for: { kind: "puzzle", id: "photo-claims" }, env: ENV, fetchImpl: existing.fetchImpl });
    expect(existing.calls[1].body.posts[0].tags).toEqual([{ name: "set in ghost" }, { name: "#cc-puzzle-photo-claims" }]);

    // Tags the article gives replace the post's, as without 'for'; the target tag is added to them.
    const replaced = stubGhost({ id: "p9", slug: "reading-images", status: "draft", updated_at: "x", tags: [{ name: "set in ghost" }] });
    await publishToGhost({ markdown: ARTICLE, for: { kind: "puzzle", id: "photo-claims" }, env: ENV, fetchImpl: replaced.fetchImpl });
    expect(replaced.calls[1].body.posts[0].tags).toEqual([
      { name: "media literacy" },
      { name: "images" },
      { name: "#cc-puzzle-photo-claims" },
    ]);

    await expect(
      publishToGhost({ markdown: ARTICLE, for: { kind: "puzzle", id: "Not An Id" }, env: ENV, fetchImpl: stubGhost().fetchImpl }),
    ).rejects.toThrow(/must be a Concept Clusters puzzle id/);
  });

  it("takes off the tags of what the essay was for before, and no others", async () => {
    const post = { id: "p9", slug: "only-heading", status: "draft", updated_at: "x", tags: [{ name: "Sea" }, { name: "#CC-catalogue-tides" }, { name: "#cc-puzzle-added-by-hand" }] };
    const tags = async (existing: Record<string, unknown> | undefined, options: Partial<Parameters<typeof publishToGhost>[0]>) => {
      const { calls, fetchImpl } = stubGhost(existing);
      const result = await publishToGhost({ markdown: "# Only Heading\n\ntext", ...(existing ? { postId: "p9" } : {}), env: ENV, fetchImpl, ...options });
      const sent = calls.at(-1)!.body.posts[0].tags?.map((t: { name: string }) => t.name);
      expect(result.tags).toEqual(sent); // it reports what it saved
      return sent;
    };
    const tides = { kind: "catalogue", id: "tides" } as const, moon = { kind: "catalogue", id: "moon" } as const;
    expect(await tags(post, { for: moon, notFor: [tides] })).toEqual(["Sea", "#cc-puzzle-added-by-hand", "#cc-catalogue-moon"]);
    expect(await tags(post, { notFor: [tides] })).toEqual(["Sea", "#cc-puzzle-added-by-hand"]);
    expect(await tags(post, { tags: ["New", "#cc-catalogue-tides"], notFor: [tides] })).toEqual(["New"]);
    expect(await tags({ ...post, tags: [{ name: "#cc-catalogue-tides" }] }, { notFor: [tides] })).toEqual([]);
    expect(await tags(undefined, { tags: ["#cc-catalogue-tides"], notFor: [{ kind: "catalogue", id: "TIDES" }] })).toEqual([]);
    // Named as both, it is what the essay is for.
    expect(await tags(post, { for: tides, notFor: [tides] })).toEqual(["Sea", "#cc-puzzle-added-by-hand", "#cc-catalogue-tides"]);
    // With nothing to take off, the post's tags aren't written.
    for (const existing of [post, undefined]) expect(await tags(existing, { notFor: [moon, { kind: "puzzle", id: "Not An Id" }] })).toBeUndefined();
  });

  it("clears tags on an explicit empty list, and leaves them alone when none are given", async () => {
    const existing = { id: "p9", slug: "only-heading", status: "draft", updated_at: "2026-12-01T00:00:00.000Z" };
    const cleared = stubGhost(existing);
    await publishToGhost({ markdown: "# Only Heading\n\ntext", tags: [], env: ENV, fetchImpl: cleared.fetchImpl });
    expect(cleared.calls[1].body.posts[0].tags).toEqual([]);
    const untouched = stubGhost(existing);
    await publishToGhost({ markdown: "# Only Heading\n\ntext", env: ENV, fetchImpl: untouched.fetchImpl });
    expect(untouched.calls[1].body.posts[0]).not.toHaveProperty("tags");
  });

  it("checks, read-only, that the site header loads the stylesheet, and says how to add it when it doesn't", async () => {
    const own = "<style>\n  .gh-cover { display: none; }\n</style>\n";
    const missing = stubGhost(undefined, { head: own });
    const first = await publishToGhost({ markdown: ARTICLE, env: ENV, fetchImpl: missing.fetchImpl });
    expect(first.stylesheet).toBe("not linked");
    expect(first.warnings.join(" ")).toContain(ghostStylesheetSnippet());
    expect(missing.settingsCalls.map((c) => c.method)).toEqual(["GET"]);

    const linked = stubGhost(undefined, { head: own + ghostStylesheetSnippet() });
    const second = await publishToGhost({ markdown: ARTICLE, env: ENV, fetchImpl: linked.fetchImpl });
    expect(second.stylesheet).toBe("linked");
    expect(second.warnings.join(" ")).not.toContain("stylesheet");
  });

  it("loads the sheet with an hourly cache-buster, and plainly without JavaScript", () => {
    const snippet = ghostStylesheetSnippet();
    expect(snippet).toContain(`href="${GHOST_STYLESHEET_PATH}?h='+Math.floor(Date.now()/36e5)+'"`);
    expect(snippet).toContain(`<noscript><link rel="stylesheet" href="${GHOST_STYLESHEET_PATH}"></noscript>`);
  });

  it("styles every boxed block, the epigraph and the interlude from the sheet, overriding the inline look", () => {
    const css = ghostStylesheet();
    const keys = new Set(GHOST_BOX_STYLES.values());
    // Every note variant and every boxed delivery role has a key, and every key a rule.
    for (const variant of Object.keys(NOTE_VARIANT_SPECS)) expect(keys).toContain(variant);
    for (const role of ["sidebar", "callout", "bridge", "example", "definition"]) expect(keys).toContain(role);
    for (const key of keys) {
      const s = [...GHOST_BOX_STYLES].find(([, k]) => k === key)![0];
      expect(css).toContain(`.iasp-box[data-iasp-style="${key}"] { background-color: ${s.bg} !important; border-left: 4px solid ${s.border} !important;`);
      expect(css).toContain(`.iasp-box[data-iasp-style="${key}"] .iasp-badge { display: inline-block !important; background-color: ${s.badgeBg} !important; color: ${s.badgeFg} !important;`);
    }
    expect(css).toMatch(/\.iasp-epigraph \{[^}]*text-align: right !important/);
    expect(css).toMatch(/\.iasp-interlude \{[^}]*font-style: italic !important/);
    // Every property the render writes inline, the sheet sets too, so the site never shows an inline leftover.
    const s = GHOST_BOX_STYLES.keys().next().value!;
    for (const [element, declarations] of [
      ["box", GHOST_DECLARATIONS.box(s)], ["badge", GHOST_DECLARATIONS.badge(s)], ["epigraph", GHOST_DECLARATIONS.epigraph()],
      ["interlude", GHOST_DECLARATIONS.interlude()], ["glyph", GHOST_DECLARATIONS.glyph()], ["interludeBreak", GHOST_DECLARATIONS.interludeBreak()],
    ] as const) {
      for (const [property, value] of Object.entries(declarations)) expect(css, `${element} ${property}`).toContain(`${property}: ${value} !important;`);
      expect(inlineStyle(declarations)).not.toContain('"');
    }
  });

  it("saves the draft when the header can't be checked, without a false warning", async () => {
    const { calls, fetchImpl } = stubGhost(undefined, { head: "", settingsStatus: 403 });
    const result = await publishToGhost({ markdown: ARTICLE, env: ENV, fetchImpl });
    expect(result.action).toBe("created");
    expect(calls.at(-1)?.method).toBe("POST");
    expect(result.stylesheet).toBe("unchecked: reading Ghost settings answered HTTP 403");
    expect(result.warnings.join(" ")).not.toContain("stylesheet");
    const config = ghostConfigFromEnv(ENV);
    expect(await checkGhostStylesheet(config, (async () => { throw new Error("offline"); }) as unknown as typeof fetch)).toBe("unchecked: offline");
  });

  it("explains a redirect from something in front of the Admin API", async () => {
    const fetchImpl = (async () => new Response("", { status: 302, headers: { location: "https://login" } })) as unknown as typeof fetch;
    await expect(publishToGhost({ markdown: ARTICLE, env: ENV, fetchImpl })).rejects.toThrow(/HTTP 302.*Cloudflare Access/);
  });
});
