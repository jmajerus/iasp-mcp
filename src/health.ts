import type { DB } from "./db.js";
import { VERSION } from "./mcp.js";
import { iaspStatus } from "./queries.js";
import { detectToolchain } from "./render.js";
import type { TermSyncStatus } from "./terminology.js";
import { readDeployed } from "./edition.js";

export function healthStatus(db: DB, termSync?: () => TermSyncStatus, env: NodeJS.ProcessEnv = process.env) {
  const deployed = readDeployed(env);
  const status = iaspStatus(db);
  const toolchain = detectToolchain();
  return {
    ok: true,
    version: VERSION,
    scheme: status.scheme,
    counts: status.counts,
    terminology_cursor: status.terminology_cursor,
    ...(termSync ? { terminology_sync: termSync() } : {}),
    toolchain,
    deployed,
  };
}
