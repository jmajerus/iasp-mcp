import { createHmac } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  ghostAdminToken,
  ghostConfigFromEnv,
  ghostPostDetails,
  leadingTitleH1,
  lexicalMarkdownDocument,
  ensureGhostStylesheet,
  publishToGhost,
  slugify,
} from "../src/ghost-publish.js";
import { GHOST_BOX_STYLES, ghostStylesheet, ghostStylesheetBlock, withGhostStylesheet } from "../src/ghost-stylesheet.js";
import { NOTE_VARIANT_SPECS } from "../src/rendering-profile.js";

const KEY = `abc123:${"0f".repeat(32)}`;
const ENV = { ...process.env, GHOST_ADMIN_URL: "https://lesson.example.org/", GHOST_ADMIN_API_KEY: KEY };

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
      if (call.method === "PUT") site.head = call.body.settings[0].value;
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

  it("clears tags on an explicit empty list, and leaves them alone when none are given", async () => {
    const existing = { id: "p9", slug: "only-heading", status: "draft", updated_at: "2026-12-01T00:00:00.000Z" };
    const cleared = stubGhost(existing);
    await publishToGhost({ markdown: "# Only Heading\n\ntext", tags: [], env: ENV, fetchImpl: cleared.fetchImpl });
    expect(cleared.calls[1].body.posts[0].tags).toEqual([]);
    const untouched = stubGhost(existing);
    await publishToGhost({ markdown: "# Only Heading\n\ntext", env: ENV, fetchImpl: untouched.fetchImpl });
    expect(untouched.calls[1].body.posts[0]).not.toHaveProperty("tags");
  });

  it("installs the site stylesheet beside a person's own code injection, and rewrites it only when it changed", async () => {
    const own = "<style>\n  .gh-cover { display: none; }\n</style>\n";
    const { settingsCalls, site, fetchImpl } = stubGhost(undefined, { head: own });
    const first = await publishToGhost({ markdown: ARTICLE, env: ENV, fetchImpl });
    expect(first.stylesheet).toBe("updated");
    expect(site.head.startsWith(own)).toBe(true);
    expect(site.head).toContain(".iasp-box[data-iasp-style=\"insight\"]");
    expect(settingsCalls.map((c) => c.method)).toEqual(["GET", "PUT"]);
    expect(settingsCalls[1].body.settings).toEqual([{ key: "codeinjection_head", value: site.head }]);

    const again = await publishToGhost({ markdown: ARTICLE, env: ENV, fetchImpl });
    expect(again.stylesheet).toBe("current");
    expect(settingsCalls.map((c) => c.method)).toEqual(["GET", "PUT", "GET"]);
  });

  it("replaces an older stylesheet in place and keeps what is around it", () => {
    const old = ghostStylesheetBlock(".iasp-box { color: red; }\n");
    const head = `<script>a()</script>\n${old}\n<style>.mine{}</style>\n`;
    const { value, changed } = withGhostStylesheet(head);
    expect(changed).toBe(true);
    expect(value).toBe(`<script>a()</script>\n${ghostStylesheetBlock()}\n<style>.mine{}</style>\n`);
    expect(withGhostStylesheet(value)).toEqual({ value, changed: false });
    expect(withGhostStylesheet("").value).toBe(`${ghostStylesheetBlock()}\n`);
  });

  it("styles every boxed block, the epigraph and the interlude from the sheet", () => {
    const css = ghostStylesheet();
    const keys = new Set(GHOST_BOX_STYLES.values());
    // Every note variant and every boxed delivery role has a key, and every key a rule.
    for (const variant of Object.keys(NOTE_VARIANT_SPECS)) expect(keys).toContain(variant);
    for (const role of ["sidebar", "callout", "bridge", "example", "definition"]) expect(keys).toContain(role);
    for (const key of keys) {
      const s = [...GHOST_BOX_STYLES].find(([, k]) => k === key)![0];
      expect(css).toContain(`.iasp-box[data-iasp-style="${key}"] { --iasp-bg: ${s.bg}; --iasp-border: ${s.border};`);
    }
    expect(css).toMatch(/\.iasp-epigraph \{[^}]*text-align: right/);
    expect(css).toMatch(/\.iasp-interlude \{[^}]*font-style: italic/);
  });

  it("never writes the head when Ghost's answer doesn't include it", async () => {
    const config = ghostConfigFromEnv(ENV);
    const answers = [
      new Response(JSON.stringify({ settings: [{ key: "title", value: "Site" }] }), { status: 200 }),
      new Response("<html>not json</html>", { status: 200 }),
      new Response(JSON.stringify({ settings: [{ key: "codeinjection_head", value: 42 }] }), { status: 200 }),
    ];
    for (const answer of answers) {
      const methods: string[] = [];
      const fetchImpl = (async (_url: string, init: RequestInit) => {
        methods.push(init.method ?? "GET");
        return answer;
      }) as unknown as typeof fetch;
      expect(await ensureGhostStylesheet(config, fetchImpl)).toMatch(/^failed: /);
      expect(methods).toEqual(["GET"]);
    }
    // A present but null head is empty: the sheet is written.
    const { site, fetchImpl } = stubGhost(undefined, { head: null as unknown as string });
    expect(await ensureGhostStylesheet(config, fetchImpl)).toBe("updated");
    expect(site.head).toBe(`${ghostStylesheetBlock()}\n`);
  });

  it("saves the draft even when the stylesheet can't be written, and says so", async () => {
    const { calls, fetchImpl } = stubGhost(undefined, { head: "", settingsStatus: 403 });
    const result = await publishToGhost({ markdown: ARTICLE, env: ENV, fetchImpl });
    expect(result.action).toBe("created");
    expect(calls.at(-1)?.method).toBe("POST");
    expect(result.stylesheet).toBe("failed: reading Ghost settings answered HTTP 403");
    expect(result.warnings.join(" ")).toMatch(/stylesheet could not be updated \(reading Ghost settings answered HTTP 403\)/);
    const config = ghostConfigFromEnv(ENV);
    expect(await ensureGhostStylesheet(config, (async () => { throw new Error("offline"); }) as unknown as typeof fetch)).toBe("failed: offline");
  });

  it("explains a redirect from something in front of the Admin API", async () => {
    const fetchImpl = (async () => new Response("", { status: 302, headers: { location: "https://login" } })) as unknown as typeof fetch;
    await expect(publishToGhost({ markdown: ARTICLE, env: ENV, fetchImpl })).rejects.toThrow(/HTTP 302.*Cloudflare Access/);
  });
});
