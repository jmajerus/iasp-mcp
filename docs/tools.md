# MCP tools

`iasp-mcp`'s tools at `/mcp` (Streamable HTTP, stateless) and over stdio (`npm run iasp -- stdio`).

| Tool | Title | What it does |
|---|---|---|
| `list_terms` | List IASP terms and profile sets | Browse or search the `iasp` scheme synced from `terminology-mcp` by axis, modifier group, concept set (`core`, `delivery-order`, `note-variants`), status, or query; includes the profile concept sets summary and each term's Pandoc notations and rendering summary |
| `compose_intent` | Compose or inspect IASP intent | Validate and explain a single IASP term/build modifier or a composed class expression (`note.insight.major`, `sidebar.example`, `bridge.reflection.pre-pagebreak`, `layout-fullpage`) and return ready-to-paste Pandoc syntax and rendering details |
| `get_authoring_guide` | Get IASP authoring guide | Topic-scoped reference guide. `overview` is short: the two axes (term lists read from the vocabulary), syntax, and the most common mix-ups. `choosing` is fuller: how to choose a delivery role and a modifier, with a worked example, served from the bundled copy of iasp's [Authoring with IASP](https://github.com/jmajerus/iasp/blob/main/authoring.md). Build topics: `wrappers`, `note-variants`, `sidebars`, `includes`, `tables`, `pagination`, `stages`, `ai-disclosure`, `ghost`. |
| `inspect_markdown` | Inspect IASP Markdown | Parse a Markdown file or string into an outline of fenced divs, headings, `.include` targets, quote markers, external concepts, and `{{meta:...}}` placeholders |
| `validate_markdown` | Validate IASP Markdown | Check for unbalanced `:::` fences, level-1 headings inside sidebars, nested shorthand fences with attributes, missing `.include` files, unknown/retired classes, quoted words and citations against `quote-mcp`, first-person sentences outside quotations, and mistyped spans |
| `render_document` | Render IASP Markdown | Render a Markdown file, inline Markdown, `"demo"`, or `"interop"` to `md`, `ghost`, `html`, `pdf`, `pdf-print`, `epub`, `docx`, or `rtf`, with automatic SKOS & quote provenance binding |
| `publish_to_ghost` | Save an article to Ghost as a draft | Render an article with the `ghost` format and save it as a Ghost draft (one Markdown card) through the Admin API; a person publishes it. Revises a draft by `post_id`, by its `for` tag, or by its title; the slug comes from the title. `for` names the Concept Clusters catalogue or puzzle it is linked to on publication |
| `get_ghost_post` | Read one Ghost post's state | Status, title, slug, URL, excerpt, reading time, tags, and `body_sha256` (comparable with `rendered_sha256`) of one post, for whoever keeps its source. Read-only |
| `rerender_ghost_post` | Render a Ghost post again from its IASP source | After a renderer change, render one post again from the source its caller keeps; previews unless `apply: true`. Skips a post edited in Ghost, and changes a published post only when its words and links stay the same |
| `wrap_by_directory` | Wrap Markdown files by directory | Preview or apply directory-based IASP wrapper fences (`chapters/`, `sidebars/`, `appendices/`, `articles/`) |
| `ai_disclosure` | Manage an article's AI disclosure | Read or update front-matter `ai-disclosure` (placement, statement, technical-note), preview the block renders print, or `migrate` a legacy `.ai.json` sidecar into front matter |
| `list_pieces` | List a site's essays or posts | The pieces that iasp-publisher keeps for one `site`, with a text search |
| `get_piece` | Read an essay or post | One piece's source and version, an earlier version, or its history |
| `save_piece` | Save an essay or post | A new version, from the whole source or a list of changes. Never approves or publishes |
| `send_piece_for_review` | Send an essay or post for review | Checks a piece's current version and puts it before a person, who decides |
| `status` | IASP server status | Terminology sync cursor, term and concept-set counts, local toolchain status, and the sites the tools for pieces reach (exposed as `iasp_status` when prefixed by the Cloudflare MCP Portal) |

## The typical flow

1. **Choose or check intent**: `list_terms`, `get_term`, or `compose_intent` (e.g. `composition: "note.insight.major"` or `composition: "sidebar.example"`).
2. **Inspect and validate the draft**: `inspect_markdown` and `validate_markdown` on the Markdown file or string before running Pandoc.
3. **Render**: `render_document` to produce `md` (clean Markdown with blockquotes and glyph/label headers), `ghost` (Ghost CMS Markdown with classed HTML `<div>` cards, styled inline and by the site stylesheet; see `publish_to_ghost`), `html` (standalone HTML with embedded CSS and SKOS RDFa), `pdf` / `pdf-print` (XeLaTeX), `epub` (validated with `epubcheck`), `docx`, or `rtf`.
4. **Publish**: `publish_to_ghost` to save a finished article to the Ghost site as a draft for a person to review and publish. After a renderer change, `rerender_ghost_post` brings a saved post up to date from its source.

## Vocabulary & composition tools

### `list_terms`

Every argument is optional, and they combine.

| Argument | What it does |
|---|---|
| `axis` | `"delivery-role"` (Axis A), `"modifier"` (Axis B), or `"any"`. |
| `group` | Modifier group slug: `"argument-and-reasoning"`, `"exposition-and-support"`, `"reader-signals-and-stance"`, or `"reader-navigation"`. |
| `set` | Profile concept set slug: `"core"`, `"delivery-order"`, or `"note-variants"`. When `"delivery-order"` is selected, terms are returned in its listing order: a convention for listing the roles, not where they occur in a book. |
| `query` | Case-insensitive substring search across label, alternative labels, Pandoc class notations, and scope note. |
| `status` | `"active"` (default), `"provisional"`, `"retired"`, or `"any"`. |
| `include_grouping` | Include axis/group container concepts that have no Pandoc class notation of their own (`true` by default). |

The response includes `sets` (the `core`, `delivery-order`, and `note-variants` profile sets with their descriptions and member counts) and `terms`. For cross-scheme SKOS graph traversal or proposing new taxonomy terms, use `terminology-mcp`'s tools (`terminology_get_term`, `terminology_get_graph`, `terminology_propose_term`).

### `compose_intent`

Pass either `composition` (a single term/build modifier such as `"sidebar"` or `"layout-fullpage"`, or a multi-token expression such as `"note.insight.major"`, `"sidebar.example"`, `"{.bridge .reflection .pre-pagebreak}"`) or `delivery` + `modifiers`. Returns:
- `valid`: whether every token is a recognized IASP term or build modifier.
- `delivery_role`, `modifiers`, `build_modifiers`, `unknown_tokens`, and `warnings` (such as retired terms, labels like `orientation` that are not class names, or modifiers composed with `note` that are outside the styled `note-variants`).
- `intent_summary`: plain-English explanation of what each layer contributes.
- `syntax`: ready-to-paste `brace_fence`, `shorthand_fence`, and `heading_attribute` snippets.
- `rendering`: how EPUB/HTML, XeLaTeX PDF, and Ghost Markdown render the composition.

## Inspection & validation tools

### `inspect_markdown`

Takes `path` or inline `markdown`. Returns:
- `frontmatter`: parsed YAML front matter keys.
- `top_headings`: headings outside fenced blocks.
- `blocks`: recursive tree of fenced divs with line numbers, `delivery_role` (null when none is named, as in `::: {.example}`), `modifiers`, `build_modifiers`, `external_concepts` (`concepts="..."`), `unknown_classes`, and inner headings.
- `includes`: every `.include` directive with its target path, mode, and whether the target exists on disk.
- `quote_markers`: every `<!-- quote <id> ... -->` marker with its line number and any inline `concepts`, `citekey`, or `workKey`.
- `meta_placeholders`: all `{{meta:...}}` keys referenced in the document.

### `validate_markdown`

Takes `path` or inline `markdown` and checks nine authoring rules before Pandoc runs:
1. **Fence balance (`unclosed-fence`, `extra-closer`)**: Every opening `:::` fence must have a matching closing `:::` on its own line.
2. **Sidebar heading levels (`sidebar-h1`)**: Warns if a level-1 heading (`# Title`) is used inside `.sidebar` or `.aside` (which breaks XeLaTeX `mdframed` badge placement; use `##` or deeper).
3. **Nested shorthand with attributes (`nested-shorthand`)**: Warns when a shorthand fence with attributes is nested inside an outer div without curly braces `{.class}`.
4. **Vocabulary check (`unknown-class`, `retired-term`, `alt-label-class`, `preferred-class`, `unstyled-note-modifier`, `multiple-delivery-roles`)**: Checks every class token against the live `iasp` scheme from `terminology-mcp`, and warns when one block or heading names more than one delivery role, in any order. Only the class names the scheme lists count: a term's label used as a class is a warning that names the class to write (`alt-label-class`), and a class name that works but isn't the term's preferred one is a note (`preferred-class`).
5. **Include existence (`missing-include`)**: Verifies that every `.include` block specifies a `path` or `dir` that exists in the project folder or the document's own folder.
6. **Epigraph blockquotes (`epigraph-blockquote`)**: Warns when lines inside a `::: {.epigraph}` fence start with `> `. The epigraph is already a quotation, so the `>` nests a second blockquote in HTML, PDF, and EPUB. The Ghost and md exporters drop that one `>` level.
7. **Quotes (`quote-text-differs`, `quote-text-excerpt`, `quote-text-unchecked`, `quote-citekey-differs`, `quote-citekey-former`, `quote-citation-missing`, `quote-locator-differs`, `quote-marker-orphan`, `unmarked-block-quote`)**: Each `<!-- quote <id> -->` marker is looked up in `quote-mcp` (`get_quote`, `cite_quote`), and the passage after it is compared with the saved quote:
   - A **block quote** after the marker must equal the saved words, once citations (`[@...]`), footnote references (`[^x]`), `>` prefixes, and line wrapping are removed and whitespace is collapsed. Typography Pandoc's `smart` extension renders identically (straight and curly quotes, `--`/`–`, `---`/`—`, `...`/`…`), Markdown escapes, and `*emphasis*` marks are not counted as differences.
   - A block quote that is an unchanged **excerpt** of the saved words is a warning (`quote-text-excerpt`), not an error: either one contiguous run of the saved text, or runs separated by `…` / `...` / `[…]` / `[...]` that appear in the saved text in that order. An ellipsis the saved text itself contains is matched literally first. Anything else is `differs`, an error.
   - A **run-in quote** (the marker before an ordinary paragraph) must contain the saved words, minus trailing `.,;:`, unchanged. A span in quotation marks (three words or more) that is an unchanged excerpt of the saved words, contiguous or joined by ellipses as above, is a `quote-text-excerpt` warning instead.
   - Fence openers between the marker and the passage (`::: {.epigraph}`) are skipped. Markers on consecutive lines all mark the passage after the last of them, so a paragraph that quotes two saved quotes takes both markers, one per line; when it cites the same work twice, each quote is matched to the citation at its stored locator.
   - The passage's citation (on the passage, in its footnotes, or in the paragraph right after it, such as an epigraph's attribution line) must cite the quote's citekey (an error otherwise). A key the same work had before, such as the one Better BibTeX replaced when a corrected year renamed the key, is a warning (`quote-citekey-former`) that names the current key: `holdings-mcp`'s `get_work` is asked whether the cited and saved keys name one work. When `holdings-mcp` can't be asked (`HOLDINGS_BASE=off` or unreachable), the error stays and says so; a locator that disagrees with the stored one is a warning. These count as the same place: `p.`/`page`, `chap.`/`chapter`, `sec.`/`section`/`§`, `para.`/`paragraph`/`¶`, `pt.`/`part`, spacing, Pandoc's braces (`{sec. Introduction}`), a trailing `, emphasis added`; `chap. X` and `sec. X` (an outline place, which `quote-mcp` once labelled `chap.` and now labels `sec.`); a quoted title and `chap. <that title>`; `bk. N` / `book N` and `chap. BOOK N`; and a leading italic work title is ignored (`*Iliad* bk. XXIV`).
   - A block quote with no marker is a warning. A marker that names a `quote-mcp` note is reported as `note`, not compared.
   - When `quote-mcp` is off (`QUOTE_BASE=off`) or unreachable, each marked quote is `unchecked` with the reason, and a warning says so.

   Per-marker results are in `quotes.checks`: `{ id, line, kind: "block" | "run-in" | "none", text: "matches" | "excerpt" | "differs" | "unchecked" | "note", reason?, excerpt?: "contiguous" | "elided", pieces? (for elided), saved_at_difference?, draft_at_difference?, citekey: "matches" | "former" | "differs" | "missing" | "unchecked", locator: "matches" | "differs" | "absent" | "unchecked", cited?: { key, locator? }, saved?: { citekey?, locator? } }`. The `*_at_difference` snippets hold about 30 characters either side of the first difference. `quotes.unmarked_block_quotes` lists block quotes with no marker.
8. **First person (`first-person`)**: Warns once for each sentence that uses "I", "me", "my" or "myself" outside quotations. Under a person's byline those words speak for that person, so an agent never uses them for its own inference, and a sentence that keeps them needs that person's approval. The warning can't tell an approved sentence from one that isn't, so it repeats until there is a way to record approval. It skips quotations, block quotes, epigraphs, italic titles and utterances, questions after a label ("**Thoreau:** What is this law asking me to do?"), citations, code and the reference list, and numerals such as *Protocol I*. It also reads the front matter that readers see (`title`, `subtitle`, `summary`, `description` and `excerpt`), and names the field. Nothing is reported when front-matter `provenance.collaboration` is `human`.
9. **Mistyped spans (`mistyped-span`)**: Warns about markup that was meant as a span (`[text]{.class key="value"}`) but isn't one: attributes that can't be read (`{voice: conveyed}`, `{draft}`, an unquoted value with a space), a space between `]` and `{`, parentheses in place of braces, or a `[` in another paragraph. Pandoc and the renders treat it as ordinary text, so readers see the brackets (or a broken link), and text meant to be hidden with `.draft` shows. The `md` and `ghost` renders give the same warning, for included files too.

## Rendering & workflow tools

### `render_document`

| Argument | What it does |
|---|---|
| `source` | Path to a Markdown file, `"demo"` (`demo/essay-on-attentive-reading.md`), or `"interop"` (`demo/interoperability-essay.md`). |
| `markdown` | Inline Markdown string to render instead of a file on disk. |
| `formats` | Array of `"md"`, `"ghost"`, `"html"`, `"pdf"`, `"pdf-print"`, `"epub"`, `"docx"`, `"rtf"` (default `["md", "html", "ghost"]`). |
| `output_dir` | Where to write the renders. Defaults to the render directory (`IASP_RENDER_DIR`, `build/renders` locally and `/var/lib/iasp-mcp/renders` on the server). A relative path is a subdirectory of it and is refused if it climbs out with `..`; an absolute path is used as given. |
| `output_basename` | Base filename without extension (defaults to the source file's name). An output that would land on the source file itself (`md` rendered into the source's folder) is written as `<name>-rendered.md` instead, with a warning, so the source is never overwritten. |
| `stage` | `"final"` (default; renders `.final`, strips `.draft`) or `"draft"` (renders `.draft`, strips `.final`). |
| `bibliography` | Path to a bibliography (`.bib`, CSL `.json`, or any format Pandoc reads) for `--citeproc`. Defaults to the frontmatter `bibliography`. Applies to every format: `md` and `ghost` resolve `[@key, loc]` citations in place and fill the `## References` (or `Bibliography` / `Works Cited`) section; a note-style `csl` turns citations into `[^iasp-cite-N]` footnotes. If citations are present but no bibliography is available, `md` and `ghost` leave them as written and return a warning. |
| `bibtex_content` | Inline BibTeX entries for `--citeproc`. Optional: see [Bibliography from the library](#bibliography-from-the-library). |
| `csl` | Optional citation style: the name of a bundled style (`chicago-notes-bibliography`, `chicago-shortened-notes-bibliography`, `chicago-author-date`; see `assets/csl`), or a `.csl` file path (relative to the server's checkout, or absolute). Unset, Pandoc's built-in Chicago author-date style is used, except for Ghost essays (see [Citations in Ghost essays](#citations-in-ghost-essays)). |
| `ai_disclosure`, `technical_note`, `disclosure_variant` | Deprecated: legacy disclosure text for inline Markdown, treated like a `.ai.json` sidecar. Prefer front-matter `ai-disclosure` and `provenance` (see [AI disclosure](#ai-disclosure)). |
| `optimize_pdf` | Linearize generated PDFs with `qpdf --linearize` when available (`true` by default). |
| `validate_epub` | Validate generated EPUBs with `epubcheck` (`false` by default; `true` in `npm run demo`). |
| `return_content` | Include the rendered text in the tool response for `"md"`, `"ghost"`, and `"html"` (default `false`; fetch the artifact's `url` instead). |
| `keep_title_h1` | `ghost` only: keep the body's leading `# Title` heading. By default it is stripped, because Ghost shows the post title from its own title field. |

The response includes:

- `artifacts`: format, output path, byte size, warnings, linearization/epubcheck flags, and `url` / `public_url` (see [Renders by URL](#renders-by-url)).
- `provenance`: the resolved `quotes` and external `concepts` manifest bound into the output, plus `checks`, `unmarked_block_quotes`, `unavailable`, and `issues` from the same quote check `validate_markdown` runs.
- `bibliography`: where each cited key's entry came from, and what could not be found.
- `ai_disclosure`: the `placement`, which `source` the printed line came from (`statement`, `legacy`, `credit`, or `none`), the `printed` paragraphs, `warnings`, and, when provenance-mcp was asked, its `credit` answer, including the `match_table` versions it matched against.

#### AI disclosure

Front-matter `provenance` records who contributed; front-matter `ai-disclosure` says what to print and where:

```yaml
provenance:
  contributors:
    - "Jane Author"
    - { name: "Claude", model: "anthropic/claude-opus-5-5" }
ai-disclosure:
  placement: inline             # copyright | titlepage | inline | none (default)
  statement: "..."              # optional; printed verbatim
  technical-note: "..."         # optional; printed after the line, in the same block
```

What is printed, in order: `ai-disclosure.statement`; a legacy `.ai.json` sidecar's text (deprecated, read-only); the credit line provenance-mcp generates from `provenance` (`POST /api/credit` at `PROVENANCE_BASE`, with `mixedDefault: humanPrimary` and the document's `author` list); otherwise nothing. iasp-mcp never builds a credit line itself, so when provenance-mcp is off or unreachable there is none. A bare-string `ai-disclosure: "..."` is a statement with placement `none`.

**A caller's credit.** `publish_to_ghost` and `rerender_ghost_post` take `credit: { provenance, placement?, byline? }` from a caller that keeps its own provenance record (Concept Clusters stamps its essays' contributors as they are saved). It replaces the source's front-matter `provenance` and `ai-disclosure`, which aren't read: the line printed is the one provenance-mcp generates from the given `provenance` (with no `author` list), placed by `placement` (default `titlepage`; `none` prints nothing). `byline` is the place of a line that credits no AI, by default the same: `none` suits a site that shows its author itself, and an AI's credit is still printed. Pass the same credit on every render of a post, or a re-render's body differs.

The block is a `note.ai` box in every format, headed "AI disclosure". A credit that names only people discloses no AI, so it is a plain line without a box, unless the source has a statement or technical note of its own. `inline` and `copyright` put it before the first level-2+ Works Cited / References / Bibliography heading (or at the end of the body); `titlepage` puts it right after the leading `# Title`. Pandoc formats place it with `assets/lua/ai_disclosure.lua`. No machine-readable form (HTML meta, JSON-LD, EPUB OPF, PDF XMP) is written yet.

The front matter is read with a YAML parser rather than Pandoc's metadata, because Pandoc parses metadata strings as Markdown and the names provenance-mcp matches must arrive as written. The name `provenance` in the `render_document` result is the quote and concept manifest, a separate thing.

#### Bibliography from the library

Cited keys that neither `bibtex_content` nor `bibliography` (or the frontmatter `bibliography`) supplies are fetched. Entries the author passed always win: only the missing keys are asked for.

1. `holdings-mcp` (`HOLDINGS_BASE`, `GET /api/bibliography?citekeys=a,b`) returns CSL JSON for works filed in Zotero, and names Calibre books not in Zotero yet (`unfiled`).
2. For each unfiled book, `corpus-mcp` (`CORPUS_BASE`, `GET /api/csl?book=<book id or Calibre UUID>`) returns its CSL JSON. The item is cited by the key the document uses, whatever id corpus-mcp gave it.

The fetched items go to `--citeproc` as CSL JSON next to any BibTeX given, for every format. `bibliography` in the response holds:

- `sources`: `{ "<citekey>": "author" | "zotero" | "corpus" }`.
- `missing`: keys in bracketed citations that no source had.
- `ambiguous`: keys `holdings-mcp` matched to more than one work, with their candidates.
- `unfiled`: keys resolved from a Calibre book that is not filed in Zotero yet.
- `warnings`: one line for each of the above, plus `corpus-mcp`'s own warnings and any lookup that failed. A failed lookup never fails the render.

#### Renders by URL

Every file under the render directory is served at `GET /renders/<path under the render directory>`:

- On the LAN, directly.
- Through the tunnel, only with a verified Cloudflare Access token.

Paths that climb out of the directory, follow a symlink out of it, or name a hidden file (render temp files) get a 404. Rendered HTML is served with `Content-Security-Policy: sandbox`.

Each artifact written inside the render directory gets:

- `url`: the LAN address. The base is `IASP_URL`, else the host a LAN MCP request came to, else `http://iasp-mcp.localdomain:<port>`. Over stdio there is no `url` unless `IASP_URL` is set, since a local checkout renders into its own `build/renders`.
- `public_url`: the tunnel address. The base is `IASP_PUBLIC_URL`, else `https://<host>` when the MCP request itself came through the tunnel (and its Host is the public name, not a rewritten `.localdomain` one).

An absolute `output_dir` outside the render directory gets no URL.

### `list_pieces`, `get_piece`, `save_piece`, `send_piece_for_review`

Essays and blog posts are kept by [iasp-publisher](https://github.com/jmajerus/iasp-publisher), with every version. These tools pass each call to the instance for the `site` named; iasp-mcp stores nothing. They are offered once [`PUBLISHER_SITES` and `PUBLISHER_KEYS`](operations.md#settings) are set.

`site` is required in all four, and every answer names it. `name` is the piece's permanent name, such as `why-tides-turn`.

| Tool | Other inputs |
|---|---|
| `list_pieces` | `query` (text in names and sources), `for` (`{kind, id}`: the piece for one catalogue or puzzle), `limit` (default 50, at most 200), `offset` |
| `get_piece` | `version` (default: the current one), `include_history` |
| `save_piece` | `base_version` (the version the text started from; `null` for a new piece); `source` or `changes`, a list of `{old_text, new_text}`; and the settings `for`, `stage`, `csl` and `bibtex_content`. A setting left out stays as it is, and `null` takes it out. With settings alone, the source stays |
| `send_piece_for_review` | `version`: the one to send, which has to be the current one |

| `result` of a save | Meaning |
|---|---|
| `saved` | There is a new `version`; the next save starts from it |
| `unchanged` | Nothing differs from the current version, so no new one was made |
| `stale` | Someone saved since `base_version`. Nothing was stored; `current` has the newest version, its source and its settings |
| `bad-changes` | Nothing was stored; `problems` says which changes don't fit |

| `result` of a send | Meaning |
|---|---|
| `sent` | It waits for a person, at `review_page`. `preview_url` is its Ghost draft, on a site that makes them. `issues` and `warnings` are what the checks still say |
| `in-review`, `approved` | This version was sent or approved already. Nothing was done |
| `stale` | It isn't the current version, which is `current_version` |
| `changes-requested` | A person asked for changes in this version. A new one has to be saved first |
| `errors` | The checks found errors, which are in `issues` with their lines: for example, words that differ from the saved quote. A person can still send the piece |
| `not-sent` | `reason` says why: for example, someone edited the draft in Ghost, or Ghost has another post for the same thing |

A person sees what waits in the publishing app, and approves it or says what should change. An agent reads the answer in `get_piece`, under `review`: `state`, `approved_version` and `changes_requested`.

A save or a send is recorded as an agent's, by where it connected from: `agent through claude.ai`, or `agent on the local network`. An agent can't choose the name, nor set who is credited. The site credits the agent itself, with provenance-mcp, for a new piece or a substantial change. For that, `save_piece` passes on what the connection shows of the agent's program: the name, title, version and model it gives, its user agent, the names of its metadata fields, Codex's model and reasoning level, and the host it signed in from. It passes on nothing about the user. A Cloudflare MCP portal hides the agent, so a save through one is credited to an unnamed AI until a person names it. Only a person, signed in to the publishing app, can approve or publish.

### `publish_to_ghost`

Renders an article with the `ghost` format and saves it as a Ghost draft through the Admin API. It never publishes: a person reviews the draft and publishes it in Ghost. The post's body is a single Markdown card holding the render, which Ghost displays the same way as the render pasted into a Markdown card by hand.

| Post field | Taken from (first that is set) |
|---|---|
| Title | `title`, front-matter `title`, the leading `# Title` heading (which the render leaves out of the body) |
| Slug | made by Ghost from the title, so the URL names the essay in any script (a front-matter `slug` is ignored) |
| Excerpt | `excerpt`, front-matter `summary`, `description` (at most 300 characters) |
| Tags | `tags` (`[]` removes them all), front-matter `tags` (a list or a comma-separated string) |

To revise a draft, pass the `id` from the earlier result as `post_id`. Without it, an essay with `for` is found by its `#cc-…` tag (so a later conversation can revise it, even under a new title); otherwise a draft whose title makes the same slug is revised, and failing both a new draft is created. A revised draft has its body and title replaced, and its excerpt and tags when the article gives them (an excerpt or tags set only in Ghost's editor are left alone). Its slug follows a new title, as in Ghost's editor, unless a person gave it a custom slug in Ghost or it has ever been published: a published essay keeps its URL.

**Only a new post.** With `create_only: true`, an existing post for the same `for` or title is never revised: the call is refused, and names it. An application uses this the first time it sends a source it keeps, so that it can't replace a post made from someone else's. Afterwards it passes `post_id`.

**Correcting a published essay.** A published or scheduled post is refused. To correct one, a person unpublishes it in Ghost (the webhook removes its Concept Clusters link), the agent calls again with the same `for` (the tag finds the essay; its URL is kept), and the person reviews and publishes it again (the link comes back).

**Essays for Concept Clusters.** Pass `for` (`{kind: "catalogue" | "puzzle", id}`) for a catalogue essay or a puzzle's extended lesson. It adds the Ghost internal tag `#cc-catalogue-<id>` or `#cc-puzzle-<id>` (invisible to readers) to whatever tags the post gets by the usual rule: the article's tags when it gives them (which replace the post's), otherwise the existing post's tags, kept. When a person publishes the post, Concept Clusters' Ghost webhook links it as that catalogue's `article` or that puzzle's `learningIntroduction.article` (URL, title, excerpt, reading time). Unpublishing removes the link. The agent doesn't set that field itself. When the agent has Concept Clusters' `save_essay`, it uses that instead: Concept Clusters keeps the essay's IASP source and calls this tool itself, so the essay can be rendered again later (`rerender_ghost_post`).

**An essay that is for something else now.** A revised draft keeps the tags of other targets, since one essay can be for several and a person may have added them. When an essay moves from one catalogue or puzzle to another, or is no longer for any, pass what it was for in `not_for` (a list of `{kind, id}`): those tags come off. Otherwise publishing it links it there as well.

**Site stylesheet.** The render's IASP blocks carry classes (`iasp-box` with `data-iasp-style`, `iasp-epigraph`, `iasp-interlude`) and the same look inline, so they keep it where the site stylesheet never loads: email newsletters, RSS readers, and the Ghost editor. On the site, one stylesheet, `/content/files/iasp/ghost.css`, sets every one of those properties with `!important`, so it always wins. `npm run deploy` copies it there (see [operations](operations.md#settings)), and a deploy that changes the look restyles every essay on the site without saving any post again. Off the site, a post keeps the look it was rendered with until it is rendered again (`rerender_ghost_post`). The site header loads it through a snippet a person adds once in Ghost's Settings > Code injection > Site header (API keys can't write site settings). Ghost serves that folder with a one-year cache, so the snippet asks for the file with the current hour appended: a new sheet reaches every reader within the hour. Without JavaScript a plain link loads it, possibly an older copy:

```html
<script>document.write('<link rel="stylesheet" href="/content/files/iasp/ghost.css?h='+Math.floor(Date.now()/36e5)+'">')</script><noscript><link rel="stylesheet" href="/content/files/iasp/ghost.css"></noscript>
```

**What to tell the person.** `warnings` lists the first-person sentences in the draft's title, excerpt and article, with their lines in the source, and any mistyped spans, even when `validate_markdown` was never run. It never stops the draft being saved. The agent rewords its own inferences and saves again, then shows the person the rest. The first-person check follows `credit` when one is passed (nothing is reported when its `collaboration` is `human`), otherwise the front matter. It reads the title and excerpt that the draft was saved with, whether they were passed or came from the front matter. When a revision has no excerpt, it reads the one already in Ghost, which the save keeps. It doesn't read included files.

Each call reads the site header and reports `stylesheet`: `linked`, `not linked` (with a warning that gives the snippet), or `unchecked` and why. It never stops the draft being saved.

#### Citations in Ghost essays

Ghost essays cite in footnotes. When `csl` is not given, `publish_to_ghost` and `rerender_ghost_post` render with the bundled `chicago-notes-bibliography` style (Chicago 18th edition, notes and bibliography): each `[@key, p. 44]` becomes a superscript footnote mark placed after the punctuation that follows it, the first note for a work is a full reference and later ones a short form ("Arendt, *On Violence*, 53."), and the `## References` section holds the bibliography. `IASP_GHOST_CSL` on the server changes that default (`chicago-shortened-notes-bibliography` for short notes throughout, a `.csl` path, or `none` for Pandoc's built-in author-date style), and a caller's `csl` always wins (`chicago-author-date` for parenthetical citations). A footnote can carry the author's own words along with the reference: text before a key and after its page go into the note (`[see @foucault1977discipline, p. 187, on the panopticon]` gives "See Michel Foucault, *Discipline and Punish* … 187, on the panopticon."), and so does a part with no key of its own (`[see @foucault1977discipline, 202; the argument is contested]`). A citation inside one of the author's own footnotes is written into that footnote as running text instead of making a new one ("Compare Michel Foucault, *Discipline and Punish* … 205, on the panopticon.", without the parentheses Pandoc puts there; an author-date style keeps them). A post saved without `csl` before this default existed renders with footnotes the next time it is rendered: a draft changes, and a published post is refused by `rerender_ghost_post` as `text would change`, since its words would differ.

The result has `preview_url` (the draft, for review), `url_when_published` and `editor_url`, `stylesheet`, `rendered_sha256` (the fingerprint of the body sent, for whoever keeps the source; see `rerender_ghost_post`), `iasp` (which IASP rendered it: `vocabulary` is the IASP vocabulary's place in terminology-mcp's change log, `{log, through}`, and `renderer` is this server's deployed commit; whoever keeps the source records it, so a later renderer knows what dialect the source was written in), plus `for` with the tag when one was given.

Needs `GHOST_ADMIN_URL` and `GHOST_ADMIN_API_KEY`, and `GHOST_API_URL` when a login covers the site's admin address (see [operations](operations.md#settings)).

### `get_ghost_post`

Reads one Ghost post by `post_id`, for whoever keeps its source (Concept Clusters' Sync from Ghost uses it when a publish webhook was missed): `status`, `title`, `slug`, `url` (public once published), `custom_excerpt`, `reading_time`, `tags`, `for` (the targets its `#cc-…` tags name), `updated_at`, and `body_sha256`, the fingerprint of its Markdown card. A `body_sha256` that differs from the `rendered_sha256` last returned means a person edited the body in Ghost; it is `null` when the body isn't one Markdown card. A deleted post gives `outcome: "not in Ghost"`. Read-only.

### `rerender_ghost_post`

Renders one Ghost post again from its IASP source, for a renderer change the site stylesheet can't carry (new markup, a different element), or to bring a post's inline look (what email and RSS readers see) up to date after a style change. On the site, a change of colours or spacing needs only a deploy, which updates the stylesheet. This server keeps no source: the caller does (Concept Clusters for its essays) and passes it in.

| Input | Meaning |
|---|---|
| `post_id` | The Ghost post |
| `markdown` | Its IASP source |
| `rendered_sha256` | The fingerprint `publish_to_ghost` or the last re-render returned |
| `apply` | `true` saves the new render; default `false` reports what would change |
| `stage`, `bibliography`, `bibtex_content`, `csl` | The render options the source was saved with (`csl` unset: the Ghost default, see [Citations in Ghost essays](#citations-in-ghost-essays)) |
| `credit` | The credit the post was saved with (see [AI disclosure](#ai-disclosure)) |

| Outcome | Meaning |
|---|---|
| `unchanged` | The render comes out the same; nothing to save |
| `would update` / `updated` | The new render differs and may be saved (preview / saved) |
| `edited in Ghost` | The body no longer matches `rendered_sha256`, so a person changed it in Ghost; it is left alone. No `rendered_sha256` is returned: the edit belongs in the source, and the next save from it replaces the body |
| `text would change` | A published or scheduled post whose words or links would change, with the first `difference`. Refused: a re-render changes how a published essay looks, never what it says. A change of content goes through unpublish, revise, publish |
| `not in Ghost` | The post was deleted in Ghost |

The result's `rendered_sha256` is the body's fingerprint afterwards; keep it for the next call. `iasp` names the IASP that rendered it, as for `publish_to_ghost`. Words and links are compared as a reader sees them: the words and numbers, and the URLs linked to (however the link is written: quoted or unquoted attributes, Markdown links, autolinks). Markup, attributes, punctuation, comments, and `aria-hidden` decoration don't count; a changed badge label does. Only the body is saved: title, excerpt, tags, slug, and status are never touched. Saving a published post fires Ghost's `post.published.edited` webhook.

