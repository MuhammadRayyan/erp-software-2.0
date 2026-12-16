import "server-only";

import { hostname } from "node:os";
import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import Database from "better-sqlite3";
import { eq } from "drizzle-orm";
import { businessJobMode, openBusinessDatabase, READ_ONLY_ACCOUNT_JOB_KINDS } from "@/core/db/business";
import { getBusinessPaths } from "@/core/db/paths";
import { getSystemDb } from "@/core/db/system";
import { businesses } from "@/core/db/system-schema";
import { claimDueJobs, completeJob, deferJob, failJob, isJobDeferred, nextDueAt, type ClaimedJob } from "./job-queue";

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
 * - The same rules as opening a business apply: nothing runs for an archived
 *   or suspended business, or one whose owner's account is suspended. Its jobs
 *   stay queued (not failed) and run after it is restored, picked up by the
 *   next scan. A read-only account runs only the e-invoicing jobs
 *   (`READ_ONLY_ACCOUNT_JOB_KINDS`); its other jobs wait the same way.
 * - A handler may name when its jobs wait for a business (`holdWhile`, for
 *   example a module the account has switched off): they are not claimed, so
 *   never failed and no attempt is counted, and run from the first pass after
 *   the hold ends (the next scan finds them).
 * - A handler that finds it cannot run yet for a reason outside the job (the
 *   hold began between claim and run) throws `JobDeferred`: the job goes back
 *   to pending without counting the attempt.
 */
type JobContext = { sqlite: Database.Database; businessId: string; job: ClaimedJob };
export type JobHandler = (context: JobContext) => Promise<void> | void;
export type JobHandlerOptions = {
  /** While this returns true for a business, its jobs of this kind wait (see above). */
  holdWhile?: (businessId: string) => boolean;
};

// Next.js may load this module once per route bundle (instrumentation, server
// actions, route handlers), so the runner's state lives on globalThis: a job
// noted by a server action reaches the timer started by instrumentation.ts.
type RunnerState = {
  handlers: Map<string, JobHandler>;
  holds: Map<string, (businessId: string) => boolean>;
  dueByBusiness: Map<string, number>;
  owner: string;
  timer: ReturnType<typeof setInterval> | null;
  ticking: boolean;
  lastScan: number;
};
const STATE_KEY = Symbol.for("erp.backgroundRunner");
const globalRunner = globalThis as unknown as { [STATE_KEY]?: RunnerState };
function state(): RunnerState {
  globalRunner[STATE_KEY] ??= {
    handlers: new Map(),
    holds: new Map(),
    dueByBusiness: new Map(),
    owner: `${hostname()}:${process.pid}:${randomUUID().slice(0, 8)}`,
    timer: null,
    ticking: false,
    lastScan: 0,
  };
  return globalRunner[STATE_KEY];
}
const TICK_MS = 15_000;
const RESCAN_MS = 10 * 60_000;

export function registerJobHandler(kind: string, handler: JobHandler, options: JobHandlerOptions = {}) {
  const { handlers, holds } = state();
  handlers.set(kind, handler);
  if (options.holdWhile) holds.set(kind, options.holdWhile);
  else holds.delete(kind);
}

/** Job kinds whose `holdWhile` holds them for this business right now (each check runs once). */
function heldKinds(businessId: string): string[] {
  const { holds } = state();
  if (!holds.size) return [];
  const results = new Map<(businessId: string) => boolean, boolean>();
  return [...holds].filter(([, holdWhile]) => {
    if (!results.has(holdWhile)) results.set(holdWhile, holdWhile(businessId));
    return results.get(holdWhile);
  }).map(([kind]) => kind);
}

/** Call after enqueueing so this process picks the job up without waiting for a rescan. */
export function noteJobEnqueued(businessId: string, runAt: string | number | Date = new Date()) {
  const due = new Date(runAt).getTime();
  const { dueByBusiness } = state();
  dueByBusiness.set(businessId, Math.min(due, dueByBusiness.get(businessId) ?? Infinity));
}

function scanAllBusinesses() {
  state().lastScan = Date.now();
  for (const business of getSystemDb().select().from(businesses).all()) {
    const mode = businessJobMode(business);
    if (mode === "none") continue;
    const file = getBusinessPaths(business.directoryKey).database;
    if (!existsSync(file)) continue;
    let sqlite: Database.Database | null = null;
    try {
      sqlite = new Database(file, { readonly: true, fileMustExist: true });
      const hasTable = sqlite.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'background_jobs'").get();
      const due = hasTable ? nextDueAt(sqlite, mode === "read_only" ? READ_ONLY_ACCOUNT_JOB_KINDS : undefined, heldKinds(business.id)) : null;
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
  // Not claimed, so not failed: the jobs wait until the business may run again.
  const mode = business ? businessJobMode(business) : "none";
  if (!business || mode === "none") return;
  const { sqlite } = openBusinessDatabase(business.directoryKey);
  const { owner, handlers } = state();
  // Only claim kinds this process can run (handlers register at startup), not
  // held ones and, for a read-only account, only the e-invoicing jobs.
  const held = heldKinds(businessId);
  const kinds = [...handlers.keys()].filter((kind) => (mode === "all" || READ_ONLY_ACCOUNT_JOB_KINDS.includes(kind)) && !held.includes(kind));
  const jobs = claimDueJobs(sqlite, owner, { limit: 10, kinds });
  for (const job of jobs) {
    const handler = handlers.get(job.kind);
    try {
      if (!handler) throw new Error(`No handler registered for job kind "${job.kind}"`);
      await handler({ sqlite, businessId, job });
      completeJob(sqlite, job.id, owner);
    } catch (error) {
      if (isJobDeferred(error)) deferJob(sqlite, job, owner, error.delayMs);
      else failJob(sqlite, job, owner, error);
    }
  }
  const next = nextDueAt(sqlite, mode === "read_only" ? READ_ONLY_ACCOUNT_JOB_KINDS : undefined, held);
  if (next) noteJobEnqueued(businessId, next);
}

/** One pass: rescans when due, then runs every business whose next job is due. */
export async function runBackgroundTick(now = Date.now()) {
  const current = state();
  if (current.ticking) return;
  current.ticking = true;
  const { dueByBusiness } = current;
  try {
    if (now - current.lastScan >= RESCAN_MS) scanAllBusinesses();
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
    current.ticking = false;
  }
}

/**
 * Asks the runner to process `businessId` now (after a user queued work),
 * without waiting for the next tick. A no-op when the runner is disabled.
 */
export function kickBackgroundRunner(businessId: string) {
  noteJobEnqueued(businessId);
  if (process.env.ERP_BACKGROUND_JOBS === "off" || !state().timer) return;
  setTimeout(() => void runBackgroundTick(), 0).unref?.();
}

/** Started once from instrumentation.ts in the Node.js runtime. Set ERP_BACKGROUND_JOBS=off to disable. */
export function startBackgroundRunner() {
  const current = state();
  if (current.timer || process.env.ERP_BACKGROUND_JOBS === "off") return;
  current.timer = setInterval(() => void runBackgroundTick(), TICK_MS);
  current.timer.unref?.();
}
