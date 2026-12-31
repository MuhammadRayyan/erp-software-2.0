import assert from "node:assert/strict";
import test from "node:test";

// v101: a purchase invoice can have a date on the paper beside the one it is booked on. Older ones have one date.

const { seedDemoData } = await import("../../src/core/db/seed");
const { getBusinessDb } = await import("../../src/core/db/business");
const { migrateBusinessDatabase } = await import("../../src/core/db/business-migrations");

test("v101 adds the date on the paper and changes no figure", async () => {
  const seeded = await seedDemoData();
  const { sqlite } = getBusinessDb(seeded.business.id, seeded.admin.id);
  const bills = () => sqlite.prepare("SELECT id, invoice_date, tax_date, due_date, total_minor FROM purchase_invoices ORDER BY id").all();
  const ledger = () => sqlite.prepare("SELECT account_id, SUM(debit_minor) AS debit, SUM(credit_minor) AS credit FROM journal_lines GROUP BY 1 ORDER BY 1").all();
  sqlite.exec("DELETE FROM schema_migrations WHERE version >= 101; ALTER TABLE purchase_invoices DROP COLUMN supplier_invoice_date;");
  const before = [bills(), ledger()];
  migrateBusinessDatabase(sqlite, "test");
  assert.equal(sqlite.prepare("SELECT name FROM schema_migrations WHERE version = 101").pluck().get(), "purchase_invoice_supplier_date");
  assert.deepEqual([bills(), ledger()], before);
  assert.equal(sqlite.prepare("SELECT COUNT(*) FROM purchase_invoices WHERE supplier_invoice_date IS NOT NULL").pluck().get(), 0);
});
