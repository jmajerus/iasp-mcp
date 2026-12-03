# IASP review: open questions

IASP is provisional (scheme version 0.1). Before it is declared stable, it gets a critical review. This file lists the questions that review has to answer. Each entry says what IASP does today and what needs deciding. When a question is settled, remove its entry and record the outcome where it belongs: the vocabulary, the authoring docs, or the code.

The public IRIs under `https://id.linkcite.org/iasp/` are already served. They may still change, though: id.linkcite.org isn't advertised yet, and renaming a term changes its IRI.

## Composition

### `note.bridge`: a delivery role used as a modifier

`bridge` is a delivery role (Axis A). Yet when `note` is already the delivery role, `bridge` is read as a modifier, giving the "bridge note" variant (`docs/authoring.md`). The Lua filter (`iasp-semantics.lua`), the Ghost renderer (`src/ghost.ts`) and `validate_markdown` all apply this rule.

It is the one place where class order matters:
- `note.bridge` is a note with the bridge modifier;
- `bridge.note` is a bridge, with `note` as a second delivery role that `validate_markdown` warns about (`multiple-delivery-roles`).

Everywhere else, the classes on a block form a set and their order carries no meaning.

To decide: is a bridge note its own kind of passage? If so, a single term, or a modifier distinct from the `bridge` role, would remove the exception and the order rule along with it.

### `insight-major`: a precoordinated compound

`insight-major` is one term in the scheme, but authors write it as two classes: `note.insight.major`. `major` means something only next to `insight`: the code treats `major` as a build modifier when `insight` is present.

To decide: make `major` a general emphasis modifier that composes with any term, or keep `insight-major` as a single term and accept that it is precoordinated.

### Modifiers that stand as blocks

`example` and `definition` are modifiers (Axis B), but they can also be used on their own, as in `::: example`. Used that way, they take the place of a delivery role (`STANDALONE_MODIFIER_BLOCKS` in `src/rendering-profile.ts`).

To decide: are they modifiers with a default delivery role, or do they also belong on Axis A?

### Combining structural roles

`validate_markdown` warns when a block names two delivery roles, e.g. `{.chapter .appendix}`.

To decide: is any such pairing valid, such as an "appendix chapter"? If so, one of the pair should be a modifier, or the blocks should be nested.

## Vocabulary

### How delivery roles are ordered

`delivery-order` lists the Core delivery roles in one sequence. It is labelled a listing order: a convention for listing the roles, not a claim about where they occur in a book. Its roles are really ordered by different things:
- structural divisions (`series` ⊃ `part` ⊃ `chapter` ⊃ `section`) by nesting;
- `front-matter`, `endnotes` and `appendix` by position in the book;
- connective and parallel text (`interlude`, `bridge`, `sidebar`, `note`, `footnote`) by nothing at all.

To decide: keep the single listing order, or model the order properly. Two candidates:
- an ordered collection of four tier collections, with only the structural tier ordered (plain SKOS);
- real relations: a nesting property for the structural divisions, and a placement property (front, body, back) matching EPUB's frontmatter, bodymatter and backmatter, which IASP already links to with closeMatch.

Whether the slug `delivery-order` should change too (e.g. to `listing-order`) is undecided. If it changes, iasp-mcp's set slug and docs change with it.

### Second class tokens

Some terms carry two class tokens:
- `front-matter` and `frontmatter`
- `endnotes` and `footnotes`
- `sidebar` and `aside`

To decide, for each: keep both as equals, or mark one as preferred and the other as deprecated. Note that `footnote` is also a separate term, distinct from the `footnotes` token on `endnotes`.

### How a passage's terms are stated in RDF

In rendered HTML, a passage is a `dct:Text` with one `dct:type` per IASP term (`docs/semantic-output.md`). This uses Dublin Core properties rather than properties minted for IASP.

To decide: keep `dct:type`, or mint IASP properties that keep delivery role and modifier apart, e.g. `iasp:deliveryRole` and `iasp:modifier`.

## Publication

### The scheme's description

The scheme's description doesn't yet say that IASP is provisional.

To decide: add that wording until the review is done, or leave the description as it is.

### References to an unpublished source

The `core` collection's description cites "Semantic Vocabulary §6–7", the IASP source text in `iasp_tooling`. That text isn't published, so readers of id.linkcite.org can't follow the reference. (`delivery-order` cited §6 too; that citation is being dropped with its relabelling.)

To decide: publish the source text, say what the sections contain instead of citing them, or drop the reference.
