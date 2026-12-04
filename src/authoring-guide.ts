import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { PROJECT_ROOT } from "./db.js";

/**
 * IASP's tool-neutral authoring guide lives in the iasp repository (authoring.md). iasp-mcp bundles a copy in
 * vocab/, refreshed by `iasp-mcp terms`, and serves parts of it through get_authoring_guide, so agents get the
 * same guidance as human readers without a second, hand-kept copy.
 */
export const AUTHORING_GUIDE_PATH = resolve(PROJECT_ROOT, "vocab/iasp-authoring.md");
export const AUTHORING_GUIDE_URL =
  process.env.IASP_AUTHORING_GUIDE_URL ?? "https://raw.githubusercontent.com/jmajerus/iasp/main/authoring.md";
/** Where the guide's relative links (review.md#…, alignment.md) point once its text is read out of context. */
const GUIDE_BASE = "https://github.com/jmajerus/iasp/blob/main/";

/** The guide's sections the `choosing` topic serves. If the guide renames one, the sync refuses the new copy. */
export const CHOOSING_SECTIONS = ["Choosing a delivery role", "Choosing a modifier", "An example"] as const;

/**
 * The text of each named `## ` section, from its heading up to the next `## ` heading, in the order asked for.
 * Fenced code blocks are skipped when looking for headings, so a `## ` inside an example doesn't end a section.
 * Throws if a section is missing.
 */
export function extractSections(markdown: string, headings: readonly string[]): string {
  const lines = markdown.split("\n");
  const starts = new Map<string, number>();
  const boundaries: number[] = [];
  let fenced = false;
  lines.forEach((line, i) => {
    if (/^\s*(```|~~~)/.test(line)) fenced = !fenced;
    if (fenced || !line.startsWith("## ")) return;
    boundaries.push(i);
    starts.set(line.slice(3).trim(), i);
  });
  const missing = headings.filter((heading) => !starts.has(heading));
  if (missing.length) throw new Error(`Authoring guide has no section ${missing.map((h) => `"${h}"`).join(", ")}.`);
  return headings
    .map((heading) => {
      const start = starts.get(heading)!;
      const end = boundaries.find((b) => b > start) ?? lines.length;
      return lines.slice(start, end).join("\n").trim();
    })
    .join("\n\n");
}

/** Makes the guide's relative Markdown links absolute, so they still lead somewhere outside the repository. */
export function absoluteLinks(markdown: string, base = GUIDE_BASE): string {
  return markdown.replace(/\]\((?![a-z][a-z0-9+.-]*:|#)([^)\s]+)\)/gi, (_, target: string) => `](${base}${target})`);
}

export function readBundledGuide(path = AUTHORING_GUIDE_PATH): string {
  if (!existsSync(path)) {
    throw new Error(`The bundled IASP authoring guide is missing (${path}). Run \`npm run terms\` to fetch it.`);
  }
  return readFileSync(path, "utf8");
}

/** The `choosing` topic: how to choose between close terms, from the bundled guide. */
export function choosingGuide(path = AUTHORING_GUIDE_PATH): string {
  const sections = absoluteLinks(extractSections(readBundledGuide(path), CHOOSING_SECTIONS));
  return `# Choosing between close IASP terms

From [Authoring with IASP](${GUIDE_BASE}authoring.md). Each term's own definition is available from \`list_terms\` or \`compose_intent\`; this topic covers the distinctions between terms.

${sections}`;
}

export type GuideSyncResult = { outcome: "updated" | "unchanged" | "would-update" | "failed"; line: string };

/**
 * Fetches the guide and replaces the bundled copy when it changed. A copy that lacks a section the `choosing`
 * topic serves is refused, so a rename in the iasp repository can't silently empty the topic.
 */
export async function syncAuthoringGuide(
  options: { apply?: boolean; path?: string; url?: string; fetchImpl?: typeof fetch } = {},
): Promise<GuideSyncResult> {
  const { apply = true, path = AUTHORING_GUIDE_PATH, url = AUTHORING_GUIDE_URL, fetchImpl = fetch } = options;
  let text: string;
  try {
    const res = await fetchImpl(url, { signal: AbortSignal.timeout(15_000) });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    text = await res.text();
    extractSections(text, CHOOSING_SECTIONS);
  } catch (error) {
    return { outcome: "failed", line: `Authoring guide: kept the bundled copy (${(error as Error).message}).` };
  }
  const current = existsSync(path) ? readFileSync(path, "utf8") : undefined;
  if (current === text) return { outcome: "unchanged", line: "Authoring guide: unchanged." };
  if (!apply) return { outcome: "would-update", line: `Authoring guide: would update from ${url}.` };
  writeFileSync(path, text);
  return { outcome: "updated", line: `Authoring guide: updated from ${url}.` };
}
