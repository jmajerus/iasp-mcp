import { spawn } from "node:child_process";
import { accessSync, constants, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, delimiter, dirname, extname, isAbsolute, join, resolve } from "node:path";
import { type CreditLookup, type CreditSummary, type DocumentCredit, readFrontMatter, resolveAiDisclosure } from "./ai-credit.js";
import { bibliographyFileKeys } from "./bibliography.js";
import { citedKeys, findCitations } from "./citeproc.js";
import { bundledCslNames, DEFAULT_GHOST_CSL, ghostCsl, resolveCslPath } from "./csl.js";
import { type DB, PROJECT_ROOT } from "./db.js";
import { type IaspEdition, iaspEdition } from "./edition.js";
import { type CheckInput, type CheckResult, checkSource } from "./editor-check.js";
import { type Lookups, lookups, webImages } from "./editor-lookup.js";
import { MIME_TYPES, stylesForHtml } from "./embed-resources.js";
import { extractFrontmatter } from "./ghost.js";
import type { ValidationIssue } from "./markdown.js";
import { buildProvenanceManifest, terminologyPublicBase } from "./provenance.js";
import {
  ASSETS_DIR,
  CSS_HTML,
  CSS_SHARED,
  LUA_AI_DISCLOSURE_FILTER,
  LUA_RESOURCES_FILTER,
  LUA_RUNNING_HEADERS_FILTER,
  LUA_SEMANTICS_FILTER,
  LUA_TITLE_FILTER,
  LUA_TITLE_ONCE_FILTER,
  PANDOC_READER,
} from "./render.js";
import { findImage, projectPath, type SentFiles } from "./sent-files.js";

export interface PreviewInput extends CheckInput {
  /** CSL JSON records for the works cited. */
  bibliography: Record<string, unknown>[];
  /** More records, as BibTeX. */
  bibtex_content?: string;
  /** A bundled citation style, by name. Without it, the source's own if that was sent, or else the one Ghost posts get. */
  csl?: string;
  /** The credit line as provenance-mcp made it, or with `look_up` who contributed, and where to print it. */
  credit?: ({ line: string } | { provenance: Record<string, unknown> }) & Omit<DocumentCredit, "provenance">;
  /** Asks this suite's services for the quotes, records and credit line that weren't sent, and the web for images. */
  look_up?: boolean;
}

export interface PreviewResult extends CheckResult {
  html: string;
  /** What the renderer said that belongs to no line. */
  warnings: string[];
  /** Who the credit names, wherever it is printed; null when none was sent. */
  credit: CreditSummary | null;
  /** Which IASP made it, for an application that keeps it. */
  iasp: IaspEdition;
}

/** The preview could not be made, for a reason worth showing the person. */
export class PreviewError extends Error {
  constructor(
    message: string,
    readonly status: 422 | 503 = 422,
  ) {
    super(message);
  }
}

/** The first thing in the page. An image shows only as data already in the page, and nothing else loads or runs. */
export const PREVIEW_POLICY = "default-src 'none'; style-src 'unsafe-inline'; img-src data:; font-src data:";

const TIMEOUT_MS = 20_000;
const MAX_HTML = 40 * 1024 * 1024;

/** Pandoc's own path: it runs with an empty PATH, so that no filter can start another program. */
function pandocPath(): string {
  for (const folder of (process.env.PATH ?? "").split(delimiter)) {
    if (!folder || !isAbsolute(folder)) continue;
    const file = join(folder, "pandoc");
    try {
      accessSync(file, constants.X_OK);
      return file;
    } catch {
      // not in this folder
    }
  }
  throw new PreviewError("Pandoc is not installed, so there is no preview.", 503);
}

/**
 * Debian's Pandoc has its translations in files, which --sandbox keeps from it, so it says this about every source.
 * The author can't do anything about it, and only the name of an abstract's heading would come from there.
 */
export const isAboutPandocData = (message: string) =>
  /^\[WARNING\] Could not load translations for |^data file translations\/\S+ not found$|^\[WARNING\] The term \S+ has no translation defined\.$/.test(message);

function runPandoc(args: string[], source: string, cwd: string, timeoutMs: number): Promise<{ html: string; messages: string[] }> {
  const command = pandocPath();
  return new Promise((done, fail) => {
    const child = spawn(command, args, {
      cwd,
      // Nothing of this server's environment, such as its keys, is passed on.
      env: { PATH: "/nonexistent", HOME: cwd, LC_ALL: "C.UTF-8", LUA_PATH: `${resolve(ASSETS_DIR, "lua/preview")}/?.lua;;` },
      stdio: ["pipe", "pipe", "pipe"],
    });
    const out: Buffer[] = [];
    const err: Buffer[] = [];
    let size = 0;
    let stopped: string | undefined;
    const stop = (why: string) => {
      stopped ??= why;
      child.kill("SIGKILL");
    };
    const timer = setTimeout(() => stop("The preview took too long, so it was stopped."), timeoutMs);
    const take = (into: Buffer[]) => (chunk: Buffer) => {
      size += chunk.length;
      if (size > MAX_HTML) stop("The preview is too large to show.");
      else into.push(chunk);
    };
    child.stdout.on("data", take(out));
    child.stderr.on("data", take(err));
    child.stdin.on("error", () => {}); // it stopped before reading everything; its exit says why
    child.on("error", (error) => {
      clearTimeout(timer);
      fail(error);
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      const messages = Buffer.concat(err).toString("utf8").split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
      if (stopped) fail(new PreviewError(stopped));
      else if (code !== 0) fail(new PreviewError(`The source could not be rendered: ${messages.join(" ").replaceAll(`${cwd}/`, "").replaceAll(`${dirname(cwd)}/`, "") || `Pandoc ended with ${code}`}`));
      else done({ html: Buffer.concat(out).toString("utf8"), messages });
    });
    child.stdin.end(source);
  });
}

const escapeHtml = (text: string) => text.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);
const unescapeHtml = (text: string) =>
  text.replaceAll("&quot;", '"').replaceAll("&#39;", "'").replaceAll("&lt;", "<").replaceAll("&gt;", ">").replaceAll("&amp;", "&");

const IMG_RE = /<img\b(?:"[^"]*"|'[^']*'|[^'">])*>/gi;
const attributeOf = (tag: string, name: string) => {
  const m = new RegExp(`\\s${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s"'<>]+))`, "i").exec(tag);
  return m ? unescapeHtml(m[1] ?? m[2] ?? m[3]) : "";
};

/** Each image as data, where it was sent or fetched, or as a placeholder that gives its address. Adds what wasn't sent to `missing`. */
function placeImages(html: string, files: SentFiles, missing: Set<string>, fetched: Map<string, string>): string {
  return html.replace(IMG_RE, (tag) => {
    const src = attributeOf(tag, "src");
    if (/^data:image\//i.test(src)) return tag;
    const path = findImage(src, files);
    const alt = attributeOf(tag, "alt");
    const uri = path ? `data:${MIME_TYPES[extname(path).toLowerCase()] ?? "application/octet-stream"};base64,${files.bytes(path).toString("base64")}` : fetched.get(src);
    if (uri) {
      const size = ["width", "height"].map((name) => [name, attributeOf(tag, name)]).filter(([, value]) => value);
      const style = attributeOf(tag, "style");
      return `<img src="${uri}" alt="${escapeHtml(alt)}"${size.map(([n, v]) => ` ${n}="${escapeHtml(v)}"`).join("")}${style ? ` style="${escapeHtml(style)}"` : ""}>`;
    }
    if (projectPath(src)) missing.add(src);
    return `<span class="iasp-image-not-shown">Image not shown${alt ? `: ${escapeHtml(alt)}` : ""} <code>${escapeHtml(src || "(no address)")}</code></span>`;
  });
}

/**
 * The tags that can make a browser look something up, or change where a page points, without loading what the policy
 * covers. Written as text, wherever they stand.
 */
const withoutPageTags = (html: string) => html.replace(/<(?=\/?(?:link|meta|base)\b)/gi, "&lt;");

/** An author needs to see which block is which, so each is named, which the output doesn't do. */
const PREVIEW_STYLE = `:is(div, aside, section):is([data-iasp-delivery], [data-iasp-modifiers]) { position: relative; }
:is(div, aside, section):is([data-iasp-delivery], [data-iasp-modifiers])::after { content: attr(data-iasp-delivery) " " attr(data-iasp-modifiers); position: absolute; inset: auto 0 100% auto; margin: 0; padding: 0; border: 0; background: none; color: #666; font: 0.72rem/1.3 ui-monospace, monospace; letter-spacing: 0; text-transform: none; }
.iasp-image-not-shown { display: inline-block; padding: 0.5em 0.75em; border: 1px dashed #999; color: #555; font-size: 0.9em; }
.iasp-image-not-shown code { overflow-wrap: anywhere; }`;

/** The whole page. Everything from the source is in `body`, after the policy. */
function page(body: string): string {
  const styles = [CSS_SHARED, CSS_HTML].map(stylesForHtml).join("\n");
  return `<!DOCTYPE html>
<html>
<head>
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="${PREVIEW_POLICY}">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Preview</title>
<style>
${styles}
${PREVIEW_STYLE}
</style>
</head>
<body>
${body}
</body>
</html>
`;
}

/**
 * The source as the HTML output shows it, from only what the application sent, or with `look_up` what this suite's
 * services say of it. Pandoc runs in a new folder that holds
 * the sent files and nothing else, with no environment of ours, no other program to call, and no path or option taken
 * from the source on its command line. It is stopped before `deadline`, so that whoever is waiting can clean up after it.
 */
export async function previewSource(db: DB, input: PreviewInput, deadline = Infinity): Promise<PreviewResult> {
  const { source, files, bibliography } = input;
  const stage = input.stage ?? "final";
  const services = input.look_up ? lookups() : undefined;
  const { credit } = input;
  // Started now, to run beside the check, which waits for the quotes.
  const creditLookup: Promise<CreditLookup | Lookups["credit"]> = (async () => {
    if (credit && "line" in credit) return { response: { creditLine: credit.line, warnings: [], errors: [] } };
    if (!services) return { unavailable: "the application sent no credit" };
    // Without a credit, the source may name who contributed, and that lookup has the same limit.
    return credit ? services.credit(credit.provenance) : services.credit;
  })();
  // Read before rendering: the terminology sync can move the vocabulary meanwhile.
  const iasp = iaspEdition(db);
  const { scan, issues, missing_files, missing_quotes, lookup } = await checkSource(db, input, services);
  const missing = new Set(missing_files);
  const warnings: string[] = [];

  for (const { line, target, from } of scan.nested) {
    issues.push({
      severity: "warning",
      code: "nested-include",
      line,
      message: `'${from}' (line ${line}) includes '${target}', which this preview leaves out, as HTML, PDF and EPUB do. Ghost shows it.`,
      suggestion: "Include it from the source itself if every output should have it.",
    });
  }

  // No service is asked: concepts get the addresses their names give, without labels.
  const env = { TERMINOLOGY_BASE: "off", TERMINOLOGY_PUBLIC_URL: process.env.TERMINOLOGY_PUBLIC_URL };
  const manifest = await buildProvenanceManifest(source, env, lookup);
  const disclosure = await resolveAiDisclosure({
    markdown: source,
    ...(credit ? { credit: { provenance: {}, placement: credit.placement, byline: credit.byline } } : {}),
    creditLookup: await creditLookup,
  });
  warnings.push(...disclosure.warnings);

  const metadata = readFrontMatter(source).data;
  const named = (key: string) => {
    const value = metadata[key];
    const paths = (Array.isArray(value) ? value : [value]).filter((v): v is string => typeof v === "string" && v.trim() !== "");
    return paths.flatMap((target) => {
      const path = files.find(target.trim());
      if (path && !files.isFolder(path)) return [path];
      if (projectPath(target.trim())) missing.add(target.trim());
      return [];
    });
  };

  let html: string;
  const work = mkdtempSync(join(tmpdir(), "iasp-preview-"));
  try {
    const root = join(work, "project");
    const own = (name: string, content: unknown) => {
      const file = join(work, name);
      writeFileSync(file, JSON.stringify(content), "utf8");
      return file;
    };
    mkdirSync(root);
    for (const [path, bytes] of files.entries()) {
      mkdirSync(join(root, dirname(path)), { recursive: true });
      writeFileSync(join(root, path), bytes);
    }
    // Copies under our own names, so that a path from the source isn't on the command line.
    const copies = (key: string) =>
      named(key).map((path, i) => {
        const file = join(work, `${key}-${i}${/^\.[a-z]+$/i.test(extname(path)) ? extname(path) : ""}`);
        writeFileSync(file, files.bytes(path));
        return file;
      });
    // The resources filter checks the citation style's path, so this copy goes with the sent files, under a name none of them has.
    const csl = join(root, `${basename(work)}.csl`);
    const style = styleOf(input.csl, named("csl")[0], files, warnings);
    if (style) writeFileSync(csl, style);

    // The author's records first: only what they lack is looked up.
    const authors = copies("bibliography");
    if (input.bibtex_content) {
      const file = join(work, "sent.bib");
      writeFileSync(file, input.bibtex_content);
      authors.push(file);
    }
    const records = [...bibliography];
    if (services) records.push(...(await lookedUp(source, services, bibliography, authors, warnings)));

    const args = [
      "+RTS", "-M1g", "-RTS",
      "-",
      "--sandbox",
      "-f", PANDOC_READER,
      "-t", "html",
      `--template=${resolve(ASSETS_DIR, "templates/preview.html")}`,
      ...[LUA_AI_DISCLOSURE_FILTER, LUA_SEMANTICS_FILTER, LUA_TITLE_FILTER, LUA_TITLE_ONCE_FILTER, LUA_RUNNING_HEADERS_FILTER, LUA_RESOURCES_FILTER].map((f) => `--lua-filter=${f}`),
      "--citeproc",
      // Always given, so that a path in the source's own metadata is never read.
      `--bibliography=${own("bibliography.json", records)}`,
      ...authors.map((file) => `--bibliography=${file}`),
      ...(style ? [`--csl=${csl}`] : []),
      `--metadata-file=${own("defaults.json", { lang: "en", pagetitle: "Preview" })}`,
      "-M", `build-stage=${stage}`,
      "-M", `provenance-manifest=${own("provenance.json", manifest)}`,
      "-M", `iasp-ai-disclosure=${disclosure.position ? own("disclosure.json", { paragraphs: disclosure.paragraphs, variant: disclosure.variant, position: disclosure.position }) : ""}`,
    ];
    const termBase = terminologyPublicBase(env);
    if (termBase) args.push("-M", `iasp-term-base=${termBase}`);

    const rendered = await runPandoc(args, source, root, Math.max(1, Math.min(TIMEOUT_MS, deadline - Date.now() - 2000)));
    html = rendered.html;
    for (const message of rendered.messages) {
      const key = /Citeproc: citation (\S+) not found/.exec(message)?.[1];
      if (key) issues.push(unresolvedCitation(source, key, Boolean(services)));
      else if (isAboutPandocData(message)) continue;
      // What these say about files is in `issues` and `missing_files`.
      else if (!/^\[(?:include|resources)\]/.test(message)) warnings.push(message.replaceAll(`${root}/`, "").replaceAll(`${work}/`, ""));
    }
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
  const addresses = input.look_up ? [...html.matchAll(IMG_RE)].map(([tag]) => attributeOf(tag, "src")) : [];
  const fetched = await webImages(addresses, Math.min(6000, deadline - Date.now() - 2000));
  const body = withoutPageTags(placeImages(html, files, missing, fetched));
  return { html: page(body), issues: issues.sort((a, b) => a.line - b.line), missing_files: [...missing], missing_quotes, warnings, credit: disclosure.summary ?? null, iasp };
}

/** The citation style to use, as its file's content; undefined for Pandoc's own. */
function styleOf(name: string | undefined, fromSource: string | undefined, files: SentFiles, warnings: string[]): Buffer | undefined {
  const known = bundledCslNames();
  const bundled = (style: string) => {
    const plain = style.trim().replace(/\.csl$/i, "");
    return known.includes(plain) ? readFileSync(resolveCslPath(plain, ASSETS_DIR)) : undefined;
  };
  if (name?.trim()) {
    const style = bundled(name);
    if (style) return style;
    warnings.push(`There is no citation style named '${name}', so the usual one is shown. There are: ${known.join(", ")}.`);
  }
  if (fromSource) return files.bytes(fromSource);
  const usual = ghostCsl(undefined);
  if (!usual) return undefined;
  try {
    return readFileSync(resolveCslPath(usual, PROJECT_ROOT)); // as the Ghost render finds it
  } catch {
    warnings.push(`The citation style set for Ghost posts can't be read, so ${DEFAULT_GHOST_CSL} is shown.`);
    return bundled(DEFAULT_GHOST_CSL);
  }
}

/** Library records for the works that the source cites and the author's own records lack. */
async function lookedUp(source: string, services: Lookups, sent: Record<string, unknown>[], authors: string[], warnings: string[]): Promise<Record<string, unknown>[]> {
  const { bracketed, narrative } = citedKeys(extractFrontmatter(source).bodyLines.join("\n"));
  if (!bracketed.size && !narrative.size) return [];
  const own = new Set(sent.map((item) => String(item.id)));
  for (const file of authors) {
    // Other kinds would take Pandoc to read, outside its isolation.
    const keys = /\.(?:bib|bibtex|biblatex|json)$/i.test(file) ? bibliographyFileKeys(file) : null;
    if (!keys) {
      warnings.push("The source's own bibliography can't be read for its keys, so no library records were looked up.");
      return [];
    }
    for (const key of keys) own.add(key);
  }
  const { items, report } = await services.bibliography([...bracketed, ...narrative], own, bracketed);
  // The first says which were found nowhere, and each of those is an issue with its line.
  warnings.push(...report.warnings.slice(report.missing.length ? 1 : 0));
  return items;
}

function unresolvedCitation(source: string, key: string, looked: boolean): ValidationIssue {
  const at = findCitations(source).find((c) => c.keys.includes(key))?.start;
  const line = at === undefined ? 1 : source.slice(0, at).split("\n").length;
  return {
    severity: "warning",
    code: "citation-unresolved",
    line,
    message: `No record was ${looked ? "found" : "sent"} for @${key}${at === undefined ? "" : ` (line ${line})`}, so the preview shows its key.`,
    suggestion: "Check the citekey, or add the work to the bibliography.",
  };
}

