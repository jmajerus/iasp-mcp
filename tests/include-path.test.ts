import { mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { openDb } from "../src/db.js";
import { resolveIncludePath } from "../src/include-path.js";
import { inspectMarkdown, validateMarkdown } from "../src/markdown.js";
import { ASSETS_DIR, renderDocument } from "../src/render.js";

// base/
//   project/            the project root
//     articles/         the document's folder, with sibling.md
//     parts/ it's parts/ mixed/ links ...
//   project-notes/      outside, though its name starts like the project's
let base: string;
let project: string;
let outside: string;

beforeAll(() => {
  base = realpathSync(mkdtempSync(join(tmpdir(), "iasp-include-")));
  project = join(base, "project");
  outside = join(base, "project-notes");
  for (const dir of ["project/articles", "project/parts", "project/it's parts", "project/mixed", "project-notes/more"]) {
    mkdirSync(join(base, dir), { recursive: true });
  }
  const files: Record<string, string> = {
    "project/articles/sibling.md": "Text beside the article.\n",
    "project/parts/one.md": "Text of part one.\n",
    "project/parts/nested.md": '::: {.include path="parts/one.md"}\n:::\n',
    "project/parts/nested-out.md": '::: {.include path="../project-notes/note.md"}\n:::\n',
    "project/it's parts/it's one.md": "Text with a quoted path.\n",
    "project/it's parts/é ’two’.md": "Text with a typographic path.\n",
    "project/mixed/kept.md": "Text kept from the folder.\n",
    "project/mixed/.hidden.md": "Hidden text.\n",
    "project/parts/parent.md": '::: {.include path="beside.md"}\n:::\n',
    "project/parts/beside.md": "Text beside the parent.\n",
    "project/list.txt": "parts/one.md\n",
    "project-notes/note.md": "Outside text.\n",
    "project-notes/more/note.md": "Outside text.\n",
    "project-notes/list.txt": "parts/one.md\n",
  };
  for (const [name, text] of Object.entries(files)) writeFileSync(join(base, name), text);
  symlinkSync("parts/one.md", join(project, "link-in.md"));
  symlinkSync("parts/parent.md", join(project, "link-parent.md"));
  symlinkSync("parts", join(project, "folder-in"));
  symlinkSync("../project-notes/note.md", join(project, "link-out.md"));
  symlinkSync("link-out.md", join(project, "link-link-out.md"));
  symlinkSync("../project-notes", join(project, "folder-out"));
  symlinkSync("../../project-notes/note.md", join(project, "mixed/linked.md"));
  symlinkSync(project, join(base, "project-alias"));
});

afterAll(() => rmSync(base, { recursive: true, force: true }));

const include = (attrs: string) => `::: {.include ${attrs}}\n:::\n`;
const PART = "Text of part one.";

const allowed = (): [string, string][] => [
  ["parts/one.md", PART],
  ["./parts/../parts/one.md", PART],
  [join(project, "parts/one.md"), PART],
  [join(base, "project-alias/parts/one.md"), PART],
  ["parts/nested.md", PART],
  ["it's parts/it's one.md", "Text with a quoted path."],
  ["it's parts/é ’two’.md", "Text with a typographic path."],
  ["link-in.md", PART],
  ["folder-in/one.md", PART],
];

const refused = (): string[] => [
  join(outside, "note.md"),
  "../project-notes/note.md",
  "parts/../../project-notes/note.md",
  "link-out.md",
  "link-link-out.md",
  "folder-out/note.md",
  "folder-out/more/note.md",
  "parts/nope.md",
  join(outside, "nope.md"),
];

async function render(markdown: string, format: "md" | "ghost" | "html", rootDir = project) {
  const article = join(project, "articles/article.md");
  writeFileSync(article, markdown);
  const result = await renderDocument({ source: article, formats: [format], rootDir, outputDir: join(base, "out"), returnContent: true });
  const { content = "", warnings } = result.artifacts[0];
  return { content, warnings };
}

const count = (text: string, part: string) => text.split(part).length - 1;

describe("include paths", () => {
  it("resolves targets in the project or the document's folder, and no others", () => {
    const folders = { rootDir: project, sourceDir: join(project, "articles") };
    for (const [target] of allowed()) {
      const found = resolveIncludePath(target, folders);
      expect(found && readFileSync(found, "utf8"), target).toBeTruthy();
    }
    for (const target of [...refused(), "bad\0name.md"]) expect(resolveIncludePath(target, folders), target).toBeNull();

    expect(resolveIncludePath("sibling.md", folders)).toBe(join(project, "articles/sibling.md"));
    // From an included file's folder the same limits hold.
    const nested = { ...folders, currentDir: join(project, "parts") };
    expect(resolveIncludePath("one.md", nested)).toBe(join(project, "parts/one.md"));
    expect(resolveIncludePath("../../project-notes/note.md", nested)).toBeNull();
    // A document outside the project root can still use its own folder.
    const elsewhere = { rootDir: outside, sourceDir: join(project, "articles") };
    expect(resolveIncludePath("sibling.md", elsewhere)).toBe(join(project, "articles/sibling.md"));
    expect(resolveIncludePath("../parts/one.md", elsewhere)).toBeNull();
  });

  it.each(["md", "ghost", "html"] as const)("inserts files from the project in %s", async (format) => {
    // The Pandoc filter leaves an include inside an included file as it is.
    const targets = allowed().filter(([target]) => format !== "html" || target !== "parts/nested.md");
    const { content } = await render(targets.map(([target]) => include(`path="${target}"`)).join("\n"), format);
    const text = content.replaceAll("&#39;", "'");
    for (const expected of new Set(targets.map(([, t]) => t))) {
      expect(count(text, expected), expected).toBe(targets.filter(([, t]) => t === expected).length);
    }
    expect(text).not.toMatch(/include not found|could not be inserted/);
  });

  it.each(["md", "ghost", "html"] as const)("inserts nothing from outside the project in %s", async (format) => {
    const targets = [...refused(), ...(format === "html" ? [] : ["parts/nested-out.md"])];
    const { content, warnings } = await render(targets.map((target) => include(`path="${target}"`)).join("\n"), format);
    expect(content).not.toContain("Outside text");
    expect(count(content.replace(/\s+/g, " "), format === "html" ? "could not be inserted here" : "include not found")).toBe(targets.length);
    // A missing file and one outside the project read the same.
    const reasons = warnings.map((w) => w.replace(/'.*'|unable to read .*: /g, "")).filter((w) => /include/.test(w));
    expect(reasons).toHaveLength(targets.length);
    if (format !== "html") expect(new Set(reasons).size).toBe(1);
  });

  it("applies the same limits to every way the Pandoc filter names files", async () => {
    const inside = await render(
      [
        include(`dir="it's parts"`),
        include('path="mixed"'),
        include('dir="mixed" list="names"'),
        include('sequence="parts/one.md, link-in.md"'),
        include('sequence-file="list.txt"'),
        include('path="parts/one.md" mode="code"'),
      ].join("\n"),
      "html",
    );
    for (const expected of ["Text with a quoted path.", "Text with a typographic path.", "Text kept from the folder."]) {
      expect(count(inside.content, expected), expected).toBe(1);
    }
    expect(count(inside.content, PART)).toBe(4);
    expect(inside.content).toMatch(/<li>kept<\/li>/);
    expect(inside.content).not.toMatch(/Outside text|Hidden text|linked/);

    const outsideTargets = [
      include(`dir="${outside}"`),
      include('dir="folder-out"'),
      include('path="../project-notes/"'),
      include('dir="../project-notes" list="names"'),
      include('sequence="../project-notes/note.md,link-out.md"'),
      include('sequence-file="../project-notes/list.txt"'),
      include('path="link-out.md" mode="code"'),
    ];
    const out = await render(outsideTargets.join("\n"), "html");
    expect(out.content).not.toMatch(/Outside text|<li>/);
    expect(out.content).not.toContain(PART);
  });

  it.each(["md", "ghost"] as const)("starts a linked file's own includes from the folder it is really in, in %s", async (format) => {
    expect((await render(include('path="link-parent.md"'), format)).content).toContain("Text beside the parent.");
  });

  it("reads a folder with non-ASCII file names whatever the locale", async () => {
    const previous = process.env.LC_ALL;
    process.env.LC_ALL = "C";
    try {
      const { content } = await render(include(`dir="it's parts"`) + "\n" + include(`path="it's parts/é ’two’.md"`), "html");
      expect(count(content, "Text with a typographic path.")).toBe(2);
    } finally {
      if (previous === undefined) delete process.env.LC_ALL;
      else process.env.LC_ALL = previous;
    }
  });

  it("lets a document outside the project root use its own folder in HTML", async () => {
    const markdown = [include(`path="${join(project, "articles/sibling.md")}"`), include(`path="${join(project, "parts/one.md")}"`)].join("\n");
    const { content } = await render(markdown, "html", outside);
    expect(content).toContain("Text beside the article.");
    expect(content).not.toContain(PART);
  });

  it("starts inline Markdown's includes from the project root, not the output folder", async () => {
    const outputDir = join(base, "elsewhere");
    mkdirSync(outputDir, { recursive: true });
    writeFileSync(join(outputDir, "other.md"), "Another render.\n");
    const markdown = [include('path="parts/one.md"'), include('path="other.md"'), include(`path="${join(outputDir, "other.md")}"`)].join("\n");
    const result = await renderDocument({ markdown, formats: ["md", "html"], rootDir: project, outputDir, outputBasename: "inline", returnContent: true });
    for (const artifact of result.artifacts) {
      expect(artifact.content, artifact.format).toContain(PART);
      expect(artifact.content, artifact.format).not.toContain("Another render.");
    }
    expect(readdirSync(outputDir).sort()).toEqual(["inline.html", "inline.md", "other.md"]);
  });

  it("reports the same targets as missing in validation and inspection", () => {
    const db = openDb(":memory:");
    const ok = allowed().map(([target]) => target);
    const markdown = [...ok, ...refused()].map((target) => include(`path="${target}"`)).join("\n");
    const missing = validateMarkdown(db, { markdown, rootDir: project }).issues.filter((i) => i.code === "missing-include");
    expect(missing).toHaveLength(refused().length);
    expect(inspectMarkdown(db, { markdown, rootDir: project }).includes.map((i) => i.exists)).toEqual([
      ...ok.map(() => true),
      ...refused().map(() => false),
    ]);
    db.close();
  });

  it("looks files up with Pandoc's functions in every Lua filter", () => {
    const filters = readdirSync(join(ASSETS_DIR, "lua"), { recursive: true, encoding: "utf8" }).filter((f) => f.endsWith(".lua"));
    expect(filters).toContain(join("iasp", "include.lua"));
    for (const file of filters) expect(readFileSync(join(ASSETS_DIR, "lua", file), "utf8"), file).not.toMatch(/io\.popen|os\.execute/);
  });
});
