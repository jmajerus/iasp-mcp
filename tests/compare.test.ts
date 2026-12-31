import { describe, expect, it } from "vitest";
import { compareSources } from "../src/compare.js";
import { SentFiles } from "../src/sent-files.js";

const compare = (before: string, after: string, files = {}, stage?: "final" | "draft") => compareSources(before, after, new SentFiles(files), stage);
const touches = (before: string, after: string) => compare(before, after).changes.flatMap((c) => c.touches);

describe("compareSources", () => {
  it("finds nothing in the same source", () => {
    expect(compare("A.\n", "A.\n")).toEqual({ identical: true, changes: [], blank_lines_changed_at: [], line_endings_changed: false, missing_files: [] });
  });

  it("gives a changed passage its place, both texts and the words that differ", () => {
    const { changes } = compare("---\ntitle: T\n---\n\n# Tides {#t}\n\nThe tide rises twice a day.\n\nEnd.\n", "---\ntitle: T\n---\n\n# Tides {#t}\n\nNew here.\n\nThe tide falls twice a day.\n\nEnd.\n");
    expect(changes).toEqual([
      { kind: "added", before: null, after: { start_line: 7, end_line: 7, heading: "Tides" }, old_text: "", new_text: "New here.", touches: [] },
      {
        kind: "changed",
        before: { start_line: 7, end_line: 7, heading: "Tides" },
        after: { start_line: 9, end_line: 9, heading: "Tides" },
        old_text: "The tide rises twice a day.",
        new_text: "The tide falls twice a day.",
        segments: [
          { op: "same", text: "The tide " },
          { op: "removed", text: "rises" },
          { op: "added", text: "falls" },
          { op: "same", text: " twice a day." },
        ],
        touches: [],
      },
    ]);
  });

  it("gives back both texts from the segments", () => {
    const a = "One “two” three, 4.5% of [@a, p. 3].\nWrapped  line.";
    const b = "One “too” three — 4.6% of [@b, p. 3].\nWrapped line, longer.";
    const { segments } = compare(a, b).changes[0];
    const without = (op: string) => segments!.filter((s) => s.op !== op).map((s) => s.text).join("");
    expect(without("added")).toBe(a);
    expect(without("removed")).toBe(b);
  });

  it.each([
    ["a figure", "It rose 5% then.", "It rose 6% then.", ["number"]],
    ["a figure in words", "It rose for twelve years.", "It rose for thirteen years.", ["number"]],
    ["two figures that change places", "From 5 to 10 in all.", "From 10 to 5 in all.", ["number"]],
    ["a year that starts a wrapped line", "The war ended in\n1945. Then peace.", "The war ended in\n1946. Then peace.", ["number"]],
    ["a sign", "It changed by 5 points.", "It changed by -5 points.", ["number"]],
    ["words around a figure", "It rose 5% then.", "It fell 5% then.", []],
    ["a list item's own number", "3. The third point stands here", "4. The third point stands here", []],
    ["a citation's key", "So it is [@foo2020, p. 3].", "So it is [@bar2020, p. 3].", ["citation"]],
    ["a citation's page", "So it is [@foo2020, p. 3].", "So it is [@foo2020, p. 4].", ["citation"]],
    ["a citation taken out", "So it is [@foo2020, p. 3].", "So it is.", ["citation"]],
    ["words in quotation marks", "She said “it is so” then.", "She said “it was so” then.", ["quotation"]],
    ["words in straight quotation marks", 'She said "it is so" then.', 'She said "it was so" then.', ["quotation"]],
    ["a block quote", "> It is so here.", "> It was so here.", ["quotation"]],
    ["a quote marker", "<!-- quote 12 -->\n> It is so.", "<!-- quote 13 -->\n> It is so.", ["quotation"]],
    ["a link's address", "See [the page](https://a.example/1) here.", "See [the page](https://a.example/2) here.", ["link"]],
    ["a link's text", "See [the page](https://a.example/1) here.", "See [this page](https://a.example/1) here.", []],
    ["a bare address", "See https://a.example/x here.", "See https://a.example/y here.", ["link"]],
    ["an image", "![Alt](one.png)", "![Alt](two.png)", ["link"]],
    ["YAML's quotation marks", '---\ntitle: "One thing"\n---\n', '---\ntitle: "Another thing"\n---\n', []],
  ])("marks what a change to %s touches", (_, before, after, expected) => {
    expect(touches(before, after)).toEqual(expected);
  });

  it("counts everything in a passage that comes or goes", () => {
    const [change] = compare("Start.\n", "Start.\n\nIn 1945 he said “no” [@foo2020], [here](https://a.example).\n").changes;
    expect(change).toMatchObject({ kind: "added", touches: ["number", "quotation", "citation", "link"] });
  });

  it("counts what an include brings in, and names the files it lacks", () => {
    const after = 'Start.\n\n::: {.include path="part.md"}\n:::\n';
    expect(compare("Start.\n", after).missing_files).toEqual(["part.md"]);
    const { changes, missing_files } = compare("Start.\n", after, { "part.md": "In 1945 [@foo2020]." });
    expect(missing_files).toEqual([]);
    expect(changes[0].touches).toEqual(["number", "citation", "link"]);
  });

  it("says which changes the stage leaves out", () => {
    const at = (text: string) => `Start.\n\n::: {.draft}\n${text}\n:::\n`;
    expect(compare(at("A note here."), at("A note there.")).changes[0].hidden).toBe(true);
    expect(compare(at("A note here."), at("A note there."), {}, "draft").changes[0].hidden).toBeUndefined();
  });

  it("reports blank lines and line endings apart from passages", () => {
    expect(compare("A.\n\nB.\n\nC.\n", "A.\n\n\n\nB.\n\nC.\n")).toMatchObject({ identical: false, changes: [], blank_lines_changed_at: [5] });
    expect(compare("A.\n\nB.\n", "A.\r\n\r\nB.\r\n")).toMatchObject({ identical: false, changes: [], line_endings_changed: true });
    const endings = (before: string, after: string) => compare(before, after).line_endings_changed;
    expect(endings("A.\r\nB.\n", "A.\nB.\r\n")).toBe(true); // the same mixture, on other lines
    expect(endings("A.\r\n\nB.\n\nC.\n", "A.\n\r\nB.\n\nC now.\n")).toBe(true);
    expect(endings("A here.\r\n\nB.\n", "A there.\n\nB.\r\n")).toBe(true);
    // A line that comes or goes isn't a change of endings, nor is a last line that gets one.
    expect(endings("A.\r\n\nB.\n", "A.\r\n\nNew.\n\nB.\n")).toBe(false);
    expect(endings("A.\r\n\nB.\n\nC.\n", "A.\r\n\nC.\n")).toBe(false);
    expect(endings("A.\n\nB.", "A.\n\nB.\n")).toBe(false);
    expect(compare("Text here.\n\n::: note\nB.\n:::\n", "Text here now.\n::: note\nB.\n:::\n").blank_lines_changed_at).toEqual([2]);
  });

  it("says when only white space differs, and reads a code block as one passage", () => {
    expect(compare("One two\nthree.\n", "One two three.\n").changes[0].white_space_only).toBe(true);
    const { changes } = compare("```\na\n\n# b\n```\n", "```\na\n\n# c\n```\n");
    expect(changes).toHaveLength(1);
    expect(changes[0].after).toEqual({ start_line: 1, end_line: 5 });
  });

  it("shows a large rewrite as replaced instead of comparing without end", () => {
    const text = (word: string) => Array.from({ length: 3000 }, (_, i) => `${word}${i} stands here.`).join("\n\n");
    const { changes } = compare(text("a"), text("b"));
    expect(changes.filter((c) => c.kind === "removed").length).toBe(changes.filter((c) => c.kind === "added").length);
  });
});
