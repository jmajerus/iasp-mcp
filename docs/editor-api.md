# Editor endpoints and elements

For applications that let people edit IASP. The application's own server calls these endpoints and passes the script on from its own origin, so a browser never talks to iasp-mcp. The reasons are in [the design](editor-and-resolved-document.md); the rules for storing what people write are [test cases](../conformance/README.md) that an application runs against its own storage.

| Route | Use |
|---|---|
| `POST /api/editor/check` | What is wrong with a source, by line |
| `POST /api/editor/preview` | The source as an HTML page |
| `POST /api/editor/compare` | What differs between two versions |
| `GET /elements/iasp-editor.js` | The browser module, which defines `<iasp-changes>`. `<iasp-editor>` isn't built yet |

They answer on the main port only: on the LAN, or through the tunnel with a Cloudflare Access token. Requests are JSON (`content-type: application/json`), and an unknown field is refused. An error is `{"error": "…"}` with status 400 (a wrong request), 408 (it took over 30 seconds to arrive), 413 (over 16 MB), 415, 422 (a source that can't be read or rendered) or 503 (busy).

Nothing is kept between requests. Unless a preview asks for [lookups](#lookups), no other service is asked and nothing that a source names is opened. What a source needs, the application sends. What is missing comes back in `missing_files` and `missing_quotes`, so an application can send the source first, look up what is missing, and send it again.

## What to send

| Field | For | Meaning |
|---|---|---|
| `source` | check, preview | The IASP Markdown, up to 500,000 characters |
| `before`, `after` | compare | The two versions |
| `stage` | all | `final` (the default) or `draft`. Files and quotes in a block that the stage leaves out aren't asked for |
| `files` | all | Up to 500 files, by path from the project folder: text as a string, anything else as `{"base64": "…"}` |
| `quotes` | check, preview | Saved quotes by ID: `{"12": {"kind": "quote", "text": "…", "citekey": "…", "former_citekeys": ["…"], "locator": "p. 3"}}` |
| `blocks` | check, preview | The only blocks allowed, such as `"epigraph note.insight"` or a list. Any other is an error in `issues` |
| `bibliography` | preview | CSL JSON records |
| `bibtex_content` | preview | More records, as BibTeX |
| `csl` | preview | A bundled citation style by name, such as `chicago-author-date`. Without it, the source's own is used if that file was sent, or else the style that Ghost posts get. An unknown name is a warning |
| `credit` | preview | `{"line": "…", "placement": "titlepage"}`: the credit line as provenance-mcp made it. With `look_up`, `{"provenance": {…}}` has the line made. `byline` is the place of one that [credits no AI](tools.md#ai-disclosure). Without `credit`, the source's own `ai-disclosure` statement is used |
| `look_up` | preview | `true` to have iasp-mcp look up what wasn't sent. See [Lookups](#lookups) |

**Before supplying a file from `missing_files`, check that the author may read it.** The names come from the source. Paths that are absolute, hidden or outside the project are never listed, and are refused in `files`.

## Lookups

With `"look_up": true`, a preview asks this suite's own services, as `render_document` does:

| What | From | Limit |
|---|---|---|
| Saved quotes, by the ID in each marker, and whether an older citekey is the same work | quote-mcp, holdings-mcp | 200 quotes |
| Records for the works cited | holdings-mcp (Zotero), corpus-mcp (Calibre) | |
| The credit line, from `credit.provenance` or the source's own | provenance-mcp | |
| Web images | Public addresses only, as in the HTML output | 30 images of 5 MB, 20 MB in all (counting downloads under way), 3 seconds each and 6 in all |

- **What was sent wins**, and is never asked for again.
- **A lookup that fails costs only itself.** The services share 10 seconds. The quotes and works that weren't found show as unchecked or unresolved, and `warnings` or the issue says why.
- **The renderer still reaches nothing.** The answers are handed to it as if the application had sent them. Included files and images in the project folder are never looked up.

`check` and `compare` never look anything up.

## What comes back

**check:** `issues`, `missing_files` and `missing_quotes`. Issues are those of [`validate_markdown`](tools.md#validate_markdown), each with `severity`, `code`, `line`, `message` and often a `suggestion`. They cover the source itself: an included file is followed for the files it names, but its own text isn't checked. A quote that wasn't sent is reported as unchecked, never as correct.

**preview:** the same, with `html`, `warnings` (what the renderer said that belongs to no line), `credit` (who the credit sent names, [as for a render](render-api.md)) and `iasp` (which vocabulary and renderer made it, for an application that keeps it). It adds two issues of its own: `citation-unresolved`, for a citekey with no record, and `nested-include`, for an include inside an included file. HTML, PDF and EPUB leave the second kind out, though Ghost shows it.

`html` is a whole page. Show it in a sandboxed frame:

```html
<iframe sandbox="" srcdoc="…the html, escaped as an attribute…"></iframe>
```

It has the look of the HTML output. Each block also has its IASP name above it, such as `note reflexive`, which no output has. A first heading that repeats the title is left out, as in the HTML output and on Ghost.

The page starts with a policy that lets it load nothing, and the empty `sandbox` stops scripts, forms and access to the page around it. Use both. An image that wasn't sent shows as a placeholder with its address, and so does a web image that wasn't looked up. An image's path is always read from the project root, even in an included file, as in every output.

**compare:** `identical`, `changes`, `blank_lines_changed_at`, `line_endings_changed` and `missing_files`. Each change is a passage: a paragraph, heading, code block, fence line or front-matter key.

| Field | Meaning |
|---|---|
| `kind` | `changed`, `added` or `removed` |
| `before`, `after` | `start_line`, `end_line` and the nearest `heading` in each version; `null` where the passage isn't in it. A moved passage is removed in one place and added in another |
| `old_text`, `new_text` | The passage in each version |
| `segments` | For `changed`: the words, as `{"op": "same" \| "removed" \| "added", "text": "…"}` |
| `touches` | Which of `number`, `quotation`, `citation` and `link` differ, in what they are or their order. Numbers in words count. For an include, what the included files hold counts |
| `white_space_only` | Only white space differs |
| `hidden` | The stage leaves the passage out |

`touches` shows where to look first. A change without it can still alter what a sentence claims: "rose 5%" to "fell 5%" touches no number.

## `<iasp-changes>`

A read-only view of a comparison:

```html
<iasp-changes compare-endpoint="/admin/iasp/compare">
  <textarea data-before readonly>…the earlier source…</textarea>
  <textarea data-after readonly>…the later source…</textarea>
</iasp-changes>
<script type="module" src="/elements/iasp-editor.js"></script>
```

It posts `{before, after}` to `compare-endpoint`, the application's own route, with `stage` when that attribute is set. The route adds any included files and forwards the request. Alternatively, put an answer in the `comparison` attribute as JSON. If the script doesn't load or no answer comes, the two texts show instead. Put a line break straight after each `<textarea …>` tag, because a browser drops the first one.

## Limits

Each request runs in a thread of its own and is stopped after 30 seconds, or 20 for the rendering. Four run at once and 40 can wait. Includes may nest 8 deep and number 1,000 in all.

The preview runs Pandoc in a new folder that holds only the files sent, without this server's environment and with no other program within reach. It uses the same filters as the HTML output, apart from [the one that finds files](../assets/lua/preview/iasp/paths.lua). Its default citation style is that of Ghost posts.
