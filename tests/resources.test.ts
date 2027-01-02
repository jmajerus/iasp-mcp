import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { MEDIA_FETCHER } from "../src/embed-resources.js";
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
      `![a](pic.png)\n\n![b](<two words.png>)\n\n![c](${files.project}/pic.png)\n\n<img src="pic.png" alt="d">\n\n![f](data:image/png;base64,${IN})\n\n<img src=pic.png>\n\n<img src=pic.png/>\n\n<img alt=" src='pic.png'" src='pic.png'>\n`,
      "html",
    );
    expect(text.split(`data:image/png;base64,${IN}"`).length - 1).toBe(8);
    expect(text).toContain(`alt=" src='pic.png'"`);
    expect(text).not.toMatch(/<link rel="stylesheet"/);
    expect(text).toContain('[epub\\:type~="note"].reflexive {'); // in the form that finds something in HTML
    expect(text).not.toContain("[epub|");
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
    const good = await files.render(`![a](pic.png)\n\n![b](<two words.png>)\n\n<img src=pic.png>\n\n<img src="pic.png" alt="c">\n`, format);
    if (format === "epub") expect(good.text.match(/<img[^>]*media\/file/g)).toHaveLength(4);
    expect(good.bytes.includes(PNG)).toBe(true);
    expect(good.warnings).toBe("");
    const html = [`<img src="${files.outside}/pic.png">`, `<img src=${files.outside}/pic.png>`, `<video poster='${files.outside}/pic.png'></video>`, `<IMG alt="src='pic.png'" SRC="${files.outside}/pic.png">`];
    const bad = await files.render([...files.refusedImages.map((src) => `A ![x](${src}) b.`), ...html].join("\n\n"), format);
    expect(bad.text).not.toContain("OUTSIDE");
    expect(bad.bytes.includes(PNG)).toBe(false);
    expect(bad.warnings).toContain("outside the project folder");
  });

  it.each(["html", "epub", "docx"] as const)("fetches web images for %s from public addresses and the servers named", async (format) => {
    const has = (r: { bytes: Buffer; text: string }) => r.bytes.includes(PNG) || r.text.includes(IN);
    const port = files.web.split(":").pop();
    const image = (path: string, host = "127.0.0.1") => files.render(`A ![x](http://${host}:${port}${path}) b.\n`, format);
    process.env.IASP_MEDIA_HOSTS = `other.example:80, 127.0.0.1:${port}`;
    try {
      expect(has(await image("/pic.png"))).toBe(true);
      expect(has(await image("/moved.png"))).toBe(true);
      for (const refused of [await image("/away.png"), await image("/page"), await image("/pic.png", "localhost")]) {
        expect(has(refused)).toBe(false);
        expect(refused.text).not.toContain("OUTSIDE");
        expect(refused.warnings).toContain("not public web media");
      }
    } finally {
      delete process.env.IASP_MEDIA_HOSTS;
    }
    for (const host of ["127.0.0.1", "localhost", "[::1]", "2130706433"]) expect(has(await image("/pic.png", host)), host).toBe(false);
  });

  it("knows which addresses are public", async () => {
    const { isPublicAddress } = (await import(pathToFileURL(MEDIA_FETCHER).href)) as { isPublicAddress: (address: string) => boolean };
    for (const address of ["8.8.8.8", "172.32.0.1", "2606:4700::1111"]) expect(isPublicAddress(address), address).toBe(true);
    for (const address of ["10.1.2.3", "127.0.0.1", "169.254.1.1", "172.16.0.1", "192.168.1.1", "100.64.0.1", "0.0.0.0", "::1", "::", "fd00::1", "fe80::1", "::ffff:10.0.0.1", "::ffff:8.8.8.8", "64:ff9b::a00:1", "2002:a00:1::", "name"]) {
      expect(isPublicAddress(address), address).toBe(false);
    }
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
