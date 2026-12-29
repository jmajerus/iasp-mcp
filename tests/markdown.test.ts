import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { openDb } from "../src/db.js";
import { findFirstPerson } from "../src/first-person.js";
import { inspectMarkdown, manageAiDisclosure, validateMarkdown, wrapByDirectory } from "../src/markdown.js";
import { findMistypedSpans } from "../src/spans.js";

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

  it("reads fences of more than three colons, and leaves those in code alone", () => {
    const db = openDb(":memory:");
    const markdown = ":::: {.sidebar .sidebar-block}\nOne.\n\n::: {.note .insight}\nTwo.\n:::\n::::\n\n````\n```\n::: {.nonsense}\n````";
    expect(validateMarkdown(db, { markdown }).issues).toEqual([]);
    expect(inspectMarkdown(db, { markdown }).blocks).toMatchObject([
      { classes: ["sidebar", "sidebar-block"], start_line: 1, end_line: 7, children: [{ classes: ["note", "insight"] }] },
    ]);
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
    expect(preferred(".backmatter")).toEqual([["info", "Prefer '.back-matter' in new writing."]]);
    expect(preferred(".note .insight .major")).toEqual([["info", "Prefer '.insight-major' in new writing."]]);
    expect(preferred(".note .insight-major")).toEqual([]);
  });

  it("reads insight-major as one term, as its own class and as two classes", () => {
    const db = openDb(":memory:");
    const read = (classes: string) => {
      const [block] = inspectMarkdown(db, { markdown: `::: {${classes}}\nText.\n:::` }).blocks;
      return [block.modifiers, block.build_modifiers, block.unknown_classes];
    };
    expect(read(".note .insight .major")).toEqual([["insight-major"], [], []]);
    expect(read(".note .major .insight")).toEqual([["insight-major"], [], []]);
    // major means something only next to insight.
    expect(read(".note .warning .major")).toEqual([["warning"], [], ["major"]]);
    expect(read(".note .insight-major")).toEqual([["insight-major"], [], []]);

    // Only the class names the vocabulary lists count, even where one matches the term's slug.
    db.prepare("UPDATE terms SET notations = ? WHERE slug = 'insight-major'").run(JSON.stringify([{ value: "insight.major" }]));
    expect(read(".note .insight-major")).toEqual([[], [], ["insight-major"]]);
    expect(read(".note .insight .major")).toEqual([["insight-major"], [], []]);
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

describe("first-person check", () => {
  const found = (markdown: string) => findFirstPerson(markdown).map((f) => f.sentence);

  it("warns once per sentence, with the line of its first first-person word", () => {
    const db = openDb(":memory:");
    const markdown = [
      "---",
      "title: What I Saw",
      "---",
      "",
      "Children comply early. I suspect, though Winnicott did not say so, that",
      "my example can build the same structure. The rest is plain.",
      "",
      "The point is general,",
      "and it troubles me.",
    ].join("\n");
    const result = validateMarkdown(db, { markdown });
    const issues = result.issues.filter((i) => i.code === "first-person");
    expect(issues.map((i) => i.line)).toEqual([2, 5, 9]);
    expect(issues[1].message).toContain("I suspect, though Winnicott did not say so, that my example");
    expect(issues.every((i) => i.severity === "warning")).toBe(true);
    expect(result.valid).toBe(true);
  });

  it("reads the front matter readers see, and names the field", () => {
    const db = openDb(":memory:");
    const issues = (front: string) =>
      validateMarkdown(db, { markdown: `---\n${front}\n---\n\nPlain.\n` }).issues.filter((i) => i.code === "first-person");
    const found = issues('title: Why My Phone Owns Me\nauthor: I. Me\nsummary: >-\n  It is late.\n  I think so.\ndescription: He said, "I know."');
    expect(found.map((i) => i.line)).toEqual([2, 4]);
    expect(found[0].message).toBe('Line 2 (title) speaks in the first person: "Why My Phone Owns Me"');
    expect(found[1].message).toBe('Line 4 (summary) speaks in the first person: "I think so."');
    expect(issues("title: 1984\nsubtitle: World War I\nexcerpt: [I, me]")).toEqual([]);
    expect(issues("title: What I Saw\nprovenance:\n  collaboration: human")).toEqual([]);
  });

  it("reads a capitalized word in a heading as a word, and in a sentence as a name", () => {
    expect(found("## What My Father Knew")).toHaveLength(1);
    expect(found("  ## Why My Phone Owns Me")).toHaveLength(1);
    expect(found("## After My Lai")).toEqual([]);
    expect(found("## The Me Too Movement")).toEqual([]);
    expect(found("They called it the Me Generation.")).toEqual([]);
    expect(found("## A Heading\nThey called it the Me Generation.")).toEqual([]);
  });

  it("leaves out what a build stage hides, and keeps the line numbers", () => {
    const markdown = [
      "---",
      "title: T",
      "---",
      "::: {.draft}",
      "I doubt this.",
      ":::",
      "## My doubts {.draft}",
      "Plain. [Am I sure",
      "of it?]{.draft} [I am.]{.final}",
    ].join("\n");
    expect(findFirstPerson(markdown).map((s) => s.line)).toEqual([5, 7, 8, 9]);
    expect(findFirstPerson(markdown, "final").map((s) => s.line)).toEqual([9]);
    expect(findFirstPerson(markdown, "draft").map((s) => s.line)).toEqual([5, 7, 8]);
    expect(findFirstPerson("## I think [so]{.draft}", "final")).toHaveLength(1);
  });

  it("says nothing when the provenance is human only", () => {
    const db = openDb(":memory:");
    const doc = (mode: string) => `---\nprovenance:\n  collaboration: ${mode}\n---\n\nI think so.\n`;
    const codes = (mode: string) => validateMarkdown(db, { markdown: doc(mode) }).issues.map((i) => i.code);
    expect(codes("human")).toEqual([]);
    expect(codes("humanPrimary")).toEqual(["first-person"]);
  });

  it("finds the pronoun beside quotations, emphasis, names and contractions", () => {
    for (const markdown of [
      'While this was being written, I asked whether a party has ever said, "Well, you\'re right."',
      "*I* think so.",
      "It is *my own* view.",
      "**I do** hold it.",
      "In Rwanda I saw it.",
      "That's what I’ve come to believe.",
      "My own reading is narrower.",
      "They told you and me.",
      "The part I like is the type I mean.",
      "**My view:** I hold it.",
      "It is late--I know.",
      "The authors' view isn't what I hold; it's the critics' view.",
      "A [marked sentence, I think.]{.x}",
      "## What I learned",
      "::: {.note .reflexive}\nHere I am speculating.\n:::",
    ]) {
      expect(found(markdown), markdown).toHaveLength(1);
    }
  });

  it("skips numerals, initials, names and slogans", () => {
    for (const markdown of [
      "Additional *Protocol I* was adopted.",
      "Additional Protocol I was adopted.",
      "Pre-Trial Chamber I found that World War I and Part I agree.",
      "See vol. I, chap. 3, and Parts I and II.",
      "A type I, or phase I, trial.",
      "Under Elizabeth I, it changed.",
      "I. Introduction",
      "A.I. and I. F. Stone and J. I. Packer.",
      "Take I-95.",
      "Buber's I–It and I-Thou relations.",
      "# APPENDIX I — Why",
      "## **I.3 Pandemics**",
      "### Framework I (Developed)",
      "## I.",
      "An error in meiosis I spoils every gamete; in meiosis II, half.",
      "Diamminesilver(I) is linear.",
      "They carried signs reading I AM A MAN.",
      "The My Lai massacre and the Me Too movement.",
      "My Lai was a village.",
      "A coal mine.",
    ]) {
      expect(found(markdown), markdown).toEqual([]);
    }
  });

  it("skips quotations, titles, and what isn't prose", () => {
    for (const markdown of [
      'The nurse said, "I felt like I was leaving my own children behind."',
      "The nurse said, “I felt like I was leaving\nmy own children behind.”",
      "She said ‘I can’t leave my children’ and stayed.",
      "She said 'I can't leave my children' and stayed.",
      '"I began in one paragraph.\n\n"I ended in the next."',
      "> I am a block quote\nthat continues, as I do.",
      "::: {.epigraph}\nI flatter myself.\n:::",
      "She wrote *I, Claudius* and *My Struggle* and ***I and Thou***.",
      "Ask: *who or what governs my choices?*",
      "Liberty answers a different question: who or what governs my choices?",
      "- **Thoreau:** What is this law asking me to do?",
      "An order (*Get me a coffee!*) or a hedge (*I'm sorry, but...*).",
      String.raw`She said \"I agree\" and \'I do\' twice.`,
      "`I` and <!-- I --> and $I$.",
      "```\nI am code\n```",
      "It holds [@smith2020, vol. I, my translation].",
      "A [link](http://x.example/I/my).",
      "## References\n\nSmith, J. What I saw. 2020.",
    ]) {
      expect(found(markdown), markdown).toEqual([]);
    }
  });

  it("quotes the sentence it means, and in a long one the part around the word", () => {
    const [short] = findFirstPerson('He called it "reduced".[^1] The fit is my own observation. (Smith 1994) Then more.');
    expect(short.excerpt).toBe("The fit is my own observation.");
    const [long] = findFirstPerson(`${"The gap in law is real and wide, ".repeat(5)}but as I read it, ${"it is no accident, ".repeat(9)}so.`);
    expect(long.excerpt).toMatch(/^….*but as I read it, .*…$/);
    expect(long.excerpt.length).toBeLessThanOrEqual(141);
  });

  it("reads on after the reference list ends", () => {
    expect(found("## References\n\nWhat I saw.\n\n## Afterword\n\nI agree.")).toEqual(["I agree."]);
  });
});

describe("mistyped spans", () => {
  it("reports each with its line and what is wrong", () => {
    const db = openDb(":memory:");
    const markdown = [
      "---",
      "title: T",
      "---",
      '[I asked why.]{voice="conveyed" by=John Majerus}',
      "",
      "- One.",
      '- [I asked why.] {voice="conveyed"}',
      "",
      "::: {.note}",
      '[I asked why.](voice="conveyed")',
      ":::",
      "",
      "[One.",
      "",
      "Two.]{.draft}",
    ].join("\n");
    const result = validateMarkdown(db, { markdown });
    const issues = result.issues.filter((i) => i.code === "mistyped-span");
    expect(issues.map((i) => i.line)).toEqual([4, 7, 10, 15]);
    expect(issues.map((i) => /because (.*?)\. /.exec(i.message)?.[1])).toEqual([
      "its attributes can't be read",
      "there is a space between its ] and its {",
      "it has parentheses where braces belong",
      "its opening [ is missing or in another paragraph",
    ]);
    expect(issues[0].message).toContain('Readers see its brackets and attributes: [I asked why.]{voice="conveyed" by=John Majerus}');
    expect(issues[2].message).toContain("It becomes a broken link");
    expect(issues.every((i) => i.severity === "warning")).toBe(true);
    expect(result.valid).toBe(true);
  });

  it("finds the ways attributes are commonly mistyped", () => {
    for (const markdown of [
      "[a]{voice: conveyed}",
      "[a]{draft}",
      "[a]{.draft",
      "[a]{.draft, .note}",
      '[a]{voice="conveyed}',
      '[a]{"voice"="conveyed"}',
      "[a](voice=conveyed)",
      "[a](.draft)",
      "[a]\n{.draft}",
      "> [a] {.draft}",
      "[a [b](c)] {.draft}",
    ]) {
      expect(findMistypedSpans(markdown), markdown).toHaveLength(1);
    }
  });

  it("leaves spans, links, headings, code and ordinary brackets alone", () => {
    for (const markdown of [
      '[a]{.x voice="conveyed"}',
      "[a]{}",
      "[a-z]{2} and [0-9]{n}",
      "[@smith2020, p. 4] and [^1]",
      "[t](u){.x} [t](#s) [t](page.html?a=b) [t]({{meta:url}})",
      "[t][r] {.x}",
      "## About [sic] {.unnumbered}",
      "About [sic] {.unnumbered}\n===",
      "`[a] {.x}`",
      "```\n[a] {.x}\n```",
      "$x[1]{a=2}$",
      "he said [that] {sic}",
      "- [ ] a task",
      "![alt](i.png){width=50%}",
    ]) {
      expect(findMistypedSpans(markdown), markdown).toEqual([]);
    }
  });
});
