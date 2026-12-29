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
}

const CODE_FENCE_RE = /^(?:\s*>)*\s*(`{3,}|~{3,})/;
const RAW_BLOCK_RE = /^\s{0,3}<(pre|script|style|textarea)(?:\s|>|$)/i;
/** A list item or footnote definition: indented lines after it continue it, and are not code. */
const CONTAINER_RE = /^\s*(?:[-*+]|\(?(?:\d+|[A-Za-z]|#)[.)]|\[\^[^\]\s]+\]:)\s/;

const QUOTE_PREFIX_RE = /^(?:\s{0,3}>[ \t]?)+/;

/**
 * Split Markdown lines into prose and what inline markup never applies to. Text inside other raw HTML, such as a
 * `<div>` or a table cell, is prose: Pandoc reads Markdown there.
 */
export function markdownChunks(lines: string[]): MarkdownChunk[] {
  const chunks: MarkdownChunk[] = [];
  const add = (kind: MarkdownChunk["kind"], index: number) => {
    const last = chunks[chunks.length - 1];
    if (last?.kind === kind) last.lines.push(lines[index]);
    else chunks.push({ kind, start: index, lines: [lines[index]] });
  };
  /** By block-quote depth: whether indented lines continue a list item or footnote there. */
  const inContainer: boolean[] = [];
  let previousBlank = true;
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    // A block that runs to its own closing line, blank lines included.
    let closes: ((l: string) => boolean) | null = null;
    const fence = CODE_FENCE_RE.exec(line)?.[1];
    const raw = RAW_BLOCK_RE.exec(line)?.[1];
    if (fence) {
      closes = (l) => {
        const c = /^(?:\s*>)*\s*(`{3,}|~{3,})\s*$/.exec(l)?.[1];
        return c !== undefined && c[0] === fence[0] && c.length >= fence.length;
      };
    } else if (raw && !new RegExp(`</${raw}>`, "i").test(line)) {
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
    if (CONTAINER_RE.test(content)) inContainer[depth] = true;
    else if (afterBlank && !/^(?: {2,}|\t)/.test(content)) inContainer[depth] = false;
    const indentedCode = /^(?: {4}|\t)/.test(content) && !inContainer[depth] && (afterBlank || chunks[chunks.length - 1]?.kind === "verbatim");
    add(indentedCode || raw ? "verbatim" : "prose", i++);
  }
  return chunks;
}

/**
 * The end of the code span, math, HTML tag or comment, raw TeX command or backslash escape that starts at `i`,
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
    const tag = /<!--[\s\S]*?-->|<\/?[A-Za-z](?:"[^"]*"|'[^']*'|[^<>"'])*>/y;
    tag.lastIndex = i;
    return tag.exec(text) ? tag.lastIndex : i;
  }
  return i;
}
