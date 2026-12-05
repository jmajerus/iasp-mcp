import fs from "node:fs";
import path from "node:path";
import type { DB } from "./db.js";
import { readCursor } from "./terminology.js";

export function readDeployed(env: NodeJS.ProcessEnv): { commit?: unknown } | null {
  try {
    return JSON.parse(fs.readFileSync(path.join(path.dirname(env.IASP_DB ?? "data/iasp.db"), "deployed.json"), "utf8"));
  } catch {
    return null; // No deployment record on a fresh installation.
  }
}

/**
 * Which IASP a document was rendered with: the vocabulary's place in terminology-mcp's change log (the
 * dialect a source is read in) and the renderer's deployed commit. Whoever keeps a source records it, so a
 * later renderer knows what the source meant.
 */
export interface IaspEdition {
  vocabulary: { log: string; through: number } | null;
  renderer: string | null;
}

export function iaspEdition(db: DB, env: NodeJS.ProcessEnv = process.env): IaspEdition {
  const cursor = readCursor(db);
  const commit = readDeployed(env)?.commit;
  return {
    vocabulary: cursor?.log ? { log: cursor.log, through: cursor.through } : null,
    renderer: typeof commit === "string" && commit ? commit : null,
  };
}
