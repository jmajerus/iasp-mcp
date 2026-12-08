import { existsSync, readdirSync } from "node:fs";
import { resolve } from "node:path";
import { PROJECT_ROOT } from "./db.js";
import { ToolError } from "./queries.js";

/**
 * Citation styles for `--citeproc`.
 *
 * A few CSL styles ship with the server in assets/csl and can be named without a path
 * ("chicago-notes-bibliography"). Ghost essays use a note style unless the caller names another,
 * so their citations become footnotes (citeproc.ts) instead of parenthetical author-date references.
 */

export const BUNDLED_CSL_DIR = resolve(PROJECT_ROOT, "assets", "csl");

/** The style a Ghost render uses when no `csl` is given and IASP_GHOST_CSL is unset. */
export const DEFAULT_GHOST_CSL = "chicago-notes-bibliography";

/** Names of the bundled styles, without `.csl`. */
export function bundledCslNames(): string[] {
  if (!existsSync(BUNDLED_CSL_DIR)) return [];
  return readdirSync(BUNDLED_CSL_DIR)
    .filter((f) => f.toLowerCase().endsWith(".csl"))
    .map((f) => f.slice(0, -4))
    .sort();
}

/**
 * A `csl` value as a file path. A value with no directory part names a bundled style first
 * (with or without `.csl`); otherwise it is a path, relative to `rootDir` or absolute.
 */
export function resolveCslPath(csl: string, rootDir: string): string {
  if (!/[\\/]/.test(csl)) {
    const bundled = resolve(BUNDLED_CSL_DIR, `${csl.replace(/\.csl$/i, "")}.csl`);
    if (existsSync(bundled)) return bundled;
  }
  const path = resolve(rootDir, csl);
  if (!existsSync(path)) {
    const names = bundledCslNames();
    throw new ToolError(
      `CSL file not found: ${csl}.` + (names.length ? ` Bundled styles, usable by name: ${names.join(", ")}.` : ""),
    );
  }
  return path;
}

/**
 * The style for a Ghost render: the caller's, else IASP_GHOST_CSL, else DEFAULT_GHOST_CSL.
 * IASP_GHOST_CSL set to `none` (or empty) leaves Ghost renders on Pandoc's built-in author-date style.
 */
export function ghostCsl(csl: string | undefined, env: NodeJS.ProcessEnv = process.env): string | undefined {
  if (csl?.trim()) return csl;
  const configured = env.IASP_GHOST_CSL;
  const choice = configured === undefined ? DEFAULT_GHOST_CSL : configured.trim();
  return choice === "" || choice.toLowerCase() === "none" ? undefined : choice;
}
