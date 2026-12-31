# Save rule cases

[`save-rules.json`](save-rules.json) holds the [save rules](../docs/editor-and-resolved-document.md#save-rules) as test cases. An application that stores IASP documents runs them against its own storage: the publishing app against its database, a manuscript editor against files in git.

They are for the application's own save function, the one its editor, its MCP tools and its scripts all use. iasp-mcp stores no documents. [`tests/save-rules.test.ts`](../tests/save-rules.test.ts) runs the cases against a small store in memory, and against copies of it that each break one rule, to show that the cases catch it.

## A case

```json
{
  "id": "stale-base",
  "rule": 2,
  "title": "A save from a version that isn't current is refused, and the answer carries the current one",
  "steps": [
    { "save": { "by": "ana", "base": null, "source": "…", "expect": { "result": "saved", "version": "v1" } } },
    { "save": { "by": "ben", "base": "v1", "source": "…", "expect": { "result": "saved", "version": "v2" } } },
    { "save": { "by": "ana", "base": "v1", "source": "…", "expect": { "result": "stale", "current": "v2" } } }
  ],
  "versions": [{ "source": "…", "saved_by": "ana" }, { "source": "…", "saved_by": "ben" }]
}
```

Each case starts with a document that doesn't exist, and runs its `steps` in order.

| Field | Meaning |
|---|---|
| `rule` | The number of the rule it tests |
| `given.outputs` | `"unavailable"`: make every output, such as Ghost, fail for the whole case |
| `save.by` | Who is signed in |
| `save.base` | The version the save starts from, as `base_version`; `null` for a new document |
| `save.source` or `save.changes` | The whole source, or a list of `{old_text, new_text}` |
| `save.claims` | Extra fields to put in the request, which must have no effect |
| `at_once` | Saves to start together. `expect` says how many succeed and how many are refused as stale, whichever they are |
| `versions` | Every version kept at the end, oldest first. `null` when the case can't say which save won |

`v1`, `v2` and so on stand for whatever the application calls its versions: remember the name that a `saved` step gave, and use it where a later step names it.

## Results

| `result` | What must happen |
|---|---|
| `saved` | There is one more version, and it is now the current one |
| `unchanged` | No version is made. `version` is the current one |
| `stale` | Nothing is stored. The answer carries the current version, `current`, and its source |
| `bad-changes` | Nothing is stored, because the changes can't be applied as given |

After an `at_once` step, check that the store holds exactly one version more than before, and that every refusal carries that version and its source.

A runner should compare sources as exact strings, or as UTF-8 bytes where the store keeps files. The cases use line endings, white space and letters that an editor or a database driver may alter.
