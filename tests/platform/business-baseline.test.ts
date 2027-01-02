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
