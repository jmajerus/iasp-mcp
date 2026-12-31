#!/usr/bin/env node
// XeTeX's output driver: checks the files its pages ask for, then runs the usual driver, xdvipdfmx.
// XeTeX sends its pages on stdin. By now every macro is expanded, so the file names are the real ones.
// Used by src/render.ts, which sets IASP_RENDER_ROOT to the project root; Pandoc sets TEXMFOUTPUT to its
// temporary folder, where it puts the document's images.
import { spawnSync } from "node:child_process";
import { readFileSync, realpathSync } from "node:fs";
import { isAbsolute, relative, resolve, sep } from "node:path";

const pages = readFileSync(0);
const text = pages.toString("latin1");
const S = "[\\s\\0]*";

function stop(what) {
  const message = `The PDF was not made: ${what}.\n`;
  process.stdout.write(message);
  process.stderr.write(message);
  process.exit(1);
}

function real(path) {
  try {
    return realpathSync(path);
  } catch {
    return null;
  }
}

function isWithin(folder, path) {
  const rel = relative(folder, path);
  return !isAbsolute(rel) && !rel.split(sep).some((part) => part.startsWith("."));
}

if (new RegExp(`pdf:${S}fstream|ps:${S}plotfile|psfile${S}=|html:${S}<${S}img`, "i").test(text)) {
  stop("its TeX asks the PDF driver to read a file");
}

// LaTeX packages set the driver's number options this way; its other options name files and programs.
for (const [setting] of text.matchAll(new RegExp(`dvipdfmx:${S}config[^]{0,8}`, "gi"))) {
  if (!new RegExp(`config${S}[Cdgrz][\\s\\0]`).test(setting)) stop("its TeX changes the PDF driver's settings");
}

const folders = [process.env.IASP_RENDER_ROOT, process.env.TEXMFOUTPUT].filter(Boolean).map(real).filter(Boolean);
for (const { index } of text.matchAll(new RegExp(`pdf:${S}(?:image|img|epdf)`, "gi"))) {
  const name = /^[^(<]*\(([^()\\]+)\)/.exec(text.slice(index, index + 8192))?.[1];
  const path = name && real(resolve(Buffer.from(name, "latin1").toString("utf8")));
  if (!path || !folders.some((folder) => isWithin(folder, path))) {
    stop("its TeX includes an image that was not found, is hidden, or is outside the project folder");
  }
}

// -q and -E are what XeTeX gives xdvipdfmx when no other driver is named.
const result = spawnSync("xdvipdfmx", ["-q", "-E", ...process.argv.slice(2)], { input: pages, stdio: ["pipe", "inherit", "inherit"] });
if (result.error) stop(`xdvipdfmx could not be run (${result.error.message})`);
process.exit(result.status ?? 1);
