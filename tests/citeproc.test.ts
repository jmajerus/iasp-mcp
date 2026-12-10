import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { BUNDLED_CSL_DIR } from "../src/csl.js";
import { citationForPandoc, findCitations, isNoteStyle, resolveCitations, withoutEnclosingParentheses } from "../src/citeproc.js";
import { stripLeadingTitleH1, wrapGhostEpigraph } from "../src/ghost.js";
import { renderGhostBody } from "../src/ghost-publish.js";
import { detectToolchain, renderDocument } from "../src/render.js";

const hasPandoc = detectToolchain().pandoc.available;

const BIB = `@book{foucault1977discipline,
  author = {Foucault, Michel},
  title = {Discipline and Punish},
  publisher = {Pantheon},
  year = {1977}
}
`;

describe("citation detection", () => {
  it("finds bracketed, suppressed-author, and narrative citations but skips code, comments, tags, emails, and URLs", () => {
    const text = [
      "As argued [see @a, p. 3; @b] and [-@c, 5], @d [p. 9] notes.",
      "Mail me@example.com or see https://medium.com/@someone and `[@code]`.",
      "<!-- quote 845 [@commented] -->",
      '<div data-x="@attr">',
      "```",
      "[@fenced]",
      "```",
      "[link @text](https://x.test) and [@e, chap. 2][^note].",
    ].join("\n");
    const raws = findCitations(text).map((c) => c.raw);
    expect(raws).toEqual(["[see @a, p. 3; @b]", "[-@c, 5]", "@d [p. 9]", "[@e, chap. 2]"]);
  });

  it("warns instead of passing citations through silently when no bibliography is available", () => {
    const res = resolveCitations("Text [@foucault1977discipline, p. 187].\n", {});
    expect(res.content).toContain("[@foucault1977discipline, p. 187]");
    expect(res.warnings[0]).toMatch(/1 citation\(s\) left unresolved .*no bibliography/);
  });

  it("leaves text without citations untouched", () => {
    const res = resolveCitations("Plain text, no keys.\n", {});
    expect(res).toMatchObject({ content: "Plain text, no keys.\n", warnings: [], citations: 0 });
  });
});

describe("commentary inside a bracketed citation", () => {
  it("joins a part without a key to its neighbour with an escaped semicolon, so Pandoc still reads a citation", () => {
    expect(citationForPandoc("[see @a, 12; the claim is contested]")).toBe(String.raw`[see @a, 12\; the claim is contested]`);
    expect(citationForPandoc("[an old claim; see @a, 12]")).toBe(String.raw`[an old claim\; see @a, 12]`);
    expect(citationForPandoc("[@a, 1; @b, 2; both contested]")).toBe(String.raw`[@a, 1; @b, 2\; both contested]`);
    expect(citationForPandoc("[@a, 1; compare; @b, 2]")).toBe(String.raw`[@a, 1\; compare; @b, 2]`);
  });

  it("leaves citations whose every part has a key, and semicolons the author escaped, as written", () => {
    expect(citationForPandoc("[see @a, 12; but compare @b, 4, who disagrees]")).toBe("[see @a, 12; but compare @b, 4, who disagrees]");
    expect(citationForPandoc(String.raw`[@a, 12\; contested]`)).toBe(String.raw`[@a, 12\; contested]`);
  });
});

describe("citations inside an author's own footnote", () => {
  it("drops only parentheses that enclose the whole citation", () => {
    expect(withoutEnclosingParentheses("(Arendt, *On Violence*, 53)")).toBe("Arendt, *On Violence*, 53");
    expect(withoutEnclosingParentheses("(Arendt, *On Violence*, 44 (emphasis added))")).toBe("Arendt, *On Violence*, 44 (emphasis added)");
    expect(withoutEnclosingParentheses("(a) and (b)")).toBe("(a) and (b)");
    expect(withoutEnclosingParentheses("Arendt (1970)")).toBe("Arendt (1970)");
    expect(withoutEnclosingParentheses("((unbalanced)")).toBe("((unbalanced)");
  });

  it("knows the bundled notes styles from author-date, and Pandoc's built-in style as author-date", () => {
    expect(isNoteStyle(join(BUNDLED_CSL_DIR, "chicago-notes-bibliography.csl"))).toBe(true);
    expect(isNoteStyle(join(BUNDLED_CSL_DIR, "chicago-shortened-notes-bibliography.csl"))).toBe(true);
    expect(isNoteStyle(join(BUNDLED_CSL_DIR, "chicago-author-date.csl"))).toBe(false);
    expect(isNoteStyle(undefined)).toBe(false);
    expect(isNoteStyle("/nonexistent/style.csl")).toBe(false);
  });
});

describe.skipIf(!hasPandoc)("citeproc for md and ghost exports", () => {
  it("resolves citations and fills the References section in md and ghost from bibtex_content", async () => {
    const tmp = mkdtempSync(join(tmpdir(), "iasp-cite-"));
    try {
      const markdown = [
        "---",
        'title: "Glass"',
        "---",
        "",
        "# Glass",
        "",
        "> It is the fact of being constantly seen. [@foucault1977discipline, p. 187]",
        "",
        "::: {.note .insight}",
        "As @foucault1977discipline [p. 200] puts it.",
        ":::",
        "",
        "## References",
        "",
      ].join("\n");
      const build = await renderDocument({
        markdown,
        formats: ["md", "ghost"],
        outputDir: tmp,
        bibtexContent: BIB,
        returnContent: true,
      });
      for (const artifact of build.artifacts) {
        expect(artifact.content).not.toContain("@foucault1977discipline");
        expect(artifact.content).toContain("(Foucault 1977, 187)");
        expect(artifact.content).toContain("Foucault (1977, 200)");
        expect(artifact.content).toMatch(/## References\n\nFoucault, Michel\. 1977\. \*Discipline and Punish\*\. Pantheon\./);
        expect(artifact.warnings).toEqual([]);
      }
      const ghost = build.artifacts.find((a) => a.format === "ghost")!.content!;
      const md = build.artifacts.find((a) => a.format === "md")!.content!;
      expect(ghost).not.toMatch(/^# Glass/m);
      expect(md).toMatch(/^# Glass/m);
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  it("turns citations into footnotes after the punctuation with a bundled note style, short form on repeats", async () => {
    const tmp = mkdtempSync(join(tmpdir(), "iasp-cite-"));
    try {
      const markdown = [
        "Seen [@foucault1977discipline, p. 187]. Again [@foucault1977discipline, p. 200], then more.",
        "",
        "> The fact of being constantly seen. [@foucault1977discipline, p. 187]",
        "",
        "## References",
        "",
      ].join("\n");
      const build = await renderDocument({
        markdown,
        formats: ["md", "ghost"],
        outputDir: tmp,
        bibtexContent: BIB,
        csl: "chicago-notes-bibliography",
        returnContent: true,
      });
      for (const artifact of build.artifacts) {
        const out = artifact.content!;
        expect(out).toContain("Seen.[^iasp-cite-1] Again,[^iasp-cite-2] then more.");
        expect(out).toContain("> The fact of being constantly seen.[^iasp-cite-3]");
        expect(out).toContain("[^iasp-cite-1]: Michel Foucault, *Discipline and Punish* (Pantheon, 1977), 187.");
        expect(out).toContain("[^iasp-cite-2]: Foucault, *Discipline and Punish*, 200.");
        expect(out).toMatch(/## References\n\nFoucault, Michel\. \*Discipline and Punish\*\. Pantheon, 1977\./);
        expect(artifact.warnings).toEqual([]);
      }
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  }, 30_000); // The Chicago 18th-edition styles take about two seconds per pandoc call to load.

  it("renders Ghost essays with footnotes by default, and author-date when IASP_GHOST_CSL is none", async () => {
    const markdown = "Seen [@foucault1977discipline, p. 187].\n\n## References\n";
    const footnoted = await renderGhostBody({ markdown, bibtexContent: BIB, env: { ...process.env, IASP_GHOST_CSL: undefined } });
    expect(footnoted.artifact.content).toContain("Seen.[^iasp-cite-1]");
    const authorDate = await renderGhostBody({ markdown, bibtexContent: BIB, env: { ...process.env, IASP_GHOST_CSL: "none" } });
    expect(authorDate.artifact.content).toContain("Seen (Foucault 1977, 187).");
    const named = await renderGhostBody({ markdown, bibtexContent: BIB, csl: "chicago-author-date", env: process.env });
    expect(named.artifact.content).toContain("Seen (Foucault 1977, 187).");
  }, 30_000);

  describe("notes that carry commentary", () => {
    const TWO = `${BIB}@book{arendt1970violence,
  author = {Arendt, Hannah},
  title = {On Violence},
  publisher = {Harcourt},
  year = {1970}
}
`;

    it("keeps an author's words before, after, and between the works in the citation's footnote", async () => {
      const markdown = [
        "One [see @foucault1977discipline, p. 187, on the panopticon].",
        "",
        "Two [@foucault1977discipline, 200; but compare @arendt1970violence, 44, who reverses the claim].",
        "",
        "Three [for a fuller account, *with emphasis*, see @foucault1977discipline, 202–5; the argument is contested].",
        "",
        "Four [an old claim; see @arendt1970violence, 53].",
        "",
        "## References",
        "",
      ].join("\n");
      const { artifact } = await renderGhostBody({ markdown, bibtexContent: TWO });
      const out = artifact.content!;
      expect(out).toMatch(/^One\.\[\^iasp-cite-1\]\n\nTwo\.\[\^iasp-cite-2\]\n\nThree\.\[\^iasp-cite-3\]\n\nFour\.\[\^iasp-cite-4\]$/m);
      expect(out).toContain("[^iasp-cite-1]: See Michel Foucault, *Discipline and Punish* (Pantheon, 1977), 187, on the panopticon.");
      expect(out).toContain(
        "[^iasp-cite-2]: Foucault, *Discipline and Punish*, 200; but compare Hannah Arendt, *On Violence* (Harcourt, 1970), 44, who reverses the claim.",
      );
      expect(out).toContain(
        "[^iasp-cite-3]: For a fuller account, *with emphasis*, see Foucault, *Discipline and Punish*, 202–5; the argument is contested.",
      );
      expect(out).toContain("[^iasp-cite-4]: An old claim; see Arendt, *On Violence*, 53.");
      expect(out).not.toContain("\\[");
      expect(artifact.warnings).toEqual([]);
    }, 30_000);

    it("writes a bracketed citation into the author's own footnote as running text, without parentheses", async () => {
      const markdown = [
        "Text.[^a] More.[^b] Last.[^c]",
        "",
        "[^a]: Compare [@foucault1977discipline, p. 205], on the panopticon.",
        "",
        "[^b]: Two readings: [see @foucault1977discipline, 200; @arendt1970violence, 53; both contested]. Also [-@arendt1970violence, 10].",
        "",
        "[^c]: [@arendt1970violence, 44 (emphasis added)].",
        "",
        "## References",
        "",
      ].join("\n");
      const footnoted = (await renderGhostBody({ markdown, bibtexContent: TWO })).artifact.content!;
      expect(footnoted).toContain("[^a]: Compare Michel Foucault, *Discipline and Punish* (Pantheon, 1977), 205, on the panopticon.");
      expect(footnoted).toContain(
        "[^b]: Two readings: see Foucault, *Discipline and Punish*, 200; Hannah Arendt, *On Violence* (Harcourt, 1970), 53; both contested. Also *On Violence*, 10.",
      );
      expect(footnoted).toContain("[^c]: Arendt, *On Violence*, 44 (emphasis added).");

      // Author-date citations in a footnote keep their parentheses.
      const authorDate = (await renderGhostBody({ markdown, bibtexContent: TWO, csl: "chicago-author-date" })).artifact.content!;
      expect(authorDate).toContain("[^a]: Compare (Foucault 1977, 205), on the panopticon.");
      expect(authorDate).toContain("Also (1970, 10).");
    }, 30_000);

    it("writes a narrative citation into the author's own footnote without the note's closing period", async () => {
      const markdown = [
        "Text.[^mid] More.[^end] Last.[^ff]",
        "",
        "[^mid]: Bentham's design matters. See @foucault1977discipline [p. 205] and the plates.",
        "",
        "[^end]: As argued in @arendt1970violence [p. 53].",
        "",
        "[^ff]: Compare @foucault1977discipline [200ff.] on the gaze.",
        "",
        "## References",
        "",
      ].join("\n");
      const { artifact } = await renderGhostBody({ markdown, bibtexContent: TWO });
      const out = artifact.content!;
      expect(out).toContain("[^mid]: Bentham's design matters. See Michel Foucault, *Discipline and Punish* (Pantheon, 1977), 205 and the plates.");
      expect(out).toContain("[^end]: As argued in Hannah Arendt, *On Violence* (Harcourt, 1970), 53.");
      expect(out).not.toMatch(/53\.\./);
      expect(out).toMatch(/\[\^ff\]: Compare Foucault, \*Discipline and Punish\*, 200ff\. on the gaze\./);
      expect(out).not.toContain("[^iasp-cite-");
    }, 30_000);
  });

  describe("note placement", () => {
    const TWO = `${BIB}@book{arendt1970violence,
  author = {Arendt, Hannah},
  title = {On Violence},
  publisher = {Harcourt},
  year = {1970}
}
`;
    const markdown = [
      "No punctuation [@foucault1977discipline, p. 1] here.",
      "Is it so [@foucault1977discipline, p. 2]?! Yes [@arendt1970violence, 44; @foucault1977discipline, 3]: list.",
      "@arendt1970violence [p. 9] argues it. Also [-@arendt1970violence, 10].",
      "As shown by @foucault1977discipline [p. 6].",
      "Own note.[^mine]",
      "",
      "[^mine]: See [@foucault1977discipline, p. 5]. And more.",
      "",
      "## References",
      "",
    ].join("\n");

    it("moves only trailing sentence punctuation in front of the mark, and leaves an author's own footnote alone", async () => {
      const { artifact } = await renderGhostBody({ markdown, bibtexContent: TWO });
      const out = artifact.content!;
      // No punctuation follows: the mark replaces the citation in place.
      expect(out).toContain("No punctuation[^iasp-cite-1] here.");
      // A run of punctuation moves whole; a colon counts too. Several keys share one note.
      expect(out).toContain("Is it so?![^iasp-cite-2] Yes:[^iasp-cite-3] list.");
      expect(out).toContain("[^iasp-cite-3]: Hannah Arendt, *On Violence* (Harcourt, 1970), 44; Foucault, *Discipline and Punish*, 3.");
      // Narrative and suppressed-author citations become notes too.
      expect(out).toContain("Arendt[^iasp-cite-4] argues it. Also.[^iasp-cite-5]");
      expect(out).toContain("[^iasp-cite-5]: *On Violence*, 10.");
      // A narrative citation ending a sentence keeps the name in the text and the mark after the period.
      expect(out).toContain("As shown by Foucault.[^iasp-cite-6]");
      // A citation inside the author's own footnote is written in place: no nested mark, its period untouched.
      expect(out).toMatch(/^\[\^mine\]: See Foucault, \*Discipline and Punish\*, 5\. And more\.$/m);
      expect(out).not.toMatch(/\[\^mine\]:.*\[\^iasp-cite/);
      expect(artifact.warnings).toEqual([]);
    }, 30_000);

    it("gives short notes from the first citation with the shortened-notes style", async () => {
      const { artifact } = await renderGhostBody({ markdown, bibtexContent: TWO, csl: "chicago-shortened-notes-bibliography" });
      expect(artifact.content).toContain("[^iasp-cite-1]: Foucault, *Discipline and Punish*, 1.");
      expect(artifact.content).toContain("Foucault, Michel. *Discipline and Punish*. Pantheon, 1977.");
    }, 30_000);
  });

  it("keeps render_document's own default author-date even when IASP_GHOST_CSL names a note style", async () => {
    const tmp = mkdtempSync(join(tmpdir(), "iasp-cite-"));
    try {
      const build = await renderDocument({
        markdown: "Seen [@foucault1977discipline, p. 187].\n",
        formats: ["ghost"],
        outputDir: tmp,
        bibtexContent: BIB,
        env: { ...process.env, IASP_GHOST_CSL: "chicago-notes-bibliography" },
        returnContent: true,
      });
      expect(build.artifacts[0].content).toContain("Seen (Foucault 1977, 187).");
      expect(build.artifacts[0].content).not.toContain("[^iasp-cite-");
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  it("refuses an unknown style name before rendering, naming the bundled styles", async () => {
    const markdown = "Seen [@foucault1977discipline, p. 187].\n";
    await expect(renderGhostBody({ markdown, bibtexContent: BIB, csl: "chicago-notes" })).rejects.toThrow(
      /CSL file not found: chicago-notes\. Bundled styles, usable by name: .*chicago-notes-bibliography/,
    );
    await expect(
      renderGhostBody({ markdown, bibtexContent: BIB, env: { ...process.env, IASP_GHOST_CSL: "mla" } }),
    ).rejects.toThrow(/CSL file not found: mla\./);
  });

  it("keeps the ghost title H1 when asked and reports missing keys", async () => {
    const tmp = mkdtempSync(join(tmpdir(), "iasp-cite-"));
    try {
      const bibPath = join(tmp, "refs.bib");
      writeFileSync(bibPath, BIB, "utf8");
      const build = await renderDocument({
        markdown: "# Title\n\nSee [@nokey].\n",
        formats: ["ghost"],
        outputDir: tmp,
        bibliography: bibPath,
        keepTitleH1: true,
        returnContent: true,
      });
      const ghost = build.artifacts[0];
      expect(ghost.content).toMatch(/^# Title/m);
      expect(ghost.warnings.join("\n")).toContain("not found in the bibliography: nokey");
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });
});

describe("ghost export cleanups", () => {
  it("strips only a leading level-1 heading", () => {
    expect(stripLeadingTitleH1("\n<!-- c -->\n# Title\n\n### Sub\n")).toBe("\n<!-- c -->\n### Sub\n");
    expect(stripLeadingTitleH1("Intro\n\n# Later\n")).toBe("Intro\n\n# Later\n");
    expect(stripLeadingTitleH1("## Section\n")).toBe("## Section\n");
  });

  it("does not nest a blockquote when epigraph lines are written with '> '", () => {
    const out = wrapGhostEpigraph("> The more strictly we are watched.\n>\n> — Bentham");
    expect(out).toContain("> The more strictly we are watched.\n>\n> — Bentham");
    expect(out).not.toContain("> >");
  });
});
