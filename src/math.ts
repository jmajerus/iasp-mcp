import { spawnSync } from "node:child_process";
import { markdownChunks, skipInlineAtom } from "./inline.js";

/**
 * TeX math (`$d = 1.23$`, `$$...$$`) means nothing to Ghost's or plain Markdown, which print the dollar signs to the
 * reader. This rewrites it with Pandoc: as italics, `<sub>` and `<sup>` where those can say it, and otherwise, in
 * Ghost, as MathML, which browsers show without a script. Plain Markdown keeps the TeX that needs more than italics.
 */

const MARKER = "IASPMATH";
const READER = "markdown+citations";
/** A link's address, or a bare URL: a `$` there is part of the address. */
const ADDRESS_RE = /\]\([^()\s]*(?:\([^()\s]*\)[^()\s]*)*|https?:\/\/[^\s<>)\]]+/y;

/** Two prices that Pandoc would pair into one formula, dropping both dollar signs: `$5 (US$ 30)`. */
const isMoney = (atom: string, after: string) => /^\$\d[\s\S]*[A-Z]\$$/.test(atom) && /^\s?\d/.test(after);

interface Formula {
  /** As Pandoc should read it, on one line, dollar signs included. */
  source: string;
  display: boolean;
}

/** `text` in pieces, each either prose or one formula. */
function splitMath(text: string): (string | Formula)[] {
  const pieces: (string | Formula)[] = [];
  let from = 0;
  let i = 0;
  while (i < text.length) {
    ADDRESS_RE.lastIndex = i;
    if (ADDRESS_RE.exec(text)) {
      i = ADDRESS_RE.lastIndex;
      continue;
    }
    const end = skipInlineAtom(text, i);
    const atom = text.slice(i, end);
    const display = atom.startsWith("$$");
    if (atom[0] === "$" && atom.replace(/[$\s]/g, "") && atom.endsWith(display ? "$$" : "$") && !isMoney(atom, text.slice(end, end + 2))) {
      pieces.push(text.slice(from, i), { source: atom.replace(/[ \t]*\n(?:[ \t]*>)*[ \t]*/g, " "), display });
      from = end;
    }
    i = Math.max(end, i + 1);
  }
  pieces.push(text.slice(from));
  return pieces;
}

/** Each formula as Pandoc's HTML writer gives it, or null where it could only repeat the TeX. */
function convert(formulas: Formula[], mathml: boolean): (string | null)[] | null {
  const res = spawnSync("pandoc", ["-f", READER, "-t", "html", "--wrap=none", ...(mathml ? ["--mathml"] : [])], {
    input: formulas.map((f, i) => `${MARKER}${i} ${f.source}`).join("\n\n"),
    encoding: "utf8",
    timeout: 60_000,
  });
  if (res.error || res.status !== 0) return null;
  const out: (string | null)[] = formulas.map(() => null);
  for (const m of res.stdout.matchAll(new RegExp(`<p>${MARKER}(\\d+) ([\\s\\S]*?)</p>`, "g"))) {
    const html = m[2].trim();
    const span = /^<span\s+class="math (?:inline|display)">([\s\S]*)<\/span>$/.exec(html);
    if (mathml) {
      if (/^<math\b/.test(html)) out[Number(m[1])] = html;
    } else if (span && !/^\$[\s\S]*\$$/.test(span[1])) {
      // Pandoc spaces operators with U+2004 and its like, which look right but defeat a search for "d = 1.23".
      out[Number(m[1])] = span[1].replace(/[\u2000-\u200a\u205f]/g, " ");
    }
  }
  return out;
}

/** HTML whose text Markdown leaves alone: what it could read as markup, a citation or a table cell becomes an entity. */
function shieldText(html: string): string {
  return html
    .split(/(<[^<>]*>)/)
    .map((part, i) => (i % 2 ? part : part.replace(/[*_`~^|$@\\[\]]/g, (c) => `&#${c.charCodeAt(0)};`)))
    .join("");
}

/** `<em>d</em>` as `*d*`, unless an asterisk or underscore beside it would change what that means. */
function withAsterisks(html: string, before: string, after: string): string {
  const merged = html.replace(/<\/em><em>/g, "");
  return merged.replace(/<em>([\p{L}\p{N}]+)<\/em>/gu, (tag, letters: string, at: number) => {
    const previous = at ? merged[at - 1] : before.slice(-1);
    const next = merged[at + tag.length] ?? after[0] ?? "";
    return /[*_\\]/.test(previous + next) ? tag : `*${letters}*`;
  });
}

const listed = (formulas: Formula[]) =>
  formulas.slice(0, 3).map((f) => f.source).join(", ") + (formulas.length > 3 ? `, … (+${formulas.length - 3} more)` : "");

/** Rewrite the TeX math of a rendered body, outside code and raw HTML, for a Markdown reader without math. */
export function rewriteMath(body: string, mode: "ghost" | "md", onWarning?: (message: string) => void): string {
  const pieces = markdownChunks(body.split("\n")).flatMap(({ kind, lines, blocks }, c) => [
    ...(c ? ["\n"] : []),
    ...(kind === "prose"
      ? blocks.flatMap((block, b) => [...(b ? ["\n"] : []), ...splitMath(block.join("\n"))])
      : [lines.join("\n")]),
  ]);
  const formulas = pieces.filter((p): p is Formula => typeof p !== "string");
  if (!formulas.length) return body;

  const simple = convert(formulas, false);
  if (!simple) {
    onWarning?.(`${formulas.length} formula(s) left as TeX, so readers see the dollar signs: pandoc could not run. (${listed(formulas)})`);
    return body;
  }
  // Italics can't centre a displayed formula, so Ghost gets MathML for those too.
  const needsMathml = (i: number) => mode === "ghost" && (simple[i] === null || formulas[i].display);
  const mathml = formulas.some((_, i) => needsMathml(i)) ? convert(formulas, true) : null;

  const asMathml: Formula[] = [];
  const left: Formula[] = [];
  let n = 0;
  const out = pieces.map((piece, at) => {
    if (typeof piece === "string") return piece;
    const i = n++;
    const math = needsMathml(i) ? mathml?.[i] : null;
    if (math) {
      asMathml.push(piece);
      // The annotation repeats the TeX, which Markdown would read as markup.
      return shieldText(math.replace(/<annotation\b[\s\S]*?<\/annotation>|<\/?semantics>/g, ""));
    }
    const html = simple[i];
    if (html === null) {
      left.push(piece);
      return piece.source;
    }
    const neighbour = (k: number) => (typeof pieces[k] === "string" ? (pieces[k] as string) : "");
    return withAsterisks(shieldText(html), neighbour(at - 1), neighbour(at + 1));
  });
  if (asMathml.length) {
    onWarning?.(
      `${asMathml.length} formula(s) written as MathML, which browsers show but most email programs don't; check them if the post goes out as a newsletter. (${listed(asMathml)})`,
    );
  }
  if (left.length) {
    onWarning?.(
      `${left.length} formula(s) left as TeX, so a reader without math support sees the dollar signs: ${
        mode === "ghost" ? "Pandoc could not read them" : "they need more than italics, subscripts and superscripts"
      }. (${listed(left)})`,
    );
  }
  return out.join("");
}
