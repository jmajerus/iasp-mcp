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
 * Under-review cases iasp-mcp knowingly reads differently: why, and the result it gives now. A listed case must give
 * exactly that result, so a fix (or any other change) means updating its entry, and a settled case can't be listed.
 */
const KNOWN_DIFFERENCES: Record<string, { reason: string; result: Element[] }> = {
  "insight-major": {
    reason: "`major` is read as a build modifier next to `insight`, not as part of the term insight-major.",
    result: [{ element: "div", delivery_roles: ["note"], modifiers: ["insight"], other_classes: ["major"] }],
  },
  "label-as-class": {
    reason: "Alternative labels are accepted as class names, so `.orientation` reads as navigation.",
    result: [{ element: "div", delivery_roles: ["note"], modifiers: ["navigation"], other_classes: [] }],
  },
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
  it("lists as known differences only under-review cases, each with a result other than the expected one", () => {
    for (const [id, known] of Object.entries(KNOWN_DIFFERENCES)) {
      const c = cases.find((x) => x.id === id);
      expect(c?.status, `${id} must be an under-review case`).toBe("under-review");
      expect(normalize(known.result)).not.toEqual(normalize(c!.expect));
    }
  });

  for (const c of cases) {
    const known = KNOWN_DIFFERENCES[c.id];
    it(`${c.id} (${c.status}): ${c.title}${known ? " [known difference]" : ""}`, () => {
      const got = normalize(read(c.markdown));
      if (known) expect(got, `${c.id} changed; update or remove its KNOWN_DIFFERENCES entry`).toEqual(normalize(known.result));
      else expect(got).toEqual(normalize(c.expect));
    });
  }
});
