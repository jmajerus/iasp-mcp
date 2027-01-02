import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ghostCsl } from "./csl.js";
import { isAboutPandocData } from "./editor-preview.js";
import { leadingTitleH1, stripLeadingTitleH1 } from "./ghost.js";
import { sourceDetails } from "./ghost-publish.js";
import type { GhostSource } from "./ghost-render.js";
import { type RenderFormat, renderDocument } from "./render.js";

/**
 * The formats that an application can keep, by the names that `render_document` has for them. Another one of its formats
 * takes a line here, and nothing else in this server.
 */
export const KEPT_FORMATS = {
  md: { media_type: "text/markdown", extension: "md", text: true },
  pdf: { media_type: "application/pdf", extension: "pdf", text: false },
} as const satisfies Partial<Record<RenderFormat, { media_type: string; extension: string; text: boolean }>>;
export type KeptFormat = keyof typeof KEPT_FORMATS;

/** A heading's words as Pandoc gives them for the other formats: a link's text, without the marks for emphasis and code. */
const words = (heading: string) => heading.replace(/!?\[([^\]]*)\](?:\([^)]*\)|\[[^\]]*\])/g, "$1").replace(/<[^>]+>|[*_`\\]/g, "").replace(/\s+/g, " ").trim();

/** A version in one format. It cites as the version's Ghost post does. */
export async function renderFormat(format: KeptFormat, { csl, ...version }: GhostSource, env: NodeJS.ProcessEnv = process.env) {
  const { text, ...file } = KEPT_FORMATS[format];
  // In the render folder, anyone on the network could read it at /renders/.
  const outputDir = mkdtempSync(join(tmpdir(), "iasp-format-"));
  try {
    const made = await renderDocument({ ...version, csl: ghostCsl(csl, env), env, formats: [format], outputDir, outputBasename: "piece" });
    const bytes = readFileSync(join(outputDir, `piece.${file.extension}`));
    const { title: given, excerpt, tags, setTags, warnings: unread } = sourceDetails(version.markdown);
    let title = given;
    let content: string | Buffer = bytes;
    if (text) {
      content = bytes.toString("utf8").trimStart();
      const heading = leadingTitleH1(content);
      title ??= heading;
      // Where Markdown goes, such as a wiki, there is a field for the title. A heading that says something else stays.
      if (heading && title && words(heading) === words(title)) content = stripLeadingTitleH1(content).trimStart();
    }
    const warnings = [...unread, ...made.ai_disclosure.warnings, ...(made.bibliography?.warnings ?? []), ...made.artifacts[0].warnings];
    return {
      format,
      ...file,
      title: title ?? null,
      excerpt: excerpt ?? null,
      tags: setTags ? tags : null,
      credit: made.ai_disclosure.summary ?? null,
      content: typeof content === "string" ? content : content.toString("base64"),
      encoding: text ? "utf8" : "base64",
      sha256: createHash("sha256").update(content).digest("hex"),
      warnings: [...new Set(warnings)].filter((w) => !isAboutPandocData(w)),
    };
  } finally {
    rmSync(outputDir, { recursive: true, force: true });
  }
}
