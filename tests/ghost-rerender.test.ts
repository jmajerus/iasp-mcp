import { describe, expect, it } from "vitest";
import { openDb } from "../src/db.js";
import { lexicalMarkdownDocument, publishToGhost, renderGhostBody } from "../src/ghost-publish.js";
import {
  firstTextDifference,
  getGhostSource,
  listGhostSources,
  markdownCard,
  rerenderGhostPosts,
  saveGhostSource,
  sha256,
  visibleText,
} from "../src/ghost-rerender.js";

const KEY = `abc123:${"0f".repeat(32)}`;
const ENV = { ...process.env, GHOST_ADMIN_URL: "https://lesson.example.org/", GHOST_ADMIN_API_KEY: KEY };

const ARTICLE = `---
title: Reading Images
---

# Reading Images

::: note.insight
A real photo, a false caption.
:::

Body text with [a link](https://example.org/a).
`;

type Post = { id: string; title: string; status: string; updated_at: string; lexical: string };

/** A Ghost holding `posts`; PUTs replace a post's lexical. */
function stubGhost(posts: Post[]) {
  const puts: { id: string; body: any }[] = [];
  const fetchImpl = (async (url: string, init: RequestInit) => {
    const reply = (status: number, body: unknown) => new Response(JSON.stringify(body), { status });
    if (/\/admin\/settings\/$/.test(url)) return reply(200, { settings: [{ key: "codeinjection_head", value: "" }] });
    const id = /\/posts\/([^/?]+)\//.exec(url)?.[1];
    const post = posts.find((p) => p.id === id);
    if ((init.method ?? "GET") === "GET") return post ? reply(200, { posts: [post] }) : reply(404, { errors: [{ message: "Post not found." }] });
    const body = JSON.parse(String(init.body));
    puts.push({ id: id!, body });
    if (post) {
      post.lexical = body.posts[0].lexical;
      post.updated_at = "2026-12-05T00:00:02.000Z";
    }
    return reply(200, { posts: [post] });
  }) as unknown as typeof fetch;
  return { puts, fetchImpl };
}

async function currentRender(markdown = ARTICLE) {
  return (await renderGhostBody({ markdown, env: ENV })).artifact.content;
}

/** A post last saved with `sent`, whose source renders today to `currentRender()`. */
function seeded(sent: string, status: string, overrides: Partial<Post> = {}) {
  const db = openDb(":memory:", { seed: false });
  saveGhostSource(db, "p1", ARTICLE, {}, sent);
  const post: Post = { id: "p1", title: "Reading Images", status, updated_at: "2026-12-05T00:00:01.000Z", lexical: lexicalMarkdownDocument(sent), ...overrides };
  return { db, post, ...stubGhost([post]) };
}

describe("visible text", () => {
  it("ignores markup, attributes, comments and decorative glyphs, and keeps words and link targets", () => {
    const a = `<!-- quote 1 -->\n<div class="iasp-box note insight" data-iasp-style="insight">\n<p aria-hidden="true">⁂</p>\n\nA **real** photo, [here](https://example.org/a).\n</div>`;
    const b = `<div style="color: red" class="note insight">\n<p aria-hidden="true">✦</p>\n\nA real *photo*, [here](https://example.org/a).\n</div>`;
    expect(visibleText(a)).toEqual(["A", "real", "photo", "here", "https://example.org/a"]);
    expect(visibleText(a)).toEqual(visibleText(b));
    expect(visibleText(`<a href="https://x.org/1">x</a>`)).toEqual(["https://x.org/1", "x"]);
  });

  it("reports where two texts part", () => {
    expect(firstTextDifference(["a", "b"], ["a", "b"])).toBeNull();
    expect(firstTextDifference(["a", "real", "photo"], ["a", "fake", "photo"])).toEqual({ before: "a real photo", after: "a fake photo" });
    expect(firstTextDifference(["a"], ["a", "more"])).toEqual({ before: "a", after: "a more" });
  });

  it("reads a body only when it is one Markdown card", () => {
    expect(markdownCard(lexicalMarkdownDocument("x"))).toBe("x");
    expect(markdownCard(JSON.stringify({ root: { children: [{ type: "paragraph" }] } }))).toBeNull();
    expect(markdownCard("not json")).toBeNull();
  });
});

describe("publish_to_ghost keeps the source", () => {
  it("records the source, its render options, and a hash of the body it sent", async () => {
    const db = openDb(":memory:", { seed: false });
    const posts: Post[] = [];
    const fetchImpl = (async (url: string, init: RequestInit) => {
      const reply = (status: number, body: unknown) => new Response(JSON.stringify(body), { status });
      if (/\/settings\/$/.test(url)) return reply(200, { settings: [{ key: "codeinjection_head", value: "" }] });
      if ((init.method ?? "GET") === "GET") return reply(404, { errors: [{ message: "Post not found." }] });
      const sent = JSON.parse(String(init.body)).posts[0];
      posts.push({ id: "p9", title: sent.title, status: "draft", updated_at: "t", lexical: sent.lexical });
      return reply(201, { posts: [{ id: "p9", uuid: "u", slug: "reading-images", title: sent.title, status: "draft", url: "u", updated_at: "t" }] });
    }) as unknown as typeof fetch;
    await publishToGhost({ markdown: ARTICLE, stage: "final", env: ENV, fetchImpl, db });
    const kept = getGhostSource(db, "p9")!;
    expect(kept.markdown).toBe(ARTICLE);
    expect(kept.options).toEqual({ stage: "final" });
    expect(kept.renderedSha256).toBe(sha256(markdownCard(posts[0].lexical)!));
    expect(listGhostSources(db).map((s) => s.postId)).toEqual(["p9"]);
  });
});

describe("rerender_ghost_posts", () => {
  it("leaves a post alone when the render comes out the same", async () => {
    const { db, puts, fetchImpl } = seeded(await currentRender(), "published");
    const result = await rerenderGhostPosts({ db, env: ENV, fetchImpl, apply: true });
    expect(result.posts).toEqual([{ post_id: "p1", title: "Reading Images", status: "published", outcome: "unchanged" }]);
    expect(puts).toHaveLength(0);
  });

  it("previews by default, then saves a published post whose words and links stay the same", async () => {
    const older = (await currentRender()).replace(/class="iasp-box /g, 'style="color: red" class="');
    const { db, post, puts, fetchImpl } = seeded(older, "published");

    const preview = await rerenderGhostPosts({ db, env: ENV, fetchImpl });
    expect(preview.posts[0].outcome).toBe("would update");
    expect(preview.next).toMatch(/apply: true/);
    expect(puts).toHaveLength(0);

    const applied = await rerenderGhostPosts({ db, env: ENV, fetchImpl, apply: true });
    expect(applied.posts[0].outcome).toBe("updated");
    expect(puts[0].body.posts[0]).toEqual({ lexical: lexicalMarkdownDocument(await currentRender()), updated_at: "2026-12-05T00:00:01.000Z" });
    // The kept hash follows, so the next run sees our own body, not an edit in Ghost.
    expect(getGhostSource(db, "p1")!.renderedSha256).toBe(sha256(markdownCard(post.lexical)!));
    expect((await rerenderGhostPosts({ db, env: ENV, fetchImpl })).posts[0].outcome).toBe("unchanged");
  });

  it("refuses a published post whose words would change, but renders a draft again", async () => {
    const older = (await currentRender()).replace("false caption", "misleading caption");
    const published = seeded(older, "published");
    const refused = await rerenderGhostPosts({ db: published.db, env: ENV, fetchImpl: published.fetchImpl, apply: true });
    expect(refused.posts[0]).toMatchObject({ outcome: "text would change", difference: { before: expect.stringContaining("misleading"), after: expect.stringContaining("false") } });
    expect(published.puts).toHaveLength(0);

    const draft = seeded(older, "draft");
    expect((await rerenderGhostPosts({ db: draft.db, env: ENV, fetchImpl: draft.fetchImpl, apply: true })).posts[0].outcome).toBe("updated");
  });

  it("leaves alone a post a person edited in Ghost", async () => {
    const { db, puts, fetchImpl } = seeded(await currentRender(), "published", { lexical: lexicalMarkdownDocument("Edited by hand.") });
    const result = await rerenderGhostPosts({ db, env: ENV, fetchImpl, apply: true });
    expect(result.posts[0].outcome).toBe("edited in Ghost");
    expect(puts).toHaveLength(0);
  });

  it("says which posts have no kept source and which are gone from Ghost", async () => {
    const { db, fetchImpl } = seeded(await currentRender(), "published");
    saveGhostSource(db, "gone", ARTICLE, {}, "x");
    const result = await rerenderGhostPosts({ db, env: ENV, fetchImpl, postIds: ["old", "gone"] });
    expect(result.posts.map((p) => [p.post_id, p.outcome])).toEqual([
      ["old", "no source"],
      ["gone", "not in Ghost"],
    ]);
    expect(result.counts).toEqual({ "no source": 1, "not in Ghost": 1 });
  });
});
