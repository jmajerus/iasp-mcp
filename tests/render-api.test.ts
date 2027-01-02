import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { once } from "node:events";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { openDb } from "../src/db.js";
import { renderFormat } from "../src/format-render.js";
import { RENDER_PATH, renderRoutes } from "../src/render-api.js";
import { detectToolchain } from "../src/render.js";

const routes = renderRoutes(openDb(":memory:"));
const servers: http.Server[] = [];
const start = async (via: string) => {
  const server = http.createServer(async (req, res) => void ((await routes.handle(req, res, req.url!, via)) || res.writeHead(404).end()));
  servers.push(server.listen(0, "127.0.0.1"));
  await once(server, "listening");
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
};
let lan: string;
beforeAll(async () => void (lan = await start("lan")));
afterAll(async () => {
  for (const s of servers) s.close();
  await routes.close();
});
const ask = async (body: unknown, base = lan, more: RequestInit = {}) => {
  const res = await fetch(base + RENDER_PATH, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body), ...more });
  return { status: res.status, body: (await res.json()) as Record<string, any> };
};
/** Nothing outside is asked. */
const ENV = { ...process.env, QUOTE_BASE: "off", HOLDINGS_BASE: "off", CORPUS_BASE: "off", TERMINOLOGY_BASE: "off", PROVENANCE_BASE: "off" };

const { pandoc, xelatex } = detectToolchain();
const canRender = pandoc.available && xelatex.available && !spawnSync("pdftotext", ["-v"]).error;
const textOf = (pdf: Buffer, ...options: string[]) => {
  const dir = mkdtempSync(join(tmpdir(), "pdf-text-"));
  try {
    writeFileSync(join(dir, "a.pdf"), pdf);
    return spawnSync("pdftotext", ["-layout", ...options, join(dir, "a.pdf"), "-"], { encoding: "utf8" }).stdout;
  } finally {
    rmSync(dir, { recursive: true });
  }
};

describe("POST /api/render", () => {
  it.skipIf(!canRender)("answers with the PDF of a version, and which IASP made it", async () => {
    const { status, body } = await ask({ format: "pdf", version: { markdown: "# Tides\n\nThe sea rises.\n\n::: {.note .warning}\nMind it.\n:::\n" } });
    const pdf = Buffer.from(body.content, "base64");
    expect([status, pdf.subarray(0, 5).toString()]).toEqual([200, "%PDF-"]);
    expect(body).toMatchObject({ format: "pdf", media_type: "application/pdf", extension: "pdf", encoding: "base64", title: "Tides", sha256: createHash("sha256").update(pdf).digest("hex"), warnings: [], iasp: { renderer: null } });
    for (const said of ["The sea rises.", "Mind it."]) expect(textOf(pdf)).toContain(said);
  }, 60_000);

  it("says why a request can't be taken", async () => {
    for (const body of [{}, { version: { markdown: "a" } }, { format: "ghost", version: { markdown: "a" } }, { format: "toString", version: { markdown: "a" } }, { format: "md", version: { markdown: "" } }, { format: "md", version: { markdown: "a", source: ".env" } }]) expect((await ask(body)).status, JSON.stringify(body)).toBe(400);
    expect(await ask({ format: "md", version: { markdown: "a", csl: "no-such-style" } })).toMatchObject({ status: 422, body: { error: expect.stringContaining("no-such-style") } });
    expect((await ask(null, lan, { method: "GET", body: undefined })).status).toBe(405);
    expect((await fetch(`${lan}/api/render/other`)).status).toBe(404);
  }, 30_000);

  it("is for the local network only", async () => {
    expect((await ask({ format: "md", version: { markdown: "a" } }, await start("access"))).status).toBe(403);
  });
});

describe("a version's Markdown", () => {
  const made = (markdown: string, credit?: object) => renderFormat("md", { markdown, ...(credit && { credit: credit as never }) }, ENV);

  it("is plain, and gives the title, summary and tags apart", async () => {
    const { content, ...rest } = await made("---\nsummary: On tides.\ntags: [Sea, Moon]\n---\n\n# Tides\n\nThe sea rises.[^1]\n\n::: {.note .warning}\nMind it.\n:::\n\n[^1]: Twice.\n");
    expect(content).toBe("The sea rises.[^1]\n\n> **⚠ WARNING**\n>\n> Mind it.\n\n[^1]: Twice.\n");
    expect(rest).toEqual({ format: "md", media_type: "text/markdown", extension: "md", encoding: "utf8", title: "Tides", excerpt: "On tides.", tags: ["Sea", "Moon"], credit: null, sha256: createHash("sha256").update(content).digest("hex"), warnings: [] });
  });

  it("leaves out only the heading that is the title, however the source gives it", async () => {
    const wrapped = "::: {.article}\n# Why Tides Turn\n\nText.\n:::\n";
    for (const source of ["# Why Tides Turn {#top}\n\nText.\n", "---\ntitle: Why Tides Turn\n---\n\n# Why *Tides* Turn\n\nText.\n", "---\ntitle: Why Tides Turn\n---\n\n# Why [Tides](https://example.org) Turn\n\nText.\n", "---\ntitle: Why Tides Turn\n---\n\nText.\n", wrapped]) expect(await made(source), source).toMatchObject({ title: "Why Tides Turn", content: "Text.\n" });
    expect(await made(`<!--\na note\n-->\n\n${wrapped}`)).toMatchObject({ title: "Why Tides Turn", content: "<!--\na note\n-->\n\nText.\n" });
    expect(await made("---\ntitle: Article\n---\n\n# Section\n\nText.\n")).toMatchObject({ title: "Article", content: "# Section\n\nText.\n" });
  });

  it("says who is credited, whether or not the text does", async () => {
    const service = http.createServer((_, res) => void res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ creditLine: "By Ana", contributors: [{ name: "Ana", kind: "human" }], warnings: [], errors: [] })));
    servers.push(service.listen(0, "127.0.0.1"));
    await once(service, "listening");
    const env = { ...ENV, PROVENANCE_BASE: `http://127.0.0.1:${(service.address() as AddressInfo).port}` };
    const credit = { line: "By Ana", names_person: true, credits_ai: false };
    for (const [byline, content] of [["none", "Text.\n"], ["titlepage", "By Ana\n\nText.\n"], ["inline", "Text.\n\nBy Ana\n"]] as const) {
      expect(await renderFormat("md", { markdown: "# Tides\n\nText.\n", credit: { provenance: { contributors: ["Ana"] }, byline } }, env), byline).toMatchObject({ credit, content });
    }
    // The source's own credit, printed or not.
    for (const more of ["", "ai-disclosure:\n  placement: titlepage\n"]) expect((await renderFormat("md", { markdown: `---\nprovenance:\n  contributors: [Ana]\n${more}---\n\n# Tides\n\nText.\n` }, env))).toMatchObject({ credit, content: more ? "By Ana\n\nText.\n" : "Text.\n", warnings: [] });
    expect((await made("# Tides\n", { provenance: { contributors: ["Ana"] } })).credit).toEqual({ line: null, names_person: null, credits_ai: null });
  });

  it("says when the details can't be read", async () => {
    expect((await made("---\ntitle: [x\n---\n\n# Tides\n\nText.\n")).warnings.join()).toContain("The front matter is not valid YAML");
  });

  it("needs no title, and says what is missing", async () => {
    expect(await made("Text.\n\n# Part\n")).toMatchObject({ title: null, excerpt: null, tags: null, content: "Text.\n\n# Part\n" });
    expect((await made("So [@nobody2020].\n")).warnings.join()).toContain("@nobody2020");
  });
});

describe.skipIf(!canRender)("a version's PDF", () => {
  const made = async (markdown: string) => {
    const { content, warnings } = await renderFormat("pdf", { markdown }, ENV);
    return { warnings, text: textOf(Buffer.from(content, "base64")) };
  };

  it("has its title once, however the source gives it", async () => {
    for (const source of ["# Why *Tides* Turn\n\nText.\n", "---\ntitle: Why Tides Turn\n---\n\n# Why Tides Turn\n\nText.\n", "---\ntitle: Why Tides Turn\n---\n\nText.\n", "<!--\na note\n-->\n\n::: {.article}\n# Why Tides Turn\n\nText.\n:::\n"]) {
      const { text } = await made(source);
      expect(text.match(/Why Tides Turn/g), source).toHaveLength(1);
      expect(text).not.toContain("piece");
    }
  }, 60_000);

  it("isn't titled by a heading further on", async () => {
    expect((await made("Text.\n\n# Part\n\nMore.\n")).text).toMatch(/piece[^]*Text\.[^]*Part/);
  }, 30_000);

  it("says what is missing, and leaves no file behind", async () => {
    const before = process.env.TMPDIR;
    const folder = (process.env.TMPDIR = mkdtempSync(join(tmpdir(), "own-")));
    try {
      const { warnings } = await made("# Tides\n\nSo [@nobody2020].\n");
      expect(warnings.join()).toContain("@nobody2020");
      expect(readdirSync(folder)).toEqual([]);
    } finally {
      if (before === undefined) delete process.env.TMPDIR;
      else process.env.TMPDIR = before;
      rmSync(folder, { recursive: true });
    }
  }, 30_000);
});
