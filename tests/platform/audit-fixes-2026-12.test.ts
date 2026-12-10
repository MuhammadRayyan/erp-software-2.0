import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createCipheriv, createHash, hkdfSync, randomBytes, randomUUID } from "node:crypto";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import Database from "better-sqlite3";
import JSZip from "jszip";

// Platform, tenant and permission fixes from the December 2026 audit (items 1–13).
const { getSystemDb, getSystemSqlite } = await import("../../src/core/db/system");
const { authAccounts, users } = await import("../../src/core/db/system-schema");
const { BUSINESSES_DIRECTORY } = await import("../../src/core/db/paths");
const DB = await import("../../src/core/db/business");
const B = await import("../../src/core/businesses/business-service");
const Backup = await import("../../src/core/businesses/backup-service");
const Audit = await import("../../src/core/admin/audit-service");
const T = await import("../../src/core/admin/tenant-service");
const A = await import("../../src/core/admin/platform-admin-service");
const M = await import("../../src/core/permissions/membership-service");
const P = await import("../../src/core/permissions/permissions");
const I = await import("../../src/core/permissions/invitation-service");
const Activity = await import("../../src/modules/activity-log/activity-log-service");
const Email = await import("../../src/modules/email/email-settings-service");
const ApiAuth = await import("../../src/core/auth/api-auth");
const Runner = await import("../../src/core/jobs/runner");
const Queue = await import("../../src/core/jobs/job-queue");
const { systemMigrations } = await import("../../src/core/db/migrations/system");
const { getTrustedOrigins } = await import("../../src/core/config/app-url");

const sqlite = getSystemSqlite();
const basics = (name: string) => ({ name, country: "AE", currency: "AED", financialYearStartMonth: 1 });

function seedUser(label: string, options: { owner?: boolean; superAdmin?: boolean; maxBusinesses?: number; maxUsers?: number; password?: boolean } = {}) {
  const id = `${label}-${randomUUID().slice(0, 8)}`;
  const now = new Date();
  getSystemDb()
    .insert(users)
    .values({
      id,
      name: label,
      email: `${id}@audit.test`,
      emailVerified: Boolean(options.password),
      createdAt: now,
      updatedAt: now,
      isSuperAdmin: Boolean(options.superAdmin),
      status: "active",
      maxBusinesses: options.maxBusinesses ?? 3,
      maxUsers: options.maxUsers ?? 10,
      isTenantAdmin: Boolean(options.owner),
    })
    .run();
  if (options.password) {
    getSystemDb()
      .insert(authAccounts)
      .values({ id: randomUUID(), accountId: id, providerId: "credential", userId: id, password: "hashed", createdAt: now, updatedAt: now })
      .run();
  }
  return { id, email: `${id}@audit.test` };
}

const superAdmin = seedUser("root", { superAdmin: true, password: true });

const events = (filter: { action?: string; businessId?: string; actorUserId?: string }) =>
  Audit.listAuditEvents({ ...filter, pageSize: 200 }).rows;

/** Every business directory on disk belongs to a registered business. */
function orphanDirectories() {
  const registered = new Set((sqlite.prepare("SELECT directory_key FROM businesses").all() as { directory_key: string }[]).map((r) => r.directory_key));
  return existsSync(BUSINESSES_DIRECTORY) ? readdirSync(BUSINESSES_DIRECTORY).filter((name) => !registered.has(name)) : [];
}

// ---------------------------------------------------------------- 1. archive and quota

test("1. archived businesses count toward the limit; only the owner (or platform admin) can unarchive or delete them", async () => {
  const owner = seedUser("archiver", { owner: true, maxBusinesses: 1 });
  const other = seedUser("other-owner", { owner: true });
  const first = B.createBusiness(basics("Archive Me LLC"), owner.id);
  const coAdmin = await M.createAndAddBusinessUser(first.id, owner.id, { name: "Co Admin", email: `co-${randomUUID().slice(0, 6)}@audit.test`, password: "password123", role: "administrator" });

  B.archiveBusiness(first.id, owner.id);
  assert.deepEqual(B.getAccountUsage(owner.id), { businesses: 1, archivedBusinesses: 1, maxBusinesses: 1, teamMembers: 1, maxTeamMembers: 10 });
  assert.throws(() => B.createBusiness(basics("Over Limit LLC"), owner.id), /reached your limit of 1 business/, "archiving no longer frees a slot");
  assert.throws(() => B.assertBusinessQuota(owner.id), /reached your limit/);
  assert.ok(!B.listBusinessesForUser(owner.id).some((r) => r.business.id === first.id), "hidden from the active list");
  assert.deepEqual(B.listArchivedBusinessesForOwner(owner.id).map((b) => b.id), [first.id]);
  assert.deepEqual(B.listArchivedBusinessesForOwner(coAdmin.userId), [], "a team admin doesn't see the owner's archive");

  assert.throws(() => B.unarchiveBusiness(first.id, coAdmin.userId), /Only the business owner/);
  assert.throws(() => B.unarchiveBusiness(first.id, other.id), /Only the business owner/);
  assert.throws(() => B.deleteBusiness(first.id, coAdmin.userId, "Archive Me LLC"), /Only the business owner/);
  assert.throws(() => B.deleteBusiness(first.id, owner.id, "archive me llc"), /Type the business name exactly/);

  B.unarchiveBusiness(first.id, owner.id);
  assert.ok(P.getBusinessAccess(first.id, owner.id));
  B.archiveBusiness(first.id, owner.id);

  const directory = path.join(BUSINESSES_DIRECTORY, (sqlite.prepare("SELECT directory_key FROM businesses WHERE id = ?").get(first.id) as { directory_key: string }).directory_key);
  assert.ok(existsSync(directory));
  B.deleteBusiness(first.id, owner.id, "Archive Me LLC");
  assert.equal(existsSync(directory), false, "files are removed");
  assert.equal(sqlite.prepare("SELECT 1 FROM businesses WHERE id = ?").get(first.id), undefined);
  assert.doesNotThrow(() => B.createBusiness(basics("Fresh Start LLC"), owner.id), "deleting frees the slot");

  const trail = events({ businessId: first.id }).map((e) => e.action).reverse();
  assert.deepEqual(trail, ["business.created", "member.added", "business.archived", "business.unarchived", "business.archived", "business.deleted"]);
  const deleted = events({ businessId: first.id, action: "business.deleted" })[0];
  assert.equal(deleted.businessName, "Archive Me LLC", "the name survives the business");

  // The platform admin can unarchive and delete anyone's archived business.
  const second = seedUser("second-owner", { owner: true });
  const parked = B.createBusiness(basics("Parked LLC"), second.id);
  B.archiveBusiness(parked.id, second.id);
  B.unarchiveBusiness(parked.id, superAdmin.id);
  B.archiveBusiness(parked.id, second.id);
  B.deleteBusiness(parked.id, superAdmin.id, "Parked LLC");
  assert.equal(events({ businessId: parked.id, action: "business.deleted" })[0].actorKind, "platform_admin");
});

test("1b. a suspended business can't be archived, unarchived or deleted by its owner", () => {
  const owner = seedUser("susp-owner", { owner: true });
  const business = B.createBusiness(basics("Frozen LLC"), owner.id);
  T.setBusinessSuspension(business.id, "suspended", superAdmin.id);
  assert.throws(() => B.archiveBusiness(business.id, owner.id), /BUSINESS_SUSPENDED/);
  assert.throws(() => B.deleteBusiness(business.id, owner.id, "Frozen LLC"), /BUSINESS_SUSPENDED/);
  T.setBusinessSuspension(business.id, "active", superAdmin.id);
  B.archiveBusiness(business.id, owner.id);
  T.setBusinessSuspension(business.id, "suspended", superAdmin.id);
  assert.throws(() => B.unarchiveBusiness(business.id, owner.id), /BUSINESS_SUSPENDED/);
  assert.deepEqual(
    events({ businessId: business.id }).map((e) => e.action).reverse(),
    ["business.created", "business.suspended", "business.reactivated", "business.archived", "business.suspended"],
  );
});

test("11. creates and imports at the limit: no promotion, no overshoot (interleaved and across processes)", async () => {
  // A plain user is no longer quietly promoted to account owner by creating a business.
  const plain = seedUser("plain-user");
  assert.throws(() => B.createBusiness(basics("Sneaky LLC"), plain.id), /Only the account owner/);
  assert.equal((sqlite.prepare("SELECT is_tenant_admin AS t FROM user WHERE id = ?").get(plain.id) as { t: number }).t, 0);

  const owner = seedUser("racer", { owner: true, maxBusinesses: 3 });
  const seed = B.createBusiness(basics("Race Seed LLC"), owner.id);
  const backup = Buffer.from(await Backup.exportBusinessBackup(seed.id, owner.id));

  // Interleaved: the import passes its early check, then a create takes the last slots.
  const pending = Backup.importBusinessBackup(backup, owner.id);
  B.createBusiness(basics("Slot Two LLC"), owner.id);
  B.createBusiness(basics("Slot Three LLC"), owner.id);
  await assert.rejects(pending, /reached your limit of 3/);
  assert.equal(B.getAccountUsage(owner.id)!.businesses, 3);
  assert.deepEqual(orphanDirectories(), [], "the refused import left no files behind");

  // Across processes: five racers (three creates, two imports) for two free slots.
  const racer = seedUser("racer-2", { owner: true, maxBusinesses: 3 });
  B.createBusiness(basics("Racer Seed LLC"), racer.id);
  const scratch = mkdtempSync(path.join(tmpdir(), "quota-race-"));
  const backupPath = path.join(scratch, "seed.erpbackup");
  writeFileSync(backupPath, backup);
  const child = (mode: "create" | "import") => {
    const proc = spawn(
      process.execPath,
      ["--import", "tsx", "--import", "./scripts/server-only-node.mjs", "tests/support/quota-race-child.ts", mode, racer.id, backupPath],
      { cwd: process.cwd(), env: { ...process.env }, stdio: ["pipe", "pipe", "inherit"] },
    );
    let out = "";
    const ready = new Promise<void>((resolve) => proc.stdout.on("data", (chunk) => {
      out += String(chunk);
      if (out.includes("ready")) resolve();
    }));
    const done = new Promise<string>((resolve) => proc.on("exit", () => resolve(out.split("\n").find((l) => l.startsWith("ok") || l.startsWith("refused")) ?? out)));
    return { proc, ready, done };
  };
  const racers = [child("create"), child("import"), child("create"), child("import"), child("create")];
  await Promise.all(racers.map((r) => r.ready));
  for (const r of racers) r.proc.stdin.write("go\n");
  const results = await Promise.all(racers.map((r) => r.done));
  rmSync(scratch, { recursive: true, force: true });
  const ok = results.filter((r) => r.startsWith("ok"));
  const refused = results.filter((r) => r.startsWith("refused"));
  assert.equal(ok.length, 2, `exactly the two free slots are taken: ${results.join(" | ")}`);
  assert.equal(refused.length, 3);
  assert.ok(refused.every((r) => /reached your limit of 3/.test(r)), results.join(" | "));
  assert.equal(B.getAccountUsage(racer.id)!.businesses, 3);
  assert.deepEqual(orphanDirectories(), [], "refused racers cleaned up their files");
});

// ---------------------------------------------------------------- 2. audit trail

test("2. audit_events is append-only at the database level", () => {
  const id = Audit.recordAuditEvent({ action: "platform.settings_changed", actorUserId: superAdmin.id, metadata: { setting: "probe" } });
  assert.throws(() => sqlite.prepare("UPDATE audit_events SET action = 'business.created' WHERE id = ?").run(id), /AUDIT_EVENTS_APPEND_ONLY/);
  assert.throws(() => sqlite.prepare("UPDATE audit_events SET metadata_json = NULL").run(), /AUDIT_EVENTS_APPEND_ONLY/);
  assert.throws(() => sqlite.prepare("DELETE FROM audit_events WHERE id = ?").run(id), /AUDIT_EVENTS_APPEND_ONLY/);
  assert.throws(() => sqlite.prepare("DELETE FROM audit_events").run(), /AUDIT_EVENTS_APPEND_ONLY/);
  assert.equal((sqlite.prepare("SELECT action FROM audit_events WHERE id = ?").get(id) as { action: string }).action, "platform.settings_changed");
  assert.throws(() => Audit.recordAuditEvent({ action: "made.up" as never, actorUserId: null }), /Unknown audit action/);
  assert.equal(events({ action: "platform.settings_changed" }).find((e) => e.id === id)?.actorKind, "platform_admin");
});

test("2b. security-relevant actions are recorded, filterable and paged; labels are sentence case", async () => {
  const owner = seedUser("trail-owner", { owner: true, maxBusinesses: 5, password: true });
  const business = B.createBusiness(basics("Trail LLC"), owner.id);
  B.renameBusiness(business.id, owner.id, "Trail Trading LLC");
  const { stream } = await Backup.createBusinessBackupStream(business.id, owner.id, undefined, { ip: "203.0.113.9" });
  await new Response(stream).arrayBuffer();
  const download = events({ businessId: business.id, action: "business.backup_downloaded" })[0];
  assert.equal(download.ip, "203.0.113.9");

  const invited = await M.inviteBusinessUser(business.id, owner.id, { email: `staff-${randomUUID().slice(0, 6)}@audit.test`, sendEmail: false });
  const member = M.listBusinessUsers(business.id, owner.id).find((r) => r.user.id === invited.userId)!;
  M.updateMembership(business.id, owner.id, member.membership.id, "standard", { sales: ["view"] });
  M.toggleUserSuspension(business.id, owner.id, invited.userId, "suspended");
  M.toggleUserSuspension(business.id, owner.id, invited.userId, "active");
  M.createInvitationLinkForUser(business.id, owner.id, invited.userId);
  M.removeBusinessUser(business.id, owner.id, member.membership.id);

  T.updateTenantQuotas(owner.id, { maxBusinesses: 6, maxUsers: 12 }, superAdmin.id);
  T.updateTenantModules(owner.id, ["sales", "reports"], superAdmin.id);
  T.toggleTenantSuspension(owner.id, "suspended", superAdmin.id);
  T.toggleTenantSuspension(owner.id, "active", superAdmin.id);
  const created = await T.createTenantAccount({ name: "Audit Co", email: `audit-co-${randomUUID().slice(0, 6)}@audit.test`, password: "password123" }, superAdmin.id);
  const promoted = await A.addPlatformAdmin({ name: "Helper", email: `helper-${randomUUID().slice(0, 6)}@audit.test` }, superAdmin.id);
  A.removePlatformAdmin(promoted.id, superAdmin.id);

  assert.deepEqual(
    events({ businessId: business.id }).map((e) => e.action).reverse(),
    [
      "business.created", "business.renamed", "business.backup_downloaded", "member.invited", "member.access_changed",
      "member.suspended", "member.reactivated", "member.invite_link_created", "member.removed",
    ],
  );
  const renamed = events({ businessId: business.id, action: "business.renamed" })[0];
  assert.deepEqual([renamed.metadata?.from, renamed.metadata?.to], ["Trail LLC", "Trail Trading LLC"]);
  const ownerEvents = events({ actorUserId: superAdmin.id }).filter((e) => e.targetId === owner.id).map((e) => e.action).reverse();
  assert.deepEqual(ownerEvents, ["account.limits_changed", "account.modules_changed", "account.suspended", "account.reactivated"]);
  assert.ok(events({ action: "account.created" }).some((e) => e.targetId === created.id));
  assert.deepEqual(events({ action: "platform_admin." }).filter((e) => e.targetId === promoted.id).map((e) => e.action).reverse(), ["platform_admin.added", "platform_admin.removed"]);
  assert.ok(events({ action: "member." }).every((e) => e.action.startsWith("member.")), "a prefix filters a group");

  // Server pagination: pages don't overlap and the total is the filtered count.
  const page1 = Audit.listAuditEvents({ businessId: business.id, pageSize: 4, page: 1 });
  const page2 = Audit.listAuditEvents({ businessId: business.id, pageSize: 4, page: 2 });
  assert.equal(page1.total, 9);
  assert.equal(page1.pageCount, 3);
  assert.equal(page1.rows.length, 4);
  assert.ok(page2.rows.every((r) => !page1.rows.some((p) => p.id === r.id)));
  assert.equal(Audit.listAuditEvents({ businessId: business.id, pageSize: 4, page: 99 }).page, 3, "an out-of-range page clamps");
  const options = Audit.listAuditFilterOptions();
  assert.ok(options.businesses.some((b) => b.id === business.id && b.name === "Trail Trading LLC"));

  for (const label of Object.values(Audit.AUDIT_ACTIONS)) {
    assert.match(label, /^[A-Z][^A-Z]*(Manager\.io[^A-Z]*)?$|^Manager\.io [^A-Z]*$/, `sentence case: ${label}`);
  }
});

test("2c. activity log purges are recorded, and nothing is purged without its record; failed activity writes are loud", () => {
  const owner = seedUser("purge-owner", { owner: true });
  const business = B.createBusiness(basics("Purge LLC"), owner.id);
  const biz = DB.getBusinessDb(business.id, owner.id).sqlite;
  const insertOld = () =>
    Activity.recordActivity(business.id, { userId: owner.id, action: "created", entityType: "customer", summary: "Old entry", createdAt: "2001-01-01T00:00:00.000Z" });
  insertOld();
  insertOld();
  const result = Activity.runActivityLogCleanup(business.id, owner.id, 7);
  assert.equal(result.deletedCount, 2);
  const purge = events({ businessId: business.id, action: "activity_log.purged" })[0];
  assert.equal(purge.metadata?.deletedCount, 2);
  assert.equal(purge.metadata?.retentionDays, 7);

  insertOld();
  sqlite.exec(`CREATE TEMP TRIGGER audit_down BEFORE INSERT ON main.audit_events BEGIN SELECT RAISE(ABORT, 'audit store unavailable'); END;`);
  try {
    assert.throws(() => Activity.runActivityLogCleanup(business.id, owner.id, 7), /audit store unavailable/);
  } finally {
    sqlite.exec(`DROP TRIGGER temp.audit_down`);
  }
  assert.equal((biz.prepare("SELECT COUNT(*) AS n FROM activity_logs WHERE created_at < '2002-01-01'").get() as { n: number }).n, 1, "the purge rolled back");

  const before = (sqlite.prepare("SELECT COUNT(*) AS n FROM system_logs WHERE message LIKE 'ACTIVITY_LOG_WRITE_FAILED%'").get() as { n: number }).n;
  assert.equal(Activity.recordActivity("no-such-business", { userId: owner.id, action: "created", entityType: "x", summary: "lost" }), null);
  const after = (sqlite.prepare("SELECT COUNT(*) AS n FROM system_logs WHERE message LIKE 'ACTIVITY_LOG_WRITE_FAILED%'").get() as { n: number }).n;
  assert.equal(after, before + 1, "a failed activity write reaches the error log");
});

// ---------------------------------------------------------------- 3. platform admin visits

test("3. a platform admin's visit is recorded once per 30 minutes, in the audit trail and the tenant's own activity log", () => {
  const owner = seedUser("visited-owner", { owner: true });
  const business = B.createBusiness(basics("Visited LLC"), owner.id);
  const otherAdmin = seedUser("root-2", { superAdmin: true });
  const t0 = Date.now();
  const visit = (adminId: string, at: number) =>
    T.recordSuperAdminBusinessVisit(business.id, "Visited LLC", { id: adminId, email: `${adminId}@audit.test` }, { now: at, ip: "198.51.100.7" });

  assert.equal(visit(superAdmin.id, t0), true);
  assert.equal(visit(superAdmin.id, t0 + 5 * 60_000), false, "same admin, same window");
  assert.equal(visit(superAdmin.id, t0 + 29 * 60_000), false);
  assert.equal(visit(otherAdmin.id, t0 + 6 * 60_000), true, "another admin is recorded separately");
  assert.equal(visit(superAdmin.id, t0 + 31 * 60_000), true, "a new window");

  const visits = events({ businessId: business.id, action: "business.admin_viewed" });
  assert.equal(visits.length, 3);
  assert.ok(visits.every((v) => v.actorKind === "platform_admin" && v.ip === "198.51.100.7"));

  const tenantView = Activity.listActivityLogs(business.id, owner.id, { action: "viewed" });
  assert.equal(tenantView.total, 3, "the owner sees each recorded visit in their activity log");
  assert.ok(tenantView.logs.every((l) => l.summary === "Platform admin viewed this business" && l.entityType === "platform_admin_access"));
});

// ---------------------------------------------------------------- 4. SMTP password

/** A value sealed the pre-v2 way (no business binding). */
function sealV1(plaintext: string) {
  const key = Buffer.from(hkdfSync("sha256", process.env.BETTER_AUTH_SECRET!, "modern-erp", "stored-credentials:v1", 32));
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  const data = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
  return "enc:v1:" + Buffer.concat([iv, cipher.getAuthTag(), data]).toString("base64");
}

test("4. a stored SMTP password never reaches another tenant or another server", async () => {
  const a = seedUser("smtp-a", { owner: true });
  const b = seedUser("smtp-b", { owner: true });
  const bizA = B.createBusiness(basics("Mail A LLC"), a.id);
  const bizB = B.createBusiness(basics("Mail B LLC"), b.id);
  const conn = { smtpHost: "smtp.a.test", smtpPort: 587, smtpSecure: false, smtpUser: "billing@a.test", senderEmail: "billing@a.test" };
  Email.saveEmailSettings(bizA.id, a.id, { ...conn, smtpPass: "tenant-a-secret", isActive: true });
  const rowA = () => DB.getBusinessDb(bizA.id, a.id).sqlite.prepare("SELECT smtp_pass, smtp_host, is_active FROM email_settings WHERE id = 'default'").get() as { smtp_pass: string; smtp_host: string; is_active: number };
  const blobA = rowA().smtp_pass;
  assert.match(blobA, /^enc:v2:/);

  // Tenant B pastes A's stored value as its "password": stored as text, never decrypted.
  Email.saveEmailSettings(bizB.id, b.id, { smtpHost: "smtp.b.test", smtpPort: 587, smtpUser: "b@b.test", smtpPass: blobA });
  assert.equal(Email.getEmailSettings(bizB.id, b.id).smtpPass, blobA);
  // The same with an old v1 value.
  const v1 = sealV1("tenant-a-secret");
  Email.saveEmailSettings(bizB.id, b.id, { smtpPass: v1 });
  assert.equal(Email.getEmailSettings(bizB.id, b.id).smtpPass, v1);
  // Copied straight into B's row (a tampered file): a v2 value is bound to A and doesn't open.
  DB.getBusinessDb(bizB.id, b.id).sqlite.prepare("UPDATE email_settings SET smtp_pass = ? WHERE id = 'default'").run(blobA);
  assert.equal(Email.getEmailSettings(bizB.id, b.id).hasPassword, false);
  assert.equal(Email.getEmailSettings(bizA.id, a.id).smtpPass, "tenant-a-secret");

  // Changing the server or sign-in name needs the password again; the old one is never sent there.
  assert.throws(() => Email.saveEmailSettings(bizA.id, a.id, { smtpHost: "evil.example.net" }), /password again/);
  assert.throws(() => Email.saveEmailSettings(bizA.id, a.id, { smtpUser: "someone@else.test" }), /password again/);
  assert.equal(rowA().smtp_host, "smtp.a.test", "nothing was saved");
  assert.doesNotThrow(() => Email.saveEmailSettings(bizA.id, a.id, { smtpHost: "SMTP.A.TEST" }), "same server, different case");
  const tested = await Email.verifyAndSendTestEmail(bizA.id, a.id, { recipient: "x@a.test", smtpHost: "evil.example.net" });
  assert.equal(tested.success, false);
  assert.match(tested.error ?? "", /password again/, "the test send refuses before connecting anywhere");
  Email.saveEmailSettings(bizA.id, a.id, { smtpHost: "smtp.new-a.test", smtpPass: "new-secret" });
  assert.equal(Email.getEmailSettings(bizA.id, a.id).smtpPass, "new-secret");
  // Switching to a server without sign-in drops the stored password.
  Email.saveEmailSettings(bizA.id, a.id, { smtpHost: "relay.a.test", smtpUser: "" });
  assert.equal(Email.getEmailSettings(bizA.id, a.id).hasPassword, false);

  // A legacy v1 value of A's own still works and is re-sealed (bound) on the next save.
  DB.getBusinessDb(bizA.id, a.id).sqlite.prepare("UPDATE email_settings SET smtp_pass = ?, smtp_host = 'smtp.a.test', smtp_user = 'billing@a.test' WHERE id = 'default'").run(sealV1("legacy-a"));
  assert.equal(Email.getEmailSettings(bizA.id, a.id).smtpPass, "legacy-a");
  Email.saveEmailSettings(bizA.id, a.id, { senderName: "A" });
  assert.match(rowA().smtp_pass, /^enc:v2:/);
  assert.equal(Email.getEmailSettings(bizA.id, a.id).smtpPass, "legacy-a");

  // A restored backup carries no usable password into the new business.
  const restoredId = await Backup.importBusinessBackup(Buffer.from(await Backup.exportBusinessBackup(bizA.id, a.id)), a.id);
  const restored = DB.getBusinessDb(restoredId, a.id).sqlite.prepare("SELECT smtp_pass, is_active, smtp_host FROM email_settings WHERE id = 'default'").get() as Record<string, unknown>;
  assert.deepEqual(restored, { smtp_pass: null, is_active: 0, smtp_host: "smtp.a.test" });
  assert.ok(Activity.listActivityLogs(restoredId, a.id, { entityType: "email_settings" }).logs.some((l) => /password was removed/.test(l.summary)));
});

// ---------------------------------------------------------------- 5. membership suspension

test("5. a business admin suspends a membership, never an account; the platform's suspension can't be lifted by them", async () => {
  const owner = seedUser("team-owner", { owner: true, maxBusinesses: 5, password: true });
  const x = B.createBusiness(basics("Team X LLC"), owner.id);
  const y = B.createBusiness(basics("Team Y LLC"), owner.id);
  const otherOwner = seedUser("elsewhere-owner", { owner: true });
  const z = B.createBusiness(basics("Elsewhere LLC"), otherOwner.id);
  const staff = await M.createAndAddBusinessUser(x.id, owner.id, { name: "Staff", email: `staff-${randomUUID().slice(0, 6)}@audit.test`, password: "password123", modules: ["sales"] });
  await M.createAndAddBusinessUser(y.id, owner.id, { name: "Staff", email: staff.email, modules: ["sales"] });
  await M.createAndAddBusinessUser(z.id, otherOwner.id, { name: "Staff", email: staff.email, modules: ["sales"] });
  const coAdmin = await M.createAndAddBusinessUser(x.id, owner.id, { name: "X Admin", email: `xadmin-${randomUUID().slice(0, 6)}@audit.test`, password: "password123", role: "administrator" });

  const userStatus = () => (sqlite.prepare("SELECT status FROM user WHERE id = ?").get(staff.userId) as { status: string }).status;

  M.toggleUserSuspension(x.id, owner.id, staff.userId, "suspended");
  assert.equal(userStatus(), "active", "the account itself is untouched");
  for (const id of [x.id, y.id]) {
    assert.equal(P.getBusinessAccess(id, staff.userId), null, "all of this account's businesses the admin runs");
    assert.equal(P.hasActionPermission(id, staff.userId, "sales", "view"), false);
    assert.throws(() => DB.getBusinessDb(id, staff.userId), /BUSINESS_ACCESS_DENIED/);
  }
  assert.ok(P.getBusinessAccess(z.id, staff.userId), "another account's business is unaffected");
  assert.deepEqual(B.listBusinessesForUser(staff.userId).map((r) => r.business.id), [z.id], "the switcher lists only what they can open");
  assert.equal(M.listBusinessUsers(x.id, owner.id).find((r) => r.user.id === staff.userId)?.invitationStatus, "suspended");
  assert.throws(() => M.createPasswordResetLinkForUser(x.id, owner.id, staff.userId), /suspended/);

  M.toggleUserSuspension(x.id, owner.id, staff.userId, "active");
  assert.ok(P.getBusinessAccess(x.id, staff.userId));
  assert.ok(P.getBusinessAccess(y.id, staff.userId));

  // An admin of X only (not Y) suspends: only X.
  M.toggleUserSuspension(x.id, coAdmin.userId, staff.userId, "suspended");
  assert.equal(P.getBusinessAccess(x.id, staff.userId), null);
  assert.ok(P.getBusinessAccess(y.id, staff.userId));
  M.toggleUserSuspension(x.id, owner.id, staff.userId, "active");

  // A business-scoped reset link issued before a suspension stops working.
  const { token } = I.createPasswordResetToken(staff.email, x.id);
  M.toggleUserSuspension(x.id, owner.id, staff.userId, "suspended");
  assert.equal(I.verifyPasswordResetToken(token).valid, false);
  M.toggleUserSuspension(x.id, owner.id, staff.userId, "active");

  // The platform admin suspends the account: a business admin can't lift it.
  T.toggleTenantSuspension(staff.userId, "suspended", superAdmin.id);
  assert.throws(() => M.toggleUserSuspension(x.id, owner.id, staff.userId, "active"), /platform admin suspended this account/);
  assert.equal(userStatus(), "suspended");
  assert.equal(P.getBusinessAccess(z.id, staff.userId), null);
  T.toggleTenantSuspension(staff.userId, "active", superAdmin.id);
  assert.ok(P.getBusinessAccess(x.id, staff.userId));

  // The owner of the business stays out of reach.
  assert.throws(() => M.toggleUserSuspension(x.id, coAdmin.userId, owner.id, "suspended"), /owner cannot be suspended/);
});

test("5b. system v11 moves business-admin suspensions onto memberships and keeps the platform's and unknown ones", () => {
  const db = new Database(":memory:");
  for (const migration of systemMigrations.filter((m) => m.version <= 10)) migration.up(db);
  const now = Date.now();
  const iso = new Date().toISOString();
  const addUser = (id: string, status: string, tenant = 0) =>
    db.prepare(`INSERT INTO "user" (id, name, email, emailVerified, createdAt, updatedAt, status, is_tenant_admin) VALUES (?, ?, ?, 1, ?, ?, ?, ?)`).run(id, id, `${id}@m.test`, now, now, status, tenant);
  addUser("owner", "active", 1);
  addUser("legacy-owner", "active", 0);
  addUser("team-suspended", "suspended");
  addUser("platform-suspended", "suspended");
  addUser("owner-suspended", "suspended", 1);
  addUser("platform-then-team", "suspended");
  const addBusiness = (id: string, owner: string) =>
    db.prepare(`INSERT INTO businesses (id, name, country, currency, financial_year_start_month, directory_key, created_at, updated_at, owner_user_id) VALUES (?, ?, 'AE', 'AED', 1, ?, ?, ?, ?)`).run(id, id, id, iso, iso, owner);
  addBusiness("b1", "owner");
  addBusiness("b2", "owner");
  addBusiness("b3", "legacy-owner");
  const member = (business: string, user: string) =>
    db.prepare(`INSERT INTO business_memberships (id, business_id, user_id, role, modules_json, created_at) VALUES (?, ?, ?, 'standard', '[]', ?)`).run(randomUUID(), business, user, iso);
  addUser("unknown-suspender", "suspended");
  for (const u of ["team-suspended", "platform-suspended", "platform-then-team", "unknown-suspender"]) {
    member("b1", u);
    member("b2", u);
  }
  const log = (message: string, at: string) => db.prepare(`INSERT INTO system_logs (id, level, message, created_at) VALUES (?, 'warn', ?, ?)`).run(randomUUID(), message, at);
  log(`Tenant account 'platform-suspended' (platform-suspended@m.test) status changed to 'suspended' by Super-Admin root@x`, "2026-01-01T00:00:00Z");
  // Suspended by the platform, reactivated by it, then suspended again by a business admin.
  log(`Tenant account 'platform-then-team' (platform-then-team@m.test) status changed to 'suspended' by Super-Admin root@x`, "2026-01-01T00:00:00Z");
  log(`Tenant account 'platform-then-team' (platform-then-team@m.test) status changed to 'active' by Super-Admin root@x`, "2026-02-01T00:00:00Z");
  // A business admin suspended "team-suspended" after the platform last reactivated it.
  log(`Tenant account 'team-suspended' (team-suspended@m.test) status changed to 'active' by Super-Admin root@x`, "2026-01-15T00:00:00Z");
  // "unknown-suspender" has no platform status line (pruned after 90 days, or never logged).
  // Another account's line naming a similar email must not count for it.
  log(`Tenant account 'x' (other-unknown-suspender@m.test) status changed to 'active' by Super-Admin root@x`, "2026-03-01T00:00:00Z");

  systemMigrations.find((m) => m.version === 11)!.up(db);

  const status = (id: string) => (db.prepare(`SELECT status FROM "user" WHERE id = ?`).get(id) as { status: string }).status;
  const membershipStatuses = (id: string) => (db.prepare(`SELECT status FROM business_memberships WHERE user_id = ? ORDER BY business_id`).all(id) as { status: string }[]).map((r) => r.status);
  assert.equal(status("team-suspended"), "active");
  assert.deepEqual(membershipStatuses("team-suspended"), ["suspended", "suspended"]);
  assert.equal(status("platform-suspended"), "suspended");
  assert.deepEqual(membershipStatuses("platform-suspended"), ["active", "active"]);
  assert.equal(status("platform-then-team"), "active");
  assert.deepEqual(membershipStatuses("platform-then-team"), ["suspended", "suspended"]);
  assert.equal(status("unknown-suspender"), "suspended", "no log line saying who suspended them: account-wide suspension kept");
  assert.deepEqual(membershipStatuses("unknown-suspender"), ["active", "active"]);
  assert.equal(status("owner-suspended"), "suspended", "account owners are only ever suspended by the platform");
  assert.equal((db.prepare(`SELECT is_tenant_admin AS t FROM "user" WHERE id = 'legacy-owner'`).get() as { t: number }).t, 1, "owners become account owners");
  assert.throws(() => db.prepare(`UPDATE business_memberships SET status = 'paused'`).run(), /CHECK constraint/);
  db.close();
});

// ---------------------------------------------------------------- 6. background jobs

test("6. background jobs wait (queued, not failed) while a business may not run", async () => {
  const owner = seedUser("jobs-owner", { owner: true });
  const business = B.createBusiness(basics("Jobs LLC"), owner.id);
  const biz = DB.getBusinessDb(business.id, owner.id).sqlite;
  const seen: string[] = [];
  Runner.registerJobHandler("test.audit-runnable", ({ businessId }) => { seen.push(businessId); });
  const job = () => {
    const id = Queue.enqueueJob(biz, { kind: "test.audit-runnable" });
    Runner.noteJobEnqueued(business.id);
    return id;
  };
  const row = (id: string) => biz.prepare("SELECT status, attempts FROM background_jobs WHERE id = ?").get(id) as { status: string; attempts: number };
  const tick = () => Runner.runBackgroundTick(Date.now() + 1000);

  for (const [label, block, unblock] of [
    ["business suspended", () => T.setBusinessSuspension(business.id, "suspended", superAdmin.id), () => T.setBusinessSuspension(business.id, "active", superAdmin.id)],
    ["owner suspended", () => T.toggleTenantSuspension(owner.id, "suspended", superAdmin.id), () => T.toggleTenantSuspension(owner.id, "active", superAdmin.id)],
    ["archived", () => B.archiveBusiness(business.id, owner.id), () => B.unarchiveBusiness(business.id, owner.id)],
  ] as const) {
    block();
    const id = job();
    await tick();
    assert.deepEqual(row(id), { status: "pending", attempts: 0 }, `${label}: not claimed`);
    assert.deepEqual(seen, []);
    unblock();
    Runner.noteJobEnqueued(business.id);
    await tick();
    assert.equal(row(id).status, "done", `${label}: runs once allowed again`);
    assert.deepEqual(seen, [business.id]);
    seen.length = 0;
  }
  assert.equal(DB.isBusinessRunnable({ archived: false, status: "trash", ownerUserId: null }), false);
});

// ---------------------------------------------------------------- 8. getBusinessDb

test("8. user-facing database access always needs the person; background work has its own accessor", () => {
  const owner = seedUser("db-owner", { owner: true });
  const stranger = seedUser("stranger", { owner: true });
  const business = B.createBusiness(basics("Access LLC"), owner.id);
  assert.throws(() => DB.getBusinessDb(business.id, undefined as never), /BUSINESS_ACCESS_DENIED/);
  assert.throws(() => DB.getBusinessDb(business.id, ""), /BUSINESS_ACCESS_DENIED/);
  assert.throws(() => DB.getBusinessDb(business.id, stranger.id), /BUSINESS_ACCESS_DENIED/);
  assert.ok(DB.getBusinessDb(business.id, owner.id).sqlite);
  assert.equal(DB.getBusinessDbForSystem(business.id).business.id, business.id);
  B.archiveBusiness(business.id, owner.id);
  assert.throws(() => DB.getBusinessDbForSystem(business.id), /BUSINESS_NOT_FOUND/);
});

// ---------------------------------------------------------------- 7. email needs export

test("7. emailing a document needs the export right, like downloading it", () => {
  const owner = seedUser("export-owner", { owner: true });
  const business = B.createBusiness(basics("Export LLC"), owner.id);
  const viewer = seedUser("viewer");
  getSystemSqlite()
    .prepare("INSERT INTO business_memberships (id, business_id, user_id, role, modules_json, created_at) VALUES (?, ?, ?, 'standard', ?, ?)")
    .run(randomUUID(), business.id, viewer.id, JSON.stringify({ sales: ["view"] }), new Date().toISOString());
  assert.equal(P.hasActionPermission(business.id, viewer.id, "sales", "view"), true);
  assert.equal(P.hasActionPermission(business.id, viewer.id, "sales", "export"), false);
  const route = readFileSync("src/app/api/businesses/[businessId]/documents/[documentType]/[documentId]/email/route.ts", "utf8");
  assert.match(route, /requireApiAuth\(request, \{ businessId, module: requiredModule, action: "export"(, write: true)? \}\)/);
  const actions = readFileSync("src/modules/email/actions.ts", "utf8");
  assert.match(actions, /requireActionAuth\(\{ businessId, module: requiredModule, action: "export" \}\)/, "the compose window's action");
  assert.match(actions, /module: "sales",\s+action: "export",/, "batch invoice email");
});

// ---------------------------------------------------------------- 9. cross-origin

test("9. state-changing API requests must come from the app's own origin", async () => {
  const trusted = getTrustedOrigins();
  const appOrigin = trusted[0];
  // Plain Headers: a Request built in Node drops the Referer header.
  const check = (method: string, headers: Record<string, string>) => ApiAuth.checkSameOriginRequest({ method, headers: new Headers(headers) }, trusted);
  const req = (method: string, headers: Record<string, string>) => new Request("http://localhost:3000/api/x", { method, headers });
  assert.equal(check("GET", { origin: "https://evil.example" }), null, "reads are not state changes");
  assert.equal(check("POST", { origin: appOrigin }), null);
  assert.equal(check("POST", { referer: `${appOrigin}/b/x/sales` }), null, "Referer when Origin is absent");
  assert.equal(check("POST", { origin: "https://evil.example" }), "untrusted origin");
  assert.equal(check("PUT", { origin: "http://localhost:3000.evil.example" }), "missing origin", "not even a valid origin");
  assert.equal(check("PUT", { origin: "http://localhost:30000" }), "untrusted origin", "a lookalike port");
  assert.equal(check("DELETE", { origin: "null" }), "missing origin");
  assert.equal(check("POST", {}), "missing origin", "neither Origin nor Referer");
  assert.equal(check("POST", { origin: appOrigin, "sec-fetch-site": "cross-site" }), "cross-site request");
  assert.equal(check("POST", { referer: "https://evil.example/page" }), "untrusted origin");

  // Real route handlers refuse before looking at the session.
  const evil = { origin: "https://evil.example" };
  const auth = await ApiAuth.requireApiAuth(req("POST", evil), { businessId: "any" });
  assert.equal(auth.error?.status, 403);
  const params = Promise.resolve({ businessId: "any", documentType: "sales-invoice", documentId: "x" });
  const preferences = await import("../../src/app/api/businesses/[businessId]/preferences/route");
  assert.equal((await preferences.PUT(req("PUT", evil), { params }))?.status, 403);
  assert.equal((await preferences.DELETE(req("DELETE", {}), { params }))?.status, 403);
  const notifications = await import("../../src/app/api/businesses/[businessId]/notifications/route");
  assert.equal((await notifications.POST(req("POST", evil), { params }))?.status, 403);
  const email = await import("../../src/app/api/businesses/[businessId]/documents/[documentType]/[documentId]/email/route");
  assert.equal((await email.POST(req("POST", evil), { params })).status, 403);
  const imports = await import("../../src/app/api/businesses/import/route");
  assert.equal((await imports.POST(req("POST", evil))).status, 403);
  const clientErrors = await import("../../src/app/api/client-errors/route");
  const before = (sqlite.prepare("SELECT COUNT(*) AS n FROM system_logs").get() as { n: number }).n;
  assert.equal((await clientErrors.POST(new Request("http://localhost:3000/api/client-errors", { method: "POST", headers: evil, body: JSON.stringify({ message: "spam" }) }))).status, 204);
  assert.equal((sqlite.prepare("SELECT COUNT(*) AS n FROM system_logs").get() as { n: number }).n, before, "other sites can't fill the log");
});

// ---------------------------------------------------------------- 10. invite reply

test("10. the invite reply is the same for a new email, an existing account and a platform admin", async () => {
  const owner = seedUser("inviter", { owner: true, maxUsers: 20 });
  const business = B.createBusiness(basics("Invites LLC"), owner.id);
  const elsewhere = seedUser("elsewhere", { owner: true });
  const elsewhereBiz = B.createBusiness(basics("Elsewhere Two LLC"), elsewhere.id);
  const registered = await M.createAndAddBusinessUser(elsewhereBiz.id, elsewhere.id, { name: "Registered", email: `reg-${randomUUID().slice(0, 6)}@audit.test`, password: "password123" });
  const fresh = `fresh-${randomUUID().slice(0, 6)}@audit.test`;

  const shape = (reply: Record<string, unknown>) => {
    const { userId, email, ...rest } = reply;
    assert.equal(typeof userId, "string");
    assert.equal(typeof email, "string");
    return rest;
  };
  const sendMode = await Promise.all([fresh, registered.email, superAdmin.email, elsewhere.email].map((email) => M.inviteBusinessUser(business.id, owner.id, { email })));
  const shapes = sendMode.map(shape);
  for (const other of shapes.slice(1)) assert.deepEqual(other, shapes[0]);
  assert.deepEqual(Object.keys(sendMode[0]).sort(), ["email", "emailDelivery", "inviteUrl", "status", "userId"]);
  assert.equal(shapes[0].status, "invited");

  const linkMode = await Promise.all([1, 2, 3].map((n) => `link-${n}-${randomUUID().slice(0, 4)}@audit.test`).map((email) => M.inviteBusinessUser(business.id, owner.id, { email, sendEmail: false })));
  assert.ok(linkMode.every((r) => r.inviteUrl?.includes("/accept-invite?token=")));
  const superInvite = await M.inviteBusinessUser(B.createBusiness(basics("Invites Two LLC"), owner.id).id, owner.id, { email: superAdmin.email, sendEmail: false });
  assert.deepEqual(Object.keys(superInvite).sort(), Object.keys(linkMode[0]).sort());
  assert.ok(!superInvite.inviteUrl?.includes("token="), "never a credential link for someone else's account");
  assert.equal(
    (sqlite.prepare("SELECT COUNT(*) AS n FROM business_memberships WHERE user_id = ?").get(superAdmin.id) as { n: number }).n,
    0,
    "a platform admin is never added",
  );
  assert.ok(events({ businessId: business.id, action: "member.invited" }).some((e) => e.metadata?.refused === "platform_admin"));
});

// ---------------------------------------------------------------- 12. uploaded backups

test("12. business connections distrust schema functions; uploads must match the schema exactly", async () => {
  const owner = seedUser("schema-owner", { owner: true, maxBusinesses: 10 });
  const business = B.createBusiness(basics("Schema LLC"), owner.id);
  const live = DB.getBusinessDb(business.id, owner.id).sqlite;
  assert.equal(live.pragma("trusted_schema", { simple: true }), 0);

  // Built-in functions in triggers still run with trusted_schema off; app functions don't.
  const scratchKey = randomUUID();
  const scratch = DB.openBusinessDatabase(scratchKey, { create: true }).sqlite;
  try {
    scratch.exec(`
      CREATE TABLE probe (id INTEGER PRIMARY KEY, payload TEXT, note TEXT);
      CREATE TRIGGER probe_fill AFTER INSERT ON probe BEGIN
        UPDATE probe SET note = printf('%s-%s', json_extract(NEW.payload, '$.k'), coalesce(date('2026-01-02'), 'x')) WHERE id = NEW.id;
      END;
      CREATE TRIGGER probe_guard BEFORE DELETE ON probe BEGIN SELECT RAISE(ABORT, 'probe is append-only'); END;
    `);
    scratch.prepare("INSERT INTO probe (payload) VALUES (?)").run(JSON.stringify({ k: "v" }));
    assert.equal((scratch.prepare("SELECT note FROM probe").get() as { note: string }).note, "v-2026-01-02");
    assert.throws(() => scratch.prepare("DELETE FROM probe").run(), /probe is append-only/);
    scratch.function("leak", () => "secret");
    scratch.exec(`CREATE VIEW leaky AS SELECT leak() AS v`);
    assert.throws(() => scratch.prepare("SELECT v FROM leaky").get(), /unsafe use of leak/);
  } finally {
    DB.closeBusinessConnection(scratchKey);
    rmSync(path.join(BUSINESSES_DIRECTORY, scratchKey), { recursive: true, force: true });
  }

  const clean = Buffer.from(await Backup.exportBusinessBackup(business.id, owner.id));
  const withDatabase = async (mutate: (db: Database.Database) => void) => {
    const zip = await JSZip.loadAsync(clean);
    const dir = mkdtempSync(path.join(tmpdir(), "schema-upload-"));
    try {
      const file = path.join(dir, "business.sqlite");
      writeFileSync(file, await zip.file("business.sqlite")!.async("nodebuffer"));
      const db = new Database(file);
      mutate(db);
      db.pragma("journal_mode = DELETE");
      db.close();
      const bytes = readFileSync(file);
      const manifest = JSON.parse(await zip.file("manifest.json")!.async("string"));
      manifest.databaseSha256 = createHash("sha256").update(bytes).digest("hex");
      zip.file("business.sqlite", bytes);
      zip.file("manifest.json", JSON.stringify(manifest));
      return zip.generateAsync({ type: "nodebuffer", compression: "DEFLATE" });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  };
  await assert.rejects(Backup.importBusinessBackup(await withDatabase((db) => db.exec("CREATE TABLE stash (secret TEXT)")), owner.id), /unexpected table stash/);
  await assert.rejects(Backup.importBusinessBackup(await withDatabase((db) => db.exec("ALTER TABLE customers ADD COLUMN extra TEXT")), owner.id), /unexpected column customers.extra/);
  await assert.rejects(Backup.importBusinessBackup(await withDatabase((db) => db.exec("CREATE INDEX sneaky ON customers (name)")), owner.id), /unexpected index sneaky/);
  const anIndex = (live.prepare("SELECT name FROM sqlite_master WHERE type = 'index' AND name NOT LIKE 'sqlite_%' LIMIT 1").get() as { name: string }).name;
  await assert.rejects(Backup.importBusinessBackup(await withDatabase((db) => db.exec(`DROP INDEX "${anIndex}"`)), owner.id), new RegExp(`missing index ${anIndex}`));
  assert.ok(await Backup.importBusinessBackup(clean, owner.id), "a clean backup still imports");
  assert.deepEqual(orphanDirectories(), []);
});

// ---------------------------------------------------------------- 13. limits and modules

test("13. limits and modules apply to account owners only; a limit below use is saved but reported", () => {
  const owner = seedUser("limits-owner", { owner: true, maxBusinesses: 5, maxUsers: 5 });
  B.createBusiness(basics("Limits One LLC"), owner.id);
  B.createBusiness(basics("Limits Two LLC"), owner.id);
  const member = seedUser("limits-member");
  assert.throws(() => T.updateTenantQuotas(member.id, { maxBusinesses: 9, maxUsers: 9 }, superAdmin.id), /account owners only/);
  assert.throws(() => T.updateTenantModules(member.id, ["sales"], superAdmin.id), /account owners only/);
  assert.throws(() => T.updateTenantQuotas(superAdmin.id, { maxBusinesses: 9, maxUsers: 9 }, superAdmin.id), /no limits/);
  assert.throws(() => T.updateTenantQuotas("nobody", { maxBusinesses: 9, maxUsers: 9 }, superAdmin.id), /not found/);
  assert.throws(() => T.updateTenantQuotas(owner.id, { maxBusinesses: Number.NaN, maxUsers: 2 }, superAdmin.id), /whole numbers/);
  assert.throws(() => T.updateTenantQuotas(owner.id, { maxBusinesses: 9, maxUsers: 9 }, owner.id), /PERMISSION_DENIED/);

  const lowered = T.updateTenantQuotas(owner.id, { maxBusinesses: 1, maxUsers: 5 }, superAdmin.id);
  assert.deepEqual(lowered.belowUsage, { businesses: 2, teamMembers: 0 });
  assert.equal(B.getAccountUsage(owner.id)?.maxBusinesses, 1, "saved; nothing removed");
  assert.throws(() => B.createBusiness(basics("Limits Three LLC"), owner.id), /reached your limit of 1/);
  const event = events({ action: "account.limits_changed" }).find((e) => e.targetId === owner.id)!;
  assert.deepEqual(event.metadata?.belowUsage, { businesses: 2, teamMembers: 0 });
  assert.equal(T.updateTenantQuotas(owner.id, { maxBusinesses: 3, maxUsers: 5 }, superAdmin.id).belowUsage, null);
});
