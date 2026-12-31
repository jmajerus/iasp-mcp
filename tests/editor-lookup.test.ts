import { once } from "node:events";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { resolveAiDisclosure } from "../src/ai-credit.js";
import { BUNDLED_CSL_DIR } from "../src/csl.js";
import { openDb } from "../src/db.js";
import { runEditorJob } from "../src/editor-jobs.js";
import { lookups, webImages } from "../src/editor-lookup.js";
import { detectToolchain } from "../src/render.js";

// Each preview starts Pandoc.
vi.setConfig({ testTimeout: 30_000 });

const PNG = Buffer.from("iVBORw0KGgo=", "base64");
const SERVICES = ["QUOTE_BASE", "HOLDINGS_BASE", "CORPUS_BASE", "PROVENANCE_BASE", "IASP_MEDIA_HOSTS"];
const saved = Object.fromEntries(SERVICES.map((name) => [name, process.env[name]]));
const db = openDb(":memory:");

/** Stands for quote-mcp, holdings-mcp, provenance-mcp and a web site at once. */
let server: http.Server;
let base: string;
let heard: string[];
let credited: unknown;
let open = 0;
let mostOpen = 0;
const reply = (value: unknown) => ({ content: [{ type: "text" as const, text: JSON.stringify(value) }] });

beforeAll(async () => {
  server = http.createServer(async (req, res) => {
    const url = req.url ?? "";
    if (url === "/mcp") {
      const mcp = new McpServer({ name: "stub", version: "0.0.0" });
      const quote = { kind: "quote", text: "Tides wait for no one.", locator: "p. 4", tags: [], work: { id: 1, citekey: "sea2021tides" } };
      mcp.registerTool("get_quote", { inputSchema: { id: z.number() } }, async ({ id }) => (heard.push(`quote ${id}`), id === 12 ? reply({ id, ...quote }) : { ...reply("no quote"), isError: true }));
      mcp.registerTool("cite_quote", { inputSchema: { id: z.number() } }, async () => reply({ quote: quote.text, citekey: "sea2021tides", locator_text: "p. 4" }));
      mcp.registerTool("get_work", { inputSchema: { key: z.string() } }, async ({ key }) => reply({ key: /^sea20/.test(key) ? "zotero:1" : `other:${key}` }));
      const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
      res.on("close", () => void mcp.close());
      await mcp.connect(transport);
      return transport.handleRequest(req, res);
    }
    heard.push(url);
    if (url.startsWith("/api/bibliography")) {
      const keys = new URL(url, "http://x").searchParams.get("citekeys")!.split(",");
      const items = keys.filter((k) => k.startsWith("sea")).map((id) => ({ id, type: "book", title: "The Sea Book", author: [{ family: "Sea", given: "Ann" }], issued: { "date-parts": [[2021]] } }));
      return void res.end(JSON.stringify({ items, missing: keys.filter((k) => !k.startsWith("sea")) }));
    }
    if (url === "/api/credit") {
      let body = "";
      for await (const chunk of req) body += chunk;
      credited = JSON.parse(body);
      return void res.end(JSON.stringify({ creditLine: "By Claude, with <Ana>", warnings: [], errors: [] }));
    }
    if (url.startsWith("/slow.png")) return; // never answers
    if (url.startsWith("/large")) {
      open++;
      mostOpen = Math.max(mostOpen, open);
      setTimeout(() => (open--, res.writeHead(200, { "content-type": "image/png" }).end(Buffer.alloc(4.5 * 1024 * 1024))), 50);
      return;
    }
    if (url.endsWith(".png")) return void res.writeHead(200, { "content-type": "image/png" }).end(url === "/big.png" ? Buffer.alloc(6 * 1024 * 1024) : PNG);
    res.writeHead(200, { "content-type": "text/html" }).end("<p>A page</p>");
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
beforeEach(() => {
  heard = [];
  credited = undefined;
  for (const name of SERVICES) process.env[name] = base;
  process.env.IASP_MEDIA_HOSTS = new URL(base).host;
});
afterAll(() => {
  for (const [name, value] of Object.entries(saved)) {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
  server.closeAllConnections();
  server.close();
});

const run = async (request: object) => {
  const { status, body } = await runEditorJob(db, "preview", JSON.stringify(request), Date.now() + 30_000);
  return { status, ...(body as { error?: string; html: string; issues: { code: string; message: string }[]; warnings: string[]; missing_quotes: number[] }) };
};
const codes = (answer: { issues: { code: string }[] }) => answer.issues.map((i) => i.code);
const QUOTED = "<!-- quote 12 -->\n> Tides wait for no one. [@sea2021tides, p. 4]\n";

describe.skipIf(!detectToolchain().pandoc.available)("the preview with look_up", () => {
  it("has the quotes checked, the works cited, the credit and web images", async () => {
    const provenance = { contributors: ["Claude", "Ana"] };
    const got = await run({ source: `# Tides\n\n${QUOTED}\n![A tide](${base}/tide.png) ![Gone](${base}/page)\n`, look_up: true, credit: { provenance } });
    expect(got).toMatchObject({ status: 200, issues: [], warnings: [], missing_quotes: [] });
    expect(got.html).toMatch(/Ann Sea, <em>The Sea Book<\/em>\s+\(2021\), 4/); // in a note, as a Ghost post has it
    expect(got.html).toContain("By Claude, with &lt;Ana&gt;");
    expect(credited).toEqual({ provenance, params: { mixedDefault: "humanPrimary" } });
    expect(got.html).toContain(`<img src="data:image/png;base64,${PNG.toString("base64")}" alt="A tide">`);
    expect(got.html).toContain(`Image not shown: Gone <code>${base}/page</code>`);
  });

  it("asks for the credit that the source itself names, within the same limits", async () => {
    const source = "---\nauthor: Ana\nprovenance:\n  contributors: [Claude, Ana]\nai-disclosure:\n  placement: titlepage\n---\n\nText.\n";
    expect((await run({ source, look_up: true })).html).toContain("By Claude, with &lt;Ana&gt;");
    expect(credited).toEqual({ provenance: { contributors: ["Claude", "Ana"] }, params: { mixedDefault: "humanPrimary", authors: ["Ana"] } });
    heard = [];
    expect((await run({ source })).html).not.toContain("By Claude");
    expect(heard).toEqual([]);

    const asked: unknown[] = [];
    const none = await resolveAiDisclosure({ markdown: source, creditLookup: async (...args) => (asked.push(args), { unavailable: "the lookup took too long" }) });
    expect(asked).toEqual([[{ contributors: ["Claude", "Ana"] }, ["Ana"]]]);
    expect(none.warnings).toEqual(["No credit line: the lookup took too long."]);
    expect(heard).toEqual([]);
  });

  it("finds a misquote and a former citekey", async () => {
    const got = await run({ source: "<!-- quote 12 -->\n> Tides wait for everyone. [@sea2020tides, p. 4]\n\n<!-- quote 13 -->\n> Not saved.\n", look_up: true });
    expect(codes(got)).toEqual(["quote-text-differs", "quote-citekey-former", "quote-text-unchecked"]);
    expect(got.issues[2].message).toContain("no quote 13");
    expect(got.missing_quotes).toEqual([13]);
  });

  it("asks only for what wasn't sent, and nothing without look_up", async () => {
    const sent = {
      source: `${QUOTED}\nAlso @mine2020 and [@bib2019].\n\n::: {.draft}\n<!-- quote 14 -->\n> Hidden.\n:::\n`,
      quotes: { 12: { text: "Tides wait for no one.", citekey: "sea2021tides", locator: "p. 4" } },
      bibliography: [{ id: "mine2020", type: "book", title: "Mine" }],
      bibtex_content: "@book{bib2019, title={From BibTeX}, author={Bib, Bo}, year={2019}}",
      credit: { line: "By hand" },
    };
    const got = await run({ ...sent, look_up: true });
    expect(heard).toEqual(["/api/bibliography?citekeys=sea2021tides"]);
    expect(codes(got).filter((c) => c !== "unmarked-block-quote")).toEqual([]);
    expect(got.html).toMatch(/Bo Bib, <em>From BibTeX<\/em>/);
    expect(got.html).toContain("By hand");

    heard = [];
    expect(codes(await run(sent))).toContain("citation-unresolved");
    expect(heard).toEqual([]);
    expect(await run({ source: "x", credit: { provenance: { contributors: [] } } })).toMatchObject({ status: 400, error: expect.stringContaining("look_up") });
  });

  it("still shows the piece when a service is down or a record is missing", async () => {
    const lost = await run({ source: "So it is [@nobody1999].\n", look_up: true });
    expect(lost.issues).toMatchObject([{ code: "citation-unresolved", message: expect.stringContaining("No record was found for @nobody1999") }]);
    expect(lost.warnings).toEqual([]); // not said twice
    for (const name of ["QUOTE_BASE", "HOLDINGS_BASE", "PROVENANCE_BASE"]) process.env[name] = "http://127.0.0.1:1";
    const down = await run({ source: QUOTED, look_up: true, credit: { provenance: { contributors: ["Ana"] } } });
    expect(down.status).toBe(200);
    expect(codes(down)).toEqual(expect.arrayContaining(["quote-text-unchecked", "citation-unresolved"]));
    expect(down.issues.find((i) => i.code === "quote-text-unchecked")!.message).toContain("quote-mcp");
    expect(down.warnings).toEqual([expect.stringContaining("No credit line: provenance-mcp"), expect.stringContaining("holdings-mcp")]);
    expect(down.html).toContain("Tides wait for no one.");
  });

  it("uses the named style, and says when there is none of that name", async () => {
    const source = "---\ncsl: my.csl\n---\n\nSo it is [@sea2021tides, p. 4].\n";
    const [named, unknown, path] = await Promise.all(["chicago-author-date", "no-such-style", "../../../etc/passwd"].map((csl) => run({ source, look_up: true, csl })));
    expect(named.html).toMatch(/\(Sea\s+2021,\s+4\)/);
    for (const [got, name] of [[unknown, "no-such-style"], [path, "../../../etc/passwd"]] as const) {
      expect(got.warnings).toEqual([expect.stringContaining(`no citation style named '${name}'`)]);
      expect(got.html).toContain("The Sea Book");
    }
  });

  it("uses the style set for Ghost posts, also when it is a file", async () => {
    const source = "So it is [@sea2021tides, p. 4].\n";
    try {
      process.env.IASP_GHOST_CSL = join(BUNDLED_CSL_DIR, "chicago-author-date.csl");
      const file = await run({ source, look_up: true });
      expect([file.warnings, file.html]).toEqual([[], expect.stringMatching(/\(Sea\s+2021,\s+4\)/)]);
      process.env.IASP_GHOST_CSL = "/nowhere/my.csl";
      const gone = await run({ source, look_up: true });
      expect(gone.warnings).toEqual([expect.stringContaining("set for Ghost posts can't be read")]);
      expect(gone.warnings[0]).not.toContain("/nowhere");
      expect(gone.html).toMatch(/Ann Sea, <em>The Sea Book<\/em>\s+\(2021\), 4/);
    } finally {
      delete process.env.IASP_GHOST_CSL;
    }
  });

  it("explains BibTeX that can't be read, without saying where it was kept", async () => {
    const got = await run({ source: "[@a]\n", bibtex_content: "@book{a, title={x" });
    expect([got.status, got.error]).toEqual([422, expect.stringContaining("could not be rendered")]);
    expect(got.error).not.toContain("iasp-preview-");
  });
});

describe("the limits on looking up", () => {
  it("gives up on a service that doesn't answer", async () => {
    const stuck = http.createServer(() => {}).listen(0, "127.0.0.1");
    await once(stuck, "listening");
    const at = `http://127.0.0.1:${(stuck.address() as AddressInfo).port}`;
    const all = lookups({ QUOTE_BASE: at, HOLDINGS_BASE: at, PROVENANCE_BASE: at }, 200);
    const started = Date.now();
    const [quotes, same, records, credit] = await Promise.all([all.quotes([1]), all.sameWork([["a", "b"]]), all.bibliography(["a"], [], new Set(["a"])), all.credit({})]);
    expect(Date.now() - started).toBeLessThan(2000);
    for (const { unavailable } of [quotes, same, credit]) expect(unavailable).toContain("too long");
    expect(records).toMatchObject({ items: [], report: { warnings: [expect.stringContaining("too long")] } });
    stuck.closeAllConnections();
    stuck.close();
  });

  it("looks up 200 quotes at most", async () => {
    const found = await lookups({ QUOTE_BASE: "off" }).quotes(Array.from({ length: 201 }, (_, i) => i + 1));
    expect([...found.errors.keys()]).toEqual([201]);
  });

  it("takes public images only, within their limits", async () => {
    expect([...(await webImages([`${base}/a.png`, `${base}/a.png`, `${base}/big.png`, `${base}/slow.png`, `${base}/page`, "a.png", "file:///etc/passwd"], 500)).keys()]).toEqual([`${base}/a.png`]);
    expect(heard.filter((u) => u === "/a.png")).toHaveLength(1);
    heard = [];
    delete process.env.IASP_MEDIA_HOSTS;
    expect((await webImages([`${base}/a.png`])).size).toBe(0); // this machine isn't a public address
    process.env.IASP_MEDIA_HOSTS = new URL(base).host;
    await webImages(Array.from({ length: 40 }, (_, i) => `${base}/${i}.png`));
    expect(heard).toHaveLength(30);
  });

  it("never has more than 20 MB of images, counting those on their way", async () => {
    mostOpen = 0;
    const found = await webImages(Array.from({ length: 8 }, (_, i) => `${base}/large${i}`));
    expect(mostOpen).toBe(4); // of up to 5 MB each
    expect(found.size).toBe(4); // of 4.5 MB each
  });

  it("goes on to the other images when some servers never answer", async () => {
    const slow = Array.from({ length: 4 }, (_, i) => `${base}/slow.png?${i}`);
    expect([...(await webImages([...slow, `${base}/a.png`])).keys()]).toEqual([`${base}/a.png`]);
  });
});
