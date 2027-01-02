# Design: a shared editor, a resolved document and a publishing app

**Status:** partly built. Steps A1 and A2 of [the order of work](#order-of-work) are done in iasp-mcp: the [save rule cases](../conformance/README.md), and the [endpoints and `<iasp-changes>`](editor-api.md). `<iasp-changes>` isn't used in Concept Clusters yet. The publishing app is built and can publish to Ghost (A4). It has copies of the existing essays, and Concept Clusters doesn't use it for them yet (the rest of A3). The first part of A6 is done too: iasp-mcp renders a Ghost post for an app that publishes on a site of its own. The rest is proposed, except where it says "today".

Any application should be able to let people and AI agents write IASP documents together, without knowing how IASP is parsed or how Ghost works. This proposes four things:

1. **A resolved document**: one output-neutral form between the IASP source and every output.
2. **`<iasp-editor>`**: a source editor that iasp-mcp owns and any application can put on a page.
3. **Save rules**: what an application must do when it stores a document, whoever is saving it.
4. **A publishing app**: a small application for the local network that keeps essays or blog posts, and takes them through review to where they are published. Each site runs its own instance.

## Why

- **Ghost is in the core.** `src/ghost.ts` holds the general code for front matter, blocks, includes and stages, and validation, quote checks, provenance and AI credit all import from it. Clean Markdown is the Ghost renderer in another mode.
- **IASP is implemented twice here, and again elsewhere.** Ghost and `md` go through TypeScript; HTML, PDF, EPUB, DOCX and RTF go through Pandoc and Lua. TeX math worked in one and printed dollar signs in the other until [#41](https://github.com/jmajerus/iasp-mcp/pull/41). Concept Clusters has a parser of its own (`modules/lessonBlocks.js` and `modules/safeMarkdown.js`) for the IASP blocks in introductory lessons.
- **Essays can't be edited or reviewed at their source.** In Concept Clusters, an agent sends the whole essay with `save_essay`. A person can edit only the credits, or the rendered post in Ghost, and the next save replaces an edit made in Ghost.
- **Concept Clusters won't be the only client.** Book manuscripts already use IASP from files in git, and blog posts need the same path from draft to publication as essays do.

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
| Storage, history, sign-in, review, who may publish | The application: an instance of the publishing app for essays or blog posts, Concept Clusters for puzzles and their introductory lessons |
| Publishing, and the keys for it | Each instance of the publishing app, for its own site. iasp-mcp knows formats, such as what a Ghost post needs, and in the end [no site](#iasp-mcp-renders-and-the-app-publishes) |

## Who saves what, and when

| Step | Who | What is saved |
|---|---|---|
| Draft | AI or human | Version 1 of the source |
| Revise | Either | A new version: the source, who saved it, when, and the version it started from |
| Preview | Either | Nothing |
| Send for review | Either | A snapshot, and where each output went |
| Request changes | Human | Nothing until the next version |
| Approve | Human only | The version is marked approved |
| Publish | Human only, usually together with approving | For each destination, the version that is there now, with its snapshot. See [Publishing](#publishing) |
| Change a published piece | Either proposes it; a human approves | A new version and snapshot, approved, then published to each destination. See [Changing a published piece](#changing-a-published-piece) |
| Renderer changes | Automatic check, human approves | A new output from the same snapshot. No new version, and nobody is credited for one |

Snapshots begin at review because that is when someone needs a record of exactly what was read and approved. Until the resolved document exists, a snapshot is the [outputs that were made](#saved-outputs), such as the Ghost post.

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
             blocks="epigraph note.insight note.definition sidebar.example"
             check-endpoint="/admin/iasp/check"
             preview-endpoint="/admin/iasp/preview">
  <textarea>…the source…</textarea>
</iasp-editor>
```

It offers:

- the source as text
- a menu that inserts IASP blocks, from the live vocabulary, or only those in `blocks` when the application allows a few
- warnings from `validate_markdown`, each linked to its line
- a preview, as HTML first and other outputs later

The same script defines `<iasp-changes>`, a read-only view of what differs between two versions. It is what a person reads before approving. People will probably use the editor less to fix slips than to reword a claim, cut a paragraph or add their own voice, so seeing changes clearly matters as much as typing them.

`<iasp-editor>` is form-associated. It posts one JSON field, `{source, base_version}`, and only when the text has changed. It never saves anything itself.

**A failure never costs the author their text.** If the script doesn't load, the `<textarea>` inside still works. If iasp-mcp doesn't answer, checks and preview say so and saving still works. If a save is refused, the text stays in the editor.

### Endpoints

All are stateless. The application forwards requests to them. [Editor endpoints and elements](editor-api.md) has the details.

| Endpoint | Takes | Returns |
|---|---|---|
| `POST /api/editor/check` | `source`, `stage`, `files`, `quotes`, `blocks` | `issues`, `missing_files`, `missing_quotes` |
| `POST /api/editor/preview` | the same, with `bibliography` and `credit` | `html`, `issues`, `warnings`, `missing_files`, `missing_quotes` |
| `POST /api/editor/compare` | `before`, `after`, `stage`, `files` | `changes`: each with its place, the old and new text, and whether it touches a number, quotation, citation or link. Also changed blank lines and line endings, and `missing_files` |

**The application sends what it has, and the endpoints ask nobody unless told to.** `validate_markdown` asks quote-mcp for each saved quote, holdings-mcp whether a citekey that differs is an older key for the same work, and provenance-mcp about the credit. These endpoints ask none of them by themselves:

- `quotes` holds the saved quotes, keyed by the ID in each quote marker: the kind, the words, the citekey, any older citekeys, and the locator. The application gets them from quote-mcp and holdings-mcp.
- A marker whose quote wasn't sent comes back in `missing_quotes`, and a warning says its words and citation are **unchecked**. It is never reported as correct.
- The credit is checked only for its shape. provenance-mcp's own editor checks the rest.

An application can therefore send the source first, fetch what is missing, and send it again. Or it asks for `look_up` in a preview, and iasp-mcp does the fetching. The publishing app does that: its own lookups would repeat, for four services, the code that iasp-mcp has for every other output.

### Safety

A source can name files and contain raw HTML, so it is untrusted input even when its author is trusted.

- **No file or network access.** The checks and the renderer contact no other service, and never open a path or URL from the source, whether it is an include, an image or a bibliography. The application sends included files in `files`, keyed by path. Paths it didn't send come back in `missing_files`, and the application decides which of those it may supply. A path outside the project isn't asked for at all.
- **No shell.** Nothing from a source reaches a command line.
- **An isolated preview.** The preview is shown in a sandboxed frame that can't run scripts, submit forms or reach the page around it.
- **A preview that loads nothing.** Sandboxing alone would still let raw HTML, such as an `<img>`, make requests from the reviewer's browser. The frame's document therefore starts with a Content Security Policy, ahead of anything from the source: `default-src 'none'; style-src 'unsafe-inline'; img-src data:; font-src data:`. Styles are inline, and an image appears only if the application sent it in `files`. Any other image is shown as a placeholder with its address.
- **Lookups stay outside the renderer.** With `look_up`, only quote IDs, citekeys and the credit go to the suite's own services, and only images are fetched from the web, from public addresses. Each has a limit, and the answers reach the renderer as data.
- **Limits** on source size, include depth and rendering time. Each request runs in a thread that can be stopped, so one awkward source can't hold up the server.

## Save rules

These apply to every save, whether it comes from the editor, an MCP tool or a script.

1. **Every save makes a new version, and earlier versions are kept.** Saving an unchanged source makes none.
2. **A save names the version it started from** (`base_version`; `null` for a new document). If that isn't the current version, the save is refused and the answer carries the current version and source. Nothing is overwritten or merged silently. **Checking the version and adding the new one are a single atomic step**, such as one database transaction, or a lock held while a file is compared and replaced. Of two saves made at once from the same version, one succeeds and the other is refused.
3. **The application says who saved**, from its sign-in or the MCP connection, never from anything the editor or agent claims.
4. **The source is stored exactly as sent.** Nothing is reformatted or normalized.
5. **Warnings don't block a save.** Work in progress is often invalid. Sending for review may require a clean check.
6. **Saving contacts no output.** An unavailable Ghost can't stop a save.
7. **A save sends either the whole source or only its changes, and an application accepts both.** `<iasp-editor>` sends the whole source, which is already in the browser. Agents should normally send changes: a list of `{old_text, new_text}`.
   - Each `old_text` must be found exactly once in the version named by `base_version`. All of them are located in that unchanged text, never in the result of another change.
   - If any is empty, missing, found more than once, or overlaps another, the whole save is refused.
   - Otherwise they are applied together, so their order makes no difference. The result is an ordinary version.

The last rule matters most for agents. Returning a whole essay to fix one word asks an agent to reproduce thousands of others exactly, which is the burden [The Integrity Burden](https://github.com/jmajerus/write-domain-scoping) argues agents shouldn't carry.

`version` is opaque to the editor. A database can use a number, and a file store can use a hash of the file.

iasp-mcp publishes these rules as [test cases](../conformance/README.md) that an application runs against its own storage, as `conformance/blocks.json` in the [iasp](https://github.com/jmajerus/iasp) repository does for parsing.

## Changing a published piece

Today, changing anything in a published Ghost post means unpublishing it, saving again and republishing. That forces a review, but it takes the piece offline and shows the reviewer the whole text instead of what changed.

Every change to a published piece, of any size and from any author, takes one path:

1. **An agent or a person saves a new version**, usually by sending only the changes (rule 7), and sends it for review. The published piece stays up as it is.
2. **A person sees what changed**, in the source and in the output. Changed numbers, quotations, citations and links are marked, because those are the changes most worth checking.
3. **The person approves and publishes it.** The live output is updated in place, and the version and its snapshot are marked published there. A destination done by hand is updated by a person, and marked then. If they don't approve, nothing changes for readers.

There is no shorter path for small changes. Typos are rare in text that agents write. The likelier corrections are a wrong figure, a citation that doesn't support its claim, or a sentence that says too much, and those need a person's judgment however few words they take.

The live output is updated only if what the person saw is still what would happen. As with a save, the application checks the version and records the approval in one atomic step. Approving or publishing is refused, with the reason, when:

- the live post was edited in Ghost after the version was sent for review
- a newer version had been saved when the person approved
- the version no longer comes out as it did when it was sent, for example because the renderer has changed. It is sent again first. This can't happen once an instance [saves what it sent](#saved-outputs)

The output can also change somewhere the source didn't, when the renderer or a cited record has changed since the post was published. The review says so, and where, so the person decides with that in view. Refusing would leave no way on, since a published post's words can't be rendered again on their own.

**Only a person can approve.** Approval happens in the application, by someone signed in, and no MCP tool offers it to an agent. Only the app has the key for publishing. For the essay site, until [that moves too](#iasp-mcp-renders-and-the-app-publishes), iasp-mcp has [an operation of its own](ghost-api.md), and it accepts only an application's server, not any MCP client. `rerender_ghost_post` goes on refusing to change a published post's words.

## Essays and blog posts: the publishing app

A catalogue essay, a puzzle's extended essay and a blog post are the same kind of thing: an IASP source, written by agents and people, reviewed by a person, and then published. One small application handles all of them. It is where authors and agents work, on the local network. Readers never see it: they see Ghost, or wherever else a piece is published. Each piece has a page with its source, versions, proposals, changes, credit and publishing state, and there is a list of everything awaiting review.

### One app, one instance per site

Essays and blog posts are separate bodies of work, and each has its own instance of the app. The agents' tools call an instance a `site`:

| | Essays | Blog |
|---|---|---|
| [Published to](#where-a-piece-is-published) | The essay site, on Ghost | The blog |
| Database | Its own | Its own |
| What a piece is for | A catalogue or a puzzle (`for`) | Nothing |
| Another app that uses it | [Concept Clusters](#concept-clusters-uses-the-app) | None |
| Agents reach it | Through iasp-mcp, as `essay` | Through iasp-mcp, as `blog` |

**An instance serves exactly one site**, set in its configuration. A piece has no site field, and the code never filters by site. One instance for both would have to keep them apart everywhere: in search, counts, tag suggestions, defaults, the review list and the agents' tools. Any place missed would mix drafts, or send a piece to the wrong site.

The app never depends on another one. It knows nothing of catalogues or puzzles: an instance's settings list the kinds of thing a piece can be for, and the app treats `for` as a label.

The cost is a second service to run, and no single review list. A small page could show what is waiting in both if that is missed. Moving a piece between sites is an export and an import.

### Its own repository, one container per instance

The app's code is in its own repository, `iasp-publisher`. Each instance runs in its own LXC container, set up from that repository:

| Where | What it holds |
|---|---|
| `iasp-publisher` repository | The code, the database migrations, the scripts that set up and deploy an instance, and an example settings file. No site's settings or keys |
| Each container | One site's settings and keys, and its database |
| iasp-mcp | Checking, previewing, comparing and rendering, the elements, and the agents' tools for pieces. It still stores no documents. For now, also the publishing operation for the essay site |

The instances are `essay` and `blog`, in the containers `iasp-essay` and `iasp-blog`. Adding a site means setting up another container with its own settings, not changing the code.

- **The database is SQLite**, in a file in the container. The settings give its path. Each instance is one server process with few writers, so a separate database server would be one more thing to run for little gain. Checking the version and adding the new one is one transaction.
- **Backups matter more than they do for iasp-mcp**, because these databases hold the originals. Proxmox Backup Server already backs up every container, so the app makes no backups of its own. Whatever was saved since the last backup is lost with a container, so its schedule should match how much work that may be. Restoring an instance from it is tested before essays move in.
- **A deploy names its instance**, as in `npm run deploy -- essay`. It stops the app, copies the database, starts the new release, which upgrades the database, and checks `/health`. If the release doesn't answer, the previous one comes back, with the copy if the database had been upgraded. `/health` says which release is running, so one instance can be upgraded and tried before the other.
- **The save rules are checked in the app's own tests.** The repository keeps a copy of iasp-mcp's test cases, with a command to refresh it, as iasp-mcp does with the cases from `iasp`.
- **The endpoints and elements stay in iasp-mcp.** Concept Clusters needs the same ones. The app passes on the elements' script and doesn't keep a copy, so it can't fall behind.

The cost is that a change to an endpoint can now break an app in another repository, and the two instances may be on different releases. So iasp-mcp only adds to an endpoint while an instance still uses what is there, and it is deployed before an app that needs the addition.

### People sign in on the local network

A person opens the app at its address on the local network, such as `http://iasp-essay.localdomain:8000`, as they do Concept Clusters' admin. They sign in once in each browser with the instance's key, and a cookie remembers them. Their name, for versions, approvals and credit, is a setting.

- **It has no public address**, and refuses whatever comes through Cloudflare.
- **Being on the network is no sign-in.** Any program there could otherwise approve and publish.
- **Agents have another key.** It opens only the API below.

An earlier design signed people in through Cloudflare Access, to tell a person from an agent by the token. That needed a public address, which an app for authors has no other use for. The two keys tell them apart as well.

The cost is that whoever can read the person's key can act as them. Over plain HTTP that includes anyone who can watch the network, for the key and the cookie alike. So HTTP is only for a network that is trusted, as with the agents' key; anywhere else the app needs HTTPS in front.

### Agents reach it through iasp-mcp

iasp-mcp has one set of tools for pieces, `list_pieces`, `get_piece`, `save_piece` and `send_piece_for_review`, each with a required `site`. It passes a call to that site's instance over the local network, and waits for the answer. The instances have no MCP endpoint.

The alternative, an MCP server in each instance, would show an agent the same tools once for every site, and need another connection for each new one.

It also keeps agents further from approval:

- **The instance's API for agents has no way to approve or publish**, and whatever comes through it is recorded as an agent's. It accepts only calls from the local network, with iasp-mcp's key for that instance or [Concept Clusters' own](#concept-clusters-uses-the-app).
- **iasp-mcp says who saved**, from the connection and never from an argument. It takes the host that the MCP client signed in from out of the token Access signed (`agent through claude.ai`). If the portal hides the client, the portal's own host is recorded. On the local network there is no sign-in, so the record says only `agent on the local network`.
- **The key vouches for that name.** It travels in iasp-mcp's request, and an agent has no key with which to send one of its own. A wrong name could only credit the wrong agent: the instance itself marks the save as an agent's.

`site` has no default, and every answer names the site, so that a piece doesn't go to the wrong one unnoticed. The keys differ, so a wrong address in iasp-mcp's settings is refused.

The cost is that agents can't read or save pieces while iasp-mcp is down. People still can.

### Review

It works like puzzle review in Concept Clusters: an agent proposes a change, a person sees it and accepts or rejects it, and only a person publishes. The puzzle process itself can't be used, because it belongs to puzzles. Catalogues have no proposals or draft history today, and they are where most essays will be.

An agent sends a finished piece itself, so that it reaches a person ready to read. It can do less than a person here, because nobody looks at what it sends before it is sent:

- **A piece with errors isn't sent.** The app has iasp-mcp check it first. Warnings go back to the agent, and don't stop it.
- **What a person has before them isn't replaced.** That is a version in review, or a draft that someone edited in Ghost.
- **A version that a person turned down isn't sent again.** The agent saves a new one.

### Publishing

Each piece has its own publishing state, separate from whatever it is for:

- **`approved_version`**: the last version a person approved, or none. A piece has one, wherever it goes.
- **`published_version`**: the version readers see, or none. A piece has one for each [destination](#where-a-piece-is-published), such as version 5 on Ghost and version 4 on Substack.

The second serves as the publish flag, and also says which version is live there. Together they give each destination's state, which isn't stored:

| State | When |
|---|---|
| Not published | It has no `published_version` |
| Current | Its `published_version` is the approved one |
| Behind | Its `published_version` is an earlier one |

**Approving and publishing are separate actions.** Approving is one decision about a version. Publishing puts the approved version in one destination, and only then sets its `published_version`. **Approve and publish** does both for the destinations that the app can publish to, and is the usual choice. A destination done by hand stays "not published" or "behind" until a person says it is done, and so does one where publishing failed. **Approve only** holds a piece back, for example to release several together. Unpublishing clears `published_version` for the one destination it was done in, and changes nothing else.

The flag matters because most catalogues are already published. Their essays have nothing to wait for, so publishing one puts it in front of readers at once:

| Catalogue or puzzle | Essay | What readers see |
|---|---|---|
| Published | Not published | The catalogue or puzzle, with no essay link |
| Published | Published | The link, straight away |
| Not published | Published | The essay at its own address. The link appears when the catalogue or puzzle is published |

Publishing to Ghost happens in the app, both the first time and for later changes, so a person doesn't approve in one place and publish in another. Someone can still publish in Ghost directly. The app then records it, and says whether the body is the one it sent.

### Where a piece is published

Ghost is one place among several. A piece can be published in more than one, such as the blog on Ghost and a newsletter on Substack. An instance's settings name its **destinations**, each of one of two kinds:

| | Ghost | By hand |
|---|---|---|
| For | The instance's own Ghost site | Any place that takes pasted text, such as Substack |
| Review | A draft post there | The app's own preview |
| Publishing | The app does it, with the approval or later | The app gives the finished text to copy. A person publishes it, then gives its address |
| A later change | The app updates the post in place | The app shows it as behind, until a person says it was updated |
| Edits made there | Found, and the next send stops | Not known to the app |

With each destination's `published_version`, the app records its address, who published it and when.

- **Versions, credit and review don't depend on a destination.** An instance without any can still take a piece as far as approval.
- **Substack is by hand** because its [official API](https://substack.com/api-tos), as far as we could find, has nothing for publishing posts. Unofficial libraries use its private one, which can change without notice. A place with a supported way to publish can get a kind of its own later. Wiki.js 3 is a candidate: its API takes a page's source and HTML, as a draft or published. Until then, a person can paste a piece's [Markdown](#saved-outputs) there.
- **An essay's link in Concept Clusters still comes from Ghost**, as below. An essay published only somewhere else would need another way to set it.

### Concept Clusters uses the app

Concept Clusters calls the essay instance, and the app never calls Concept Clusters. So what a catalogue or a puzzle is, and when one can have an essay, stays in Concept Clusters alone.

The app stores what a piece is for as a label: `{kind, id}`. Its own rules about it are that the kind is one the settings list, and that only one piece at a time has the same label. It doesn't know whether the catalogue exists.

An essay can start in either of two ways:

| | `save_essay`, in Concept Clusters | `save_piece`, in iasp-mcp |
|---|---|---|
| For | The usual way | An agent without Concept Clusters' tools |
| What it is for | Concept Clusters checks first: the catalogue or puzzle must exist, and a puzzle needs an introductory lesson | The label is stored as given |
| A wrong label | Refused, and nothing is saved | Saved. Concept Clusters lists the essay as one that matches nothing |
| Then | `save_essay` passes the essay to the app and sends it for review | The agent sends it with `send_piece_for_review` |

A wrong label does little harm in the meantime. A person still reviews the essay, and publishing it links it to nothing.

- **`save_essay` names the version it started from**, as every save does, and `get_essay` gives it. Without one, it can only start an essay.
- **Concept Clusters has its own key** for the app's agent API. It can do what iasp-mcp's can, and no more. The app adds the key's name to what is recorded, as in `claude-code, through Concept Clusters`.
- **The app credits the agent.** Concept Clusters passes on what its connection shows of the agent's program, as iasp-mcp does.

Concept Clusters keeps:

- **The link.** Ghost's webhook already sets a catalogue's or puzzle's article from the post's `#cc-…` tag, and removes it when the post is unpublished. That goes on working as it is. The app has no part in it: iasp-mcp writes the tag, and can say what a post is for. Blog posts have no such tag, so Concept Clusters ignores them.
- **The essay panel**, on the catalogue and puzzle pages. It becomes a summary with a link to the essay's page in the app, where a person edits, credits, reviews and publishes it.
- **The list of essays that match nothing**, read from the app. A catalogue can also be renamed or deleted after its essay was written.
- **A reminder for catalogues.** Every catalogue should have an essay, so one without is listed as "Essay needed". It never blocks publishing the catalogue. A puzzle without an extended essay is normal, and nothing is said about it.

If the app is down, players notice nothing: the link is stored in Concept Clusters and the essay is on Ghost. The panel says that the app can't be reached, and `save_essay` fails without saving.

**An essay is never kept in two places.** All of this is off in Concept Clusters until its settings name the app. Before that, the existing essays are copied with their credits and Ghost post ids, and each copy is compared with its original. Once it is on, `save_essay` refuses an essay that Concept Clusters still has and the app doesn't.

### Why a separate app

The alternative is to build essay pages in Concept Clusters, then build them again for the blog. The same review and publishing code would be written and maintained twice, and blog posts have nothing to do with puzzles.

The cost is moving the essays Concept Clusters holds now, with their credits and Ghost post ids.

### iasp-mcp renders, and the app publishes

Publishing began with one Ghost site, whose address and key are in iasp-mcp's settings. A second site could have been added there, and then a wiki, and so on. iasp-mcp would then hold the keys of every place where anything is published, though its job is the IASP format. So the work is split instead:

| | iasp-mcp | Each instance of the app |
|---|---|---|
| Job | Checks and renders IASP | Keeps, reviews and publishes its own site's pieces |
| Knows | Formats, such as what a Ghost post needs | Its own destinations |
| Has keys for | No site, in the end | Its own site only |

An instance asks iasp-mcp for the finished post (`POST /api/ghost/render`, in [Publishing to Ghost](ghost-api.md)) and sends it to Ghost itself. Agents lose nothing: they save a piece and send it for review, and the app makes the draft.

It changes in three steps, so that essays go on working throughout:

1. **The blog publishes to its own Ghost site.** Its key is in the instance's settings.
2. **Essays follow**, once Concept Clusters uses the app. An essay's post needs its `#cc-…` tag, which iasp-mcp writes today. The renderer then gives the tag with the post.
3. **iasp-mcp's Ghost connection is removed**: its address and key, `publish_to_ghost`, `get_ghost_post`, `rerender_ghost_post` and the publishing operation. The [ghost-publish skill](https://github.com/jmajerus/authoring-skills) then saves pieces instead.

The cost is two ways of reaching Ghost until step 3.

**Posts don't depend on the site stylesheet.** Each block carries its look inline. The essay site's [stylesheet](tools.md#publish_to_ghost) also lets a change of colours reach old posts without rendering them again. The blog starts without one.

### Saved outputs

An instance keeps the outputs of a version side by side, so that one version can have a Ghost post, a text for Substack, Markdown and a PDF at the same time:

| Output | Made | Used for |
|---|---|---|
| Ghost post | When the version is sent for review | The draft, and then what is published |
| Text to paste | When the version is approved | Substack, and any other place by hand |
| Markdown | When someone asks for it | A wiki, and any other place that takes Markdown |
| PDF | When someone asks for it, because it is slow and large | Reading, sending and printing |

- **What was approved is what is published.** The saved post goes to Ghost unchanged, and nothing is rendered again at that moment. A change in the renderer or in a cited record can't get in between approval and publishing.
- **The byline is data, like the title.** A Ghost site or a wiki shows an author its own way, so the text doesn't name one there unless the instance's settings say so. A credit that names an AI is always in the text. A piece whose credit names no person is unsigned, and goes to Ghost under a neutral author that the settings name.
- **The text to paste is made in the app**, from iasp-mcp's preview, because it depends on what other places' editors accept, which isn't part of IASP. iasp-mcp makes the [Markdown and the PDF](render-api.md).
- **A saved output never changes.** Each has its version, format, fingerprint, the time and the IASP it was made with. Making it again adds another, and if that is the one to publish, it is reviewed first.
- **They are derived.** A lost output can be made again from its version, and nobody edits one.
- **One that fails holds up only itself.** A PDF that can't be made doesn't stop a Ghost draft.

Each is a row in one table, and its format is only a value in that row. A new format then needs no change to the database, which a column for each would.

A page of the piece shows them as a table, with a row for each version. It has columns only for the formats that the piece has, so that another format costs no room until someone asks for it. With the [resolved document](#the-resolved-document), all of a version's outputs are made from the same resolved text, which is saved with them.

## Checked against its clients

| | Essays, as Concept Clusters keeps them today | Book manuscripts |
|---|---|---|
| Source kept in | Postgres | Files in git |
| Version | The working copy's revision number | A hash of the file |
| History | **Missing for drafts.** Each save replaces the last; only published revisions are kept | Commits |
| Stale save refused | **No.** `save_essay` doesn't ask which version the agent started from | Compare the hash before writing. This also catches an edit made in VS Code |
| Who saved | MCP connection or sign-in | Commit author |
| Includes | None in the current drafts | Used in 16 files. The application sends the included files |
| Final output | A Ghost post, and perhaps other places | `iasp-build`, which stays the builder. The preview is for one chapter, not the assembled book |
| Saves without Ghost | **No.** `save_essay` renders to Ghost first | Yes |

The publishing app would follow the rules from the start, and essays move into it. The manuscripts need a small local application to host the editor. Two needs changed the design: `files`, because manuscripts depend on includes, and an opaque `version`, because files have no revision number.

### Introductory lessons in Concept Clusters

A puzzle's introductory lesson (`learningIntroduction.content.text`) is already IASP source. It allows four kinds of block, and it is saved in the puzzle's `lesson` write domain, which already keeps draft history and refuses a save made from an outdated revision.

It can also be reviewed there already. A person can read the lesson as players see it, edit it in a text field, accept or reject an agent's proposal, and publish. That stays, with one gap to fill: a changed lesson is shown as a block of its previous text, without marking what differs. `<iasp-changes>` fills it.

**It stays in `lesson`; there is no `iasp` domain.** A write domain is justified by its own decisions, tools and failure modes. IASP is a format, and `lesson` already owns this work.

What changes later:

- iasp-mcp checks and renders the lesson, in place of the parser in Concept Clusters.
- The rendered lesson is stored beside its source when the puzzle is saved or published, as derived data that no agent writes. Play reads the stored result and never calls iasp-mcp.
- The stored result is safe to put on a page. Today's renderer never treats a lesson's text as HTML, and that has to stay true: raw HTML in a lesson fails the check, and the result is limited to a fixed list of elements and attributes.
- `<iasp-editor>` can replace the text field, with `blocks` set to what a lesson allows. It comes after iasp-mcp renders lessons, so that its preview matches play.

**Extended essays stay separate documents**, in the publishing app. They are published through Ghost on their own schedule, and their source would add weight to the puzzle data that players load.

## Order of work

Tracks A and B don't depend on each other.

**A. Writing, review and publishing**

1. Write the save rules as test cases. **Done.**
2. Build the check, preview and compare endpoints, and `<iasp-changes>`. **Done.** Use it first in lesson review.
3. Build the publishing app, with one instance, for essays: storage, versions, proposals and review, with a plain text field. Have Concept Clusters [use it](#concept-clusters-uses-the-app), move the existing essays into it, and add the catalogue reminder. Until step 4, the app saves Ghost drafts and a person publishes them in Ghost, as today. **Built, and the essays are copied.** Still to do: switch Concept Clusters to it, and the reminder.
4. Record in the app what is published where, for each destination. Add the protected publishing operation to iasp-mcp, and publish to Ghost from the app. **Done.**
5. Build `<iasp-editor>`, and use it in the app. In the app, a person can already [write in Typora](https://github.com/jmajerus/iasp-publisher/blob/main/docs/typora.md) or another editor on their own computer: each save there goes to the app, whose page shows the checks and preview. That makes no version: the person presses **Save version** on the page for one.
6. Publish from the instances, and not from iasp-mcp:
   1. Render a Ghost post without contacting a site. **Done**, in iasp-mcp.
   2. Publish the blog to its own Ghost site, and [save what is sent](#saved-outputs).
   3. Save the text to paste, Markdown and the PDF too, and show a version's outputs side by side.
   4. Publish essays to their own Ghost site in the same way, once Concept Clusters uses the app.
   5. Take the Ghost connection out of iasp-mcp.
7. Render introductory lessons with iasp-mcp, comparing every existing lesson with what players see now.
8. Host the editor for files in git, with a manuscript as the test.

**B. The resolved document**

1. Move the general code out of `src/ghost.ts`, with no change in any output.
2. Add `resolved` as a `render_document` format.
3. Make Ghost and `md` from it.
4. Keep resolved documents with the app's [saved outputs](#saved-outputs), and make outputs again from them.

HTML, PDF and the rest stay on their current path until B3 has proved itself.

## Risks

- **B3 changes every Ghost body.** Ghost Markdown is now the author's text with parts replaced. Written from Pandoc's model, it would differ in line breaks and escapes even when it looks the same. The comparison has to be of the HTML that Ghost's renderer makes, for every stored essay, and every published post's fingerprint will need updating.
- **Pandoc becomes required** for Ghost and `md`, which can run without it today.
- **Pandoc's model can change** between versions. Each snapshot records its `pandoc-api-version`, and the source can always be resolved again.
- **An instance can change live posts on its site.** Only a signed-in person can ask for that, and the app records who did. The same goes for iasp-mcp's operation for the essay site, which accepts only the app's server.
- **Storage is still written more than once**: in the app, in Concept Clusters for lessons, and as files for manuscripts. The test cases keep them to the same rules.
- **Losing a container could lose the originals.** Published text is also where it was published, but not its IASP source, drafts or history. The copies on Proxmox Backup Server are what protects them.

## Open questions

1. **Edits made in Ghost.** Proposed: the next send stops and shows the difference, so a person can add it to the source. The alternative is carrying edits back automatically, which is unreliable because the rendered post no longer has the citekeys or IASP markup.
2. **How long to keep drafts.** Proposed: keep every version until a document is published, then decide from real sizes.
3. **Which address is the main one**, when a piece is published in several places. Settled: the one a person chooses, or else the place where it has been published the longest. The app shows it when a person copies the text for another place, so that they can name it as the original there.
4. **How much editor.** Proposed: a plain text area, for small fixes. People draft in an editor they already have, such as Typora, which the app opens for them. What `<iasp-editor>` adds to that is the menu of IASP blocks, and editing where no such editor is, as in lesson review.
