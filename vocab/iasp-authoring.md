# Authoring with IASP

This guide is for anyone marking up writing with IASP: an author, an editor, or an AI agent. It covers how to write the markup, how to combine terms, and how to choose between terms that sound alike. It applies whatever tool you build with.

What each term means is defined in two places, and this guide doesn't repeat them:
- [IASP Core](core.md) defines the 33 Core terms and the thinking behind them.
- [id.linkcite.org/iasp](https://id.linkcite.org/iasp) lists every term in the vocabulary, Core and the rest, with its definition.

How a term *looks* in a PDF, an EPUB or a web page is up to each tool. See [Tools](#tools).

## Start with silence

Nothing in IASP is required. Unmarked text is part of the main flow, and leaving a passage unmarked is always valid.

Mark a passage when naming what it does helps someone:
- a reader, who should know a passage is optional, or a caution, or a pointer elsewhere;
- a collaborator, who should know what you meant the passage to do;
- a tool, which can then style, index or check it.

Leave it unmarked when the prose already makes its job plain, or when the label would only restate the text. If you find yourself marking every paragraph, the markup is standing in for writing.

## Writing the markup

IASP terms are written as Pandoc classes. A term's class name is usually its slug: `note`, `insight`, `case-study`. The exception is `insight-major`, which is written as two classes, `.insight .major` (see [Explaining and supporting](#explaining-and-supporting)).

### Blocks

Wrap a passage in a fenced div and list one class per term:

```markdown
::: {.note .insight}
The rule was never about safety. It was about who gets to decide what counts as safe.
:::
```

### Headings

To mark a whole section, put the classes on its heading:

```markdown
### Why the rule persisted {.section .thesis}
```

### The dotted shorthand

Many examples, including IASP Core's, write terms joined with dots: `::: note.insight`. This is a convenience that only IASP-aware tools understand. Plain Pandoc reads `::: note.insight` as **one** class named `note.insight`, not as `note` and `insight`.

| You write | Plain Pandoc sees | An IASP-aware tool sees |
|---|---|---|
| `::: {.note .insight}` | classes `note`, `insight` | `note`, `insight` |
| `::: note.insight` | class `note.insight` | `note`, `insight` |

Use the brace form when the text has to work everywhere, or when you add anything besides classes. The shorthand is fine for drafts that only IASP tools will read.

### Identifiers and other attributes

The brace form also takes an identifier for cross-references, and attributes:

```markdown
::: {#crumb-legitimacy .note .breadcrumb}
…
:::
```

A long attribute list can be split across lines in the brace form.

### Classes that aren't IASP terms

A block may carry classes that aren't IASP terms, such as a tool's layout hints (`.badge`, `.layout-fullpage`) or build controls (`.draft`, `.final`). These are instructions to a tool, not statements of intent. IASP ignores them, and tools that don't know them ignore them too.

The same goes for what a passage is *about*. IASP terms name what a passage **does**. Its topic is a different kind of statement, and some tools take it separately, e.g. iasp-mcp's `concepts="…"` attribute (see [Proposing new terms](proposing-terms.md#functions-and-topics)).

## Combining terms

A block takes one **delivery role** (how it sits in the flow: `note`, `sidebar`, `bridge`…) and any **modifiers** (what it does: `insight`, `example`, `warning`…).

- **One delivery role** is nearly always enough. Two structural roles on one block (`{.chapter .appendix}`) usually mean the blocks should be nested instead.
- **One or two modifiers** are usually enough. A third is a sign the passage is doing too many jobs, or that the label is doing the prose's work.
- **A delivery role alone is fine.** `::: {.sidebar}` says "optional digression" and nothing more.
- **Write the delivery role first.** This is a convention; class order otherwise carries no meaning. The exception is a note whose modifier is a delivery role's name, `note.bridge`, where order decides which term is the role. It is listed in [the review](review.md#notebridge-a-delivery-role-used-as-a-modifier).

A composition reads as "this *role* functions as a *modifier* here". `note.insight` is a note that offers an insight; it doesn't make insight a kind of note.

Two modifiers, `example` and `definition`, are also used on their own as blocks (`::: {.example}`), with no delivery role. Whether that should stay is also [under review](review.md#modifiers-that-stand-as-blocks).

## Choosing a delivery role

| If the passage… | Use |
|---|---|
| is a digression or parallel track the reader may skip | `sidebar` |
| is a short aside lifted out of the flow | `callout` |
| is tied to one point in the text and supports it from the side | `note` |
| is a footnote: tied to one spot, read on demand | `footnote` |
| carries the reader from one part of the argument to the next | `bridge` |
| deliberately pauses the argument or shifts its tone | `interlude` |
| is a quotation set at the head of a part, chapter or section | `epigraph` |
| stands outside the main argument altogether | `appendix` |

`part`, `chapter`, `section` and `series` mark the structure of a book. Most writing gets its structure from headings and files, so add these only where a tool needs them stated.

## Choosing a modifier

These are the distinctions that most often cause hesitation. Each follows the term's definition in the vocabulary.

### Moves in the argument

| Terms | The difference |
|---|---|
| `thesis` · `claim` | A thesis is the central claim of the piece or section. A claim supports it. |
| `counterpoint` · `qualification` · `contrast` | A counterpoint gives a view that opposes or differs from yours. A qualification limits or adds nuance to your own claim. A contrast is a short compare-and-contrast that clarifies two frameworks. |
| `synthesis` · `integration` | A synthesis draws several strands into one takeaway for the reader. An integration tells the reader *how* to combine frameworks themselves. |
| `implication` · `reflection` · `provocation` | An implication follows from the argument. A reflection pauses to interpret or contemplate it. A provocation is meant to unsettle. |

### Explaining and supporting

| Terms | The difference |
|---|---|
| `example` · `case-study` · `analogy` | An example illustrates concretely. A case study is an extended real-world instance. An analogy explains by comparison with something else. |
| `background` · `context` | Background is what the reader needs to know to follow the passage. Context sets the scene the passage should be read in. The two are close; see [the alignment draft](alignment.md#exposition-and-support) for a sharper line. |
| `definition` · `gloss` | A definition says what a term means. A gloss is a brief explanatory note. |
| `insight` · `insight-major` · `idea` | An insight is a moment of realization or reframing; `insight-major` (written `.insight .major`) gives one more weight. An idea is a suggestion offered in passing. |
| `methodology` · `usage` · `diagnostic` · `checklist` | Methodology explains how the analysis was done. Usage tells the reader how to apply an idea. A diagnostic helps the reader recognize a pattern. A checklist lists criteria to check against. |

### Alerting the reader, and declaring a stance

| Terms | The difference |
|---|---|
| `warning` · `caution` · `misuse` · `notice` | A warning flags risk, harm or a moral hazard. A caution advises against overreach. Misuse flags a common misreading, or a way the idea could be turned into a weapon. A notice is framing information the reader shouldn't miss. |
| `qualification` · `limitation` · `scope` | A qualification adds nuance to a particular claim. A limitation states a known constraint on the work. Scope draws the boundary: where the argument applies and what evidence it rests on. |
| `assumption` · `uncertainty` · `disclosure` · `reflexive` | An assumption declares a premise. Uncertainty admits how sure you are. A disclosure is a transparency note: what the author is making known, such as assumptions or limits. Reflexive turns the analysis back on the author or reader. |
| `responsibility` | Frames who is accountable. |

### Guiding the reader

| Terms | The difference |
|---|---|
| `prelude` · `closing` | A prelude prepares the reader for what follows. A closing ends a section or piece with a reflection. |
| `transition` · `bridge` | A transition marks a hand-off, a shift of scene or a pivot, as a modifier. A bridge is a whole passage of connective text, as a delivery role. |
| `navigation` · `breadcrumb` | Navigation orients the reader: where they are and where they're going. A breadcrumb points back to where an idea was introduced, or forward to where it continues. Whether it should also point to outside reading is [under review](review.md#what-breadcrumb-points-to). |

If no term fits, write the passage unmarked. If the same gap keeps recurring, it may be a missing term: see [Proposing new terms](proposing-terms.md).

## An example

Unmarked:

```markdown
Before going further, a word about sources. Most of what follows draws on court records,
which describe what institutions did, not why.

Consider the 1974 ruling…
```

Marked:

```markdown
::: {.note .scope}
Most of what follows draws on court records, which describe what institutions did, not why.
:::

::: {.sidebar .case-study}
### The 1974 ruling
…
:::
```

The note says where the evidence stops (`scope`, not `limitation`: it bounds the argument rather than admitting a flaw in it). The case study is optional to the main line, so it goes in a sidebar. The opening phrase "Before going further, a word about sources" isn't needed once the markup says what the passage is.

## Tools

Two tools implement IASP. Each documents how it renders the terms, which extra classes it accepts, and how to check markup:

- [iasp-mcp](https://github.com/jmajerus/iasp-mcp) ([its rendering guide](https://github.com/jmajerus/iasp-mcp/blob/main/docs/authoring.md)): an MCP server that composes, validates and renders IASP markup, for authoring clients and agents.
- [iasp-build](https://github.com/jmajerus/iasp-build) ([its quick start](https://github.com/jmajerus/iasp-build/blob/main/docs/Authoring%20Quick%20Start.md)): a Python CLI that builds multi-chapter manuscripts to PDF, EPUB and more.
