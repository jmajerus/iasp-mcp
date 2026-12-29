import { type DocumentCredit, readFrontMatter } from "./ai-credit.js";
import { type AstNode, extractFrontmatter, inStage, isHiddenHeading, parseMarkdownFences } from "./ghost.js";
import { markdownChunks, skipInlineAtom } from "./inline.js";
import type { ValidationIssue } from "./markdown.js";
import { rewriteBracketedSpans } from "./spans.js";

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
/** The end of a sentence, with any closing marks, footnote reference, citation or span attributes after its full stop. */
const SENTENCE_END_RE = /[.!?…](?:["”'’)\]*_]|\[[^[\]]*\]|\([^()]*\)|\{[^{}]*\})*\s+(?=["“'‘(\[*_]*\p{Lu})/gu;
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

function sentencesIn(source: string, masked: string, line: number, isTitle = false): FirstPersonSentence[] {
  const starts = [0, ...[...source.matchAll(SENTENCE_END_RE)].map((m) => m.index + m[0].length)];
  const found = new Map<number, FirstPersonSentence>();
  for (const m of masked.matchAll(WORD_RE)) {
    const before = masked.slice(0, m.index);
    const after = masked.slice(m.index + m[0].length);
    if (m[0] === "I" && notPronoun(before, after)) continue;
    // "My Lai", and names such as "the Me Generation": a capital in mid-sentence is part of a name, except in a title.
    // (Pandoc needs a heading's # at the start of the line; Ghost allows three spaces before it.)
    const named = /[\p{L}\p{N},;]\s+$/u.test(before) && !starts.includes(m.index) && !(isTitle || /(?:^|\n) {0,3}#{1,6}\s[^\n]*$/.test(before));
    if (/^M/.test(m[0]) && (/^\s+(?:Lai|Too)\b/.test(after) || named)) continue;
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

type Stage = "final" | "draft";

/**
 * Lines of `::: {.epigraph}` blocks, which are quotations, and of the fences themselves; and, when a build `stage` is
 * given, the blocks and headings it leaves out.
 */
function skippedLines(nodes: AstNode[], stage: Stage | undefined, skipped = false, out = new Set<number>()): Set<number> {
  for (const node of nodes) {
    if (node.kind === "text") {
      if (skipped || (stage && !node.code && isHiddenHeading(node.text, stage))) out.add(node.line);
      continue;
    }
    out.add(node.startLine);
    if (!node.unclosed) out.add(node.endLine);
    const skips = node.classes.some((c) => c === "epigraph" || c === "epigraph-inline") || (stage && !inStage(node.classes, stage));
    skippedLines(node.children, stage, skipped || Boolean(skips), out);
  }
  return out;
}

/** The body without the spans a build at `stage` leaves out, line for line. */
function withoutHiddenSpans(bodyLines: string[], stage: Stage): string[] {
  return rewriteBracketedSpans(bodyLines.join("\n"), (inner, { classes }, source) => {
    const span = `[${inner}]${source}`;
    return inStage(classes, stage) ? span : span.replace(/[^\n]/g, "");
  }).split("\n");
}

/**
 * The sentences of a document that use the first person singular outside quotations; with a build `stage`, only those
 * that build shows.
 */
export function findFirstPerson(markdown: string, stage?: Stage): FirstPersonSentence[] {
  const { bodyStartLine, bodyLines: written } = extractFrontmatter(markdown);
  const skip = skippedLines(parseMarkdownFences(written, 0, bodyStartLine).nodes, stage);
  const bodyLines = stage ? withoutHiddenSpans(written, stage) : written;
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

/** Front matter that readers see around the article: its title, and the summary shown in lists, search results and shares. */
const SHOWN_FIELDS = ["title", "subtitle", "summary", "description", "excerpt"];

/** The first-person sentences of a title or summary, which is text outside the article's body. */
const inField = (name: string, text: string) => sentencesIn(text, maskParagraph(text, false), 1, /title$/.test(name));

/** Whether a provenance record says only people wrote the document, so nobody else's "I" can be in it. */
const humanOnly = (provenance: unknown) => (provenance as { collaboration?: unknown } | null | undefined)?.collaboration === "human";

/** One warning per first-person sentence in the front matter readers see and in the body, unless the document's provenance says only people wrote it. */
export function firstPersonIssues(markdown: string): ValidationIssue[] {
  const { data, keyLines } = readFrontMatter(markdown);
  if (humanOnly(data.provenance)) return [];
  const fields = SHOWN_FIELDS.flatMap((name) => {
    const text = data[name];
    if (typeof text !== "string") return [];
    return inField(name, text).map(({ excerpt }) => ({ line: keyLines[name], where: ` (${name})`, excerpt }));
  });
  const body = findFirstPerson(markdown).map(({ line, excerpt }) => ({ line, where: "", excerpt }));
  return [...fields, ...body].map(({ line, where, excerpt }) => ({
    severity: "warning",
    code: "first-person",
    line,
    message: `Line ${line}${where} speaks in the first person: "${excerpt}"`,
    suggestion:
      "Under a person's byline this means that person. Keep it only if it's their thought and they have approved the wording; otherwise give the inference with its evidence, or leave it out.",
  }));
}

/**
 * One warning that lists every first-person sentence a saved draft shows, for the agent that saved it to pass on. A
 * caller's `credit` replaces the front matter's provenance, as it does in the render. `title` and `excerpt` are the
 * ones the draft is saved with, wherever they came from; `keptExcerpt` is one written in Ghost that the save leaves alone.
 */
export function firstPersonWarning(
  markdown: string,
  options: { stage?: Stage; credit?: DocumentCredit; title?: string; excerpt?: string; keptExcerpt?: string | null } = {},
): string | null {
  if (humanOnly(options.credit ? options.credit.provenance : readFrontMatter(markdown).data.provenance)) return null;
  const found = [
    ...inField("title", options.title ?? "").map((s) => ({ ...s, place: "title" })),
    ...inField("excerpt", options.excerpt ?? "").map((s) => ({ ...s, place: "excerpt" })),
    ...inField("excerpt", options.keptExcerpt ?? "").map((s) => ({ ...s, place: "excerpt already in Ghost" })),
    ...findFirstPerson(markdown, options.stage ?? "final").map((s) => ({ ...s, place: `line ${s.line}` })),
  ];
  if (!found.length) return null;
  // A title is often the article's first heading too, and an excerpt one of its sentences: list those words once.
  const places = new Map<string, { at: string[]; excerpt: string }>();
  for (const { sentence, excerpt, place } of found) {
    const words = sentence.replace(/^#{1,6}\s+/, "").replace(/[\s#]*(?:\{[^{}]*\})?$/, "");
    const same = places.get(words);
    if (same) same.at.push(place);
    else places.set(words, { at: [place], excerpt });
  }
  const listed = [...places.values()]
    .map(({ at, excerpt }) => `${at.join(", ").replace(/^./, (c) => c.toUpperCase())}: "${excerpt}"`)
    .join(" ");
  return (
    `First person in ${places.size} sentence${places.size === 1 ? "" : "s"}. Under a person's byline "I" means that person. ` +
    `If a sentence is your own inference, reword it without "I" and save again. Show the person the rest and ask whether each says what they think. ${listed}`
  );
}
