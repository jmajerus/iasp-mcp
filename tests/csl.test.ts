import { describe, expect, it } from "vitest";
import { BUNDLED_CSL_DIR, DEFAULT_GHOST_CSL, bundledCslNames, ghostCsl, resolveCslPath } from "../src/csl.js";

describe("bundled citation styles", () => {
  it("ships the Ghost default and an author-date style", () => {
    expect(bundledCslNames()).toEqual(
      expect.arrayContaining([DEFAULT_GHOST_CSL, "chicago-shortened-notes-bibliography", "chicago-author-date"]),
    );
  });

  it("resolves a bundled style by name, with or without .csl", () => {
    const expected = `${BUNDLED_CSL_DIR}/chicago-notes-bibliography.csl`;
    expect(resolveCslPath("chicago-notes-bibliography", "/nonexistent")).toBe(expected);
    expect(resolveCslPath("chicago-notes-bibliography.csl", "/nonexistent")).toBe(expected);
  });

  it("treats a value with a directory part as a path and names the bundled styles when it is missing", () => {
    expect(() => resolveCslPath("styles/missing.csl", "/nonexistent")).toThrow(
      /CSL file not found: styles\/missing\.csl\. Bundled styles, usable by name: .*chicago-notes-bibliography/,
    );
    expect(resolveCslPath(`${BUNDLED_CSL_DIR}/chicago-author-date.csl`, "/elsewhere")).toBe(
      `${BUNDLED_CSL_DIR}/chicago-author-date.csl`,
    );
  });
});

describe("the Ghost citation style", () => {
  it("is the caller's when given, else IASP_GHOST_CSL, else the note-style default", () => {
    expect(ghostCsl("chicago-author-date", { IASP_GHOST_CSL: "x" })).toBe("chicago-author-date");
    expect(ghostCsl(undefined, { IASP_GHOST_CSL: "chicago-shortened-notes-bibliography" })).toBe(
      "chicago-shortened-notes-bibliography",
    );
    expect(ghostCsl(undefined, {})).toBe(DEFAULT_GHOST_CSL);
    expect(ghostCsl("  ", {})).toBe(DEFAULT_GHOST_CSL);
  });

  it("leaves Pandoc's built-in author-date style when IASP_GHOST_CSL is none or empty", () => {
    expect(ghostCsl(undefined, { IASP_GHOST_CSL: "none" })).toBeUndefined();
    expect(ghostCsl(undefined, { IASP_GHOST_CSL: "" })).toBeUndefined();
  });
});
