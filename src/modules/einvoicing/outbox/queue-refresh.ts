import type Database from "better-sqlite3";
import { enqueueOrExpediteJob } from "@/core/jobs/job-queue";
import { JOB_REFRESH } from "./job-kinds";

/** Queues the check of refresh.ts from the start, also when one is waiting to go on where it stopped. */
export function queueRefresh(sqlite: Database.Database, now = new Date()) {
  enqueueOrExpediteJob(sqlite, { kind: JOB_REFRESH, dedupeKey: "all", payload: {} }, now);
  sqlite.prepare("UPDATE background_jobs SET payload_json = '{}' WHERE kind = ? AND status IN ('pending', 'failed')").run(JOB_REFRESH);
}
