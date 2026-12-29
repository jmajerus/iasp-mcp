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

function rewriteProse(text: string, render: (inner: string, attributes: SpanAttributes) => string): string {
  const out: string[] = [];
  /** Where each open `[` sits in `out`, and whether it can open a span. */
  const open: { at: number; span: boolean }[] = [];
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
      open.push({ at: out.length, span: text[i + 1] !== "^" && text[i - 1] !== "]" });
    } else if (ch === "]" && open.length) {
      const opener = open.pop()!;
      const parsed = opener.span ? parseSpanAttributes(text, i + 1) : null;
      if (parsed) {
        const inner = out.splice(opener.at).slice(1).join("");
        out.push(render(inner, parsed.attributes));
        i = parsed.end;
        continue;
      }
    }
    out.push(ch);
    i++;
  }
  return out.join("");
}

/** Replace every bracketed span outside code, math and raw HTML with what `render` returns; inner spans come first. */
export function rewriteBracketedSpans(body: string, render: (inner: string, attributes: SpanAttributes) => string): string {
  return markdownChunks(body.split("\n"))
    .flatMap(({ kind, lines, blocks }) =>
      kind === "prose" ? blocks.map((block) => rewriteProse(block.join("\n"), render)) : [lines.join("\n")],
    )
    .join("\n");
}
