import { readFileSync } from "node:fs";
import { basename, extname, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { PROJECT_ROOT } from "./db.js";
import { type IncludeFolders, resolveIncludePath } from "./include-path.js";

/** Fetches web media from public addresses; resources.lua runs it for the other formats. */
export const MEDIA_FETCHER = resolve(PROJECT_ROOT, "assets/fetch-media.mjs");

export const MIME_TYPES: Record<string, string> = {
  ".avif": "image/avif",
  ".bmp": "image/bmp",
  ".gif": "image/gif",
  ".ico": "image/x-icon",
  ".jpeg": "image/jpeg",
  ".jpg": "image/jpeg",
  ".png": "image/png",
  ".svg": "image/svg+xml",
  ".webp": "image/webp",
  ".mp3": "audio/mpeg",
  ".m4a": "audio/mp4",
  ".ogg": "audio/ogg",
  ".wav": "audio/wav",
  ".mp4": "video/mp4",
  ".ogv": "video/ogg",
  ".webm": "video/webm",
  ".css": "text/css",
  ".html": "text/html",
  ".js": "text/javascript",
  ".pdf": "application/pdf",
  ".txt": "text/plain",
};

const TAG_RE = /<(?:img|video|audio|source|track|embed|iframe|script|input)\b(?:"[^"]*"|'[^']*'|[^'">])*>/gi;
// Every attribute with a value, so that one is never looked for inside another's text.
const ATTRIBUTE_RE = /(\s([^\s=>"'/]+)\s*=\s*)(?:"([^"]*)"|'([^']*)'|([^\s"'<>]+?)(?=\s|\/?>))/g;
const NAMES_A_FILE = /^(?:src|poster)$/i;

const dataUri = (type: string, bytes: Uint8Array) => `data:${type};base64,${Buffer.from(bytes).toString("base64")}`;

function decodeUrl(url: string): string {
  try {
    return decodeURIComponent(url);
  } catch {
    return url;
  }
}

function localFile(target: string, folders: IncludeFolders): string | null {
  const decoded = decodeUrl(target);
  for (const candidate of [target, decoded, decoded.replace(/[?#].*$/, "")]) {
    const path = candidate && resolveIncludePath(candidate, folders);
    if (!path) continue;
    try {
      return dataUri(MIME_TYPES[extname(path).toLowerCase()] ?? "application/octet-stream", readFileSync(path));
    } catch {
      // a folder, or not readable
    }
  }
  return null;
}

type FetchMedia = (url: string) => Promise<{ type: string; bytes: Uint8Array }>;
let fetchMedia: Promise<FetchMedia> | undefined;

async function webFile(url: string): Promise<string | null> {
  try {
    fetchMedia ??= import(pathToFileURL(MEDIA_FETCHER).href).then((m) => (m as { fetchMedia: FetchMedia }).fetchMedia);
    const { type, bytes } = await (await fetchMedia)(url);
    return dataUri(type, bytes);
  } catch {
    return null;
  }
}

/**
 * A stylesheet for a page that is read as HTML. The sheets are written for EPUB, where `epub:type` is in a namespace. In
 * HTML it is an attribute with a colon in its name, and a selector with a namespace never finds it.
 */
export const stylesForHtml = (path: string): string => readFileSync(path, "utf8").replace(/@namespace\b[^;]*;/g, "").replaceAll("[epub|type", "[epub\\:type");

/**
 * Puts the stylesheets (linked by file name) and the media an HTML render names into the page, so it is one file. This stands in for
 * Pandoc's --embed-resources, which reads any path: here a local file must pass the same check as an include
 * (include-path.ts), and one that doesn't stays a link.
 */
export async function embedResources(
  html: string,
  options: { folders: IncludeFolders; stylesheets: string[]; onWarning?: (message: string) => void },
): Promise<string> {
  const { folders, stylesheets, onWarning } = options;
  const found = new Map<string, string | null>();
  for (const [tag] of html.matchAll(TAG_RE)) {
    if (/\sdata-external\s*=\s*["']?1/i.test(tag)) continue;
    for (const m of tag.matchAll(ATTRIBUTE_RE)) if (NAMES_A_FILE.test(m[2])) found.set(m[3] ?? m[4] ?? m[5], null);
  }
  await Promise.all(
    [...found.keys()].map(async (raw) => {
      const target = raw.replaceAll("&quot;", '"').replaceAll("&#39;", "'").replaceAll("&amp;", "&");
      if (!target || /^(?:data:|#)/i.test(target)) return;
      const embedded = /^https?:\/\//i.test(target) ? await webFile(target) : localFile(target, folders);
      if (embedded) found.set(raw, embedded);
      else onWarning?.(`'${target}' was not put into the page: it is not public web media, or is not found, hidden, or outside the project folder.`);
    }),
  );
  const embedded = html.replace(TAG_RE, (tag) =>
    /\sdata-external\s*=\s*["']?1/i.test(tag)
      ? tag
      : tag.replace(ATTRIBUTE_RE, (attr, start: string, name: string, double?: string, single?: string, bare?: string) => {
          const uri = NAMES_A_FILE.test(name) && found.get(double ?? single ?? bare ?? "");
          return uri ? `${start}"${uri}"` : attr;
        }),
  );
  // Last, so that nothing in the page's own text is taken for one of these links.
  return stylesheets.reduce(
    (page, path) => page.replace(`<link rel="stylesheet" href="${basename(path)}" />`, () => `<style type="text/css">${stylesForHtml(path)}</style>`),
    embedded,
  );
}
