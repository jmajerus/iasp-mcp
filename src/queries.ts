import { ghostStyleKey } from "./ghost-stylesheet.js";
import { choosingGuide } from "./authoring-guide.js";
import type { DB } from "./db.js";
import { detectToolchain } from "./render.js";
import {
  BUILD_MODIFIER_SPECS,
  DELIVERY_ROLE_SPECS,
  NOTE_VARIANT_COUNT,
  NOTE_VARIANT_SPECS,
  STANDALONE_MODIFIER_BLOCKS,
} from "./rendering-profile.js";
import { readCursor } from "./terminology.js";

export class ToolError extends Error {
  constructor(message: string) {
    super(message);
  }
}

export interface TermRow {
  id: string;
  scheme: string;
  slug: string;
  former_slugs: string;
  label: string;
  alt_labels: string;
  notations: string;
  scope_note: string | null;
  status: string;
  replaced_by: string;
  broader: string;
  path: string;
  depth: number;
  axis: string | null;
  group_slug: string | null;
  source_uri: string | null;
  links: string;
  aliases: string;
  updated_at: string;
}

export interface SetRow {
  id: string;
  scheme: string;
  slug: string;
  label: string;
  description: string | null;
  kind: string;
  ordered: number;
  members: string;
  recipe: string | null;
  former_slugs: string;
  updated_at: string;
}

export function parseNotations(raw: string): string[] {
  try {
    const arr = JSON.parse(raw) as { value?: string }[];
    return arr.map((n) => n.value ?? "").filter(Boolean);
  } catch {
    return [];
  }
}

function getSetMemberships(db: DB): Map<string, string[]> {
  const map = new Map<string, string[]>();
  const rows = db.prepare("SELECT slug, members FROM concept_sets").all() as { slug: string; members: string }[];
  for (const row of rows) {
    const ids = JSON.parse(row.members) as string[];
    for (const id of ids) {
      const list = map.get(id) ?? [];
      list.push(row.slug);
      map.set(id, list);
    }
  }
  return map;
}

export function formatTermSummary(row: TermRow, setMap: Map<string, string[]>) {
  const notations = parseNotations(row.notations);
  const sets = setMap.get(row.id) ?? [];
  const noteVariant = NOTE_VARIANT_SPECS[row.slug];
  const deliveryRole = DELIVERY_ROLE_SPECS[row.slug] ?? STANDALONE_MODIFIER_BLOCKS[row.slug];

  return {
    id: row.id,
    slug: row.slug,
    label: row.label,
    alt_labels: JSON.parse(row.alt_labels) as string[],
    notations,
    axis: row.axis,
    group: row.group_slug,
    depth: row.depth,
    path: row.path,
    status: row.status,
    scope_note: row.scope_note,
    sets,
    rendering: deliveryRole
      ? {
          kind: row.axis === "delivery-role" ? "delivery-role" : "standalone-block-and-modifier",
          brace: deliveryRole.braceExample,
          ...(deliveryRole.shorthandExample ? { shorthand: deliveryRole.shorthandExample } : {}),
          ...(deliveryRole.epubType ? { epub_type: deliveryRole.epubType } : {}),
          ...(deliveryRole.ariaRole ? { aria_role: deliveryRole.ariaRole } : {}),
          ...(deliveryRole.latexEnv ? { latex_env: deliveryRole.latexEnv } : {}),
        }
      : noteVariant
        ? {
            kind: "note-variant",
            shorthand: `::: note.${noteVariant.notation}\n...\n:::`,
            brace: `::: {.note .${noteVariant.notation.replace(/\./g, " .")}}\n...\n:::`,
            latex_env: noteVariant.latexEnv,
            header_treatment: noteVariant.headerTreatment,
            glyph: noteVariant.ghost.glyph,
            badge_label: noteVariant.ghost.label,
          }
        : notations.length
          ? {
              kind: "modifier",
              composes_as: `delivery.${notations[0]}`,
              example: `::: {.sidebar .${notations[0]}}\n...\n:::`,
            }
          : { kind: "grouping-concept" },
  };
}

export interface ListTermsOptions {
  axis?: "delivery-role" | "modifier" | "any";
  group?: string;
  set?: string;
  query?: string;
  status?: "active" | "provisional" | "retired" | "any";
  includeGrouping?: boolean;
}

export function listTerms(db: DB, options: ListTermsOptions = {}) {
  const rows = db.prepare("SELECT * FROM terms ORDER BY path, slug").all() as TermRow[];
  const setMap = getSetMemberships(db);

  let allowedIds: Set<string> | null = null;
  let orderedIds: string[] | null = null;
  if (options.set) {
    const setRow = db.prepare("SELECT * FROM concept_sets WHERE slug = ? OR id = ?").get(options.set, options.set) as SetRow | undefined;
    if (!setRow) {
      throw new ToolError(`Unknown concept set "${options.set}". Available sets: core, delivery-order, note-variants.`);
    }
    const members = JSON.parse(setRow.members) as string[];
    allowedIds = new Set(members);
    if (setRow.ordered) orderedIds = members;
  }

  const q = options.query?.trim().toLowerCase() ?? "";
  const wantStatus = options.status ?? "active";
  const includeGrouping = options.includeGrouping ?? true;

  let filtered = rows.filter((r) => {
    if (allowedIds && !allowedIds.has(r.id)) return false;
    if (wantStatus !== "any" && r.status !== wantStatus) return false;
    if (options.axis && options.axis !== "any" && r.axis !== options.axis) return false;
    if (options.group && r.group_slug !== options.group && r.slug !== options.group) return false;
    if (!includeGrouping && parseNotations(r.notations).length === 0) return false;
    if (q) {
      const hay = [
        r.slug,
        r.label,
        r.scope_note ?? "",
        r.path,
        ...parseNotations(r.notations),
        ...(JSON.parse(r.alt_labels) as string[]),
      ]
        .join(" ")
        .toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });

  if (orderedIds) {
    const orderIndex = new Map(orderedIds.map((id, idx) => [id, idx]));
    filtered = [...filtered].sort((a, b) => (orderIndex.get(a.id) ?? 999) - (orderIndex.get(b.id) ?? 999));
  }

  const items = filtered.map((r) => formatTermSummary(r, setMap));
  const setSummaries = (db
    .prepare("SELECT slug, label, description, ordered, json_array_length(members) AS member_count FROM concept_sets ORDER BY slug")
    .all() as { slug: string; label: string; description: string | null; ordered: number; member_count: number }[]).map((s) => ({
    slug: s.slug,
    label: s.label,
    description: s.description,
    ordered: Boolean(s.ordered),
    member_count: s.member_count,
  }));
  return {
    total: items.length,
    sets: setSummaries,
    terms: items,
  };
}

export function findTermRow(db: DB, ref: string): TermRow | undefined {
  const clean = ref.trim().replace(/^\./, "").toLowerCase();
  if (!clean) return undefined;

  const direct = db
    .prepare("SELECT * FROM terms WHERE id = ? OR lower(slug) = ? OR lower(label) = ?")
    .get(ref.trim(), clean, clean) as TermRow | undefined;
  if (direct) return direct;

  const all = db.prepare("SELECT * FROM terms").all() as TermRow[];
  for (const row of all) {
    const notations = parseNotations(row.notations).map((n) => n.toLowerCase());
    if (notations.includes(clean)) return row;
    const alt = (JSON.parse(row.alt_labels) as string[]).map((a) => a.toLowerCase());
    if (alt.includes(clean)) return row;
    const former = (JSON.parse(row.former_slugs) as string[]).map((f) => f.toLowerCase());
    if (former.includes(clean)) return row;
    const aliases = (JSON.parse(row.aliases) as string[]).map((a) => a.toLowerCase());
    if (aliases.includes(clean) || aliases.includes(ref.trim().toLowerCase())) return row;
  }
  return undefined;
}

/** The class name to write for a term, in brace form: the one matching its slug if the vocabulary lists it, else the first. */
export function preferredClass(row: TermRow): string | undefined {
  const names = parseNotations(row.notations);
  const name = names.find((n) => n.toLowerCase() === row.slug.toLowerCase()) ?? names[0];
  return name === undefined ? undefined : `.${name.split(".").join(" .")}`;
}

export interface ClassReading {
  /** The class as written; for a term written as two classes, both, joined by a dot (`insight.major`). */
  token: string;
  /** The term it is a class name of. */
  term?: TermRow;
  /** When it is no class name, the term that has it as a label or slug, for a suggestion. */
  labelOf?: TermRow;
}

/**
 * Reads classes as IASP terms. Only the class names the vocabulary lists (a term's notations) count, not its labels.
 * A dotted notation (`insight.major`) is one term, written as a class for each part, in any order.
 */
export function readClasses(db: DB, classes: string[]): ClassReading[] {
  const tokens = [...new Set(classes.map((c) => c.toLowerCase()))];
  const named = new Map<string, TermRow>();
  for (const row of db.prepare("SELECT * FROM terms WHERE notations != '[]'").all() as TermRow[]) {
    for (const notation of parseNotations(row.notations)) named.set(notation.toLowerCase(), row);
  }
  const compounds = [...named.keys()].filter((n) => n.includes(".") && n.split(".").every((part) => tokens.includes(part)));

  const readings: ClassReading[] = [];
  for (const token of tokens) {
    const compound = compounds.find((n) => n.split(".").includes(token));
    if (compound) {
      if (compound.startsWith(`${token}.`)) readings.push({ token: compound, term: named.get(compound) });
      continue;
    }
    const term = named.get(token);
    readings.push(term ? { token, term } : { token, labelOf: findTermRow(db, token) });
  }
  return readings;
}

export function getTerm(db: DB, termRef: string) {
  const row = findTermRow(db, termRef);
  if (!row) {
    const mod = BUILD_MODIFIER_SPECS[termRef.trim().replace(/^\./, "").toLowerCase()];
    if (mod) {
      return {
        kind: "build-modifier",
        token: mod.token,
        category: mod.category,
        applies_to: mod.appliesTo,
        description: mod.description,
      };
    }
    throw new ToolError(`No IASP term or build modifier matches "${termRef}". Try list_terms to browse the vocabulary.`);
  }

  const setMap = getSetMemberships(db);
  const summary = formatTermSummary(row, setMap);
  const relRows = db
    .prepare(
      `SELECT r.type, t.id, t.slug, t.label, t.axis
       FROM term_relations r
       JOIN terms t ON t.id = r.to_id
       WHERE r.from_id = ?
       ORDER BY r.type, t.slug`,
    )
    .all(row.id) as { type: string; id: string; slug: string; label: string; axis: string | null }[];

  const connections: Record<"broader" | "narrower" | "related" | "opposite", { id: string; slug: string; label: string }[]> = {
    broader: [],
    narrower: [],
    related: [],
    opposite: [],
  };
  for (const rel of relRows) {
    const bucket = connections[rel.type as keyof typeof connections];
    if (bucket) bucket.push({ id: rel.id, slug: rel.slug, label: rel.label });
  }

  const noteVariant = NOTE_VARIANT_SPECS[row.slug];
  const deliverySpec = DELIVERY_ROLE_SPECS[row.slug] ?? STANDALONE_MODIFIER_BLOCKS[row.slug];

  return {
    ...summary,
    former_slugs: JSON.parse(row.former_slugs) as string[],
    replaced_by: JSON.parse(row.replaced_by) as string[],
    source_uri: row.source_uri,
    external_links: JSON.parse(row.links) as { uri: string; match: string }[],
    aliases: JSON.parse(row.aliases) as string[],
    connections,
    rendering_detail: {
      ...(deliverySpec ? { delivery_role: deliverySpec } : {}),
      ...(noteVariant ? { note_variant: noteVariant } : {}),
    },
  };
}

export function listSets(db: DB) {
  const rows = db.prepare("SELECT * FROM concept_sets ORDER BY slug").all() as SetRow[];
  const termsById = new Map<string, TermRow>();
  for (const t of db.prepare("SELECT * FROM terms").all() as TermRow[]) {
    termsById.set(t.id, t);
  }
  return {
    sets: rows.map((s) => {
      const memberIds = JSON.parse(s.members) as string[];
      const members = memberIds
        .map((id) => termsById.get(id))
        .filter((t): t is TermRow => Boolean(t))
        .map((t) => ({
          id: t.id,
          slug: t.slug,
          label: t.label,
          notations: parseNotations(t.notations),
          axis: t.axis,
          group: t.group_slug,
        }));
      return {
        id: s.id,
        scheme: s.scheme,
        slug: s.slug,
        label: s.label,
        description: s.description,
        kind: s.kind,
        ordered: Boolean(s.ordered),
        member_count: members.length,
        members,
      };
    }),
  };
}

export interface ComposeIntentArgs {
  composition?: string;
  delivery?: string;
  modifiers?: string[];
}

export function composeIntent(db: DB, args: ComposeIntentArgs) {
  const rawTokens: string[] = [];
  if (args.composition) {
    const cleaned = args.composition
      .trim()
      .replace(/^:::\s*/, "")
      .replace(/^\{|\}$/g, "")
      .trim();
    for (const part of cleaned.split(/\s+/)) {
      if (!part || part.includes("=") || part.startsWith("#")) continue;
      for (const piece of part.replace(/^\./, "").split(".")) {
        if (piece) rawTokens.push(piece.toLowerCase());
      }
    }
  }
  if (args.delivery) {
    for (const piece of args.delivery.replace(/^\./, "").split(".")) {
      if (piece) rawTokens.push(piece.toLowerCase());
    }
  }
  for (const m of args.modifiers ?? []) {
    for (const piece of m.replace(/^\./, "").split(".")) {
      if (piece) rawTokens.push(piece.toLowerCase());
    }
  }

  const tokens = [...new Set(rawTokens)];
  if (!tokens.length) {
    throw new ToolError("Provide `composition` (e.g. 'note.insight' or 'sidebar.example') or `delivery` and `modifiers`.");
  }

  const deliveryRoles: TermRow[] = [];
  const modifierTerms: TermRow[] = [];
  const buildModifiers: (typeof BUILD_MODIFIER_SPECS)[string][] = [];
  const unknownTokens: string[] = [];
  const warnings: string[] = [];

  for (const { token: tok, term: row, labelOf } of readClasses(db, tokens)) {
    const buildMod = BUILD_MODIFIER_SPECS[tok];
    if (buildMod && buildMod.category !== "structural-alias") {
      buildModifiers.push(buildMod);
      continue;
    }

    if (row) {
      if (row.status === "retired") {
        const replacements = JSON.parse(row.replaced_by) as string[];
        warnings.push(
          `Term "${row.slug}" is retired in terminology-mcp${replacements.length ? `; replaced by ${replacements.join(", ")}` : ""}.`,
        );
      }
      const list = row.axis === "delivery-role" ? deliveryRoles : modifierTerms;
      if (!list.some((t) => t.id === row.id)) list.push(row);
      continue;
    }

    if (buildMod) {
      buildModifiers.push(buildMod);
      continue;
    }

    const suggested = labelOf && preferredClass(labelOf);
    if (suggested) {
      warnings.push(`"${tok}" is another name for "${labelOf.slug}", not one of its class names. Write \`${suggested}\`.`);
    }
    unknownTokens.push(tok);
  }

  if (deliveryRoles.length > 1) {
    warnings.push(
      `Multiple delivery roles (${deliveryRoles.map((d) => d.slug).join(", ")}) were combined. A block takes one delivery role, with Axis B modifiers qualifying it. Nest the blocks when a passage needs both.`,
    );
  }

  const primaryDelivery = deliveryRoles[0];
  const standaloneBlock = !primaryDelivery
    ? modifierTerms.find((m) => STANDALONE_MODIFIER_BLOCKS[m.slug])
    : undefined;

  // Determine how it renders
  let resolvedNoteVariant = undefined;
  if (primaryDelivery?.slug === "note") {
    // A term's style is keyed by its slug; `ai` is a style with no term of its own.
    const styled = [...modifierTerms.map((m) => m.slug), ...tokens].find((key) => NOTE_VARIANT_SPECS[key]);
    if (styled) resolvedNoteVariant = NOTE_VARIANT_SPECS[styled];
    if (!resolvedNoteVariant && modifierTerms.length > 0) {
      warnings.push(
        `Modifier(s) ${modifierTerms.map((m) => `\`${m.slug}\``).join(", ")} are valid IASP modifiers, but not in the ${NOTE_VARIANT_COUNT} styled \`note-variants\` set; this block will render as a plain note box unless paired with a styled note variant or \`.badge\`.`,
      );
    }
  }

  const deliveryNotation = primaryDelivery
    ? parseNotations(primaryDelivery.notations)[0] ?? primaryDelivery.slug
    : standaloneBlock
      ? standaloneBlock.slug
      : null;

  const braceClasses = tokens.map((t) => `.${t}`).join(" ");
  const braceFence = `::: {${braceClasses}}\n...\n:::`;

  const shorthandSupported =
    (primaryDelivery && DELIVERY_ROLE_SPECS[primaryDelivery.slug]?.shorthandSupported) ||
    Boolean(standaloneBlock) ||
    tokens[0] === "include";

  const shorthandFence = shorthandSupported ? `::: ${tokens.join(".")}\n...\n:::` : null;
  const headingSyntax = `## Heading Title {${braceClasses}}`;

  // Plain-English explanation of the layered intent
  const explanationParts: string[] = [];
  if (primaryDelivery) {
    explanationParts.push(`Delivery role \`${primaryDelivery.slug}\`: ${primaryDelivery.scope_note ?? primaryDelivery.label}`);
  } else if (standaloneBlock) {
    explanationParts.push(
      `Standalone expository block \`${standaloneBlock.slug}\`: ${standaloneBlock.scope_note ?? standaloneBlock.label}`,
    );
  } else if (!buildModifiers.some((b) => b.token === "include")) {
    warnings.push("No delivery role is named, so how the passage sits in the flow is left unstated. That is valid; add one, such as `note`, `sidebar`, `callout` or `bridge`, to state it.");
  }

  for (const mod of modifierTerms) {
    if (standaloneBlock && mod.id === standaloneBlock.id) continue;
    explanationParts.push(`Modifier \`${mod.slug}\` (${mod.group_slug ?? "modifier"}): ${mod.scope_note ?? mod.label}`);
  }
  for (const bm of buildModifiers) {
    explanationParts.push(`Build modifier \`.${bm.token}\` (${bm.category}): ${bm.description}`);
  }

  const deliverySpec = primaryDelivery
    ? DELIVERY_ROLE_SPECS[primaryDelivery.slug]
    : standaloneBlock
      ? STANDALONE_MODIFIER_BLOCKS[standaloneBlock.slug]
      : undefined;

  return {
    valid: unknownTokens.length === 0,
    tokens,
    delivery_role: primaryDelivery ? { id: primaryDelivery.id, slug: primaryDelivery.slug, scope_note: primaryDelivery.scope_note } : null,
    modifiers: modifierTerms.map((m) => ({
      id: m.id,
      slug: m.slug,
      group: m.group_slug,
      scope_note: m.scope_note,
    })),
    build_modifiers: buildModifiers,
    unknown_tokens: unknownTokens,
    warnings,
    intent_summary: explanationParts.join(" "),
    syntax: {
      brace_fence: braceFence,
      ...(shorthandFence ? { shorthand_fence: shorthandFence } : {}),
      heading_attribute: headingSyntax,
      ...(deliveryNotation ? { canonical_dot_notation: tokens.join(".") } : {}),
    },
    rendering: resolvedNoteVariant
      ? {
          kind: "note-variant",
          epub_html: `Div with epub:type="note", CSS class ${resolvedNoteVariant.epubCssClass}, glyph ${resolvedNoteVariant.ghost.glyph}`,
          pdf_latex: `\\begin{${resolvedNoteVariant.latexEnv}} with ${resolvedNoteVariant.latexHeaderMacro}`,
          ghost_markdown: `HTML <div class="iasp-box" data-iasp-style="${ghostStyleKey(resolvedNoteVariant.ghost)}"> (inline, overridden on the site by its stylesheet: ${resolvedNoteVariant.ghost.bg} background, ${resolvedNoteVariant.ghost.border} border) with ${resolvedNoteVariant.ghost.glyphOnly ? `inline ${resolvedNoteVariant.ghost.glyph} glyph` : `"${resolvedNoteVariant.ghost.glyph} ${resolvedNoteVariant.ghost.label}" badge`}`,
        }
      : deliverySpec
        ? {
            kind: primaryDelivery ? "delivery-role" : "standalone-block",
            epub_html: deliverySpec.epubType
              ? `epub:type="${deliverySpec.epubType}"${deliverySpec.ariaRole ? `, role="${deliverySpec.ariaRole}"` : ""}`
              : "Semantic class wrapper preserved in HTML/EPUB",
            pdf_latex: deliverySpec.latexEnv ? `\\begin{${deliverySpec.latexEnv}}` : "Standard section/block flow",
            ghost_markdown: deliverySpec.ghostBehavior,
          }
        : {
            kind: "unmapped-or-custom",
            epub_html: "Classes preserved on element",
            pdf_latex: "Classes preserved; no dedicated box wrapper",
            ghost_markdown: "Wrapper unwrapped; inner Markdown passed through",
          },
  };
}

export const GUIDE_TOPICS = [
  "overview",
  "choosing",
  "wrappers",
  "note-variants",
  "sidebars",
  "includes",
  "tables",
  "pagination",
  "stages",
  "ai-disclosure",
  "ghost",
] as const;

export type GuideTopic = (typeof GUIDE_TOPICS)[number];

export function getAuthoringGuide(db: DB, topic: GuideTopic = "overview") {
  const counts = {
    totalTerms: (db.prepare("SELECT COUNT(*) FROM terms WHERE status = 'active'").pluck().get() as number) ?? 0,
    deliveryRoles:
      (db.prepare("SELECT COUNT(*) FROM terms WHERE axis = 'delivery-role' AND depth >= 1 AND status = 'active'").pluck().get() as number) ??
      0,
    modifiers:
      (db.prepare("SELECT COUNT(*) FROM terms WHERE axis = 'modifier' AND notations != '[]' AND status = 'active'").pluck().get() as number) ??
      0,
    noteVariants: NOTE_VARIANT_COUNT,
  };

  type ListedTerm = { slug: string; notations: string; group_slug: string | null; group_label: string | null };
  const listed = db
    .prepare(
      `SELECT t.slug, t.notations, t.group_slug, g.label AS group_label FROM terms t
       LEFT JOIN terms g ON g.slug = t.group_slug AND g.axis = t.axis AND g.depth = 1
       WHERE t.status = 'active' AND t.notations != '[]' AND t.depth >= 1 ORDER BY t.axis, t.path`,
    )
    .all() as (ListedTerm & { axis?: string })[];
  // The class token authors write: the one spelled like the slug (front-matter, not frontmatter), else the first.
  const token = (row: ListedTerm) => {
    const values = (JSON.parse(row.notations) as { value: string }[]).map((n) => n.value);
    return values.includes(row.slug) ? row.slug : values[0];
  };
  const termList = (rows: ListedTerm[]) => rows.map((row) => `\`${token(row)}\``).join(", ");
  const deliveryRoles = listed.filter((row) => row.group_slug === "delivery-role");
  const groups = new Map<string, ListedTerm[]>();
  for (const row of listed) {
    if (row.group_slug === "delivery-role" || !row.group_slug) continue;
    groups.set(row.group_label ?? row.group_slug, [...(groups.get(row.group_label ?? row.group_slug) ?? []), row]);
  }
  const modifierGroups = [...groups].map(([label, rows]) => `${label} (${termList(rows)})`).join("; ");

  const guides: Record<GuideTopic, { title: string; summary: string; markdown: string }> = {
    overview: {
      title: "IASP Core & Compositional Authoring Overview",
      summary: `IASP defines ${counts.deliveryRoles} delivery roles (Axis A) and ${counts.modifiers} modifiers (Axis B), with ${counts.noteVariants} styled note variants. For choosing between close terms, see topic 'choosing'.`,
      markdown: `# Informative Authoring Semantics Profile (IASP)

IASP names **what a passage of nonfiction is doing**, not how it is formatted. Nothing is required: unmarked prose is valid and belongs to the main flow. Mark a passage only when naming its job helps a reader, a collaborator or a tool.

1. **Axis A — Delivery roles** (how a passage sits in the flow): ${termList(deliveryRoles)}.
2. **Axis B — Modifiers** (what the passage does): ${modifierGroups}.

## Writing it

- **Brace form** (portable; works in plain Pandoc): \`::: {.note .insight}\` … \`:::\`
- **Dotted shorthand** (IASP tools only): \`::: note.insight\`. Plain Pandoc reads this as one class named \`note.insight\`; iasp-mcp splits it.
- **Heading**: \`## Section Title {.sidebar .background}\`
- One delivery role per block, written first; one or two modifiers. A modifier may also stand alone. More usually means the label is doing the prose's work.

## Common mix-ups

- \`qualification\` nuances a claim; \`limitation\` admits a constraint on the work; \`scope\` bounds where the argument applies.
- \`counterpoint\` gives an opposing view; \`contrast\` is a short compare-and-contrast that clarifies two frameworks.
- \`background\` is what the reader needs to follow; \`context\` is the frame the passage should be read in.
- \`example\` illustrates; \`case-study\` is an extended real-world instance.

Unsure between other close terms? Call this tool with topic \`choosing\`.`,
    },
    choosing: {
      title: "Choosing Between Close Terms",
      summary: "How to choose a delivery role, and the distinctions between commonly confused modifiers, with a worked example.",
      get markdown() {
        return choosingGuide();
      },
    },
    wrappers: {
      title: "Fenced Wrapper Cheat Sheet",
      summary: "Shorthand vs. brace syntax for sidebars, notes, callouts, bridges, examples, definitions, and epigraphs.",
      markdown: `# Wrapper Cheat Sheet

| Purpose | Shorthand | Brace form (canonical) | Notes |
|---|---|---|---|
| Full sidebar | \`::: sidebar.sidebar-block\` | \`::: {.sidebar .sidebar-block}\` | Full-width box with \`SIDEBAR\` badge. Use \`##\`+ headings inside. |
| Inline sidebar | \`::: sidebar-inline\` | \`::: {.sidebar-inline}\` | Compact inline box with \`🗒\` glyph. Add \`.glyph-top\` to stack glyph. |
| Callout | \`::: callout\` | \`::: {.callout}\` | Light left-border annotation frame. |
| Note variant | \`::: note.<variant>\` | \`::: {.note .<variant>}\` | ${NOTE_VARIANT_COUNT} styled note variants (see \`note-variants\` topic). |
| Bridge | \`::: bridge\` | \`::: {.bridge}\` | Lavender transitional block between major sections. |
| Example | \`::: example\` | \`::: {.example}\` | Blue-accented illustration box. |
| Definition | \`::: definition\` | \`::: {.definition}\` | Green-accented glossary/term definition box. |
| Epigraph | \`::: epigraph\` | \`::: {.epigraph}\` | Right-aligned italic quotation at head of part/chapter/section. |
| Include | \`::: include path="…"\` | \`::: {.include path="…"}\` | Always use brace form \`{.include ...}\` when nested inside another div. |`,
    },
    "note-variants": {
      title: "Styled Note Variants (note.<variant>)",
      summary: `The ${NOTE_VARIANT_COUNT} note variants recognized by the Lua filter, LaTeX box-note.tex, CSS, and Ghost exporter.`,
      markdown: `# Styled Note Variants (\`note.<variant>\`)

| Composition | Glyph / Header | Purpose |
|---|---|---|
| \`note.idea\` | Inline 💡 | Generative thought or suggestion offered in passing |
| \`note.insight\` | Ornamental ⁂ row | Moment of realization or reframing |
| \`note.insight.major\` | Badge strip ⁂ | An insight the whole work turns on, not only the passage it sits in |
| \`note.warning\` | Badge ※ / ⚠ | Risk, harm, or moral alert |
| \`note.misuse\` | Red badge ✕ | Flags common misreadings or "do not weaponize this" cautions |
| \`note.contrast\` | Inline ⇆ | Short compare/contrast clarification between frameworks |
| \`note.transition\` | Inline ⇥ | Handoff moment, scene shift, or narrative pivot |
| \`note.breadcrumb\` | Badge ↗ / › | Pointer back to where an idea started or forward to where it continues |
| \`note.navigation\` | Teal badge ⇢ | Reader navigation: where the reader is and where they're going |
| \`note.usage\` | Steel-blue badge ⚙ | Practical "how to apply this" guidance |
| \`note.integration\` | Teal badge ∞ | Synthesizing or integrating across frameworks |
| \`note.synthesis\` | Green badge ⊕ | Integrates multiple strands into a single takeaway |
| \`note.responsibility\` | Amber badge ⚖ | Responsibility or accountability framing |
| \`note.reflexive\` | Slate badge ⟲ | Self-scrutiny: turning the analysis on the author or reader |
| \`note.disclosure\` | Violet badge ◊ | Transparency notes: assumptions, limits, or disclosures |
| \`note.diagnostic\` | Blue badge 🔍 | Pattern-recognition checklists and diagnostic callouts |
| \`note.methodology\` | Indigo badge ⊢ | Explains how the analysis is conducted |
| \`note.context\` | Warm slate badge ◉ | Contextual framing that sets the scene or background |
| \`note.scope\` | Warm copper badge ◎ | Delimits boundaries, applicability, or evidentiary thresholds |
| \`note.checklist\` | Teal badge ☐ | Indicative checklists, verification criteria, or evidence markers |
| \`note.prelude\` | Ornament ◆ / ◈ | Opening note preparing the reader for what follows |
| \`note.closing\` | Muted badge ∎ | Closing reflection or endcap |`,
    },
    sidebars: {
      title: "Sidebars, Badges, and Glyphs",
      summary: "Controlling full-width vs. inline sidebars, badge vs. glyph markers, and heading rules.",
      markdown: `# Sidebars, Badges, and Glyphs

- **Full-width sidebar**: \`::: {.sidebar .sidebar-block}\` (shows the \`🗒 SIDEBAR\` badge by default).
- **Inline sidebar**: \`::: {.sidebar-inline}\` (shows the inline \`🗒\` glyph on the first paragraph or heading).
- **Stacking the inline glyph**: Add \`.glyph-top\` (or \`data-glyph="block"\`) on \`sidebar-inline\` so the glyph sits on its own line above bullet lists.
- **Swapping badge vs. glyph**:
  - Force a badge: add \`.sidebar-badge\` or \`data-marker="badge"\`.
  - Force a glyph: add \`.sidebar-glyph\` or \`data-marker="glyph"\`.
  - Suppress badges: add \`.nobadge\` (\`.no-badge\`, \`.badge-off\`).
  - Suppress glyphs: add \`.noglyph\` (\`.no-glyph\`).
- **Important PDF rule**: Never use level-1 headers (\`# Title\`) inside \`.sidebar\` or \`.aside\` blocks; always use \`##\` or deeper so XeLaTeX \`mdframed\` boxes render their top border and badge properly.`,
    },
    includes: {
      title: "External Markdown Includes (.include)",
      summary: "Splicing reusable fragments, directories, file lists, and code listings into manuscripts.",
      markdown: `# Include Directives (\`.include\`)

Pull external Markdown fragments at build time:

\`\`\`markdown
::: {.include path="sidebars/ethics-note.md"}
:::

::: {.include dir="subchapters/w-series" separator="none" glyph="✶"}
:::

::: {.include dir="patterns" list="names" list-style="ordered"}
:::

::: {.include path="scripts/example.py" mode="code" lang="python"}
:::
\`\`\`

- Always use brace syntax \`::: {.include ...}\` when nested inside an outer wrapper (such as \`::: {.article}\` or \`::: {.chapter}\`).
- Adding \`.nobadge\` or \`.noglyph\` to the \`.include\` div transfers that modifier to the included sidebar or note block.`,
    },
    tables: {
      title: "Table Wrappers and Appearance",
      summary: "Proportional column widths, auto-compaction, striping, borders, and full-page promotion.",
      markdown: `# Table Wrappers (\`.table\`)

Wrap wide or complex tables in \`::: {.table}\`:

\`\`\`markdown
::: {.table .table-striped .table-bordered}
| Column A | Column B |
|---|---|
| ... | ... |
:::
\`\`\`

- \`.table-compact\`: Reduces font size and cell padding (also applied automatically when estimated row width ≥ 90 chars).
- \`.table-striped\`: Alternating row background tint.
- \`.table-bordered\`: Cell borders.
- \`.layout-fullpage\`: Starts the table on a fresh page and breaks after it in PDF/DOCX/RTF.`,
    },
    pagination: {
      title: "Page Breaks and Full-Page Layout",
      summary: "Controlling page breaks before and after bridges, tables, and callouts in PDF/DOCX/RTF.",
      markdown: `# Pagination & Layout Modifiers

- \`.layout-fullpage\`: Inserts a page break before and after the block in PDF, DOCX, and RTF (ignored in EPUB/HTML).
- \`.pre-pagebreak\`: Inserts a page break before the block only.
- \`.post-pagebreak\`: Inserts a page break after the block only.
- \`::: {.page-break}\` / \`::: {.pagebreak}\`: Standalone manual page break.`,
    },
    stages: {
      title: "Draft vs. Final Stage Visibility",
      summary: "Conditional blocks using .draft and .final classes.",
      markdown: `# Stage Visibility (\`.draft\` and \`.final\`)

Tag any fenced div, heading, or inline span with \`.draft\` or \`.final\`:

\`\`\`markdown
::: {.note .draft}
Working author note: verify page numbers in edition 2 before proof.
:::

::: {.note .synthesis .final}
Reader-facing synthesis shown in final builds.
:::
\`\`\`

- In \`final\` builds (the default), \`.draft\` elements are removed and \`.final\` elements render with the stage class stripped.
- In \`draft\` builds (\`stage: "draft"\`), \`.draft\` elements render and \`.final\` elements are hidden.`,
    },
    "ai-disclosure": {
      title: "AI Disclosure and Credit Lines",
      summary: "Front-matter `provenance` (who contributed) and `ai-disclosure` (what to print, where); the credit line comes from provenance-mcp.",
      markdown: `# AI Disclosure and Credit Lines

Record contributors once, in front matter, and choose what to print and where:

\`\`\`yaml
provenance:                     # who contributed (provenance-mcp's provenance object)
  contributors:
    - "Jane Author"
    - { name: "Claude", model: "anthropic/claude-opus-5-5" }
  reviewedBy: "Sam Editor"      # optional
ai-disclosure:
  placement: inline             # copyright | titlepage | inline | none (default)
  statement: "..."              # optional; printed verbatim instead of the credit line
  technical-note: "Published via the IASP build pipeline."   # optional; printed after the line
\`\`\`

What is printed, in order of precedence:

1. \`ai-disclosure.statement\`;
2. the deprecated \`<article>.ai.json\` sidecar's text (read-only during the transition);
3. the credit line provenance-mcp generates from \`provenance\` (for example "By Claude (Opus 5.5), with editorial direction by Jane Author");
4. otherwise nothing. When provenance-mcp is off or unreachable there is no generated line.

\`ai-disclosure: "..."\` as a bare string is a statement with placement \`none\`.

In a single article, \`inline\` and \`copyright\` place the \`note.ai\` box before the first level-2+ Works Cited / References / Bibliography heading (or at the end), and \`titlepage\` right after the leading \`# Title\`. Every format prints it: md, ghost, html, pdf, epub, docx.

A caller that keeps its own provenance record passes \`credit: { provenance, placement? }\` to \`publish_to_ghost\` or \`rerender_ghost_post\` (Concept Clusters does this for its essays). It replaces front-matter \`provenance\` and \`ai-disclosure\`: the credit line comes from the given provenance, placed by \`placement\` (default \`titlepage\`). An agent writing an essay for Concept Clusters leaves both out of the source.

\`validate_markdown\` checks both blocks; \`provenance\` goes to provenance-mcp, whose errors and warnings are reported as warnings. The \`ai_disclosure\` tool edits front-matter \`ai-disclosure\`, and its \`migrate\` action moves a legacy sidecar into it (turn counts are not carried over).`,
    },
    ghost: {
      title: "Publishing Articles to Ghost CMS",
      summary: "How Ghost Markdown export resolves includes and wraps semantic blocks in CommonMark Type-6 HTML divs.",
      markdown: `# Ghost Markdown Export

\`render_document\` with \`format: "ghost"\` converts an IASP Markdown file into Ghost-ready Markdown:

- \`.include\` directives are resolved inline.
- \`.article\` outer wrappers are stripped cleanly.
- \`note.<variant>\`, \`sidebar\`, \`callout\`, \`bridge\`, \`example\`, and \`definition\` fences become HTML \`<div class="iasp-box" data-iasp-style="…">\` containers with a blank line after the badge header, so Ghost's CommonMark parser renders all inner Markdown (bold, links, citations, footnotes) natively.
- \`epigraph\` and \`epigraph-inline\` fences become a \`<div class="iasp-epigraph" role="doc-epigraph">\`, set narrower, right-aligned and italic, not a blockquote (which a Ghost theme styles as a body quote).
- \`interlude\` fences become a \`<div class="iasp-interlude">\` with a centred ⁂ break above the passage, indented and italic.
- Each carries its look inline too, for email newsletters, RSS readers, and the Ghost editor. On the site, the stylesheet (\`/content/files/iasp/ghost.css\`, copied there on deploy and loaded by the site header) overrides it with !important, so a change to the look restyles every essay there without saving any post again.
- If a companion \`<article>.ai.json\` sidecar exists, the disclosure block is injected automatically before \`## Works Cited\`.`,
    },
  };

  const selected = guides[topic];
  if (!selected) {
    throw new ToolError(`Unknown guide topic "${topic}". Valid topics: ${GUIDE_TOPICS.join(", ")}.`);
  }
  return {
    topic,
    ...selected,
    available_topics: GUIDE_TOPICS,
  };
}

export function iaspStatus(db: DB) {
  const cursor = readCursor(db);
  const totalTerms = (db.prepare("SELECT COUNT(*) FROM terms").pluck().get() as number) ?? 0;
  const activeTerms = (db.prepare("SELECT COUNT(*) FROM terms WHERE status = 'active'").pluck().get() as number) ?? 0;
  const deliveryRoles =
    (db.prepare("SELECT COUNT(*) FROM terms WHERE axis = 'delivery-role' AND depth >= 1 AND status = 'active'").pluck().get() as number) ?? 0;
  const modifiers =
    (db.prepare("SELECT COUNT(*) FROM terms WHERE axis = 'modifier' AND notations != '[]' AND status = 'active'").pluck().get() as number) ??
    0;
  const sets = db
    .prepare("SELECT slug, label, ordered, json_array_length(members) AS count FROM concept_sets ORDER BY slug")
    .all() as { slug: string; label: string; ordered: number; count: number }[];
  const toolchain = detectToolchain();

  return {
    scheme: "iasp",
    terminology_cursor: cursor,
    counts: {
      total_terms: totalTerms,
      active_terms: activeTerms,
      delivery_roles: deliveryRoles,
      modifiers,
      note_variants: NOTE_VARIANT_COUNT,
      sets: sets.length,
    },
    sets: sets.map((s) => ({ ...s, ordered: Boolean(s.ordered) })),
    toolchain,
  };
}
