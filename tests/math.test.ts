import { afterEach, describe, expect, it, vi } from "vitest";
import { renderCleanMarkdown, renderGhostMarkdown } from "../src/ghost.js";
import { detectToolchain } from "../src/render.js";

const hasPandoc = detectToolchain().pandoc.available;

describe.skipIf(!hasPandoc)("TeX math in the Ghost and clean Markdown exporters", () => {
  const render = (markdown: string, mode: "ghost" | "md") => {
    const warnings: string[] = [];
    const options = { termBase: null, onWarning: (m: string) => warnings.push(m) };
    const out = mode === "md" ? renderCleanMarkdown(markdown, options) : renderGhostMarkdown(markdown, options);
    return { out: out.trim(), warnings };
  };
  const both = (markdown: string, expected: string) => {
    for (const mode of ["ghost", "md"] as const) {
      expect(render(markdown, mode), `${mode}: ${markdown}`).toEqual({ out: expected, warnings: [] });
    }
  };

  it("writes a statistic in italics, beside bold text and a footnote", () => {
    both(
      "Upward ($d = 1.23$). A **false balance** condition—side by side—almost none ($d = 0.04$): neutral.[^iasp-cite-21]",
      "Upward (*d* = 1.23). A **false balance** condition—side by side—almost none (*d* = 0.04): neutral.[^iasp-cite-21]",
    );
  });

  it("uses subscripts, superscripts and Greek letters", () => {
    both("$\\chi^2(2) = 5.1$, $x_i$, $xy$", "*χ*<sup>2</sup>(2) = 5.1, *x*<sub>*i*</sub>, *xy*");
  });

  it("keeps italics apart from the emphasis around them", () => {
    both("*$d$* and **the $d$ value**", "*<em>d</em>* and **the *d* value**");
  });

  it("shields what Markdown would read as markup, a table cell or a citation", () => {
    both("$|r| < .3$ and $a@b$", "&#124;*r*&#124; &lt; .3 and *a*&#64;*b*");
  });

  it("reads math that wraps inside a block quote", () => {
    both("> Quoted $\\alpha\n> = 1$ text.", "> Quoted *α* = 1 text.");
  });

  it("writes what italics can't say as MathML in Ghost, and leaves it as TeX in clean Markdown", () => {
    const source = "Half is $\\frac{a_1}{b*c}$.\n\n$$\\sum_{i=1}^n x_i$$";
    const ghost = render(source, "ghost");
    expect(ghost.out).toMatch(/^Half is <math display="inline"[^>]*><mfrac>.*<mo>&#42;<\/mo>.*<\/math>\.\n\n<math display="block"[^>]*>.*<\/math>$/);
    expect(ghost.out).not.toMatch(/annotation|semantics|\\frac/);
    expect(ghost.warnings).toEqual([expect.stringMatching(/^2 formula\(s\) written as MathML/)]);
    const md = render(source, "md");
    expect(md.out).toBe(source);
    expect(md.warnings).toEqual([expect.stringMatching(/^2 formula\(s\) left as TeX/)]);
  });

  it("leaves TeX that Pandoc can't read as written, with a warning", () => {
    const { out, warnings } = render("A $\\badmacro{x}$ here.", "ghost");
    expect(out).toBe("A $\\badmacro{x}$ here.");
    expect(warnings).toEqual([expect.stringContaining("Pandoc could not read them. ($\\badmacro{x}$)")]);
  });

  it("leaves raw HTML whose text is literal alone, wherever it stands", () => {
    for (const tag of ["pre", "script", "style", "textarea"]) {
      const raw = `<${tag}>$x$</${tag}>`;
      both(raw, raw);
      both(`Text ${raw} $y$`, `Text ${raw} *y*`);
      both(`- ${raw} $y$`, `- ${raw} *y*`);
      both(`> ${raw}`, `> ${raw}`);
      for (const block of [`- <${tag}>\n  $x$\n\n  $z$\n  </${tag}>`, `> <${tag}>\n> $x$\n>\n> $z$\n> </${tag}>`]) {
        both(`${block}\n\n$y$`, `${block}\n\n*y*`);
      }
    }
    // Never closed in its quote, so only the tag is stepped over.
    both("> <pre>\n\n$y$", "> <pre>\n\n*y*");
  });

  it("leaves alone dollar signs that aren't math", () => {
    for (const source of [
      "It cost $20 and then $30.",
      "It cost $5 (US$ 30).",
      "Escaped \\$x$ and `$x$`.",
      "[link](http://e.example/a$b$c) and https://e.example/$q$/z",
      "```\n$x$\n```",
      "- item\n\n> quote\n\n    $code$",
    ]) {
      both(source, source);
    }
  });
});

describe("TeX math without Pandoc", () => {
  afterEach(() => vi.unstubAllEnvs());

  it("leaves the TeX as written, with a warning", () => {
    vi.stubEnv("PATH", "/nonexistent");
    const source = "Upward ($d = 1.23$).";
    for (const render of [renderGhostMarkdown, renderCleanMarkdown]) {
      const warnings: string[] = [];
      expect(render(source, { termBase: null, onWarning: (m) => warnings.push(m) }).trim()).toBe(source);
      expect(warnings).toEqual([expect.stringMatching(/^1 formula\(s\) left as TeX.*pandoc could not run\. \(\$d = 1\.23\$\)$/)]);
    }
  });

  it("says nothing when there is no math", () => {
    vi.stubEnv("PATH", "/nonexistent");
    const onWarning = vi.fn();
    expect(renderGhostMarkdown("It cost $20.", { termBase: null, onWarning })).toBe("It cost $20.");
    expect(onWarning).not.toHaveBeenCalled();
  });
});
