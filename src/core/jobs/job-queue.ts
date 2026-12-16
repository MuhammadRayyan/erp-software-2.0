import { randomUUID } from "node:crypto";
import type Database from "better-sqlite3";

/**
 * Durable per-business job queue (table background_jobs). Jobs are claimed with
 * a lease inside an IMMEDIATE transaction, so two processes sharing a database
 * file never run the same job twice; an expired lease (crashed worker) makes
 * the job claimable again.
 */
export type JobInput = {
  kind: string;
  payload?: unknown;
  /** ISO time the job becomes due (default: now). */
  runAt?: string;
  /** At most one live job per (kind, dedupeKey). Enqueueing a duplicate returns the live job. */
  dedupeKey?: string;
  maxAttempts?: number;
};

export type ClaimedJob = {
  id: string;
  kind: string;
  payload: unknown;
  attempts: number;
  maxAttempts: number;
};

type JobRow = { id: string; kind: string; payload_json: string; attempts: number; max_attempts: number };

/** Backoff after a failed attempt: 1, 2, 4 … minutes, capped at one hour. */
export function retryDelayMs(attempt: number) {
  return Math.min(60 * 60_000, 60_000 * 2 ** Math.max(0, attempt - 1));
}

export function enqueueJob(sqlite: Database.Database, input: JobInput, now = new Date()) {
  const nowIso = now.toISOString();
  if (input.dedupeKey) {
    const live = sqlite.prepare(`
      SELECT id FROM background_jobs WHERE kind = ? AND dedupe_key = ? AND status IN ('pending', 'running', 'failed')
    `).get(input.kind, input.dedupeKey) as { id: string } | undefined;
    if (live) return live.id;
  }
  const id = randomUUID();
  sqlite.prepare(`
    INSERT INTO background_jobs (id, kind, payload_json, dedupe_key, status, run_at, max_attempts, created_at, updated_at)
    VALUES (?, ?, ?, ?, 'pending', ?, ?, ?, ?)
  `).run(id, input.kind, JSON.stringify(input.payload ?? {}), input.dedupeKey ?? null, input.runAt ?? nowIso, input.maxAttempts ?? 8, nowIso, nowIso);
  return id;
}

/**
 * Enqueues a job, or makes the live job with the same dedupe key due no later
 * than `runAt` (a user's "retry now" should not wait for the backoff).
 */
export function enqueueOrExpediteJob(sqlite: Database.Database, input: JobInput & { dedupeKey: string }, now = new Date()) {
  const runAt = input.runAt ?? now.toISOString();
  const live = sqlite.prepare(`
    SELECT id, status, run_at FROM background_jobs WHERE kind = ? AND dedupe_key = ? AND status IN ('pending', 'running', 'failed')
  `).get(input.kind, input.dedupeKey) as { id: string; status: string; run_at: string } | undefined;
  if (!live) return enqueueJob(sqlite, input, now);
  if (live.status !== "running" && live.run_at > runAt) {
    sqlite.prepare("UPDATE background_jobs SET run_at = ?, updated_at = ? WHERE id = ?").run(runAt, now.toISOString(), live.id);
  }
  return live.id;
}

/** Cancels live jobs (marks them dead) for a dedupe key. */
export function cancelJobs(sqlite: Database.Database, kinds: string[], dedupeKey: string, reason: string, now = new Date()) {
  const nowIso = now.toISOString();
  return sqlite.prepare(`
    UPDATE background_jobs SET status = 'dead', last_error = ?, updated_at = ?, finished_at = ?
    WHERE kind IN (${kinds.map(() => "?").join(", ")}) AND dedupe_key = ? AND status IN ('pending', 'failed')
  `).run(reason, nowIso, nowIso, ...kinds, dedupeKey).changes;
}

/**
 * Earliest time any job (of `kinds` only, when given, and never of
 * `excludeKinds`) in this database becomes due, or null when nothing is pending.
 */
export function nextDueAt(sqlite: Database.Database, kinds?: readonly string[], excludeKinds: readonly string[] = []): string | null {
  if (kinds && kinds.length === 0) return null;
  const kindFilter = (kinds ? ` AND kind IN (${kinds.map(() => "?").join(", ")})` : "")
    + (excludeKinds.length ? ` AND kind NOT IN (${excludeKinds.map(() => "?").join(", ")})` : "");
  const row = sqlite.prepare(`
    SELECT MIN(CASE WHEN status = 'running' THEN lease_until ELSE run_at END) AS due
    FROM background_jobs WHERE status IN ('pending', 'failed', 'running')${kindFilter}
  `).get(...(kinds ?? []), ...excludeKinds) as { due: string | null };
  return row.due;
}

export function claimDueJobs(sqlite: Database.Database, owner: string, options: { limit?: number; leaseMs?: number; now?: Date; kinds?: string[] } = {}): ClaimedJob[] {
  const now = options.now ?? new Date();
  const nowIso = now.toISOString();
  const leaseUntil = new Date(now.getTime() + (options.leaseMs ?? 5 * 60_000)).toISOString();
  if (options.kinds && options.kinds.length === 0) return [];
  const kindFilter = options.kinds ? ` AND kind IN (${options.kinds.map(() => "?").join(", ")})` : "";
  return sqlite.transaction(() => {
    const rows = sqlite.prepare(`
      SELECT id, kind, payload_json, attempts, max_attempts FROM background_jobs
      WHERE ((status IN ('pending', 'failed') AND run_at <= ?)
         OR (status = 'running' AND lease_until <= ?))${kindFilter}
      ORDER BY run_at, created_at
      LIMIT ?
    `).all(nowIso, nowIso, ...(options.kinds ?? []), options.limit ?? 10) as JobRow[];
    const claim = sqlite.prepare(`
      UPDATE background_jobs SET status = 'running', lease_owner = ?, lease_until = ?, attempts = attempts + 1, updated_at = ?
      WHERE id = ?
    `);
    return rows.map((row) => {
      claim.run(owner, leaseUntil, nowIso, row.id);
      return { id: row.id, kind: row.kind, payload: JSON.parse(row.payload_json), attempts: row.attempts + 1, maxAttempts: row.max_attempts };
    });
  }).immediate();
}

export function completeJob(sqlite: Database.Database, jobId: string, owner: string, now = new Date()) {
  const nowIso = now.toISOString();
  sqlite.prepare(`
    UPDATE background_jobs SET status = 'done', lease_owner = NULL, lease_until = NULL, last_error = NULL, updated_at = ?, finished_at = ?
    WHERE id = ? AND lease_owner = ?
  `).run(nowIso, nowIso, jobId, owner);
}

/**
 * Thrown by a handler when its job cannot run yet for a reason outside the job
 * itself (not a failure, for example a module switched off between claim and
 * run): the runner puts the job back with `deferJob`, without counting the attempt.
 */
export class JobDeferred extends Error {
  readonly delayMs: number;
  constructor(message: string, delayMs = 60_000) {
    super(message);
    this.name = "JobDeferred";
    this.delayMs = delayMs;
  }
}

/** By name as well: Next.js may load this module more than once (see runner.ts). */
export function isJobDeferred(error: unknown): error is JobDeferred {
  return error instanceof JobDeferred || (error instanceof Error && error.name === "JobDeferred");
}

/**
 * Puts a claimed job back to pending, due after `delayMs`, and gives back the
 * attempt its claim counted. `last_error` is left as it was.
 */
export function deferJob(sqlite: Database.Database, job: ClaimedJob, owner: string, delayMs: number, now = new Date()) {
  const nowIso = now.toISOString();
  sqlite.prepare(`
    UPDATE background_jobs
    SET status = 'pending', attempts = MAX(attempts - 1, 0), run_at = ?, lease_owner = NULL, lease_until = NULL, updated_at = ?
    WHERE id = ? AND lease_owner = ?
  `).run(new Date(now.getTime() + delayMs).toISOString(), nowIso, job.id, owner);
}

/** Schedules a retry with backoff, or marks the job dead after its last attempt. */
export function failJob(sqlite: Database.Database, job: ClaimedJob, owner: string, error: unknown, now = new Date()) {
  const nowIso = now.toISOString();
  const message = error instanceof Error ? error.message : String(error);
  const dead = job.attempts >= job.maxAttempts;
  sqlite.prepare(`
    UPDATE background_jobs
    SET status = ?, run_at = ?, lease_owner = NULL, lease_until = NULL, last_error = ?, updated_at = ?, finished_at = ?
    WHERE id = ? AND lease_owner = ?
  `).run(
    dead ? "dead" : "failed",
    dead ? nowIso : new Date(now.getTime() + retryDelayMs(job.attempts)).toISOString(),
    message.slice(0, 2000),
    nowIso,
    dead ? nowIso : null,
    job.id,
    owner,
  );
}
