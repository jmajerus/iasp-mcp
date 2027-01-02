import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ghostCsl } from "./csl.js";
import { isAboutPandocData } from "./editor-preview.js";
import type { GhostSource } from "./ghost-render.js";
import { renderDocument } from "./render.js";

/** A version as a PDF to read on a screen, for an application that keeps it. It cites as the version's Ghost post does. */
export async function renderPdf({ csl, ...version }: GhostSource, env: NodeJS.ProcessEnv = process.env) {
  // In the render folder, anyone on the network could read it at /renders/.
  const outputDir = mkdtempSync(join(tmpdir(), "iasp-pdf-"));
  try {
    const made = await renderDocument({ ...version, csl: ghostCsl(csl, env), env, formats: ["pdf"], outputDir, outputBasename: "piece" });
    const pdf = readFileSync(join(outputDir, "piece.pdf"));
    const warnings = [...made.ai_disclosure.warnings, ...(made.bibliography?.warnings ?? []), ...made.artifacts[0].warnings];
    return {
      title: made.title,
      pdf: pdf.toString("base64"),
      sha256: createHash("sha256").update(pdf).digest("hex"),
      warnings: [...new Set(warnings)].filter((w) => !isAboutPandocData(w)),
    };
  } finally {
    rmSync(outputDir, { recursive: true, force: true });
  }
}
