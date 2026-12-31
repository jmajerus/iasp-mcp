import { posix } from "node:path";
import { type AstNode, documentNodes, type FenceAstNode, inStage, isHiddenHeading } from "./ghost.js";

/** A file an application sent with a source: its text, or its bytes. */
export type SentFile = string | { base64: string };

/** Why a path can never be read, however many files are sent. */
export const OUTSIDE = "is hidden, or outside the project folder";

/** Whether a path is written from a folder: not absolute, not a web address, and with `/` only. */
const isRelative = (path: string) =>
  path !== "" && !path.includes("\0") && !path.includes("\\") && !path.startsWith("/") && !/^[a-z][a-z0-9+.-]*:/i.test(path);

/** The paths inside the project that `target` can mean: from the project root, and then from `folder`. */
function candidates(target: string, folder = "."): string[] {
  if (!isRelative(target)) return []; // joined to a folder, it would look like a path inside it
  return [projectPath(target), projectPath(posix.join(folder, target))].filter((path) => path !== null);
}

/**
 * A path as the project's files are keyed: from the project root, with `/`, and no `.` or `..`. Null for one that is
 * absolute, leaves the project, or is hidden (a name that starts with `.`), as in include-path.ts.
 */
export function projectPath(path: string): string | null {
  if (!isRelative(path)) return null;
  const normal = posix.normalize(path).replace(/\/$/, "");
  return normal.split("/").some((part) => part.startsWith(".")) ? null : normal;
}

/** The files an application sent, which are all that a source can read. Nothing here opens a path. */
export class SentFiles {
  private readonly files = new Map<string, SentFile>();
  private readonly folders = new Set<string>();

  /** Throws a RangeError naming the first path that isn't one inside the project. */
  constructor(files: Record<string, SentFile> = {}) {
    for (const [path, file] of Object.entries(files)) {
      const key = projectPath(path);
      if (!key || path.endsWith("/")) throw new RangeError(`files: '${path}' is not a path inside the project`);
      if (this.files.has(key)) throw new RangeError(`files: '${path}' was sent twice`);
      this.files.set(key, file);
      for (let folder = posix.dirname(key); folder !== "."; folder = posix.dirname(folder)) this.folders.add(folder);
    }
    for (const folder of this.folders) {
      if (this.files.has(folder)) throw new RangeError(`files: '${folder}' is both a file and a folder`);
    }
  }

  /** The key of the file or folder `target` names, looked up from the project root and then from `folder`. */
  find(target: string, folder?: string): string | null {
    return candidates(target, folder).find((path) => this.files.has(path) || this.folders.has(path)) ?? null;
  }

  isFolder(path: string): boolean {
    return this.folders.has(path);
  }

  /** The Markdown files directly in a folder, in the order an include puts them. */
  markdownIn(folder: string): string[] {
    return [...this.files.keys()].filter((f) => posix.dirname(f) === folder && /\.(?:md|markdown)$/.test(f)).sort();
  }

  bytes(path: string): Buffer {
    const file = this.files.get(path);
    if (file === undefined) throw new Error(`No file '${path}' was sent`);
    return typeof file === "string" ? Buffer.from(file, "utf8") : Buffer.from(file.base64, "base64");
  }

  text(path: string): string {
    const file = this.files.get(path);
    return typeof file === "string" ? file : this.bytes(path).toString("utf8");
  }

  entries(): [string, Buffer][] {
    return [...this.files.keys()].map((path) => [path, this.bytes(path)]);
  }
}

/** How deep includes may nest, and how many a source may make in all. */
export const MAX_INCLUDE_DEPTH = 8;
export const MAX_INCLUDES = 1000;

export interface IncludeProblem {
  /** The line of the source whose include leads to the problem. */
  line: number;
  target: string;
  problem: "not-sent" | "outside" | "recursive" | "too-deep" | "too-many" | "empty-folder" | "no-target";
  /** The included file that names the target; absent when the source itself does. */
  from?: string;
}

export interface SourceScan {
  /** Every file or folder a source and its includes name that wasn't sent and could be, as written. */
  missing: string[];
  problems: IncludeProblem[];
  /** Included files that include others in turn. The Pandoc formats leave those inner includes out. */
  nested: { line: number; target: string; from: string }[];
  /** The line ranges of the source that the stage leaves out. */
  hidden: [from: number, to: number][];
  /** The text of each file that an include directive on this line of the source brings in, inner includes too. */
  included: Map<number, string[]>;
}

const listed = (value: string | undefined) => (value ?? "").split(",").map((s) => s.trim()).filter(Boolean);
const attribute = (attrs: Record<string, string>, names: string[]) => names.flatMap((n) => [attrs[n], attrs[`data-${n}`]]).find(Boolean);

/** What an `.include` block names, as assets/lua/iasp/include.lua reads it. */
export function includeTargets(attrs: Record<string, string>): { targets: string[]; lists: string[]; literal: boolean } {
  const sequence = listed(attribute(attrs, ["sequence", "paths", "files", "targets"]));
  const lists = listed(attribute(attrs, ["sequence-file", "paths-file", "files-file", "targets-file", "list-file"]));
  const single = attribute(attrs, ["path", "src", "file", "dir"]);
  const mode = attribute(attrs, ["mode"]) ?? "";
  return {
    targets: sequence.length || lists.length ? sequence : single ? [single] : [],
    lists,
    literal: mode === "literal" || mode === "code" || /^(?:1|true|yes|on)$/i.test(attrs.literal ?? ""),
  };
}

/** Images that Markdown or raw HTML names, by path: web addresses and `data:` are left out. */
function imageTargets(line: string): string[] {
  const text = line.replace(/(`+)(?:(?!\1).)+?\1/g, "");
  const found = [
    ...[...text.matchAll(/!\[[^\]]*\]\(\s*(?:<([^<>]+)>|([^\s()<>]+(?:\([^\s()]*\)[^\s()]*)*))/g)].map((m) => m[1] ?? m[2]),
    ...[...text.matchAll(/<img\b[^<>]*?\ssrc\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'<>]+))/gi)].map((m) => m[1] ?? m[2] ?? m[3]),
  ];
  return found.filter((t) => t && !/^(?:[a-z][a-z0-9+.-]*:|\/\/|#)/i.test(t));
}

/**
 * The sent file an image address names, which may be percent-encoded or end in a query. It is looked up from the project
 * root only, even in an included file, because that is where every output looks.
 */
export function findImage(target: string, files: SentFiles): string | null {
  let decoded = target;
  try {
    decoded = decodeURIComponent(target);
  } catch {
    // not percent-encoded
  }
  for (const candidate of [target, decoded, decoded.replace(/[?#].*$/, "")]) {
    const path = candidate && files.find(candidate);
    if (path && !files.isFolder(path)) return path;
  }
  return null;
}

/** Follow a source's includes and images through the files sent, leaving out what the stage hides. */
export function scanSource(source: string, files: SentFiles, stage: "final" | "draft" = "final"): SourceScan {
  const missing = new Set<string>();
  const problems: IncludeProblem[] = [];
  const nested: SourceScan["nested"] = [];
  const hidden: [number, number][] = [];
  const included = new Map<number, string[]>();
  let includes = 0;

  // `at`: the line of the source that led here; null while in the source itself.
  const walk = (nodes: AstNode[], from: string | null, at: number | null, stack: string[]) => {
    for (const node of nodes) {
      if (node.kind === "text") {
        if (node.code) continue;
        if (isHiddenHeading(node.text, stage)) {
          if (at === null) hidden.push([node.line, node.line]);
          continue;
        }
        for (const target of imageTargets(node.text)) {
          if (findImage(target, files)) continue;
          // An address outside the project isn't asked for: no application should be led to send it.
          if (projectPath(target)) missing.add(target);
        }
      } else if (!inStage(node.classes, stage)) {
        if (at === null) hidden.push([node.startLine, node.endLine]);
      } else if (node.classes.includes("include")) {
        include(node, from, at ?? node.startLine, stack);
      } else {
        walk(node.children, from, at, stack);
      }
    }
  };

  const include = (fence: FenceAstNode, from: string | null, line: number, stack: string[]) => {
    const { targets, lists, literal } = includeTargets(fence.attrs);
    const folder = from ? posix.dirname(from) : undefined;
    const problem = (target: string, kind: IncludeProblem["problem"]) =>
      problems.push({ line, target, problem: kind, ...(from ? { from } : {}) });
    const lookUp = (target: string): string | null => {
      const path = files.find(target, folder);
      if (path) return path;
      const possible = candidates(target, folder).length > 0;
      if (possible) missing.add(target);
      problem(target, possible ? "not-sent" : "outside");
      return null;
    };

    if (!targets.length && !lists.length) problem("", "no-target");
    const all = [...targets];
    for (const list of lists) {
      const path = lookUp(list);
      if (path && !files.isFolder(path)) all.push(...files.text(path).split(/\r?\n/).map((l) => l.trim()).filter((l) => l && !l.startsWith("#")));
    }
    for (const target of all) {
      if (from) nested.push({ line, target, from });
      const path = lookUp(target);
      if (!path) continue;
      const paths = files.isFolder(path) ? files.markdownIn(path) : [path];
      if (!paths.length) problem(target, "empty-folder");
      for (const file of paths) {
        if (stack.includes(file)) {
          problem(target, "recursive");
          continue;
        }
        if (++includes > MAX_INCLUDES) {
          if (includes === MAX_INCLUDES + 1) problem(target, "too-many");
          return;
        }
        if (stack.length >= MAX_INCLUDE_DEPTH) {
          problem(target, "too-deep");
          continue;
        }
        const text = files.text(file);
        const texts = included.get(line);
        if (texts) texts.push(text);
        else included.set(line, [text]);
        if (!literal && !fence.classes.includes("literal") && !fence.classes.includes("code")) walk(documentNodes(text), file, line, [...stack, file]);
      }
    }
  };

  walk(documentNodes(source), null, null, []);
  return { missing: [...missing], problems, nested, hidden, included };
}

export const isHidden = (scan: SourceScan, line: number) => scan.hidden.some(([from, to]) => line >= from && line <= to);
