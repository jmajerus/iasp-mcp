import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { BUNDLED_CSL_DIR, DEFAULT_GHOST_CSL, bundledCslNames, ghostCsl, resolveCslPath } from "../src/csl.js";
import { ToolError } from "../src/queries.js";

describe("bundled citation styles", () => {
  it("ships the Ghost default and an author-date style", () => {
    expect(bundledCslNames()).toEqual(
      expect.arrayContaining([DEFAULT_GHOST_CSL, "chicago-shortened-notes-bibliography", "chicago-author-date"]),
    );
  });

  it("ships the notes styles as note styles and author-date as in-text, so Ghost footnotes come from the default", () => {
    const styleClass = (name: string) =>
      /<style\b[^>]*\bclass="([^"]+)"/.exec(readFileSync(join(BUNDLED_CSL_DIR, `${name}.csl`), "utf8"))?.[1];
    expect(styleClass("chicago-notes-bibliography")).toBe("note");
    expect(styleClass("chicago-shortened-notes-bibliography")).toBe("note");
    expect(styleClass("chicago-author-date")).toBe("in-text");
  });

  it("resolves a bundled style by name, with or without .csl", () => {
    const expected = `${BUNDLED_CSL_DIR}/chicago-notes-bibliography.csl`;
    expect(resolveCslPath("chicago-notes-bibliography", "/nonexistent")).toBe(expected);
    expect(resolveCslPath("chicago-notes-bibliography.csl", "/nonexistent")).toBe(expected);
    expect(resolveCslPath("chicago-notes-bibliography.CSL", "/nonexistent")).toBe(expected);
  });

  it("treats a value with a directory part as a path and names the bundled styles when it is missing", () => {
    expect(() => resolveCslPath("styles/missing.csl", "/nonexistent")).toThrow(
      /CSL file not found: styles\/missing\.csl\. Bundled styles, usable by name: .*chicago-notes-bibliography/,
    );
    expect(resolveCslPath(`${BUNDLED_CSL_DIR}/chicago-author-date.csl`, "/elsewhere")).toBe(
      `${BUNDLED_CSL_DIR}/chicago-author-date.csl`,
    );
  });

  describe("paths in the caller's checkout", () => {
    let root: string;
    beforeAll(() => {
      root = mkdtempSync(join(tmpdir(), "iasp-csl-"));
      mkdirSync(join(root, "styles"));
      writeFileSync(join(root, "styles", "house.csl"), "<style/>");
      writeFileSync(join(root, "house.csl"), "<style/>");
    });
    afterAll(() => rmSync(root, { recursive: true, force: true }));

    it("still finds a .csl relative to the root, with or without a directory part", () => {
      expect(resolveCslPath("styles/house.csl", root)).toBe(join(root, "styles", "house.csl"));
      // A bare file name that is not a bundled style keeps working as a path, as before bundled names existed.
      expect(resolveCslPath("house.csl", root)).toBe(join(root, "house.csl"));
    });

    it("prefers the bundled style when a bare name matches one", () => {
      writeFileSync(join(root, "chicago-author-date.csl"), "<style/>");
      expect(resolveCslPath("chicago-author-date.csl", root)).toBe(`${BUNDLED_CSL_DIR}/chicago-author-date.csl`);
      // A directory part reaches the checkout's own copy.
      expect(resolveCslPath("./chicago-author-date.csl", root)).toBe(join(root, "chicago-author-date.csl"));
    });

    it("reports an unknown bare name as a ToolError listing the bundled styles", () => {
      let error: unknown;
      try {
        resolveCslPath("chicago-notes", root);
      } catch (e) {
        error = e;
      }
      expect(error).toBeInstanceOf(ToolError);
      expect((error as Error).message).toBe(
        `CSL file not found: chicago-notes. Bundled styles, usable by name: ${bundledCslNames().join(", ")}.`,
      );
    });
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

  it("lets the caller's style win even over IASP_GHOST_CSL=none", () => {
    expect(ghostCsl("chicago-notes-bibliography", { IASP_GHOST_CSL: "none" })).toBe("chicago-notes-bibliography");
  });

  it("trims IASP_GHOST_CSL", () => {
    expect(ghostCsl(undefined, { IASP_GHOST_CSL: "  chicago-author-date \n" })).toBe("chicago-author-date");
  });

  it("leaves Pandoc's built-in author-date style when IASP_GHOST_CSL is none (any case) or empty", () => {
    expect(ghostCsl(undefined, { IASP_GHOST_CSL: "none" })).toBeUndefined();
    expect(ghostCsl(undefined, { IASP_GHOST_CSL: "NONE" })).toBeUndefined();
    expect(ghostCsl(undefined, { IASP_GHOST_CSL: " None " })).toBeUndefined();
    expect(ghostCsl(undefined, { IASP_GHOST_CSL: "" })).toBeUndefined();
    expect(ghostCsl(undefined, { IASP_GHOST_CSL: "   " })).toBeUndefined();
  });
});
