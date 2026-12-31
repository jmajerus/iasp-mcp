# Rendering IASP in iasp-mcp

This page covers what iasp-mcp does with IASP markup: how each delivery role and note variant renders, and the extra classes and directives it accepts (`.include`, stages, layout hints).

What the terms mean, how to write and combine them, and how to choose between close terms are covered in the [iasp](https://github.com/jmajerus/iasp) repository: [Authoring with IASP](https://github.com/jmajerus/iasp/blob/main/authoring.md) and [IASP Core](https://github.com/jmajerus/iasp/blob/main/core.md). Every term and its definition is listed at [id.linkcite.org/iasp](https://id.linkcite.org/iasp), and by the `list_terms` tool.

iasp-mcp accepts both the brace form (`::: {.note .insight}`) and the dotted shorthand (`::: note.insight`), which it splits into separate classes.

Only the class names the vocabulary lists for a term count as that term. A term's label, such as `orientation` for `navigation`, is not a class name: `validate_markdown` says which class to write instead, and the block renders without it. Where a term has more than one class name, the one matching its slug is preferred (`front-matter`, `back-matter`, `endnotes`, `sidebar`, `insight-major`); the others mean the same.

## Delivery roles

Listed in `delivery-order` listing order (a convention for listing the roles, not where they occur in a book), followed by build extensions:

| Notation | Role | Rendering summary |
|---|---|---|
| `front-matter`, `frontmatter` | Framing material (preface, introduction, TOC) | `epub:type="frontmatter"`; suppressed in standalone article builds |
| `series` | Optional super-division above parts | Structural wrapper |
| `part` | Major thematic division | `epub:type="part"`, `role="doc-part"`, LaTeX `parttitlepage` |
| `chapter` | Primary unit of argument | `epub:type="chapter"`, `role="doc-chapter"` |
| `section` | Subdivision within a chapter | `epub:type="section"` |
| `interlude` | Intentional pause or tonal shift | Structural wrapper; Ghost: a centred ⁂ break above an indented italic passage; clean Markdown: between `* * *` scene breaks |
| `bridge` | Transitional connective text | `epub:type="bridge"`, `role="complementary"`, LaTeX `bridgeheadblock`, lavender box |
| `sidebar`, `aside` | Optional digression or parallel track | `epub:type="aside"`, `role="complementary"`, LaTeX `sidebar` (add `.sidebar-block` for full-width badge box) |
| `sidebar-inline` | Compact sidebar sitting inside prose | `epub:type="sidebar-inline"`, LaTeX `sidebartight`, inline `🗒` glyph |
| `callout` | Short aside with light left border | `epub:type="callout"`, LaTeX `calloutbox` |
| `note` | Ancillary content tied to a point | `epub:type="note"`, LaTeX `noteboxplain` or one of 22 `note.<variant>` styles |
| `footnote` | Localized ancillary content | `epub:type="footnote"`, `role="doc-footnote"` |
| `endnotes`, `footnotes` | Deferred ancillary content | `epub:type="footnotes"`, `role="doc-endnotes"` |
| `epigraph` | Quotation at the head of a part/chapter/section | `epub:type="epigraph"`, `role="doc-epigraph"`, LaTeX `epigraph`; Ghost: a narrower, right-aligned italic block (not a blockquote, which a Ghost theme styles as a body quote); clean Markdown: blockquote |
| `epigraph-inline` | Tighter epigraph within running text | `epub:type="epigraph-inline"`, LaTeX `epigraphtight`; Ghost: as `epigraph`; clean Markdown: blockquote |
| `appendix` | Material outside the main narrative flow | `epub:type="appendix"`, `role="doc-appendix"`, switches LaTeX to `\appendix` |
| `back-matter`, `backmatter` | Material closing the work (bibliography, index, colophon) | `epub:type="backmatter"`; suppressed in standalone article builds |

A block takes one delivery role. When a block names two, `validate_markdown` warns and the first is taken as its role; `{.note .bridge}` renders as a bridge block in either order. Nest the blocks when a passage needs both.

Any Axis B modifier may stand alone, with the delivery role left unstated. Two have a box of their own when they do:
- `::: {.example}` (`::: example`) — Blue-accented illustration box (`examplebox`, `role="doc-example"`).
- `::: {.definition}` (`::: definition`) — Green-accented term definition box (`definitionbox`).

## Styled Note Variants (`note.<variant>`)

The `note-variants` profile set in `terminology-mcp` defines the modifiers that have dedicated box environments in XeLaTeX (`assets/latex/box-note.tex`), CSS custom properties in HTML/EPUB (`assets/styles/`), and badge/glyph headers in Ghost and clean Markdown:

| Composition | Glyph / Header | Purpose |
|---|---|---|
| `note.idea` | Inline 💡 | Generative thought or suggestion offered in passing |
| `note.insight` | Ornamental ⁂ row | Moment of realization or reframing |
| `note.insight.major`, `note.insight-major` | Badge strip ⁂ | One term, `insight-major`: an insight the whole work turns on |
| `note.warning` | Badge ※ / ⚠ | Risk, harm, or moral alert |
| `note.misuse` | Red badge ✕ | Flags common misreadings or warns against weaponizing a framework |
| `note.contrast` | Inline ⇆ | Short compare/contrast clarification between frameworks |
| `note.transition` | Inline ⇥ | Handoff moment, scene shift, or narrative pivot |
| `note.breadcrumb` | Badge ↗ / › | Pointer back to where an idea was introduced or forward to where it continues |
| `note.navigation` | Teal badge ⇢ | Reader navigation: where the reader is and where they're going |
| `note.usage` | Steel-blue badge ⚙ | Practical guidance on how to apply a framework or idea |
| `note.integration` | Teal badge ∞ | Guidance on synthesizing or integrating across frameworks |
| `note.synthesis` | Green badge ⊕ | Integrates multiple strands into a single takeaway |
| `note.responsibility` | Amber badge ⚖ | Responsibility or accountability framing |
| `note.reflexive` | Slate badge ⟲ | Self-scrutiny: turning the analysis on the author or reader |
| `note.disclosure` | Violet badge ◊ | Transparency notes: assumptions, limits, or disclosures |
| `note.ai` | Blue badge ◇ | AI collaboration and technical pipeline disclosure |
| `note.diagnostic` | Blue badge 🔍 | Pattern-recognition checklists and diagnostic callouts |
| `note.methodology` | Indigo badge ⊢ | Explains how the analysis is conducted |
| `note.context` | Warm slate badge ◉ | Contextual framing that sets the scene or background |
| `note.scope` | Warm copper badge ◎ | Delimits boundaries, applicability, or evidentiary thresholds |
| `note.checklist` | Teal badge ☐ | Indicative checklists, verification criteria, or evidence markers |
| `note.prelude` | Ornament ◆ / ◈ | Opening note that prepares the reader for what follows |
| `note.closing` | Muted badge ∎ | Closing reflection or endcap |

Any other Axis B modifier composed with `note` (for example, `::: {.note .thesis}`) is valid IASP and renders using the plain note box (`noteboxplain`); add `.badge` if you want it to display a badge header.

## Include directives (`.include`)

Pull external Markdown fragments at build time:

```markdown
::: {.include path="demo/fragments/lexical-precision-sidebar.md"}
:::

::: {.include dir="subchapters/w-series" separator="none" glyph="✶"}
:::

::: {.include dir="patterns" list="names" list-style="ordered"}
:::

::: {.include path="scripts/example.py" mode="code" lang="python"}
:::
```

- Always use brace syntax `::: {.include ...}` when nested inside an outer wrapper (such as `::: {.article}` or `::: {.chapter}`).
- Adding `.nobadge` or `.noglyph` to the `.include` div transfers that modifier to the included sidebar or note block.
- Write paths from the project root, which is the only place the Pandoc formats look a relative path up from. (`md`, `ghost` and validation also try the including file's own folder.) The file must be in the project folder or in the folder of the document being rendered, after `..` and symbolic links are resolved, and not be hidden there (in a file or folder whose name starts with `.`); anything else is treated as a missing file. Inline Markdown has no folder of its own, so only the project folder counts.
- The Pandoc formats need the standard `realpath` and `xargs` commands to check this (on Windows, symbolic links are not resolved).

## Images and other files

The other files a document names follow the same rule as includes: images, the `src` and `poster` of raw HTML tags, and the front matter's `bibliography`, `csl`, `citation-abbreviations`, and `cover-image`. Image paths start from the project root.

- An image that can't be read is replaced by its description in EPUB, DOCX, RTF, and PDF, and stays a link in HTML. The render gives a warning.
- Web images, audio, and video are fetched and put into the output, from public addresses only. To use a server on your own network, name it in `IASP_MEDIA_HOSTS`. In HTML, other web resources, such as scripts and frames, stay links.
- In a PDF, raw TeX can read files in the project folder by relative path (`\input{tables/one.tex}`). TeX that names another file stops the render.

## Stage visibility (`.draft` and `.final`)

Tag any fenced div, heading, or inline span with `.draft` or `.final`:

- When `stage` is `"final"` (the default), `.draft` elements are omitted and `.final` elements are rendered.
- When `stage` is `"draft"`, `.draft` elements are rendered and `.final` elements are omitted.
- Leaving out a heading leaves the text under it. Mark that text too, or wrap the heading and its text in one block.
- A `.draft` block that never closes hides everything after it in Ghost and clean Markdown, and the render returns a warning.

## Inline spans

Pandoc's bracketed spans (`[text]{.class key="value"}`) mark words inside a paragraph:

| Format | What becomes of the span |
|---|---|
| HTML, EPUB | A `<span>` with everything it carries; attributes HTML doesn't define become `data-…` |
| Ghost | A `<span>` with its id, classes, `title`, `lang`, `dir` and `style`. Other attributes are dropped, as they are from blocks, and a span with nothing left is just its text |
| Clean Markdown (`md`) | Its text |

## Math

Write formulas and statistics as TeX (`$d = 1.23$`, or `$$…$$` for a displayed one). Ghost and plain Markdown have no math of their own and would print the dollar signs, so those renders convert it with Pandoc:

| Format | What becomes of the formula |
|---|---|
| Ghost | Italics, `<sub>` and `<sup>` where they are enough (`$d = 1.23$` → *d* = 1.23). Fractions, sums, roots and every displayed formula become MathML, which browsers show without a script |
| Clean Markdown (`md`) | Italics, `<sub>` and `<sup>` where they are enough; anything else stays TeX |

The render warns about each formula written as MathML (most email programs don't show it, which matters for a newsletter) or left as TeX. Write a dollar sign that isn't math as `\$` when another one follows it in the paragraph.

## Layout, badges, and tables

- **Badges vs. glyphs**: Add `.badge` (or `data-marker="badge"`) to force a badge header, `.nobadge` (`.no-badge`) to suppress a badge, `.sidebar-glyph` to use the inline `🗒` glyph on a full-width sidebar, or `.glyph-top` on `sidebar-inline` to stack the glyph on its own line.
- **Page breaks**: Add `.layout-fullpage` for page breaks before and after a block in PDF/DOCX/RTF, or `.pre-pagebreak` / `.post-pagebreak` for one-sided breaks.
- **Tables**: Wrap tables in `::: {.table}` with optional `.table-compact`, `.table-striped`, or `.table-bordered`. Tables whose estimated row width reaches 90 characters automatically receive compact styling in XeLaTeX.
- **Sidebar heading rule**: Always use level-2 (`##`) or deeper headings inside `.sidebar` / `.aside` blocks; level-1 headings (`#`) conflict with XeLaTeX `mdframed` box headers and are flagged by `validate_markdown`.
