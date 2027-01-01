import { existsSync, linkSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { renderCleanMarkdown, renderGhostMarkdown } from "../src/ghost.js";
import { termPublicUrl } from "../src/provenance.js";
import { detectToolchain, renderDocument, resolveOutputDir } from "../src/render.js";

describe("end-to-end rendering pipeline (Ghost, HTML, PDF, EPUB)", () => {
  it("takes the term-link base from the render's env, not the process: left out when unset or off", async () => {
    const tmp = mkdtempSync(join(tmpdir(), "iasp-termbase-"));
    const markdown = '::: {.note .insight concepts="human-work:curiosity"}\nA point about curiosity.\n:::\n';
    // process.env has TERMINOLOGY_PUBLIC_URL (tests/setup.ts); each render below must ignore it.
    const env = (value?: string) => {
      const { TERMINOLOGY_PUBLIC_URL: _ignored, ...rest } = process.env;
      return value === undefined ? rest : { ...rest, TERMINOLOGY_PUBLIC_URL: value };
    };
    try {
      for (const setting of [undefined, "off"]) {
        const bare = await renderDocument({ markdown, formats: ["ghost", "html"], outputDir: tmp, returnContent: true, env: env(setting) });
        for (const a of bare.artifacts) {
          // IASP IRIs are permanent and resolve on their own; only external concepts need the base.
          expect(a.content, `${a.format} with ${setting}`).toContain('<span property="dct:type" resource="https://id.linkcite.org/iasp/insight"></span>');
          expect(a.content, `${a.format} with ${setting}`).toContain('<span property="dct:subject" resource="urn:quote-mcp:concept:human-work:curiosity"></span>');
          expect(a.content, `${a.format} with ${setting}`).not.toMatch(/data-(?:iasp|concept)-terms=/);
        }
      }
      const linked = await renderDocument({
        markdown,
        formats: ["ghost", "html"],
        outputDir: tmp,
        returnContent: true,
        env: env("https://terms.example.net/"),
      });
      for (const a of linked.artifacts) {
        expect(a.content, a.format).toContain('data-concept-terms="https://terms.example.net/api/schemes/human-work/slugs/curiosity"');
        expect(a.content, a.format).toContain('<span property="dct:type" resource="https://id.linkcite.org/iasp/insight"></span>');
        expect(a.content, a.format).not.toContain("data-iasp-terms=");
        expect(a.content, a.format).not.toContain("vocabulary.example.org");
      }
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  it("names IASP terms by their permanent IRI whatever TERMINOLOGY_PUBLIC_URL is", () => {
    expect(termPublicUrl("iasp", "note", {})).toBe("https://id.linkcite.org/iasp/note");
    expect(termPublicUrl("iasp", "note", { TERMINOLOGY_PUBLIC_URL: "https://terms.example.net" })).toBe("https://id.linkcite.org/iasp/note");
    expect(termPublicUrl("human-work", "curiosity", {})).toBeUndefined();
    expect(termPublicUrl("human-work", "curiosity", { TERMINOLOGY_PUBLIC_URL: "https://terms.example.net/" })).toBe(
      "https://terms.example.net/api/schemes/human-work/slugs/curiosity",
    );
  });

  it("turns heading attributes into Ghost anchors and RDFa, drops them in md, and matches the HTML render's ids", async () => {
    const markdown = [
      "## A section",
      "",
      "Intro, see [the kept one](#keep-me).",
      "",
      "## A section {.bridge .reflection}",
      "",
      "### Kept id {#keep-me .unnumbered}",
      "",
      "```markdown",
      "## Not a heading {.note}",
      "```",
      "",
    ].join("\n");
    const ghost = renderGhostMarkdown(markdown, { termBase: null });
    expect(ghost).not.toContain("{.bridge"); // no literal attribute block on a heading
    expect(ghost).not.toContain("{#keep-me");
    expect(ghost).toContain("## A section\n"); // a plain heading is untouched
    expect(ghost).toContain('## <span id="a-section-1"></span>A section');
    expect(ghost).toContain(
      '<div prefix="dct: http://purl.org/dc/terms/" typeof="dct:Text" resource="#a-section-1">\n' +
        '<span property="dct:type" resource="https://id.linkcite.org/iasp/bridge"></span>\n' +
        '<span property="dct:type" resource="https://id.linkcite.org/iasp/reflection"></span>\n</div>',
    );
    expect(ghost).toContain('### <span id="keep-me"></span>Kept id');
    expect(ghost).toContain("## Not a heading {.note}"); // code is left alone

    const md = renderCleanMarkdown(markdown, { termBase: null });
    expect(md).toContain("## A section\n\nIntro");
    expect(md).toMatch(/^## A section$/m);
    expect(md).toContain("### Kept id\n");
    expect(md).toContain("## Not a heading {.note}");

    // The Ghost anchor is the id the HTML render gives the same heading.
    const tmp = mkdtempSync(join(tmpdir(), "iasp-heading-ids-"));
    try {
      const html = (await renderDocument({ markdown, formats: ["html"], outputDir: tmp, returnContent: true })).artifacts[0].content!;
      expect(html).toMatch(/<h2[^>]*id="a-section-1"[^>]*>A section<\/h2>/);
      expect(html).toContain('resource="#a-section-1"');
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  it("renders a block that names note and bridge as a bridge, and insight-major alike in both spellings", async () => {
    const styleOf = (fence: string) =>
      /data-iasp-style="([^"]+)"/.exec(renderGhostMarkdown(`${fence}\nText.\n:::\n`, { termBase: null }))?.[1];
    expect(styleOf("::: {.note .bridge}")).toBe("bridge");
    expect(styleOf("::: {.bridge .note}")).toBe("bridge");
    expect(styleOf("::: {.note .insight .major}")).toBe("insight-major");
    expect(styleOf("::: {.note .insight-major}")).toBe("insight-major");

    const tmp = mkdtempSync(join(tmpdir(), "iasp-class-names-"));
    try {
      const html = (
        await renderDocument({
          markdown: [
            "::: {.note .insight-major}\nOne term.\n:::",
            "::: {.front-matter}\nFraming.\n:::",
            "::: {.back-matter}\nClosing.\n:::",
            "::: {.endnotes}\nNotes.\n:::",
            "::: {.note .orientation}\nNot a term.\n:::",
          ].join("\n\n"),
          formats: ["html"],
          outputDir: tmp,
          returnContent: true,
        })
      ).artifacts[0].content!;
      expect(html).toContain('data-iasp-modifiers="insight-major"');
      for (const type of ["frontmatter", "backmatter", "footnotes"]) expect(html, type).toContain(`epub:type="${type}"`);
      expect(html).not.toContain("iasp/navigation");
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  it("records both delivery roles of a block that names two, whatever the class order", async () => {
    const tmp = mkdtempSync(join(tmpdir(), "iasp-two-roles-"));
    try {
      for (const classes of [".note .bridge", ".bridge .note"]) {
        const { artifacts } = await renderDocument({
          markdown: `::: {${classes}}\nText.\n:::\n`,
          formats: ["ghost", "html"],
          outputDir: tmp,
          returnContent: true,
        });
        for (const a of artifacts) {
          expect(a.content, `${a.format} ${classes}`).toContain('data-iasp-delivery="bridge note"');
          expect(a.content, `${a.format} ${classes}`).toContain(
            '<span property="dct:type" resource="https://id.linkcite.org/iasp/bridge"></span>\n' +
              '<span property="dct:type" resource="https://id.linkcite.org/iasp/note"></span>',
          );
        }
      }
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  it("puts a heading's RDFa in a block after it, so the table of contents doesn't copy it", async () => {
    const tmp = mkdtempSync(join(tmpdir(), "iasp-heading-rdfa-"));
    try {
      const out = await renderDocument({
        markdown: "## A section {#a-section .bridge .reflection}\n\nBody.\n",
        formats: ["html"],
        outputDir: tmp,
        returnContent: true,
      });
      const html = out.artifacts[0].content!;
      expect(html).toMatch(/<h2[^>]*id="a-section"[^>]*>A section<\/h2>/);
      expect(html).toContain(
        '<div prefix="dct: http://purl.org/dc/terms/" typeof="dct:Text" resource="#a-section">\n' +
          '<span property="dct:type" resource="https://id.linkcite.org/iasp/bridge"></span>\n' +
          '<span property="dct:type" resource="https://id.linkcite.org/iasp/reflection"></span>\n</div>',
      );
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  it("renders the demo essay to clean Markdown (md), Ghost Markdown, and standalone HTML, respecting final vs draft stage", async () => {
    const tmp = mkdtempSync(join(tmpdir(), "iasp-render-"));
    try {
      const finalBuild = await renderDocument({
        source: "demo",
        formats: ["md", "ghost", "html"],
        outputDir: tmp,
        stage: "final",
        returnContent: true,
      });

      const mdArtifact = finalBuild.artifacts.find((a) => a.format === "md")!;
      const ghostArtifact = finalBuild.artifacts.find((a) => a.format === "ghost")!;
      const htmlArtifact = finalBuild.artifacts.find((a) => a.format === "html")!;

      expect(mdArtifact.content).toContain("> **◈ PRELUDE**");
      expect(mdArtifact.content).toContain("> **≡ DEFINITION**");
      expect(mdArtifact.content).toContain("> ⇆ **Structural markup vs. authoring intent:**");
      expect(mdArtifact.content).toContain("> **◇ AI DISCLOSURE**");
      expect(mdArtifact.content).toContain("Included Fragment (`lexical-precision-sidebar.md`)");
      expect(mdArtifact.content).not.toContain("<div style=");
      expect(mdArtifact.content).not.toContain("</div>");
      expect(mdArtifact.content).not.toContain("Draft-only working note:");

      expect(ghostArtifact.content).toContain("AI DISCLOSURE");
      // Classed for the site stylesheet, and styled inline for email and the Ghost editor.
      expect(ghostArtifact.content).toContain("data-iasp-style=\"ai\" style=\"background-color: ");
      expect(ghostArtifact.content).toContain("<div class=\"iasp-badge\" style=\"display: inline-block;");
      // Postcoordinated RDFa: the passage links to every term it composes, none primary.
      expect(ghostArtifact.content).toContain("prefix=\"dct: http://purl.org/dc/terms/\" typeof=\"dct:Text\"");
      expect(ghostArtifact.content).toContain("<span property=\"dct:type\" resource=\"https://id.linkcite.org/iasp/note\"></span>\n<span property=\"dct:type\" resource=\"https://id.linkcite.org/iasp/insight-major\"></span>");
      expect(ghostArtifact.content).not.toContain("typeof=\"Concept\"");
      expect(ghostArtifact.content).not.toContain("skos/core#");
      expect(ghostArtifact.content).toContain("data-iasp-delivery=\"note\"");
      expect(ghostArtifact.content).toContain("data-iasp-modifiers=\"insight-major\"");
      expect(ghostArtifact.content).not.toContain("data-iasp-concepts=");
      expect(ghostArtifact.content).not.toContain("data-iasp-terms=");
      expect(ghostArtifact.content).toContain("Included Fragment (`lexical-precision-sidebar.md`)");
      expect(ghostArtifact.content).toContain("Takeaway:");
      expect(ghostArtifact.content).not.toContain("Draft-only working note:");

      expect(htmlArtifact.content).toContain("epub:type=\"note\"");
      // Postcoordinated RDFa: the passage links to every term it composes, none primary.
      expect(htmlArtifact.content).toContain("prefix=\"dct: http://purl.org/dc/terms/\" typeof=\"dct:Text\"");
      expect(htmlArtifact.content).toContain("<span property=\"dct:type\" resource=\"https://id.linkcite.org/iasp/note\"></span>\n<span property=\"dct:type\" resource=\"https://id.linkcite.org/iasp/insight-major\"></span>");
      expect(htmlArtifact.content).not.toContain("typeof=\"Concept\"");
      expect(htmlArtifact.content).not.toContain("skos/core#");
      expect(htmlArtifact.content).toContain("data-iasp-delivery=\"note\"");
      expect(htmlArtifact.content).toContain("data-iasp-modifiers=\"insight-major\"");
      expect(htmlArtifact.content).not.toContain("data-iasp-concepts=");
      expect(htmlArtifact.content).not.toContain("data-iasp-terms=");
      expect(htmlArtifact.content).toContain("Included Fragment");
      expect(htmlArtifact.content).not.toContain("Draft-only working note:");

      const interopBuild = await renderDocument({
        source: "interop",
        formats: ["md", "ghost", "html"],
        outputDir: tmp,
        stage: "final",
        returnContent: true,
      });
      const interopMd = interopBuild.artifacts.find((a) => a.format === "md")!;
      const interopGhost = interopBuild.artifacts.find((a) => a.format === "ghost")!;
      const interopHtml = interopBuild.artifacts.find((a) => a.format === "html")!;
      expect(interopMd.content).toContain("> **◇ AI DISCLOSURE**");
      expect(interopHtml.content).toContain("class=\"csl-entry\"");
      expect(interopHtml.content).toContain("id=\"ref-montalion2024learning\"");
      expect(interopHtml.content).toContain("id=\"ref-brotherton2015suspicious\"");
      // External vocabulary concepts & quote provenance retained on HTML and Ghost blocks
      expect(interopHtml.content).toContain("data-quote-id=\"831\"");
      expect(interopHtml.content).toContain("data-concepts=\"human-work:confirmation-bias\"");
      expect(interopHtml.content).toContain("data-concepts=\"human-work:curiosity human-work:learning\"");
      expect(interopHtml.content).toContain("https://vocabulary.example.org/api/schemes/human-work/slugs/confirmation-bias");
      // Topics are dct:subject links, not `about` (which would make the topic the subject of the passage's statements).
      for (const a of [interopHtml, interopGhost]) {
        expect(a.content, a.format).toContain('<span property="dct:subject" resource="urn:quote-mcp:concept:human-work:curiosity"></span>');
        expect(a.content, a.format).not.toMatch(/ about="/);
        expect(a.content, a.format).not.toContain("data-concept-uris=");
      }
      expect(interopGhost.content).toContain("data-quote-id=\"831\"");
      expect(interopGhost.content).toContain("data-concepts=\"human-work:confirmation-bias\"");
      expect(interopGhost.content).toContain("data-concepts=\"human-work:curiosity human-work:confirmation-bias\"");

      const draftBuild = await renderDocument({
        source: "demo",
        formats: ["md", "ghost", "html"],
        outputDir: tmp,
        stage: "draft",
        returnContent: true,
      });
      const draftMd = draftBuild.artifacts.find((a) => a.format === "md")!;
      const draftGhost = draftBuild.artifacts.find((a) => a.format === "ghost")!;
      const draftHtml = draftBuild.artifacts.find((a) => a.format === "html")!;
      expect(draftMd.content).toContain("Draft-only working note:");
      expect(draftMd.content).not.toContain("Takeaway:");
      expect(draftGhost.content).toContain("Draft-only working note:");
      expect(draftGhost.content).not.toContain("Takeaway:");
      expect(draftHtml.content).toContain("Draft-only working note:");
      expect(draftHtml.content).not.toContain("Takeaway:");
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  it("renders the demo essay to EPUB and XeLaTeX PDF when pandoc and xelatex are installed", async () => {
    const tc = detectToolchain();
    if (!tc.pandoc.available || !tc.xelatex.available) return;

    const tmp = mkdtempSync(join(tmpdir(), "iasp-pdf-epub-"));
    try {
      const res = await renderDocument({
        source: "demo",
        formats: ["pdf", "epub"],
        outputDir: tmp,
        validateEpub: tc.epubcheck.available,
      });

      const pdf = res.artifacts.find((a) => a.format === "pdf")!;
      const epub = res.artifacts.find((a) => a.format === "epub")!;

      expect(pdf.bytes).toBeGreaterThan(5000);
      expect(existsSync(join(tmp, "essay-on-attentive-reading.pdf"))).toBe(true);
      const pdfHeader = readFileSync(join(tmp, "essay-on-attentive-reading.pdf")).subarray(0, 5).toString("ascii");
      expect(pdfHeader).toBe("%PDF-");

      expect(epub.bytes).toBeGreaterThan(1000);
      if (tc.epubcheck.available) {
        expect(epub.epubcheck_passed).toBe(true);
      }
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  }, 60_000);
});

describe("renders at the same time", () => {
  it("each have their own bibliography", async () => {
    const outputDir = mkdtempSync(join(tmpdir(), "iasp-at-once-"));
    try {
      const names = ["Ash", "Birch", "Cedar", "Elm"];
      const contents = await Promise.all(
        names.map(async (name) => {
          const bibtexContent = `@book{same2020, author = {${name}, Ana}, title = {On ${name}}, year = {2020}, publisher = {Example}}`;
          const { artifacts } = await renderDocument({ markdown: "# A title\n\nA claim [@same2020].\n", bibtexContent, formats: ["ghost"], outputDir, returnContent: true, env: {} });
          return artifacts[0].content!;
        }),
      );
      names.forEach((name, i) => expect(contents[i]).toContain(`On ${name}`));
      expect(readdirSync(outputDir).filter((f) => f.startsWith(".tmp-"))).toEqual([]);
    } finally {
      rmSync(outputDir, { recursive: true, force: true });
    }
  });
});

describe("render output directory", () => {
  it("resolves a relative output_dir inside IASP_RENDER_DIR and refuses '..' escapes", async () => {
    const base = mkdtempSync(join(tmpdir(), "iasp-outdir-"));
    const previous = process.env.IASP_RENDER_DIR;
    process.env.IASP_RENDER_DIR = base;
    try {
      expect(resolveOutputDir("/opt/iasp-mcp/current")).toBe(base);
      expect(resolveOutputDir("/opt/iasp-mcp/current", "glass/office")).toBe(join(base, "glass/office"));
      expect(resolveOutputDir("/opt/iasp-mcp/current", "a/../b")).toBe(join(base, "b"));
      expect(resolveOutputDir("/opt/iasp-mcp/current", "/srv/elsewhere")).toBe("/srv/elsewhere");
      expect(() => resolveOutputDir("/opt/iasp-mcp/current", "../outside")).toThrow(/escapes the render directory/);
      expect(() => resolveOutputDir("/opt/iasp-mcp/current", "a/../../outside")).toThrow(/escapes the render directory/);

      const build = await renderDocument({ markdown: "# T\n\nBody.\n", formats: ["md"], outputDir: "verify", outputBasename: "t" });
      expect(existsSync(join(base, "verify", "t.md"))).toBe(true);
      expect(build.artifacts[0].output_path).toBe(join(base, "verify", "t.md"));
      await expect(renderDocument({ markdown: "x", formats: ["md"], outputDir: "../escape" })).rejects.toThrow(/escapes/);
    } finally {
      if (previous === undefined) delete process.env.IASP_RENDER_DIR;
      else process.env.IASP_RENDER_DIR = previous;
      rmSync(base, { recursive: true, force: true });
    }
  });
});

describe("render output names", () => {
  it("never overwrites the source when the output is written beside it", async () => {
    const dir = mkdtempSync(join(tmpdir(), "iasp-collide-"));
    try {
      const source = join(dir, "review.md");
      const text = "# Review\n\nBody.\n";
      writeFileSync(source, text, "utf8");
      const build = await renderDocument({ source, formats: ["md", "ghost"], outputDir: dir });
      expect(readFileSync(source, "utf8")).toBe(text);
      const md = build.artifacts.find((a) => a.format === "md")!;
      expect(md.output_path).toBe(join(dir, "review-rendered.md"));
      expect(md.warnings[0]).toMatch(/would have overwritten the source review\.md/);
      expect(build.artifacts.find((a) => a.format === "ghost")!.output_path).toBe(join(dir, "review-ghost.md"));
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("render output names: same file, other name", () => {
  it("treats another name for the source file as the source (as on a case-insensitive filesystem)", async () => {
    const dir = mkdtempSync(join(tmpdir(), "iasp-collide-case-"));
    try {
      const source = join(dir, "Review.md");
      const text = "# Review\n\nBody.\n";
      writeFileSync(source, text, "utf8");
      // The lower-cased default stem names the source's own file, as `review.md` would on macOS or Windows.
      linkSync(source, join(dir, "review.md"));
      const build = await renderDocument({ source, formats: ["md"], outputDir: dir });
      expect(readFileSync(source, "utf8")).toBe(text);
      expect(build.artifacts[0].output_path).toBe(join(dir, "review-rendered.md"));

      // The fallback name can be another link to the source as well: it is skipped too.
      rmSync(join(dir, "review-rendered.md"));
      linkSync(source, join(dir, "review-rendered.md"));
      const again = await renderDocument({ source, formats: ["md"], outputDir: dir });
      expect(readFileSync(source, "utf8")).toBe(text);
      expect(again.artifacts[0].output_path).toBe(join(dir, "review-rendered-2.md"));
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("quote markers in the Ghost exporter", () => {
  const ghost = (md: string) => renderGhostMarkdown(md, { mode: "ghost" });

  it("binds a marker only to the block right after it", () => {
    const out = ghost(
      [
        "<!-- quote 884 -->",
        'A run-in paragraph that quotes "the marked words" [@collet2018zero, p. 241].',
        "",
        "::: {.note .scope}",
        "What was read in full.",
        ":::",
        "",
        "<!-- quote 7 -->",
        "",
        "## A heading",
        "",
        "A paragraph after the heading.",
      ].join("\n"),
    );
    expect(out.match(/data-quote-id=/g)).toHaveLength(1);
    expect(out).toMatch(/<div class="iasp-quote"[^>]*data-quote-id="884"[^>]*>\n\nA run-in paragraph/);
    const scope = out.split("\n").find((l) => l.includes('class="iasp-box note scope'))!;
    expect(scope).not.toContain("data-quote-id");
  });

  it("ends a run-in where Ghost ends the paragraph, and wraps one that opens with inline HTML", () => {
    for (const next of ["## A heading", "- a list item", "1. an ordered item", "> a block quote", "<div>raw block</div>", "***"]) {
      const out = ghost(["<!-- quote 5 -->", "A run-in paragraph", "that wraps a line.", next].join("\n"));
      expect(out, next).toMatch(/data-quote-id="5"[^>]*>\n\nA run-in paragraph\nthat wraps a line\.\n\n<\/div>\n/);
    }
    // A wrapped line that only looks like a list number stays in the paragraph, as CommonMark keeps it.
    expect(ghost(["<!-- quote 5 -->", "It began in", "1999. Then it ended."].join("\n"))).toMatch(/1999\. Then it ended\.\n\n<\/div>/);

    // `---` or `===` under the lines makes them a Setext heading, not a quoted passage: left whole and unwrapped.
    for (const underline of ["---", "==="]) {
      const heading = ghost(["<!-- quote 5 -->", "A marked heading", underline, "", "Body."].join("\n"));
      expect(heading, underline).not.toContain("data-quote-id");
      expect(heading, underline).toContain(`A marked heading\n${underline}\n`);
    }
    // A spaced `- - -` is a thematic break, which does end the paragraph.
    expect(ghost(["<!-- quote 5 -->", "A run-in paragraph.", "- - -"].join("\n"))).toMatch(/A run-in paragraph\.\n\n<\/div>\n- - -/);

    const inline = ghost(["<!-- quote 6 -->", "<em>Quoted words</em> open this paragraph [@k, p. 1]."].join("\n"));
    expect(inline).toMatch(/data-quote-id="6"[^>]*>\n\n<em>Quoted words<\/em>/);
  });

  it("wraps one block once per stacked marker, the first outermost", () => {
    const out = ghost(["<!-- quote 891 -->", "<!-- quote 892 -->", "> Two saved quotes in one block.", "", "Next paragraph."].join("\n"));
    expect(out).toMatch(/data-quote-id="891"[^>]*>\n\n<div [^>]*data-quote-id="892"[^>]*>\n\n> Two saved quotes/);
    expect(out).toMatch(/<\/div>\n\n<\/div>\n\nNext paragraph\./);
  });

  it("does the same in the HTML filter", async () => {
    if (!detectToolchain().pandoc.available) return;
    const dir = mkdtempSync(join(tmpdir(), "iasp-markers-"));
    try {
      const md = ["Intro.", "", "<!-- quote 891 -->", "<!-- quote 892 -->", "A paragraph with two quotes.", "", "<!-- quote 7 -->", "", "## Heading", "", "After the heading."].join("\n");
      const build = await renderDocument({ markdown: md, formats: ["html"], outputDir: dir, returnContent: true });
      const html = build.artifacts[0].content!;
      expect(html).toMatch(/data-quote-id="891"[^>]*>\s*<div class="iasp-quote" data-quote-id="892"[^>]*>\s*<p>A paragraph with two quotes/);
      expect(html).not.toContain('data-quote-id="7"');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("epigraph and interlude in the Ghost exporter", () => {
  const ghost = (md: string) => renderGhostMarkdown(md, { mode: "ghost" });
  const clean = (md: string) => renderCleanMarkdown(md);

  it("sets an epigraph apart from body quotations, without a blockquote", () => {
    const out = ghost(["::: {.epigraph}", "> The more strictly we are watched.", ">", "> — Bentham", ":::"].join("\n"));
    expect(out).toMatch(/<div class="iasp-epigraph epigraph"[^>]*data-iasp-delivery="epigraph"[^>]*role="doc-epigraph" style="[^"]*text-align: right;[^"]*">/);
    expect(out).toContain("https://id.linkcite.org/iasp/epigraph");
    expect(out).toContain("\n\nThe more strictly we are watched.\n\n— Bentham\n\n</div>");
    expect(out).not.toMatch(/^>/m);
  });

  it("keeps a quote marker's attributes on the epigraph", () => {
    const out = ghost(["<!-- quote 829 -->", "::: {.epigraph}", "Words.", "", "— Someone [@key, p. 1]", ":::"].join("\n"));
    expect(out).toMatch(/<div class="iasp-epigraph epigraph"[^>]*data-quote-id="829"[^>]*role="doc-epigraph"/);
  });

  it("keeps the epigraph a plain blockquote in clean Markdown", () => {
    const out = clean(["::: {.epigraph}", "> Words.", ">", "> — Someone", ":::"].join("\n"));
    expect(out).toContain("> Words.\n>\n> — Someone");
    expect(out).not.toContain("<div");
  });

  it("gives an interlude a centred break and an indented italic passage", () => {
    const out = ghost(["::: {.interlude .reflection}", "A pause.", "", "Second paragraph.", ":::"].join("\n"));
    expect(out).toMatch(/<div class="iasp-interlude interlude reflection"[^>]*data-iasp-delivery="interlude"/);
    expect(out).toContain("https://id.linkcite.org/iasp/interlude");
    expect(out).toMatch(/<div class="iasp-interlude[^>]* style="[^"]*font-style: italic;/);
    expect(out).toMatch(/<p class="iasp-interlude-break" aria-hidden="true" style="[^"]*">⁂<\/p>\n\nA pause\.\n\nSecond paragraph\.\n\n<\/div>/);
  });

  it("sets an interlude between scene breaks in clean Markdown", () => {
    expect(clean(["::: {.interlude}", "A pause.", ":::"].join("\n"))).toContain("* * *\n\nA pause.\n\n* * *");
  });
});

describe("draft and final content in the Ghost and clean Markdown exporters", () => {
  const md = (markdown: string, stage: "final" | "draft" = "final") =>
    renderCleanMarkdown(markdown, { stage, termBase: null }).trim();
  const ghost = (markdown: string) => renderGhostMarkdown(markdown, { termBase: null });

  it("leaves out draft blocks and headings, however they are written", () => {
    for (const block of [
      "::: {.draft}\nSECRET\n:::",
      "::: draft\nSECRET\n:::",
      "::: {.note .insight .Draft}\nSECRET\n:::",
      "::: {.final .draft}\nSECRET\n:::",
      "::: {.draft} SECRET :::",
      "::: {.draft} :::\nSECRET\n:::",
      ":::: {.draft}\nSECRET\n\n::: {.note}\nSECRET\n:::\n\nSECRET\n::::",
      '::: {.include .draft path="demo/fragments/lexical-precision-sidebar.md"}\n:::',
      "## SECRET {#id .draft}",
    ]) {
      const source = `Before.\n\n${block}\n\nAfter.`;
      expect(md(source), block).toBe("Before.\n\nAfter.");
      expect(ghost(source).replace(/\s+/g, " ").trim(), block).toBe("Before. After.");
      expect(ghost(`:::: {.sidebar}\n${source}\n::::`), block).not.toMatch(/SECRET|Lexical/i);
    }
  });

  it("swaps the two in a draft build", () => {
    const source = "## Plan {.draft}\n\n:::: {.draft}\nTo do.\n::::\n\n## Results {.final}\n\n:::: {.final}\nDone.\n::::";
    expect(md(source)).toBe("## Results\n\nDone.");
    expect(md(source, "draft")).toBe("## Plan\n\nTo do.");
  });

  it("keeps what is not draft content", () => {
    for (const source of [
      "```\n::: {.draft}\nAn example.\n:::\n## Notes {.draft}\n```",
      "~~~~\n```\n::: {.draft}\n~~~~\n\nAfter.",
      "One.\n\n:::\n\nAfter a stray closer.",
    ]) {
      expect(md(source), source).toBe(source);
    }
    expect(md("::: {#notes.draft .example}\nKept.\n:::")).toContain("Kept.");
  });

  it("leaves out a draft block after a code fence that never closes", () => {
    // Pandoc reads such a fence as text and the block after it as a div; CommonMark would call it all code.
    expect(md("```\ncode\n\n::: {.draft}\nSECRET\n:::\n\nAfter.")).toBe("```\ncode\n\nAfter.");
    expect(md("```\ncode\n\n## Title {.bridge}\n\nKept[ SECRET]{.draft}.")).toBe("```\ncode\n\n## Title\n\nKept.");
    expect(md("````\n```\n````\n\n## Title {.bridge}")).toBe("````\n```\n````\n\n## Title");
  });

  it("reads `::: {.class} :::` as an empty block when nothing closes it", () => {
    expect(md("::: {.draft} :::\n\nAfter.")).toBe("After.");
    expect(md("::: {.draft} :::\n\nAfter.\n\n::: {.draft} :::\nSECRET\n:::")).toBe("After.");
    expect(md("::: {.draft} :::\n\n::: {.final}\nOne.\n:::\n\n::: {.final} Two. :::")).toBe("One.\n\nTwo.");
  });

  it("nests fences of more than three colons", () => {
    const rendered = ghost(":::: {.sidebar}\nOne.\n\n::: {.note}\nTwo.\n:::\n\nThree.\n::::\n\nFour.");
    expect(rendered.replace(/<div[^>]*>(?:[^<]+<\/div>)?|<span[^>]*><\/span>/g, "").replace(/\s+/g, " ").trim()).toBe(
      "One. Two. </div> Three. </div> Four.",
    );
  });

  it("keeps a heading that only ends in a draft span", () => {
    const render = (markdown: string) => renderGhostMarkdown(markdown, { mode: "md" }).trim();
    expect(render("## Why it matters [maybe]{.draft}")).toMatch(/^## Why it matters\s*$/);
    expect(render("## Why [it]{.x} matters [maybe]{.draft} {.final}")).toMatch(/^## Why it matters\s*$/);
    expect(render("## Why [it matters]{.x} {.draft}")).toBe("");
    expect(render("## About [sic] {.draft}")).toBe("");
    expect(render("## [Maybe]{.draft}")).toBe("");
  });

  it("does not carry a quote marker past a draft heading", () => {
    expect(ghost("<!-- quote 7 -->\n## SECRET {.draft}\n\nNot the quoted passage.")).not.toContain("<div");
  });

  it("warns when a draft block never closes", async () => {
    const outputDir = mkdtempSync(join(tmpdir(), "iasp-draft-"));
    try {
      const markdown = "Before.\n\n::: {.draft}\nSECRET\n\nAfter.";
      const { artifacts } = await renderDocument({ markdown, formats: ["md", "ghost"], outputDir, returnContent: true });
      expect(artifacts.map((a) => a.content?.trim())).toEqual(["Before.", "Before."]);
      for (const { warnings } of artifacts) {
        expect(warnings).toEqual(["A .draft block has no closing ':::', so everything after it was left out."]);
      }
    } finally {
      rmSync(outputDir, { recursive: true, force: true });
    }
  });
});

describe("bracketed spans in the Ghost and clean Markdown exporters", () => {
  const ghost = (markdown: string, stage: "final" | "draft" = "final") =>
    renderGhostMarkdown(markdown, { stage, termBase: null }).trim();
  const md = (markdown: string) => renderCleanMarkdown(markdown, { termBase: null }).trim();

  it("never prints a span's brackets and attributes", () => {
    const source = 'A paragraph with [one marked sentence.]{voice="said" by="John Majerus"} The rest is unmarked.';
    const expected = "A paragraph with one marked sentence. The rest is unmarked.";
    expect(ghost(source)).toBe(expected);
    expect(md(source)).toBe(expected);
  });

  it("keeps the id, classes and HTML attributes in Ghost, and only the text in clean Markdown", () => {
    const source = "The [mot *juste*]{#mot .term lang=fr by='A \"B\"'} here.";
    expect(ghost(source)).toBe('The <span id="mot" class="term" lang="fr">mot *juste*</span> here.');
    expect(md(source)).toBe("The mot *juste* here.");
  });

  it("reads spans that nest, wrap a line, or sit in blocks, lists and headings", () => {
    expect(ghost("[a [b]{.x} c]{.y}")).toBe('<span class="y">a <span class="x">b</span> c</span>');
    expect(ghost("[one\ntwo]{.x} three")).toBe('<span class="x">one\ntwo</span> three');
    expect(ghost("[see [@k, p. 3]]{.x}")).toBe('<span class="x">see [@k, p. 3]</span>');
    expect(ghost("::: {.note}\nIn [a note]{by=x}.\n:::")).toContain("\nIn a note.\n");
    expect(md("- item\n\n    more [text]{.x}")).toBe("- item\n\n    more text");
    expect(md("## My [word]{.x}")).toBe("## My word");
    expect(ghost("## My [word]{by=x} {#here}")).toBe('## <span id="here"></span>My word');
  });

  it("reads spans inside raw HTML, as Pandoc does", () => {
    expect(md("<div>\n[a]{.x}\n</div>")).toBe("<div>\na\n</div>");
    expect(md("<table><tr><td>\n[a]{.x}\n</td></tr></table>")).toBe("<table><tr><td>\na\n</td></tr></table>");
  });

  it("ends inline markup where Pandoc starts a new block", () => {
    expect(md("- a ` b\n- [c]{.x} ` d")).toBe("- a ` b\n- c ` d");
    // In a paragraph, Pandoc reads these as wrapped text.
    expect(md("Text [one\n- two]{.x}")).toBe("Text one\n- two");
    expect(md("Text [one\n# two]{.x}")).toBe("Text one\n# two");
    expect(md("- by [J.\nA. Smith]{.x}")).toBe("- by J.\nA. Smith");
  });

  it("keeps an HTML attribute that is empty on purpose", () => {
    expect(ghost('[a]{lang="" title="" by=""}')).toBe('<span title="" lang="">a</span>');
  });

  it("reads block quotes by their own indentation", () => {
    expect(md("> [a]{.x}\n>\n> - item\n>\n>     more [b]{.x}")).toBe("> a\n>\n> - item\n>\n>     more b");
    expect(md("- item\n\n  > quoted\n\n    more [b]{.x}")).toBe("- item\n\n  > quoted\n\n    more b");
  });

  it("leaves out a span of the other build stage", () => {
    const source = "Kept[ draft words]{.draft}[ final words]{.final}.";
    expect(ghost(source)).toBe("Kept final words.");
    expect(ghost(source, "draft")).toBe("Kept draft words.");
    expect(md(source)).toBe("Kept final words.");
    for (const both of ["A[ b]{.draft .final}.", "A[ b]{.final .draft}."]) {
      expect(ghost(both)).toBe("A.");
      expect(ghost(both, "draft")).toBe("A.");
    }
  });

  it("leaves alone what Pandoc doesn't read as a span", () => {
    for (const source of [
      "`[a]{.x}` and ``[b]` {.x}``",
      "```\n[a]{.x}\n```",
      "Text.\n\n    [a]{.x}",
      ">     [a]{.x}",
      "> Text.\n>\n>     [a]{.x}",
      "> [a\n>\n> b]{.x}",
      "- [one\n- two]{.x}",
      "- [one\n  1. two]{.x}",
      "## [one\ntwo]{.x}",
      "[one\n---\ntwo]{.x}",
      "> - [one\n> - two]{.x}",
      "[^1]: [one\n[^2]: two]{.x}",
      "\\sqrt[3]{.x}",
      "\\[a\\]{.x}",
      "[a]{b} and [a]{.5} and [a] {.x}",
      "[^1]{.x}",
      "[a](http://x.example)",
      "<!-- [a]{.x} -->",
    ]) {
      expect(md(source), source).toBe(source);
      expect(ghost(source), source).toBe(source);
    }
  });
});
