import { z } from "zod";
import { AI_PLACEMENTS } from "./ai-credit.js";
import { compareSources } from "./compare.js";
import type { DB } from "./db.js";
import { iaspEdition } from "./edition.js";
import { checkSource, EditorRequestError } from "./editor-check.js";
import { PreviewError, previewSource } from "./editor-preview.js";
import { KEPT_FORMATS, type KeptFormat, renderFormat } from "./format-render.js";
import { asSource, SENT_SOURCE } from "./ghost-render.js";
import { ToolError } from "./queries.js";
import { SentFiles } from "./sent-files.js";

/** What the editor's endpoints do, apart from HTTP. editor-worker.ts runs these; editor-api.ts passes it the requests. */
export const EDITOR_JOBS = ["check", "preview", "compare"] as const;
export type EditorJob = (typeof EDITOR_JOBS)[number];
/** render-api.ts has its own address and workers for the last one. */
export type WorkerJob = EditorJob | "render";

export interface JobAnswer {
  status: number;
  body: unknown;
}

/** A long book chapter is about 150,000 characters. */
export const MAX_SOURCE = 500_000;
export const MAX_FILES = 500;

const source = z.string().max(MAX_SOURCE);
const files = z
  .record(z.string(), z.union([z.string(), z.strictObject({ base64: z.base64() })]))
  .refine((f) => Object.keys(f).length <= MAX_FILES, `at most ${MAX_FILES} files`)
  .default({});
const stage = z.enum(["final", "draft"]).default("final");
const quotes = z
  .record(
    z.string().regex(/^[1-9]\d{0,14}$/, "must be a quote's id"),
    z.strictObject({
      kind: z.enum(["quote", "note"]).optional(),
      text: z.string().optional(),
      citekey: z.string().optional(),
      former_citekeys: z.array(z.string()).optional(),
      locator: z.string().optional(),
    }),
  )
  .default({});
const blocks = z
  .union([z.array(z.string()), z.string().transform((s) => s.split(/\s+/).filter(Boolean))])
  .optional();

const CHECK = z.strictObject({ source, stage, files, quotes, blocks });
const PREVIEW = CHECK.extend({
  bibliography: z.array(z.looseObject({ id: z.union([z.string(), z.number()]) })).default([]),
  bibtex_content: z.string().max(MAX_SOURCE).optional(),
  csl: z.string().max(200).optional(),
  credit: z
    .union([
      z.strictObject({ line: z.string().min(1).max(2000), placement: z.enum(AI_PLACEMENTS).optional() }),
      z.strictObject({ provenance: z.record(z.string(), z.unknown()), placement: z.enum(AI_PLACEMENTS).optional() }),
    ])
    .optional(),
  look_up: z.boolean().default(false),
}).refine((p) => p.look_up || !p.credit || "line" in p.credit, "credit: send its 'line', or 'look_up' to have it made from 'provenance'");
const COMPARE = z.strictObject({ before: source, after: source, stage, files });
const RENDER = z.strictObject({ format: z.enum(Object.keys(KEPT_FORMATS) as [KeptFormat, ...KeptFormat[]]), version: SENT_SOURCE });

class BadRequest extends Error {}

function parsed<T>(schema: z.ZodType<T>, body: unknown): T {
  const result = schema.safeParse(body);
  if (result.success) return result.data;
  const { path, message } = result.error.issues[0];
  throw new BadRequest(`${path.length ? `${path.join(".")}: ` : ""}${message}`);
}

function sentFiles(record: z.infer<typeof files>): SentFiles {
  try {
    return new SentFiles(record);
  } catch (error) {
    if (error instanceof RangeError) throw new BadRequest(error.message);
    throw error;
  }
}

const JOBS: Record<WorkerJob, (db: DB, body: unknown, deadline: number) => unknown> = {
  check: async (db, body) => {
    const input = parsed(CHECK, body);
    const { scan: _scan, lookup: _lookup, ...result } = await checkSource(db, { ...input, files: sentFiles(input.files) });
    return result;
  },
  preview: (db, body, deadline) => {
    const input = parsed(PREVIEW, body);
    return previewSource(db, { ...input, files: sentFiles(input.files) }, deadline);
  },
  compare: (_db, body) => {
    const input = parsed(COMPARE, body);
    return compareSources(input.before, input.after, sentFiles(input.files), input.stage);
  },
  render: async (db, body) => {
    const { format, version } = parsed(RENDER, body);
    const iasp = iaspEdition(db);
    return { ...(await renderFormat(format, asSource(version))), iasp };
  },
};

/** Runs a job on a request's JSON text. `deadline` (a Date.now() time) is when the caller stops waiting. */
export async function runEditorJob(db: DB, job: WorkerJob, json: string, deadline: number): Promise<JobAnswer> {
  const refuse = (status: number, error: string): JobAnswer => ({ status, body: { error } });
  let body: unknown;
  try {
    body = JSON.parse(json);
  } catch {
    return refuse(400, "The request is not valid JSON.");
  }
  try {
    return { status: 200, body: await JOBS[job](db, body, deadline) };
  } catch (error) {
    if (error instanceof ToolError) return refuse(422, error.message);
    if (error instanceof PreviewError) return refuse(error.status, error.message);
    if (error instanceof BadRequest || error instanceof EditorRequestError) return refuse(400, error.message);
    if (error instanceof RangeError && /call stack/i.test(error.message)) return refuse(422, "The source's blocks are nested too deeply to read.");
    throw error;
  }
}
