import { markdownChunks, skipInlineAtom } from "./inline.js";

/**
 * Pandoc bracketed spans (`[text]{.class key="value"}`) mean nothing to Ghost's or plain Markdown, which print the
 * brackets and attributes to the reader. This reads them as Pandoc does and rewrites them.
 */

export interface SpanAttributes {
  id?: string;
  classes: string[];
  attrs: Record<string, string>;
}

const ATTRIBUTE_RE =
  /#([^\s{}"'=]+)|\.(\p{L}[\p{L}\p{N}_:.-]*)|([\p{L}_:][\p{L}\p{N}_:.-]*)=(?:"((?:\\[\s\S]|[^"\\])*)"|'((?:\\[\s\S]|[^'\\])*)'|([^\s"'{}]*))|-/uy;

/** The attribute list that starts at the `{` at `i`, or null when the braces hold anything else. */
export function parseSpanAttributes(text: string, i: number): { attributes: SpanAttributes; end: number } | null {
  if (text[i] !== "{") return null;
  const attributes: SpanAttributes = { classes: [], attrs: {} };
  let pos = i + 1;
  for (;;) {
    while (/\s/.test(text[pos] ?? "")) pos++;
    if (text[pos] === "}") return { attributes, end: pos + 1 };
    ATTRIBUTE_RE.lastIndex = pos;
    const m = ATTRIBUTE_RE.exec(text);
    if (!m) return null;
    pos = ATTRIBUTE_RE.lastIndex;
    if (!/[\s}]/.test(text[pos] ?? "")) return null;
    if (m[1]) attributes.id = m[1];
    else if (m[2]) attributes.classes.push(...m[2].split(".").filter(Boolean));
    else if (m[3]) attributes.attrs[m[3]] = (m[4] ?? m[5] ?? m[6] ?? "").replace(/\\([^\p{L}\p{N}\s])/gu, "$1").replace(/\s+/g, " ");
  }
}

/** What replaces a span; `source` is its attribute list as written, braces included. */
type RenderSpan = (inner: string, attributes: SpanAttributes, source: string) => string;

/**
 * `onPlain` is told of each `]` that ends no span: where it is, and where its `[` is (-1 when this block has none).
 * The `[` of a footnote reference or of the second half of `[text][ref]` can't open a span, so those are left out.
 */
function rewriteProse(text: string, render: RenderSpan, onPlain?: (from: number, to: number) => void): string {
  const out: string[] = [];
  /** Where each open `[` sits in `out` and in `text`, and whether it can open a span. */
  const open: { at: number; from: number; span: boolean }[] = [];
  let i = 0;
  while (i < text.length) {
    const skipped = skipInlineAtom(text, i);
    if (skipped > i) {
      out.push(text.slice(i, skipped));
      i = skipped;
      continue;
    }
    const ch = text[i];
    if (ch === "[") {
      // `[^1]` is a footnote reference, and the second half of `[text][ref]` belongs to a link.
      open.push({ at: out.length, from: i, span: text[i + 1] !== "^" && text[i - 1] !== "]" });
    } else if (ch === "]") {
      const opener = open.pop();
      const parsed = opener?.span ? parseSpanAttributes(text, i + 1) : null;
      if (opener && parsed) {
        const inner = out.splice(opener.at).slice(1).join("");
        out.push(render(inner, parsed.attributes, text.slice(i + 1, parsed.end)));
        i = parsed.end;
        continue;
      }
      if (!opener || opener.span) onPlain?.(opener?.from ?? -1, i);
    }
    out.push(ch);
    i++;
  }
  return out.join("");
}

/** Replace every bracketed span outside code, math and raw HTML with what `render` returns; inner spans come first. */
export function rewriteBracketedSpans(body: string, render: RenderSpan): string {
  return markdownChunks(body.split("\n"))
    .flatMap(({ kind, lines, blocks }) =>
      kind === "prose" ? blocks.map((block) => rewriteProse(block.join("\n"), render)) : [lines.join("\n")],
    )
    .join("\n");
}

export interface MistypedSpan {
  /** 1-based line, within the text given, of the `]` before the attributes. */
  line: number;
  /** The markup as written, shortened from its start when it is long. */
  excerpt: string;
  problem: string;
  /** What a reader gets. */
  effect: string;
  fix: string;
}

/** `{` and then what only an attempt at attributes starts with: `.class`, `#id`, `key=`, `key:`. So `[a-z]{2}` is not one. */
const ATTRIBUTES_LIKE_RE = /\{\s*(?:[.#]\p{L}|["'“”‘’]?\p{L}[\p{L}\p{N}_-]*["'“”‘’]?\s*[=:])/uy;
/** A class without its dot, as in `[text]{draft}`. */
const BARE_CLASS_RE = /\{\s*\p{L}[\p{L}\p{N}_-]+\s*\}/uy;
/** Attributes in the place of a link's address: `(key="value")`, `(key=value)` or `(.class)`. */
const PARENTHESIZED_RE = /\(\s*(?:\p{L}[\p{L}\p{N}_-]*\s*=\s*(?:["'“”‘’][^)\n]*|[^()/.?&:#%\n]*)|\.\p{L}[\p{L}\p{N}_-]*\s*)\)/uy;
const HEADING_LINE_RE = /^\s*(?:>\s*)*#{1,6}\s/;
const UNDERLINE_RE = /^\s*(?:=+|-+)\s*$/;

const matchAt = (re: RegExp, text: string, at: number): number => {
  re.lastIndex = at;
  return re.exec(text) ? re.lastIndex : -1;
};

/**
 * Markup that was meant as a bracketed span but isn't one, so that its attributes do nothing and a render prints the
 * markup: attributes that don't parse, a space before them, parentheses in place of braces, or a `[` in another
 * paragraph.
 */
export function findMistypedSpans(body: string): MistypedSpan[] {
  const found: MistypedSpan[] = [];
  const inBlock = (text: string, firstLine: number, underlined: boolean) => {
    rewriteProse(text, (inner, _attributes, source) => `[${inner}]${source}`, (from, to) => {
      const at = to + 1;
      const brace = at + /^\s*/.exec(text.slice(at))![0].length;
      const spaced = brace > at;
      const report = (start: number, problem: string, fix: string) => {
        const lineEnd = /\n|$/g;
        lineEnd.lastIndex = start;
        const close = text.indexOf(text[start] === "(" ? ")" : "}", start);
        const end = close === -1 ? lineEnd.exec(text)!.index : close + 1;
        const markup = text.slice(Math.max(from, 0), end).replace(/\s+/g, " ").trim();
        found.push({
          line: firstLine + (text.slice(0, to).match(/\n/g)?.length ?? 0),
          excerpt: markup.length <= 140 ? markup : `…${markup.slice(-139)}`,
          problem,
          effect: text[start] === "(" ? "It becomes a broken link" : "Readers see its brackets and attributes",
          fix,
        });
      };
      if (from !== -1 && matchAt(PARENTHESIZED_RE, text, at) !== -1) {
        report(at, "it has parentheses where braces belong", 'Write [text]{key="value"}, with braces.');
        return;
      }
      const like = matchAt(ATTRIBUTES_LIKE_RE, text, brace) !== -1;
      if (!like && (spaced || matchAt(BARE_CLASS_RE, text, brace) === -1)) return;
      const parsed = parseSpanAttributes(text, brace);
      if (spaced) {
        // `## About [sic] {.unnumbered}`: the braces belong to the heading.
        if (parsed && (underlined || HEADING_LINE_RE.test(text)) && !text.slice(parsed.end).trim()) return;
      }
      if (from === -1) {
        report(brace, "its opening [ is missing or in another paragraph", "Keep a span within one paragraph; to mark several, put them in a ::: {.class} block.");
      } else if (!parsed) {
        report(brace, "its attributes can't be read", 'Write [text]{.class key="value"}: a dot before a class, = before a value, quotes around a value with spaces, and a closing }.');
      } else {
        report(brace, "there is a space between its ] and its {", "Remove the space.");
      }
    });
  };
  for (const { kind, start, blocks } of markdownChunks(body.split("\n"))) {
    if (kind !== "prose") continue;
    let line = start + 1;
    blocks.forEach((block, i) => {
      inBlock(block.join("\n"), line, UNDERLINE_RE.test(blocks[i + 1]?.[0] ?? ""));
      line += block.length;
    });
  }
  return found;
}

/** What to tell a person about one, without its line. */
export const mistypedSpanMessage = ({ excerpt, problem, effect }: MistypedSpan): string =>
  `This markup isn't a span, because ${problem}. ${effect}: ${excerpt}`;
