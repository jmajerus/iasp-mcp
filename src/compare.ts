import { citationItems, findCitations } from "./citeproc.js";
import { extractFrontmatter, parseFenceHeader } from "./ghost.js";
import { fencedCodeLines } from "./inline.js";
import { isHidden, scanSource, type SentFiles } from "./sent-files.js";

/** What a change touches that most needs checking. */
export const TOUCHES = ["number", "quotation", "citation", "link"] as const;
export type Touch = (typeof TOUCHES)[number];

export interface Place {
  start_line: number;
  end_line: number;
  /** The nearest heading above, as plain text. */
  heading?: string;
}

export interface Segment {
  op: "same" | "removed" | "added";
  text: string;
}

export interface SourceChange {
  kind: "changed" | "added" | "removed";
  /** Where the passage stands in each version; null in the one that lacks it. */
  before: Place | null;
  after: Place | null;
  old_text: string;
  new_text: string;
  /** For `changed`: the words that stay, go and come, in reading order. */
  segments?: Segment[];
  touches: Touch[];
  /** Only white space differs. */
  white_space_only?: true;
  /** The stage leaves the passage out, in every version that has it. */
  hidden?: true;
}

export interface Comparison {
  /** Whether the two sources are the same, character for character. */
  identical: boolean;
  changes: SourceChange[];
  /** Lines of the new version with more or fewer blank lines before them than they had. This can change how text reads. */
  blank_lines_changed_at: number[];
  /** Lines end differently (Windows or Unix) somewhere. */
  line_endings_changed: boolean;
  missing_files: string[];
}

interface Passage {
  text: string;
  start: number;
  end: number;
  heading?: string;
  kind: "front-matter" | "code" | "fence" | "text";
  /** How many blank lines come before it. */
  gap: number;
}

const HEADING_RE = /^\s{0,3}#{1,6}\s+(.*?)\s*(?:\{[^{}]*\}\s*)?$/;

/** A source cut into the passages a reader sees as units: paragraphs, headings, code blocks, fences, front-matter keys. */
function passages(source: string): Passage[] {
  const { bodyStartLine } = extractFrontmatter(source);
  const lines = source.split(/\r?\n/);
  const isCode = fencedCodeLines(lines);
  const out: Passage[] = [];
  let heading: string | undefined;
  let open: Passage | null = null;
  let blank = 0;
  const close = () => {
    if (open) out.push(open);
    open = null;
  };
  const add = (i: number, kind: Passage["kind"], own = false) => {
    if (own || open?.kind !== kind) close();
    if (open) {
      open.text += `\n${lines[i]}`;
      open.end = i + 1;
    } else open = { text: lines[i], start: i + 1, end: i + 1, kind, gap: blank, ...(heading !== undefined && kind !== "front-matter" ? { heading } : {}) };
    blank = 0;
  };
  for (const [i, line] of lines.entries()) {
    if (i < bodyStartLine - 1) {
      if (!line.trim()) {
        blank++;
        continue;
      }
      add(i, "front-matter", /^\S/.test(line) && !/^[-#]/.test(line)); // a key, with the lines under it
      continue;
    }
    if (isCode[i]) {
      add(i, "code", !isCode[i - 1] || i === bodyStartLine - 1);
    } else if (!line.trim()) {
      close();
      blank++;
    } else if (/^\s*:{3,}/.test(line)) {
      add(i, "fence", true);
      close();
    } else {
      const title = HEADING_RE.exec(line);
      if (title) heading = title[1];
      add(i, "text", Boolean(title));
      if (title) close();
    }
  }
  close();
  return out;
}

/**
 * The longest run of pairs that match in order, as index pairs. Common ends are taken first. A middle too large to
 * compare in full (more than LIMIT cells) is taken as replaced, which shows more as changed, never less.
 */
const LIMIT = 4_000_000;
function matches<T>(a: T[], b: T[], same: (x: T, y: T) => boolean): [number, number][] {
  let start = 0;
  while (start < a.length && start < b.length && same(a[start], b[start])) start++;
  let endA = a.length;
  let endB = b.length;
  while (endA > start && endB > start && same(a[endA - 1], b[endB - 1])) {
    endA--;
    endB--;
  }
  const pairs: [number, number][] = [];
  for (let i = 0; i < start; i++) pairs.push([i, i]);
  const n = endA - start;
  const m = endB - start;
  if (n && m && n * m <= LIMIT) {
    const width = m + 1;
    const best = new Uint32Array((n + 1) * width);
    for (let i = n - 1; i >= 0; i--) {
      for (let j = m - 1; j >= 0; j--) {
        best[i * width + j] = same(a[start + i], b[start + j])
          ? best[(i + 1) * width + j + 1] + 1
          : Math.max(best[(i + 1) * width + j], best[i * width + j + 1]);
      }
    }
    for (let i = 0, j = 0; i < n && j < m; ) {
      if (same(a[start + i], b[start + j])) pairs.push([start + i++, start + j++]);
      else if (best[(i + 1) * width + j] >= best[i * width + j + 1]) i++;
      else j++;
    }
  }
  for (let i = 0; i < a.length - endA; i++) pairs.push([endA + i, endB + i]);
  return pairs;
}

const tokens = (text: string) => text.match(/\s+|[\p{L}\p{N}_]+(?:['’.,-][\p{L}\p{N}_]+)*|[^\s\p{L}\p{N}_]/gu) ?? [];

function segmentsOf(before: string, after: string): Segment[] {
  const a = tokens(before);
  const b = tokens(after);
  const out: Segment[] = [];
  const add = (op: Segment["op"], text: string) => {
    if (!text) return;
    const last = out.at(-1);
    if (last?.op === op) last.text += text;
    else out.push({ op, text });
  };
  let i = 0;
  let j = 0;
  for (const [x, y] of [...matches(a, b, (p, q) => p === q), [a.length, b.length]]) {
    add("removed", a.slice(i, x).join(""));
    add("added", b.slice(j, y).join(""));
    if (x < a.length) add("same", a[x]);
    i = x + 1;
    j = y + 1;
  }
  return out;
}

const wordsOf = (text: string) => new Set(text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []);

/** How much two passages share, from 0 to 1. */
function likeness(a: Passage, b: Passage): number {
  if (a.kind !== b.kind) return 0;
  if (a.kind === "front-matter") return a.text.split(":")[0] === b.text.split(":")[0] ? 1 : 0;
  const x = wordsOf(a.text);
  const y = wordsOf(b.text);
  if (!x.size || !y.size) return 0;
  let shared = 0;
  for (const w of x) if (y.has(w)) shared++;
  return (2 * shared) / (x.size + y.size);
}

const ALIKE = 0.4;

/** Which removed passages became which added ones, in order: the pairs with the most in common. */
function pairUp(removed: Passage[], added: Passage[]): [number, number][] {
  if (removed.length * added.length > 250_000) return [];
  const width = added.length + 1;
  const score = removed.map((r) => added.map((a) => likeness(r, a)));
  const best = new Float64Array((removed.length + 1) * width);
  for (let i = removed.length - 1; i >= 0; i--) {
    for (let j = added.length - 1; j >= 0; j--) {
      const pair = score[i][j] >= ALIKE ? score[i][j] + best[(i + 1) * width + j + 1] : 0;
      best[i * width + j] = Math.max(pair, best[(i + 1) * width + j], best[i * width + j + 1]);
    }
  }
  const pairs: [number, number][] = [];
  for (let i = 0, j = 0; i < removed.length && j < added.length; ) {
    if (score[i][j] >= ALIKE && best[i * width + j] === score[i][j] + best[(i + 1) * width + j + 1]) pairs.push([i++, j++]);
    else if (best[i * width + j] === best[(i + 1) * width + j]) i++;
    else j++;
  }
  return pairs;
}

const NUMBER_WORDS =
  "two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|(?:thir|four|fif|six|seven|eigh|nine)teen|(?:twen|thir|for|fif|six|seven|eigh|nine)ty|hundreds?|thousands?|millions?|billions?|trillions?|dozens?|half|halves|thirds?|quarters?|twice|double[ds]?|triple[ds]?|zero|none";
const NUMBER_RE = new RegExp(`[-−+]?[$€£¥]?\\d+(?:[.,:/–-]\\d+)*(?:\\s?%|(?:st|nd|rd|th)\\b)?|\\b(?:${NUMBER_WORDS})\\b`, "giu");

/** The text without the numbers of its list items. A number that starts a wrapped line ("1945. ") is not one. */
function withoutItemNumbers(text: string): string {
  let last: number | null = null;
  return text
    .split("\n")
    .map((line, i) => {
      const m = /^\s*(\d{1,3})[.)]\s/.exec(line);
      if (!m || !(i === 0 || Number(m[1]) === (last ?? NaN) + 1)) return line;
      last = Number(m[1]);
      return line.slice(m[0].length);
    })
    .join("\n");
}

/** Each thing of the four kinds that a passage holds, in order, in a form that is equal when nothing about it changed. */
function holdings(text: string, isFrontMatter: boolean): Record<Touch, string[]> {
  const squash = (s: string) => s.replace(/\s+/g, " ").trim();
  const links: string[] = [];
  const quotations: string[] = [];
  let rest = text;
  const take = (re: RegExp, into: (m: RegExpMatchArray) => string | null, leave: (m: RegExpMatchArray) => string = () => " ") => {
    rest = rest.replace(re, (...args) => {
      const m = args.slice(0, args.findIndex((a) => typeof a === "number")) as unknown as RegExpMatchArray;
      const found = into(m);
      if (found === null) return m[0];
      return leave(m);
    });
  };

  const citations = findCitations(text).flatMap((span) =>
    citationItems(span).map((c) => `${c.key} ${squash(c.locator ?? "")} ${/-@/.test(span.raw) ? "no-author" : span.kind}`),
  );
  for (const span of findCitations(text).reverse()) rest = `${rest.slice(0, span.start)} ${rest.slice(span.end)}`;

  // The number of a quote marker or footnote names a thing and counts nothing.
  take(/<!--\s*(?:corpus:)?quote\s+(\d+)[\s\S]*?-->/g, (m) => String(quotations.push(`marker ${m[1]}`)));
  take(/\[\^([^\]\s]+)\](:?)/g, (m) => String(citations.push(`note ${m[1]}${m[2]}`)));
  rest = withoutItemNumbers(rest);
  // Links: an address in Markdown, in raw HTML, on its own, or in an include.
  take(/\]\(\s*<?([^()\s<>]*(?:\([^()\s]*\)[^()\s<>]*)*)>?[^()]*\)/g, (m) => String(links.push(m[1])), () => "] ");
  take(/^\s*\[([^\]]+)\]:\s+(\S+).*$/gm, (m) => String(links.push(`${m[1]} ${m[2]}`)));
  take(/\b(?:href|src|poster|path|dir|file|sequence)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'<>}]+))/gi, (m) => String(links.push(m[1] ?? m[2] ?? m[3])));
  take(/\bhttps?:\/\/[^\s<>)\]]+/g, (m) => String(links.push(m[0])));

  // Quotations: block quotes, and words in quotation marks.
  const quoted = rest.split("\n").filter((l) => /^\s{0,3}>/.test(l)).map((l) => l.replace(/^(?:\s{0,3}>\s?)+/, ""));
  if (quoted.length) quotations.push(squash(quoted.join(" ")));
  // In front matter, straight quotation marks are YAML's.
  const marked = isFrontMatter ? /“([^”]+)”/gu : /“([^”]+)”|(?<![\p{L}\p{N}=])"([^"]+)"(?![\p{L}\p{N}])/gu;
  for (const m of rest.matchAll(marked)) quotations.push(squash(m[1] ?? m[2]));

  const numbers = (rest.match(NUMBER_RE) ?? []).map((n) => squash(n).toLowerCase().replace("−", "-"));
  return { number: numbers, quotation: quotations, citation: citations, link: links };
}

/** The kinds whose holdings differ. Two figures that change places count, so order matters. */
function touchesOf(before: string, after: string, isFrontMatter: boolean): Touch[] {
  const a = holdings(before, isFrontMatter);
  const b = holdings(after, isFrontMatter);
  return TOUCHES.filter((t) => a[t].length !== b[t].length || a[t].some((held, i) => held !== b[t][i]));
}

const isIncludeLine = (text: string) => parseFenceHeader(text)?.classes.includes("include") ?? false;

/**
 * What differs between two versions of a source, passage by passage. A change to an include counts what the included
 * files hold, so bringing in a file with figures and citations is marked like writing them out.
 */
export function compareSources(before: string, after: string, files: SentFiles, stage: "final" | "draft" = "final"): Comparison {
  const oldScan = scanSource(before, files, stage);
  const newScan = scanSource(after, files, stage);
  const missing_files = [...new Set([...oldScan.missing, ...newScan.missing])];
  if (before === after) return { identical: true, changes: [], blank_lines_changed_at: [], line_endings_changed: false, missing_files };

  const old = passages(before);
  const now = passages(after);
  const changes: SourceChange[] = [];
  const place = (p: Passage): Place => ({ start_line: p.start, end_line: p.end, ...(p.heading !== undefined ? { heading: p.heading } : {}) });
  /** The passage, with what it includes when it is an include. */
  const whole = (p: Passage, scan: typeof oldScan) => (p.kind === "fence" && isIncludeLine(p.text) ? [p.text, ...(scan.included.get(p.start) ?? [])].join("\n\n") : p.text);
  const record = (o: Passage | null, n: Passage | null) => {
    const oldText = o?.text ?? "";
    const newText = n?.text ?? "";
    const spaceOnly = Boolean(o && n && oldText.replace(/\s+/g, " ").trim() === newText.replace(/\s+/g, " ").trim());
    const hidden = (!o || isHidden(oldScan, o.start)) && (!n || isHidden(newScan, n.start));
    changes.push({
      kind: o && n ? "changed" : o ? "removed" : "added",
      before: o && place(o),
      after: n && place(n),
      old_text: oldText,
      new_text: newText,
      ...(o && n ? { segments: segmentsOf(oldText, newText) } : {}),
      touches: touchesOf(o ? whole(o, oldScan) : "", n ? whole(n, newScan) : "", (n ?? o)!.kind === "front-matter"),
      ...(spaceOnly ? { white_space_only: true } : {}),
      ...(hidden ? { hidden: true } : {}),
    });
  };

  const oldEnds = before.match(/\r?\n/g) ?? [];
  const newEnds = after.match(/\r?\n/g) ?? [];
  // With the same lines on both sides, their endings are all that can differ.
  let endsChanged = before.replaceAll("\r\n", "\n") === after.replaceAll("\r\n", "\n");
  /** Compares the endings of `count` lines, up to and with these two. The last line may have none, which is no change. */
  const compareEnds = (oldLine: number, newLine: number, count: number) => {
    for (let n = 1; n <= count && !endsChanged; n++) {
      const [o, w] = [oldEnds[oldLine - n], newEnds[newLine - n]];
      endsChanged = o !== undefined && w !== undefined && o !== w;
    }
  };

  const gaps: number[] = [];
  /** The last pair of passages that stand for each other. */
  let pair: [number, number] = [-1, -1];
  const paired = (x: number, y: number) => {
    // Beside a passage that came or went, the blank lines around it did too.
    if (pair[0] === x - 1 && pair[1] === y - 1 && old[x].gap !== now[y].gap) gaps.push(now[y].start);
    pair = [x, y];
    // Lines that came or went have no ending to compare with, so only passages of one length are compared.
    const [o, n] = [old[x], now[y]];
    if (o.end - o.start === n.end - n.start) compareEnds(o.end, n.end, n.end - n.start + 1 + (o.gap === n.gap ? n.gap : 0));
  };

  let i = 0;
  let j = 0;
  for (const [x, y] of [...matches(old, now, (p, q) => p.kind === q.kind && p.text === q.text), [old.length, now.length]]) {
    const removed = old.slice(i, x);
    const added = now.slice(j, y);
    let r = 0;
    let a = 0;
    for (const [p, q] of [...pairUp(removed, added), [removed.length, added.length]]) {
      while (r < p) record(removed[r++], null);
      while (a < q) record(null, added[a++]);
      if (p < removed.length) {
        paired(i + p, j + q);
        record(removed[r++], added[a++]);
      }
    }
    if (x < old.length) paired(x, y);
    i = x + 1;
    j = y + 1;
  }
  const windows = (s: string) => (s.match(/\r\n/g) ?? []).length;
  const ends = (s: string) => [windows(s) > 0, windows(s) < (s.match(/\n/g) ?? []).length].join();
  return { identical: false, changes, blank_lines_changed_at: gaps, line_endings_changed: endsChanged || ends(before) !== ends(after), missing_files };
}
