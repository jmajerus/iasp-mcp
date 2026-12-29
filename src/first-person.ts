import { readFrontMatter } from "./ai-credit.js";
import { type AstNode, extractFrontmatter, parseMarkdownFences } from "./ghost.js";
import { markdownChunks, skipInlineAtom } from "./inline.js";
import type { ValidationIssue } from "./markdown.js";

/**
 * First-person singular words ("I", "me", "my", "myself") outside quotations. Under a person's byline they speak for
 * that person, so a draft an agent worked on needs each one confirmed.
 *
 * Skipped: quotations and block quotes, epigraphs, titles and utterances in italics, questions after a label, code, math, comments, citations,
 * link targets, and the reference list. "Mine" is left out, since it is as often a noun.
 */

export interface FirstPersonSentence {
  /** 1-based line of the sentence's first first-person word. */
  line: number;
  sentence: string;
  /** The sentence, cut to about 140 characters around the word when it is longer. */
  excerpt: string;
}

/** Work and division names whose "I" is a numeral when they are capitalized: Protocol I, Pre-Trial Chamber I. */
const NUMBERED =
  "Act|Annex|Appendix|Article|Book|Category|Chamber|Chapter|Class|Convention|Division|Figure|Framework|Grade|Group|Level|Model|Part|Phase|Protocol|Schedule|Section|Stage|Study|Table|Tier|Title|Type|Volume|War";
const NUMERAL_BEFORE_RE = new RegExp(
  `(?:\\b(?:${NUMBERED}|${NUMBERED.toUpperCase()})|\\b(?:vol|pt|ch|chap|no|bk|art|sec|fig|app)\\.)[\\s*_]+$`,
);
const LOWER_NUMERAL_BEFORE_RE = new RegExp(`\\b(?:${NUMBERED.toLowerCase()})[\\s*_]+$`);
const WORD_RE = /(?<![\p{L}\p{N}])(?:I(?:['’](?:m|ve|d|ll))?|[Mm]e|[Mm]y|[Mm]yself)(?![\p{L}\p{N}])/gu;
/** The end of a sentence, with any closing marks, footnote reference or citation after its full stop. */
const SENTENCE_END_RE = /[.!?…](?:["”'’)\]*_]|\[[^[\]]*\]|\([^()]*\))*\s+(?=["“'‘(\[*_]*\p{Lu})/gu;
const REFERENCES_RE = /^(#{1,6})\s+(?:Works Cited|References|Bibliography)\b/i;

/** Whether an "I" is a numeral, an initial, or part of an all-capitals slogan, from the text on each side of it. */
function notPronoun(before: string, after: string): boolean {
  if (/(?:^|\n)[#\s>*_-]*$/.test(before) && /^[.)](?:\s|$)/.test(after)) return true; // "I. Introduction"
  if (/\p{L}\.\s?$/u.test(before) && /^\./.test(after)) return true; // "A.I.", "J. I. Packer"
  if (/^\.\s?\p{Lu}\./u.test(after) || /^\.[\p{L}\p{N}]/u.test(after)) return true; // "I. F. Stone", "I.F.", "I.3"
  if (/(?<!-)-$/.test(before) || /^(?:[-–][\p{L}\p{N}]|--\p{Lu})/u.test(after)) return true; // "Phase-I", "I-95", Buber's "I–It"
  if (/^\s*(?:[–/&,]|and|or|to)\s*(?:II|III|IV|V)\b/.test(after)) return true; // "I and II"
  if (/^\s+\p{Lu}{2,}/u.test(after)) return true; // "I AM A MAN"
  if (/[\p{L}\p{N}]\($/u.test(before) && /^\)/.test(after)) return true; // "silver(I)"
  if (NUMERAL_BEFORE_RE.test(before)) return true;
  const word = /(\p{L}+)\s+$/u.exec(before)?.[1];
  if (word && new RegExp(`(?<!\\p{L})${word}\\s+II\\b`, "u").test(before + after)) return true; // "meiosis I … meiosis II"
  const stops = /^[*_]*(?:[.,;:)\]]|['’]s\b|\s*$)/.test(after);
  if (stops && LOWER_NUMERAL_BEFORE_RE.test(before)) return true;
  // "Elizabeth I," but not "as did Elizabeth. I": a capitalized word mid-sentence, then punctuation.
  return stops && /[\p{L}\p{N},;]\s+\p{Lu}\p{Ll}+\s$/u.test(before);
}

const blank = (s: string) => s.replace(/[^\n]/g, " ");

/** Blank out (keeping every position) what isn't the author's own prose. */
function maskParagraph(source: string, nextStartsQuoted: boolean): string {
  let text = "";
  for (let i = 0; i < source.length; ) {
    const end = skipInlineAtom(source, i);
    if (end > i) {
      // An escaped quotation mark still opens or closes a quotation.
      const escaped = /^\\(["'])$/.exec(source.slice(i, end))?.[1];
      if (escaped) text += /[\p{L}\p{N}]/u.test(source[end] ?? "") && !/\S/.test(source[i - 1] ?? "") ? ` ${escaped}` : `${escaped} `;
      else text += blank(source.slice(i, end));
      i = end;
    } else text += source[i++];
  }
  const mask = (re: RegExp, test: (m: RegExpMatchArray) => boolean = () => true) => {
    text = text.replace(re, (...args) => {
      const match = args.slice(0, args.findIndex((a) => typeof a === "number")) as unknown as RegExpMatchArray;
      return test(match) ? blank(match[0]) : match[0];
    });
  };
  mask(/\[[^\[\]]*@[^\[\]]*\]/g); // citations
  mask(/(?<=\])\([^()\s]*(?:\s+"[^"]*")?\)|(?<=\])\{[^{}]*\}|https?:\/\/\S+/g); // link targets, attributes, URLs
  mask(/“[^”]*”/g);
  mask(/(?<![\p{L}\p{N}])"(?=\S)[^"]*"/gu);
  mask(/‘(?=\S)(?:[^’]|’(?=\p{L}))*’/gu);
  mask(/(?<![\p{L}\p{N}])'(?=[^\s\d])(?:[^']|'(?=\p{L}))*?[^\s']'(?![\p{L}\p{N}])/gu);
  // A quotation that runs into the next paragraph has no closing mark in this one.
  if (nextStartsQuoted) mask(/(?<![\p{L}\p{N}])["“](?=\S)[^"“”]*$/gu);
  // A question put in someone's mouth: "asks a question: who governs my choices?", "**Thoreau:** What does it ask of me?"
  mask(/(?<=\bquestions?:\s|(?:^|\n)\s*(?:[-*+]\s+)?\*\*[^*\n]+:\*\*\s)[^\n]*\?/g);
  // Italics that are a title or an utterance ("*Get me a coffee!*"); "*I* think" and other emphasis stays.
  mask(/(?<![\p{L}\p{N}*_])(\*{1,3}|_{1,3})(?=[^\s*_])([^*_]*[^\s*_])\1(?![\p{L}\p{N}*_])/gu, (m) => {
    const words = m[2].match(/[\p{L}'’]+/gu) ?? [];
    if (words.length < 2) return false;
    const capitalized = (w: string) => /^\p{Lu}/u.test(w);
    const title = words.every((w) => w.length < 4 || capitalized(w)) && words.slice(1).some((w) => w.length > 2 && capitalized(w));
    return title || /(?:[?!…]|\.{3})$/.test(m[2]);
  });
  return text;
}

/** About 140 characters of a long sentence around the point between `before` and `after`, cut at spaces. */
function excerptAround(before: string, after: string): string {
  const head = before.length <= 50 ? before.trimStart() : `…${before.slice(-50).replace(/^\S*\s/, "")}`;
  const room = 140 - head.length;
  return after.length <= room ? head + after.trimEnd() : `${head}${after.slice(0, room).replace(/\s\S*$/, "")}…`;
}

function sentencesIn(source: string, masked: string, line: number): FirstPersonSentence[] {
  const starts = [0, ...[...source.matchAll(SENTENCE_END_RE)].map((m) => m.index + m[0].length)];
  const found = new Map<number, FirstPersonSentence>();
  for (const m of masked.matchAll(WORD_RE)) {
    const before = masked.slice(0, m.index);
    const after = masked.slice(m.index + m[0].length);
    if (m[0] === "I" && notPronoun(before, after)) continue;
    // "My Lai", and names such as "the Me Too movement": a capital in mid-sentence is part of a name.
    if (/^M/.test(m[0]) && (/^\s+Lai\b/.test(after) || (/[\p{L}\p{N},;]\s+$/u.test(before) && !starts.includes(m.index)))) continue;
    const at = starts.findLastIndex((s) => s <= m.index);
    if (found.has(at)) continue;
    const clean = (from: number, to: number) => source.slice(from, to).replace(/\s+/g, " ");
    const end = starts[at + 1] ?? source.length;
    const sentence = clean(starts[at], end).trim();
    found.set(at, {
      line: line + (before.match(/\n/g)?.length ?? 0),
      sentence,
      excerpt: sentence.length <= 140 ? sentence : excerptAround(clean(starts[at], m.index), clean(m.index, end)),
    });
  }
  return [...found.values()];
}

/** Lines of `::: {.epigraph}` blocks, which are quotations, and of the fences themselves. */
function quotedLines(nodes: AstNode[], inEpigraph = false, out = new Set<number>()): Set<number> {
  for (const node of nodes) {
    if (node.kind === "text") {
      if (inEpigraph) out.add(node.line);
      continue;
    }
    out.add(node.startLine);
    if (!node.unclosed) out.add(node.endLine);
    quotedLines(node.children, inEpigraph || node.classes.some((c) => c === "epigraph" || c === "epigraph-inline"), out);
  }
  return out;
}

/** The sentences of a document that use the first person singular outside quotations. */
export function findFirstPerson(markdown: string): FirstPersonSentence[] {
  const { bodyStartLine, bodyLines } = extractFrontmatter(markdown);
  const skip = quotedLines(parseMarkdownFences(bodyLines, 0, bodyStartLine).nodes);
  let referencesLevel = 0;
  let inBlockQuote = false;
  // Blanked lines keep their place, so line numbers hold and they separate the paragraphs around them.
  const lines = bodyLines.map((line, i) => {
    if (!line.trim()) inBlockQuote = false;
    else if (/^\s*>/.test(line)) inBlockQuote = true;
    const heading = /^(#{1,6})\s/.exec(line);
    if (heading && referencesLevel && heading[1].length <= referencesLevel) referencesLevel = 0;
    const references = REFERENCES_RE.exec(line);
    if (references) referencesLevel = references[1].length;
    return inBlockQuote || referencesLevel || skip.has(bodyStartLine + i) ? "" : line;
  });
  const prose = markdownChunks(lines).filter((c) => c.kind === "prose");
  return prose.flatMap((chunk, i) => {
    const source = chunk.lines.join("\n");
    const masked = maskParagraph(source, /^\s*["“]/.test(prose[i + 1]?.lines[0] ?? ""));
    return sentencesIn(source, masked, bodyStartLine + chunk.start);
  });
}

/** One warning per first-person sentence, unless the document's provenance says only people wrote it. */
export function firstPersonIssues(markdown: string): ValidationIssue[] {
  const provenance = readFrontMatter(markdown).data.provenance as { collaboration?: unknown } | null | undefined;
  if (provenance?.collaboration === "human") return [];
  return findFirstPerson(markdown).map(({ line, excerpt }) => ({
    severity: "warning",
    code: "first-person",
    line,
    message: `Line ${line} speaks in the first person: "${excerpt}"`,
    suggestion:
      "Under a person's byline this means that person. Keep it only if it's their thought and they have approved the wording; otherwise give the inference with its evidence, or leave it out.",
  }));
}
