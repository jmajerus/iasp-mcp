/**
 * What a line-based reader of Pandoc Markdown must step over: code, raw HTML, math and escapes. Shared by the
 * bracketed-span rewriter (spans.ts) and the first-person check (first-person.ts), so both skip the same things.
 */

export interface MarkdownChunk {
  /** `prose`: consecutive non-blank lines, which inline markup can wrap across. `verbatim`: code, raw blocks, blank lines. */
  kind: "prose" | "verbatim";
  /** 0-based index of the first line. */
  start: number;
  lines: string[];
  /** The same lines, divided where Pandoc starts a new block without a blank line; inline markup ends there. */
  blocks: string[][];
}

const CODE_OPENER_RE = /^((?:\s*>)*)\s*(?:(`{3,})[^`]*|(~{3,}).*)$/;
const quoteDepth = (line: string) => /^(?:\s*>)*/.exec(line)![0].replace(/[^>]/g, "").length;

/**
 * The last line of the fenced code block that starts at line `i`, or -1 when none does. As in Pandoc, a fence that
 * never closes, or not within its block quote, starts none and is ordinary text.
 */
function codeBlockEnd(lines: string[], i: number): number {
  const m = CODE_OPENER_RE.exec(lines[i]);
  if (!m) return -1;
  const depth = quoteDepth(m[1]);
  const marker = m[2] ?? m[3];
  const closer = new RegExp(`^(?:\\s*>){${depth}}\\s*${marker[0]}{${marker.length},}\\s*$`);
  for (let j = i + 1; j < lines.length && quoteDepth(lines[j]) >= depth; j++) {
    if (closer.test(lines[j])) return j;
  }
  return -1;
}

/** Which lines belong to a fenced code block, where headings and `:::` are only text. */
export function fencedCodeLines(lines: string[]): boolean[] {
  const inCode = lines.map(() => false);
  for (let i = 0; i < lines.length; i++) {
    const end = codeBlockEnd(lines, i);
    if (end === -1) continue;
    inCode.fill(true, i, end + 1);
    i = end;
  }
  return inCode;
}

const RAW_BLOCK_RE = /^\s{0,3}<(pre|script|style|textarea)(?:\s|>|$)/i;
/** A list item or footnote definition: indented lines after it continue it, and are not code. */
const CONTAINER_RE = /^\s*(?:[-*+]|\(?(?:\d+|[A-Za-z]|#)[.)]|\[\^[^\]\s]+\]:)\s/;

const QUOTE_PREFIX_RE = /^(?:\s{0,3}>[ \t]?)+/;

/** A list item or footnote as Pandoc tells one from wrapped text, inside a list or footnote: "A. Smith" is not one. */
const ROMAN = "(?=[ivxlcdm])m*(?:cm|cd|d?c{0,3})(?:xc|xl|l?x{0,3})(?:ix|iv|v?i{0,3})";
const ITEM = `(?:[-*+]|\\(?(?:\\d+|#|@[A-Za-z0-9_-]*|[abe-hjkn-uwyz]|${ROMAN})[.)]|\\(?[A-Z]\\)|[A-Z]\\.(?=\\s\\s)|\\[\\^[^\\]\\s]+\\]:)(?:\\s+|$)`;
const ITEM_RE = new RegExp(`^\\s*${ITEM}`);
/** What may stand before a raw block on its line: block-quote marks, list markers, a footnote's label. */
const CONTAINER_PREFIX_RE = new RegExp(`^(?:\\s{0,3}>[ \\t]?|\\s*${ITEM})+`);
const HEADING_RE = new RegExp(`^(?:\\s*(?:${ITEM})+)?#+\\s`);
const LONE_TAG_RE = /^\s*<\/?[A-Za-z][^<>]*>\s*$/;
/** After a one-line paragraph: the underline that makes it a heading, or the definition that makes it a term. */
const AFTER_ONE_LINE_RE = /^\s*(?:=+|-+)\s*$|^\s{0,3}[:~]\s/;

/**
 * The last line of a raw block (`<pre>`, `<script>`...) that opens inside a quote, list item or footnote on line `i`
 * and closes on a later line of it, or -1 when there is none.
 */
function containedRawBlockEnd(lines: string[], i: number): number {
  const prefix = CONTAINER_PREFIX_RE.exec(lines[i])?.[0];
  const raw = prefix && RAW_BLOCK_RE.exec(lines[i].slice(prefix.length))?.[1];
  if (!raw) return -1;
  const closer = new RegExp(`</${raw}\\s*>`, "i");
  if (closer.test(lines[i])) return -1;
  const depth = quoteDepth(lines[i]);
  for (let j = i + 1; j < lines.length && quoteDepth(lines[j]) >= depth; j++) {
    if (closer.test(lines[j])) return j;
  }
  return -1;
}

/**
 * Split Markdown lines into prose and what inline markup never applies to. Text inside other raw HTML, such as a
 * `<div>` or a table cell, is prose: Pandoc reads Markdown there.
 */
export function markdownChunks(lines: string[]): MarkdownChunk[] {
  const chunks: MarkdownChunk[] = [];
  const add = (kind: MarkdownChunk["kind"], index: number, startsBlock = false) => {
    const last = chunks[chunks.length - 1];
    if (last?.kind !== kind) {
      chunks.push({ kind, start: index, lines: [lines[index]], blocks: [[lines[index]]] });
      return;
    }
    last.lines.push(lines[index]);
    if (startsBlock) last.blocks.push([lines[index]]);
    else last.blocks[last.blocks.length - 1].push(lines[index]);
  };
  /** The current block: its quote depth, whether a list item can end it, and whether its one line is all of it. */
  let block = { depth: 0, inContainer: false, complete: false };
  /** By block-quote depth: whether indented lines continue a list item or footnote there. */
  const inContainer: boolean[] = [];
  let previousBlank = true;
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    // A block that runs to its own closing line, blank lines included.
    let closes: ((l: string) => boolean) | null = null;
    const codeEnd = Math.max(codeBlockEnd(lines, i), containedRawBlockEnd(lines, i));
    const raw = RAW_BLOCK_RE.exec(line)?.[1];
    if (codeEnd !== -1) {
      while (i <= codeEnd) add("verbatim", i++);
      previousBlank = false;
      continue;
    }
    if (raw && !new RegExp(`</${raw}>`, "i").test(line)) {
      closes = (l) => new RegExp(`</${raw}>`, "i").test(l);
    } else if (/^\s*<!--/.test(line) && !line.includes("-->")) {
      closes = (l) => l.includes("-->");
    }
    if (closes) {
      add("verbatim", i++);
      while (i < lines.length) {
        const done = closes(lines[i]);
        add("verbatim", i++);
        if (done) break;
      }
      previousBlank = false;
      continue;
    }
    const prefix = QUOTE_PREFIX_RE.exec(line)?.[0] ?? "";
    const content = line.slice(prefix.length);
    const depth = prefix.replace(/[^>]/g, "").length;
    if (!content.trim()) {
      add("verbatim", i++);
      previousBlank = true;
      continue;
    }
    const afterBlank = previousBlank;
    previousBlank = false;
    inContainer.length = Math.min(inContainer.length, depth + 1);
    // A block quote at the margin ends the list or footnote before it, so indented lines after the quote are code.
    if (afterBlank && depth > 0 && prefix.startsWith(">")) inContainer[0] = false;
    if (CONTAINER_RE.test(content)) inContainer[depth] = true;
    else if (afterBlank && !/^(?: {2,}|\t)/.test(content)) inContainer[depth] = false;
    const indentedCode = /^(?: {4}|\t)/.test(content) && !inContainer[depth] && (afterBlank || chunks[chunks.length - 1]?.kind === "verbatim");
    const last = chunks[chunks.length - 1];
    const startsBlock =
      last?.kind !== "prose" ||
      block.complete ||
      (block.inContainer && block.depth === depth && ITEM_RE.test(content)) ||
      (last.blocks[last.blocks.length - 1].length === 1 && AFTER_ONE_LINE_RE.test(content));
    if (startsBlock) {
      const heading = HEADING_RE.test(inContainer[depth] ? content.trimStart() : content);
      block = { depth, inContainer: inContainer[depth] ?? false, complete: heading || LONE_TAG_RE.test(content) };
    } else block.complete = false;
    add(indentedCode || raw ? "verbatim" : "prose", i++, startsBlock);
  }
  return chunks;
}

/**
 * The end of the code span, math, HTML tag, comment or raw element, raw TeX command or backslash escape that starts at `i`,
 * or `i` when none does.
 */
export function skipInlineAtom(text: string, i: number): number {
  const ch = text[i];
  if (ch === "\\") {
    const tex = /\\[A-Za-z]+\*?(?:\[[^\]\n]*\]|\{[^{}\n]*\})*/y;
    tex.lastIndex = i;
    return tex.exec(text) ? tex.lastIndex : Math.min(i + 2, text.length);
  }
  if (ch === "`") {
    let n = 1;
    while (text[i + n] === "`") n++;
    const runs = /`+/g;
    runs.lastIndex = i + n;
    for (let m = runs.exec(text); m; m = runs.exec(text)) {
      if (m[0].length === n) return m.index + n;
    }
    return i + n;
  }
  if (ch === "$") {
    if (text[i + 1] === "$") {
      const end = text.indexOf("$$", i + 2);
      return end === -1 ? i + 2 : end + 2;
    }
    // Pandoc: no space inside either `$`, and no digit after the closing one (so "$20 and $30" is money).
    const math = /\$(?=\S)(?:\\[\s\S]|[^\\$])*?(?<=\S)\$(?!\d)/y;
    math.lastIndex = i;
    return math.exec(text) ? math.lastIndex : i;
  }
  if (ch === "<") {
    // The text of these is literal, so all of the element is stepped over, not only its tags.
    const raw = /<(pre|script|style|textarea)(?=[\s>])[^<>]*>[\s\S]*?<\/\1\s*>/iy;
    raw.lastIndex = i;
    if (raw.exec(text)) return raw.lastIndex;
    const tag = /<!--[\s\S]*?-->|<\/?[A-Za-z](?:"[^"]*"|'[^']*'|[^<>"'])*>/y;
    tag.lastIndex = i;
    return tag.exec(text) ? tag.lastIndex : i;
  }
  return i;
}
