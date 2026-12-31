import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

/**
 * The save rules' cases (conformance/save-rules.json), run against a store in memory. iasp-mcp stores no documents, so
 * what is tested here is the cases: that a store can pass them all, and that one which breaks a rule fails.
 */

interface Change {
  old_text: string;
  new_text: string;
}
interface SaveRequest {
  base: string | null;
  source?: string;
  changes?: Change[];
  claims?: Record<string, string>;
}
interface Expected {
  result: "saved" | "unchanged" | "stale" | "bad-changes";
  version?: string;
  current?: string;
}
type Step =
  | { save: SaveRequest & { by: string; expect: Expected } }
  | { at_once: (SaveRequest & { by: string })[]; expect: { saved: number; stale: number } };
interface Version {
  source: string;
  saved_by: string;
}
interface Case {
  id: string;
  rule: number;
  title: string;
  given?: { outputs?: "unavailable" };
  steps: Step[];
  versions: Version[] | null;
}

const { cases } = JSON.parse(readFileSync(new URL("../conformance/save-rules.json", import.meta.url), "utf8")) as { cases: Case[] };

type SaveResult =
  | { result: "saved" | "unchanged"; version: string }
  | { result: "stale"; current: { version: string; source: string } | null }
  | { result: "bad-changes" };

/** The source with every change applied, or null when they can't all be: rule 7. */
function applyChanges(source: string, changes: Change[]): string | null {
  const places: { start: number; end: number; text: string }[] = [];
  for (const { old_text, new_text } of changes) {
    const start = old_text ? source.indexOf(old_text) : -1;
    if (start === -1 || source.indexOf(old_text, start + 1) !== -1) return null;
    places.push({ start, end: start + old_text.length, text: new_text });
  }
  places.sort((a, b) => a.start - b.start);
  if (places.some((p, i) => i > 0 && p.start < places[i - 1].end)) return null;
  let out = "";
  let from = 0;
  for (const p of places) {
    out += source.slice(from, p.start) + p.text;
    from = p.end;
  }
  return out + source.slice(from);
}

/** What a store that breaks a rule does differently. */
interface Faults {
  keepsOnlyLatest?: boolean;
  savesUnchanged?: boolean;
  lastWriteWins?: boolean;
  staleWithoutSource?: boolean;
  checksThenWrites?: boolean;
  trustsClaims?: boolean;
  normalizes?: (source: string) => string;
  refusesInvalid?: boolean;
  rendersFirst?: boolean;
  apply?: (source: string, changes: Change[]) => string | null;
}

class MemoryStore {
  private kept: { version: string; source: string; saved_by: string }[] = [];
  private count = 0;

  constructor(
    private readonly outputsAvailable: boolean,
    private readonly faults: Faults = {},
  ) {}

  versions(): Version[] {
    return this.kept.map(({ source, saved_by }) => ({ source, saved_by }));
  }

  async save(request: SaveRequest, signedIn: string): Promise<SaveResult> {
    const { faults } = this;
    if (faults.rendersFirst && !this.outputsAvailable) throw new Error("Ghost is unavailable");
    await Promise.resolve();
    const current = this.kept.at(-1);
    if (!faults.lastWriteWins && request.base !== (current?.version ?? null)) {
      return { result: "stale", current: current ? { version: current.version, source: faults.staleWithoutSource ? "" : current.source } : null };
    }
    if (faults.checksThenWrites) await new Promise((done) => setTimeout(done, 1));
    // From here to the push nothing waits, so no other save can come between the check and the write.
    let source = request.source ?? (current ? (faults.apply ?? applyChanges)(current.source, request.changes ?? []) : null);
    if (source === null) return { result: "bad-changes" };
    if (faults.normalizes) source = faults.normalizes(source);
    if (faults.refusesInvalid && (!source || source.split(":::").length % 2 === 0)) throw new Error("The source is not valid");
    if (current && source === current.source && !faults.savesUnchanged) return { result: "unchanged", version: current.version };
    const version = `r${++this.count}`;
    if (faults.keepsOnlyLatest) this.kept = [];
    this.kept.push({ version, source, saved_by: (faults.trustsClaims && request.claims?.saved_by) || signedIn });
    return { result: "saved", version };
  }
}

/** Runs one case; throws when the store does anything the case doesn't expect. */
async function run(c: Case, faults: Faults = {}): Promise<void> {
  const store = new MemoryStore(c.given?.outputs !== "unavailable", faults);
  /** The store's own name for each `v1`, `v2`…, with the source saved under it. */
  const names = new Map<string, { version: string; source: string }>();
  const request = ({ base, source, changes, claims }: SaveRequest): SaveRequest => ({
    base: base === null ? null : names.get(base)!.version,
    ...(source !== undefined ? { source } : {}),
    ...(changes ? { changes } : {}),
    ...(claims ? { claims } : {}),
  });

  for (const step of c.steps) {
    const before = store.versions().length;
    if ("save" in step) {
      const { expect: want, by } = step.save;
      const got = await store.save(request(step.save), by);
      expect(got.result).toBe(want.result);
      if (got.result === "saved") names.set(want.version!, { version: got.version, source: store.versions().at(-1)!.source });
      if (got.result === "unchanged") expect(got.version).toBe(names.get(want.version!)!.version);
      if (got.result === "stale") expect(got.current).toEqual(names.get(want.current!));
      expect(store.versions().length).toBe(before + (want.result === "saved" ? 1 : 0));
    } else {
      const results = await Promise.all(step.at_once.map((s) => store.save(request(s), s.by)));
      const saved = results.filter((r) => r.result === "saved");
      const stale = results.filter((r) => r.result === "stale");
      expect({ saved: saved.length, stale: stale.length }).toEqual(step.expect);
      expect(store.versions().length).toBe(before + 1);
      const winner = { version: (saved[0] as { version: string }).version, source: store.versions().at(-1)!.source };
      for (const r of stale) expect((r as { current: unknown }).current).toEqual(winner);
    }
  }
  if (c.versions) expect(store.versions()).toEqual(c.versions);
}

const replaceInTurn = (source: string, changes: Change[]) =>
  changes.reduce<string | null>((text, { old_text, new_text }) => (text?.includes(old_text) ? text.replace(old_text, () => new_text) : null), source);

const FAULTS: { name: string; rule: number; faults: Faults }[] = [
  { name: "keeps only the latest version", rule: 1, faults: { keepsOnlyLatest: true } },
  { name: "makes a version of an unchanged source", rule: 1, faults: { savesUnchanged: true } },
  { name: "lets the last write win", rule: 2, faults: { lastWriteWins: true } },
  { name: "refuses a stale save without the current source", rule: 2, faults: { staleWithoutSource: true } },
  { name: "checks the version, then writes in a second step", rule: 2, faults: { checksThenWrites: true } },
  { name: "believes the request about who saved", rule: 3, faults: { trustsClaims: true } },
  { name: "rewrites line endings", rule: 4, faults: { normalizes: (s) => s.replaceAll("\r\n", "\n") } },
  { name: "trims the source", rule: 4, faults: { normalizes: (s) => `${s.trim()}\n` } },
  { name: "composes letters", rule: 4, faults: { normalizes: (s) => s.normalize("NFC") } },
  { name: "refuses a source with errors", rule: 5, faults: { refusesInvalid: true } },
  { name: "renders to an output first", rule: 6, faults: { rendersFirst: true } },
  { name: "applies changes one after another", rule: 7, faults: { apply: replaceInTurn } },
  {
    name: "applies the changes that fit and skips the rest",
    rule: 7,
    faults: { apply: (s, changes) => changes.reduce((text, c) => applyChanges(text, [c]) ?? text, s) },
  },
];

describe("save rule cases", () => {
  it("have distinct ids and cover every rule", () => {
    expect(new Set(cases.map((c) => c.id)).size).toBe(cases.length);
    expect([...new Set(cases.map((c) => c.rule))].sort()).toEqual([1, 2, 3, 4, 5, 6, 7]);
  });

  for (const c of cases) it(`rule ${c.rule}, ${c.id}: ${c.title}`, () => run(c));

  for (const { name, rule, faults } of FAULTS) {
    it(`fail a store that ${name}`, async () => {
      const failed: Case[] = [];
      for (const c of cases) await run(c, faults).catch(() => failed.push(c));
      expect(failed.map((c) => c.rule)).toContain(rule);
    });
  }
});
