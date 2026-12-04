import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  CHOOSING_SECTIONS,
  absoluteLinks,
  choosingGuide,
  extractSections,
  syncAuthoringGuide,
} from "../src/authoring-guide.js";
import { openDb } from "../src/db.js";
import { getAuthoringGuide } from "../src/queries.js";

const guide = `# Authoring with IASP

## Start with silence

Intro.

## Choosing a delivery role

| If | Use |
|---|---|
| digression | \`sidebar\` |

## Choosing a modifier

### Moves in the argument

See [the review](review.md#notebridge) and [IASP](https://example.org/x).

## An example

\`\`\`markdown
## Not a section heading
\`\`\`

Done.

## Tools

Tool list.
`;

const fakeFetch = (body: string, status = 200) =>
  (async () => new Response(body, { status })) as unknown as typeof fetch;
const tempFile = (content?: string) => {
  const path = join(mkdtempSync(join(tmpdir(), "iasp-guide-")), "authoring.md");
  if (content !== undefined) writeFileSync(path, content);
  return path;
};

describe("IASP authoring guide", () => {
  it("extracts named sections in order, each up to the next ## heading", () => {
    const text = extractSections(guide, ["Choosing a modifier", "Choosing a delivery role"]);
    expect(text.indexOf("## Choosing a modifier")).toBeLessThan(text.indexOf("## Choosing a delivery role"));
    expect(text).toContain("### Moves in the argument");
    expect(text).not.toContain("Start with silence");
    expect(text).not.toContain("## An example");
  });

  it("doesn't end a section at a ## line inside a code fence", () => {
    const text = extractSections(guide, ["An example"]);
    expect(text).toContain("## Not a section heading");
    expect(text).toContain("Done.");
    expect(text).not.toContain("Tool list.");
  });

  it("names the sections it can't find", () => {
    expect(() => extractSections(guide, ["Choosing a modifier", "Gone"])).toThrow(/"Gone"/);
  });

  it("makes relative links absolute and leaves absolute links and anchors alone", () => {
    expect(absoluteLinks("[r](review.md#x) [a](https://e.org/y) [h](#here)", "https://base/")).toBe(
      "[r](https://base/review.md#x) [a](https://e.org/y) [h](#here)",
    );
  });

  it("serves the choosing topic from the bundled guide, with absolute links", () => {
    const text = choosingGuide();
    for (const heading of CHOOSING_SECTIONS) expect(text).toContain(`## ${heading}`);
    expect(text).toContain("`qualification`");
    expect(text).not.toMatch(/\]\((?!https?:|#)[^)]+\.md/);
  });

  it("refreshes the bundled copy only when it changed", async () => {
    const path = tempFile("old");
    expect((await syncAuthoringGuide({ path, fetchImpl: fakeFetch(guide), apply: false })).outcome).toBe("would-update");
    expect(readFileSync(path, "utf8")).toBe("old");
    expect((await syncAuthoringGuide({ path, fetchImpl: fakeFetch(guide) })).outcome).toBe("updated");
    expect(readFileSync(path, "utf8")).toBe(guide);
    expect((await syncAuthoringGuide({ path, fetchImpl: fakeFetch(guide) })).outcome).toBe("unchanged");
  });

  it("keeps the bundled copy when the fetched guide lacks a served section or the fetch fails", async () => {
    const path = tempFile(guide);
    const renamed = guide.replace("## Choosing a modifier", "## Picking a modifier");
    const refused = await syncAuthoringGuide({ path, fetchImpl: fakeFetch(renamed) });
    expect(refused.outcome).toBe("failed");
    expect(refused.line).toContain('"Choosing a modifier"');
    expect((await syncAuthoringGuide({ path, fetchImpl: fakeFetch("", 404) })).line).toContain("HTTP 404");
    expect(readFileSync(path, "utf8")).toBe(guide);
  });

  it("offers the choosing topic through get_authoring_guide, and points to it from the overview", () => {
    const db = openDb(":memory:");
    const overview = getAuthoringGuide(db, "overview");
    expect(overview.markdown).toContain("topic `choosing`");
    // Term lists come from the store: the class token authors write, not the slug.
    expect(overview.markdown).toContain("`front-matter`");
    expect(overview.markdown).toContain("`insight.major`");
    expect(overview.markdown).toContain("reader navigation (`breadcrumb`");
    const choosing = getAuthoringGuide(db, "choosing");
    expect(choosing.markdown).toContain("## Choosing a modifier");
    expect(choosing.available_topics).toContain("choosing");
  });
});
