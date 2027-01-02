import type { IncomingMessage, ServerResponse } from "node:http";
import type { DB } from "./db.js";
import { type Answer, EditorWorkers, JSON_HEADERS, readBody, refusal } from "./editor-api.js";

/**
 * POST /api/pdf/render, for an application that keeps the PDFs of its texts. Like the Ghost render, it changes nothing,
 * so it needs no key. LaTeX takes seconds, and minutes for a book, so it runs in a thread of its own, one at a time, and
 * the server goes on answering. See docs/pdf-api.md.
 */
export const PDF_RENDER_PATH = "/api/pdf/render";
/** More than Pandoc gets (render.ts), so that its reason arrives. */
const LIMIT_MS = 150_000;

/** A handler for this path. It answers false, and does nothing, for any other. */
export function pdfRoutes(db: DB, workers = new EditorWorkers(db.name, LIMIT_MS, 1)) {
  const handle = async (req: IncomingMessage, res: ServerResponse, pathname: string, via: string): Promise<boolean> => {
    if (pathname !== PDF_RENDER_PATH) return false;
    const send = ({ status, json }: Answer, headers: Record<string, string> = {}) => void res.writeHead(status, { ...JSON_HEADERS, ...headers }).end(json);
    // The body isn't read, so the connection can't be used again.
    const close = { connection: "close" };
    if (via !== "lan") send(refusal(403, "Only an application on the local network can use this."), close);
    else if (req.method !== "POST") send(refusal(405, "Use POST."), { allow: "POST", ...close });
    else {
      const body = await readBody(req);
      if ("refused" in body) send(body.refused, close);
      else send(await workers.run("pdf", body.json));
    }
    return true;
  };
  return { handle, close: () => workers.close() };
}
