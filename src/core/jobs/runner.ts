import "server-only";

import { hostname } from "node:os";
import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import Database from "better-sqlite3";
import { eq } from "drizzle-orm";
import { openBusinessDatabase } from "@/core/db/business";
import { getBusinessPaths } from "@/core/db/paths";
import { getSystemDb } from "@/core/db/system";
import { businesses } from "@/core/db/system-schema";
import { claimDueJobs, completeJob, failJob, nextDueAt, type ClaimedJob } from "./job-queue";

/**
 * In-process background runner (E-invoicing plan, Phase 0.6).
 *
 * - Business databases are opened through the normal connection pool only when
 *   they have a due job, so idle databases keep closing after five minutes.
 * - Which databases have work is learnt from `noteJobEnqueued` (same process)
 *   and from a periodic read-only scan of every database file (other processes,
 *   restarts), which does not migrate or keep the file open.
 * - Several Node processes may run it: claims use a lease in an IMMEDIATE
 *   transaction, so a job runs once; an expired lease is picked up again.
 */
export type JobContext = { sqlite: Database.Database; businessId: string; job: ClaimedJob };
export type JobHandler = (context: JobContext) => Promise<void> | void;

const handlers = new Map<string, JobHandler>();
const dueByBusiness = new Map<string, number>();
const OWNER = `${hostname()}:${process.pid}:${randomUUID().slice(0, 8)}`;
const TICK_MS = 15_000;
const RESCAN_MS = 10 * 60_000;

let timer: ReturnType<typeof setInterval> | null = null;
let ticking = false;
let lastScan = 0;

export function registerJobHandler(kind: string, handler: JobHandler) {
  handlers.set(kind, handler);
}

/** Call after enqueueing so this process picks the job up without waiting for a rescan. */
export function noteJobEnqueued(businessId: string, runAt: string | number | Date = new Date()) {
  const due = new Date(runAt).getTime();
  dueByBusiness.set(businessId, Math.min(due, dueByBusiness.get(businessId) ?? Infinity));
}

function scanAllBusinesses() {
  lastScan = Date.now();
  for (const business of getSystemDb().select().from(businesses).all()) {
    if (business.status === "trash") continue;
    const file = getBusinessPaths(business.directoryKey).database;
    if (!existsSync(file)) continue;
    let sqlite: Database.Database | null = null;
    try {
      sqlite = new Database(file, { readonly: true, fileMustExist: true });
      const hasTable = sqlite.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'background_jobs'").get();
      const due = hasTable ? nextDueAt(sqlite) : null;
      if (due) noteJobEnqueued(business.id, due);
    } catch {
      // Unreadable or locked file: picked up on the next scan.
    } finally {
      sqlite?.close();
    }
  }
}

async function runBusiness(businessId: string) {
  const business = getSystemDb().select().from(businesses).where(eq(businesses.id, businessId)).get();
  if (!business || business.status === "trash") return;
  const { sqlite } = openBusinessDatabase(business.directoryKey);
  const jobs = claimDueJobs(sqlite, OWNER, { limit: 10 });
  for (const job of jobs) {
    const handler = handlers.get(job.kind);
    try {
      if (!handler) throw new Error(`No handler registered for job kind "${job.kind}"`);
      await handler({ sqlite, businessId, job });
      completeJob(sqlite, job.id, OWNER);
    } catch (error) {
      failJob(sqlite, job, OWNER, error);
    }
  }
  const next = nextDueAt(sqlite);
  if (next) noteJobEnqueued(businessId, next);
}

/** One pass: rescans when due, then runs every business whose next job is due. */
export async function runBackgroundTick(now = Date.now()) {
  if (ticking) return;
  ticking = true;
  try {
    if (now - lastScan >= RESCAN_MS) scanAllBusinesses();
    for (const [businessId, due] of [...dueByBusiness]) {
      if (due > now) continue;
      dueByBusiness.delete(businessId);
      try {
        await runBusiness(businessId);
      } catch (error) {
        console.error(`[jobs] business ${businessId} failed:`, error);
        noteJobEnqueued(businessId, now + TICK_MS * 4);
      }
    }
  } finally {
    ticking = false;
  }
}

/** Started once from instrumentation.ts in the Node.js runtime. Set ERP_BACKGROUND_JOBS=off to disable. */
export function startBackgroundRunner() {
  if (timer || process.env.ERP_BACKGROUND_JOBS === "off") return;
  timer = setInterval(() => void runBackgroundTick(), TICK_MS);
  timer.unref?.();
}

export function stopBackgroundRunner() {
  if (timer) clearInterval(timer);
  timer = null;
}
