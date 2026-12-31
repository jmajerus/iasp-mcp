import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { renderDocument, type RenderFormat } from "../src/render.js";

// A 1x1 PNG. The one outside the project has other bytes after its end, to tell the two apart.
export const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGNgZGIGAAAOAAfXb+R4AAAAAElFTkSuQmCC", "base64");
export const OUTSIDE_PNG = Buffer.concat([PNG, Buffer.from("OUTSIDE")]);
const BIB = (title: string) => `@book{key1, title={${title}}, author={Doe, Jane}, year={2001}}\n`;

/** A project with a few files, a folder beside it, and a web server with one image. */
export async function makeProject() {
  const base = realpathSync(mkdtempSync(join(tmpdir(), "iasp-resources-")));
  const project = join(base, "project");
  const outside = join(base, "outside");
  for (const dir of ["project/articles", "project/.private", "outside"]) mkdirSync(join(base, dir), { recursive: true });
  const files: Record<string, string | Buffer> = {
    "project/pic.png": PNG,
    "project/two words.png": PNG,
    "project/.env": "HIDDEN=1\n",
    "project/.private/note.md": "HIDDEN\n",
    "project/.private/pic.png": OUTSIDE_PNG,
    "project/refs.bib": BIB("Inside Title"),
    "project/part.tex": "Inside part.\n",
    "outside/pic.png": OUTSIDE_PNG,
    "outside/note.txt": "OUTSIDE\n",
    "outside/refs.bib": BIB("OUTSIDE Title"),
    "outside/style.csl": "OUTSIDE",
    "outside/box.json": JSON.stringify({ paragraphs: ["OUTSIDE"], position: "top" }),
  };
  for (const [name, data] of Object.entries(files)) writeFileSync(join(base, name), data);
  symlinkSync("../outside/pic.png", join(project, "linked.png"));
  symlinkSync(".env", join(project, "plain.md"));
  const server = createServer((req, res) => {
    const image = req.url === "/pic.png";
    res.writeHead(image ? 200 : 404, { "content-type": image ? "image/png" : "text/plain" }).end(image ? PNG : "OUTSIDE");
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  const web = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  let jobs = 0;

  /** Renders an article in the project; `text` is everything readable in the output. */
  async function render(markdown: string, format: RenderFormat) {
    const outputDir = join(base, `out${++jobs}`);
    const article = join(project, `articles/article-${jobs}.md`);
    writeFileSync(article, markdown);
    const { artifacts } = await renderDocument({ source: article, formats: [format], rootDir: project, outputDir, outputBasename: "o", optimizePdf: false });
    const path = join(outputDir, `o.${format}`);
    const bytes = format === "epub" || format === "docx" ? spawnSync("unzip", ["-p", path]).stdout : readFileSync(path);
    return { bytes, text: bytes.toString("latin1"), warnings: artifacts[0].warnings.join("\n") };
  }

  return {
    base,
    project,
    outside,
    web,
    render,
    refusedImages: [`${outside}/pic.png`, "../outside/pic.png", "linked.png", ".private/pic.png", encodeURIComponent(`${outside}/pic.png`), `file://${outside}/pic.png`],
    remove() {
      server.close();
      rmSync(base, { recursive: true, force: true });
    },
  };
}
