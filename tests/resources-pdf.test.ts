import { spawnSync } from "node:child_process";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { detectToolchain, XDV_DRIVER } from "../src/render.js";
import { makeProject } from "./resource-project.js";

let files: Awaited<ReturnType<typeof makeProject>>;
beforeAll(async () => {
  files = await makeProject();
});
afterAll(() => files.remove());

describe.skipIf(!detectToolchain().xelatex.available)("files that a PDF names", () => {
  const pdf = (markdown: string) => files.render(`${markdown}\n`, "pdf");

  it("reads the project's files", async () => {
    const { text, warnings } = await pdf(`![a](pic.png)\n\n\\input{part.tex}\n\n\\newpage\n\nText $x^2$.`);
    expect(text).toContain("/Subtype/Image");
    expect(warnings).toBe("");
  }, 30_000);

  it("leaves out an image from elsewhere", async () => {
    const { text, warnings } = await pdf(files.refusedImages.map((src) => `![x](${src})`).join("\n\n"));
    expect(text).not.toContain("/Subtype/Image");
    expect(warnings).toContain("outside the project folder");
  }, 30_000);

  // The image makes Pandoc load LaTeX's graphics package.
  it.each([
    ["an absolute path", () => `\\input{${files.outside}/note.txt}`],
    ["a path up", () => "\\input{../outside/note.txt}"],
    ["a hidden file", () => "\\input{.env}"],
    ["a path in math", () => `$\\input{${files.outside}/note.txt}$`],
    ["a graphic", () => `![a](pic.png)\n\n\\includegraphics{${files.outside}/pic.png}`],
    ["a driver file", () => `\\special{pdf:fstream @a (${files.outside}/note.txt)}`],
    ["a driver image", () => `\\special{pdf:image (${files.outside}/pic.png)}`],
  ])("stops at TeX that reads %s", async (_, source) => {
    await expect(pdf(`Text.\n\n${source()}`)).rejects.toThrow(/not found|The PDF was not made/);
  }, 30_000);

  it("checks what the PDF driver is asked for", () => {
    const run = (pages: string) => spawnSync(process.execPath, [XDV_DRIVER, "-o", join(files.base, "x.pdf")], { input: pages, encoding: "utf8", env: { ...process.env, IASP_RENDER_ROOT: files.project } });
    for (const pages of [
      `pdf: fstream @a (${files.project}/part.tex)`,
      `PSfile="${files.outside}/pic.png"`,
      `ps: plotfile ${files.outside}/pic.png`,
      "dvipdfmx:config D x",
      `pdf:image (${files.outside}/pic.png)`,
      `pdf:epdf bbox 0 0 1 1 (${files.project}/linked.png)`,
      `pdf:image (${files.project}/.private/pic.png)`,
      "pdf:image <2f>",
    ]) {
      expect(run(pages).stderr, pages).toContain("The PDF was not made");
    }
    // Passed on to xdvipdfmx, which finds that these are not pages.
    for (const pages of ["dvipdfmx:config C 0x0010 ", "dvipdfmx:config z 0 ", `pdf:image page 1 (${files.project}/pic.png)`, "color push gray 0"]) {
      expect(run(pages).stderr, pages).not.toContain("The PDF was not made");
    }
  });
});
