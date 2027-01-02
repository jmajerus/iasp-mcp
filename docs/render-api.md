# Rendering a version in a format

For applications that keep what is made of their texts, such as [iasp-publisher](https://github.com/jmajerus/iasp-publisher). An agent uses [`render_document`](tools.md#render_document) instead, and a Ghost post has [a request of its own](ghost-api.md#rendering-a-post).

```
POST /api/render
{ "format": "pdf", "version": { "markdown": "…", "credit": { "provenance": { … } } } }
```

| `format` | What it makes |
|---|---|
| `md` | Plain Markdown, for a wiki or another place that takes it. Boxes are quotations under their name, citations are footnotes, and the title is left out of the text |
| `pdf` | A PDF to read on a screen |

Another of `render_document`'s formats takes one line in [`src/format-render.ts`](../src/format-render.ts).

`version` is the same as for a Ghost post, and every format cites in the same style as the post.

| In the answer | What it is |
|---|---|
| `content` | The text, or the file in base64. `encoding` says which: `utf8` or `base64` |
| `media_type`, `extension` | For saving or sending the file |
| `title`, `excerpt`, `tags` | For a place that has fields for them. Each is `null` when the source doesn't give it |
| `sha256` | The content's fingerprint. Each render of a PDF has another one, because a PDF has the time in it |
| `warnings` | What is missing or was left out, such as a citation with no record |
| `format`, `iasp` | The format, and which IASP made it: the vocabulary's place in its change log, and the renderer's commit |

- **From the local network only**, with `application/json`. It changes nothing and keeps no copy, so it needs no key.
- **One at a time.** Markdown takes a moment, the PDF of a short text a few seconds, and a book's minutes. Other requests are answered meanwhile. A render is stopped after 2 minutes, so let the application wait a little longer than that.
- **A refusal is `{ "error": "…" }`**: 400 for a request that can't be read, 422 for a source that can't be rendered.
