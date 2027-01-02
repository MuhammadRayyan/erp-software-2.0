import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import Database from "better-sqlite3";
import { eq } from "drizzle-orm";
import { getSystemDb } from "../../src/core/db/system";
import { businesses, businessRestorePoints, memberships, users } from "../../src/core/db/system-schema";
import { closeBusinessConnection, getBusinessDb } from "../../src/core/db/business";
import { checkDatabases } from "../../src/core/db/check";
import { DAMAGED } from "../../src/core/db/maintenance";
import { migrateDatabases } from "../../src/core/db/migrate";
import { getBusinessPaths, RESTORE_POINTS_DIRECTORY } from "../../src/core/db/paths";
import { createBusiness } from "../../src/core/businesses/business-service";
import { savePurchaseOrder } from "../../src/modules/purchase-orders/purchase-order-service";
import { createSupplier } from "../../src/modules/suppliers/supplier-service";
import {
  createRestorePoint,
  dailyPointsToKeep,
  deleteRestorePoint,
  downloadRestorePoint,
  listRestorePoints,
  makeDailyRestorePoints,
  finishInterruptedRestores,
  restoreBusinessToPoint,
} from "../../src/core/businesses/restore-point-service";

function addUser(overrides: Partial<typeof users.$inferInsert> = {}) {
  const id = `restore-${randomUUID().slice(0, 8)}`;
  getSystemDb().insert(users).values({
    id, name: id, email: `${id}@example.test`, emailVerified: true, createdAt: new Date(), updatedAt: new Date(),
    isSuperAdmin: false, status: "active", maxBusinesses: 20, maxUsers: 5, isTenantAdmin: true, ...overrides,
  }).run();
  return id;
}
const ownerId = addUser();
const platformAdminId = addUser({ isSuperAdmin: true });
const newBusiness = (name: string) => createBusiness({ name, country: "AE", currency: "AED", financialYearStartMonth: 1 }, ownerId).id;
const rowOf = (id: string) => getSystemDb().select().from(businesses).where(eq(businesses.id, id)).get()!;
const addCustomer = (businessId: string, name: string) => {
  const now = new Date().toISOString();
  getBusinessDb(businessId, ownerId).sqlite.prepare("INSERT INTO customers (id, name, created_at, updated_at) VALUES (?, ?, ?, ?)").run(randomUUID(), name, now, now);
};
const customers = (businessId: string) => (getBusinessDb(businessId, ownerId).sqlite.prepare("SELECT name FROM customers ORDER BY name").all() as { name: string }[]).map((row) => row.name);

test("a restore puts the business back, keeps an open connection working, and can be undone", async () => {
  const id = newBusiness("Round Trip LLC");
  addCustomer(id, "Before");
  const { attachments } = getBusinessPaths(rowOf(id).directoryKey);
  mkdirSync(attachments, { recursive: true });
  writeFileSync(path.join(attachments, "kept.txt"), "kept");
  // The restored copy is brought up to date: an order that waited for an approval in an older one comes back as a draft.
  const orderId = savePurchaseOrder(id, ownerId, {
    supplierId: createSupplier(id, ownerId, { name: "Supplier" } as never), date: "2026-03-10", lines: [{ description: "Work", quantity: "1", unitPrice: "100", taxCodeId: "tax-out-of-scope" }],
  } as never, "draft");
  const older = getBusinessDb(id, ownerId).sqlite;
  older.prepare("UPDATE purchase_orders SET status = 'pending_approval' WHERE id = ?").run(orderId);
  older.exec("DELETE FROM schema_migrations WHERE version >= 104");
  const point = await createRestorePoint(id, ownerId);
  addCustomer(id, "Wrong entry");
  rmSync(path.join(attachments, "kept.txt"));
  const open = getBusinessDb(id, ownerId).sqlite;

  const { undoPointId } = await restoreBusinessToPoint(id, ownerId, point);
  assert.deepEqual(customers(id), ["Before"]);
  assert.equal((open.prepare("SELECT count(*) AS n FROM customers").get() as { n: number }).n, 1, "a connection opened before the restore sees the restored data");
  assert.equal(open.prepare("SELECT status FROM purchase_orders WHERE id = ?").pluck().get(orderId), "draft");
  assert.equal(readFileSync(path.join(attachments, "kept.txt"), "utf8"), "kept", "a lost attachment comes back");
  assert.equal(rowOf(id).maintenanceReason, null);
  addCustomer(id, "After restore");
  assert.deepEqual(customers(id), ["After restore", "Before"], "the restored business can be written to");

  await restoreBusinessToPoint(id, ownerId, undoPointId);
  assert.deepEqual(customers(id), ["Before", "Wrong entry"]);
  assert.doesNotThrow(() => checkDatabases({ deep: true }));
});

test("only administrators, people given the permission and the platform admin can use restore points", async () => {
  const id = newBusiness("Who May LLC");
  const point = await createRestorePoint(id, ownerId);
  const member = addUser();
  const setCapabilities = (settings: string[]) => getSystemDb().update(memberships).set({ modulesJson: JSON.stringify({ settings }) }).where(eq(memberships.userId, member)).run();
  getSystemDb().insert(memberships).values({ id: randomUUID(), businessId: id, userId: member, role: "standard", modulesJson: JSON.stringify(["settings"]), createdAt: new Date().toISOString() }).run();

  assert.throws(() => listRestorePoints(id, member), /PERMISSION_DENIED/);
  await assert.rejects(restoreBusinessToPoint(id, member, point), /PERMISSION_DENIED/);
  await assert.rejects(downloadRestorePoint(id, member, point), /PERMISSION_DENIED/);
  assert.throws(() => deleteRestorePoint(id, member, point), /PERMISSION_DENIED/);
  setCapabilities(["view", "backup"]);
  assert.equal(listRestorePoints(id, member).length, 1);
  await restoreBusinessToPoint(id, member, point);
  assert.ok(listRestorePoints(id, platformAdminId).length >= 2);
  assert.throws(() => listRestorePoints(id, addUser()), /PERMISSION_DENIED/, "a stranger");
});

test("a restore point of another business is refused", async () => {
  const [one, two] = [newBusiness("One LLC"), newBusiness("Two LLC")];
  const point = await createRestorePoint(one, ownerId);
  await assert.rejects(restoreBusinessToPoint(two, ownerId, point), /no longer exists/);
  assert.throws(() => deleteRestorePoint(two, ownerId, point), /no longer exists/);
  await assert.rejects(downloadRestorePoint(two, ownerId, point), /no longer exists/);
});

test("a read-only account can look and download, but not restore", async () => {
  const id = newBusiness("Read Only LLC");
  const point = await createRestorePoint(id, ownerId);
  getSystemDb().update(users).set({ accountStatus: "read_only" }).where(eq(users.id, ownerId)).run();
  try {
    assert.equal(listRestorePoints(id, ownerId).length, 1);
    const { stream, filename } = await downloadRestorePoint(id, ownerId, point);
    assert.match(filename, /-\d{4}-\d{2}-\d{2}\.erpbackup$/);
    const reader = stream.getReader();
    let bytes = 0;
    for (let chunk = await reader.read(); !chunk.done; chunk = await reader.read()) bytes += chunk.value.byteLength;
    assert.ok(bytes > 10_000);
    await assert.rejects(restoreBusinessToPoint(id, ownerId, point), /read.only/i);
    await assert.rejects(createRestorePoint(id, ownerId), /read.only/i);
  } finally {
    getSystemDb().update(users).set({ accountStatus: "active" }).where(eq(users.id, ownerId)).run();
  }
});

test("a restore is refused once an e-invoice went to a real provider, and changes nothing", async () => {
  const id = newBusiness("Sent LLC");
  const point = await createRestorePoint(id, ownerId);
  addCustomer(id, "Later");
  const { sqlite } = getBusinessDb(id, ownerId);
  sqlite.pragma("foreign_keys = OFF");
  const addSent = (environment: string) => {
    const columns = (sqlite.prepare("PRAGMA table_info(einvoice_documents)").all() as { name: string; type: string; notnull: number; dflt_value: string | null }[]).filter((column) => column.notnull && column.dflt_value === null);
    const values: Record<string, unknown> = Object.fromEntries(columns.map((column) => [column.name, /INT/i.test(column.type) ? 0 : new Date().toISOString()]));
    Object.assign(values, { id: randomUUID(), status: "Submitted", environment, document_type: "sales_invoice", source_id: randomUUID(), direction: "outbound" });
    const known = new Set((sqlite.prepare("PRAGMA table_info(einvoice_documents)").all() as { name: string }[]).map((column) => column.name));
    const keys = Object.keys(values).filter((key) => known.has(key));
    sqlite.pragma("ignore_check_constraints = ON");
    sqlite.prepare(`INSERT INTO einvoice_documents (${keys.join(", ")}) VALUES (${keys.map(() => "?").join(", ")})`).run(...keys.map((key) => values[key]));
    sqlite.pragma("ignore_check_constraints = OFF");
  };
  // Refused by the provider itself: it never went out, so it does not count.
  addSent("production");
  sqlite.prepare("UPDATE einvoice_documents SET status = 'Rejected', rejection_stage = 'provider'").run();
  await restoreBusinessToPoint(id, ownerId, point);
  addCustomer(id, "Later");
  sqlite.pragma("foreign_keys = OFF");
  addSent("production");
  // Failed after an attempt: it may have arrived.
  const documentId = (sqlite.prepare("SELECT id FROM einvoice_documents").get() as { id: string }).id;
  sqlite.prepare("UPDATE einvoice_documents SET status = 'Failed', rejection_stage = NULL").run();
  const submission = (sqlite.prepare("PRAGMA table_info(einvoice_submissions)").all() as { name: string; type: string; notnull: number; dflt_value: string | null }[]).filter((column) => column.notnull && column.dflt_value === null);
  sqlite.pragma("ignore_check_constraints = ON");
  sqlite.prepare(`INSERT INTO einvoice_submissions (${submission.map((column) => column.name).join(", ")}) VALUES (${submission.map(() => "?").join(", ")})`).run(...submission.map((column) => (column.name === "document_id" ? documentId : /INT/i.test(column.type) ? 1 : column.name === "provider_environment" ? "production" : column.name === "id" ? randomUUID() : new Date().toISOString())));
  sqlite.pragma("ignore_check_constraints = OFF");
  await assert.rejects(restoreBusinessToPoint(id, ownerId, point), /1 e-invoice was sent/);
  sqlite.prepare("UPDATE einvoice_documents SET status = 'Submitted'").run();
  await assert.rejects(restoreBusinessToPoint(id, ownerId, point), /1 e-invoice was sent after this backup/);
  assert.deepEqual(customers(id), ["Later"]);
  assert.equal(rowOf(id).maintenanceReason, null);
  sqlite.prepare("UPDATE einvoice_documents SET environment = 'mock'").run();
  await restoreBusinessToPoint(id, ownerId, point);
  assert.deepEqual(customers(id), []);
});

test("a damaged restore point is refused and the business stays as it is", async () => {
  const id = newBusiness("Bad Point LLC");
  const point = await createRestorePoint(id, ownerId);
  addCustomer(id, "Still here");
  writeFileSync(path.join(RESTORE_POINTS_DIRECTORY, rowOf(id).directoryKey, point, "business.sqlite"), "not a database");
  await assert.rejects(restoreBusinessToPoint(id, ownerId, point));
  assert.deepEqual(customers(id), ["Still here"]);
  assert.equal(rowOf(id).maintenanceReason, null);
});

test("a damaged business is closed on its own and can be restored; the others keep working", async () => {
  const [healthy, broken] = [newBusiness("Healthy LLC"), newBusiness("Broken LLC")];
  addCustomer(broken, "Saved");
  const point = await createRestorePoint(broken, ownerId);
  const { directoryKey } = rowOf(broken);
  const { database } = getBusinessPaths(directoryKey);
  closeBusinessConnection(directoryKey);
  for (const suffix of ["-wal", "-shm"]) rmSync(`${database}${suffix}`, { force: true });
  writeFileSync(database, Buffer.alloc(8192, 7));

  assert.deepEqual(migrateDatabases().damaged, [broken]);
  assert.equal(rowOf(broken).maintenanceReason, DAMAGED);
  assert.throws(() => getBusinessDb(broken, ownerId), /BUSINESS_MAINTENANCE/);
  assert.throws(() => getBusinessDb(broken, platformAdminId), /BUSINESS_MAINTENANCE/);
  assert.deepEqual(customers(healthy), []);
  assert.doesNotThrow(() => checkDatabases({ deep: false }));

  await restoreBusinessToPoint(broken, platformAdminId, point);
  assert.equal(rowOf(broken).maintenanceReason, null);
  assert.deepEqual(customers(broken), ["Saved"]);
  assert.deepEqual(migrateDatabases().damaged, []);
  const sqlite = new Database(database, { readonly: true });
  assert.equal(sqlite.pragma("integrity_check", { simple: true }), "ok");
  sqlite.close();
});

test("a missing data file closes the business too, and a restore brings it back", async () => {
  const id = newBusiness("Missing LLC");
  addCustomer(id, "Saved");
  const point = await createRestorePoint(id, ownerId);
  const { directoryKey } = rowOf(id);
  closeBusinessConnection(directoryKey);
  for (const suffix of ["", "-wal", "-shm"]) rmSync(`${getBusinessPaths(directoryKey).database}${suffix}`, { force: true });
  assert.deepEqual(migrateDatabases().damaged, [id]);
  await restoreBusinessToPoint(id, ownerId, point);
  assert.deepEqual(customers(id), ["Saved"]);
});

test("daily points are made once a day, only after a change, and old ones go", async () => {
  const id = newBusiness("Daily LLC");
  const daily = () => getSystemDb().select().from(businessRestorePoints).where(eq(businessRestorePoints.businessId, id)).all().filter((row) => row.kind === "daily");
  // A file written in the same millisecond counts as changed after the point: rather one too many.
  await new Promise((resolve) => setTimeout(resolve, 5));
  await makeDailyRestorePoints();
  assert.equal(daily().length, 1);
  await makeDailyRestorePoints();
  assert.equal(daily().length, 1, "not again the same day");
  const tomorrow = new Date(Date.now() + 25 * 3_600_000);
  await makeDailyRestorePoints(tomorrow);
  assert.equal(daily().length, 1, "nothing changed since");
  addCustomer(id, "Change");
  await makeDailyRestorePoints(tomorrow);
  assert.equal(daily().length, 2);

  // 200 days of daily points: 7 days, 4 weeks and 3 months remain.
  const points = Array.from({ length: 200 }, (_, index) => ({ id: String(index), createdAt: new Date(Date.UTC(2026, 11, 23, 3) - index * 86_400_000).toISOString() }));
  const kept = dailyPointsToKeep(points);
  for (let day = 0; day < 7; day += 1) assert.ok(kept.has(String(day)));
  assert.ok(kept.size >= 9 && kept.size <= 14, `${kept.size} kept`);
  assert.deepEqual(dailyPointsToKeep([]), new Set());
});

test("deleting a restore point removes its files", async () => {
  const id = newBusiness("Delete LLC");
  const point = await createRestorePoint(id, ownerId);
  const directory = path.join(RESTORE_POINTS_DIRECTORY, rowOf(id).directoryKey, point);
  assert.ok(existsSync(directory));
  deleteRestorePoint(id, ownerId, point);
  assert.ok(!existsSync(directory));
  assert.deepEqual(listRestorePoints(id, ownerId), []);
});

const undoPoints = (businessId: string) => getSystemDb().select().from(businessRestorePoints).where(eq(businessRestorePoints.businessId, businessId)).all().filter((row) => row.kind === "before_restore").sort((a, b) => a.createdAt.localeCompare(b.createdAt));

test("the oldest of five undo points can be restored, and a restore that fails never pushes one out", async () => {
  const id = newBusiness("Undo LLC");
  const point = await createRestorePoint(id, ownerId);
  for (const name of ["One", "Two", "Three", "Four", "Five"]) {
    addCustomer(id, name);
    await restoreBusinessToPoint(id, ownerId, point);
  }
  const before = undoPoints(id);
  assert.equal(before.length, 5);
  const bad = await createRestorePoint(id, ownerId);
  writeFileSync(path.join(RESTORE_POINTS_DIRECTORY, rowOf(id).directoryKey, bad, "business.sqlite"), "not a database");
  for (let attempt = 0; attempt < 2; attempt += 1) await assert.rejects(restoreBusinessToPoint(id, ownerId, bad));
  assert.deepEqual(undoPoints(id).map((row) => row.id), before.map((row) => row.id));
  await restoreBusinessToPoint(id, ownerId, before[0]!.id);
  assert.deepEqual(customers(id), ["One"]);
  assert.ok(existsSync(path.join(RESTORE_POINTS_DIRECTORY, rowOf(id).directoryKey, before[0]!.id, "business.sqlite")), "the point it came from is kept");
});

test("a server that stopped during a restore opens the business again at startup", async () => {
  const id = newBusiness("Interrupted LLC");
  const point = await createRestorePoint(id, ownerId);
  getSystemDb().update(businesses).set({ maintenanceReason: "This business is being restored. It opens again in a moment." }).where(eq(businesses.id, id)).run();
  await assert.rejects(restoreBusinessToPoint(id, ownerId, point), /already being restored/);
  finishInterruptedRestores();
  assert.equal(rowOf(id).maintenanceReason, null);
  assert.deepEqual(customers(id), []);
});

test("an empty data file counts as damaged; an index that lost its match is repaired in place", () => {
  const [empty, index] = [newBusiness("Empty File LLC"), newBusiness("Index LLC")];
  addCustomer(index, "Kept");
  const file = (id: string) => getBusinessPaths(rowOf(id).directoryKey).database;
  for (const id of [empty, index]) closeBusinessConnection(rowOf(id).directoryKey);
  for (const suffix of ["-wal", "-shm"]) rmSync(`${file(empty)}${suffix}`, { force: true });
  writeFileSync(file(empty), "");
  // Drop an index's entries behind SQLite's back: the table is right, the index is not.
  const sqlite = new Database(file(index));
  sqlite.unsafeMode(true);
  sqlite.pragma("writable_schema = ON");
  const { name } = (sqlite.prepare("SELECT name, tbl_name FROM sqlite_master WHERE type = 'index' AND sql IS NOT NULL").all() as { name: string; tbl_name: string }[])
    .find((entry) => (sqlite.prepare(`SELECT count(*) AS n FROM "${entry.tbl_name}"`).get() as { n: number }).n > 0 && !/ WHERE /i.test((sqlite.prepare("SELECT sql FROM sqlite_master WHERE name = ?").get(entry.name) as { sql: string }).sql))!;
  const sql = (sqlite.prepare("SELECT sql FROM sqlite_master WHERE name = ?").get(name) as { sql: string }).sql;
  sqlite.prepare("UPDATE sqlite_master SET sql = ? WHERE name = ?").run(`${sql} WHERE 0`, name);
  sqlite.close();
  // Rebuilt empty, then declared full again.
  const second = new Database(file(index));
  second.unsafeMode(true);
  second.exec(`REINDEX "${name}"`);
  second.pragma("writable_schema = ON");
  second.prepare("UPDATE sqlite_master SET sql = ? WHERE name = ?").run(sql, name);
  second.close();
  const broken = new Database(file(index));
  assert.notEqual(broken.pragma("integrity_check(1)", { simple: true }), "ok", "the test did break the index");
  broken.close();

  const { damaged } = migrateDatabases();
  assert.ok(damaged.includes(empty), "an empty file is not a new business");
  assert.ok(!damaged.includes(index));
  assert.equal(rowOf(empty).maintenanceReason, DAMAGED);
  assert.deepEqual(customers(index), ["Kept"]);
});

test("nobody on the team reaches the backups of a business whose owner is suspended", async () => {
  const id = newBusiness("Owner Suspended LLC");
  const point = await createRestorePoint(id, ownerId);
  const administrator = addUser();
  getSystemDb().insert(memberships).values({ id: randomUUID(), businessId: id, userId: administrator, role: "administrator", modulesJson: "[]", createdAt: new Date().toISOString() }).run();
  assert.equal(listRestorePoints(id, administrator).length, 1);
  getSystemDb().update(users).set({ status: "suspended" }).where(eq(users.id, ownerId)).run();
  try {
    assert.throws(() => listRestorePoints(id, administrator), /suspended/);
    await assert.rejects(downloadRestorePoint(id, administrator, point), /suspended/);
    assert.equal(listRestorePoints(id, platformAdminId).length, 1);
  } finally {
    getSystemDb().update(users).set({ status: "active" }).where(eq(users.id, ownerId)).run();
  }
});
