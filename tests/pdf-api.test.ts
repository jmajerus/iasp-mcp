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
import { PDF_RENDER_PATH, pdfRoutes } from "../src/pdf-api.js";
import { renderPdf } from "../src/pdf-render.js";
import { detectToolchain } from "../src/render.js";

const routes = pdfRoutes(openDb(":memory:"));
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
  const res = await fetch(base + PDF_RENDER_PATH, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body), ...more });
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

describe("POST /api/pdf/render", () => {
  it.skipIf(!canRender)("answers with the PDF of a version, and which IASP made it", async () => {
    const { status, body } = await ask({ version: { markdown: "# Tides\n\nThe sea rises.\n\n::: {.note .warning}\nMind it.\n:::\n" } });
    const pdf = Buffer.from(body.pdf, "base64");
    expect([status, pdf.subarray(0, 5).toString()]).toEqual([200, "%PDF-"]);
    expect(body).toMatchObject({ sha256: createHash("sha256").update(pdf).digest("hex"), warnings: [], iasp: { renderer: null } });
    for (const said of ["The sea rises.", "Mind it."]) expect(textOf(pdf)).toContain(said);
  }, 60_000);

  it("says why a request can't be taken", async () => {
    for (const body of [{}, { version: { markdown: "" } }, { version: { markdown: "a", source: ".env" } }]) expect((await ask(body)).status, JSON.stringify(body)).toBe(400);
    expect(await ask({ version: { markdown: "a", csl: "no-such-style" } })).toMatchObject({ status: 422, body: { error: expect.stringContaining("no-such-style") } });
    expect((await ask(null, lan, { method: "GET", body: undefined })).status).toBe(405);
    expect((await fetch(`${lan}/api/pdf/other`)).status).toBe(404);
  }, 30_000);

  it("is for the local network only", async () => {
    expect((await ask({ version: { markdown: "a" } }, await start("access"))).status).toBe(403);
  });
});

describe.skipIf(!canRender)("a version's PDF", () => {
  const made = async (markdown: string) => {
    const { pdf, ...rest } = await renderPdf({ markdown }, ENV);
    return { ...rest, text: textOf(Buffer.from(pdf, "base64")) };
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
