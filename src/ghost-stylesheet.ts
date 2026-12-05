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
 * without saving any post again. `npm run deploy` copies the sheet to Ghost's content/files
 * (GHOST_STYLESHEET_PATH), and the site header loads it through ghostStylesheetSnippet.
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

/** Where the sheet is served from: a file in Ghost's content/files, which Ghost serves as it is. */
export const GHOST_STYLESHEET_PATH = "/content/files/iasp/ghost.css";

/**
 * What a person adds once to Ghost's Code injection (Site header). Ghost serves content/files with a
 * one-year cache, so the link carries the hour: a new sheet reaches every reader within the hour, with
 * no change to the site header. Without JavaScript the plain link still loads a (possibly older) sheet.
 * API keys can't write site settings, so this step can't be done for the person.
 */
export function ghostStylesheetSnippet(path = GHOST_STYLESHEET_PATH): string {
  return (
    `<script>document.write('<link rel="stylesheet" href="${path}?h='+Math.floor(Date.now()/36e5)+'">')</script>` +
    `<noscript><link rel="stylesheet" href="${path}"></noscript>`
  );
}
