import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { openDb, setMeta } from "../src/db.js";
import { iaspEdition } from "../src/edition.js";
import { SCHEME_ID } from "../src/terminology.js";

describe("iaspEdition: which IASP a render used", () => {
  it("names the vocabulary's change-log position and the deployed renderer commit", () => {
    const dir = mkdtempSync(join(tmpdir(), "iasp-edition-"));
    try {
      const db = openDb(":memory:");
      const env = { IASP_DB: join(dir, "iasp.db") };
      expect(iaspEdition(db, env)).toEqual({ vocabulary: null, renderer: null });

      setMeta(db, `terminology:${SCHEME_ID}`, JSON.stringify({ log: "log-1", through: 879, blocked: null }));
      writeFileSync(join(dir, "deployed.json"), JSON.stringify({ branch: "main", commit: "abc123" }));
      expect(iaspEdition(db, env)).toEqual({ vocabulary: { log: "log-1", through: 879 }, renderer: "abc123" });
      db.close();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
