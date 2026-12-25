import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { randomUUID } from "node:crypto";

Object.assign(process.env, {
  ERP_DATA_DIR: mkdtempSync(path.join(tmpdir(), "modern-erp-log-lists-")),
  BETTER_AUTH_SECRET: "log-lists-secret",
  NODE_ENV: "test",
});

const { seedDemoData } = await import("../../src/core/db/seed");
const { getBusinessDb } = await import("../../src/core/db/business");
const { getSystemDb, getSystemSqlite } = await import("../../src/core/db/system");
const { users, memberships } = await import("../../src/core/db/system-schema");
const Activity = await import("../../src/modules/activity-log/activity-log-service");
const Audit = await import("../../src/core/admin/audit-service");
const { errorLogFilters, listLogs } = await import("../../src/core/logging/log-query");

const seeded = await seedDemoData();
const businessId = seeded.business.id;
const adminId = seeded.admin.id;
const memberId = randomUUID();
getSystemDb().insert(users).values({ id: memberId, name: "Zed Member", email: `zed-${memberId}@example.com`, emailVerified: true, createdAt: new Date(), updatedAt: new Date() }).run();
getSystemDb().insert(memberships).values({ id: randomUUID(), businessId, userId: memberId, role: "standard", modulesJson: JSON.stringify(["sales"]), createdAt: new Date().toISOString() }).run();

const { sqlite } = getBusinessDb(businessId, adminId);
const log = (userId: string, summary: string, createdAt: string, extra: { action?: string; entityType?: string; entityNumber?: string } = {}) =>
  Activity.recordActivity(businessId, { userId, action: "updated", entityType: "customer", summary, createdAt, ...extra })!.id;

// 20:00 UTC is midnight in Dubai, where 10 March starts.
log(adminId, "Before midnight", "2024-03-09T19:59:59.999Z", { entityNumber: "B-2" });
log(adminId, "At midnight", "2024-03-09T20:00:00.000Z", { entityNumber: "a-1" });
log(memberId, "Late the same day", "2024-03-10T19:59:59.999Z", { action: "reissued", entityType: "odd_record" });
log(adminId, "100% off", "2024-03-10T20:00:00.000Z");

const activity = (filters: Parameters<typeof Activity.listActivityLogs>[2], as = adminId) => Activity.listActivityLogs(businessId, as, filters);
const summaries = (filters: Parameters<typeof Activity.listActivityLogs>[2], as = adminId) => activity(filters, as).logs.map((row) => row.summary);

test("activity log: days are Dubai days, both ends included", () => {
  assert.deepEqual(summaries({ from: "2024-03-10", to: "2024-03-10" }), ["Late the same day", "At midnight"]);
  assert.deepEqual(summaries({ to: "2024-03-09" }), ["Before midnight"]);
  assert.equal(activity({ from: "not a date" }).total, activity({}).total, "a broken date is ignored");
});

test("activity log: search takes % literally, sorting is by known columns only", () => {
  const march = { from: "2024-03-09", to: "2024-03-11" };
  assert.deepEqual(summaries({ ...march, search: "100%" }), ["100% off"]);
  assert.deepEqual(summaries({ ...march, search: "%" }), ["100% off"]);
  assert.deepEqual(summaries({ ...march, search: "a-1" }), ["At midnight"], "numbers are searched, in any case");
  assert.deepEqual(summaries({ ...march, sort: "createdAt", dir: "asc" }), ["Before midnight", "At midnight", "Late the same day", "100% off"]);
  assert.equal(summaries({ ...march, sort: "userName", dir: "desc" })[0], "Late the same day");
  assert.equal(summaries({ ...march, sort: "summary; DROP TABLE activity_logs", dir: "asc" })[0], "100% off", "an unknown column falls back to newest first");
});

test("activity log: pages cover everything once and a page past the end is the last", () => {
  const all = activity({ pageSize: 200 }).logs.map((row) => row.id);
  const { totalPages } = activity({ pageSize: 3 });
  const paged = Array.from({ length: totalPages }, (_, index) => activity({ pageSize: 3, page: index + 1 }).logs.map((row) => row.id)).flat();
  assert.deepEqual(paged, all);
  assert.equal(activity({ pageSize: 3, page: 9999 }).page, totalPages);
  assert.equal(activity({ pageSize: -1 }).pageSize, 50);
});

test("activity log: a member sees, and can filter by, only what they did", () => {
  assert.deepEqual(summaries({ userId: adminId, pageSize: 200 }, memberId), ["Late the same day"]);
  assert.deepEqual(Activity.listActivityLogValues(businessId, memberId), { types: ["odd_record"], actions: ["reissued"] });
  const values = Activity.listActivityLogValues(businessId, adminId);
  assert.ok(values.types.includes("odd_record") && values.types.includes("customer"));
  assert.throws(() => Activity.listActivityLogValues(businessId, randomUUID()), /BUSINESS_ACCESS_DENIED/);
  assert.equal(sqlite.prepare("SELECT COUNT(*) AS n FROM activity_logs").pluck().get(), activity({}).total);
});

test("audit log: search finds people, businesses, details and the action's own words", () => {
  const at = "2024-03-09T20:00:00.000Z";
  Audit.recordAuditEvent({ action: "business.renamed", actorUserId: adminId, businessId, targetType: "business", targetId: businessId, at, metadata: { from: "Old Falcon", to: "New Falcon" } });
  Audit.recordAuditEvent({ action: "member.password_reset_sent", actorUserId: memberId, businessId, targetType: "user", targetId: adminId, at: "2024-03-10T20:00:00.000Z" });
  const found = (filters: Parameters<typeof Audit.listAuditEvents>[0]) => Audit.listAuditEvents(filters).rows.map((row) => row.action);
  assert.deepEqual(found({ search: "old falcon" }), ["business.renamed"]);
  assert.deepEqual(found({ search: "Password reset emailed" }), ["member.password_reset_sent"]);
  assert.deepEqual(found({ search: "zed member" }), ["member.password_reset_sent"]);
  assert.deepEqual(found({ from: "2024-03-10", to: "2024-03-10" }), ["business.renamed"]);
  assert.deepEqual(found({ from: "2024-03-10", to: "2024-03-11", sort: "actorName", dir: "desc" }), ["member.password_reset_sent", "business.renamed"]);
  assert.equal(Audit.listAuditEvents({ search: "nothing like this" }).total, 0);
});

test("error log: pages, levels and days; a business never matches or sees hidden details", () => {
  const insert = getSystemSqlite().prepare("INSERT INTO system_logs (id, level, message, business_id, user_id, metadata_json, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)");
  for (let i = 0; i < 5; i++) insert.run(`err-${i}`, "error", `Failure ${i}`, businessId, adminId, JSON.stringify({ error: { message: "x", stack: "at secret-stack-line" } }), `2024-03-10T0${i}:00:00.000Z`);
  insert.run("warn-1", "warn", "Slow page", businessId, null, null, "2024-03-10T09:00:00.000Z");
  insert.run("other", "error", "Elsewhere", null, null, null, "2024-03-10T10:00:00.000Z");
  const day = { from: "2024-03-10", to: "2024-03-10" };
  const address = { q: "", user: "", level: "", sort: "", dir: "desc" as const, page: 1, pageSize: 50, ...day };

  assert.deepEqual(listLogs(errorLogFilters(address)).rows.map((row) => row.id), ["other", "err-4", "err-3", "err-2", "err-1", "err-0"]);
  assert.equal(listLogs(errorLogFilters({ ...address, level: "warn" })).total, 7);
  assert.equal(listLogs(errorLogFilters({ ...address, level: "nonsense" })).total, 6, "an unknown level means errors");
  assert.equal(listLogs(errorLogFilters({ ...address, level: "all", sort: "level", dir: "asc" })).rows[0].id, "warn-1");
  const second = listLogs({ ...errorLogFilters({ ...address, pageSize: 2, page: 2 }), businessId, redacted: true });
  assert.deepEqual([second.total, second.totalPages, second.rows.map((row) => row.id)], [5, 3, ["err-2", "err-1"]]);
  assert.ok(second.rows.every((row) => !row.metadataJson?.includes("secret-stack-line")));
  assert.equal(listLogs({ ...day, businessId, redacted: true, search: "secret-stack-line" }).total, 0);
  assert.equal(listLogs({ ...day, search: "secret-stack-line" }).total, 5, "platform admins search the details");
});
