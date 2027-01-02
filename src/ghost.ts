import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { parseDocument as parseYamlDocument } from "yaml";
import { PROJECT_ROOT } from "./db.js";
import {
  defaultConceptRef,
  type ExternalConceptRef,
  type ParsedQuoteMarker,
  type ProvenanceManifest,
  type QuoteProvenance,
  IASP_TERM_IRI_PREFIX,
  parseConceptToken,
  terminologyPublicBase,
  parseQuoteMarkerComment,
  splitConceptList,
} from "./provenance.js";
import {
  BRIDGE_GHOST_STYLE,
  CALLOUT_GHOST_STYLE,
  DEFINITION_GHOST_STYLE,
  EXAMPLE_GHOST_STYLE,
  type GhostStyle,
  NOTE_VARIANT_SPECS,
  SIDEBAR_GHOST_STYLE,
} from "./rendering-profile.js";
import { GHOST_DECLARATIONS, ghostStyleKey, inlineStyle } from "./ghost-stylesheet.js";
import { resolveIncludePath } from "./include-path.js";
import { fencedCodeLines } from "./inline.js";
import { rewriteMath } from "./math.js";
import { findMistypedSpans, mistypedSpanMessage, rewriteBracketedSpans } from "./spans.js";

/**
 * TypeScript port of `iasp_tooling/scripts/ghost_export.py` and `update_ai_turns.py`.
 *
 * Resolves `::: {.include ...}` directives, filters `.draft` / `.final` blocks by stage,
 * replaces `{{meta:...}}` placeholders, and converts IASP semantic fenced blocks into
 * CommonMark Type-6 HTML `<div>` wrappers so Ghost renders inner Markdown natively.
 */

const WORKS_CITED_HEADING_RE = /^\s*##+\s+(Works Cited|References|Bibliography)\b/i;
// Three colons or more, as in Pandoc; a closer needn't be as long as its opener.
const FENCE_CLOSER_RE = /^:{3,}\s*$/;
const SINGLE_LINE_FENCE_RE = /^(:{3,}\s*\{[^}]+\})\s+(.*?)\s*:{3,}$/;
const INLINE_CONTENT_FENCE_RE = /^(:{3,}\s*\{[^}]+\})\s+(.+?)\s*$/;
/** Tags that open a CommonMark HTML block (types 1 and 6); any other leading tag, such as `<em>`, is inline. */
const HTML_BLOCK_TAGS =
  "address|article|aside|base|basefont|blockquote|body|caption|center|col|colgroup|dd|details|dialog|dir|div|dl|dt|fieldset|figcaption|figure|footer|form|frame|frameset|h[1-6]|head|header|hr|html|iframe|legend|li|link|main|menu|menuitem|nav|noframes|ol|optgroup|option|p|param|pre|script|search|section|style|summary|table|tbody|td|textarea|tfoot|th|thead|title|tr|track|ul";
const HTML_BLOCK_START = `<(?:!--|\\?|![A-Za-z]|!\\[CDATA\\[|\\/?(?:${HTML_BLOCK_TAGS})(?:\\s|\\/?>|$))`;
/**
 * A line that ends a paragraph in CommonMark (Ghost's dialect): heading, block quote, list item (an
 * ordered one only from 1), code or div fence, thematic break, or HTML block.
 */
const PARAGRAPH_INTERRUPT_RE = new RegExp(
  `^\\s{0,3}(?:#{1,6}(?:\\s|$)|>|[-*+]\\s+\\S|1[.)]\\s+\\S|\`{3}|~{3}|:{3}|(?:[-*_][ \\t]*){3,}$|${HTML_BLOCK_START})`,
  "i",
);
/**
 * Under paragraph text, a line of only `=` or only `-` makes that text a Setext heading (so `---` there is
 * an underline, not a thematic break).
 */
const SETEXT_UNDERLINE_RE = /^\s{0,3}(?:=+|-+)\s*$/;
/** The first line of an ordinary paragraph: none of the above, nor a table row, footnote, or other list item. */
const RUN_IN_PARAGRAPH_RE = /^\s{0,3}(?![-*+]\s|\d+[.)]\s|\||\[\^[^\]]+\]:)\S/;
const startsRunIn = (line: string) => RUN_IN_PARAGRAPH_RE.test(line) && !PARAGRAPH_INTERRUPT_RE.test(line);

export interface TextLineNode {
  kind: "text";
  text: string;
  line: number;
  /** In a fenced code block, or one of its fences. */
  code?: true;
}

export interface FenceAstNode {
  kind: "fence";
  classes: string[];
  attrs: Record<string, string>;
  id?: string;
  shorthand: boolean;
  startLine: number;
  endLine: number;
  unclosed?: boolean;
  children: AstNode[];
}

export type AstNode = TextLineNode | FenceAstNode;

export function parseFenceHeader(line: string): {
  classes: string[];
  attrs: Record<string, string>;
  id?: string;
  shorthand: boolean;
} | null {
  const stripped = line.trim();
  if (!stripped.startsWith(":::")) return null;
  const rest = stripped.replace(/^:+/, "").trim();
  if (!rest) return null; // closer

  const classes: string[] = [];
  const attrs: Record<string, string> = {};
  let id: string | undefined;
  let shorthand = false;

  if (rest.startsWith("{")) {
    const inner = rest.replace(/^\{/, "").replace(/\}$/, "");
    const tokenRe = /\.([^\s}{'"=]+)|#([^\s}{'"=]+)|([\w-]+)=(?:"([^"]*)"|'([^']*)'|(\S+))/g;
    for (const m of inner.matchAll(tokenRe)) {
      if (m[1]) {
        for (const chunk of m[1].toLowerCase().split(".")) {
          if (chunk) classes.push(chunk);
        }
      } else if (m[2]) {
        id = m[2];
      } else if (m[3]) {
        attrs[m[3]] = m[4] ?? m[5] ?? m[6] ?? "";
      }
    }
  } else {
    shorthand = true;
    const attrRe = /([\w-]+)=(?:"([^"]*)"|'([^']*)'|(\S+))/g;
    let firstSpace = rest.search(/\s/);
    const head = firstSpace === -1 ? rest : rest.slice(0, firstSpace);
    const tail = firstSpace === -1 ? "" : rest.slice(firstSpace + 1);
    for (const chunk of head.split(".")) {
      if (chunk) classes.push(chunk.toLowerCase());
    }
    for (const m of tail.matchAll(attrRe)) {
      const key = m[1];
      const val = m[2] ?? m[3] ?? m[4] ?? "";
      if (key === "id") id = val;
      else attrs[key] = val;
    }
    for (const tok of tail.split(/\s+/)) {
      if (tok.startsWith(".")) {
        for (const chunk of tok.slice(1).split(".")) {
          if (chunk) classes.push(chunk.toLowerCase());
        }
      } else if (tok.startsWith("#") && tok.length > 1) {
        id = tok.slice(1);
      }
    }
  }

  return {
    classes: classes.length ? [...new Set(classes)] : ["unknown"],
    attrs,
    ...(id ? { id } : {}),
    shorthand,
  };
}

/** Whether a closing `:::` is left for a fence opened on line `start`, once the fences after it have theirs. */
function hasCloser(lines: string[], isCode: boolean[], start: number): boolean {
  let depth = 1;
  for (let j = start + 1; j < lines.length; j++) {
    if (isCode[j]) continue;
    const stripped = lines[j].trim();
    if (FENCE_CLOSER_RE.test(stripped)) {
      if (--depth === 0) return true;
    } else if (!SINGLE_LINE_FENCE_RE.exec(stripped)?.[2] && parseFenceHeader(stripped)) depth++;
  }
  return false;
}

/**
 * Give fences that share a line with their content lines of their own. `::: {.class} :::` opens a block, as in Pandoc,
 * when a closing `:::` follows for it; otherwise it is an empty block.
 */
export function normalizeFenceLines(lines: string[]): string[] {
  return normalizeFences(lines).map(([line]) => line);
}

/** As normalizeFenceLines, giving each line with the index of the line it came from. */
export function normalizeFences(lines: string[]): [line: string, from: number][] {
  const result: [string, number][] = [];
  const isCode = fencedCodeLines(lines);
  for (const [i, line] of lines.entries()) {
    const push = (...added: string[]) => result.push(...added.map((l): [string, number] => [l, i]));
    if (isCode[i]) {
      push(line);
      continue;
    }
    const stripped = line.trim();
    const mSingle = SINGLE_LINE_FENCE_RE.exec(stripped);
    if (mSingle) {
      const content = mSingle[2].trim();
      if (content) push(mSingle[1], content, ":::");
      else push(mSingle[1], ...(hasCloser(lines, isCode, i) ? [] : [":::"]));
      continue;
    }
    const mInline = INLINE_CONTENT_FENCE_RE.exec(stripped);
    if (mInline && mInline[2].trim()) {
      push(mInline[1], mInline[2].trim());
      continue;
    }
    push(line);
  }
  return result;
}

/**
 * The front matter's top-level scalar values as strings (lists and mappings are left out; read those with
 * ai-credit.ts readFrontMatter). Parsed as YAML; a block that isn't valid YAML falls back to `key: value` lines.
 */
export function extractFrontmatter(text: string): { frontmatter: Record<string, string>; bodyStartLine: number; bodyLines: string[] } {
  const lines = text.split(/\r?\n/);
  const frontmatter: Record<string, string> = {};
  if (lines[0]?.trim() === "---") {
    for (let i = 1; i < lines.length; i++) {
      if (lines[i].trim() === "---" || lines[i].trim() === "...") {
        const yamlLines = lines.slice(1, i);
        const doc = parseYamlDocument(yamlLines.join("\n"));
        const data = doc.errors.length ? undefined : doc.toJS();
        if (data && typeof data === "object" && !Array.isArray(data)) {
          for (const [key, value] of Object.entries(data as Record<string, unknown>)) {
            if (typeof value === "string") frontmatter[key] = value.trim();
            else if (typeof value === "number" || typeof value === "boolean") frontmatter[key] = String(value);
            else if (value instanceof Date) frontmatter[key] = value.toISOString().slice(0, 10);
          }
        } else {
          for (const line of yamlLines) {
            const m = /^([\w-]+)\s*:\s*(.*)$/.exec(line);
            if (m) frontmatter[m[1].trim()] = m[2].trim().replace(/^["']|["']$/g, "");
          }
        }
        return { frontmatter, bodyStartLine: i + 2, bodyLines: lines.slice(i + 1) };
      }
    }
  }
  return { frontmatter, bodyStartLine: 1, bodyLines: lines };
}

export function parseMarkdownFences(lines: string[], startIndex = 0, lineOffset = 1, isCode = fencedCodeLines(lines)): {
  nodes: AstNode[];
  nextIndex: number;
  closed: boolean;
  extraClosers: number[];
} {
  const nodes: AstNode[] = [];
  const extraClosers: number[] = [];
  let i = startIndex;

  while (i < lines.length) {
    const line = lines[i];
    const stripped = line.trim();

    if (isCode[i]) {
      nodes.push({ kind: "text", text: line, line: lineOffset + i, code: true });
      i++;
      continue;
    }

    if (FENCE_CLOSER_RE.test(stripped)) {
      if (startIndex > 0) {
        return { nodes, nextIndex: i + 1, closed: true, extraClosers };
      }
      extraClosers.push(lineOffset + i);
      nodes.push({ kind: "text", text: line, line: lineOffset + i });
      i++;
      continue;
    }

    const header = parseFenceHeader(line);
    if (header) {
      const openLine = lineOffset + i;
      const inner = parseMarkdownFences(lines, i + 1, lineOffset, isCode);
      extraClosers.push(...inner.extraClosers);
      nodes.push({
        kind: "fence",
        classes: header.classes,
        attrs: header.attrs,
        ...(header.id ? { id: header.id } : {}),
        shorthand: header.shorthand,
        startLine: openLine,
        endLine: lineOffset + inner.nextIndex - 1,
        ...(inner.closed ? {} : { unclosed: true }),
        children: inner.nodes,
      });
      i = inner.nextIndex;
      continue;
    }

    nodes.push({ kind: "text", text: line, line: lineOffset + i });
    i++;
  }

  return { nodes, nextIndex: i, closed: false, extraClosers };
}

/** A document's blocks and lines, each with its line in the text as written. */
export function documentNodes(text: string): AstNode[] {
  const { bodyStartLine, bodyLines } = extractFrontmatter(text);
  const normal = normalizeFences(bodyLines);
  const lineOf = (i: number) => bodyStartLine + (normal[Math.min(i, normal.length - 1)]?.[1] ?? 0);
  const place = (node: AstNode): AstNode =>
    node.kind === "text"
      ? { ...node, line: lineOf(node.line) }
      : { ...node, startLine: lineOf(node.startLine), endLine: lineOf(node.endLine), children: node.children.map(place) };
  return parseMarkdownFences(normal.map(([line]) => line), 0, 0).nodes.map(place);
}

const GHOST_DELIVERY_SLUGS: Record<string, string> = {
  "front-matter": "front-matter",
  frontmatter: "front-matter",
  series: "series",
  part: "part",
  chapter: "chapter",
  section: "section",
  interlude: "interlude",
  bridge: "bridge",
  sidebar: "sidebar",
  aside: "sidebar",
  "sidebar-inline": "sidebar-inline",
  callout: "callout",
  note: "note",
  footnote: "footnote",
  endnotes: "endnotes",
  footnotes: "endnotes",
  epigraph: "epigraph",
  "epigraph-inline": "epigraph-inline",
  appendix: "appendix",
  "back-matter": "back-matter",
  backmatter: "back-matter",
};

const GHOST_MODIFIER_SLUGS: Record<string, string> = {
  thesis: "thesis",
  claim: "claim",
  counterpoint: "counterpoint",
  qualification: "qualification",
  implication: "implication",
  synthesis: "synthesis",
  integration: "integration",
  contrast: "contrast",
  reflection: "reflection",
  provocation: "provocation",
  example: "example",
  "case-study": "case-study",
  background: "background",
  context: "context",
  definition: "definition",
  gloss: "gloss",
  analogy: "analogy",
  insight: "insight",
  "insight-major": "insight-major",
  idea: "idea",
  usage: "usage",
  methodology: "methodology",
  diagnostic: "diagnostic",
  checklist: "checklist",
  warning: "warning",
  notice: "notice",
  caution: "caution",
  misuse: "misuse",
  assumption: "assumption",
  limitation: "limitation",
  scope: "scope",
  uncertainty: "uncertainty",
  disclosure: "disclosure",
  ai: "disclosure",
  responsibility: "responsibility",
  reflexive: "reflexive",
  breadcrumb: "breadcrumb",
  navigation: "navigation",
  transition: "transition",
  prelude: "prelude",
  closing: "closing",
};

export interface BlockProvenanceExtras {
  attrs?: Record<string, string>;
  quoteInfo?: QuoteProvenance | ParsedQuoteMarker;
  manifest?: ProvenanceManifest;
  /** Public term-page base; null for none. Omitted, TERMINOLOGY_PUBLIC_URL from process.env is used. */
  termBase?: string | null;
}

function resolvedTermBase(extras: BlockProvenanceExtras): string | null {
  return extras.termBase !== undefined ? extras.termBase : (terminologyPublicBase() ?? null);
}

/** RDFa Lite prefix for the passage markup (Dublin Core terms). */
const DCT_PREFIX = "dct: http://purl.org/dc/terms/";

const attrEscape = (value: string) => value.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;");

/** A block's semantic markup: attributes for its opening tag, and RDFa lines to put first inside it. */
export interface BlockSemantics {
  attrs: string;
  /** Empty `<span property=… resource=…></span>` lines (RDFa allows one value per attribute), or "". */
  rdfa: string;
}

/** External concepts (`concepts="scheme:slug"`, quote concepts) and quote provenance: data attributes and the concepts' IRIs. */
function externalConcepts(extras: BlockProvenanceExtras): { parts: string[]; iris: string[] } {
  const { attrs = {}, quoteInfo, manifest } = extras;
  const parts: string[] = [];

  if (quoteInfo) {
    parts.push(`data-quote-id="${quoteInfo.id}"`);
    if (quoteInfo.citekey) parts.push(`data-citekey="${quoteInfo.citekey}"`);
    if (quoteInfo.workKey) parts.push(`data-work-key="${quoteInfo.workKey}"`);
    if (quoteInfo.locator) parts.push(`data-quote-locator="${quoteInfo.locator}"`);
  }

  const rawTokens: string[] = [];
  const seen = new Set<string>();
  const addToken = (tok: string) => {
    const parsed = parseConceptToken(tok);
    if (parsed && !seen.has(parsed.raw)) {
      seen.add(parsed.raw);
      rawTokens.push(parsed.raw);
    }
  };

  for (const c of quoteInfo?.concepts ?? []) addToken(c);
  for (const key of ["concepts", "concept", "data-concepts"]) {
    if (attrs[key]) {
      for (const c of splitConceptList(attrs[key])) addToken(c.raw);
    }
  }

  if (!rawTokens.length) return { parts, iris: [] };

  const resolved: ExternalConceptRef[] = rawTokens.map((raw) => {
    if (manifest?.concepts[raw]) return manifest.concepts[raw];
    const p = parseConceptToken(raw)!;
    return defaultConceptRef(p.scheme, p.slug, resolvedTermBase(extras));
  });

  const termList = resolved.map((r) => r.publicUrl).filter(Boolean).join(" ");
  parts.push(`data-concepts="${resolved.map((r) => r.raw).join(" ")}"`);
  if (termList) parts.push(`data-concept-terms="${termList}"`);
  return { parts, iris: resolved.map((r) => r.uri) };
}

/**
 * The IASP terms a block's classes compose: its delivery role and modifiers, as slugs. A block has one delivery role.
 * If it names two, both are returned, sorted, since class order carries no meaning.
 */
function iaspTermSlugs(classes: string[]): { deliverySlugs: string[]; modifierSlugs: string[] } {
  const deliverySlugs: string[] = [];
  const modifierSlugs: string[] = [];
  const hasInsight = classes.includes("insight");
  const hasMajor = classes.includes("major");

  for (const raw of classes) {
    const cls = raw.toLowerCase();
    const dSlug = GHOST_DELIVERY_SLUGS[cls];
    if (dSlug) {
      if (!deliverySlugs.includes(dSlug)) deliverySlugs.push(dSlug);
    } else if (cls === "insight" && hasInsight && hasMajor) {
      if (!modifierSlugs.includes("insight-major")) modifierSlugs.push("insight-major");
    } else if (cls === "major" && hasInsight) {
      // handled above as insight-major
    } else {
      const mSlug = GHOST_MODIFIER_SLUGS[cls];
      if (mSlug && !modifierSlugs.includes(mSlug)) {
        modifierSlugs.push(mSlug);
      }
    }
  }
  return { deliverySlugs: deliverySlugs.sort(), modifierSlugs };
}

/**
 * A block's semantic markup. In RDFa the block is a passage (dct:Text) linked to every IASP term it composes
 * (dct:type: its delivery role and each modifier, none primary; https://id.linkcite.org/iasp/<slug>) and to
 * the external concepts it is about (dct:subject). The slug attributes stay for styling and scripts.
 */
export function buildBlockSemantics(classes: string[] = [], extras: BlockProvenanceExtras = {}): BlockSemantics {
  const external = externalConcepts(extras);
  const { deliverySlugs, modifierSlugs } = iaspTermSlugs(classes);
  const typeIris = [...deliverySlugs, ...modifierSlugs].map((s) => `${IASP_TERM_IRI_PREFIX}${s}`);

  const parts: string[] = [];
  if (classes.length) parts.push(`class="${classes.join(" ")}"`);
  if (deliverySlugs.length) parts.push(`data-iasp-delivery="${deliverySlugs.join(" ")}"`);
  if (modifierSlugs.length) parts.push(`data-iasp-modifiers="${modifierSlugs.join(" ")}"`);
  parts.push(...external.parts);

  const links = [
    ...typeIris.map((iri) => `<span property="dct:type" resource="${attrEscape(iri)}"></span>`),
    ...external.iris.map((iri) => `<span property="dct:subject" resource="${attrEscape(iri)}"></span>`),
  ];
  if (links.length) parts.push(`prefix="${DCT_PREFIX}"`, `typeof="dct:Text"`);
  return { attrs: parts.join(" "), rdfa: links.join("\n") };
}

/** `<div …>` plus its RDFa lines (which stay in the same HTML block, so Markdown leaves them alone). */
function openDiv(semantics: BlockSemantics, extraAttrs = ""): string {
  const attrs = [semantics.attrs, extraAttrs].filter(Boolean).join(" ");
  return `<div${attrs ? ` ${attrs}` : ""}>${semantics.rdfa ? `\n${semantics.rdfa}` : ""}`;
}

export function wrapGhostBlock(
  innerMd: string,
  style: GhostStyle,
  noBadge = false,
  classes: string[] = [],
  extras: BlockProvenanceExtras = {},
): string {
  // Its look is inline, for email and the Ghost editor; the site stylesheet (ghost-stylesheet.ts), keyed by
  // data-iasp-style, overrides it on the site.
  const opened = openDiv(
    buildBlockSemantics(["iasp-box", ...classes], extras),
    `data-iasp-style="${ghostStyleKey(style)}" style="${inlineStyle(GHOST_DECLARATIONS.box(style))}"`,
  );
  let header: string;
  if (noBadge) {
    header = `\n${opened}`;
  } else if (style.glyphOnly) {
    header = `\n${opened}\n<p class="iasp-glyph" style="${inlineStyle(GHOST_DECLARATIONS.glyph())}">${style.glyph}</p>`;
  } else {
    header = `\n${opened}\n<div class="iasp-badge" style="${inlineStyle(GHOST_DECLARATIONS.badge(style))}">${style.glyph} ${style.label}</div>`;
  }
  return `${header}\n\n${innerMd.trim()}\n\n</div>\n`;
}

export function wrapGhostEpigraph(innerMd: string, classes: string[] = ["epigraph"], extras: BlockProvenanceExtras = {}): string {
  // The epigraph is already rendered as a blockquote; drop an author-written "> " level so it doesn't nest.
  const quoted = epigraphLines(innerMd).map((l) => (l.trim() ? `> ${l}` : ">")).join("\n");
  if (extras.quoteInfo || (extras.attrs && (extras.attrs.concepts || extras.attrs.concept))) {
    return `\n${openDiv(buildBlockSemantics(classes, extras))}\n\n${quoted}\n\n</div>\n`;
  }
  return `\n${quoted}\n`;
}

/** Lines of an epigraph with one author-written "> " level dropped. */
function epigraphLines(innerMd: string): string[] {
  return innerMd
    .trim()
    .split(/\r?\n/)
    .map((l) => l.replace(/^(\s*)>[ \t]?/, "$1"));
}

/**
 * Ghost's epigraph: set apart from body quotations, narrower, pushed to the right and italic, with its own
 * semantics div (role="doc-epigraph") instead of a blockquote, which a Ghost theme styles as a body quote.
 */
export function wrapGhostEpigraphBlock(
  innerMd: string,
  classes: string[] = ["epigraph"],
  extras: BlockProvenanceExtras = {},
): string {
  const opened = openDiv(
    buildBlockSemantics(["iasp-epigraph", ...classes], extras),
    `role="doc-epigraph" style="${inlineStyle(GHOST_DECLARATIONS.epigraph())}"`,
  );
  return `\n${opened}\n\n${epigraphLines(innerMd).join("\n")}\n\n</div>\n`;
}

/** Ghost's interlude: a centred break, then the passage indented and italic, as a pause in the essay. */
export function wrapGhostInterlude(innerMd: string, classes: string[] = ["interlude"], extras: BlockProvenanceExtras = {}): string {
  const opened = openDiv(buildBlockSemantics(["iasp-interlude", ...classes], extras), `style="${inlineStyle(GHOST_DECLARATIONS.interlude())}"`);
  const pause = `<p class="iasp-interlude-break" aria-hidden="true" style="${inlineStyle(GHOST_DECLARATIONS.interludeBreak())}">⁂</p>`;
  return `\n${opened}\n${pause}\n\n${innerMd.trim()}\n\n</div>\n`;
}

/** Clean Markdown's interlude: the passage between two scene breaks. */
export function wrapMarkdownInterlude(innerMd: string): string {
  return `\n* * *\n\n${innerMd.trim()}\n\n* * *\n`;
}

export function wrapMarkdownBlock(innerMd: string, style: GhostStyle, noBadge = false): string {
  const lines = innerMd.trim().split(/\r?\n/);
  if (noBadge) {
    const quoted = lines.map((l) => (l.trim() ? `> ${l}` : ">"));
    return `\n${quoted.join("\n")}\n`;
  }
  if (style.glyphOnly) {
    const first = lines[0] ?? "";
    const canInline = first.length > 0 && !/^(#{1,6}\s|[-*+]\s|\d+\.\s|>)/.test(first.trim());
    if (canInline) {
      const rest = lines.slice(1).map((l) => (l.trim() ? `> ${l}` : ">"));
      return `\n${[`> ${style.glyph} ${first}`, ...rest].join("\n")}\n`;
    }
    const quoted = lines.map((l) => (l.trim() ? `> ${l}` : ">"));
    return `\n> ${style.glyph}\n>\n${quoted.join("\n")}\n`;
  }
  const quoted = lines.map((l) => (l.trim() ? `> ${l}` : ">"));
  return `\n> **${style.glyph} ${style.label}**\n>\n${quoted.join("\n")}\n`;
}

export interface AiDisclosureMetadata {
  turns?: number;
  turns_fuzzy_min?: number;
  turns_fuzzy_max?: number;
  turns_bucket_override?: string;
  disclosure_variant?: string;
  ai_disclosure?: string;
  technical_note?: string;
}

export function turnBucketLabel(turnCount: number): string {
  if (turnCount <= 5) return "a few";
  if (turnCount <= 9) return "several";
  if (turnCount <= 18) return "around a dozen";
  if (turnCount <= 48) return "a few dozen";
  return "dozens of";
}

export function buildTurnTokens(metadata: AiDisclosureMetadata): Record<string, string> {
  const turns = Math.max(0, Number.isFinite(Number(metadata.turns)) ? Math.trunc(Number(metadata.turns)) : 0);
  let fuzzyMin = metadata.turns_fuzzy_min !== undefined ? Math.max(0, Math.trunc(Number(metadata.turns_fuzzy_min))) : undefined;
  let fuzzyMax = metadata.turns_fuzzy_max !== undefined ? Math.max(0, Math.trunc(Number(metadata.turns_fuzzy_max))) : undefined;
  let fuzzy = "";
  let representative = turns;

  if (fuzzyMin !== undefined && fuzzyMax !== undefined && !Number.isNaN(fuzzyMin) && !Number.isNaN(fuzzyMax)) {
    if (fuzzyMax < fuzzyMin) [fuzzyMin, fuzzyMax] = [fuzzyMax, fuzzyMin];
    if (fuzzyMin === fuzzyMax) {
      fuzzy = `~${fuzzyMin}`;
      representative = fuzzyMin;
    } else {
      fuzzy = `~${fuzzyMin}-${fuzzyMax}`;
      representative = Math.max(0, Math.floor((fuzzyMin + fuzzyMax) / 2));
    }
  }

  const turnsDisplay = fuzzy || String(turns);
  const override = metadata.turns_bucket_override?.trim() ?? "";
  const turnsBucket = override || turnBucketLabel(representative);
  const turnsBucketPhrase = /\bturns?\b/i.test(turnsBucket) ? turnsBucket : `${turnsBucket} turns`;

  return {
    turns: String(turns),
    turns_exact: String(turns),
    turns_fuzzy: fuzzy,
    turns_display: turnsDisplay,
    turns_bucket: turnsBucket,
    turns_bucket_phrase: turnsBucketPhrase,
  };
}

export function formatDisclosureLine(template: string, tokens: Record<string, string>): string {
  let line = template;
  for (const [key, value] of Object.entries(tokens)) {
    line = line.replaceAll(`{${key}}`, value);
  }
  return line;
}

export function injectAiDisclosures(
  body: string,
  metadata: AiDisclosureMetadata,
  mode: "ghost" | "md" = "ghost",
): string {
  if (!metadata || Object.keys(metadata).length === 0) return body;
  // Legacy behaviour: a sidecar is skipped when the article already carries a hand-written disclosure.
  if (body.includes("AI Disclosure:") || body.includes("Technical Note:")) return body;
  const tokens = buildTurnTokens(metadata);
  const paragraphs: string[] = [];
  if (metadata.ai_disclosure?.trim()) paragraphs.push(formatDisclosureLine(metadata.ai_disclosure.trim(), tokens));
  if (metadata.technical_note?.trim()) paragraphs.push(formatDisclosureLine(metadata.technical_note.trim(), tokens));
  return injectDisclosureBlock(body, { paragraphs, variant: metadata.disclosure_variant ?? "ai", position: "end" }, mode);
}

/** Where the level-1 heading is that the lines start with, or -1. Blank lines, HTML comments and the start of a wrapper such as `::: {.article}` may precede it. */
function leadingH1At(lines: string[]): number {
  for (let i = 0; i < lines.length; i++) {
    const t = lines[i].trim();
    if (t.startsWith("<!--")) {
      while (i < lines.length && !lines[i].includes("-->")) i++;
      if (lines[i]?.trim().endsWith("-->")) continue;
      return -1;
    }
    if (!t || /^:{3,}[ \t]*[^:\s]/.test(t)) continue;
    return /^#[ \t]+\S/.test(t) ? i : -1;
  }
  return -1;
}

/** The text of the level-1 heading that a source starts with, without its attributes. */
export function leadingTitleH1(markdown: string): string | undefined {
  const lines = markdown.replace(/^---\r?\n[\s\S]*?\r?\n(?:---|\.\.\.)\s*(?:\r?\n|$)/, "").split(/\r?\n/);
  const heading = lines[leadingH1At(lines)]?.trim();
  return heading && /^#[ \t]+(.+?)[ \t#]*$/.exec(heading.replace(HEADING_ATTRS_RE, "$1 $2"))?.[1].trim();
}

/** In place of a box variant: a credit that names only people is a plain line, as it discloses no AI. assets/lua/ai_disclosure.lua knows it too. */
export const BYLINE = "byline";

/** A resolved AI disclosure block (see ai-credit.ts): its paragraphs, box variant, and where it goes. */
export interface DisclosureBlock {
  paragraphs: string[];
  /** A note variant, or BYLINE. */
  variant: string;
  /** "top": after the leading `# Title` (or at the top); "end": before Works Cited / References / Bibliography, or at the end. */
  position: "top" | "end" | null;
}

/** The block as it stands in the text. */
export function disclosureText({ paragraphs, variant }: Pick<DisclosureBlock, "paragraphs" | "variant">, mode: "ghost" | "md"): string {
  const key = variant.trim().toLowerCase() || "ai";
  const text = paragraphs.join("\n\n");
  if (key === BYLINE) return `\n${text}\n`;
  const style = NOTE_VARIANT_SPECS[key]?.ghost ?? NOTE_VARIANT_SPECS.ai.ghost;
  return mode === "md" ? wrapMarkdownBlock(text, style) : wrapGhostBlock(text, style, false, ["note", key]);
}

export function injectDisclosureBlock(body: string, block: DisclosureBlock, mode: "ghost" | "md" = "ghost"): string {
  if (!block.position || !block.paragraphs.length) return body;

  const wrapped = disclosureText(block, mode);

  const bodyLines = body.split(/\r?\n/);
  let insertAt = block.position === "top" ? 0 : bodyLines.length;
  if (block.position === "top") {
    insertAt = leadingH1At(bodyLines) + 1;
  } else {
    for (let i = 0; i < bodyLines.length; i++) {
      if (WORKS_CITED_HEADING_RE.test(bodyLines[i])) {
        insertAt = i;
        break;
      }
    }
  }

  const lines = ["", ...wrapped.trim().split(/\r?\n/), ""];
  return [...bodyLines.slice(0, insertAt), ...lines, ...bodyLines.slice(insertAt)].join("\n");
}

function detectNoteVariantKey(classes: string[]): string {
  if (classes.includes("insight") && classes.includes("major")) return "insight-major";
  for (const key of Object.keys(NOTE_VARIANT_SPECS)) {
    if (classes.includes(key)) return key;
  }
  return "insight";
}

export interface GhostRenderOptions {
  rootDir?: string;
  baseDir?: string;
  stage?: "final" | "draft";
  mode?: "ghost" | "md";
  metadata?: Record<string, string>;
  /** Legacy `.ai.json` metadata, printed as an end-of-article box (used only when `disclosure` is not given). */
  aiMetadata?: AiDisclosureMetadata;
  /** The resolved AI disclosure block (ai-credit.ts resolveAiDisclosure); it replaces `aiMetadata`. */
  disclosure?: DisclosureBlock;
  provenanceManifest?: ProvenanceManifest;
  /** Ghost mode only: keep the leading `# Title` H1 (default false, since Ghost's title field already shows it). */
  keepTitleH1?: boolean;
  /** Public term-page base for the data-concept-terms of external (non-IASP) concepts; null for none. Omitted, TERMINOLOGY_PUBLIC_URL from process.env. */
  termBase?: string | null;
  /** Told what a person should know about the result, such as text left out by a block that never closes. */
  onWarning?: (message: string) => void;
}

/** Remove the level-1 heading that a text starts with. */
export function stripLeadingTitleH1(body: string): string {
  const lines = body.split("\n");
  const at = leadingH1At(lines);
  if (at >= 0) lines.splice(at, lines[at + 1]?.trim() === "" ? 2 : 1);
  return lines.join("\n");
}

/** Pandoc's auto identifier for a heading's text (so a Ghost heading keeps the id the HTML render gives it). */
export function pandocAutoId(text: string): string {
  const plain = text
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1") // links and images: their text
    .replace(/<[^>]+>/g, "")
    .replace(/[*_`~]/g, "")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s_.-]/gu, "")
    .trim()
    .replace(/\s+/g, "-")
    .replace(/^[^\p{L}]+/u, "");
  return plain || "section";
}

const HEADING_ATTRS_RE = /^(#{1,6})[ \t]+(.*?)[ \t]*\{([^{}]*)\}[ \t]*$/;

/**
 * Pandoc heading attributes (`## Title {#id .bridge .reflection}`) mean nothing to Ghost's or plain Markdown,
 * which print them as text. In `md` they are dropped. In Ghost the id becomes an anchor inside the heading (so
 * `#id` links keep working), and a heading that composes IASP terms is followed by its passage RDFa, as in the
 * HTML render: `<div typeof="dct:Text" resource="#id">` with a dct:type link per term.
 */
export function rewriteHeadingAttributes(body: string, mode: "ghost" | "md", extras: BlockProvenanceExtras = {}): string {
  const out: string[] = [];
  const used = new Map<string, number>();
  const lines = body.split("\n");
  const isCode = fencedCodeLines(lines);
  for (const [i, line] of lines.entries()) {
    const m = isCode[i] ? null : HEADING_ATTRS_RE.exec(line);
    if (!m) {
      // A plain heading still takes its auto id, as Pandoc numbers repeats across all headings.
      const plain = isCode[i] ? null : /^#{1,6}[ \t]+(.+?)[ \t#]*$/.exec(line);
      if (plain) {
        const base = pandocAutoId(plain[1]);
        used.set(base, (used.get(base) ?? 0) + 1);
      }
      out.push(line);
      continue;
    }
    const [, hashes, text] = m;
    if (mode === "md") {
      out.push(`${hashes} ${text}`);
      continue;
    }
    const parsed = parseFenceHeader(`::: {${m[3]}}`);
    const classes = parsed?.classes.filter((c) => c !== "unknown") ?? [];
    const semantics = buildBlockSemantics(classes, extras);
    let id = parsed?.id;
    if (id) {
      used.set(id, (used.get(id) ?? 0) + 1);
    } else {
      // Pandoc gives every heading without an id an auto id; only one that needs an anchor gets it here.
      const base = pandocAutoId(text);
      const n = used.get(base) ?? 0;
      used.set(base, n + 1);
      if (semantics.rdfa) id = n ? `${base}-${n}` : base;
    }
    out.push(`${hashes} ${id ? `<span id="${attrEscape(id)}"></span>` : ""}${text}`);
    if (semantics.rdfa) {
      out.push("", `<div prefix="${DCT_PREFIX}" typeof="dct:Text"${id ? ` resource="#${attrEscape(id)}"` : ""}>`, semantics.rdfa, "</div>");
    }
  }
  return out.join("\n");
}

/** Attributes HTML itself defines, which a Ghost span keeps. Others are dropped, as they are from blocks and headings. */
const SPAN_HTML_ATTRIBUTES = ["title", "lang", "dir", "style"];

/** Whether a build at `stage` shows an element with these classes. One that names both stages is in neither. */
export function inStage(classes: string[], stage: "final" | "draft"): boolean {
  return !classes.some((c) => c.toLowerCase() === (stage === "draft" ? "final" : "draft"));
}

/**
 * Whether a build at `stage` leaves out this line: a heading with a `.draft` or `.final` class of its own, or one
 * whose whole text is a span that the build leaves out.
 */
export function isHiddenHeading(line: string, stage: "final" | "draft"): boolean {
  if (!/^\s{0,3}#{1,6}\s.*\}\s*$/.test(line)) return false;
  // In `## My [word]{.draft}` the braces belong to the span, not the heading.
  const text = rewriteBracketedSpans(line, (inner, { classes }) => (inStage(classes, stage) ? `[${inner}]` : ""));
  if (/^\s*#+\s*$/.test(text)) return true;
  const heading = /(\{[^{}]*\})\s*$/.exec(text);
  return heading !== null && !inStage(parseFenceHeader(`::: ${heading[1]}`)?.classes ?? [], stage);
}

/**
 * Bracketed spans (`[text]{.class key="value"}`): their text in `md`; in Ghost a `<span>` with the id, classes and HTML
 * attributes, or just the text when there are none. A `.draft` or `.final` span outside its stage is left out, as
 * blocks are.
 */
export function rewriteSpans(body: string, mode: "ghost" | "md", stage: "final" | "draft" = "final"): string {
  return rewriteBracketedSpans(body, (inner, { id, classes, attrs }) => {
    if (!inStage(classes, stage)) return "";
    if (mode === "md") return inner;
    const kept = classes.filter((c) => !["draft", "final"].includes(c.toLowerCase()));
    const htmlAttrs = [
      ...(id ? [`id="${attrEscape(id)}"`] : []),
      ...(kept.length ? [`class="${attrEscape(kept.join(" "))}"`] : []),
      ...SPAN_HTML_ATTRIBUTES.filter((k) => k in attrs).map((k) => `${k}="${attrEscape(attrs[k])}"`),
    ];
    return htmlAttrs.length ? `<span ${htmlAttrs.join(" ")}>${inner}</span>` : inner;
  });
}

export function renderGhostMarkdown(markdown: string, options: GhostRenderOptions = {}): string {
  const rootDir = options.rootDir ?? PROJECT_ROOT;
  const baseDir = options.baseDir ?? rootDir;
  const stage = options.stage ?? "final";
  const mode = options.mode ?? "ghost";
  const manifest = options.provenanceManifest;
  const termBase = options.termBase !== undefined ? options.termBase : (terminologyPublicBase() ?? null);
  const wrapBlock = (
    innerMd: string,
    style: GhostStyle,
    noBadge = false,
    blockClasses: string[] = [],
    extras: BlockProvenanceExtras = {},
  ) =>
    mode === "md"
      ? wrapMarkdownBlock(innerMd, style, noBadge)
      : wrapGhostBlock(innerMd, style, noBadge, blockClasses, extras);
  const { frontmatter, bodyLines } = extractFrontmatter(markdown);
  const meta = { ...frontmatter, ...(options.metadata ?? {}) };

  const replaceMeta = (line: string) =>
    line.replace(/\{\{\s*meta:([\w_.-]+)\s*\}\}/g, (full, key: string) => meta[key] ?? full);

  const normalized = normalizeFenceLines(bodyLines.map(replaceMeta));
  const { nodes } = parseMarkdownFences(normalized);

  const includeStack = new Set<string>();

  const resolveQuoteMarker = (marker: ParsedQuoteMarker): QuoteProvenance | ParsedQuoteMarker => {
    const fromManifest = manifest?.quotes[String(marker.id)];
    if (!fromManifest) return marker;
    return {
      id: marker.id,
      citekey: marker.citekey ?? fromManifest.citekey,
      workKey: marker.workKey ?? fromManifest.workKey,
      workTitle: fromManifest.workTitle,
      locator: marker.locator ?? fromManifest.locator,
      concepts: [...new Set([...fromManifest.concepts, ...marker.concepts])],
    };
  };

  // One `iasp-quote` wrapper per marker, the first marker outermost.
  const wrapQuotes = (content: string, quotes: Array<QuoteProvenance | ParsedQuoteMarker>): string =>
    quotes.reduceRight(
      (inner, q) => `${openDiv(buildBlockSemantics(["iasp-quote"], { quoteInfo: q, manifest, termBase }))}\n\n${inner}\n\n</div>`,
      content,
    );

  const renderNodes = (nodeList: AstNode[], currentBaseDir: string): string => {
    const parts: string[] = [];
    // Markers waiting for the block they mark. Markers on consecutive lines all mark the same block.
    // Any block consumes them, so a marker never reaches past the block right after it.
    let pendingQuotes: Array<QuoteProvenance | ParsedQuoteMarker> = [];

    // Consecutive text lines from `idx` for which `keep` holds.
    const collect = (idx: number, keep: (line: string) => boolean): string[] => {
      const lines: string[] = [];
      for (let k = idx; k < nodeList.length && nodeList[k].kind === "text" && keep((nodeList[k] as TextLineNode).text); k++) {
        lines.push((nodeList[k] as TextLineNode).text);
      }
      return lines;
    };

    for (let idx = 0; idx < nodeList.length; idx++) {
      const node = nodeList[idx];
      if (node.kind === "text") {
        if (!node.code && isHiddenHeading(node.text, stage)) {
          pendingQuotes = [];
          continue;
        }
        const qm = parseQuoteMarkerComment(node.text);
        if (qm) {
          pendingQuotes.push(resolveQuoteMarker(qm));
          parts.push(node.text);
          continue;
        }
        if (!pendingQuotes.length || node.text.trim() === "") {
          parts.push(node.text);
          continue;
        }
        const quotes = pendingQuotes;
        pendingQuotes = [];
        let block: string[];
        if (node.text.trim().startsWith(">")) {
          block = collect(idx, (l) => l.trim().startsWith(">"));
        } else if (startsRunIn(node.text)) {
          // A run-in quote: the paragraph that quotes the marked words.
          // It ends where Ghost ends it: at a blank line, a marker, or a line that starts another block.
          const lines = [node.text, ...collect(idx + 1, (l) => l.trim() !== "" && !parseQuoteMarkerComment(l) && !PARAGRAPH_INTERRUPT_RE.test(l) && !SETEXT_UNDERLINE_RE.test(l))];
          const after = nodeList[idx + lines.length];
          if (after?.kind === "text" && SETEXT_UNDERLINE_RE.test(after.text)) {
            // `===` or `---` under the lines makes them a Setext heading, not a paragraph: the markers lapse.
            parts.push(node.text);
            continue;
          }
          block = lines;
        } else {
          // A heading, list, table, code, or raw HTML: not a quoted passage, so the markers lapse.
          parts.push(node.text);
          continue;
        }
        idx += block.length - 1;
        parts.push(mode === "ghost" ? wrapQuotes(block.join("\n"), quotes) : block.join("\n"));
      } else {
        if (!pendingQuotes.length || node.classes.includes("article") || node.classes.includes("include")) {
          pendingQuotes = [];
          parts.push(renderFence(node, currentBaseDir));
          continue;
        }
        // The marker nearest the fence binds to its container; any earlier ones wrap it.
        const quotes = pendingQuotes;
        pendingQuotes = [];
        const rendered = renderFence(node, currentBaseDir, quotes[quotes.length - 1]);
        parts.push(mode === "ghost" && quotes.length > 1 && rendered.trim() ? wrapQuotes(rendered, quotes.slice(0, -1)) : rendered);
      }
    }
    return parts.join("\n");
  };

  const renderFence = (
    fence: FenceAstNode,
    currentBaseDir: string,
    quoteInfo?: QuoteProvenance | ParsedQuoteMarker,
  ): string => {
    const { classes, attrs } = fence;

    if (!inStage(classes, stage)) {
      if (fence.unclosed) {
        options.onWarning?.(
          `A .${stage === "draft" ? "final" : "draft"} block has no closing ':::', so everything after it was left out.`,
        );
      }
      return "";
    }

    if (classes.includes("include")) {
      const transferred = classes.filter((c) => ["nobadge", "no-badge", "noglyph", "no-glyph"].includes(c));
      return resolveInclude(attrs, currentBaseDir, transferred);
    }

    if (classes.includes("article")) {
      return renderNodes(fence.children, currentBaseDir);
    }

    const noBadge = classes.includes("nobadge") || classes.includes("no-badge") || classes.includes("badge-off");
    const inner = renderNodes(fence.children, currentBaseDir);
    const extras: BlockProvenanceExtras = { attrs, quoteInfo, manifest, termBase };

    // Before note: a block that names both is a bridge block, as in the PDF.
    if (classes.includes("bridge") || classes.includes("bridgehead")) {
      return wrapBlock(inner, BRIDGE_GHOST_STYLE, noBadge, classes, extras);
    }

    if (classes.includes("note")) {
      const variant = detectNoteVariantKey(classes);
      const style = NOTE_VARIANT_SPECS[variant]?.ghost ?? NOTE_VARIANT_SPECS.insight.ghost;
      return wrapBlock(inner, style, noBadge, classes, extras);
    }

    if (classes.some((c) => ["sidebar", "sidebar-block", "aside", "sidebar-inline"].includes(c))) {
      return wrapBlock(inner, SIDEBAR_GHOST_STYLE, noBadge, classes, extras);
    }

    if (classes.includes("callout")) {
      return wrapBlock(inner, CALLOUT_GHOST_STYLE, noBadge, classes, extras);
    }

    if (classes.includes("example")) {
      return wrapBlock(inner, EXAMPLE_GHOST_STYLE, noBadge, classes, extras);
    }

    if (classes.includes("definition")) {
      return wrapBlock(inner, DEFINITION_GHOST_STYLE, noBadge, classes, extras);
    }

    if (classes.includes("epigraph") || classes.includes("epigraph-inline")) {
      return mode === "md" ? wrapGhostEpigraph(inner) : wrapGhostEpigraphBlock(inner, classes, extras);
    }

    if (classes.includes("interlude")) {
      return mode === "md" ? wrapMarkdownInterlude(inner) : wrapGhostInterlude(inner, classes, extras);
    }

    return inner;
  };

  const resolveInclude = (attrs: Record<string, string>, currentBaseDir: string, extraClasses: string[]): string => {
    const pathStr = attrs.path ?? attrs.src ?? attrs.file ?? "";
    if (!pathStr) return "<!-- empty include path -->";

    const incPath = resolveIncludePath(pathStr, { rootDir, sourceDir: baseDir, currentDir: currentBaseDir });
    if (!incPath) {
      options.onWarning?.(`The include '${pathStr}' was not found, is hidden, or is outside the project folder and the document's folder.`);
      return `<!-- include not found: ${pathStr} -->`;
    }
    if (includeStack.has(incPath)) return `<!-- recursive include blocked: ${pathStr} -->`;

    includeStack.add(incPath);
    try {
      const incText = readFileSync(incPath, "utf8");
      const { bodyLines: incLines } = extractFrontmatter(incText);
      const { nodes: incNodes } = parseMarkdownFences(normalizeFenceLines(incLines.map(replaceMeta)));
      if (extraClasses.length) {
        for (const node of incNodes) {
          if (node.kind === "fence") {
            for (const cls of extraClasses) {
              if (!node.classes.includes(cls)) node.classes.push(cls);
            }
            break;
          }
        }
      }
      return renderNodes(incNodes, dirname(incPath));
    } finally {
      includeStack.delete(incPath);
    }
  };

  const renderedNodes = renderNodes(nodes, baseDir);
  const titled = mode === "ghost" && !options.keepTitleH1 ? stripLeadingTitleH1(renderedNodes) : renderedNodes;
  // Spans first: in `## My [word]{.x}` the braces belong to the span, not the heading.
  const withSpans = rewriteSpans(titled, mode, stage);
  if (options.onWarning) for (const m of findMistypedSpans(withSpans)) options.onWarning(`${mistypedSpanMessage(m)} ${m.fix}`);
  // Headings first: their ids come from the text as written.
  const renderedBody = rewriteMath(rewriteHeadingAttributes(withSpans, mode, { termBase }), mode, options.onWarning);
  const withDisclosures = options.disclosure
    ? injectDisclosureBlock(renderedBody, options.disclosure, mode)
    : options.aiMetadata
      ? injectAiDisclosures(renderedBody, options.aiMetadata, mode)
      : renderedBody;
  return mode === "md" ? `${withDisclosures.trim().replace(/\n{3,}/g, "\n\n")}\n` : withDisclosures;
}

export function renderCleanMarkdown(markdown: string, options: Omit<GhostRenderOptions, "mode"> = {}): string {
  return renderGhostMarkdown(markdown, { ...options, mode: "md" });
}

export function exportGhostFile(inputPath: string, outputPath?: string, options: Omit<GhostRenderOptions, "baseDir"> = {}): {
  inputPath: string;
  outputPath: string;
  content: string;
} {
  const absInput = resolve(options.rootDir ?? PROJECT_ROOT, inputPath);
  const text = readFileSync(absInput, "utf8");
  const sidecarPath = absInput.replace(/\.(md|markdown)$/i, ".ai.json");
  let aiMetadata = options.aiMetadata;
  if (!aiMetadata && existsSync(sidecarPath)) {
    try {
      aiMetadata = JSON.parse(readFileSync(sidecarPath, "utf8")) as AiDisclosureMetadata;
    } catch {
      aiMetadata = undefined;
    }
  }

  const content = renderGhostMarkdown(text, {
    ...options,
    baseDir: dirname(absInput),
    aiMetadata,
  });

  const stem = absInput.replace(/^.*[/\\]/, "").replace(/\.(md|markdown)$/i, "");
  const absOutput = outputPath
    ? resolve(options.rootDir ?? PROJECT_ROOT, outputPath)
    : resolve(options.rootDir ?? PROJECT_ROOT, "build/ghost", `${stem}-ghost.md`);

  mkdirSync(dirname(absOutput), { recursive: true });
  writeFileSync(absOutput, content, "utf8");
  return { inputPath: absInput, outputPath: absOutput, content };
}
