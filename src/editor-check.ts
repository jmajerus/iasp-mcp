import { checkAiDisclosure } from "./ai-credit.js";
import { pairKey, type SameWorkResolver } from "./citekey-aliases.js";
import type { DB } from "./db.js";
import { type AstNode, documentNodes, parseFenceHeader } from "./ghost.js";
import { classifyClasses, parseHeadingLine, type ValidationIssue, validateMarkdown } from "./markdown.js";
import type { Lookups } from "./editor-lookup.js";
import type { FetchedQuote, QuoteLookup } from "./provenance.js";
import { checkQuotes, scanQuotePassages } from "./quote-check.js";
import { type IncludeProblem, isHidden, MAX_INCLUDE_DEPTH, MAX_INCLUDES, OUTSIDE, scanSource, type SentFiles, type SourceScan } from "./sent-files.js";

/** A saved quote as the application had it from quote-mcp and holdings-mcp. */
export interface SentQuote {
  kind?: "quote" | "note";
  /** The saved words. */
  text?: string;
  citekey?: string;
  /** Older citekeys of the same work. */
  former_citekeys?: string[];
  /** As cited: "p. 44". */
  locator?: string;
}

export interface CheckInput {
  source: string;
  stage?: "final" | "draft";
  files: SentFiles;
  quotes: Record<string, SentQuote>;
  /** The blocks the application allows, such as `note.insight`; undefined for any. */
  blocks?: string[];
}

export interface CheckResult {
  issues: ValidationIssue[];
  /** Files the source names that weren't sent. A path outside the project is never listed. */
  missing_files: string[];
  /** Ids in quote markers whose saved quote wasn't sent. */
  missing_quotes: number[];
}

/** An option the application got wrong, as opposed to a problem in the source. */
export class EditorRequestError extends Error {}

export function quoteLookup(sent: Record<string, SentQuote>): QuoteLookup {
  const quotes = new Map<number, FetchedQuote>();
  for (const [key, q] of Object.entries(sent)) {
    const id = Number(key);
    quotes.set(id, {
      id,
      concepts: [],
      kind: q.kind ?? "quote",
      ...(q.text ? { text: q.text } : {}),
      ...(q.citekey ? { citekey: q.citekey } : {}),
      ...(q.locator ? { locator: q.locator, locatorText: q.locator } : {}),
    });
  }
  return { quotes, errors: new Map(), notFound: "its saved quote was not sent, so its words and citation are unchecked" };
}

function includeIssue({ line, target, problem, from }: IncludeProblem): ValidationIssue {
  const what = `Include target '${target}'${from ? ` in '${from}'` : ""} (line ${line})`;
  const [message, suggestion] = {
    "not-sent": [`${what} is missing: the application did not send it.`, "Check the path, which starts from the project folder."],
    outside: [`${what} ${OUTSIDE}, so it can't be included.`, "Include a file inside the project folder."],
    recursive: [`${what} includes itself, directly or through another file.`, "Remove one of the includes."],
    "too-deep": [`${what} is more than ${MAX_INCLUDE_DEPTH} includes deep, so it was left out.`, "Include it from a file nearer the source."],
    "too-many": [`The source makes more than ${MAX_INCLUDES} includes, and ${what} is the first one left out.`, "Include fewer files."],
    "empty-folder": [`${what} is a folder with no Markdown files.`, "Include a folder that has some, or a file."],
    "no-target": [`The include directive on line ${line}${from ? ` (in '${from}')` : ""} names no file or folder.`, `Add path="relative/path.md" or dir="relative/dir".`],
  }[problem];
  return { severity: "error", code: "missing-include", line, message, suggestion };
}

/** The terms and build classes of a block, as one string to compare; class order carries no meaning. */
function blockKind(db: DB, classes: string[]): string {
  const c = classifyClasses(db, classes);
  return [...c.deliveryRoles, "|", ...[...c.modifiers].sort(), "|", ...[...c.buildModifiers].sort(), "|", ...[...c.unknownClasses].sort()].join(" ");
}

function blockIssues(db: DB, source: string, allowed: string[]): ValidationIssue[] {
  const kinds = new Set<string>();
  for (const spec of allowed) {
    const classes = parseFenceHeader(`::: ${spec}`)?.classes ?? [];
    const unknown = classifyClasses(db, classes).unknownClasses;
    if (!classes.length || unknown.length) throw new EditorRequestError(`blocks: '${spec}' is not an IASP block`);
    kinds.add(blockKind(db, classes));
  }
  const issues: ValidationIssue[] = [];
  const check = (classes: string[], line: number, what: string) => {
    if (kinds.has(blockKind(db, classes))) return;
    issues.push({
      severity: "error",
      code: "block-not-allowed",
      line,
      message: `${what} on line ${line} is '${classes.join(".")}', which isn't used here.`,
      suggestion: `Use one of: ${allowed.join(", ")}.`,
    });
  };
  const walk = (nodes: AstNode[]) => {
    for (const node of nodes) {
      if (node.kind === "fence") {
        check(node.classes, node.startLine, "The block");
        walk(node.children);
        continue;
      }
      const heading = node.code ? null : parseHeadingLine(node.text);
      const c = heading && classifyClasses(db, heading.classes);
      if (c && (c.deliveryRoles.length || c.modifiers.length)) check(heading.classes, node.line, "The heading");
    }
  };
  walk(documentNodes(source));
  return issues;
}

/**
 * What validate_markdown checks, from only what the application sent: no other service is asked and no file is opened.
 * With `services`, saved quotes that weren't sent are looked up. Files and quotes that the stage leaves out aren't
 * asked for.
 */
export async function checkSource(db: DB, input: CheckInput, services?: Lookups): Promise<CheckResult & { scan: SourceScan; lookup: QuoteLookup }> {
  const { source, files } = input;
  const scan = scanSource(source, files, input.stage ?? "final");
  const sent = quoteLookup(input.quotes);
  const needed = new Set<number>();
  for (const p of scanQuotePassages(source).passages) {
    if (!p.legacy && p.kind !== "none" && !sent.quotes.has(p.id) && !isHidden(scan, p.line)) needed.add(p.id);
  }
  const found = services && (await services.quotes([...needed]));
  // Those that were sent win, and are used even when quote-mcp can't be asked for the rest.
  const lookup: QuoteLookup = !found
    ? sent
    : { quotes: new Map([...found.quotes, ...sent.quotes]), errors: found.errors, ...(found.unavailable ? { notFound: found.unavailable } : {}) };

  const sameWork: SameWorkResolver = async (pairs) => {
    const former = new Set<string>();
    for (const { citekey, former_citekeys } of Object.values(input.quotes)) {
      for (const old of (citekey && former_citekeys) || []) former.add(pairKey(old, citekey!));
    }
    const same = new Set(pairs.map(([cited, saved]) => pairKey(cited, saved)).filter((pair) => former.has(pair)));
    const rest = pairs.filter(([cited, saved]) => !same.has(pairKey(cited, saved)));
    if (!services || !rest.length) return { same };
    const asked = await services.sameWork(rest);
    return { ...asked, same: new Set([...same, ...asked.same]) };
  };
  const quotes = await checkQuotes(source, { lookup, sameWork });
  const hiddenUnchecked = (i: ValidationIssue) => i.code === "quote-text-unchecked" && isHidden(scan, i.line);

  const issues = [
    ...validateMarkdown(db, { markdown: source, skipIncludes: true }).issues,
    ...scan.problems.map(includeIssue),
    ...quotes.issues.filter((i) => !hiddenUnchecked(i)),
    ...(await checkAiDisclosure(source, { creditLookup: { unavailable: "the provenance editor checks the rest" } })),
    ...(input.blocks ? blockIssues(db, source, input.blocks) : []),
  ].sort((a, b) => a.line - b.line);
  return { issues, missing_files: scan.missing, missing_quotes: [...needed].filter((id) => !lookup.quotes.has(id)), scan, lookup };
}
