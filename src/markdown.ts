import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { dirname, extname, relative, resolve } from "node:path";
import { type DB, PROJECT_ROOT } from "./db.js";
import {
  type AiDisclosureMetadata,
  type AstNode,
  type FenceAstNode,
  buildTurnTokens,
  extractFrontmatter,
  formatDisclosureLine,
  normalizeFenceLines,
  parseMarkdownFences,
  wrapGhostBlock,
} from "./ghost.js";
import { Document as YamlDocument, isMap as isYamlMap } from "yaml";
import { type AiPlacement, frontMatterBlock, frontMatterDocument, readFrontMatter, resolveAiDisclosure } from "./ai-credit.js";
import { firstPersonIssues } from "./first-person.js";
import { findMistypedSpans, mistypedSpanMessage } from "./spans.js";
import { resolveIncludePath } from "./include-path.js";
import { ToolError, preferredClass, readClasses } from "./queries.js";
import { parseQuoteMarkerComment, splitConceptList } from "./provenance.js";
import {
  BUILD_MODIFIER_SPECS,
  DIR_WRAPPER_MAP,
  NOTE_VARIANT_COUNT,
  NOTE_VARIANT_SPECS,
} from "./rendering-profile.js";

export interface InspectedBlock {
  start_line: number;
  end_line: number;
  shorthand: boolean;
  classes: string[];
  attributes: Record<string, string>;
  id?: string;
  delivery_role: string | null;
  modifiers: string[];
  build_modifiers: string[];
  external_concepts: string[];
  unknown_classes: string[];
  headings: { level: number; text: string; line: number; classes: string[] }[];
  children: InspectedBlock[];
}

export interface ValidationIssue {
  severity: "error" | "warning" | "info";
  code:
    | "unclosed-fence"
    | "extra-closer"
    | "odd-fence-count"
    | "sidebar-h1"
    | "unknown-class"
    | "retired-term"
    | "multiple-delivery-roles"
    | "alt-label-class"
    | "preferred-class"
    | "nested-shorthand"
    | "missing-include"
    | "unstyled-note-modifier"
    | "epigraph-blockquote"
    | "first-person"
    | "mistyped-span"
    | "quote-text-differs"
    | "quote-text-excerpt"
    | "quote-text-unchecked"
    | "quote-citekey-differs"
    | "quote-citekey-former"
    | "quote-citation-missing"
    | "quote-locator-differs"
    | "quote-marker-orphan"
    | "unmarked-block-quote"
    | "front-matter-invalid"
    | "ai-disclosure-invalid"
    | "ai-disclosure-legacy"
    | "provenance-invalid"
    | "provenance-error"
    | "provenance-warning"
    | "provenance-unchecked"
    | "block-not-allowed"
    | "nested-include"
    | "citation-unresolved";
  line: number;
  message: string;
  suggestion?: string;
}

/**
 * The IASP terms, build modifiers and unknown classes on one element. Only the class names the vocabulary lists count
 * as terms, and class order carries no meaning, except that the first of several delivery roles is `deliveryRole`.
 */
export function classifyClasses(db: DB, classes: string[]) {
  const deliveryRoles: string[] = [];
  const modifiers: string[] = [];
  const buildModifiers: string[] = [];
  const unknownClasses: string[] = [];
  const retiredTerms: { token: string; slug: string; replacedBy: string[] }[] = [];
  /** Unknown classes that are a term's label or slug: the term, and the class to write. */
  const altLabelTerms: { token: string; slug: string; canonical: string }[] = [];
  /** Class names that work, where the term has another that matches its slug. */
  const nonPreferred: { token: string; slug: string; canonical: string }[] = [];

  for (const { token, term, labelOf } of readClasses(db, classes)) {
    const buildSpec = BUILD_MODIFIER_SPECS[token];
    if (buildSpec && (buildSpec.category !== "structural-alias" || !term)) {
      buildModifiers.push(token);
      continue;
    }
    if (!term) {
      unknownClasses.push(token);
      const canonical = labelOf && preferredClass(labelOf);
      if (canonical) altLabelTerms.push({ token, slug: labelOf.slug, canonical });
      continue;
    }
    const canonical = preferredClass(term);
    if (canonical === `.${term.slug}` && token !== term.slug.toLowerCase()) nonPreferred.push({ token, slug: term.slug, canonical });
    if (term.status === "retired") {
      retiredTerms.push({ token, slug: term.slug, replacedBy: JSON.parse(term.replaced_by) as string[] });
    }
    const list = term.axis === "delivery-role" ? deliveryRoles : modifiers;
    if (!list.includes(term.slug)) list.push(term.slug);
  }

  return {
    deliveryRole: deliveryRoles[0] ?? null,
    deliveryRoles,
    modifiers,
    buildModifiers,
    unknownClasses,
    retiredTerms,
    altLabelTerms,
    nonPreferred,
  };
}

/** The issues with how classes are written: unknown ones, labels used as class names, and class names with a preferred form. */
function classNameIssues(c: ReturnType<typeof classifyClasses>, line: number, what: "Block" | "Heading"): ValidationIssue[] {
  const issues: ValidationIssue[] = [];
  for (const token of c.unknownClasses) {
    const alt = c.altLabelTerms.find((a) => a.token === token);
    issues.push(
      alt
        ? {
            severity: "warning",
            code: "alt-label-class",
            line,
            message: `${what} on line ${line} uses '.${token}', which is another name for the IASP term '${alt.slug}' but not one of its class names, so it marks nothing.`,
            suggestion: `Write '${alt.canonical}'.`,
          }
        : {
            severity: "warning",
            code: "unknown-class",
            line,
            message: `${what} on line ${line} uses unknown class '.${token}'.`,
            suggestion: "Check list_terms or compose_intent for valid IASP delivery roles, modifiers, and build classes.",
          },
    );
  }
  for (const { token, slug, canonical } of c.nonPreferred) {
    issues.push({
      severity: "info",
      code: "preferred-class",
      line,
      message: `'.${token.split(".").join(" .")}' on line ${line} is a class name of '${slug}' and keeps working; '${canonical}' is preferred, because it matches the term's address.`,
      suggestion: `Prefer '${canonical}' in new writing.`,
    });
  }
  return issues;
}

/** One warning when a block or heading names more than one delivery role: only the first is used. */
function multipleDeliveryRolesIssue(roles: string[], line: number, what: string): ValidationIssue | null {
  if (roles.length < 2) return null;
  return {
    severity: "warning",
    code: "multiple-delivery-roles",
    line,
    message: `${what} on line ${line} names ${roles.length} delivery roles (${roles.join(", ")}); a passage has one, and '${roles[0]}' is taken as its delivery role.`,
    suggestion: "Keep the one delivery role that says how this passage relates to the main flow; the others can be modifiers or a separate nested block.",
  };
}

export function parseHeadingLine(line: string): { level: number; text: string; classes: string[] } | null {
  const m = /^(#{1,6})\s+(.+?)\s*$/.exec(line.trim());
  if (!m) return null;
  const level = m[1].length;
  let text = m[2];
  const classes: string[] = [];
  const attrMatch = /\s*\{([^}]+)\}\s*$/.exec(text);
  if (attrMatch) {
    text = text.slice(0, attrMatch.index).trim();
    for (const part of attrMatch[1].split(/\s+/)) {
      if (part.startsWith(".")) {
        for (const chunk of part.slice(1).split(".")) {
          if (chunk) classes.push(chunk.toLowerCase());
        }
      }
    }
  }
  return { level, text, classes };
}

export function inspectMarkdown(
  db: DB,
  input: { markdown?: string; path?: string; rootDir?: string },
) {
  const rootDir = input.rootDir ?? PROJECT_ROOT;
  let text: string;
  let sourcePath: string | null = null;
  if (input.markdown !== undefined) {
    text = input.markdown;
  } else if (input.path) {
    sourcePath = resolve(rootDir, input.path);
    if (!existsSync(sourcePath)) throw new ToolError(`File not found: ${input.path}`);
    text = readFileSync(sourcePath, "utf8");
  } else {
    throw new ToolError("Provide either `markdown` or `path`.");
  }

  const { frontmatter, bodyStartLine, bodyLines } = extractFrontmatter(text);
  const { nodes } = parseMarkdownFences(normalizeFenceLines(bodyLines), 0, bodyStartLine);

  const includes: { line: number; target: string; mode: string; exists: boolean }[] = [];
  const quoteMarkers: { line: number; id: string; concepts: string[]; citekey?: string; workKey?: string }[] = [];
  const metaPlaceholders = new Set<string>();
  const topHeadings: { level: number; text: string; line: number; classes: string[] }[] = [];

  for (let i = 0; i < bodyLines.length; i++) {
    const line = bodyLines[i];
    for (const m of line.matchAll(/\{\{\s*meta:([\w_.-]+)\s*\}\}/g)) {
      metaPlaceholders.add(m[1]);
    }
    const qm = parseQuoteMarkerComment(line);
    if (qm) {
      quoteMarkers.push({
        line: bodyStartLine + i,
        id: String(qm.id),
        concepts: qm.concepts,
        ...(qm.citekey ? { citekey: qm.citekey } : {}),
        ...(qm.workKey ? { workKey: qm.workKey } : {}),
      });
    }
  }

  const mapFence = (fence: FenceAstNode): InspectedBlock => {
    const classified = classifyClasses(db, fence.classes);
    if (fence.classes.includes("include")) {
      const target = fence.attrs.path ?? fence.attrs.src ?? fence.attrs.file ?? fence.attrs.dir ?? fence.attrs["data-dir"] ?? "";
      const mode = fence.attrs.mode ?? (fence.attrs.dir || fence.attrs["data-dir"] ? "dir" : "file");
      const baseDir = sourcePath ? dirname(sourcePath) : rootDir;
      const exists = Boolean(target && resolveIncludePath(target, { rootDir, sourceDir: baseDir }));
      includes.push({ line: fence.startLine, target, mode, exists });
    }

    const headings: { level: number; text: string; line: number; classes: string[] }[] = [];
    const children: InspectedBlock[] = [];

    for (const child of fence.children) {
      if (child.kind === "text") {
        const h = parseHeadingLine(child.text);
        if (h) headings.push({ ...h, line: child.line });
      } else {
        children.push(mapFence(child));
      }
    }

    const rawConcepts = fence.attrs.concepts ?? fence.attrs.concept ?? fence.attrs["data-concepts"];
    const externalConcepts = splitConceptList(rawConcepts).map((c) => c.raw);

    return {
      start_line: fence.startLine,
      end_line: fence.endLine,
      shorthand: fence.shorthand,
      classes: fence.classes,
      attributes: fence.attrs,
      ...(fence.id ? { id: fence.id } : {}),
      delivery_role: classified.deliveryRole,
      modifiers: classified.modifiers,
      build_modifiers: classified.buildModifiers,
      external_concepts: externalConcepts,
      unknown_classes: classified.unknownClasses,
      headings,
      children,
    };
  };

  const blocks: InspectedBlock[] = [];
  for (const node of nodes) {
    if (node.kind === "fence") {
      blocks.push(mapFence(node));
    } else {
      const h = parseHeadingLine(node.text);
      if (h) topHeadings.push({ ...h, line: node.line });
    }
  }

  return {
    ...(sourcePath ? { path: relative(rootDir, sourcePath) || sourcePath } : {}),
    frontmatter,
    top_headings: topHeadings,
    blocks,
    includes,
    quote_markers: quoteMarkers,
    meta_placeholders: [...metaPlaceholders],
  };
}

export function validateMarkdown(
  db: DB,
  input: {
    markdown?: string;
    path?: string;
    rootDir?: string;
    /** For a source whose files aren't on this machine: the caller checks what its includes name, and nothing is opened here. */
    skipIncludes?: boolean;
  },
) {
  const rootDir = input.rootDir ?? PROJECT_ROOT;
  let text: string;
  let sourcePath: string | null = null;
  if (input.markdown !== undefined) {
    text = input.markdown;
  } else if (input.path) {
    sourcePath = resolve(rootDir, input.path);
    if (!existsSync(sourcePath)) throw new ToolError(`File not found: ${input.path}`);
    text = readFileSync(sourcePath, "utf8");
  } else {
    throw new ToolError("Provide either `markdown` or `path`.");
  }

  const { bodyStartLine, bodyLines } = extractFrontmatter(text);
  const { nodes, extraClosers } = parseMarkdownFences(bodyLines, 0, bodyStartLine);
  const issues: ValidationIssue[] = [];

  for (const line of extraClosers) {
    issues.push({
      severity: "error",
      code: "extra-closer",
      line,
      message: `Unmatched closing fence ':::' on line ${line} with no corresponding opening fence.`,
      suggestion: "Remove the extra ':::' or add the missing opening '::: {.class}' fence above it.",
    });
  }

  const baseDir = sourcePath ? dirname(sourcePath) : rootDir;

  const walk = (nodeList: AstNode[], depth: number, inSidebar: number | null) => {
    for (const node of nodeList) {
      if (node.kind === "text") {
        const h = parseHeadingLine(node.text);
        if (h) {
          if (inSidebar !== null && h.level === 1) {
            issues.push({
              severity: "warning",
              code: "sidebar-h1",
              line: node.line,
              message: `Level-1 heading ('# ${h.text}') on line ${node.line} inside sidebar block (started line ${inSidebar}).`,
              suggestion: "Use level-2 ('##') or deeper headings inside sidebars; level-1 headers break PDF mdframed badge placement.",
            });
          }
          if (h.classes.length) {
            const c = classifyClasses(db, h.classes);
            const multi = multipleDeliveryRolesIssue(c.deliveryRoles, node.line, "Heading");
            if (multi) issues.push(multi);
            issues.push(...classNameIssues(c, node.line, "Heading"));
          }
        }
        continue;
      }

      if (node.unclosed) {
        issues.push({
          severity: "error",
          code: "unclosed-fence",
          line: node.startLine,
          message: `Unclosed fenced div ('::: ${node.classes.join(".")}') opened on line ${node.startLine}.`,
          suggestion: "Add a matching closing ':::' on its own line.",
        });
      }

      if (depth > 0 && node.shorthand && Object.keys(node.attrs).length > 0) {
        issues.push({
          severity: "warning",
          code: "nested-shorthand",
          line: node.startLine,
          message: `Shorthand fence with attributes ('::: ${node.classes.join(".")} ...') on line ${node.startLine} is nested inside an outer fenced div.`,
          suggestion: `Use brace syntax '::: {${node.classes.map((c) => `.${c}`).join(" ")} ...}' when nesting a fence with attributes inside another div so Pandoc does not consume the outer closing fence.`,
        });
      }

      const classified = classifyClasses(db, node.classes);
      const multiRoles = multipleDeliveryRolesIssue(classified.deliveryRoles, node.startLine, "Block");
      if (multiRoles) issues.push(multiRoles);
      issues.push(...classNameIssues(classified, node.startLine, "Block"));
      for (const ret of classified.retiredTerms) {
        issues.push({
          severity: "warning",
          code: "retired-term",
          line: node.startLine,
          message: `Class '.${ret.token}' refers to retired IASP term '${ret.slug}'.`,
          suggestion: ret.replacedBy.length ? `Replace with ${ret.replacedBy.join(", ")}.` : "Choose an active term from list_terms.",
        });
      }

      if (node.classes.includes("note") && classified.modifiers.length > 0) {
        const hasStyledVariant = [...classified.modifiers, ...node.classes].some((c) => Boolean(NOTE_VARIANT_SPECS[c]));
        if (!hasStyledVariant) {
          issues.push({
            severity: "info",
            code: "unstyled-note-modifier",
            line: node.startLine,
            message: `Note block on line ${node.startLine} uses modifier(s) (${classified.modifiers.join(", ")}) outside the ${NOTE_VARIANT_COUNT} styled note-variants.`,
            suggestion: "It will render as a plain note box; add .badge if you want a labeled header or choose a member of the note-variants set.",
          });
        }
      }

      if (node.classes.includes("epigraph") || node.classes.includes("epigraph-inline")) {
        const quoted = node.children.find(
          (c): c is Extract<AstNode, { kind: "text" }> => c.kind === "text" && /^\s*>/.test(c.text),
        );
        if (quoted) {
          issues.push({
            severity: "warning",
            code: "epigraph-blockquote",
            line: quoted.line,
            message: `Epigraph block on line ${node.startLine} contains '>' blockquote lines (first on line ${quoted.line}); the epigraph is already rendered as a quotation, so the '>' nests a second blockquote in HTML, PDF, and EPUB.`,
            suggestion: "Write the epigraph lines without the leading '> ' inside the ::: {.epigraph} fence.",
          });
        }
      }

      if (node.classes.includes("include") && !input.skipIncludes) {
        const target =
          node.attrs.path ?? node.attrs.src ?? node.attrs.file ?? node.attrs.dir ?? node.attrs["data-dir"] ?? "";
        if (!target) {
          issues.push({
            severity: "error",
            code: "missing-include",
            line: node.startLine,
            message: `Include directive on line ${node.startLine} has no 'path' or 'dir' attribute.`,
            suggestion: `Add path="relative/path.md" or dir="relative/dir".`,
          });
        } else {
          if (!resolveIncludePath(target, { rootDir, sourceDir: baseDir })) {
            issues.push({
              severity: "error",
              code: "missing-include",
              line: node.startLine,
              message: `Include target '${target}' on line ${node.startLine} does not exist, is hidden, or is outside the project folder and the document's folder.`,
              suggestion: `Verify the path relative to ${rootDir} or ${baseDir}.`,
            });
          }
        }
      }

      const isSidebar = node.classes.some((c) => ["sidebar", "sidebar-block", "aside", "sidebar-inline"].includes(c));
      walk(node.children, depth + 1, isSidebar ? node.startLine : inSidebar);
    }
  };

  walk(nodes, 0, null);
  issues.push(
    ...findMistypedSpans(bodyLines.join("\n")).map((m): ValidationIssue => {
      const line = bodyStartLine + m.line - 1;
      return { severity: "warning", code: "mistyped-span", line, message: `Line ${line}: ${mistypedSpanMessage(m)}`, suggestion: m.fix };
    }),
  );
  issues.push(...firstPersonIssues(text));

  const errorCount = issues.filter((i) => i.severity === "error").length;
  const warningCount = issues.filter((i) => i.severity === "warning").length;

  return {
    ...(sourcePath ? { path: relative(rootDir, sourcePath) || sourcePath } : {}),
    valid: errorCount === 0,
    error_count: errorCount,
    warning_count: warningCount,
    info_count: issues.filter((i) => i.severity === "info").length,
    issues,
  };
}

function semanticTagForPath(filePath: string, rootDir: string): string | null {
  const rel = relative(rootDir, filePath);
  for (const part of rel.split(/[/\\]/)) {
    if (DIR_WRAPPER_MAP[part]) return DIR_WRAPPER_MAP[part];
  }
  return null;
}

export function wrapByDirectory(options: { path: string; apply?: boolean; rootDir?: string }) {
  const rootDir = options.rootDir ?? PROJECT_ROOT;
  const target = resolve(rootDir, options.path);
  if (!existsSync(target)) throw new ToolError(`Path not found: ${options.path}`);
  const apply = options.apply ?? false;

  const files: string[] = [];
  const collect = (p: string) => {
    const st = statSync(p);
    if (st.isDirectory()) {
      for (const entry of readdirSync(p).sort()) {
        if (entry.startsWith(".") || entry === "node_modules" || entry === "build" || entry === "dist") continue;
        collect(resolve(p, entry));
      }
    } else if ([".md", ".markdown"].includes(extname(p).toLowerCase())) {
      files.push(p);
    }
  };
  collect(target);

  const results: {
    file: string;
    desired_wrapper: string;
    status: "unchanged" | "updated" | "would-update";
  }[] = [];

  for (const file of files) {
    const desired = semanticTagForPath(file, rootDir);
    if (!desired) continue;

    const raw = readFileSync(file, "utf8");
    const { frontmatter, bodyStartLine, bodyLines } = extractFrontmatter(raw);
    const allLines = raw.split(/\r?\n/);
    const prefixLines = bodyStartLine > 1 ? allLines.slice(0, bodyStartLine - 1) : [];

    const firstNonEmpty = bodyLines.findIndex((l) => l.trim().length > 0);
    const lastNonEmpty = bodyLines.findLastIndex((l) => l.trim().length > 0);

    let updatedLines: string[] | null = null;
    if (firstNonEmpty === -1) {
      updatedLines = [...prefixLines, desired, ":::", ""];
    } else {
      const firstLine = bodyLines[firstNonEmpty].trim();
      const lastLine = bodyLines[lastNonEmpty].trim();
      if (firstLine === desired && lastLine === ":::") {
        results.push({
          file: relative(rootDir, file) || file,
          desired_wrapper: desired,
          status: "unchanged",
        });
        continue;
      }
      const nextBody = [...bodyLines];
      if (!firstLine.startsWith(":::") || firstLine.includes(".include")) {
        nextBody.splice(firstNonEmpty, 0, desired, "");
        nextBody.push("", ":::");
      } else {
        nextBody[firstNonEmpty] = desired;
        if (lastLine !== ":::") nextBody.push("", ":::");
      }
      updatedLines = [...prefixLines, ...nextBody];
    }

    if (apply && updatedLines) {
      writeFileSync(file, updatedLines.join("\n").replace(/\n*$/, "\n"), "utf8");
    }
    results.push({
      file: relative(rootDir, file) || file,
      desired_wrapper: desired,
      status: apply ? "updated" : "would-update",
    });
    void frontmatter;
  }

  return {
    applied: apply,
    processed: results.length,
    updated: results.filter((r) => r.status !== "unchanged").length,
    files: results,
  };
}

export interface AiDisclosureToolArgs {
  article: string;
  /** "get" (default), "update" (write front-matter `ai-disclosure`), or "migrate" (copy a legacy .ai.json into it). */
  action?: "get" | "update" | "migrate";
  placement?: AiPlacement;
  statement?: string;
  /** Deprecated alias of `statement`. */
  ai_disclosure?: string;
  technical_note?: string;
  /** Set placement `inline` and a default technical note when they are unset. */
  init_defaults?: boolean;
  rootDir?: string;
  env?: NodeJS.ProcessEnv;
}

const DEFAULT_TECHNICAL_NOTE = "Published via the Informative Authoring Semantics Profile (IASP) build pipeline.";

function resolveArticlePath(rootDir: string, article: string): string {
  let articlePath = resolve(rootDir, article);
  if (!existsSync(articlePath) && !article.endsWith(".md")) {
    const candidate = resolve(rootDir, `${article}.md`);
    const demoCandidate = resolve(rootDir, "demo", `${article}.md`);
    if (existsSync(candidate)) articlePath = candidate;
    else if (existsSync(demoCandidate)) articlePath = demoCandidate;
  }
  if (!existsSync(articlePath)) throw new ToolError(`Article not found: ${article}`);
  return articlePath;
}

/** Set keys of front-matter `ai-disclosure` (undefined leaves a key alone, null removes it), keeping comments and layout. */
export function setAiDisclosureFrontMatter(markdown: string, changes: Record<string, string | null | undefined>): string {
  const block = frontMatterBlock(markdown);
  const lines = markdown.split(/\r?\n/);
  const eol = markdown.includes("\r\n") ? "\r\n" : "\n";
  const doc = frontMatterDocument(markdown) ?? new YamlDocument({});
  if (doc.errors.length) throw new ToolError(`The front matter is not valid YAML, so it was not changed: ${doc.errors[0].message.split("\n")[0]}`);
  if (doc.contents === null) doc.contents = doc.createNode({}) as unknown as typeof doc.contents;
  const current = doc.get("ai-disclosure");
  if (typeof current === "string") doc.set("ai-disclosure", doc.createNode({ statement: current }));
  else if (current !== undefined && current !== null && !isYamlMap(current)) {
    throw new ToolError("Front-matter `ai-disclosure` is neither a mapping nor a statement string, so it was not changed.");
  }
  for (const [key, value] of Object.entries(changes)) {
    if (value === undefined) continue;
    if (value === null) doc.deleteIn(["ai-disclosure", key]);
    else doc.setIn(["ai-disclosure", key], value);
  }
  const yamlText = doc.toString({ lineWidth: 0 }).replace(/\n$/, "").split("\n").join(eol);
  const body = block ? lines.slice(block.endLine).join(eol) : markdown;
  return `---${eol}${yamlText}${eol}---${eol}${body}`;
}

export async function manageAiDisclosure(args: AiDisclosureToolArgs) {
  const rootDir = args.rootDir ?? PROJECT_ROOT;
  const articlePath = resolveArticlePath(rootDir, args.article);
  const sidecarPath = articlePath.replace(/\.(md|markdown)$/i, ".ai.json");
  let legacy: AiDisclosureMetadata | undefined;
  if (existsSync(sidecarPath)) {
    try {
      legacy = JSON.parse(readFileSync(sidecarPath, "utf8")) as AiDisclosureMetadata;
    } catch {
      legacy = undefined;
    }
  }

  const action = args.action ?? "get";
  let markdown = readFileSync(articlePath, "utf8");
  const notes: string[] = [];

  if (action === "update" || action === "migrate") {
    const fm = readFrontMatter(markdown);
    const existing = fm.data["ai-disclosure"];
    const has = (key: string) =>
      typeof existing === "string" ? key === "statement" : Boolean(existing && typeof existing === "object" && key in existing);
    const changes: Record<string, string | null | undefined> = {};

    if (action === "migrate") {
      if (!legacy) throw new ToolError(`There is no readable .ai.json sidecar to migrate for ${args.article}.`);
      if (legacy.ai_disclosure?.trim() && !has("statement")) changes.statement = formatDisclosureLine(legacy.ai_disclosure.trim(), buildTurnTokens(legacy));
      if (legacy.technical_note?.trim() && !has("technical-note")) changes["technical-note"] = formatDisclosureLine(legacy.technical_note.trim(), buildTurnTokens(legacy));
      if (!has("placement")) changes.placement = "inline";
      if (legacy.turns !== undefined || legacy.turns_fuzzy_min !== undefined) notes.push("Turn counts are not carried into front matter; they end with the sidecar.");
      if (legacy.disclosure_variant && legacy.disclosure_variant !== "ai") notes.push(`The sidecar's box variant '${legacy.disclosure_variant}' is not carried over; front-matter disclosures use the 'ai' box.`);
      notes.push("The .ai.json sidecar was left in place and is no longer printed once front matter has the disclosure; delete it when you are ready.");
    }

    const statement = args.statement ?? args.ai_disclosure;
    if (statement !== undefined) changes.statement = statement.trim() ? statement : null;
    if (args.technical_note !== undefined) changes["technical-note"] = args.technical_note.trim() ? args.technical_note : null;
    if (args.placement !== undefined) changes.placement = args.placement;
    if (args.init_defaults) {
      if (!has("placement") && changes.placement === undefined) changes.placement = "inline";
      if (!has("technical-note") && changes["technical-note"] === undefined) changes["technical-note"] = DEFAULT_TECHNICAL_NOTE;
    }

    if (Object.values(changes).some((v) => v !== undefined)) {
      markdown = setAiDisclosureFrontMatter(markdown, changes);
      writeFileSync(articlePath, markdown, "utf8");
    }
  }

  const fm = readFrontMatter(markdown);
  const resolved = await resolveAiDisclosure({ markdown, legacy, legacyFromSidecar: true, env: args.env });
  const style = NOTE_VARIANT_SPECS[resolved.variant]?.ghost ?? NOTE_VARIANT_SPECS.ai.ghost;
  const previewHtml = resolved.paragraphs.length
    ? wrapGhostBlock(resolved.paragraphs.join("\n\n"), style, false, ["note", resolved.variant]).trim()
    : null;

  return {
    article: relative(rootDir, articlePath) || articlePath,
    action,
    front_matter: {
      "ai-disclosure": fm.data["ai-disclosure"] ?? null,
      provenance: fm.data.provenance ?? null,
    },
    legacy_sidecar: legacy ? { path: relative(rootDir, sidecarPath) || sidecarPath, deprecated: true, metadata: legacy } : null,
    placement: resolved.placement,
    source: resolved.source,
    printed: resolved.paragraphs,
    rendered_preview: previewHtml,
    warnings: resolved.warnings,
    ...(resolved.credit ? { credit: { credit_line: resolved.credit.creditLine, errors: resolved.credit.errors, warnings: resolved.credit.warnings } } : {}),
    ...(notes.length ? { notes } : {}),
  };
}
