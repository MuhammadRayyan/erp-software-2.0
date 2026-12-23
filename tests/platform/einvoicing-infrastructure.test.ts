import assert from "node:assert/strict";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import Database from "better-sqlite3";

Object.assign(process.env, {
  ERP_DATA_DIR: mkdtempSync(path.join(tmpdir(), "modern-erp-einv-infra-")),
  BETTER_AUTH_SECRET: "einvoicing-infrastructure-test-secret",
  NODE_ENV: "test",
});

const { migrateBusinessDatabase } = await import("../../src/core/db/business-migrations");
const { enqueueJob, claimDueJobs, completeJob, failJob, nextDueAt, retryDelayMs } = await import("../../src/core/jobs/job-queue");
const { registerJobHandler, noteJobEnqueued, runBackgroundTick } = await import("../../src/core/jobs/runner");
const { seedDemoData } = await import("../../src/core/db/seed");
const { getBusinessDb } = await import("../../src/core/db/business");
const { sanitizeRestoredEInvoicing } = await import("../../src/modules/einvoicing/restore-sanitizer");
const { validatePintAe, pintArtefactsAvailable } = await import("../../src/modules/einvoicing/pint-ae/validator");
const { hasPermission, parseCapabilities, moduleForBusinessPath } = await import("../../src/core/permissions/module-access");

function freshDb() {
  const sqlite = new Database(":memory:");
  sqlite.pragma("foreign_keys = ON");
  migrateBusinessDatabase(sqlite, "infra");
  return sqlite;
}

test("job queue: dedupe, leases, retries with backoff, dead letter", () => {
  const sqlite = freshDb();
  const t0 = new Date("2026-11-28T10:00:00.000Z");
  const id = enqueueJob(sqlite, { kind: "einvoice.submit", payload: { documentId: "d1" }, dedupeKey: "d1", maxAttempts: 2 }, t0);
  assert.equal(enqueueJob(sqlite, { kind: "einvoice.submit", dedupeKey: "d1" }, t0), id, "a live duplicate is not enqueued twice");
  assert.equal(nextDueAt(sqlite), t0.toISOString());

  const [job] = claimDueJobs(sqlite, "worker-a", { now: t0, leaseMs: 60_000 });
  assert.equal(job.id, id);
  assert.deepEqual(job.payload, { documentId: "d1" });
  assert.equal(claimDueJobs(sqlite, "worker-b", { now: t0 }).length, 0, "a leased job is not claimed by another worker");

  // Worker A crashes: after the lease expires another worker takes over.
  const later = new Date(t0.getTime() + 61_000);
  const [reclaimed] = claimDueJobs(sqlite, "worker-b", { now: later });
  assert.equal(reclaimed.id, id);
  assert.equal(reclaimed.attempts, 2);
  completeJob(sqlite, id, "worker-a", later);
  assert.equal((sqlite.prepare("SELECT status FROM background_jobs WHERE id = ?").get(id) as { status: string }).status, "running", "a stale owner cannot complete a reclaimed job");

  failJob(sqlite, reclaimed, "worker-b", new Error("provider down"), later);
  const dead = sqlite.prepare("SELECT status, last_error FROM background_jobs WHERE id = ?").get(id) as { status: string; last_error: string };
  assert.equal(dead.status, "dead", "the last attempt dead-letters the job");
  assert.equal(dead.last_error, "provider down");

  const retry = enqueueJob(sqlite, { kind: "einvoice.poll" }, t0);
  const [first] = claimDueJobs(sqlite, "w", { now: t0 });
  failJob(sqlite, first, "w", "timeout", t0);
  const row = sqlite.prepare("SELECT status, run_at FROM background_jobs WHERE id = ?").get(retry) as { status: string; run_at: string };
  assert.equal(row.status, "failed");
  assert.equal(row.run_at, new Date(t0.getTime() + retryDelayMs(1)).toISOString());
  assert.equal(retryDelayMs(20), 60 * 60_000, "backoff is capped at one hour");
});

test("background runner runs due jobs through registered handlers", async () => {
  const seeded = await seedDemoData();
  const businessId = seeded.business.id;
  const { sqlite } = getBusinessDb(businessId, seeded.admin.id);
  const seen: unknown[] = [];
  registerJobHandler("test.echo", ({ job }) => { seen.push(job.payload); });
  registerJobHandler("test.boom", () => { throw new Error("boom"); });
  const ok = enqueueJob(sqlite, { kind: "test.echo", payload: { n: 1 } });
  const bad = enqueueJob(sqlite, { kind: "test.boom" });
  noteJobEnqueued(businessId);
  await runBackgroundTick(Date.now() + 1000);
  assert.deepEqual(seen, [{ n: 1 }]);
  assert.equal((sqlite.prepare("SELECT status FROM background_jobs WHERE id = ?").get(ok) as { status: string }).status, "done");
  assert.equal((sqlite.prepare("SELECT status FROM background_jobs WHERE id = ?").get(bad) as { status: string }).status, "failed");

  await t_restore(seeded.business.id, seeded.admin.id);
});

async function t_restore(businessId: string, userId: string) {
  // A copy of the business restored from a backup must not transmit as the original.
  const { sqlite: original } = getBusinessDb(businessId, userId);
  const trn = (original.prepare("SELECT trn FROM business_tax_settings").get() as { trn: string }).trn;
  const copy = freshDb();
  const now = new Date().toISOString();
  copy.prepare("UPDATE business_tax_settings SET trn = ?").run(trn);
  copy.prepare("UPDATE business_einvoice_settings SET enabled = 1, asp_environment = 'production', asp_credentials = 'sealed-secret'").run();
  copy.pragma("foreign_keys = OFF");
  const insert = copy.prepare(`INSERT INTO einvoice_documents (id, source_type, source_id, document_type, uuid, specification_version, status, created_at, updated_at) VALUES (?, 'sales_invoice', ?, 'invoice', ?, '1.0.4', ?, ?, ?)`);
  for (const [i, status] of ["Queued", "Submitting", "Failed", "Accepted", "Ready"].entries()) insert.run(`doc-${i}`, `inv-${i}`, `uuid-${i}`, status, now, now);
  enqueueJob(copy, { kind: "einvoice.submit", dedupeKey: "doc-0" });
  const result = sanitizeRestoredEInvoicing(copy, "restored-copy-id", new Set([businessId]));
  assert.equal(result.heldDocuments, 3);
  assert.equal(result.cancelledJobs, 1);
  assert.ok(result.sameTrnBusinesses.length >= 1, "the original business with the same TRN is reported");
  assert.deepEqual(sanitizeRestoredEInvoicing(copy, "restored-copy-id", new Set()).sameTrnBusinesses, [], "never one the person can't open");
  const settings = copy.prepare("SELECT enabled, asp_environment, asp_credentials FROM business_einvoice_settings").get() as Record<string, unknown>;
  assert.deepEqual(settings, { enabled: 0, asp_environment: "disabled", asp_credentials: null });
  const statuses = (copy.prepare("SELECT status FROM einvoice_documents ORDER BY id").all() as { status: string }[]).map((r) => r.status);
  assert.deepEqual(statuses, ["Held", "Held", "Held", "Accepted", "Ready"]);
}

test("submitted e-invoices are immutable at the database level", () => {
  const sqlite = freshDb();
  sqlite.pragma("foreign_keys = OFF");
  const now = new Date().toISOString();
  sqlite.prepare(`INSERT INTO einvoice_documents (id, source_type, source_id, document_type, uuid, specification_version, status, xml_payload, payload_hash, created_at, updated_at) VALUES ('d', 'sales_invoice', 'i', 'invoice', 'u', '1.0.4', 'Accepted', '<x/>', 'h', ?, ?)`).run(now, now);
  assert.throws(() => sqlite.prepare("UPDATE einvoice_documents SET xml_payload = '<y/>' WHERE id = 'd'").run(), /cannot be changed/);
  assert.throws(() => sqlite.prepare("UPDATE einvoice_documents SET uuid = 'v' WHERE id = 'd'").run(), /cannot be changed/);
  assert.throws(() => sqlite.prepare("DELETE FROM einvoice_documents WHERE id = 'd'").run(), /cannot be deleted/);
  sqlite.prepare("UPDATE einvoice_documents SET reporting_status = 'Reported' WHERE id = 'd'").run();
  sqlite.prepare(`INSERT INTO einvoice_submissions (id, document_id, provider_key, provider_environment, attempt_number, status, submitted_at, created_at) VALUES ('s', 'd', 'mock', 'mock', 1, 'Accepted', ?, ?)`).run(now, now);
  assert.throws(() => sqlite.prepare("DELETE FROM einvoice_submissions WHERE id = 's'").run(), /cannot be deleted/);
  assert.throws(() => sqlite.prepare("UPDATE einvoice_submissions SET attempt_number = 2 WHERE id = 's'").run(), /append-only/);
});

test("einvoicing permission module: view, submit, configure", () => {
  const caps = parseCapabilities("standard", { einvoicing: ["submit"] });
  assert.equal(hasPermission(caps, "einvoicing", "submit"), true);
  assert.equal(hasPermission(caps, "einvoicing", "view"), true, "an operational right implies view");
  assert.equal(hasPermission(caps, "einvoicing", "configure"), false);
  assert.equal(hasPermission(parseCapabilities("administrator", null), "einvoicing", "configure"), true);
  assert.deepEqual(moduleForBusinessPath("/b/x/einvoicing"), { businessId: "x", module: "einvoicing" });
  assert.deepEqual(moduleForBusinessPath("/b/x/settings/einvoicing"), { businessId: "x", module: "einvoicing" });
});

for (const version of ["1.0.5", "1.0.4"]) {
  test(`official PINT AE ${version} validator accepts a minimal invoice and reports broken totals`, { skip: !pintArtefactsAvailable(version) && "artefacts not fetched (scripts/einvoicing/fetch-pint-artefacts.mjs)" }, () => {
    const xml = readFileSync("tests/integration/fixtures/einvoicing-minimal-invoice.xml", "utf8");
    const ok = validatePintAe(version, xml);
    assert.equal(ok.valid, true, JSON.stringify(ok.issues.slice(0, 3)));
    assert.equal(ok.specificationVersion, version);
    const broken = validatePintAe(version, xml.replace('<cbc:TaxInclusiveAmount currencyID="AED">210.00', '<cbc:TaxInclusiveAmount currencyID="AED">211.00'));
    assert.equal(broken.valid, false);
    assert.ok(broken.issues.some((issue) => issue.flag === "fatal"));
  });
}

test("the validator refuses unknown PINT AE versions instead of guessing", () => {
  assert.throws(() => validatePintAe("1.0.3", "<x/>"), /No validator for PINT AE 1.0.3/);
  assert.throws(() => validatePintAe("../../etc", "<x/>"), /No validator/);
  assert.equal(pintArtefactsAvailable("../../etc"), false, "a version is never used as a path fragment");
});

test("stored quantities convert at the real 10^4 scale", async () => {
  const { storedQuantityToDecimal } = await import("../../src/modules/einvoicing/domain/quantity");
  const { parseQuantityToMicros } = await import("../../src/modules/accounting/calculations/money");
  assert.equal(storedQuantityToDecimal(parseQuantityToMicros("2")), "2");
  assert.equal(storedQuantityToDecimal(parseQuantityToMicros("1.2345")), "1.2345");
  assert.equal(storedQuantityToDecimal(1), "0.0001");
});
