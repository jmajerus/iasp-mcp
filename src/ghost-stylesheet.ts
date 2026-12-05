import { createHash } from "node:crypto";
import {
  BRIDGE_GHOST_STYLE,
  CALLOUT_GHOST_STYLE,
  DEFINITION_GHOST_STYLE,
  EXAMPLE_GHOST_STYLE,
  type GhostStyle,
  NOTE_VARIANT_SPECS,
  SIDEBAR_GHOST_STYLE,
} from "./rendering-profile.js";

/**
 * The look of IASP blocks in Ghost, as one site stylesheet.
 *
 * The ghost render marks each block with classes (`iasp-box` plus `data-iasp-style`, `iasp-epigraph`,
 * `iasp-interlude`) and no inline styles, so a change here restyles every essay on the site at once,
 * without saving any post again. The sheet lives in Ghost's site code injection (head), between two
 * marker comments, beside whatever else a person keeps there.
 */

/** Each boxed block's style key (the `data-iasp-style` value) and its colours and badge. */
export const GHOST_BOX_STYLES: ReadonlyMap<GhostStyle, string> = new Map<GhostStyle, string>([
  ...Object.entries(NOTE_VARIANT_SPECS).map(([key, spec]) => [spec.ghost, key] as [GhostStyle, string]),
  [SIDEBAR_GHOST_STYLE, "sidebar"],
  [CALLOUT_GHOST_STYLE, "callout"],
  [BRIDGE_GHOST_STYLE, "bridge"],
  [EXAMPLE_GHOST_STYLE, "example"],
  [DEFINITION_GHOST_STYLE, "definition"],
]);

export function ghostStyleKey(style: GhostStyle): string {
  const key = GHOST_BOX_STYLES.get(style);
  if (key) return key;
  // Not one of the profile's styles: match by value, so a copied object still gets its colours.
  for (const [s, k] of GHOST_BOX_STYLES) if (s.bg === style.bg && s.border === style.border && s.label === style.label) return k;
  return "insight";
}

const SERIF = "Georgia, 'Times New Roman', serif";

export function ghostStylesheet(): string {
  const rules = [
    `.iasp-box { background-color: var(--iasp-bg); border-left: 4px solid var(--iasp-border); padding: 14px 18px; margin: 18px 0; border-radius: 0 6px 6px 0; font-family: ${SERIF}; line-height: 1.5; }`,
    `.iasp-badge { display: inline-block; background-color: var(--iasp-badge-bg); color: var(--iasp-badge-fg); font-size: 0.68em; font-weight: bold; text-transform: uppercase; letter-spacing: 0.1em; padding: 2px 9px; border-radius: 3px; margin-bottom: 4px; font-family: 'Helvetica Neue', Arial, sans-serif; }`,
    `.iasp-glyph { margin: 0 0 4px 0; font-size: 1.1em; }`,
    `.iasp-epigraph { margin: 24px 0 32px auto; max-width: 70%; text-align: right; font-style: italic; font-size: 0.95em; line-height: 1.5; font-family: ${SERIF}; }`,
    `.iasp-interlude { margin: 32px 0; padding: 0 2em; font-style: italic; font-family: ${SERIF}; line-height: 1.6; }`,
    `.iasp-interlude-break { text-align: center; font-style: normal; letter-spacing: 0.4em; margin: 0 0 12px 0; }`,
  ];
  const seen = new Set<string>();
  for (const [s, key] of GHOST_BOX_STYLES) {
    if (seen.has(key)) continue;
    seen.add(key);
    rules.push(
      `.iasp-box[data-iasp-style="${key}"] { --iasp-bg: ${s.bg}; --iasp-border: ${s.border}; --iasp-badge-bg: ${s.badgeBg}; --iasp-badge-fg: ${s.badgeFg}; }`,
    );
  }
  return `${rules.join("\n")}\n`;
}

const START = "<!-- iasp-mcp stylesheet";
const END = "<!-- /iasp-mcp stylesheet -->";

/** The code-injection block: `<!-- iasp-mcp stylesheet <hash> -->`, the `<style>`, the end marker. */
export function ghostStylesheetBlock(css = ghostStylesheet()): string {
  const hash = createHash("sha256").update(css).digest("hex").slice(0, 12);
  return `${START} ${hash} (written by publish_to_ghost; edits here are replaced) -->\n<style>\n${css}</style>\n${END}`;
}

/**
 * `head` (Ghost's codeinjection_head) with the current stylesheet block: an older block is replaced in
 * place, a missing one appended. Everything outside the markers is kept as it was.
 */
export function withGhostStylesheet(head: string, block = ghostStylesheetBlock()): { value: string; changed: boolean } {
  const current = head ?? "";
  const start = current.indexOf(START);
  const end = start >= 0 ? current.indexOf(END, start) : -1;
  let value: string;
  if (start >= 0 && end >= 0) {
    value = current.slice(0, start) + block + current.slice(end + END.length);
  } else {
    const sep = current.trim() ? (current.endsWith("\n") ? "" : "\n") : "";
    value = `${current.trim() ? current + sep : ""}${block}\n`;
  }
  return { value, changed: value !== current };
}
