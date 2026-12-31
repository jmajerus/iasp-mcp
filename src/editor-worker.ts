import { parentPort, workerData } from "node:worker_threads";
import { openDb } from "./db.js";
import { type EditorJob, runEditorJob } from "./editor-jobs.js";

/** One job at a time from editor-api.ts, which stops this thread when a job takes too long. */
export interface WorkerRequest {
  job: EditorJob;
  json: string;
  deadline: number;
}

// Its own connection: it sees the terms the server syncs.
const db = openDb((workerData as { db: string }).db, { seed: (workerData as { db: string }).db === ":memory:" });

parentPort!.on("message", async ({ job, json, deadline }: WorkerRequest) => {
  try {
    const { status, body } = await runEditorJob(db, job, json, deadline);
    parentPort!.postMessage({ status, json: JSON.stringify(body) });
  } catch (error) {
    console.error(error);
    parentPort!.postMessage({ status: 500, json: JSON.stringify({ error: "The server failed to answer." }) });
  }
});
