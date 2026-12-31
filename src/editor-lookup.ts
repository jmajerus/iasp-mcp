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
/** Only a few images load at once, so a server that never answers mustn't take all the time from the others. */
const ONE_IMAGE_LIMIT_MS = 3_000;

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
  credit(provenance: unknown, authors?: string[]): Promise<CreditLookup>;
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
    credit: (provenance, authors) => inTime(fetchCreditLine(provenance, { authors, env }), { unavailable: TOO_SLOW }),
  };
}

type FetchMedia = (url: string, limits: { timeoutMs: number; maxBytes: number }) => Promise<{ type: string; bytes: Uint8Array }>;

/**
 * The web images among `addresses` as data URIs. One that can't be had, or is over a limit, isn't in the answer.
 * Each download has its largest size set aside before it starts, so those under way count towards the total too.
 */
export async function webImages(addresses: string[], limitMs = IMAGES_LIMIT_MS): Promise<Map<string, string>> {
  const found = new Map<string, string>();
  const wanted = [...new Set(addresses)].filter((a) => /^https?:\/\//i.test(a)).slice(0, MAX_IMAGES);
  if (!wanted.length || limitMs <= 0) return found;
  const { fetchMedia } = (await import(pathToFileURL(MEDIA_FETCHER).href)) as { fetchMedia: FetchMedia };
  const end = Date.now() + limitMs;
  let left = MAX_ALL_IMAGES;
  const underWay = new Set<Promise<void>>();
  const one = async (address: string, room: number) => {
    let used = 0;
    try {
      const { type, bytes } = await fetchMedia(address, { timeoutMs: Math.min(ONE_IMAGE_LIMIT_MS, Math.max(1, end - Date.now())), maxBytes: room });
      if (!type.startsWith("image/")) return;
      used = bytes.length;
      found.set(address, `data:${type};base64,${Buffer.from(bytes).toString("base64")}`);
    } catch {
      // it shows as an image that wasn't found
    } finally {
      left += room - used;
    }
  };
  for (const address of wanted) {
    while (left < MAX_IMAGE && underWay.size) await Promise.race(underWay);
    if (left <= 0 || Date.now() >= end) break;
    const room = Math.min(MAX_IMAGE, left);
    left -= room;
    const download: Promise<void> = one(address, room).finally(() => underWay.delete(download));
    underWay.add(download);
  }
  await Promise.all(underWay);
  return found;
}
