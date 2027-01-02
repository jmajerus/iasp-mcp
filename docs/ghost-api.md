# Publishing to Ghost

For applications where a person approves a text, such as [iasp-publisher](https://github.com/jmajerus/iasp-publisher). There are two ways to publish it:

- **On a Ghost site of the application's own.** iasp-mcp [renders the post](#rendering-a-post), and the application sends it to Ghost. iasp-mcp doesn't know the site.
- **On the site that iasp-mcp is set up for**, which is the essays'. Two endpoints [publish a draft](#publishing-a-draft) there and [change a published post](#changing-a-published-post). These will go once the essays' application connects to that site itself ([the design](editor-and-resolved-document.md#iasp-mcp-renders-and-the-app-publishes)).

None of them is an MCP tool, because publishing is a person's decision. The tools for agents, such as [`publish_to_ghost`](tools.md#publish_to_ghost), still write drafts only.

All take `POST` with `application/json`, from the local network only. A refusal is `{ "error": "…" }`.

## Rendering a post

This contacts no Ghost and changes nothing, so it needs no key:

```
POST /api/ghost/render
{ "version": { "markdown": "…", "credit": { "provenance": { … } } },
  "live": { "version": { "markdown": "…" }, "markdown": "…" } }
```

`version` takes `markdown`, `stage`, `csl`, `bibtex_content` and `credit`, as `publish_to_ghost` does. `live` is optional, for a post that is already published: the version that it has, and the rendered text that it was published with.

| In the answer | What it is |
|---|---|
| `markdown` | The post's body, for a single Markdown card |
| `rendered_sha256` | The fingerprint of `markdown` |
| `title` | The post's title |
| `excerpt`, `tags` | The same for these. Each is `null` when the source doesn't give it, so that what the post has can stay |
| `credit` | Who the version's `credit` names, or else its source's own `provenance`, whether or not the text says it: `line` (plain text), `names_person` and `credits_ai`. Each is `null` when it isn't known, as while provenance-mcp can't be reached. `null` when there is no credit |
| `slug` | The title as an address, to look for a post that the site may have already. Ghost makes the real address. Empty when the title has no Latin letters or digits |
| `changes_elsewhere` | The first place, as `{ before, after }`, where the version in `live` now comes out in other words than the `markdown` given with it. The post will change there although the source didn't. Otherwise `null` |
| `warnings`, `iasp` | As for `publish_to_ghost` |

## Publishing on the site set up here

- **Only with `Authorization: Bearer <GHOST_PUBLISH_KEY>`** (see [settings](operations.md#settings)). Agents reach this server too, so give them no copy of the key.
- **Only what the person approved is written.** A request names the moment of the post that they saw (`updated_at`) and the text that they approved (`rendered_sha256`). If either is different by now, nothing is written. Ghost keeps that moment in whole seconds, so it can't show a second change within the same second.
- **No email is sent.** Ghost sends one only when a request asks it to, and these don't.

### Publishing a draft

`publish_to_ghost` saved the draft, and a person reviewed it in Ghost. Read its `updated_at` with [`get_ghost_post`](tools.md#get_ghost_post), then:

```
POST /api/ghost/publish
{ "post_id": "…", "updated_at": "2027-01-01T10:00:00.000Z", "rendered_sha256": "…" }
```

`rendered_sha256` is what `publish_to_ghost` returned. Only the post's status changes, so a title, tag or image that someone set in Ghost stays. The answer is the post as `get_ghost_post` gives it.

### Changing a published post

First ask what the new version would write. This changes nothing:

```
POST /api/ghost/prepare
{ "post_id": "…",
  "version": { "markdown": "…", "for": { "kind": "catalogue", "id": "tides" }, "credit": { "provenance": { … } } },
  "live": { "version": { "markdown": "…" }, "rendered_sha256": "…" } }
```

`version` takes `markdown`, `for`, `not_for`, `stage`, `csl`, `bibtex_content` and `credit`, as `publish_to_ghost` does. `live` is optional: the version that the post has now.

| In the answer | What it is |
|---|---|
| `rendered_sha256` | The fingerprint of the text that would be written |
| `details` | The `title`, `excerpt` and `tags` that the post would have |
| `replaces` | The post as it is now, as `get_ghost_post` gives it. Keep it, to see later whether someone edited the post |
| `changes_elsewhere` | The first place, as `{ before, after }`, where `live` no longer comes out in the words that the post has. The post will change there although the source didn't. `null` when there is none, without `live`, or when the post's text isn't the one that `live` names |
| `warnings`, `iasp` | As for `publish_to_ghost` |
| `id`, `title`, `editor_url` | The post, its new title, and where to open it in Ghost |

Once a person has approved that, publish it, with the same `version`:

```
POST /api/ghost/publish
{ "post_id": "…", "updated_at": "…", "rendered_sha256": "…", "version": { … } }
```

The version is rendered again, and has to come out with the same fingerprint. Its text, title, excerpt and tags then replace the post's in one write. The address stays the same. This also works for a post that was unpublished since: it is published with the new text.

## Refusals

| Status | When |
|---|---|
| 400 | The request doesn't have this form |
| 401, 403 | The key is missing or wrong (rendering needs none), or the request didn't come from the local network |
| 409 | What would happen isn't what was approved: the post was changed, scheduled, sent by email only or deleted, or the version comes out differently now. Look again, and have it approved again |
| 422 | Ghost refused or didn't answer, or the version can't be rendered. When Ghost didn't answer a write, the error says that the post may have been saved: read the post before trying again |
| 503 | iasp-mcp has no `GHOST_PUBLISH_KEY`. Rendering a post doesn't need it |
