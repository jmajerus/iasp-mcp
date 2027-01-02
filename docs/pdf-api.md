# Rendering a PDF

For applications that keep the PDFs of their texts, such as [iasp-publisher](https://github.com/jmajerus/iasp-publisher). An agent uses [`render_document`](tools.md#render_document) instead.

```
POST /api/pdf/render
{ "version": { "markdown": "…", "credit": { "provenance": { … } } } }
```

`version` is the same as when [rendering a Ghost post](ghost-api.md#rendering-a-post), and the PDF cites in the same style as the post.

| In the answer | What it is |
|---|---|
| `title` | The title on its first page |
| `pdf` | The file, in base64 |
| `sha256` | The file's fingerprint. Another render of the same version has another one, because a PDF has the time in it |
| `warnings` | What is missing or was left out, such as a citation with no record |
| `iasp` | Which IASP made it: the vocabulary's place in its change log, and the renderer's commit |

- **From the local network only**, with `application/json`. It changes nothing and keeps no copy, so it needs no key.
- **One at a time.** A short text takes a few seconds, and a book minutes. Other requests are answered meanwhile. A render is stopped after 2 minutes, so let the application wait a little longer than that.
- **A refusal is `{ "error": "…" }`**: 400 for a request that can't be read, 422 for a source that can't be rendered.
