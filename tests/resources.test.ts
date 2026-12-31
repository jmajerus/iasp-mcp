import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { type RenderFormat, renderDocument } from "../src/render.js";
import { makeProject, OUTSIDE_PNG, PNG } from "./resource-project.js";

const IN = PNG.toString("base64");
const OUT = OUTSIDE_PNG.toString("base64");

let files: Awaited<ReturnType<typeof makeProject>>;
beforeAll(async () => {
  files = await makeProject();
});
afterAll(() => files.remove());

describe("files that a document names", () => {
  it("puts the project's images into an HTML page", async () => {
    const { text, warnings } = await files.render(
      `![a](pic.png)\n\n![b](<two words.png>)\n\n![c](${files.project}/pic.png)\n\n<img src="pic.png" alt="d">\n\n![e](${files.web}/pic.png)\n\n![f](data:image/png;base64,${IN})\n`,
      "html",
    );
    expect(text.split(`data:image/png;base64,${IN}"`).length - 1).toBe(6);
    expect(text).not.toMatch(/<link rel="stylesheet"/);
    expect(warnings).toBe("");
  });

  it("leaves other files out of an HTML page", async () => {
    const markdown = [
      ...files.refusedImages.map((src) => `![x](${src})`),
      `<iframe src="${files.outside}/note.txt"></iframe>`,
      `<script src='${files.outside}/note.txt'></script>`,
      `<video poster="${files.outside}/pic.png"></video>`,
      `<style>p { background: url(${files.outside}/pic.png) }</style>`,
      `<link rel="stylesheet" href="${files.outside}/note.txt">`,
      `<iframe src=".env"></iframe>`,
      `[x]{src="${files.outside}/note.txt"}`,
      `<iframe src="${files.web}/page"></iframe>`,
    ].join("\n\n");
    const { text, warnings } = await files.render(markdown, "html");
    for (const part of [OUT, Buffer.from("OUTSIDE\n").toString("base64"), Buffer.from("HIDDEN=1\n").toString("base64"), "OUTSIDE", "HIDDEN"]) {
      expect(text).not.toContain(part);
    }
    expect(warnings).toContain("outside the project folder");
  });

  it.each(["epub", "docx"] as const)("puts only the project's images into %s", async (format) => {
    const good = await files.render(`![a](pic.png)\n\n![b](<two words.png>)\n\n<img src="pic.png" alt="c">\n`, format);
    expect(good.bytes.includes(PNG)).toBe(true);
    expect(good.warnings).toBe("");
    const html = [`<img src="${files.outside}/pic.png">`, `<img src=${files.outside}/pic.png>`, `<video poster='${files.outside}/pic.png'></video>`, `<IMG alt="src='pic.png'" SRC="${files.outside}/pic.png">`];
    const bad = await files.render([...files.refusedImages.map((src) => `A ![x](${src}) b.`), ...html].join("\n\n"), format);
    expect(bad.text).not.toContain("OUTSIDE");
    expect(bad.bytes.includes(PNG)).toBe(false);
    expect(bad.warnings).toContain("outside the project folder");
  });

  it("follows the same rule for the files that metadata names", async () => {
    const cover = (path: string) => files.render(`---\ncover-image: ${path}\n---\nText.\n`, "epub");
    expect((await cover("pic.png")).bytes.includes(PNG)).toBe(true);
    const outsideCover = await cover(`${files.outside}/pic.png`);
    expect(outsideCover.text).not.toContain("OUTSIDE");
    expect(outsideCover.warnings).toContain("cover-image");

    const cited = (path: string, format: RenderFormat) => files.render(`---\nbibliography: ${path}\n---\nText [@key1].\n`, format);
    for (const format of ["html", "md"] as const) {
      expect((await cited("refs.bib", format)).text, format).toContain("Inside Title");
      expect((await cited("../refs.bib", format)).text, format).toContain("Inside Title");
      for (const path of [`${files.outside}/refs.bib`, "../../outside/refs.bib"]) expect((await cited(path, format)).text, format).not.toContain("OUTSIDE");
    }
    // Also in a metadata block further down, and for the keys the renderer keeps for itself.
    const others = await files.render(
      `---\nbibliography: refs.bib\n---\nText [@key1].\n\n---\ncsl: ${files.outside}/style.csl\ncitation-abbreviations: ${files.outside}/box.json\niasp-ai-disclosure: ${files.outside}/box.json\nprovenance-manifest: ${files.outside}/box.json\n---\n`,
      "html",
    );
    expect(others.text).toContain("Inside Title");
    expect(others.text).not.toContain("OUTSIDE");
  });

  it.each(["md", "ghost", "html"] as const)("does not include hidden files in %s", async (format) => {
    const directives = [".env", "plain.md", ".private/note.md", `${files.project}/.env`].map((path) => `::: {.include path="${path}"}\n:::\n`);
    const outputDir = join(files.base, `hidden-${format}`);
    const { artifacts } = await renderDocument({ markdown: directives.join("\n"), formats: [format], rootDir: files.project, outputDir, returnContent: true });
    expect(artifacts[0].content).not.toContain("HIDDEN");
    // A document that is itself in a hidden folder can use that folder.
    writeFileSync(join(files.project, ".private/article.md"), `::: {.include path="${files.project}/.private/note.md"}\n:::\n`);
    const own = await renderDocument({ source: ".private/article.md", formats: [format], rootDir: files.project, outputDir, returnContent: true });
    expect(own.artifacts[0].content).toContain("HIDDEN");
  });
});
