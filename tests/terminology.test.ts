import { describe, expect, it } from "vitest";
import { openDb } from "../src/db.js";
import { getTerm } from "../src/queries.js";
import { readCursor, runTermSync, type TerminologyClient } from "../src/terminology.js";

describe("terminology-mcp subscriber sync for iasp", () => {
  it("bootstraps from state and applies incremental term and set changes", async () => {
    const db = openDb(":memory:");
    expect(readCursor(db)).toBeNull();

    // The mocked server starts at the bundled snapshot's own version, so the cursor matches the
    // terms it bootstraps from, and the next change is one past it.
    const seed = (await import("../vocab/iasp-seed.json", { with: { type: "json" } })).default;
    const snapshot = seed.version;
    const next = snapshot + 1;

    const baseTerm = db.prepare("SELECT * FROM terms WHERE slug = 'insight'").get() as {
      id: string;
      slug: string;
    };

    const client: TerminologyClient = {
      baseUrl: "http://terminology-mcp.localdomain:8000",
      async state() {
        return {
          log: "log-1",
          version: snapshot,
          head: snapshot,
          terms: seed.terms as never,
          sets: seed.sets as never,
        };
      },
      async changes(since: number) {
        if (since === snapshot) {
          return {
            log: "log-1",
            version: next,
            changes: [
              {
                n: next,
                kind: "added",
                after: {
                  id: "t_custom_coda",
                  scheme: "iasp",
                  slug: "coda",
                  label: "coda",
                  notations: [{ value: "coda", datatype: "https://id.linkcite.org/iasp/datatypes/class-token" }],
                  scopeNote: "A concluding thematic passage.",
                  status: "provisional",
                  broader: [baseTerm.id],
                },
              },
            ],
          };
        }
        return { log: "log-1", version: next, changes: [] };
      },
      async reportProgress() {
        return { ok: true };
      },
      async propose() {
        return { ok: true };
      },
    };

    const boot = await runTermSync({ db, client });
    expect(boot.outcome).toBe("bootstrapped");
    expect(boot.through).toBe(snapshot);
    expect(readCursor(db)).toEqual({ log: "log-1", through: snapshot, blocked: null });

    const step = await runTermSync({ db, client });
    expect(step.outcome).toBe("applied");
    expect(step.through).toBe(next);

    const coda = getTerm(db, "coda");
    expect(coda).toMatchObject({
      id: "t_custom_coda",
      slug: "coda",
      status: "provisional",
      axis: "modifier",
    });
  });
});
