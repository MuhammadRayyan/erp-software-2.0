import assert from "node:assert/strict";
import test from "node:test";
import Database from "better-sqlite3";

const { migrateBusinessDatabase } = await import("../../src/core/db/business-migrations");
const { BUSINESS_BASELINE_VERSION } = await import("../../src/core/db/business-baseline.generated");

const TRIGGERS = ["posted_debit_note_currency_immutable", "posted_receipt_currency_immutable", "posted_supplier_payment_currency_immutable"];
const triggerNames = (db: Database.Database) =>
  (db.prepare("SELECT name FROM sqlite_master WHERE type = 'trigger' AND name IN (?, ?, ?) ORDER BY name").all(...TRIGGERS) as { name: string }[]).map((r) => r.name);

test("a new business database starts at the latest baseline with the currency guards", () => {
  const db = new Database(":memory:");
  migrateBusinessDatabase(db, "fresh");
  assert.equal((db.prepare("SELECT MAX(version) AS v FROM schema_migrations").get() as { v: number }).v, BUSINESS_BASELINE_VERSION);
  assert.deepEqual(triggerNames(db), [...TRIGGERS].sort());
  db.close();
});

test("v66 restores the currency guards a v65 database lost, and they block changing a posted receipt's currency", () => {
  const db = new Database(":memory:");
  migrateBusinessDatabase(db, "fresh");
  // Simulate production at v65: the three triggers missing, v66 not applied.
  for (const name of TRIGGERS) db.exec(`DROP TRIGGER ${name}`);
  db.prepare("DELETE FROM schema_migrations WHERE version > 65").run();
  assert.deepEqual(triggerNames(db), []);

  migrateBusinessDatabase(db, "v65 database");
  assert.deepEqual(triggerNames(db), [...TRIGGERS].sort());
  assert.equal((db.prepare("SELECT MAX(version) AS v FROM schema_migrations").get() as { v: number }).v, BUSINESS_BASELINE_VERSION);

  const sql = (db.prepare("SELECT sql FROM sqlite_master WHERE name = 'posted_receipt_currency_immutable'").get() as { sql: string }).sql;
  assert.match(sql, /ON receipts\s+WHEN OLD\.document_status = 'posted'/);
  db.close();
});
