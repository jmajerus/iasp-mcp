import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { iaspEdition } from "./edition.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";
import type { DB } from "./db.js";
import { publishToGhost } from "./ghost-publish.js";
import { getGhostPost, rerenderGhostPost } from "./ghost-rerender.js";
import { agentName, publisherSites, registerPieceTools } from "./pieces.js";
import { inspectMarkdown, manageAiDisclosure, wrapByDirectory } from "./markdown.js";
import { validateMarkdownWithQuotes } from "./quote-check.js";
import {
  GUIDE_TOPICS,
  ToolError,
  composeIntent,
  getAuthoringGuide,
  iaspStatus,
  listTerms,
} from "./queries.js";
import { RENDER_FORMATS, type RenderUrlBases, renderDocument } from "./render.js";

export const VERSION = "0.1.0";

const INSTRUCTIONS = `Authoring MCP server for the Informative Authoring Semantics Profile (IASP) and its Pandoc/Ghost rendering pipeline.
IASP gives authors names for what a passage of long-form nonfiction or an essay is doing along two composable axes:
- Axis A (delivery-role): placement relative to the main narrative flow (front-matter, series, part, chapter, section, interlude, bridge, sidebar, sidebar-inline, callout, note, footnote, endnotes, epigraph, epigraph-inline, appendix, back-matter).
- Axis B (modifier): rhetorical move, expository support, reader stance, or reader navigation cue (thesis, claim, counterpoint, qualification, implication, synthesis, integration, contrast, reflection, provocation, example, case-study, background, context, definition, gloss, analogy, insight, insight-major, idea, usage, methodology, diagnostic, checklist, warning, notice, caution, misuse, assumption, limitation, scope, uncertainty, disclosure, responsibility, reflexive, breadcrumb, navigation, transition, prelude, closing).
A block takes one delivery role, and any modifiers; a modifier may also stand alone. Terms compose as delivery.modifier (e.g. note.insight, sidebar.example, bridge.reflection, note.insight.major) and are optional: unmarked prose is always valid main-flow text.
The vocabulary is synced from terminology-mcp's "iasp" concept scheme, which also defines three profile concept sets: "core" (IASP Core §6–7), "delivery-order" (Core delivery roles in a conventional listing order), and "note-variants" (the styled note.<variant> modifiers). For general multi-scheme SKOS graph queries or proposing new taxonomy terms, use terminology-mcp's tools; use this server's tools for IASP authoring syntax, validation, and document rendering.
Typical flow:
1. Explore or choose intent with compose_intent or get_authoring_guide (list_terms, in another portal, lists the vocabulary).
2. Check a draft with inspect_markdown and validate_markdown (catches unbalanced ::: fences, level-1 headers inside sidebars, missing .include files, and unknown/retired classes).
3. Render end to end with render_document (formats: md, ghost, html, pdf, pdf-print, epub, docx, rtf; pass source: "demo" or "interop" to build the bundled showcase essays) or, in another portal, manage per-article AI disclosures with ai_disclosure.
4. Save a finished article to the Ghost site with publish_to_ghost, in another portal. It is always a draft: a person reviews and publishes it in Ghost. For a Concept Clusters catalogue essay or a puzzle's extended lesson, use Concept Clusters' save_essay when the session has it: it keeps the essay's source, so the essay can be rendered again. Otherwise pass 'for'; publishing then links it there automatically. After the renderer changes, whoever keeps a post's source can bring it up to date with rerender_ghost_post (in another portal too).`;

const PIECE_INSTRUCTIONS = `
Essays and blog posts are kept, with every version, in a publishing app with one instance per site. In another portal, list_pieces, get_piece and save_piece reach them, and 'site' always says which; send_piece_for_review, in another portal too, puts a finished one before a person. Work on a piece there rather than sending it to Ghost: read it, check it with validate_markdown, and save it with the version it started from. Only a person approves and publishes a piece.`;

function json(value: unknown): CallToolResult {
  return { content: [{ type: "text", text: JSON.stringify(value, null, 2) }] };
}

function run(body: () => unknown): CallToolResult {
  try {
    return json(body());
  } catch (error) {
    if (error instanceof ToolError) {
      return { isError: true, content: [{ type: "text", text: error.message }] };
    }
    throw error;
  }
}

async function runAsync(body: () => Promise<unknown>): Promise<CallToolResult> {
  try {
    return json(await body());
  } catch (error) {
    if (error instanceof ToolError) {
      return { isError: true, content: [{ type: "text", text: error.message }] };
    }
    throw error;
  }
}

const readOnly = {
  readOnlyHint: true,
  destructiveHint: false,
  idempotentHint: true,
  openWorldHint: false,
} as const;

export interface CreateServerOptions {
  /** Where rendered files are served (`/renders/...`); artifacts get `url` / `public_url` from these. */
  renderUrls?: RenderUrlBases;
  /** Who is recorded as saving a piece, from the connection (`agentName`). */
  savedBy?: string;
  /** Where the client signed in from, for telling which it is. */
  redirectUri?: string | null;
}

/**
 * Render URL bases from settings: IASP_URL (LAN; `off` disables) and IASP_PUBLIC_URL (tunnel; `off`
 * disables). Unset, they fall back to `fallback` (the host the request came to).
 */
export function renderUrlsFromEnv(env: NodeJS.ProcessEnv, fallback: RenderUrlBases = {}): RenderUrlBases {
  const lanRaw = env.IASP_URL?.trim();
  const lan = lanRaw?.toLowerCase() === "off" ? undefined : lanRaw || fallback.lan;
  const pub = env.IASP_PUBLIC_URL?.trim() || fallback.public;
  return {
    ...(lan ? { lan: lan.replace(/\/+$/, "") } : {}),
    ...(pub && pub.toLowerCase() !== "off" ? { public: pub.replace(/\/+$/, "") } : {}),
  };
}

export function createServer(db: DB, options: CreateServerOptions = {}): McpServer {
  const { sites } = publisherSites();
  const server = new McpServer({ name: "iasp-mcp", version: VERSION }, { instructions: INSTRUCTIONS + (sites.size ? PIECE_INSTRUCTIONS : "") });

  server.registerTool(
    "list_terms",
    {
      title: "List IASP terms and profile sets",
      description:
        "Browse or search the IASP authoring vocabulary synced from terminology-mcp's 'iasp' scheme, including the three profile concept sets ('core', 'delivery-order', 'note-variants') and each term's Pandoc class notations and rendering summary. Filter by axis ('delivery-role' or 'modifier'), modifier group ('argument-and-reasoning', 'exposition-and-support', 'reader-signals-and-stance', 'reader-navigation'), concept set ('core', 'delivery-order', 'note-variants'), or query text. (For cross-scheme SKOS graph lookup or term proposals, use terminology-mcp's tools.)",
      inputSchema: {
        axis: z.enum(["delivery-role", "modifier", "any"]).optional().describe("Filter to Axis A (delivery-role) or Axis B (modifier)"),
        group: z
          .string()
          .optional()
          .describe("Modifier group slug: argument-and-reasoning, exposition-and-support, reader-signals-and-stance, or reader-navigation"),
        set: z.string().optional().describe("Concept set slug: core, delivery-order, or note-variants"),
        query: z.string().optional().describe("Substring search across label, altLabels, notations, and scopeNote"),
        status: z.enum(["active", "provisional", "retired", "any"]).optional().describe("Default: active"),
        include_grouping: z.boolean().optional().describe("Include axis/group container concepts without Pandoc notations (default true)"),
      },
      annotations: readOnly,
    },
    ({ include_grouping, ...args }) => run(() => listTerms(db, { ...args, includeGrouping: include_grouping })),
  );

  server.registerTool(
    "compose_intent",
    {
      title: "Compose or inspect IASP intent",
      description:
        "Validate and explain a single IASP term/build modifier or a composed class expression (such as 'note.insight.major', 'sidebar.example', 'bridge.reflection.pre-pagebreak', 'layout-fullpage', or delivery + modifiers). Checks every token against the 'iasp' scheme and build modifiers, explains the layered authorial intent, warns on retired or unstyled note modifiers, and returns ready-to-paste Pandoc fenced-div and heading syntax plus how EPUB/HTML, XeLaTeX PDF, and Ghost render it.",
      inputSchema: {
        composition: z
          .string()
          .optional()
          .describe("Single term or dot/brace class expression, e.g. 'note.insight', 'sidebar.example', 'layout-fullpage', or '{.bridge .reflection .pre-pagebreak}'"),
        delivery: z.string().optional().describe("Axis A delivery role, e.g. 'note', 'sidebar', 'callout', 'bridge'"),
        modifiers: z.array(z.string()).optional().describe("Axis B modifiers or build hints, e.g. ['insight', 'major'] or ['example', 'nobadge']"),
      },
      annotations: readOnly,
    },
    (args) => run(() => composeIntent(db, args)),
  );

  server.registerTool(
    "get_authoring_guide",
    {
      title: "Get IASP authoring guide",
      description:
        "Topic-scoped reference guide for IASP authoring and build conventions. Start with 'overview' (short: the axes, syntax, and the most common mix-ups). Use 'choosing' when unsure which of several close terms fits a passage (fuller: how to choose a delivery role and modifier, with a worked example). Build topics: 'wrappers', 'note-variants', 'sidebars', 'includes', 'tables', 'pagination', 'stages', 'ai-disclosure', 'ghost'.",
      inputSchema: {
        topic: z.enum(GUIDE_TOPICS).optional().describe("Guide topic (default: overview)"),
      },
      annotations: readOnly,
    },
    ({ topic }) => run(() => getAuthoringGuide(db, topic ?? "overview")),
  );

  server.registerTool(
    "inspect_markdown",
    {
      title: "Inspect IASP Markdown",
      description:
        "Parse a Markdown string or file for IASP fenced divs (:::), heading attributes, .include directives, <!-- quote <id> --> markers, and {{meta:...}} placeholders. Returns a structured outline of blocks with their resolved delivery roles, modifiers, build hints, and include targets.",
      inputSchema: {
        markdown: z.string().optional().describe("Markdown text to inspect"),
        path: z.string().optional().describe("Path to a Markdown file (relative to workspace or absolute)"),
      },
      annotations: readOnly,
    },
    (args) => run(() => inspectMarkdown(db, args)),
  );

  server.registerTool(
    "validate_markdown",
    {
      title: "Validate IASP Markdown",
      description:
        "Check a Markdown string or file for common IASP authoring issues before building: (1) unbalanced or unclosed ':::' fences, (2) level-1 headings ('#') inside '.sidebar' / '.aside' blocks (which break XeLaTeX mdframed badges), (3) unknown or retired IASP classes, (4) nested shorthand fences that require brace syntax '{.class}', (5) missing '.include' target files, (6) first-person sentences ('I', 'me', 'my', 'myself') outside quotations, in the front-matter title and summary too, which under a person's byline need that person's approval, (7) mistyped spans, whose brackets readers would see, and (8) quotes: each <!-- quote <id> --> passage's words against quote-mcp's saved text (a block quote must match word for word; a run-in paragraph must contain the saved words), its citation's citekey and locator against the quote's, and block quotes with no marker. Per-marker results are in 'quotes.checks' (text: matches | differs | unchecked, with the text around the first difference); when quote-mcp is unreachable every marked quote is 'unchecked' with the reason.",
      inputSchema: {
        markdown: z.string().optional().describe("Markdown text to validate"),
        path: z.string().optional().describe("Path to a Markdown file (relative to workspace or absolute)"),
      },
      annotations: readOnly,
    },
    (args) => runAsync(() => validateMarkdownWithQuotes(db, args)),
  );

  server.registerTool(
    "render_document",
    {
      title: "Render IASP Markdown",
      description:
        "Render an IASP Markdown file, inline Markdown string, or the built-in 'demo' showcase to one or more formats ('md' for clean pure Markdown using blockquotes + glyph/label headers with no HTML <div> tags, 'ghost' for Ghost CMS Markdown cards with classed HTML <div> blocks, styled inline (for email and RSS) and by the Ghost site's IASP stylesheet, which wins on the site, 'html', 'pdf', 'pdf-print', 'epub', 'docx', 'rtf') using the bundled Pandoc Lua filters, XeLaTeX box environments, CSS stylesheets, and Markdown exporters. Each artifact has a 'url' to fetch it from (and 'public_url' through the tunnel, when configured), so content need not be returned inline. Cited keys missing from 'bibtex_content' / 'bibliography' are fetched from Zotero (holdings-mcp) or, for books not filed yet, the Calibre libraries (corpus-mcp); 'bibliography.sources' says where each entry came from and 'bibliography.warnings' flags missing, ambiguous, and unfiled keys. 'provenance.checks' compares each quote marker's passage with quote-mcp's saved text and citation, as validate_markdown does.",
      inputSchema: {
        source: z
          .string()
          .optional()
          .describe("Path to a Markdown file, 'demo' for the IASP showcase (demo/essay-on-attentive-reading.md), or 'interop' for the 6-server interoperability essay (demo/interoperability-essay.md)"),
        markdown: z.string().optional().describe("Inline Markdown source to render instead of a file"),
        title: z.string().optional().describe("Optional document title override"),
        formats: z
          .array(z.enum(RENDER_FORMATS))
          .optional()
          .describe("Output formats to build (default: ['md', 'html', 'ghost'])"),
        output_dir: z
          .string()
          .optional()
          .describe("Output directory. Relative paths are subdirectories of the server's render directory (IASP_RENDER_DIR, default build/renders) and may not escape it with '..'; absolute paths are used as given"),
        output_basename: z.string().optional().describe("Base filename without extension. An output that would overwrite the source file is written as '<name>-rendered.<ext>' instead, with a warning"),
        stage: z.enum(["final", "draft"]).optional().describe("Build stage: 'final' (default, hides .draft) or 'draft' (shows .draft, hides .final)"),
        bibliography: z
          .string()
          .optional()
          .describe("Optional path to a .bib bibliography file for --citeproc (applies to every format, including md and ghost; defaults to the frontmatter 'bibliography')"),
        bibtex_content: z
          .string()
          .optional()
          .describe("Inline BibTeX entries for --citeproc. Optional: cited keys these lack are fetched from Zotero / the Calibre libraries; entries given here always win"),
        csl: z
          .string()
          .optional()
          .describe(
            "Optional citation style: a bundled style by name ('chicago-notes-bibliography' for footnotes, 'chicago-shortened-notes-bibliography', 'chicago-author-date'), or a path to a .csl file. Default: Pandoc's built-in Chicago author-date",
          ),
        ai_disclosure: z.string().optional().describe("Deprecated: legacy disclosure text for inline Markdown, printed like a .ai.json sidecar (front-matter ai-disclosure.statement wins). Prefer front-matter `ai-disclosure` and `provenance`"),
        technical_note: z.string().optional().describe("Deprecated: legacy technical note for inline Markdown (front-matter ai-disclosure.technical-note wins)"),
        disclosure_variant: z.string().optional().describe("Deprecated: box style for the legacy disclosure text (default 'ai')"),
        optimize_pdf: z.boolean().optional().describe("Linearize PDF with qpdf when available (default true)"),
        validate_epub: z.boolean().optional().describe("Run epubcheck on generated EPUB when available (default false)"),
        return_content: z
          .boolean()
          .optional()
          .describe("Include rendered text content in the response for 'md', 'ghost', and 'html' (default false; fetch the artifact's 'url' instead)"),
        keep_title_h1: z
          .boolean()
          .optional()
          .describe("Ghost only: keep the body's leading '# Title' heading (default false; it is stripped because Ghost shows the post title separately)"),
      },
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    ({
      output_dir,
      output_basename,
      bibtex_content,
      ai_disclosure,
      technical_note,
      disclosure_variant,
      optimize_pdf,
      validate_epub,
      return_content,
      keep_title_h1,
      ...rest
    }) =>
      runAsync(() =>
        renderDocument({
          ...rest,
          outputDir: output_dir,
          outputBasename: output_basename,
          bibtexContent: bibtex_content,
          ...(ai_disclosure || technical_note
            ? {
                aiMetadata: {
                  ai_disclosure,
                  technical_note,
                  disclosure_variant,
                },
              }
            : {}),
          optimizePdf: optimize_pdf,
          validateEpub: validate_epub,
          returnContent: return_content,
          keepTitleH1: keep_title_h1,
          urls: options.renderUrls,
        }),
      ),
  );

  server.registerTool(
    "publish_to_ghost",
    {
      title: "Save an article to Ghost as a draft",
      description:
        "Render an IASP Markdown file or string with the 'ghost' format and save it as a Ghost draft (one Markdown card, as a manual paste would be) through the Admin API. This tool never publishes: a person reviews the draft at preview_url and publishes it in Ghost. Act on 'warnings', and pass on to the person what they need to decide. The slug is always made from the title, so the URL names the essay. To revise a draft, pass the 'id' from the earlier result as 'post_id' (without it, an essay with 'for' is found by its tag, else a draft with the same title by its slug); its body, title, excerpt, and (when given) tags are replaced, and its slug follows a new title unless a person set a custom one in Ghost. A published or scheduled post is refused: to correct one, a person unpublishes it in Ghost, you call again with the same 'for' (its URL is kept), and the person publishes it again. Title comes from 'title', else front-matter `title`, else the leading '# Title' heading; excerpt from 'excerpt', else front-matter `summary` / `description`; tags from 'tags', else front-matter `tags`. For a Concept Clusters catalogue essay or a puzzle's extended lesson, pass 'for' ({kind, id}): it adds the internal tag #cc-<kind>-<id> to the post's tags (the article's when given, which replace the post's; otherwise the existing ones), and when a person publishes the post, Concept Clusters links it as that catalogue's article or that puzzle's learningIntroduction.article by itself. Don't write that article field yourself. When the session has Concept Clusters' save_essay, use it instead for such an essay: it keeps the source in Concept Clusters and calls this tool itself.",
      inputSchema: {
        source: z.string().optional().describe("Path to a Markdown file (relative to the workspace or absolute), or 'demo' / 'interop'"),
        markdown: z.string().optional().describe("Inline Markdown source instead of a file"),
        title: z.string().optional().describe("Post title (default: front-matter title, then the leading H1)"),
        post_id: z.string().optional().describe("The 'id' from an earlier publish_to_ghost result, to revise that draft"),
        create_only: z
          .boolean()
          .optional()
          .describe("Make a new draft or none: when a post for the same 'for' or title exists, refuse and name it instead of revising it. Can't be given with post_id. For an application's first save of a source it keeps (default false)"),
        excerpt: z.string().optional().describe("Custom excerpt, at most 300 characters (default: front-matter summary or description)"),
        tags: z.array(z.string()).optional().describe("Tag names; replaces the post's tags ([] removes them all). Omit to use front-matter tags, or to leave an existing post's tags alone"),
        for: z
          .object({
            kind: z.enum(["catalogue", "puzzle"]).describe("'catalogue' for a catalogue essay, 'puzzle' for a puzzle's extended lesson"),
            id: z.string().min(1).describe("The catalogue or puzzle id in Concept Clusters"),
          })
          .optional()
          .describe("What the essay is for in Concept Clusters; it is linked there when a person publishes it in Ghost"),
        not_for: z
          .array(z.object({ kind: z.enum(["catalogue", "puzzle"]), id: z.string().min(1) }))
          .optional()
          .describe("What the essay was for before and isn't any more. Without this, a revised draft keeps those tags, and publishing it links it there too"),
        stage: z.enum(["final", "draft"]).optional().describe("IASP build stage (default 'final')"),
        bibliography: z.string().optional().describe("Optional .bib path for citations"),
        bibtex_content: z.string().optional().describe("Optional inline BibTeX; missing cited keys are fetched as render_document does"),
        credit: z
          .object({
            provenance: z.record(z.string(), z.unknown()).describe("provenance-mcp's provenance object: { contributors, collaboration?, reviewedBy? }"),
            placement: z.enum(["copyright", "titlepage", "inline", "none"]).optional().describe("Where the credit line goes (default 'titlepage': right after the title)"),
          })
          .optional()
          .describe("Who contributed, from whoever keeps the source (Concept Clusters' stamped record). Given, it is the whole AI disclosure: the source's own front-matter provenance and ai-disclosure are not read. Pass the same credit on every render of a post, or its body (and fingerprint) changes."),
        csl: z
          .string()
          .optional()
          .describe(
            "Optional citation style, by bundled name or .csl path (as for render_document). Default: the server's Ghost style (IASP_GHOST_CSL, normally 'chicago-notes-bibliography'), so citations become footnotes; 'chicago-author-date' for parenthetical citations",
          ),
      },
      // Destructive: a known draft's body is replaced. Published posts are refused.
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: true },
    },
    ({ bibtex_content, post_id, create_only, not_for, ...rest }) =>
      runAsync(async () => {
        // Read before rendering: the terminology sync can move the vocabulary while Ghost is awaited.
        const iasp = iaspEdition(db);
        return { ...(await publishToGhost({ ...rest, postId: post_id, createOnly: create_only, notFor: not_for, bibtexContent: bibtex_content })), iasp };
      }),
  );

  server.registerTool(
    "get_ghost_post",
    {
      title: "Read one Ghost post's state",
      description:
        "Read one Ghost post by id, for whoever keeps its source: its status ('draft', 'published', 'scheduled'), title, slug, url (the public URL once published), custom_excerpt, reading_time, tags, what it was written for by those tags (for), updated_at, and body_sha256, the fingerprint of its Markdown card, comparable with the rendered_sha256 publish_to_ghost returned (a different value means a person edited the body in Ghost). Outcome 'not in Ghost' when the post was deleted. Read-only.",
      inputSchema: {
        post_id: z.string().min(1).describe("The Ghost post id"),
      },
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true },
    },
    ({ post_id }) => runAsync(() => getGhostPost({ postId: post_id })),
  );

  server.registerTool(
    "rerender_ghost_post",
    {
      title: "Render a Ghost post again from its IASP source",
      description:
        "After the IASP renderer changes, render one Ghost post again from its IASP source and save the new body. The caller keeps the source (this server keeps none) and passes it with the rendered_sha256 that publish_to_ghost (or an earlier re-render) returned. By default it only reports (apply: false). Outcomes: 'unchanged'; 'would update' / 'updated'; 'edited in Ghost' (the body no longer matches rendered_sha256, so a person changed it; left alone); 'text would change' (a published post whose words or links would differ: refused, with the first difference; a change of content goes through unpublish, revise, publish); 'not in Ghost'. Only the body is written. The result's rendered_sha256 is the body's fingerprint afterwards: keep it for the next call. 'edited in Ghost' returns none: the edit belongs in the source, and the next save from it replaces the body.",
      inputSchema: {
        post_id: z.string().min(1).describe("The Ghost post id"),
        markdown: z.string().min(1).describe("The post's IASP Markdown source"),
        rendered_sha256: z.string().regex(/^[0-9a-f]{64}$/).describe("The fingerprint publish_to_ghost or the last re-render returned for this post"),
        apply: z.boolean().optional().describe("Save the new render (default false: report only)"),
        stage: z.enum(["final", "draft"]).optional().describe("IASP build stage (default 'final')"),
        bibliography: z.string().optional().describe("The bibliography path the source was rendered with, if any (as for publish_to_ghost)"),
        bibtex_content: z.string().optional().describe("Inline BibTeX the source was rendered with, if any"),
        credit: z
          .object({
            provenance: z.record(z.string(), z.unknown()).describe("provenance-mcp's provenance object: { contributors, collaboration?, reviewedBy? }"),
            placement: z.enum(["copyright", "titlepage", "inline", "none"]).optional().describe("Where the credit line goes (default 'titlepage': right after the title)"),
          })
          .optional()
          .describe("Who contributed, from whoever keeps the source (Concept Clusters' stamped record). Given, it is the whole AI disclosure: the source's own front-matter provenance and ai-disclosure are not read. The credit the post was saved with, unless it changed."),
        csl: z
          .string()
          .optional()
          .describe("The citation style the source was rendered with, if one was given (unset: the server's Ghost style, as for publish_to_ghost)"),
      },
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: true },
    },
    ({ post_id, markdown, rendered_sha256, apply, stage, bibliography, bibtex_content, csl, credit }) =>
      runAsync(async () => {
        const iasp = iaspEdition(db); // Before the render, as for publish_to_ghost.
        const result = await rerenderGhostPost({
          postId: post_id,
          markdown,
          expectedSha256: rendered_sha256,
          apply,
          stage,
          bibliography,
          bibtexContent: bibtex_content,
          csl,
          credit,
        });
        return { ...result, iasp };
      }),
  );

  server.registerTool(
    "wrap_by_directory",
    {
      title: "Wrap Markdown files by directory",
      description:
        "Inspect or apply directory-based IASP wrapper fences (e.g. chapters/ -> '::: {.chapter}', sidebars/ -> '::: {.aside .sidebar-block}', appendices/ -> '::: {.appendix}', articles/ -> '::: {.article}'). Defaults to dry-run preview (apply: false).",
      inputSchema: {
        path: z.string().min(1).describe("File or directory path to inspect or wrap"),
        apply: z.boolean().optional().describe("Write changes to disk (default false)"),
      },
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    (args) => run(() => wrapByDirectory(args)),
  );

  server.registerTool(
    "ai_disclosure",
    {
      title: "Manage an article's AI disclosure",
      description:
        "Read or update an article's front-matter `ai-disclosure` (placement: copyright | titlepage | inline | none; statement; technical-note) and preview the disclosure block renders print. What is printed, in order: ai-disclosure.statement; the deprecated .ai.json sidecar's text; the credit line provenance-mcp generates from front-matter `provenance` (contributors, collaboration, reviewedBy); otherwise nothing. 'migrate' copies a legacy .ai.json sidecar into front matter (turn counts are not carried over). The sidecar itself is read-only and no longer written.",
      inputSchema: {
        article: z.string().min(1).describe("Article Markdown path or slug (e.g. 'demo/essay-on-attentive-reading.md')"),
        action: z
          .enum(["get", "update", "migrate"])
          .optional()
          .describe("'get' (default), 'update' (write front-matter ai-disclosure), or 'migrate' (copy the .ai.json sidecar into front matter)"),
        placement: z
          .enum(["copyright", "titlepage", "inline", "none"])
          .optional()
          .describe("Where the block prints. In a single article, 'inline' and 'copyright' go before Works Cited / References (or at the end), 'titlepage' after the title; 'none' prints nothing (the default)"),
        statement: z
          .string()
          .optional()
          .describe("Disclosure printed verbatim, instead of the credit line generated from `provenance`. An empty string removes it"),
        ai_disclosure: z.string().optional().describe("Deprecated alias of 'statement'"),
        technical_note: z
          .string()
          .optional()
          .describe("Pipeline credit printed after the line, in the same block. An empty string removes it"),
        init_defaults: z.boolean().optional().describe("Set placement 'inline' and a default technical note when unset"),
      },
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    (args) => runAsync(() => manageAiDisclosure(args)),
  );

  server.registerTool(
    "status",
    {
      title: "IASP server status",
      description:
        "Return terminology-mcp sync cursor status for the 'iasp' scheme, term and concept-set counts, local Pandoc/XeLaTeX/qpdf/epubcheck availability, and which sites the tools for pieces reach.",
      inputSchema: {},
      annotations: readOnly,
    },
    () =>
      run(() => {
        const { sites, problems } = publisherSites();
        return { ...iaspStatus(db), publisher: { sites: [...sites.keys()], ...(problems.length ? { problems } : {}) } };
      }),
  );

  registerPieceTools(server, { sites, savedBy: options.savedBy ?? agentName("lan"), redirectUri: options.redirectUri ?? null }, runAsync);

  return server;
}
