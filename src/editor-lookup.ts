import { pathToFileURL } from "node:url";
import { type CreditLookup, fetchCreditLine } from "./ai-credit.js";
import { type FetchedBibliography, fetchBibliography } from "./bibliography.js";
import { holdingsSameWork, type SameWorkResolver } from "./citekey-aliases.js";
import { MEDIA_FETCHER } from "./embed-resources.js";
import { fetchQuotes, type QuoteLookup } from "./provenance.js";

/**
 * What the preview looks up when an application asks it to (`look_up`): saved quotes, library records and the credit
 * line from this suite's own services, and web images from public addresses. The answers go to the renderer as if the
 * application had sent them, so the renderer itself still reaches nothing.
 *
 * A source decides how much there is to look up, so everything here has a limit, and going over one costs only what
 * wasn't found in time, never the preview.
 */
const LOOKUP_LIMIT_MS = 10_000;
const MAX_QUOTES = 200;
const IMAGES_LIMIT_MS = 6_000;
const MAX_IMAGES = 30;
const MAX_IMAGE = 5 * 1024 * 1024;
const MAX_ALL_IMAGES = 20 * 1024 * 1024;

const TOO_SLOW = "the lookup took too long";

function within<T>(limitMs: number, work: Promise<T>, otherwise: T): Promise<T> {
  let timer: NodeJS.Timeout;
  const late = new Promise<T>((done) => (timer = setTimeout(() => done(otherwise), Math.max(0, limitMs))));
  return Promise.race([work, late]).finally(() => clearTimeout(timer));
}

export interface Lookups {
  quotes(ids: number[]): Promise<QuoteLookup>;
  sameWork: SameWorkResolver;
  bibliography(cited: string[], authorKeys: Iterable<string>, required: Set<string>): Promise<FetchedBibliography>;
  credit(provenance: unknown): Promise<CreditLookup>;
}

/** All of them share one limit, which starts now. */
export function lookups(env: NodeJS.ProcessEnv = process.env, limitMs = LOOKUP_LIMIT_MS): Lookups {
  const end = Date.now() + limitMs;
  const inTime = <T>(work: Promise<T>, otherwise: T) => within(end - Date.now(), work, otherwise);
  return {
    quotes: async (ids) => {
      const asked = ids.slice(0, MAX_QUOTES);
      const found = await inTime(fetchQuotes(asked, env), { quotes: new Map(), errors: new Map(), unavailable: TOO_SLOW });
      for (const id of ids.slice(MAX_QUOTES)) found.errors.set(id, `a preview looks up ${MAX_QUOTES} quotes at most`);
      return found;
    },
    sameWork: (pairs) => inTime(holdingsSameWork(env)(pairs), { same: new Set(), unavailable: TOO_SLOW }),
    bibliography: (cited, authorKeys, required) =>
      inTime(fetchBibliography(cited, { authorKeys, required, env }), {
        items: [],
        report: { sources: {}, missing: [], ambiguous: [], unfiled: [], warnings: [`Library records: ${TOO_SLOW}.`] },
      }),
    credit: (provenance) => inTime(fetchCreditLine(provenance, { env }), { unavailable: TOO_SLOW }),
  };
}

type FetchMedia = (url: string, limits: { timeoutMs: number; maxBytes: number }) => Promise<{ type: string; bytes: Uint8Array }>;

/** The web images among `addresses` as data URIs. One that can't be had, or is over a limit, isn't in the answer. */
export async function webImages(addresses: string[], limitMs = IMAGES_LIMIT_MS): Promise<Map<string, string>> {
  const found = new Map<string, string>();
  const wanted = [...new Set(addresses)].filter((a) => /^https?:\/\//i.test(a)).slice(0, MAX_IMAGES);
  if (!wanted.length || limitMs <= 0) return found;
  const { fetchMedia } = (await import(pathToFileURL(MEDIA_FETCHER).href)) as { fetchMedia: FetchMedia };
  let size = 0;
  const one = async (address: string) => {
    const { type, bytes } = await fetchMedia(address, { timeoutMs: limitMs, maxBytes: MAX_IMAGE });
    if (!type.startsWith("image/") || size + bytes.length > MAX_ALL_IMAGES) return;
    size += bytes.length;
    found.set(address, `data:${type};base64,${Buffer.from(bytes).toString("base64")}`);
  };
  await Promise.allSettled(wanted.map(one));
  return found;
}
