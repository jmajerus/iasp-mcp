import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { openDb } from "../src/db.js";
import { inspectMarkdown, manageAiDisclosure, validateMarkdown, wrapByDirectory } from "../src/markdown.js";

describe("markdown inspection, validation, directory wrapping, and AI disclosures", () => {
  it("inspects and validates the bundled demo essay cleanly", () => {
    const db = openDb(":memory:");
    const inspected = inspectMarkdown(db, { path: "demo/essay-on-attentive-reading.md" });
    expect(inspected.frontmatter.title).toBe("Naming What Prose Is Doing");
    expect(inspected.blocks.length).toBe(1);
    expect(inspected.blocks[0].classes).toEqual(["article"]);
    expect(inspected.includes).toEqual([
      {
        line: 62,
        target: "demo/fragments/lexical-precision-sidebar.md",
        mode: "file",
        exists: true,
      },
    ]);
    expect(inspected.meta_placeholders).toContain("version");

    const validation = validateMarkdown(db, { path: "demo/essay-on-attentive-reading.md" });
    expect(validation.valid).toBe(true);
    expect(validation.error_count).toBe(0);
    expect(validation.warning_count).toBe(0);
  });

  it("flags unclosed fences, sidebar H1s, missing includes, and unknown classes", () => {
    const db = openDb(":memory:");
    const sample = [
      "::: {.sidebar .sidebar-block}",
      "# Bad Level-1 Sidebar Heading",
      "Some text.",
      ":::",
      "",
      "::: {.include path=\"demo/fragments/does-not-exist.md\"}",
      ":::",
      "",
      "::: {.note .nonexistent-modifier}",
      "Unclosed note block",
    ].join("\n");

    const res = validateMarkdown(db, { markdown: sample });
    expect(res.valid).toBe(false);
    const codes = res.issues.map((i) => i.code);
    expect(codes).toContain("sidebar-h1");
    expect(codes).toContain("missing-include");
    expect(codes).toContain("unknown-class");
    expect(codes).toContain("unclosed-fence");
  });

  it("warns when an epigraph fence contains '>' blockquote lines", () => {
    const db = openDb(":memory:");
    const res = validateMarkdown(db, {
      markdown: ["::: {.epigraph}", "> The more strictly we are watched.", ">", "> — Bentham", ":::"].join("\n"),
    });
    const issue = res.issues.find((i) => i.code === "epigraph-blockquote");
    expect(issue).toMatchObject({ severity: "warning", line: 2 });
  });

  it("warns when a block names more than one delivery role, in any order or form", () => {
    const db = openDb(":memory:");
    const codesFor = (markdown: string) =>
      validateMarkdown(db, { markdown }).issues.filter((i) => i.code === "multiple-delivery-roles");
    for (const fence of ["::: note.sidebar", "::: sidebar.note", "::: {.insight .note .sidebar}", "::: note.bridge", "::: bridge.note"]) {
      const found = codesFor([fence, "Text.", ":::"].join("\n"));
      expect(found, fence).toHaveLength(1);
      expect(found[0]).toMatchObject({ severity: "warning", line: 1 });
    }
    expect(codesFor("## Heading {.chapter .appendix}")).toHaveLength(1);
    // One role, modifiers in any order, or the same role under two of its tokens: no warning.
    for (const fence of ["::: note.insight", "::: insight.note", "::: {.sidebar .aside .example}"]) {
      expect(codesFor([fence, "Text.", ":::"].join("\n")), fence).toHaveLength(0);
    }
  });

  it("reads only listed class names as terms, and names the class to write instead of a label", () => {
    const db = openDb(":memory:");
    for (const markdown of ["::: {.note .orientation}\nText.\n:::", "## Heading {.note .orientation}"]) {
      const { issues } = validateMarkdown(db, { markdown });
      const alt = issues.find((i) => i.code === "alt-label-class");
      expect(alt, markdown).toMatchObject({ severity: "warning", line: 1, suggestion: "Write '.navigation'." });
      expect(issues.some((i) => i.code === "unknown-class"), markdown).toBe(false);
    }
    const [block] = inspectMarkdown(db, { markdown: "::: {.note .orientation}\nText.\n:::" }).blocks;
    expect(block.modifiers).toEqual([]);
    expect(block.unknown_classes).toEqual(["orientation"]);
  });

  it("notes a class name whose term has one matching its slug", () => {
    const db = openDb(":memory:");
    const preferred = (classes: string) =>
      validateMarkdown(db, { markdown: `::: {${classes}}\nText.\n:::` })
        .issues.filter((i) => i.code === "preferred-class")
        .map((i) => [i.severity, i.suggestion]);
    expect(preferred(".aside")).toEqual([["info", "Prefer '.sidebar' in new writing."]]);
    expect(preferred(".frontmatter")).toEqual([["info", "Prefer '.front-matter' in new writing."]]);
    expect(preferred(".sidebar")).toEqual([]);
    // Until the vocabulary lists insight-major as a class name, the two-class form is the only one.
    expect(preferred(".note .insight .major")).toEqual([]);
  });

  it("reads insight-major as one term, as two classes and as its own class once the vocabulary lists it", () => {
    const db = openDb(":memory:");
    const read = (classes: string) => {
      const [block] = inspectMarkdown(db, { markdown: `::: {${classes}}\nText.\n:::` }).blocks;
      return [block.modifiers, block.build_modifiers, block.unknown_classes];
    };
    expect(read(".note .insight .major")).toEqual([["insight-major"], [], []]);
    expect(read(".note .major .insight")).toEqual([["insight-major"], [], []]);
    // major means something only next to insight.
    expect(read(".note .warning .major")).toEqual([["warning"], [], ["major"]]);
    expect(read(".note .insight-major")).toEqual([[], [], ["insight-major"]]);

    db.prepare("UPDATE terms SET notations = ? WHERE slug = 'insight-major'").run(
      JSON.stringify([{ value: "insight.major" }, { value: "insight-major" }]),
    );
    expect(read(".note .insight-major")).toEqual([["insight-major"], [], []]);
    expect(read(".note .insight .major")).toEqual([["insight-major"], [], []]);
    const { issues } = validateMarkdown(db, { markdown: "::: {.note .insight .major}\nText.\n:::" });
    expect(issues.map((i) => [i.code, i.suggestion])).toEqual([["preferred-class", "Prefer '.insight-major' in new writing."]]);
  });

  it("reports no delivery role for a modifier that stands alone", () => {
    const db = openDb(":memory:");
    const [block] = inspectMarkdown(db, { markdown: "::: {.example}\nText.\n:::" }).blocks;
    expect(block.delivery_role).toBeNull();
    expect(block.modifiers).toEqual(["example"]);
  });

  it("wraps files by directory and manages front-matter AI disclosures", async () => {
    const tmp = mkdtempSync(join(tmpdir(), "iasp-mcp-test-"));
    try {
      const chaptersDir = join(tmp, "chapters");
      const articlesDir = join(tmp, "articles");
      writeFileSync(join(tmp, "dummy.txt"), "ignore");
      mkdirSync(chaptersDir, { recursive: true });
      mkdirSync(articlesDir, { recursive: true });

      const chFile = join(chaptersDir, "ch1.md");
      writeFileSync(chFile, "# Chapter 1\n\nBody text.\n", "utf8");

      const dryRun = wrapByDirectory({ path: "chapters", apply: false, rootDir: tmp });
      expect(dryRun.updated).toBe(1);
      expect(dryRun.files[0].status).toBe("would-update");

      const applied = wrapByDirectory({ path: "chapters", apply: true, rootDir: tmp });
      expect(applied.updated).toBe(1);
      expect(applied.files[0].status).toBe("updated");

      const secondPass = wrapByDirectory({ path: "chapters", apply: false, rootDir: tmp });
      expect(secondPass.updated).toBe(0);

      const artFile = join(articlesDir, "test-essay.md");
      writeFileSync(artFile, "# Test Essay\n", "utf8");

      const updated = await manageAiDisclosure({
        article: "articles/test-essay.md",
        action: "update",
        init_defaults: true,
        statement: "Drafted with an AI assistant; edited by the author.",
        rootDir: tmp,
        env: { PROVENANCE_BASE: "off" },
      });
      expect(updated.placement).toBe("inline");
      expect(updated.source).toBe("statement");
      expect(updated.printed[0]).toBe("Drafted with an AI assistant; edited by the author.");
      expect(updated.rendered_preview).toContain("AI DISCLOSURE");
      const written = readFileSync(artFile, "utf8");
      expect(written).toMatch(/^---\nai-disclosure:\n {2}statement: Drafted with an AI assistant; edited by the author.\n/);
      expect(written).toContain("# Test Essay");
      expect(existsSync(join(articlesDir, "test-essay.ai.json"))).toBe(false);
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });
});
