# Design: a shared editor and a resolved document

**Status:** proposed. Nothing here is built yet, except where it says "today".

Any application should be able to let people and AI agents write IASP documents together, without knowing how IASP is parsed or how Ghost works. This proposes three things:

1. **A resolved document**: one output-neutral form between the IASP source and every output.
2. **`<iasp-editor>`**: a source editor that iasp-mcp owns and any application can put on a page.
3. **Save rules**: what an application must do when it stores a document, whoever is saving it.

## Why

- **Ghost is in the core.** `src/ghost.ts` holds the general code for front matter, blocks, includes and stages, and validation, quote checks, provenance and AI credit all import from it. Clean Markdown is the Ghost renderer in another mode.
- **IASP is implemented twice here.** Ghost and `md` go through TypeScript; HTML, PDF, EPUB, DOCX and RTF go through Pandoc and Lua. TeX math worked in one and printed dollar signs in the other until [#41](https://github.com/jmajerus/iasp-mcp/pull/41).
- **People have no way to edit the source in an application.** In Concept Clusters, an agent sends the whole source with `save_essay`, and a person can edit only the credits, or the rendered post in Ghost. The next save replaces an edit made in Ghost.
- **Concept Clusters won't be the only client.** Book manuscripts already use IASP from files in git.

## Terms

| Term | Meaning |
|---|---|
| **Source** | The IASP Markdown an author writes. The only thing anyone edits |
| **Resolved document** | The source with everything looked up and nothing specific to an output. Derived, never edited |
| **Output** | Ghost Markdown, clean Markdown, HTML, PDF and so on, made from a resolved document |
| **Version** | One saved state of a source |
| **Snapshot** | A resolved document kept with the version it came from and the outputs made from it |

## Who owns what

| Concern | Owner |
|---|---|
| Parsing, checking, resolving, rendering | iasp-mcp, which stores no documents |
| The editor element | iasp-mcp |
| Credit, and its editor | provenance-mcp (`<provenance-editor>`, shown beside this one) |
| Storage, history, sign-in, who may publish | The application |
| Posting to Ghost | A client of the Ghost output. Neither the editor nor the resolved document knows about it |

## Who saves what, and when

| Step | Who | What is saved |
|---|---|---|
| Draft | AI or human | Version 1 of the source |
| Revise | Either | A new version: the source, who saved it, when, and the version it started from |
| Preview | Either | Nothing |
| Send for review | Either | A snapshot, and where each output went |
| Request changes | Human | Nothing until the next version |
| Approve and publish | Human only | The version and its snapshot are marked published |
| Renderer changes | Automatic check, human approves | A new output from the same snapshot. No new version, and nobody is credited for one |

Snapshots begin at review because that is when someone needs a record of exactly what was read and approved.

## The resolved document

Resolving a source:

- replaces includes with their content, and `{{meta:…}}` with its value
- leaves out what the stage hides
- expands shorthand fences, and gives every block its delivery role and modifiers as IASP terms
- replaces concept names with their identifiers
- finds the bibliographic record for each citekey, and the saved quote for each quote marker
- attaches the credit as data

It does not choose badges, colours, footnotes or parentheses, or how to show math. Those belong to outputs.

### Format

The body is Pandoc's JSON document model, inside a small envelope:

```json
{
  "format": "iasp-resolved",
  "format_version": 1,
  "source_sha256": "…",
  "stage": "final",
  "title": "…",
  "metadata": {},
  "iasp": { "vocabulary": { "log": "…", "through": 976 }, "renderer": "<commit>" },
  "bibliography": [],
  "quotes": {},
  "credit": {},
  "document": { "pandoc-api-version": [1, 23, 1], "meta": {}, "blocks": [] }
}
```

Pandoc's model already keeps block classes and attributes, spans, footnotes, math as TeX, and citations by key. HTML, PDF and EPUB are made by Pandoc now, so they can read it directly.

**Citations stay as keys.** `bibliography` holds their records (CSL JSON), and each output formats them in its own style: Ghost uses footnotes by default, and other outputs use author-date. An output can therefore be made again later without another lookup.

### Why it isn't editable

Resolving loses information on purpose: which passages were included from other files, and which were hidden. If both forms could be edited, they would drift apart with no safe way to merge them. A change goes into the source, which is then resolved again.

### When things change

| What changed | What to redo |
|---|---|
| How one output looks | That output, from the snapshot |
| How IASP is resolved | A new snapshot of the same version |
| The words | A new version |

## The editor

`GET /elements/iasp-editor.js` serves `<iasp-editor>`. It follows [provenance-mcp's editor element](https://github.com/jmajerus/provenance-mcp/blob/main/docs/DESIGN.md): the application serves the script and the endpoints from its own origin, and the browser never talks to iasp-mcp.

```html
<iasp-editor name="iaspEdit" version="7"
             check-endpoint="/admin/iasp/check"
             preview-endpoint="/admin/iasp/preview">
  <textarea>…the source…</textarea>
</iasp-editor>
```

It offers:

- the source as text
- a menu that inserts IASP blocks, from the live vocabulary
- warnings from `validate_markdown`, each linked to its line
- a preview, as HTML first and other outputs later

It is form-associated. It posts one JSON field, `{source, base_version}`, and only when the text has changed. It never saves anything itself.

**A failure never costs the author their text.** If the script doesn't load, the `<textarea>` inside still works. If iasp-mcp doesn't answer, checks and preview say so and saving still works. If a save is refused, the text stays in the editor.

### Endpoints

Both are stateless. The application forwards requests to them.

| Endpoint | Takes | Returns |
|---|---|---|
| `POST /api/editor/check` | `source`, `stage`, `files` | `issues`, `missing_files` |
| `POST /api/editor/preview` | the same, with `bibliography` and `credit` | `html`, `issues`, `missing_files` |

### Safety

A source can name files and contain raw HTML, so it is untrusted input even when its author is trusted.

- **No file or network access.** These endpoints never open a path or URL from the source, whether it is an include, an image or a bibliography. The application sends included files in `files`, keyed by path. Paths it didn't send come back in `missing_files`, and the application decides which of those it may supply.
- **No shell.** Nothing from a source reaches a command line.
- **An isolated preview.** The preview is shown in a sandboxed frame that can't run scripts, submit forms or reach the page around it.
- **Limits** on source size, include depth and rendering time.

## Save rules

These apply to every save, whether it comes from the editor, an MCP tool or a script.

1. **Every save makes a new version, and earlier versions are kept.** Saving an unchanged source makes none.
2. **A save names the version it started from** (`base_version`; `null` for a new document). If that isn't the current version, the save is refused and the answer carries the current version and source. Nothing is overwritten or merged silently.
3. **The application says who saved**, from its sign-in or the MCP connection, never from anything the editor or agent claims.
4. **The source is stored exactly as sent.** Nothing is reformatted or normalized.
5. **Warnings don't block a save.** Work in progress is often invalid. Sending for review may require a clean check.
6. **Saving contacts no output.** An unavailable Ghost can't stop a save.

`version` is opaque to the editor. A database can use a number, and a file store can use a hash of the file.

iasp-mcp would publish these rules as test cases that an application runs against its own storage, as `conformance/blocks.json` in the [iasp](https://github.com/jmajerus/iasp) repository does for parsing.

## Checked against two clients

| | Concept Clusters | Book manuscripts |
|---|---|---|
| Source kept in | Postgres | Files in git |
| Version | The working copy's revision number | A hash of the file |
| History | **Missing for drafts.** Each save replaces the last; only published revisions are kept | Commits |
| Stale save refused | **No.** `save_essay` doesn't ask which version the agent started from | Compare the hash before writing. This also catches an edit made in VS Code |
| Who saved | MCP connection or sign-in | Commit author |
| Includes | None in the current drafts | Used in 16 files. The application sends the included files |
| Final output | A Ghost post | `iasp-build`, which stays the builder. The preview is for one chapter, not the assembled book |
| Saves without Ghost | **No.** `save_essay` renders to Ghost first | Yes |

Concept Clusters needs changes to its storage before it can follow the rules. The manuscripts need a small local application to host the editor. Two needs changed the design: `files`, because manuscripts depend on includes, and an opaque `version`, because files have no revision number.

Standalone essays have no application today. They could use the same file-based one.

## Order of work

Tracks A and B don't depend on each other.

**A. Saving and editing**

1. Write the save rules as test cases.
2. Concept Clusters: keep draft history, require `base_version` in `save_essay`, and save without Ghost. Sending to Ghost becomes its own step.
3. Build the two endpoints and `<iasp-editor>`, and mount it in the essay panel.
4. Host it for files in git, with a manuscript as the test.

**B. The resolved document**

1. Move the general code out of `src/ghost.ts`, with no change in any output.
2. Add `resolved` as a `render_document` format.
3. Make Ghost and `md` from it.
4. Keep snapshots in Concept Clusters, and make outputs again from them.

HTML, PDF and the rest stay on their current path until B3 has proved itself.

## Risks

- **B3 changes every Ghost body.** Ghost Markdown is now the author's text with parts replaced. Written from Pandoc's model, it would differ in line breaks and escapes even when it looks the same. The comparison has to be of the HTML that Ghost's renderer makes, for every stored essay, and every published post's fingerprint will need updating.
- **Pandoc becomes required** for Ghost and `md`, which can run without it today.
- **Pandoc's model can change** between versions. Each snapshot records its `pandoc-api-version`, and the source can always be resolved again.
- **Each application implements its own storage.** The test cases reduce that risk. If a second application needs the same database code, a shared store becomes worth considering.

## Open questions

1. **Edits made in Ghost.** Proposed: the next send stops and shows the difference, so a person can add it to the source. The alternative is carrying edits back automatically, which is unreliable because the rendered post no longer has the citekeys or IASP markup.
2. **Fixing a typo in a published piece.** Under these rules it is a new version, and today Ghost must unpublish the post first. Should small corrections have a shorter path?
3. **How long to keep drafts.** Proposed: keep every version until a document is published, then decide from real sizes.
4. **How much editor.** Proposed: a plain text area first. Syntax highlighting would mean a dependency or a build step, which provenance-mcp's element avoids.
