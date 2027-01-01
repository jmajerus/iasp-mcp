# Publishing to Ghost

Two endpoints let the application where a person approves a text publish it on the Ghost site, and change it once it is published. [iasp-publisher](https://github.com/jmajerus/iasp-publisher) uses them.

They aren't MCP tools, because publishing is a person's decision. The tools for agents, such as [`publish_to_ghost`](tools.md#publish_to_ghost), still write drafts only.

- **Only from the local network**, and only with `Authorization: Bearer <GHOST_PUBLISH_KEY>` (see [settings](operations.md#settings)). Agents reach this server too, so give them no copy of the key.
- **Only what the person approved is written.** A request names the moment of the post that they saw (`updated_at`) and the text that they approved (`rendered_sha256`). If either is different by now, nothing is written. Ghost keeps that moment in whole seconds, so it can't show a second change within the same second.
- **No email is sent.** Ghost sends one only when a request asks it to, and these don't.

Both take `POST` with `application/json`. A refusal is `{ "error": "…" }`.

## Publishing a draft

`publish_to_ghost` saved the draft, and a person reviewed it in Ghost. Read its `updated_at` with [`get_ghost_post`](tools.md#get_ghost_post), then:

```
POST /api/ghost/publish
{ "post_id": "…", "updated_at": "2027-01-01T10:00:00.000Z", "rendered_sha256": "…" }
```

`rendered_sha256` is what `publish_to_ghost` returned. Only the post's status changes, so a title, tag or image that someone set in Ghost stays. The answer is the post as `get_ghost_post` gives it.

## Changing a published post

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
| 401, 403 | The key is missing or wrong, or the request didn't come from the local network |
| 409 | What would happen isn't what was approved: the post was changed, scheduled, sent by email only or deleted, or the version comes out differently now. Look again, and have it approved again |
| 422 | Ghost refused or didn't answer, or the version can't be rendered. When Ghost didn't answer a write, the error says that the post may have been saved: read the post before trying again |
| 503 | iasp-mcp has no `GHOST_PUBLISH_KEY` |
