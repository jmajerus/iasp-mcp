import { isAboutPandocData } from "../src/editor-preview.js";
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import http from "node:http";
import net, { type AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { openDb } from "../src/db.js";
import { EditorWorkers, editorRoutes, MAX_BODY } from "../src/editor-api.js";
import { PREVIEW_POLICY } from "../src/editor-preview.js";
import { detectToolchain } from "../src/render.js";
import { serveHttp, servePublic } from "../src/server.js";
import { renderChanges, renderNoChanges } from "../assets/elements/iasp-editor.js";

type Issue = { code: string; severity: string; line: number; message: string; suggestion?: string };
interface Answer {
  error: string;
  issues: Issue[];
  missing_files: string[];
  missing_quotes: number[];
  warnings: string[];
  html: string;
}

// Other tests make previews at the same time, and one here looks for what is left behind.
const shared = process.env.TMPDIR;
const temp = mkdtempSync(join(tmpdir(), "iasp-editor-test-"));
process.env.TMPDIR = temp;
afterAll(() => {
  if (shared === undefined) delete process.env.TMPDIR;
  else process.env.TMPDIR = shared;
  rmSync(temp, { recursive: true });
});

// The first job starts a thread, and each preview starts Pandoc.
vi.setConfig({ testTimeout: 30_000 });

const PNG = "iVBORw0KGgo=";

let server: http.Server;
let base: string;
/** Stands for quote-mcp, terminology-mcp and the rest, and for any web address a source names. It should hear nothing. */
let elsewhere: http.Server;
let elsewhereUrl: string;
const heard: string[] = [];
let outside: string;
const listen = (s: http.Server) => new Promise<string>((done) => s.listen(0, "127.0.0.1", () => done(`http://127.0.0.1:${(s.address() as AddressInfo).port}`)));

const SERVICES = ["QUOTE_BASE", "HOLDINGS_BASE", "CORPUS_BASE", "PROVENANCE_BASE", "TERMINOLOGY_BASE"];
const saved = Object.fromEntries(SERVICES.map((name) => [name, process.env[name]]));

beforeAll(async () => {
  elsewhere = http.createServer((req, res) => {
    heard.push(req.url ?? "");
    res.end("{}");
  });
  elsewhereUrl = await listen(elsewhere);
  for (const name of SERVICES) process.env[name] = elsewhereUrl;
  outside = mkdtempSync(join(tmpdir(), "iasp-outside-"));
  writeFileSync(join(outside, "secret.md"), "The secret text.\n");
  writeFileSync(join(outside, "secret.json"), '[{"id":"secret2020","type":"book","title":"Secret title"}]');
  server = await serveHttp(openDb(":memory:"), { host: "127.0.0.1", port: 0 });
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(() => {
  for (const [name, value] of Object.entries(saved)) {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
  server.close();
  elsewhere.close();
  rmSync(outside, { recursive: true, force: true });
});

const post = (job: string, body: unknown, headers: Record<string, string> = { "content-type": "application/json" }) =>
  fetch(`${base}/api/editor/${job}`, { method: "POST", headers, body: typeof body === "string" ? body : JSON.stringify(body) });
const call = async (job: string, body: unknown) => {
  const res = await post(job, body);
  const answer = (await res.json()) as Answer;
  expect(res.status, answer.error).toBe(200);
  return answer;
};
const codes = (answer: Answer) => answer.issues.map((i) => `${i.line} ${i.code}`);

describe("POST /api/editor/check", () => {
  it("gives validate_markdown's issues with their lines", async () => {
    const answer = await call("check", { source: "# T\n\n::: {.note .no-such}\nText.\n" });
    expect(codes(answer)).toEqual(["3 unclosed-fence", "3 unknown-class"]);
    expect(answer).toMatchObject({ missing_files: [], missing_quotes: [] });
  });

  it("asks for the files a source and its includes name, until they are sent", async () => {
    const source = '::: {.include path="ch/a.md"}\n:::\n\n![Pic](img/my%20pic.png) and ![Web](https://a.example/x.png)\n\n::: {.include sequence="b.md, c.md"}\n:::\n';
    const first = await call("check", { source });
    expect(first.missing_files).toEqual(["ch/a.md", "img/my%20pic.png", "b.md", "c.md"]);
    expect(codes(first)).toEqual(["1 missing-include", "6 missing-include", "6 missing-include"]);
    const files = { "ch/a.md": '::: {.include path="d.md"}\n:::\n', "img/my pic.png": { base64: "" }, "b.md": "B.", "c.md": "C." };
    const second = await call("check", { source, files });
    expect(second.missing_files).toEqual(["d.md"]);
    expect(second.issues[0]).toMatchObject({ line: 1, code: "missing-include", severity: "error" });
    // An inner include may start from its own file's folder.
    expect(await call("check", { source, files: { ...files, "ch/d.md": "D." } })).toMatchObject({ missing_files: [], issues: [] });
  });

  it("doesn't take an absolute path or web address in an included file for one in its folder", async () => {
    const answer = await call("check", {
      source: '::: {.include path="ch/a.md"}\n:::\n',
      files: { "ch/a.md": '::: {.include path="/etc/b.md"}\n:::\n\n::: {.include path="https://a.example/b.md"}\n:::\n', "ch/etc/b.md": "Wrong.", "ch/https:/a.example/b.md": "Wrong." },
    });
    expect(codes(answer)).toEqual(["1 missing-include", "1 missing-include"]);
    expect(answer.missing_files).toEqual([]);
  });

  it("looks for an included file's images from the project root, as every output does", async () => {
    const files = { "ch/a.md": "![x](pic.png)\n\n![y](ch/pic.png)\n", "ch/pic.png": { base64: PNG } };
    const request = { source: '::: {.include path="ch/a.md"}\n:::\n', files };
    expect((await call("check", request)).missing_files).toEqual(["pic.png"]);
    if (!detectToolchain().pandoc.available) return;
    const { html, missing_files } = await call("preview", request);
    expect(missing_files).toEqual(["pic.png"]);
    expect(html.match(/<img src="data:image\/png/g)).toHaveLength(1);
  });

  it("includes a folder and a list file", async () => {
    const source = '::: {.include dir="parts"}\n:::\n\n::: {.include list-file="order.txt"}\n:::\n';
    expect((await call("check", { source })).missing_files).toEqual(["parts", "order.txt"]);
    const answer = await call("check", { source, files: { "parts/one.md": "One.", "order.txt": "# first\nx.md\n" } });
    expect(answer.missing_files).toEqual(["x.md"]);
  });

  it("refuses a path outside the project without asking for it", async () => {
    const source = [`${outside}/secret.md`, "../up.md", ".env", "a/../../b.md"].map((p) => `::: {.include path="${p}"}\n:::\n`).join("\n") + `\n![x](${outside}/x.png)\n`;
    const answer = await call("check", { source });
    expect(answer.missing_files).toEqual([]);
    expect(answer.issues.map((i) => i.code)).toEqual(Array(4).fill("missing-include"));
  });

  it("stops at includes that go round, or too deep", async () => {
    const include = (path: string) => `::: {.include path="${path}"}\n:::\n`;
    const round = await call("check", { source: include("a.md"), files: { "a.md": include("b.md"), "b.md": include("a.md") } });
    expect(round.issues[0].message).toContain("includes itself");
    const chain = Object.fromEntries(Array.from({ length: 12 }, (_, i) => [`f${i}.md`, include(`f${i + 1}.md`)]));
    expect((await call("check", { source: include("f0.md"), files: chain })).issues[0].message).toContain("includes deep");
    const wide = Object.fromEntries(["a", "b", "c", "d"].map((n, i, all) => [`${n}.md`, all[i + 1] ? include(`${all[i + 1]}.md`).repeat(20) : "End."]));
    expect((await call("check", { source: include("a.md"), files: wide })).issues.at(-1)!.message).toContain("more than 1000 includes");
  });

  it("checks quotes against those sent, and never passes one that wasn't", async () => {
    const source = "<!-- quote 12 -->\n> The saved words.\n\n[@old2020, p. 3]\n\n<!-- quote 13 -->\n> Other words.\n\n[@foo2020]\n";
    const none = await call("check", { source });
    expect(none.missing_quotes).toEqual([12, 13]);
    expect(none.issues.map((i) => i.code)).toEqual(["quote-text-unchecked", "quote-text-unchecked"]);
    expect(none.issues[0].message).toContain("its words and citation are unchecked");
    const quotes = { 12: { text: "The saved words.", citekey: "new2021", former_citekeys: ["old2020"], locator: "p. 3" }, 13: { text: "Other saved words.", citekey: "foo2020" } };
    const sent = await call("check", { source, quotes });
    expect(sent.missing_quotes).toEqual([]);
    expect(codes(sent)).toEqual(["1 quote-citekey-former", "6 quote-text-differs"]);
    delete (quotes[12] as { former_citekeys?: string[] }).former_citekeys;
    expect(codes(await call("check", { source, quotes }))[0]).toBe("1 quote-citekey-differs");
  });

  it("asks for nothing that the stage leaves out", async () => {
    const source = '::: {.draft}\n<!-- quote 12 -->\n> Words.\n\n::: {.include path="a.md"}\n:::\n:::\n';
    expect(await call("check", { source })).toMatchObject({ missing_files: [], missing_quotes: [], issues: [] });
    expect(await call("check", { source, stage: "draft" })).toMatchObject({ missing_files: ["a.md"], missing_quotes: [12] });
  });

  it("checks the credit's shape only", async () => {
    const answer = await call("check", { source: "---\nprovenance:\n  contributors: []\n---\n\nText.\n" });
    expect(answer.issues.map((i) => i.code)).toEqual(["provenance-invalid", "provenance-unchecked"]);
  });

  it("allows only the blocks named, in any class order", async () => {
    const source = "::: {.insight .note}\nA.\n:::\n\n::: epigraph\nB.\n:::\n\n::: note\nC.\n:::\n\n# D {.bridge}\n\n# E {#e}\n";
    for (const blocks of ["epigraph note.insight", ["epigraph", "note.insight"]]) {
      expect(codes(await call("check", { source, blocks }))).toEqual(["9 block-not-allowed", "13 block-not-allowed"]);
    }
    expect((await call("check", { source })).issues).toEqual([]);
    const res = await post("check", { source, blocks: "note.nonsense" });
    expect([res.status, await res.json()]).toEqual([400, { error: "blocks: 'note.nonsense' is not an IASP block" }]);
  });
});

describe.skipIf(!detectToolchain().pandoc.available)("POST /api/editor/preview", () => {
  const bodyOf = (html: string) => html.slice(html.indexOf("<body>"));

  it("shows the source with what the application sent", async () => {
    const answer = await call("preview", {
      source: `---\ntitle: "A & B"\ncsl: my.csl\n---\n\n::: {.include path="ch/a.md"}\n:::\n\n![Pic](pic.png)\n\nSo it is [@foo2020, p. 3].\n\n::: {.draft}\nNot shown.\n:::\n`,
      files: {
        "ch/a.md": "::: note.insight\nFrom the include.\n:::\n",
        "pic.png": { base64: PNG },
        "my.csl": readFileSync("assets/csl/chicago-notes-bibliography.csl", "utf8"),
      },
      bibliography: [{ id: "foo2020", type: "book", title: "Foo Book", author: [{ family: "Foo", given: "Ann" }], issued: { "date-parts": [[2020]] } }],
      credit: { line: "By Jane with <Claude>" },
    });
    expect(answer).toMatchObject({ issues: [], missing_files: [], missing_quotes: [], warnings: [] });
    const body = bodyOf(answer.html);
    expect(body).toContain('<h1 class="title">A &amp; B</h1>');
    expect(body).toContain("From the include.");
    expect(body).toContain('data-iasp-modifiers="insight"');
    expect(body).toContain(`src="data:image/png;base64,${PNG}"`);
    expect(body).toContain("By Jane with &lt;Claude&gt;");
    expect(body).toMatch(/Ann Foo, <em>Foo Book<\/em>\s+\(2020\), 3/); // the notes style that was sent
    expect(body).not.toContain("Not shown.");
  });

  it("keeps the byline when the source starts or ends with an include or a stage block", async () => {
    for (const block of ['.include path="a.md"', ".draft"]) {
      for (const placement of ["titlepage", "inline"]) {
        const { html } = await call("preview", { source: `::: {${block}}\nIn it.\n:::\n`, files: { "a.md": "A." }, credit: { line: "By Jane", placement } });
        expect(bodyOf(html), `${block}, ${placement}`).toContain("By Jane");
      }
    }
  });

  it("styles the boxes, and shows the title once", async () => {
    const preview = (source: string) => call("preview", { source });
    const { html } = await preview("# Tides\n\n::: note.reflexive\nA thought.\n:::\n");
    // In a page that is read as HTML, a selector with a namespace finds nothing.
    expect(html).toContain('[epub\\:type~="note"].reflexive {');
    expect(html).not.toMatch(/\[epub\||@namespace/);
    expect(bodyOf(html)).toMatch(/<div class="note reflexive" epub:type="note"/);
    const titles = async (source: string) => bodyOf((await preview(source)).html).match(/<h1[^>]*>[^<]*/g)!.map((h) => h.replace(/<.*>/, ""));
    expect(await titles("# Tides\n\nText.\n")).toEqual(["Tides"]);
    expect(await titles("---\ntitle: Tides\n---\n\n::: {.article}\n\n# Tides\n\nText.\n\n# More\n\n:::\n")).toEqual(["Tides", "More"]);
    expect(bodyOf((await preview("# Tides\n\n[Up](#tides)\n")).html)).toMatch(/<div id="tides">\s*<\/div>/); // where links to it lead
    // Another heading, or one further down, is part of the text.
    expect(await titles("---\ntitle: Tides\n---\n\n# Ebb\n\nText.\n")).toEqual(["Tides", "Ebb"]);
    expect(await titles("---\ntitle: Tides\n---\n\nText.\n\n# Tides\n")).toEqual(["Tides", "Tides"]);
  });

  it("starts with the policy, ahead of anything from the source", async () => {
    const { html } = await call("preview", { source: '---\ntitle: Mine\nlang: "x\\"><script>"\nheader-includes: "<script>1</script>"\n---\n\nText.\n' });
    const policy = html.indexOf(`<meta http-equiv="Content-Security-Policy" content="${PREVIEW_POLICY}">`);
    expect(html.slice(0, policy)).toBe('<!DOCTYPE html>\n<html>\n<head>\n<meta charset="utf-8">\n');
    expect(html.slice(0, html.indexOf("<body>"))).not.toMatch(/Mine|<script/);
  });

  it("puts a placeholder with its address where an image wasn't sent", async () => {
    const answer = await call("preview", { source: `![Gone](gone.png)\n\n<img alt='a "b"' src=${elsewhereUrl}/x.png srcset="${elsewhereUrl}/y.png 2x">\n\n![Up](../up.png)\n` });
    expect(answer.missing_files).toEqual(["gone.png"]);
    const body = bodyOf(answer.html);
    expect(body).not.toMatch(/<img/i);
    for (const address of ["gone.png", `${elsewhereUrl}/x.png`, "../up.png"]) expect(body).toContain(`<code>${address}</code>`);
  });

  it("leaves no tag that could reach out or redirect the page", async () => {
    const { html } = await call("preview", { source: '<link rel="preconnect" href="//a.example">\n\nText <LINK/rel=dns-prefetch href=//a.example> <meta http-equiv="refresh" content="0;url=//a.example"> <base href="//a.example">\n' });
    expect(bodyOf(html)).not.toMatch(/<\/?(?:link|meta|base)\b/i);
  });

  it("reads no file but those sent", async () => {
    const source = `---
bibliography: ${outside}/secret.json
csl: ${outside}/secret.md
citation-abbreviations: ${outside}/secret.md
provenance-manifest: ${outside}/secret.json
iasp-ai-disclosure: ${outside}/secret.json
---

${[`${outside}/secret.md`, "../secret.md", "package.json", "/etc/passwd"].map((p) => `::: {.include path="${p}"}\n:::\n\n::: {.include path="${p}" mode="literal"}\n:::\n\n![x](${p})\n`).join("\n")}
::: {.include dir="${outside}"}
:::

::: {.include list-file="${outside}/secret.md"}
:::

[@secret2020]
`;
    const answer = await call("preview", { source });
    expect(answer.html).not.toMatch(/The secret text|Secret title|iasp-mcp"|root:/);
    expect(answer.missing_files).toEqual(["package.json"]);
    expect(answer.issues.find((i) => i.code === "citation-unresolved")?.message).toContain("@secret2020");
    expect(JSON.stringify([answer.issues, answer.warnings])).not.toContain("iasp-preview-");
  });

  it("says that an include inside an included file isn't shown", async () => {
    const answer = await call("preview", { source: '::: {.include path="a.md"}\n:::\n', files: { "a.md": 'A.\n\n::: {.include path="b.md"}\n:::\n', "b.md": "B." } });
    expect(answer.issues).toEqual([expect.objectContaining({ code: "nested-include", severity: "warning", line: 1 })]);
  });

  it("explains a source that can't be rendered", async () => {
    const res = await post("preview", { source: "---\ntitle: [\n---\n\nText.\n" });
    expect(res.status).toBe(422);
    expect(((await res.json()) as Answer).error).toContain("could not be rendered");
  });

  it("says nothing of Pandoc's own files, which its sandbox hides on Debian", () => {
    for (const line of ["[WARNING] Could not load translations for en", "data file translations/en.yaml not found", "[WARNING] The term Abstract has no translation defined."]) expect(isAboutPandocData(line), line).toBe(true);
    for (const line of ["[WARNING] Could not fetch resource x.png", "[WARNING] The term is odd", "data file x.yaml not found"]) expect(isAboutPandocData(line), line).toBe(false);
  });

  it("asks no service and fetches nothing, and leaves no files behind", async () => {
    const source = `---\nprovenance: { contributors: [Jane] }\nai-disclosure: { placement: inline }\n---\n\n<!-- quote 12 concepts="human-work:curiosity" -->\n> Words.\n\n[@foo2020]\n\n![x](${elsewhereUrl}/pic.png) <video src="${elsewhereUrl}/v.mp4"></video>\n`;
    const answer = await call("preview", { source, quotes: { 12: { text: "Words.", citekey: "bar2020" } } });
    await call("check", { source });
    await post("compare", { before: source, after: "" });
    expect(answer.warnings).toEqual(["No credit line: the application sent no credit."]);
    expect(answer.html).toContain("human-work:curiosity");
    expect(heard).toEqual([]);
    expect(readdirSync(temp).filter((f) => f.startsWith("iasp-preview-"))).toEqual([]);
  });
});

describe("the editor's routes", () => {
  it("compares two versions", async () => {
    const res = await post("compare", { before: "It rose 5%.\n", after: "It rose 6%.\n" });
    expect(await res.json()).toMatchObject({ identical: false, changes: [{ kind: "changed", touches: ["number"] }], missing_files: [] });
  });

  it("refuses what it can't take", async () => {
    const status = async (...args: Parameters<typeof post>) => {
      const res = await post(...args);
      return [res.status, ((await res.json()) as Answer).error];
    };
    expect(await status("check", '{"source":"x"}', { "content-type": "text/plain" })).toEqual([415, "Send application/json."]);
    expect(await status("check", "{")).toEqual([400, "The request is not valid JSON."]);
    expect((await status("check", {}))[1]).toMatch(/^source: /);
    expect((await status("check", { source: "x", surprise: 1 }))[0]).toBe(400);
    expect((await status("check", { source: "x".repeat(500_001) }))[1]).toMatch(/^source: /);
    expect((await status("check", { source: "x", quotes: { x: {} } }))[0]).toBe(400);
    expect((await status("check", { source: "x", quotes: { 12: { text: "y", author: "z" } } }))[1]).toMatch(/^quotes\.12: .*author/);
    for (const path of ["/etc/passwd", "../x.md", ".env", "a/.git/config", "C:\\x.md", "a/../../x", ""]) {
      expect(await status("check", { source: "x", files: { [path]: "y" } })).toEqual([400, `files: '${path}' is not a path inside the project`]);
    }
    expect((await status("check", { source: "x", files: { a: "y", "a/b.md": "z" } }))[1]).toContain("both a file and a folder");
    expect((await status("check", { source: "::: note\n".repeat(20_000) }))[0]).toBe(422);
    expect((await fetch(`${base}/api/editor/check`)).status).toBe(405);
    expect((await fetch(`${base}/api/editor/other`, { method: "POST" })).status).toBe(404);
  });

  it("refuses a request that is too large", async () => {
    const res = await post("check", JSON.stringify({ source: "x", files: { "a.md": "y".repeat(MAX_BODY) } })).catch(() => null);
    if (res) expect(res.status).toBe(413); // or the connection closes while the rest is still being sent
  });

  it("stops waiting for a request that doesn't arrive", async () => {
    const { handle, close } = editorRoutes(openDb(":memory:"), undefined, 300);
    const slow = http.createServer((req, res) => void handle(req, res, req.url!));
    await listen(slow);
    const socket = net.connect((slow.address() as AddressInfo).port, "127.0.0.1");
    socket.write('POST /api/editor/check HTTP/1.1\r\nhost: x\r\ncontent-type: application/json\r\ncontent-length: 100\r\n\r\n{"source"');
    let answer = "";
    for await (const chunk of socket) answer += chunk; // ends when the server closes the connection
    expect(answer).toMatch(/^HTTP\/1\.1 408 /);
    expect(answer).toContain("took more than 0.3 seconds to arrive");
    slow.close();
    await close();
  });

  it("runs four jobs at once and no more, whoever is waiting", async () => {
    const workers = new EditorWorkers(":memory:");
    const inside = workers as unknown as { start(): { postMessage(m: unknown): void; on(e: "message", f: () => void): void } };
    const start = inside.start.bind(workers);
    let now = 0;
    let most = 0;
    inside.start = () => {
      const worker = start();
      const send = worker.postMessage.bind(worker);
      worker.postMessage = (m) => {
        most = Math.max(most, ++now);
        send(m);
      };
      worker.on("message", () => now--);
      return worker;
    };
    const job = () => workers.run("check", JSON.stringify({ source: "word ".repeat(2000) }));
    // Each of twelve asks again as soon as it is answered, so new jobs arrive while others wait.
    const answers = await Promise.all(Array.from({ length: 12 }, async () => [await job(), await job(), await job()]));
    expect(answers.flat().every((a) => a.status === 200)).toBe(true);
    expect(most).toBe(4);
    await workers.close();
  });

  it("needs sign-in through the tunnel, and isn't on the public port", async () => {
    expect((await post("check", { source: "x" }, { "content-type": "application/json", "cf-ray": "test" })).status).toBe(401);
    const publicServer = (await servePublic(openDb(":memory:"), { host: "127.0.0.1", port: 0 }))!;
    const publicBase = `http://127.0.0.1:${(publicServer.address() as AddressInfo).port}`;
    expect((await fetch(`${publicBase}/api/editor/check`, { method: "POST" })).status).toBe(404);
    publicServer.close();
  });

  it("stops a job that takes too long, and does the next one", async () => {
    const workers = new EditorWorkers(":memory:", 1500);
    // Heading attributes that never close keep the validator busy for half a minute.
    const slow = JSON.stringify({ source: "# a {".repeat(100_000) });
    const started = Date.now();
    const answer = await workers.run("check", slow);
    expect(answer.status).toBe(422);
    expect(answer.json).toContain("so this was stopped");
    expect(Date.now() - started).toBeLessThan(5000);
    expect((await workers.run("check", JSON.stringify({ source: "Text." }))).status).toBe(200);
    await workers.close();
  });

  it("serves the elements", async () => {
    const res = await fetch(`${base}/elements/iasp-editor.js`);
    expect(res.headers.get("content-type")).toBe("text/javascript; charset=utf-8");
    expect(await res.text()).toContain("customElements.define(CHANGES_TAG");
  });
});

describe("<iasp-changes>", () => {
  const change = (over: object) => ({ kind: "changed", before: { start_line: 1, end_line: 1 }, after: { start_line: 2, end_line: 3, heading: "Tides <b>" }, old_text: "a", new_text: "b", touches: [], ...over });
  const text = (html: string) => html.replace(/<style>[\s\S]*?<\/style>/, "").replace(/<[^>]*>/g, "").replace(/\s+/g, " ").trim();

  it("shows each change with its place, its words and what it touches", () => {
    const html = renderChanges({
      identical: false,
      changes: [
        change({ segments: [{ op: "same", text: "It rose " }, { op: "removed", text: "5%" }, { op: "added", text: "<6%>" }], touches: ["number"] }),
        change({ kind: "removed", after: null, old_text: "Gone.", new_text: "", hidden: true }),
      ],
      blank_lines_changed_at: [7],
      line_endings_changed: true,
      missing_files: ["a.md"],
    });
    expect(html).toContain("It rose <del>5%</del><ins>&lt;6%&gt;</ins>");
    expect(html).not.toContain("<b>");
    expect(text(html)).toContain("1 passage changed, 1 removed. 1 of 2 touches a number, quotation, citation or link.");
    expect(text(html)).toContain("Changed · lines 2–3 · under “Tides &lt;b&gt;”number");
    expect(text(html)).toContain("Removed · line 1 of the earlier version · not in this output Gone.");
    expect(text(html)).toContain("before line 7");
    expect(text(html)).toContain("a.md");
  });

  it("says when nothing differs, and keeps the two texts when there is no answer", () => {
    expect(text(renderChanges({ identical: true, changes: [] }))).toBe("The two versions are the same.");
    expect(text(renderChanges({ identical: false, changes: [] }))).toBe("No passage differs. Only white space differs.");
    expect(renderNoChanges()).toContain("<slot></slot>");
  });
});
