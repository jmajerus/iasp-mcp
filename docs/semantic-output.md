# Retaining SKOS & Multi-Server Provenance in Rendered Output

When a manuscript or essay is rendered to HTML, EPUB, or Ghost Markdown and published to the web, ordinary Pandoc pipelines strip away the semantic intent and cross-server provenance used to construct it, leaving only visual CSS classes or inline styles.

`iasp-mcp` preserves two layers of machine-readable semantic metadata directly on the rendered HTML and Ghost DOM elements:

1. **IASP Authoring Semantics (`iasp` scheme on `terminology-mcp`)**: What rhetorical or structural role each block plays (`delivery.modifier`).
2. **External Vocabulary Concepts & Quote Provenance (`human-work`, `cc-subjects`, `quote-mcp`, `holdings-mcp`)**: Which verified quote record, bibliographic work, and subject/theme concepts a passage or block is about.

## 1. IASP terms on semantic blocks (RDFa)

Both the Pandoc Lua filter (`assets/lua/iasp-semantics.lua`) and the Ghost exporter (`src/ghost.ts`) record which IASP terms each fenced div and semantic heading composes. Each term is named by its permanent IRI, `https://id.linkcite.org/iasp/<slug>`, which resolves to the term's page (HTML in a browser, Turtle or JSON-LD by content negotiation). Terms written before December 2026 carried `urn:iasp:concept:<slug>`, which `terminology-mcp` keeps as an alias.

IASP is postcoordinated: a block's delivery role and modifiers are separate terms, combined by the author, so the markup keeps them separate too. In RDFa the block is a **passage** (`dct:Text`) linked by `dct:type` to every term it composes, none of them primary. RDFa allows one value per attribute, so each link is an empty `<span>` at the start of the block:

```markdown
::: note.insight.major
**Taxonomy as a living replica:** ...
:::
```

renders in standalone **HTML** and **Ghost Markdown** as:

```html
<div class="note insight major"
     data-iasp-delivery="note"
     data-iasp-modifiers="insight-major"
     prefix="dct: http://purl.org/dc/terms/"
     typeof="dct:Text">
<span property="dct:type" resource="https://id.linkcite.org/iasp/note"></span>
<span property="dct:type" resource="https://id.linkcite.org/iasp/insight-major"></span>
…
```

which an RDFa processor reads as:

```turtle
_:passage a dct:Text ;
    dct:type <https://id.linkcite.org/iasp/note> , <https://id.linkcite.org/iasp/insight-major> .
```

| Markup | Meaning |
|---|---|
| `typeof="dct:Text"` | The block is a passage. With an `id` it is `<page>#<id>` (`resource="#<id>"`); otherwise it is anonymous. |
| `<span property="dct:type" resource="…">` | One per IASP term the block composes: its delivery role and each modifier. |
| `data-iasp-delivery` | The Axis A delivery role slug (`note`, `sidebar`, `bridge`, `callout`, `epigraph`, etc.), for styling and scripts. A block that names two, which the validator warns about, carries both, in alphabetical order. |
| `data-iasp-modifiers` | Space-separated Axis B modifier slugs (`insight-major`, `methodology`, `contrast`, `warning`, etc.), for styling and scripts. |

A heading's links go in a `<div typeof="dct:Text" resource="#<heading id>">` right after the heading rather than inside it, because Pandoc copies heading content into the table of contents and running headers. EPUB output carries the `data-` attributes but no RDFa, which collides with the EPUB 3 XHTML schema.

The `<span>`s are deliberately not `<link href>`: Pandoc's self-contained HTML fetches every `href` and inlines it as a `data:` URI.

## 2. External vocabulary concepts (`concepts="..."`) and quote provenance (`<!-- quote <id> -->`)

When authoring across the MCP suite, passages and notes often carry subject or theme concepts from external schemes in `terminology-mcp` (such as `human-work:curiosity`, `human-work:learning`, or `human-work:confirmation-bias`) and quote IDs from `quote-mcp`.

### Authoring syntax

You can attach external concepts and provenance in two ways (and combine them):

1. **On a quote marker comment (`<!-- quote <id> ... -->`)**:
   ```markdown
   <!-- quote 831 concepts="human-work:confirmation-bias" -->
   > We like to think our beliefs are founded on a fair survey of the best available evidence... [@brotherton2015suspicious, chap. 11]
   ```
   Or write a bare marker (`<!-- quote 831 -->`) and let `iasp-mcp` fetch the quote's concepts, `citekey`, `workKey`, and `locator` automatically from `quote-mcp` at build time.
   A quote marker immediately preceding an `::: {.epigraph}` block binds its attributes directly onto the epigraph container; a quote marker preceding a standard Markdown blockquote (`> ...`) or an ordinary paragraph (a run-in quote) wraps it in `<div class="iasp-quote" ...>`, in HTML and Ghost alike. A marker binds only to the block right after it: a heading, list, or table after a marker ends it. Markers on consecutive lines mark the same block, and each gets its own `iasp-quote` wrapper, the first outermost.

2. **On any IASP fenced block (`concepts="..."`)**:
   ```markdown
   ::: {.note .contrast concepts="human-work:curiosity human-work:confirmation-bias"}
   **Open inquiry vs. reverse-engineered certainty:** ...
   :::
   ```
   Unprefixed tokens default to `human-work:<slug>`; prefixed tokens (`scheme:slug`, such as `cc-subjects:epistemology` or `human-work:curiosity`) resolve against the named scheme in `terminology-mcp`.

### Automatic cross-server resolution (`src/provenance.ts`)

During `render_document`, `buildProvenanceManifest`:
1. Scans the Markdown for all `<!-- quote <id> -->` markers and `concepts="..."` attributes.
2. Queries `quote-mcp` (`get_quote`) for each referenced quote ID to retrieve its `citekey`, `workKey` (`zotero:users/827407/J2U9WJQC`), `locator` (`p. 211`), and stored `human-work` concept tags, merging them with any inline attributes.
3. Queries `terminology-mcp` (`/api/schemes/:scheme/slugs/:slug`) for each concept to resolve its canonical URN (`sourceUri` such as `urn:quote-mcp:concept:human-work:curiosity`, or `urn:terminology-mcp:term:<id>` for newly proposed terms such as `confirmation-bias`) and its public URL under `TERMINOLOGY_PUBLIC_URL`.
4. Falls back deterministically to the inline tokens when `quote-mcp` or `terminology-mcp` is unreachable.

### Emitted attributes on quotes and concept-tagged blocks

```html
<!-- quote 831 concepts="human-work:confirmation-bias" -->
<div class="iasp-quote"
     data-quote-id="831"
     data-citekey="brotherton2015suspicious"
     data-work-key="zotero:users/827407/J2U9WJQC"
     data-concepts="human-work:confirmation-bias"
     data-concept-terms="https://vocabulary.example.org/api/schemes/human-work/slugs/confirmation-bias"
     prefix="dct: http://purl.org/dc/terms/"
     typeof="dct:Text">
<span property="dct:subject" resource="urn:terminology-mcp:term:t_60fab99204f4479680df679ef2d94434"></span>
  <blockquote>...</blockquote>
</div>
```

And on a semantic block that carries both IASP intent and external `human-work` concepts, the passage's terms (`dct:type`) and topics (`dct:subject`) sit side by side:

```html
<div class="note contrast"
     data-iasp-delivery="note"
     data-iasp-modifiers="contrast"
     data-concepts="human-work:curiosity human-work:confirmation-bias"
     data-concept-terms="https://vocabulary.example.org/api/schemes/human-work/slugs/curiosity https://vocabulary.example.org/api/schemes/human-work/slugs/confirmation-bias"
     prefix="dct: http://purl.org/dc/terms/"
     typeof="dct:Text">
<span property="dct:type" resource="https://id.linkcite.org/iasp/note"></span>
<span property="dct:type" resource="https://id.linkcite.org/iasp/contrast"></span>
<span property="dct:subject" resource="urn:quote-mcp:concept:human-work:curiosity"></span>
<span property="dct:subject" resource="urn:terminology-mcp:term:t_60fab99204f4479680df679ef2d94434"></span>
```

| Attribute | Meaning |
|---|---|
| `<span property="dct:subject" resource="…">` | One per external concept the passage is about, by its canonical IRI from `terminology-mcp` (`urn:quote-mcp:concept:human-work:...` or `urn:terminology-mcp:term:...`). |
| `data-concepts` | Space-separated `scheme:slug` identifiers (`human-work:curiosity human-work:confirmation-bias`). |
| `data-concept-terms` | Space-separated public terminology URLs under `TERMINOLOGY_PUBLIC_URL` (`https://vocabulary.example.org` in these examples), `<base>/api/schemes/<scheme>/slugs/<slug>`; left out when that setting is unset. |
| `data-quote-id` | The verified quote ID in `quote-mcp`. |
| `data-citekey` | The Better BibTeX citekey for the quoted work. |
| `data-work-key` | The unified work key in `holdings-mcp` (`zotero:users/827407/...`). |
| `data-quote-locator` | The printed page or section locator from `quote-mcp` when present. |
