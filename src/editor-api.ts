import { readFileSync } from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import { resolve } from "node:path";
import { Worker } from "node:worker_threads";
import { type DB, PROJECT_ROOT } from "./db.js";
import { EDITOR_JOBS, type WorkerJob } from "./editor-jobs.js";
import type { WorkerRequest } from "./editor-worker.js";

/**
 * What applications that let people edit IASP call from their own servers: POST /api/editor/check, preview and compare,
 * and the browser module they pass on to their pages. Nothing is kept between calls, no other service is asked, and
 * nothing that a source names is opened. See docs/editor-and-resolved-document.md.
 *
 * Each job runs in a worker thread, because some sources would keep the Markdown code busy for minutes: a thread can be
 * stopped, and the server goes on answering meanwhile.
 */

export const EDITOR_ELEMENT_PATH = "/elements/iasp-editor.js";
const EDITOR_ELEMENT_FILE = resolve(PROJECT_ROOT, "assets/elements/iasp-editor.js");

export const MAX_BODY = 16 * 1024 * 1024;
export const JOB_LIMIT_MS = 30_000;
/** How long a request may take to arrive. Node's own limit is 5 minutes. */
export const BODY_LIMIT_MS = 30_000;
const MAX_WORKERS = 4;
const MAX_WAITING = 40;

export interface Answer {
  status: number;
  json: string;
}
export const refusal = (status: number, error: string): Answer => ({ status, json: JSON.stringify({ error }) });

/** Worker threads for one database, started when needed and kept for the next job. */
export class EditorWorkers {
  private readonly idle: Worker[] = [];
  private busy = 0;
  private readonly waiting: (() => void)[] = [];

  constructor(
    private readonly database: string,
    private readonly limitMs = JOB_LIMIT_MS,
    private readonly most = MAX_WORKERS,
  ) {}

  private start(): Worker {
    // Run from TypeScript (npm run serve, the tests), the worker needs the same loader.
    const typescript = import.meta.url.endsWith(".ts");
    const worker = new Worker(new URL(typescript ? "./editor-worker.ts" : "./editor-worker.js", import.meta.url), {
      workerData: { db: this.database },
      ...(typescript ? { execArgv: ["--import", "tsx"] } : {}),
    });
    worker.unref();
    // One that fails while idle is dropped; one that fails at work is answered for in `run`.
    worker.on("error", (error) => console.error(error));
    worker.on("exit", () => {
      const i = this.idle.indexOf(worker);
      if (i !== -1) this.idle.splice(i, 1);
    });
    return worker;
  }

  async run(job: WorkerJob, json: string): Promise<Answer> {
    if (this.busy >= this.most) {
      if (this.waiting.length >= MAX_WAITING) return refusal(503, "The server is busy; try again in a moment.");
      await new Promise<void>((ready) => this.waiting.push(ready)); // whoever finishes hands over its place, still counted in `busy`
    } else this.busy++;
    const worker = this.idle.pop() ?? this.start();
    try {
      return await new Promise<Answer>((done) => {
        const finish = (answer: Answer, reusable: boolean) => {
          clearTimeout(timer);
          worker.off("message", onMessage).off("exit", onExit);
          if (reusable) this.idle.push(worker);
          else void worker.terminate();
          done(answer);
        };
        const onMessage = (answer: Answer) => finish(answer, true);
        const onExit = () => finish(refusal(500, "The server failed to answer."), false);
        const timer = setTimeout(
          () => finish(refusal(422, `The source took more than ${this.limitMs / 1000} seconds, so this was stopped.`), false),
          this.limitMs,
        );
        worker.on("message", onMessage).on("exit", onExit);
        worker.postMessage({ job, json, deadline: Date.now() + this.limitMs } satisfies WorkerRequest);
      });
    } finally {
      const next = this.waiting.shift();
      if (next) next();
      else this.busy--;
    }
  }

  async close(): Promise<void> {
    await Promise.all(this.idle.splice(0).map((worker) => worker.terminate()));
  }
}

/** The request's JSON text, or why it can't be taken. */
export async function readBody(req: IncomingMessage, limitMs = BODY_LIMIT_MS): Promise<{ json: string } | { refused: Answer }> {
  // Also what keeps a page elsewhere from posting here: a browser asks permission before it sends this type, and gets none.
  if (!/^application\/json\s*(?:;|$)/i.test(req.headers["content-type"] ?? "")) return { refused: refusal(415, "Send application/json.") };
  const chunks: Buffer[] = [];
  let size = 0;
  let timer: NodeJS.Timeout | undefined;
  // Listeners, not `for await`, which closes the connection when it stops early: the refusal has to be sent first.
  const refused = await new Promise<Answer | null>((done, fail) => {
    timer = setTimeout(() => done(refusal(408, `The request took more than ${limitMs / 1000} seconds to arrive.`)), limitMs);
    req.on("data", (chunk: Buffer) => {
      size += chunk.length;
      if (size > MAX_BODY) done(refusal(413, `The request is larger than ${MAX_BODY / 1024 / 1024} MB.`));
      else chunks.push(chunk);
    });
    req.on("end", () => done(null)).on("error", fail).on("close", () => fail(new Error("The connection closed before the request had arrived.")));
  }).finally(() => {
    clearTimeout(timer);
    req.pause().removeAllListeners("data");
  });
  if (refused) return { refused };
  try {
    return { json: new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(chunks)) };
  } catch {
    return { refused: refusal(400, "The request is not UTF-8.") };
  }
}

/** Of every JSON answer to an application. */
export const JSON_HEADERS = { "content-type": "application/json; charset=utf-8", "cache-control": "no-store", "x-content-type-options": "nosniff" };
const NO_SNIFF = { "x-content-type-options": "nosniff" };

/** A handler for the editor's paths. It answers false, and does nothing, for any other. */
export function editorRoutes(db: DB, workers = new EditorWorkers(db.name), bodyLimitMs = BODY_LIMIT_MS) {
  const handle = async (req: IncomingMessage, res: ServerResponse, pathname: string): Promise<boolean> => {
    if (pathname === EDITOR_ELEMENT_PATH) {
      if (req.method !== "GET" && req.method !== "HEAD") res.writeHead(405, { allow: "GET, HEAD" }).end();
      else {
        res
          .writeHead(200, { "content-type": "text/javascript; charset=utf-8", "cache-control": "no-cache", ...NO_SNIFF })
          .end(req.method === "HEAD" ? undefined : readFileSync(EDITOR_ELEMENT_FILE));
      }
      return true;
    }
    const job = EDITOR_JOBS.find((j) => pathname === `/api/editor/${j}`);
    if (!job) return false;

    const send = ({ status, json }: Answer, headers: Record<string, string> = {}) =>
      void res.writeHead(status, { ...JSON_HEADERS, ...headers }).end(json);
    if (req.method !== "POST") send(refusal(405, "Use POST."), { allow: "POST" });
    else {
      const body = await readBody(req, bodyLimitMs);
      if ("refused" in body) send(body.refused, { connection: "close" });
      else send(await workers.run(job, body.json));
    }
    return true;
  };
  return { handle, close: () => workers.close() };
}
