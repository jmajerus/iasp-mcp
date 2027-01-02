import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { basename, delimiter, dirname, extname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { PROJECT_ROOT } from "./db.js";
import { type BibliographyReport, bibliographyFileKeys, bibtexKeys, fetchBibliography } from "./bibliography.js";
import { citedKeys, resolveCitations } from "./citeproc.js";
import { resolveCslPath } from "./csl.js";
import { embedResources } from "./embed-resources.js";
import { resolveIncludePath } from "./include-path.js";
import { type DocumentCredit, resolveAiDisclosure } from "./ai-credit.js";
import { type AiDisclosureMetadata, extractFrontmatter, leadingTitleH1, renderCleanMarkdown, renderGhostMarkdown } from "./ghost.js";
import {
  buildProvenanceManifest,
  fetchQuotes,
  type ProvenanceManifest,
  scanMarkdownProvenanceSeeds,
  terminologyPublicBase,
} from "./provenance.js";
import { checkQuotes } from "./quote-check.js";
import { ToolError } from "./queries.js";

export const DEMO_ARTICLE_PATH = resolve(PROJECT_ROOT, "demo/essay-on-attentive-reading.md");
export const ASSETS_DIR = resolve(PROJECT_ROOT, "assets");
export const LUA_SEMANTICS_FILTER = resolve(ASSETS_DIR, "lua/iasp-semantics.lua");
export const LUA_TITLE_FILTER = resolve(ASSETS_DIR, "lua/title_from_first_heading.lua");
/** HTML and PDF, which show the title above the text. */
export const LUA_TITLE_ONCE_FILTER = resolve(ASSETS_DIR, "lua/title_once.lua");
export const LUA_RUNNING_HEADERS_FILTER = resolve(ASSETS_DIR, "lua/running_headers.lua");
export const LUA_AI_DISCLOSURE_FILTER = resolve(ASSETS_DIR, "lua/ai_disclosure.lua");
export const LUA_RESOURCES_FILTER = resolve(ASSETS_DIR, "lua/resources.lua");
export const CSS_SHARED = resolve(ASSETS_DIR, "styles/styles-shared.css");
export const CSS_HTML = resolve(ASSETS_DIR, "styles/styles.css");
export const CSS_EPUB = resolve(ASSETS_DIR, "styles/styles-epub.css");
export const LATEX_DIR = resolve(ASSETS_DIR, "latex");
export const XDV_DRIVER = resolve(LATEX_DIR, "xdv-driver.mjs");
export const PDF_HEADER = resolve(LATEX_DIR, "pdf-header.tex");
export const BOX_BLOCKQUOTE = resolve(LATEX_DIR, "box-blockquote.tex");

export const RENDER_FORMATS = ["md", "ghost", "html", "pdf", "pdf-print", "epub", "docx", "rtf"] as const;
export type RenderFormat = (typeof RENDER_FORMATS)[number];

export interface ToolchainStatus {
  pandoc: { available: boolean; version?: string };
  xelatex: { available: boolean; version?: string };
  qpdf: { available: boolean; version?: string };
  epubcheck: { available: boolean; version?: string };
}

let cachedToolchain: ToolchainStatus | null = null;

function runEpubcheck(args: string[], timeout = 30_000) {
  const jarPath = "/usr/share/java/epubcheck.jar";
  if (existsSync(jarPath)) {
    return spawnSync("java", ["-jar", jarPath, ...args], { encoding: "utf8", timeout });
  }
  return spawnSync("epubcheck", args, { encoding: "utf8", timeout });
}

export function detectToolchain(force = false): ToolchainStatus {
  if (cachedToolchain && !force) return cachedToolchain;
  const probe = (cmd: string, args = ["--version"]): { available: boolean; version?: string } => {
    const res = spawnSync(cmd, args, { encoding: "utf8", timeout: 5000 });
    if (res.error || res.status !== 0) return { available: false };
    const firstLine = (res.stdout || res.stderr || "").split(/\r?\n/).find((l) => l.trim().length > 0)?.trim();
    return { available: true, ...(firstLine ? { version: firstLine } : {}) };
  };
  const probeEpubcheck = (): { available: boolean; version?: string } => {
    const res = runEpubcheck(["--version"], 5000);
    if (res.error) return { available: false };
    const out = (res.stdout || res.stderr || "").trim();
    if (!out || out.includes("not found")) return { available: false };
    const firstLine = out.split(/\r?\n/).find((l) => l.trim().length > 0)?.trim();
    return { available: true, ...(firstLine ? { version: firstLine } : {}) };
  };
  cachedToolchain = {
    pandoc: probe("pandoc"),
    xelatex: probe("xelatex"),
    qpdf: probe("qpdf"),
    epubcheck: probeEpubcheck(),
  };
  return cachedToolchain;
}

export interface RenderDocumentOptions {
  source?: string;
  markdown?: string;
  title?: string;
  formats?: RenderFormat[];
  outputDir?: string;
  outputBasename?: string;
  stage?: "final" | "draft";
  bibliography?: string;
  bibtexContent?: string;
  csl?: string;
  aiMetadata?: AiDisclosureMetadata;
  /** Who contributed, from whoever keeps the source; replaces the source's own disclosure (ai-credit.ts). */
  credit?: DocumentCredit;
  provenanceManifest?: ProvenanceManifest;
  optimizePdf?: boolean;
  validateEpub?: boolean;
  returnContent?: boolean;
  rootDir?: string;
  /** Ghost only: keep the body's leading `# Title` H1 (stripped by default because Ghost has its own title field). */
  keepTitleH1?: boolean;
  /** Base URLs under which the render directory is served at `/renders/` (see server.ts). */
  urls?: RenderUrlBases;
  /** Settings for the quote-mcp, holdings-mcp, and corpus-mcp lookups (default: process.env). */
  env?: NodeJS.ProcessEnv;
}

export interface RenderUrlBases {
  /** LAN base, e.g. http://iasp-mcp.localdomain:8000 */
  lan?: string;
  /** Public base through the tunnel (Cloudflare Access required), e.g. https://iasp.example.org */
  public?: string;
}

export interface RenderedArtifact {
  format: RenderFormat;
  output_path: string;
  bytes: number;
  warnings: string[];
  /** The file on the LAN: `<lan base>/renders/<path under the render directory>`. */
  url?: string;
  /** The same file through the tunnel (needs a Cloudflare Access login). */
  public_url?: string;
  linearized?: boolean;
  epubcheck_passed?: boolean;
  content?: string;
}

export const PANDOC_READER = "markdown+citations+fancy_lists+fenced_divs+header_attributes+link_attributes+smart";

/**
 * Where renders are written. The base is IASP_RENDER_DIR (default `build/renders` under the project root).
 * A relative `outputDir` is a subdirectory of that base and may not climb out of it with `..`;
 * an absolute `outputDir` is used as given.
 */
export function renderBaseDir(rootDir: string = PROJECT_ROOT): string {
  return resolve(rootDir, process.env.IASP_RENDER_DIR ?? "build/renders");
}

/** `<base>/renders/<path>` for a file inside the render directory; undefined for one outside it. */
export function renderUrl(base: string | undefined, renderDir: string, filePath: string): string | undefined {
  if (!base) return undefined;
  const rel = relative(renderDir, filePath);
  if (!rel || rel === ".." || rel.startsWith(`..${sep}`) || isAbsolute(rel)) return undefined;
  return `${base.replace(/\/+$/, "")}/renders/${rel.split(sep).map(encodeURIComponent).join("/")}`;
}

export function resolveOutputDir(rootDir: string, outputDir?: string): string {
  const base = renderBaseDir(rootDir);
  if (!outputDir?.trim()) return base;
  if (isAbsolute(outputDir)) return resolve(outputDir);
  const target = resolve(base, outputDir);
  const rel = relative(base, target);
  if (rel === ".." || rel.startsWith(`..${sep}`) || isAbsolute(rel)) {
    throw new ToolError(`output_dir '${outputDir}' escapes the render directory (${base}); use a subdirectory or an absolute path.`);
  }
  return target;
}

/** Pandoc's Lua functions can't read a folder's non-ASCII file names in the C locale, which a service may run in. */
function pandocEnv(): NodeJS.ProcessEnv {
  const locale = process.env.LC_ALL || process.env.LC_CTYPE || process.env.LANG || "";
  return /utf-?8/i.test(locale) ? process.env : { ...process.env, LC_ALL: "C.UTF-8" };
}

/**
 * XeLaTeX's settings: TeX opens only files under the working directory and Pandoc's temporary folder, by paths
 * without `..` or hidden names, and runs no commands. TEXINPUTS is where it finds our own `latex/` files.
 * The driver makes the same check on what the PDF itself includes.
 */
function texEnv(rootDir: string): NodeJS.ProcessEnv {
  return {
    openin_any: "p",
    openout_any: "p",
    shell_escape: "f",
    TEXINPUTS: `${ASSETS_DIR}${delimiter}${process.env.TEXINPUTS ?? ""}`,
    IASP_RENDER_ROOT: rootDir,
  };
}

/** The value of XeTeX's -output-driver, which it passes to a shell. It must start with an unquoted absolute path. */
function xdvDriverCommand(): string {
  if (process.platform === "win32") {
    return `${process.env.SystemRoot ?? "C:\\Windows"}\\System32\\cmd.exe /c call "${process.execPath}" "${XDV_DRIVER}"`;
  }
  const quote = (path: string) => `'${path.replaceAll("'", "'\\''")}'`;
  return `/usr/bin/env ${quote(process.execPath)} ${quote(XDV_DRIVER)}`;
}

export async function renderDocument(options: RenderDocumentOptions = {}) {
  const rootDir = options.rootDir ?? PROJECT_ROOT;
  const formats: RenderFormat[] = options.formats?.length ? options.formats : ["md", "html", "ghost"];
  const stage = options.stage ?? "final";
  const outDir = resolveOutputDir(rootDir, options.outputDir);
  mkdirSync(outDir, { recursive: true });
  // This server renders several documents at once, all in one folder.
  const tempFile = (name: string) => resolve(outDir, `.tmp-${randomUUID()}-${name}`);

  let inputPath: string;
  let tempBibPath: string | null = null;
  let tempFetchedBibPath: string | null = null;
  let tempProvenancePath: string | null = null;
  let tempDisclosurePath: string | null = null;
  let rawMarkdown: string;
  let aiMetadata: AiDisclosureMetadata | undefined = options.aiMetadata;
  let aiMetadataFromSidecar = false;

  const inline = options.markdown !== undefined;
  if (options.markdown !== undefined) {
    // Pandoc reads inline Markdown from stdin; this path only names the outputs.
    rawMarkdown = options.markdown;
    const stem = options.outputBasename ?? "inline-document";
    inputPath = resolve(outDir, `.tmp-${stem}-${process.pid}.md`);
  } else {
    const srcSpec = options.source?.trim() || "demo";
    inputPath =
      srcSpec === "demo"
        ? DEMO_ARTICLE_PATH
        : srcSpec === "interop" || srcSpec === "interoperability"
          ? resolve(rootDir, "demo/interoperability-essay.md")
          : resolve(rootDir, srcSpec);
    if (!existsSync(inputPath)) {
      throw new ToolError(`Source file not found: ${srcSpec}`);
    }
    rawMarkdown = readFileSync(inputPath, "utf8");
    const sidecarPath = inputPath.replace(/\.(md|markdown)$/i, ".ai.json");
    if (!aiMetadata && existsSync(sidecarPath)) {
      try {
        aiMetadata = JSON.parse(readFileSync(sidecarPath, "utf8")) as AiDisclosureMetadata;
        aiMetadataFromSidecar = true;
      } catch {
        aiMetadata = undefined;
      }
    }
  }

  if (options.bibtexContent?.trim()) {
    const cleanedBib = options.bibtexContent
      .trim()
      .replace(/^#.*?\n+/m, "")
      .replace(/^```(?:bibtex)?\s*\n?/i, "")
      .replace(/\n?```\s*$/i, "");
    tempBibPath = tempFile("refs.bib");
    writeFileSync(tempBibPath, `${cleanedBib}\n`, "utf8");
  }

  // Inline Markdown has no folder of its own, so its paths start from the project root, as in validate_markdown.
  const sourceDir = inline ? rootDir : dirname(inputPath);
  const { frontmatter } = extractFrontmatter(rawMarkdown);
  const baseStem =
    options.outputBasename ??
    basename(inputPath, extname(inputPath))
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "");
  const givenTitle = options.title ?? frontmatter.title;
  const docTitle = givenTitle ?? leadingTitleH1(rawMarkdown) ?? baseStem;
  const docLang = frontmatter.lang ?? "en";

  const env = options.env ?? process.env;
  const quoteLookup = options.provenanceManifest
    ? undefined
    : await fetchQuotes([...scanMarkdownProvenanceSeeds(rawMarkdown).quoteMarkers.keys()], env);
  const provenanceManifest = options.provenanceManifest ?? (await buildProvenanceManifest(rawMarkdown, env, quoteLookup));
  const { lookup: _lookup, ...quoteReport } = await checkQuotes(rawMarkdown, { env, lookup: quoteLookup });
  if (Object.keys(provenanceManifest.quotes).length > 0 || Object.keys(provenanceManifest.concepts).length > 0) {
    tempProvenancePath = tempFile("provenance.json");
    writeFileSync(tempProvenancePath, JSON.stringify(provenanceManifest), "utf8");
  }

  // What to print about AI involvement, and where (front-matter `ai-disclosure` / `provenance`, or the legacy sidecar).
  const disclosure = await resolveAiDisclosure({
    markdown: rawMarkdown,
    legacy: aiMetadata,
    legacyFromSidecar: aiMetadataFromSidecar,
    env,
    ...(options.credit ? { credit: options.credit } : {}),
  });
  const disclosureBlock = { paragraphs: disclosure.paragraphs, variant: disclosure.variant, position: disclosure.position };
  if (disclosure.position) {
    tempDisclosurePath = tempFile("ai-disclosure.json");
    writeFileSync(tempDisclosurePath, JSON.stringify(disclosureBlock), "utf8");
  }

  const toolchain = detectToolchain();
  const artifacts: RenderedArtifact[] = [];
  const renderDir = renderBaseDir(rootDir);
  const located = (outPath: string) => {
    const displayPath = relative(rootDir, outPath);
    const url = renderUrl(options.urls?.lan, renderDir, outPath);
    const publicUrl = renderUrl(options.urls?.public, renderDir, outPath);
    return {
      output_path: displayPath.startsWith("..") ? outPath : displayPath || outPath,
      ...(url ? { url } : {}),
      ...(publicUrl ? { public_url: publicUrl } : {}),
    };
  };
  let bibliographyReport: BibliographyReport | undefined;
  // An output named like the source (`output_dir` = the source's folder) gets `-rendered` so the source is never overwritten.
  // Compared as files, not path strings: on a case-insensitive filesystem the lower-cased stem of `Review.md` is the same file.
  const sourceStat = inline ? null : statSync(inputPath);
  const isSource = (path: string) => {
    if (!sourceStat) return false;
    if (path === resolve(inputPath)) return true;
    try {
      const st = statSync(path);
      return st.dev === sourceStat.dev && st.ino === sourceStat.ino;
    } catch {
      return false; // nothing there yet
    }
  };
  const outputFor = (name: string): { outPath: string; renamed?: string } => {
    const outPath = resolve(outDir, name);
    if (!isSource(outPath)) return { outPath };
    // The fallback can name the source too (another link to it, or a case-folded alias): take the first that doesn't.
    const ext = extname(name);
    const stem = name.slice(0, name.length - ext.length);
    let renamedPath = resolve(outDir, `${stem}-rendered${ext}`);
    for (let n = 2; isSource(renamedPath); n++) renamedPath = resolve(outDir, `${stem}-rendered-${n}${ext}`);
    return {
      outPath: renamedPath,
      renamed: `The output would have overwritten the source ${basename(inputPath)}, so it was written to ${basename(renamedPath)}.`,
    };
  };

  try {
    let bibliographyPath: string | undefined;
    const bibWarnings: string[] = [];
    if (tempBibPath) {
      bibliographyPath = tempBibPath;
    } else if (options.bibliography) {
      bibliographyPath = resolve(rootDir, options.bibliography);
      if (!existsSync(bibliographyPath)) throw new ToolError(`Bibliography file not found: ${options.bibliography}`);
    } else if (frontmatter.bibliography) {
      for (const target of [resolve(sourceDir, frontmatter.bibliography), frontmatter.bibliography, join("demo", frontmatter.bibliography)]) {
        bibliographyPath ??= resolveIncludePath(target, { rootDir, sourceDir }) ?? undefined;
      }
      if (!bibliographyPath) {
        bibWarnings.push(
          `The frontmatter bibliography '${frontmatter.bibliography}' was not found, is hidden, or is outside the project folder and the document's folder.`,
        );
      }
    }

    // Entries for cited keys the author's bibliography lacks, from holdings-mcp (Zotero) and corpus-mcp (Calibre).
    const bibliographyPaths = bibliographyPath ? [bibliographyPath] : [];
    const cited = citedKeys(extractFrontmatter(rawMarkdown).bodyLines.join("\n"));
    const citedAll = [...cited.bracketed, ...cited.narrative];
    if (citedAll.length) {
      const authorKeys = tempBibPath
        ? bibtexKeys(readFileSync(tempBibPath, "utf8"))
        : bibliographyPath
          ? bibliographyFileKeys(bibliographyPath)
          : new Set<string>();
      if (authorKeys === null) {
        bibWarnings.push(`Could not read the keys of ${relative(rootDir, bibliographyPath!)}, so no missing entries were fetched.`);
      } else {
        const fetched = await fetchBibliography(citedAll, { authorKeys, required: cited.bracketed, env });
        bibliographyReport = fetched.report;
        if (fetched.items.length) {
          tempFetchedBibPath = tempFile("refs-fetched.json");
          writeFileSync(tempFetchedBibPath, JSON.stringify(fetched.items), "utf8");
          bibliographyPaths.push(tempFetchedBibPath);
        }
      }
    }
    if (bibWarnings.length) {
      bibliographyReport ??= { sources: {}, missing: [], ambiguous: [], unfiled: [], warnings: [] };
      bibliographyReport.warnings.unshift(...bibWarnings);
    }
    const cslPath = options.csl ? resolveCslPath(options.csl, rootDir) : undefined;

    const citeOptions = {
      bibliographyPaths,
      cslPath,
      lang: docLang,
      cwd: rootDir,
      pandocAvailable: toolchain.pandoc.available,
    };

    for (const format of formats) {
      const renderWarnings: string[] = [];
      const onWarning = (message: string) => renderWarnings.push(message);
      if (format === "md") {
        const cited = resolveCitations(
          renderCleanMarkdown(rawMarkdown, {
            rootDir,
            baseDir: sourceDir,
            stage,
            disclosure: disclosureBlock,
            provenanceManifest,
            termBase: terminologyPublicBase(env) ?? null,
            onWarning,
          }),
          citeOptions,
        );
        const mdContent = cited.content;
        const { outPath, renamed } = outputFor(`${baseStem}.md`);
        writeFileSync(outPath, mdContent, "utf8");
        artifacts.push({
          format: "md",
          ...located(outPath),
          bytes: Buffer.byteLength(mdContent, "utf8"),
          warnings: [...(renamed ? [renamed] : []), ...renderWarnings, ...cited.warnings],
          ...(options.returnContent ? { content: mdContent } : {}),
        });
        continue;
      }

      if (format === "ghost") {
        const cited = resolveCitations(
          renderGhostMarkdown(rawMarkdown, {
            rootDir,
            baseDir: sourceDir,
            stage,
            disclosure: disclosureBlock,
            provenanceManifest,
            keepTitleH1: options.keepTitleH1,
            termBase: terminologyPublicBase(env) ?? null,
            onWarning,
          }),
          citeOptions,
        );
        const ghostContent = cited.content;
        const { outPath, renamed } = outputFor(`${baseStem}-ghost.md`);
        writeFileSync(outPath, ghostContent, "utf8");
        artifacts.push({
          format: "ghost",
          ...located(outPath),
          bytes: Buffer.byteLength(ghostContent, "utf8"),
          warnings: [...(renamed ? [renamed] : []), ...renderWarnings, ...cited.warnings],
          ...(options.returnContent ? { content: ghostContent } : {}),
        });
        continue;
      }

      if (!toolchain.pandoc.available) {
        throw new ToolError(`Pandoc is required to render '${format}', but 'pandoc' was not found on PATH.`);
      }

      const extMap: Record<Exclude<RenderFormat, "ghost" | "md">, string> = {
        html: `${baseStem}.html`,
        pdf: `${baseStem}.pdf`,
        "pdf-print": `${baseStem}-print.pdf`,
        epub: `${baseStem}.epub`,
        docx: `${baseStem}.docx`,
        rtf: `${baseStem}.rtf`,
      };
      const { outPath, renamed } = outputFor(extMap[format]);

      const args: string[] = [
        inline ? "-" : inputPath,
        "-f",
        PANDOC_READER,
        `--lua-filter=${LUA_AI_DISCLOSURE_FILTER}`,
        `--lua-filter=${LUA_SEMANTICS_FILTER}`,
        `--lua-filter=${LUA_TITLE_FILTER}`,
        ...(format === "html" || format === "pdf" || format === "pdf-print" ? [`--lua-filter=${LUA_TITLE_ONCE_FILTER}`] : []),
        `--lua-filter=${LUA_RUNNING_HEADERS_FILTER}`,
        `--lua-filter=${LUA_RESOURCES_FILTER}`,
        "-M",
        `build-stage=${stage}`,
        "-M",
        `lang=${docLang}`,
        // Without a title, the title filter takes it from the heading that the document starts with, if there is one.
        "-M",
        givenTitle === undefined ? `title-fallback=${baseStem}` : `title=${givenTitle}`,
      ];
      const termBase = terminologyPublicBase(env);
      if (termBase) args.push("-M", `iasp-term-base=${termBase}`);
      // Always set, so that a document's own metadata can't.
      args.push("-M", `provenance-manifest=${tempProvenancePath ?? ""}`, "-M", `iasp-ai-disclosure=${tempDisclosurePath ?? ""}`);

      if (bibliographyPaths.length) {
        args.push("--citeproc", ...bibliographyPaths.map((b) => `--bibliography=${b}`));
      }
      if (cslPath) {
        args.push(`--csl=${cslPath}`);
      } else if (frontmatter["link-citations"] === "true") {
        args.push("-M", "link-citations=true");
      }

      let tempLatexOverride: string | null = null;

      if (format === "html") {
        args.push("-s", `--css=${basename(CSS_SHARED)}`, `--css=${basename(CSS_HTML)}`, "-o", outPath);
      } else if (format === "epub") {
        args.push("--toc", `--css=${CSS_SHARED}`, `--css=${CSS_EPUB}`, "-o", outPath);
      } else if (format === "docx" || format === "rtf") {
        args.push("-s", "-o", outPath);
      } else if (format === "pdf" || format === "pdf-print") {
        if (!toolchain.xelatex.available) {
          throw new ToolError(`XeLaTeX is required to render '${format}', but 'xelatex' was not found on PATH.`);
        }
        const isPrint = format === "pdf-print";
        tempLatexOverride = tempFile("latex-override.tex");
        writeFileSync(
          tempLatexOverride,
          [
            `\\def\\IaspLatexDir{${basename(LATEX_DIR)}}`,
            `\\def\\pdfmode{${isPrint ? "print" : "screen"}}`,
            "",
          ].join("\n"),
          "utf8",
        );
        const geometry = isPrint
          ? "paperwidth=6.69in,paperheight=9.61in,inner=0.625in,outer=0.5in,top=0.75in,bottom=0.625in,twoside=true"
          : "paperwidth=6in,paperheight=9in,margin=0.85in,twoside=false";
        args.push(
          "--pdf-engine=xelatex",
          "--pdf-engine-opt=-no-shell-escape",
          `--pdf-engine-opt=-output-driver=${xdvDriverCommand()}`,
          `-V`,
          `geometry:${geometry}`,
          `--include-in-header=${tempLatexOverride}`,
          `--include-in-header=${PDF_HEADER}`,
          `--include-in-header=${BOX_BLOCKQUOTE}`,
          "-o",
          outPath,
        );
      }

      try {
        const res = spawnSync("pandoc", args, {
          cwd: rootDir,
          env: { ...pandocEnv(), IASP_NODE: process.execPath, ...(tempLatexOverride ? texEnv(rootDir) : {}) },
          ...(inline ? { input: rawMarkdown } : {}),
          encoding: "utf8",
          timeout: 120_000,
        });
        if (res.error || res.status !== 0) {
          const detail = (res.stderr || res.stdout || res.error?.message || "Unknown pandoc failure").trim();
          throw new ToolError(`Pandoc failed rendering '${format}': ${detail}`);
        }
        const warnings = (res.stderr || "")
          .split(/\r?\n/)
          .map((l) => l.trim())
          .filter(Boolean);
        if (renamed) warnings.unshift(renamed);
        if (format === "html") {
          const html = await embedResources(readFileSync(outPath, "utf8"), {
            folders: { rootDir, sourceDir },
            stylesheets: [CSS_SHARED, CSS_HTML],
            onWarning: (message) => warnings.push(message),
          });
          writeFileSync(outPath, html, "utf8");
        }

        let linearized = false;
        if ((format === "pdf" || format === "pdf-print") && (options.optimizePdf ?? true) && toolchain.qpdf.available) {
          const optTmp = `${outPath}.opt.pdf`;
          const qres = spawnSync("qpdf", ["--linearize", outPath, optTmp], { encoding: "utf8", timeout: 30_000 });
          if (qres.status === 0 && existsSync(optTmp)) {
            writeFileSync(outPath, readFileSync(optTmp));
            rmSync(optTmp, { force: true });
            linearized = true;
          } else {
            rmSync(optTmp, { force: true });
          }
        }

        let epubcheckPassed: boolean | undefined;
        if (format === "epub" && (options.validateEpub ?? false) && toolchain.epubcheck.available) {
          const eres = runEpubcheck([outPath], 30_000);
          epubcheckPassed = eres.status === 0;
          if (!epubcheckPassed && eres.stderr) {
            warnings.push(...eres.stderr.split(/\r?\n/).filter(Boolean));
          }
        }

        const st = statSync(outPath);
        artifacts.push({
          format,
          ...located(outPath),
          bytes: st.size,
          warnings,
          ...(format === "pdf" || format === "pdf-print" ? { linearized } : {}),
          ...(epubcheckPassed !== undefined ? { epubcheck_passed: epubcheckPassed } : {}),
          ...(options.returnContent && format === "html" ? { content: readFileSync(outPath, "utf8") } : {}),
        });
      } finally {
        if (tempLatexOverride) rmSync(tempLatexOverride, { force: true });
      }
    }
  } finally {
    if (tempBibPath) rmSync(tempBibPath, { force: true });
    if (tempFetchedBibPath) rmSync(tempFetchedBibPath, { force: true });
    if (tempProvenancePath) rmSync(tempProvenancePath, { force: true });
    if (tempDisclosurePath) rmSync(tempDisclosurePath, { force: true });
  }

  return {
    source: options.markdown !== undefined ? "(inline markdown)" : relative(rootDir, inputPath) || inputPath,
    title: docTitle,
    stage,
    provenance: { ...provenanceManifest, ...quoteReport },
    ...(bibliographyReport ? { bibliography: bibliographyReport } : {}),
    ai_disclosure: {
      placement: disclosure.placement,
      source: disclosure.source,
      printed: disclosure.paragraphs,
      warnings: disclosure.warnings,
      ...(disclosure.summary ? { summary: disclosure.summary } : {}),
      ...(disclosure.credit
        ? {
            credit: {
              credit_line: disclosure.credit.creditLine,
              errors: disclosure.credit.errors,
              warnings: disclosure.credit.warnings,
              match_table: disclosure.credit.matchTable,
            },
          }
        : {}),
    },
    artifacts,
  };
}
