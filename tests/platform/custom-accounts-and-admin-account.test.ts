import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import Database from "better-sqlite3";

// Owner decisions 2026-12-18: every account is on Custom (no plans, system
// v15); the platform admin's own account is listed on Accounts with its
// businesses, without limits; a restore never sends e-invoices; deleting a
// business warns about e-invoices not sent yet. Runs on the isolated data
// directory from scripts/test-isolation.mjs.
const { getSystemDb, getSystemSqlite } = await import("../../src/core/db/system");
const { users } = await import("../../src/core/db/system-schema");
const { systemMigrations } = await import("../../src/core/db/migrations/system");
const DB = await import("../../src/core/db/business");
const B = await import("../../src/core/businesses/business-service");
const T = await import("../../src/core/admin/tenant-service");
const M = await import("../../src/core/permissions/membership-service");
const Plans = await import("../../src/core/admin/plans");
const Runner = await import("../../src/core/jobs/runner");
const Queue = await import("../../src/core/jobs/job-queue");
const { countUnsentEInvoices } = await import("../../src/modules/einvoicing/outbox/unsent");

const sys = getSystemSqlite();
const basics = (name: string) => ({ name, country: "AE", currency: "AED", financialYearStartMonth: 1 });

function seedUser(label: string, options: { owner?: boolean; superAdmin?: boolean; maxBusinesses?: number; maxUsers?: number } = {}) {
  const id = `${label}-${randomUUID().slice(0, 8)}`;
  const now = new Date();
  getSystemDb().insert(users).values({
    id, name: label, email: `${id}@custom-accounts.test`, emailVerified: true, createdAt: now, updatedAt: now,
    isSuperAdmin: Boolean(options.superAdmin), status: "active",
    maxBusinesses: options.maxBusinesses ?? 3, maxUsers: options.maxUsers ?? 10, isTenantAdmin: Boolean(options.owner),
  }).run();
  return id;
}

const platformAdmin = seedUser("platform", { superAdmin: true, maxBusinesses: 1, maxUsers: 1 });
const directoryOf = (businessId: string) => (sys.prepare("SELECT directory_key FROM businesses WHERE id = ?").get(businessId) as { directory_key: string }).directory_key;
const businessSqlite = (businessId: string) => DB.openBusinessDatabase(directoryOf(businessId)).sqlite;

// ------------------------------------------------------------------ 1. plans gone

test("v15: every account moves to Custom; limits and modules stay; only the read-only switch survives", () => {
  const db = new Database(":memory:");
  for (const migration of systemMigrations.filter((m) => m.version <= 14)) migration.up(db);
  const now = Date.now();
  const add = (id: string, plan: string, status: string, trialEndsAt: string | null, maxBusinesses: number, maxUsers: number, modules: string | null) =>
    db.prepare(`
      INSERT INTO "user" (id, name, email, emailVerified, createdAt, updatedAt, status, is_tenant_admin, max_businesses, max_users, allowed_modules_json, plan_key, account_status, trial_ends_at)
      VALUES (?, ?, ?, 1, ?, ?, 'active', 1, ?, ?, ?, ?, ?, ?)
    `).run(id, id, `${id}@v15.test`, now, now, maxBusinesses, maxUsers, modules, plan, status, trialEndsAt);
  add("a-trial-running", "trial", "trialing", "2099-01-01T20:00:00.000Z", 1, 2, JSON.stringify(["sales", "settings"]));
  add("b-trial-ended", "trial", "trialing", "2000-01-01T20:00:00.000Z", 1, 2, null);
  add("c-trial-read-only", "trial", "read_only", "2099-01-01T20:00:00.000Z", 1, 2, null);
  add("d-solo", "solo", "active", null, 1, 2, JSON.stringify(["sales", "purchases", "settings"]));
  add("e-plus-read-only", "plus", "read_only", null, 5, 15, null);
  add("f-business-stray-trial-end", "business", "active", "2000-01-01T00:00:00.000Z", 2, 5, null);
  add("g-custom", "custom", "active", null, 40, 200, null);
  const limits = () => db.prepare(`SELECT id, status, max_businesses, max_users, allowed_modules_json FROM "user" ORDER BY id`).all();
  const before = limits();
  const v15 = systemMigrations.find((m) => m.version === 15)!;
  assert.equal(v15.name, "every_account_on_custom");
  v15.up(db);
  v15.up(db); // a second run changes nothing
  assert.deepEqual(limits(), before, "limits, modules and suspension untouched");
  const rows = db.prepare(`SELECT id, plan_key, account_status, trial_ends_at FROM "user" ORDER BY id`).all() as { id: string; plan_key: string; account_status: string; trial_ends_at: string | null }[];
  assert.deepEqual(rows.map((r) => [r.id, r.plan_key, r.account_status, r.trial_ends_at]), [
    ["a-trial-running", "custom", "active", null],
    ["b-trial-ended", "custom", "active", null],
    ["c-trial-read-only", "custom", "read_only", null],
    ["d-solo", "custom", "active", null],
    ["e-plus-read-only", "custom", "read_only", null],
    ["f-business-stray-trial-end", "custom", "active", null],
    ["g-custom", "custom", "active", null],
  ]);
  for (const row of rows) {
    const state = Plans.resolveAccountState({ planKey: row.plan_key, accountStatus: row.account_status, trialEndsAt: row.trial_ends_at });
    assert.equal(state.isTrial, false);
    assert.equal(state.documentCap, null, `${row.id}: no document cap`);
    assert.equal(state.readOnly, row.account_status === "read_only", `${row.id}: read-only only by the switch`);
  }
  db.close();
  assert.ok((sys.prepare("SELECT MAX(version) AS v FROM schema_migrations").get() as { v: number }).v >= 15, "the live system database is on v15");
});

test("creating an account takes no plan: Full (Custom) by default, with the limits given", async () => {
  // Since 2026-12-18 the choice is the account type (Full or Trial); a stray `plan` is ignored.
  assert.equal("plan" in T.createTenantSchema.shape, false);
  assert.equal("accountType" in T.createTenantSchema.shape, true);
  const created = await T.createTenantAccount(
    { name: "No Plan Co", email: `noplan-${randomUUID().slice(0, 6)}@custom-accounts.test`, maxBusinesses: 7, maxUsers: 9, plan: "solo" } as never,
    platformAdmin,
  );
  const row = getSystemDb().select().from(users).all().find((u) => u.id === created.id)!;
  assert.deepEqual([row.planKey, row.accountStatus, row.trialEndsAt, row.maxBusinesses, row.maxUsers], ["custom", "active", null, 7, 9]);
  assert.equal("plan" in created, false);
  assert.equal(created.accountType, "full");
  const audit = sys.prepare("SELECT metadata_json FROM audit_events WHERE action = 'account.created' AND target_id = ?").get(created.id) as { metadata_json: string };
  assert.equal(JSON.parse(audit.metadata_json).plan, undefined);
  assert.equal(JSON.parse(audit.metadata_json).type, "full");
  // Limits and modules are always editable by hand.
  T.updateTenantQuotas(created.id, { maxBusinesses: 2, maxUsers: 3 }, platformAdmin);
  T.updateTenantModules(created.id, ["sales", "reports"], platformAdmin);
  assert.equal(T.getTenantDetails(created.id)!.user.maxBusinesses, 2);
  assert.equal("updateAccountPlan" in T, false, "no plan change any more");
});

// ------------------------------------------------------------------ 2. the platform admin's own account

test("the platform admin's own account: listed first and flagged, not counted as a client, no limits", () => {
  const client = seedUser("client", { owner: true });
  B.createBusiness(basics("Client LLC"), client);
  const own = B.createBusiness(basics("Admin Own LLC"), platformAdmin);
  const gone = B.createBusiness(basics("Admin Gone LLC"), platformAdmin);
  B.deleteBusiness(gone.id, platformAdmin);

  const rows = T.listTenantsWithStats();
  const adminRows = rows.filter((r) => r.isSuperAdmin);
  assert.ok(adminRows.length >= 1);
  assert.ok(rows.slice(0, adminRows.length).every((r) => r.isSuperAdmin), "platform admins come first");
  const mine = rows.find((r) => r.id === platformAdmin)!;
  assert.equal(mine.businessCount, 1, "its deleted business is not counted");
  assert.equal(mine.allowedModuleCount, null);
  assert.equal(mine.plan.readOnly, false);
  assert.ok(rows.some((r) => r.id === client && !r.isSuperAdmin));

  // Counts keep meaning client accounts.
  const stats = T.getAdminOverviewStats();
  const clients = rows.filter((r) => !r.isSuperAdmin);
  assert.equal(stats.clientTenantsCount, clients.length);
  assert.equal(stats.totalTenantsCount, clients.length);
  assert.equal(stats.activeTenantsCount + stats.suspendedTenantsCount, clients.length);

  // Its account page: businesses (the deleted one too, for Restore), every module and feature.
  const details = T.getTenantDetails(platformAdmin)!;
  assert.equal(details.user.isSuperAdmin, true);
  assert.equal(details.user.allowedModules, null);
  assert.ok(Object.values(details.user.features).every(Boolean), "every feature");
  assert.deepEqual(details.businesses.map((b) => [b.id, b.status]).sort(), [[gone.id, "trash"], [own.id, "active"]].sort());
  // Stored limits on the row (1/1 here) never apply to a platform admin.
  sys.prepare(`UPDATE "user" SET allowed_modules_json = ? WHERE id = ?`).run(JSON.stringify(["sales", "settings"]), platformAdmin);
  assert.equal(T.getTenantDetails(platformAdmin)!.user.allowedModules, null);
  assert.equal(T.listTenantsWithStats().find((r) => r.id === platformAdmin)!.allowedModuleCount, null);
  sys.prepare(`UPDATE "user" SET allowed_modules_json = NULL WHERE id = ?`).run(platformAdmin);

  // Account actions that don't apply stay refused by the server.
  const otherAdmin = seedUser("other-admin", { superAdmin: true });
  assert.throws(() => T.updateTenantQuotas(platformAdmin, { maxBusinesses: 5, maxUsers: 5 }, platformAdmin), /no limits/);
  assert.throws(() => T.updateTenantModules(platformAdmin, ["sales"], platformAdmin), /every module/);
  assert.throws(() => T.updateAccountFeatures(platformAdmin, { "pdf.print_fields": false }, platformAdmin), /every feature/);
  assert.throws(() => T.setAccountReadOnly(platformAdmin, true, platformAdmin), /no limits/);
  assert.throws(() => T.toggleTenantSuspension(otherAdmin, "suspended", platformAdmin), /CANNOT_SUSPEND_SUPER_ADMIN/);
  assert.throws(() => T.deleteAccount(otherAdmin, `${otherAdmin}@custom-accounts.test`, platformAdmin), /admins page/);
  assert.throws(() => T.updateAccountOwner(otherAdmin, { name: "Renamed", email: "renamed@custom-accounts.test" }, platformAdmin), /admins page/);
});

test("restoring the platform admin's deleted business ignores limits", () => {
  // Stored limits of 1 business / 1 user, already far past them.
  const mine = ["One", "Two", "Three"].map((name) => B.createBusiness(basics(`Admin ${name} LLC`), platformAdmin));
  B.deleteBusiness(mine[1].id, platformAdmin);
  B.createBusiness(basics("Admin Four LLC"), platformAdmin);
  assert.deepEqual(T.restoreDeletedBusiness(mine[1].id, platformAdmin), { archived: false, einvoicesHeld: 0 });
  assert.equal((sys.prepare("SELECT status FROM businesses WHERE id = ?").get(mine[1].id) as { status: string }).status, "active");
});

// ------------------------------------------------------------------ 3. restore never sends e-invoices

type DocRow = { id: string; status: string; last_error: string | null; next_attempt_at: string | null; lease_until: string | null; updated_at: string };

function seedEInvoices(sqlite: Database.Database) {
  const stamp = "2026-12-01T00:00:00.000Z";
  sqlite.prepare(`
    UPDATE business_einvoice_settings SET enabled = 1, asp_environment = 'sandbox', asp_credentials = 'sealed-secret', updated_at = ? WHERE id = 'default'
  `).run(stamp);
  sqlite.pragma("foreign_keys = OFF");
  const insert = sqlite.prepare(`
    INSERT INTO einvoice_documents (id, source_type, source_id, document_type, uuid, specification_version, environment, status, next_attempt_at, lease_until, last_error, created_at, updated_at)
    VALUES (?, 'sales_invoice', ?, 'invoice', ?, '1.0.4', 'production', ?, ?, ?, ?, ?, ?)
  `);
  const statuses = ["Queued", "Submitting", "Failed", "Submitted", "Accepted", "Rejected", "Ready", "NeedsData", "Held", "NotApplicable"];
  for (const status of statuses) {
    insert.run(`doc-${status}`, `inv-${status}`, randomUUID(), status, status === "Failed" ? "2026-12-02T00:00:00.000Z" : null, status === "Submitting" ? "2099-01-01T00:00:00.000Z" : null, status === "Held" ? "Held earlier" : null, stamp, stamp);
  }
  sqlite.pragma("foreign_keys = ON");
  const job = (kind: string, documentId: string) => Queue.enqueueJob(sqlite, { kind, dedupeKey: documentId, payload: { documentId } });
  return {
    submitQueued: job("einvoice.submit", "doc-Queued"),
    submitFailed: job("einvoice.submit", "doc-Failed"),
    validateReady: job("einvoice.validate", "doc-Ready"),
    pollSubmitted: job("einvoice.poll", "doc-Submitted"),
    other: job("test.custom-accounts-other", "x"),
  };
}

test("a deleted business's jobs never run; its restore holds waiting e-invoices and keeps the provider settings", async () => {
  const owner = seedUser("einv-owner", { owner: true });
  const biz = B.createBusiness(basics("E-invoicing LLC"), owner);
  const sqlite = businessSqlite(biz.id);
  const jobs = seedEInvoices(sqlite);
  const ran: string[] = [];
  for (const kind of ["einvoice.submit", "einvoice.validate", "einvoice.poll", "test.custom-accounts-other"]) {
    Runner.registerJobHandler(kind, ({ job }) => { ran.push(`${job.kind}:${(job.payload as { documentId?: string }).documentId}`); });
  }

  // The warning before deleting: NeedsData, Ready, Queued, Submitting, Failed and Held are not sent yet.
  assert.equal(B.getUnsentEInvoiceCount(biz.id, owner), 6);
  assert.equal(B.getUnsentEInvoiceCount(biz.id, platformAdmin), 6, "the platform admin's delete warns too");
  B.deleteBusiness(biz.id, owner);
  assert.throws(() => B.getUnsentEInvoiceCount(biz.id, owner), /not found/);

  // While deleted nothing runs, even when told there is work.
  Runner.noteJobEnqueued(biz.id);
  await Runner.runBackgroundTick(Date.now() + 1000);
  assert.deepEqual(ran, []);
  const reopened = businessSqlite(biz.id);
  const jobStatus = (id: string) => (reopened.prepare("SELECT status FROM background_jobs WHERE id = ?").get(id) as { status: string }).status;
  assert.ok(Object.values(jobs).every((id) => jobStatus(id) === "pending"), "jobs wait, untouched");

  const before = new Map((reopened.prepare("SELECT * FROM einvoice_documents").all() as DocRow[]).map((r) => [r.id, r]));
  const result = T.restoreDeletedBusiness(biz.id, platformAdmin);
  assert.deepEqual(result, { archived: false, einvoicesHeld: 3 });

  const after = new Map((reopened.prepare("SELECT * FROM einvoice_documents").all() as DocRow[]).map((r) => [r.id, r]));
  for (const status of ["Queued", "Submitting", "Failed"]) {
    const row = after.get(`doc-${status}`)!;
    assert.equal(row.status, "Held", status);
    assert.equal(row.last_error, "Business restored: not sent. Review before sending.");
    assert.equal(row.next_attempt_at, null);
    assert.equal(row.lease_until, null);
  }
  for (const status of ["Submitted", "Accepted", "Rejected", "Ready", "NeedsData", "Held", "NotApplicable"]) {
    assert.deepEqual(after.get(`doc-${status}`), before.get(`doc-${status}`), `${status} untouched`);
  }
  // Same business: its provider connection and credentials stay.
  assert.deepEqual(
    { ...(reopened.prepare("SELECT enabled, asp_environment, asp_credentials FROM business_einvoice_settings WHERE id = 'default'").get() as object) },
    { enabled: 1, asp_environment: "sandbox", asp_credentials: "sealed-secret" },
  );
  // Sending jobs are cancelled; the status check of a document already with the provider and other work stay.
  assert.deepEqual([jobStatus(jobs.submitQueued), jobStatus(jobs.submitFailed)], ["dead", "dead"], "jobs that would send are cancelled");
  assert.equal(jobStatus(jobs.validateReady), "pending", "a check of a Ready document stays: it never sends");
  assert.equal(jobStatus(jobs.pollSubmitted), "pending");
  assert.equal(jobStatus(jobs.other), "pending");

  // Recorded in the admin audit log and the business's own activity log.
  const audit = sys.prepare("SELECT metadata_json FROM audit_events WHERE action = 'business.restored' AND business_id = ?").get(biz.id) as { metadata_json: string };
  assert.equal(JSON.parse(audit.metadata_json).einvoicesHeld, 3);
  const activity = reopened.prepare("SELECT details_json FROM activity_logs WHERE action = 'restored' AND entity_type = 'business'").get() as { details_json: string };
  assert.equal(JSON.parse(activity.details_json).einvoicesHeld, 3);

  // Back to work: nothing is sent; the status check and other jobs run.
  await Runner.runBackgroundTick(Date.now() + 1000);
  assert.deepEqual(ran.sort(), ["einvoice.poll:doc-Submitted", "einvoice.validate:doc-Ready", "test.custom-accounts-other:x"]);
  assert.equal(B.getUnsentEInvoiceCount(biz.id, owner), 6, "the held ones still count as not sent");
});

test("a restore refused at the limit holds nothing; a second restore finds nothing new to hold", () => {
  const owner = seedUser("einv-limit-owner", { owner: true, maxBusinesses: 1 });
  const biz = B.createBusiness(basics("Limit E-inv LLC"), owner);
  seedEInvoices(businessSqlite(biz.id));
  B.deleteBusiness(biz.id, owner);
  B.createBusiness(basics("Limit Replacement LLC"), owner);
  assert.throws(() => T.restoreDeletedBusiness(biz.id, platformAdmin), /Raise the business limit to 2/);
  const statuses = () => (businessSqlite(biz.id).prepare("SELECT status FROM einvoice_documents WHERE id IN ('doc-Queued', 'doc-Failed') ORDER BY id").all() as { status: string }[]).map((r) => r.status);
  assert.deepEqual(statuses(), ["Failed", "Queued"], "a refused restore changes nothing");

  T.updateTenantQuotas(owner, { maxBusinesses: 2, maxUsers: 10 }, platformAdmin);
  assert.equal(T.restoreDeletedBusiness(biz.id, platformAdmin).einvoicesHeld, 3);
  B.deleteBusiness(biz.id, owner);
  assert.equal(T.restoreDeletedBusiness(biz.id, platformAdmin).einvoicesHeld, 0, "already held");
});

test("unsent count: zero without e-invoicing; owner or platform admin only", async () => {
  const owner = seedUser("count-owner", { owner: true });
  const biz = B.createBusiness(basics("No E-inv LLC"), owner);
  assert.equal(B.getUnsentEInvoiceCount(biz.id, owner), 0);
  assert.equal(countUnsentEInvoices(businessSqlite(biz.id)), 0);
  const staff = await M.createAndAddBusinessUser(biz.id, owner, { name: "Staff", email: `count-staff-${randomUUID().slice(0, 6)}@custom-accounts.test`, password: "password123", role: "administrator" });
  assert.throws(() => B.getUnsentEInvoiceCount(biz.id, staff.userId), /Only the business owner/);
  assert.throws(() => B.getUnsentEInvoiceCount("no-such-business", owner), /not found/);
});
