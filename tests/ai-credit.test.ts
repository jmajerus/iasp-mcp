import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  type CreditLookup,
  checkAiDisclosure,
  fetchCreditLine,
  readFrontMatter,
  resolveAiDisclosure,
} from "../src/ai-credit.js";
import { extractFrontmatter, renderGhostMarkdown } from "../src/ghost.js";
import { manageAiDisclosure } from "../src/markdown.js";
import { renderDocument } from "../src/render.js";

const OFF = { PROVENANCE_BASE: "off", QUOTE_BASE: "off", HOLDINGS_BASE: "off", CORPUS_BASE: "off", TERMINOLOGY_BASE: "off" };

const withProvenance = (aiDisclosure: string) => `---
title: Credit test
author: John Majerus
provenance:
  contributors:
    - "John Majerus"
    - { name: "Claude", model: "anthropic/claude-opus-5-5" }
${aiDisclosure}
---

::: {.article}

# Credit test

Body text.

## References

Ref.

:::
`;

const creditOk: CreditLookup = {
  response: {
    creditLine: "By Claude (Opus 5.5), with editorial direction by John Majerus",
    warnings: [],
    errors: [],
    matchTable: { modelsDev: { snapshot: "2026-11-27" } },
  },
};

describe("front matter", () => {
  it("reads nested YAML and records each top-level key's line", () => {
    const fm = readFrontMatter(withProvenance("ai-disclosure:\n  placement: inline"));
    expect(fm.error).toBeUndefined();
    expect((fm.data.provenance as { contributors: unknown[] }).contributors).toHaveLength(2);
    expect(fm.keyLines).toMatchObject({ title: 2, author: 3, provenance: 4, "ai-disclosure": 8 });
  });

  it("keeps extractFrontmatter's flat strings, leaving out mappings and lists", () => {
    const { frontmatter } = extractFrontmatter(withProvenance('version: 0.2\nlink-citations: true\nsubtitle: "A: B"'));
    expect(frontmatter).toMatchObject({ title: "Credit test", version: "0.2", "link-citations": "true", subtitle: "A: B" });
    expect(frontmatter.provenance).toBeUndefined();
  });

  it("falls back to key: value lines when the block is not valid YAML", () => {
    const { frontmatter } = extractFrontmatter("---\ntitle: Ok\nbad: [unclosed\n---\nBody\n");
    expect(frontmatter.title).toBe("Ok");
  });
});

describe("resolveAiDisclosure precedence", () => {
  it("prints the statement over the credit line, and never asks provenance-mcp for it", async () => {
    const r = await resolveAiDisclosure({
      markdown: withProvenance('ai-disclosure:\n  placement: inline\n  statement: "Written by hand."'),
      creditLookup: { unavailable: "must not be asked" },
    });
    expect(r).toMatchObject({ source: "statement", position: "end", paragraphs: ["Written by hand."] });
    expect(r.warnings).toEqual([]);
  });

  it("prints the legacy sidecar text over the credit line", async () => {
    const r = await resolveAiDisclosure({
      markdown: withProvenance("ai-disclosure:\n  placement: titlepage"),
      legacy: { ai_disclosure: "Legacy text." },
      legacyFromSidecar: true,
      creditLookup: creditOk,
    });
    expect(r).toMatchObject({ source: "legacy", position: "top", paragraphs: ["Legacy text."] });
    expect(r.warnings.join(" ")).toMatch(/deprecated/);
  });

  it("prints the credit line from provenance, then the technical note", async () => {
    const r = await resolveAiDisclosure({
      markdown: withProvenance('ai-disclosure:\n  placement: copyright\n  technical-note: "Built with IASP."'),
      creditLookup: creditOk,
    });
    expect(r).toMatchObject({
      source: "credit",
      position: "end",
      paragraphs: ["By Claude (Opus 5.5), with editorial direction by John Majerus", "Built with IASP."],
    });
    expect(r.credit?.matchTable).toEqual({ modelsDev: { snapshot: "2026-11-27" } });
  });

  it("prints nothing by default, and a bare-string ai-disclosure is a statement with placement none", async () => {
    for (const extra of ["", 'ai-disclosure: "Drafted with help."']) {
      const r = await resolveAiDisclosure({ markdown: withProvenance(extra), creditLookup: creditOk });
      expect(r).toMatchObject({ placement: "none", position: null, paragraphs: [] });
    }
  });

  it("keeps the legacy sidecar printing inline when front matter sets no placement", async () => {
    const r = await resolveAiDisclosure({ markdown: "# T\n", legacy: { ai_disclosure: "Old.", technical_note: "Note." } });
    expect(r).toMatchObject({ placement: "inline", source: "legacy", paragraphs: ["Old.", "Note."] });
  });

  it("a caller's credit is the whole disclosure: a byline after the title, the source's own disclosure unread", async () => {
    const r = await resolveAiDisclosure({
      markdown: withProvenance('ai-disclosure:\n  placement: inline\n  statement: "Self-declared."\n  technical-note: "Note."'),
      credit: { provenance: { contributors: ["John Majerus", { name: "Claude" }] } },
      creditLookup: creditOk,
    });
    expect(r).toMatchObject({
      placement: "titlepage",
      position: "top",
      source: "credit",
      paragraphs: ["By Claude (Opus 5.5), with editorial direction by John Majerus"],
    });
    const none = await resolveAiDisclosure({ markdown: "# T\n", credit: { provenance: {}, placement: "none" }, creditLookup: creditOk });
    expect(none).toMatchObject({ position: null, paragraphs: [] });
    const bad = await resolveAiDisclosure({
      markdown: "# T\n",
      credit: { provenance: {}, placement: "footer" as never },
      creditLookup: creditOk,
    });
    expect(bad.position).toBeNull();
    expect(bad.warnings.join(" ")).toMatch(/footer/);
  });

  it("warns on an unknown placement and prints nothing", async () => {
    const r = await resolveAiDisclosure({ markdown: withProvenance("ai-disclosure:\n  placement: footer"), creditLookup: creditOk });
    expect(r.position).toBeNull();
    expect(r.warnings.join(" ")).toMatch(/footer/);
  });

  it("prints no invented line when provenance-mcp is unavailable, and escapes Markdown in a credit line", async () => {
    const off = await resolveAiDisclosure({ markdown: withProvenance("ai-disclosure:\n  placement: inline"), env: OFF });
    expect(off.paragraphs).toEqual([]);
    expect(off.warnings.join(" ")).toMatch(/PROVENANCE_BASE=off/);

    const starred = await resolveAiDisclosure({
      markdown: withProvenance("ai-disclosure:\n  placement: inline"),
      creditLookup: { response: { creditLine: "By *Bot* [x]", warnings: [], errors: [] } },
    });
    expect(starred.paragraphs).toEqual(["By \\*Bot\\* \\[x\\]"]);
  });
});

describe("POST /api/credit client", () => {
  let server: Server;
  let base = "";
  const seen: unknown[] = [];

  beforeAll(async () => {
    server = createServer((req, res) => {
      let body = "";
      req.on("data", (c) => (body += c));
      req.on("end", () => {
        seen.push(JSON.parse(body));
        res.setHeader("content-type", "application/json");
        res.end(
          JSON.stringify({
            creditLine: "Drafted with Claude (Opus 5.5)",
            contributors: [],
            warnings: [{ index: 1, code: "unknownModel" }],
            errors: ["aiWithHuman"],
            matchTable: { overlay: { revision: 2 } },
          }),
        );
      });
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });
  afterAll(() => new Promise<void>((r) => server.close(() => r())));

  it("prints a caller's credit at the top of a Ghost body with no front matter, sending only that provenance", async () => {
    const tmp = mkdtempSync(join(tmpdir(), "iasp-ai-credit-"));
    const prev = process.env.IASP_RENDER_DIR;
    process.env.IASP_RENDER_DIR = tmp;
    try {
      const provenance = { contributors: ["John Majerus", { name: "Claude" }], collaboration: "ai" };
      const res = await renderDocument({
        markdown: "# Whoever Must Play\n\nFirst paragraph.\n",
        formats: ["ghost"],
        returnContent: true,
        credit: { provenance },
        env: { ...OFF, PROVENANCE_BASE: base },
      });
      const body = res.artifacts[0].content as string;
      expect(body.indexOf("Drafted with Claude (Opus 5.5)")).toBeGreaterThan(-1);
      expect(body.indexOf("Drafted with Claude (Opus 5.5)")).toBeLessThan(body.indexOf("First paragraph."));
      expect(seen.at(-1)).toEqual({ provenance, params: { mixedDefault: "humanPrimary" } });
    } finally {
      if (prev === undefined) delete process.env.IASP_RENDER_DIR;
      else process.env.IASP_RENDER_DIR = prev;
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  it("sends provenance with mixedDefault and the document's authors", async () => {
    const got = await fetchCreditLine({ contributors: ["A"] }, { authors: ["A"], env: { PROVENANCE_BASE: base } });
    expect(got.response?.creditLine).toBe("Drafted with Claude (Opus 5.5)");
    expect(seen.at(-1)).toEqual({ provenance: { contributors: ["A"] }, params: { mixedDefault: "humanPrimary", authors: ["A"] } });
  });

  it("reports provenance-mcp's errors and warnings as validation warnings", async () => {
    const issues = await checkAiDisclosure(withProvenance(""), { env: { PROVENANCE_BASE: base } });
    expect(issues.map((i) => [i.severity, i.code, i.line])).toEqual([
      ["warning", "provenance-error", 4],
      ["warning", "provenance-warning", 4],
    ]);
    expect(issues[1].message).toContain("contributors[1]: unknownModel");
  });

  it("checks only the shape when provenance-mcp is unreachable", async () => {
    const issues = await checkAiDisclosure("---\nprovenance:\n  contributors: []\nai-disclosure:\n  placement: footer\n---\n", {
      env: { PROVENANCE_BASE: "http://127.0.0.1:1" },
    });
    expect(issues.map((i) => [i.severity, i.code])).toEqual([
      ["warning", "ai-disclosure-invalid"],
      ["warning", "provenance-invalid"],
      ["info", "provenance-unchecked"],
    ]);
  });
});

describe("a credit that names only people", () => {
  const person = { name: "Ana", kind: "human", valid: true, warnings: [] };
  const lookup = (contributors: unknown[] | undefined, errors: string[] = [], warnings: { code: string }[] = []): CreditLookup => ({ response: { creditLine: "By Ana", contributors, warnings, errors } });
  const variant = async (creditLookup: CreditLookup, markdown = "# T\n", credit: object | null = { provenance: {} }) => (await resolveAiDisclosure({ markdown, creditLookup, ...(credit && { credit: credit as never }) })).variant;

  it("is no AI disclosure, even when something about a name is in doubt", async () => {
    for (const people of [lookup([person]), lookup([{ ...person, warnings: ["x"] }]), lookup([{ ...person, valid: false }]), lookup([person], ["x"]), lookup([person], [], [{ code: "x" }])]) expect(await variant(people), JSON.stringify(people)).toBe("byline");
    // With an AI in it, or when the answer doesn't say who is.
    for (const other of [lookup([person, { ...person, kind: "generative" }]), lookup([]), lookup(undefined)]) expect(await variant(other), JSON.stringify(other)).toBe("ai");
  });

  it("has a place of its own, which an AI's credit never takes", async () => {
    const resolve = (creditLookup: CreditLookup, credit: object) => resolveAiDisclosure({ markdown: "# T\n", creditLookup, credit: { provenance: {}, ...credit } });
    const withAi = lookup([person, { name: "Claude", kind: "generative" }]);
    expect(await resolve(lookup([person]), { byline: "none" })).toMatchObject({ placement: "none", position: null, paragraphs: [], summary: { line: "By Ana", names_person: true, credits_ai: false } });
    expect(await resolve(lookup([person]), { byline: "inline" })).toMatchObject({ position: "end", variant: "byline" });
    expect(await resolve(withAi, { byline: "none" })).toMatchObject({ position: "top", variant: "ai", summary: { names_person: true, credits_ai: true } });
    expect((await resolve(lookup([{ name: "Claude", kind: "generative" }]), {})).summary).toMatchObject({ names_person: false, credits_ai: true });
    expect(await resolve({ unavailable: "x" }, {})).toMatchObject({ position: null, summary: { line: null, names_person: null, credits_ai: null } });
    expect((await resolveAiDisclosure({ markdown: "# T\n" })).summary).toBeUndefined();
  });

  it("is one when the source states something about AI itself", async () => {
    const source = (more: string) => `---\nprovenance:\n  contributors: [Ana]\nai-disclosure:\n  placement: titlepage\n${more}---\n\n# T\n`;
    expect(await variant(lookup([person]), source(""), null)).toBe("byline");
    expect(await variant(lookup([person]), source('  technical-note: "Checked with a model."\n'), null)).toBe("ai");
    expect(await variant(lookup([person]), source('  statement: "Drafted with a model."\n'), null)).toBe("ai");
  });

  it("is a plain line in every format", async () => {
    const block = { paragraphs: ["By Ana"], variant: "byline", position: "top" as const };
    expect(renderGhostMarkdown("# T\n\nBody.\n", { mode: "md", disclosure: block })).toBe("# T\n\nBy Ana\n\nBody.\n");
    expect(renderGhostMarkdown("# T\n\nBody.\n", { mode: "ghost", disclosure: block }).trim()).toMatch(/^By Ana\s+Body\.$/);

    const server = createServer((_, res) => void res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(lookup([person]).response)));
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    const tmp = mkdtempSync(join(tmpdir(), "iasp-ai-credit-"));
    try {
      const env = { ...OFF, PROVENANCE_BASE: `http://127.0.0.1:${(server.address() as AddressInfo).port}` };
      const { artifacts } = await renderDocument({ markdown: "# T\n\nBody.\n", formats: ["html"], returnContent: true, outputDir: tmp, credit: { provenance: { contributors: ["Ana"] } }, env });
      expect(artifacts[0].content).toMatch(/<div class="byline">\s*<p>By Ana<\/p>\s*<\/div>/);
      expect(artifacts[0].content).not.toContain("data-iasp-ai-disclosure");
    } finally {
      server.close();
      rmSync(tmp, { recursive: true, force: true });
    }
  });
});

describe("placing the block", () => {
  const block = { paragraphs: ["By Claude (Opus 5.5)"], variant: "ai" };

  it("puts 'end' before the references heading and 'top' after the title in md", () => {
    const md = "# Title\n\nBody.\n\n## Works Cited\n\nRef.\n";
    const end = renderGhostMarkdown(md, { mode: "md", disclosure: { ...block, position: "end" } });
    expect(end.indexOf("AI DISCLOSURE")).toBeLessThan(end.indexOf("## Works Cited"));
    expect(end.indexOf("AI DISCLOSURE")).toBeGreaterThan(end.indexOf("Body."));
    const top = renderGhostMarkdown(md, { mode: "md", disclosure: { ...block, position: "top" } });
    expect(top.indexOf("AI DISCLOSURE")).toBeGreaterThan(top.indexOf("# Title"));
    expect(top.indexOf("AI DISCLOSURE")).toBeLessThan(top.indexOf("Body."));
  });

  it("still places the block when the body mentions 'AI Disclosure:' in passing", () => {
    const md = "# Title\n\nA heading such as AI Disclosure: is common in journals.\n";
    for (const mode of ["md", "ghost"] as const) {
      const out = renderGhostMarkdown(md, { mode, disclosure: { ...block, position: "end" } });
      expect(out).toContain("By Claude (Opus 5.5)");
    }
  });

  it("places it in HTML through the Lua filter, inside the article wrapper", async () => {
    const tmp = mkdtempSync(join(tmpdir(), "iasp-ai-credit-"));
    const prev = process.env.IASP_RENDER_DIR;
    process.env.IASP_RENDER_DIR = tmp;
    try {
      const res = await renderDocument({
        markdown: withProvenance('ai-disclosure:\n  placement: inline\n  statement: "Written with care."'),
        formats: ["html"],
        returnContent: true,
        env: OFF,
      });
      const html = res.artifacts[0].content as string;
      const at = html.indexOf('data-iasp-ai-disclosure="true"');
      expect(at).toBeGreaterThan(-1);
      expect(html.slice(at - 40, at)).toContain('class="note ai"');
      expect(html.indexOf("Written with care.")).toBeGreaterThan(html.indexOf("Body text."));
      expect(html.indexOf("Written with care.")).toBeLessThan(html.indexOf('id="references"'));
      expect(res.ai_disclosure).toMatchObject({ placement: "inline", source: "statement" });
    } finally {
      if (prev === undefined) delete process.env.IASP_RENDER_DIR;
      else process.env.IASP_RENDER_DIR = prev;
      rmSync(tmp, { recursive: true, force: true });
    }
  });
});

describe("the disclosure and references that the output leaves out", () => {
  const refs = (attributes: string, list = "In a block.") => `::: {${attributes}}\n## References\n\n${list}\n:::\n`;
  const cases: [name: string, stage: "final" | "draft", body: string, order: string[]][] = [
    ["a hidden block", "final", refs(".draft"), ["Body.", "With care."]],
    ["a hidden block, before the real ones", "final", `${refs(".draft")}\n## References\n\nReal.\n`, ["Body.", "With care.", "Real."]],
    ["a block the stage shows", "final", `${refs(".final")}\nAfter.\n`, ["Body.", "With care.", "In a block.", "After."]],
    ["the draft stage", "draft", `${refs(".final")}\n${refs(".draft", "Draft list.")}`, ["Body.", "With care.", "Draft list."]],
    ["an include", "final", refs('.include path="demo/fragments/lexical-precision-sidebar.md"'), ["Body.", "With care."]],
    ["a hidden heading", "final", "## References {.draft}\n\nMore.\n\n## References\n\nReal.\n", ["Body.", "More.", "With care.", "Real."]],
  ];
  it.each(cases)("%s (%s)", async (_, stage, body, order) => {
    const tmp = mkdtempSync(join(tmpdir(), "iasp-ai-credit-"));
    try {
      const markdown = `---\ntitle: T\nai-disclosure:\n  placement: inline\n  statement: "With care."\n---\n\n# T\n\nBody.\n\n${body}`;
      const { artifacts } = await renderDocument({ markdown, formats: ["html", "ghost"], stage, outputDir: tmp, returnContent: true, env: OFF });
      for (const { format, content } of artifacts) {
        const found = [...content!.matchAll(/Body\.|With care\.|In a block\.|After\.|Draft list\.|More\.|Real\./g)].map((m) => m[0]);
        expect(found, format).toEqual(order);
      }
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });
});

describe("ai_disclosure tool", () => {
  it("migrates a legacy sidecar into front matter, keeping the article body and comments", async () => {
    const tmp = mkdtempSync(join(tmpdir(), "iasp-ai-migrate-"));
    try {
      writeFileSync(join(tmp, "a.md"), "---\ntitle: A # keep me\n---\n\n# A\n\nBody.\n", "utf8");
      writeFileSync(join(tmp, "a.ai.json"), JSON.stringify({ ai_disclosure: "Old text.", technical_note: "Note.", turns: 9 }), "utf8");
      const res = await manageAiDisclosure({ article: "a.md", action: "migrate", rootDir: tmp, env: OFF });
      expect(res).toMatchObject({ placement: "inline", source: "statement", printed: ["Old text.", "Note."] });
      expect(res.notes?.join(" ")).toMatch(/Turn counts/);
      expect(readFileSync(join(tmp, "a.md"), "utf8")).toBe(
        "---\ntitle: A # keep me\nai-disclosure:\n  statement: Old text.\n  technical-note: Note.\n  placement: inline\n---\n\n# A\n\nBody.\n",
      );
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });
});
