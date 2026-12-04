import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { openDb } from "../src/db.js";
import { classifyClasses, inspectMarkdown } from "../src/markdown.js";

/**
 * IASP's shared conformance cases (conformance/blocks.json in the iasp repository), run through iasp-mcp's reading
 * of the markup. tests/conformance/blocks.json is a copy: refresh it with `npm run conformance:fetch`.
 */
type Element = { element: "div" | "heading"; delivery_roles: string[]; modifiers: string[]; other_classes: string[] };
type Case = { id: string; title: string; status: "settled" | "under-review"; markdown: string; expect: Element[] };

const { cases } = JSON.parse(readFileSync(new URL("conformance/blocks.json", import.meta.url), "utf8")) as {
  cases: Case[];
};

/**
 * Cases iasp-mcp knowingly reads differently, each with the reason. A listed case is checked to still fail, so when
 * one starts to pass, its entry has to be removed.
 */
const KNOWN_DIFFERENCES: Record<string, string> = {
  "insight-major": "`major` is read as a build modifier next to `insight`, not as part of the term insight-major.",
  "label-as-class": "Alternative labels are accepted as class names, so `.orientation` reads as navigation.",
};

type Block = { start_line: number; classes: string[]; headings: Heading[]; children: Block[] };
type Heading = { line: number; classes: string[] };

/** Every marked div and heading, outer before inner, as the cases describe them. */
function read(markdown: string): Element[] {
  const db = openDb(":memory:");
  const inspected = inspectMarkdown(db, { markdown }) as unknown as { blocks: Block[]; top_headings: Heading[] };
  const found: { line: number; element: Element["element"]; classes: string[] }[] = [];
  const walk = (blocks: Block[]) => {
    for (const block of blocks) {
      found.push({ line: block.start_line, element: "div", classes: block.classes });
      for (const h of block.headings) found.push({ line: h.line, element: "heading", classes: h.classes });
      walk(block.children);
    }
  };
  walk(inspected.blocks);
  for (const h of inspected.top_headings) found.push({ line: h.line, element: "heading", classes: h.classes });
  return found
    .filter((f) => f.classes.length > 0)
    .sort((a, b) => a.line - b.line)
    .map(({ element, classes }) => {
      const c = classifyClasses(db, classes);
      return {
        element,
        delivery_roles: c.deliveryRoles,
        modifiers: c.modifiers,
        other_classes: [...c.buildModifiers, ...c.unknownClasses],
      };
    });
}

/** Lists compare as sets: class order carries no meaning. */
const normalize = (elements: Element[]) =>
  elements.map((e) => ({
    element: e.element,
    delivery_roles: [...e.delivery_roles].sort(),
    modifiers: [...e.modifiers].sort(),
    other_classes: [...e.other_classes].sort(),
  }));

describe("IASP conformance cases", () => {
  it("lists only known differences that are cases", () => {
    const ids = new Set(cases.map((c) => c.id));
    expect(Object.keys(KNOWN_DIFFERENCES).filter((id) => !ids.has(id))).toEqual([]);
  });

  for (const c of cases) {
    const known = KNOWN_DIFFERENCES[c.id];
    it(`${c.id} (${c.status}): ${c.title}${known ? " [known difference]" : ""}`, () => {
      const got = normalize(read(c.markdown));
      const want = normalize(c.expect);
      if (known) expect(got, `${c.id} now passes; remove it from KNOWN_DIFFERENCES`).not.toEqual(want);
      else expect(got).toEqual(want);
    });
  }
});
