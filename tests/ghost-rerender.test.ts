import { describe, expect, it } from "vitest";
import { ghostBodySha256, lexicalMarkdownDocument, publishToGhost, renderGhostBody } from "../src/ghost-publish.js";
import { firstTextDifference, getGhostPost, markdownCard, rerenderGhostPost, visibleText } from "../src/ghost-rerender.js";
import { detectToolchain } from "../src/render.js";

const hasPandoc = detectToolchain().pandoc.available;

const KEY = `abc123:${"0f".repeat(32)}`;
// GHOST_API_URL is blanked because npm run deploy runs these tests with .env loaded.
const ENV = { ...process.env, GHOST_ADMIN_URL: "https://lesson.example.org/", GHOST_ADMIN_API_KEY: KEY, GHOST_API_URL: "" };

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
    const id = /\/posts\/([^/?]+)\//.exec(url)?.[1];
    const post = posts.find((p) => p.id === id);
    if ((init.method ?? "GET") === "GET") return post ? reply(200, { posts: [post] }) : reply(404, { errors: [{ message: "Post not found." }] });
    const body = JSON.parse(String(init.body));
    puts.push({ id: id!, body });
    if (post) post.lexical = body.posts[0].lexical;
    return reply(200, { posts: [post] });
  }) as unknown as typeof fetch;
  return { puts, fetchImpl };
}

async function currentRender(markdown = ARTICLE) {
  return (await renderGhostBody({ markdown, env: ENV })).artifact.content;
}

/** A post last saved with `sent`, whose source renders today to `currentRender()`. */
function seeded(sent: string, status: string, overrides: Partial<Post> = {}) {
  const post: Post = { id: "p1", title: "Reading Images", status, updated_at: "2026-12-05T00:00:01.000Z", lexical: lexicalMarkdownDocument(sent), ...overrides };
  const stub = stubGhost([post]);
  const call = (apply = false) =>
    rerenderGhostPost({ postId: "p1", markdown: ARTICLE, expectedSha256: ghostBodySha256(sent), apply, env: ENV, fetchImpl: stub.fetchImpl });
  return { post, call, ...stub };
}

describe("visible text", () => {
  it("ignores markup, attributes, comments and decorative glyphs, and keeps words and link targets", () => {
    const a = `<!-- quote 1 -->\n<div class="iasp-box note insight" data-iasp-style="insight">\n<p aria-hidden="true">⁂</p>\n\nA **real** photo, [here](https://example.org/a).\n</div>`;
    const b = `<div style="color: red" class="note insight">\n<p aria-hidden="true">✦</p>\n\nA real *photo*, [here](https://example.org/a).\n</div>`;
    expect(visibleText(a)).toEqual(["A", "real", "photo", "here", "https://example.org/a"]);
    expect(visibleText(a)).toEqual(visibleText(b));
    expect(visibleText(`<a href="https://x.org/1">x</a>`)).toEqual(["https://x.org/1", "x"]);
    // Every way a link target can be written counts, so moving a link is a change of content.
    expect(visibleText(`<a href='https://x.org/1'>x</a>`)).toEqual(["https://x.org/1", "x"]);
    expect(visibleText(`<a href=https://x.org/1>x</a>`)).toEqual(["https://x.org/1", "x"]);
    expect(visibleText(`See <https://x.org/1>.`)).toEqual(["See", "https://x.org/1"]);
    expect(visibleText(`<a href='https://x.org/1'>x</a>`)).not.toEqual(visibleText(`<a href='https://x.org/2'>x</a>`));
    expect(visibleText(`<https://x.org/1>`)).not.toEqual(visibleText(`<https://x.org/2>`));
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

describe("publish_to_ghost", () => {
  it("returns the fingerprint of the body it sent", async () => {
    let sent = "";
    const fetchImpl = (async (url: string, init: RequestInit) => {
      const reply = (status: number, body: unknown) => new Response(JSON.stringify(body), { status });
      if (/\/settings\/$/.test(url)) return reply(200, { settings: [{ key: "codeinjection_head", value: "" }] });
      if ((init.method ?? "GET") === "GET") return reply(404, { errors: [{ message: "Post not found." }] });
      sent = markdownCard(JSON.parse(String(init.body)).posts[0].lexical)!;
      return reply(201, { posts: [{ id: "p9", uuid: "u", slug: "reading-images", title: "Reading Images", status: "draft", url: "u", updated_at: "t" }] });
    }) as unknown as typeof fetch;
    const result = await publishToGhost({ markdown: ARTICLE, env: ENV, fetchImpl });
    expect(result.rendered_sha256).toBe(ghostBodySha256(sent));
  });
});

describe("rerender_ghost_post", () => {
  it("leaves a post alone when the render comes out the same", async () => {
    const now = await currentRender();
    const { call, puts } = seeded(now, "published");
    expect(await call(true)).toEqual({ post_id: "p1", title: "Reading Images", status: "published", outcome: "unchanged", rendered_sha256: ghostBodySha256(now) });
    expect(puts).toHaveLength(0);
  });

  it("previews by default, then saves a published post whose words and links stay the same", async () => {
    const older = (await currentRender()).replace(/class="iasp-box /g, 'style="color: red" class="');
    const { call, puts } = seeded(older, "published");
    expect((await call()).outcome).toBe("would update");
    expect(puts).toHaveLength(0);

    const applied = await call(true);
    const now = await currentRender();
    expect(applied).toMatchObject({ outcome: "updated", rendered_sha256: ghostBodySha256(now) });
    expect(puts[0].body.posts[0]).toEqual({ lexical: lexicalMarkdownDocument(now), updated_at: "2026-12-05T00:00:01.000Z" });
  });

  it("refuses a published post whose words would change, but renders a draft again", async () => {
    const older = (await currentRender()).replace("false caption", "misleading caption");
    const published = seeded(older, "published");
    const refused = await published.call(true);
    expect(refused).toMatchObject({
      outcome: "text would change",
      difference: { before: expect.stringContaining("misleading"), after: expect.stringContaining("false") },
    });
    expect(published.puts).toHaveLength(0);

    expect((await seeded(older, "draft").call(true)).outcome).toBe("updated");
  });

  describe.skipIf(!hasPandoc)("a post saved with author-date citations before footnotes were the default", () => {
    const BIB = "@book{arendt1970violence,\n  author = {Arendt, Hannah},\n  title = {On Violence},\n  publisher = {Harcourt},\n  year = {1970}\n}\n";
    const CITED = "---\ntitle: Power\n---\n\n# Power\n\nPower is acting in concert [@arendt1970violence, 44].\n\n## References\n";
    const saved = async () =>
      (await renderGhostBody({ markdown: CITED, bibtexContent: BIB, env: { ...ENV, IASP_GHOST_CSL: "none" } })).artifact.content;
    const rerender = (post: Post, extra: { csl?: string } = {}, sent: string) => {
      const stub = stubGhost([post]);
      const run = rerenderGhostPost({
        postId: post.id, markdown: CITED, bibtexContent: BIB, expectedSha256: ghostBodySha256(sent), apply: true, env: ENV, fetchImpl: stub.fetchImpl, ...extra,
      });
      return { run, puts: stub.puts };
    };
    const post = (sent: string, status: string): Post =>
      ({ id: "p9", title: "Power", status, updated_at: "2026-12-05T00:00:01.000Z", lexical: lexicalMarkdownDocument(sent) });

    it("becomes footnoted when it is a draft", async () => {
      const sent = await saved();
      expect(sent).toContain("in concert (Arendt 1970, 44).");
      const { run, puts } = rerender(post(sent, "draft"), {}, sent);
      expect(await run).toMatchObject({ outcome: "updated" });
      const body = puts[0].body.posts[0].lexical as string;
      expect(body).toContain("in concert.[^iasp-cite-1]");
      expect(body).toContain("[^iasp-cite-1]: Hannah Arendt, *On Violence* (Harcourt, 1970), 44.");
    }, 30_000);

    it("is refused when published, since its words would change", async () => {
      const sent = await saved();
      const { run, puts } = rerender(post(sent, "published"), {}, sent);
      expect(await run).toMatchObject({ outcome: "text would change" });
      expect(puts).toHaveLength(0);
    }, 30_000);

    it("stays as it is when the caller passes the author-date style it was saved with", async () => {
      const sent = await saved();
      const { run, puts } = rerender(post(sent, "published"), { csl: "chicago-author-date" }, sent);
      // The bundled 18th-edition author-date style matches Pandoc's built-in one for this book.
      expect(await run).toMatchObject({ outcome: "unchanged", rendered_sha256: ghostBodySha256(sent) });
      expect(puts).toHaveLength(0);
    }, 30_000);
  });

  it("leaves alone a post a person edited in Ghost, and offers no fingerprint to adopt it with", async () => {
    const { call, puts } = seeded(await currentRender(), "published", { lexical: lexicalMarkdownDocument("Edited by hand.") });
    const result = await call(true);
    expect(result.outcome).toBe("edited in Ghost");
    expect(result).not.toHaveProperty("rendered_sha256");
    expect(puts).toHaveLength(0);
  });

  it("says when the post is gone from Ghost", async () => {
    const { fetchImpl } = stubGhost([]);
    const result = await rerenderGhostPost({ postId: "gone", markdown: ARTICLE, expectedSha256: "0".repeat(64), env: ENV, fetchImpl });
    expect(result.outcome).toBe("not in Ghost");
  });
});

describe("get_ghost_post", () => {
  it("reads a post's status, link details, and body fingerprint, without writing", async () => {
    const body = await currentRender();
    const post = {
      id: "p1", title: "Reading Images", status: "published", updated_at: "2026-12-05T00:00:01.000Z",
      lexical: lexicalMarkdownDocument(body), slug: "reading-images", url: "https://lesson.example.org/reading-images/",
      custom_excerpt: "Captions.", reading_time: 4, tags: [{ name: "#cc-catalogue-verification", slug: "hash-cc" }, { name: "#CC-Puzzle-two-words" }, { name: "cc-puzzle-x" }, { name: "#cc-puzzle-" }, { name: "#cc-lens-x" }],
    };
    const { fetchImpl, puts } = stubGhost([post as unknown as Post]);
    expect(await getGhostPost({ postId: "p1", env: ENV, fetchImpl })).toEqual({
      id: "p1", title: "Reading Images", slug: "reading-images", status: "published",
      url: "https://lesson.example.org/reading-images/", custom_excerpt: "Captions.", reading_time: 4,
      tags: post.tags.map(({ name }) => ({ name })), updated_at: "2026-12-05T00:00:01.000Z",
      for: [{ kind: "catalogue", id: "verification" }, { kind: "puzzle", id: "two-words" }],
      body_sha256: ghostBodySha256(body),
    });
    expect(puts).toHaveLength(0);
  });

  it("says when the post is gone, and gives no fingerprint for a body that isn't one Markdown card", async () => {
    expect(await getGhostPost({ postId: "gone", env: ENV, fetchImpl: stubGhost([]).fetchImpl })).toEqual({ post_id: "gone", outcome: "not in Ghost" });
    const odd = { id: "p2", title: "x", status: "draft", updated_at: "t", lexical: JSON.stringify({ root: { children: [] } }) };
    expect(await getGhostPost({ postId: "p2", env: ENV, fetchImpl: stubGhost([odd]).fetchImpl })).toMatchObject({ body_sha256: null });
  });
});
