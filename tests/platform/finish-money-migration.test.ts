import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";

// v100, money and bank, on a business of v99: no figure moves, a completed
// reconciliation keeps its lines, currencies that documents set stay, and
// posted payslips get the joining date that is known.

const { seedDemoData } = await import("../../src/core/db/seed");
const { getBusinessDb } = await import("../../src/core/db/business");
const { finishMoney, migrateBusinessDatabase, OWNER_MONEY_ACCOUNT_ID } = await import("../../src/core/db/business-migrations");
const { BUSINESS_BASELINE_SQL } = await import("../../src/core/db/business-baseline.generated");

const seeded = await seedDemoData();
const { sqlite } = getBusinessDb(seeded.business.id, seeded.admin.id);
const all = (sql: string) => sqlite.prepare(sql).all();

/** What v100 adds, taken away again. */
function downgrade() {
  sqlite.pragma("foreign_keys = OFF");
  sqlite.exec(`
    DELETE FROM schema_migrations WHERE version >= 100;
    DELETE FROM bank_accounts WHERE is_owner = 1;
    ALTER TABLE bank_accounts DROP COLUMN is_owner;
    ALTER TABLE bank_transactions DROP COLUMN contact_trn;
    ALTER TABLE payslips DROP COLUMN joining_date;
    DROP TABLE bank_reconciliation_items;
    CREATE TABLE "bank_reconciliation_items" ("id" TEXT PRIMARY KEY NOT NULL, "reconciliation_id" TEXT NOT NULL REFERENCES bank_reconciliations(id) ON DELETE CASCADE,
      "statement_line_id" TEXT NOT NULL REFERENCES bank_statement_lines(id), "journal_entry_id" TEXT NOT NULL REFERENCES journal_entries(id), "created_at" TEXT NOT NULL);
    CREATE TRIGGER sales_invoices_party_currency_insert AFTER INSERT ON sales_invoices BEGIN UPDATE customers SET default_currency_code = NEW.currency_code WHERE id = NEW.customer_id; END;
  `);
  for (const table of ["receipts", "supplier_payments"]) for (const column of ["closed_minor", "base_closed_minor", "closed_as", "closed_account_id", "closed_document_id"]) sqlite.exec(`ALTER TABLE ${table} DROP COLUMN ${column}`);
  sqlite.pragma("foreign_keys = ON");
}

test("v100 changes no figure and keeps what it can't know better", () => {
  downgrade();
  const bank = sqlite.prepare("SELECT id FROM bank_accounts LIMIT 1").pluck().get() as string;
  const [entry] = sqlite.prepare("SELECT id FROM journal_entries LIMIT 1").pluck().all() as string[];
  const [reconciliation, item] = [randomUUID(), randomUUID()];
  sqlite.prepare("INSERT INTO bank_statement_imports VALUES ('an import', ?, 'x.csv', 1, 1, 0, '{}', 'completed', 'u', 'x')").run(bank);
  sqlite.prepare("INSERT INTO bank_statement_lines (id, import_id, bank_account_id, transaction_date, description, amount_minor, fingerprint, created_at) VALUES ('a line', 'an import', ?, '2026-01-31', 'x', 100, 'x', 'x')").run(bank);
  sqlite.prepare("INSERT INTO bank_reconciliations (id, bank_account_id, statement_date, statement_ending_balance_minor, status, created_by, created_at, updated_at, completed_at) VALUES (?, ?, '2026-01-31', 100, 'completed', 'u', 'x', 'x', 'x')").run(reconciliation, bank);
  sqlite.prepare("INSERT INTO bank_reconciliation_items VALUES (?, ?, 'a line', ?, 'x')").run(item, reconciliation, entry);
  const party = sqlite.prepare("SELECT id FROM customers LIMIT 1").pluck().get() as string;
  sqlite.prepare("UPDATE customers SET default_currency_code = 'USD' WHERE id = ?").run(party);
  const figures = () => JSON.stringify([
    all("SELECT account_id, SUM(debit_minor), SUM(credit_minor) FROM journal_lines GROUP BY 1 ORDER BY 1"),
    all("SELECT id, amount_minor, base_amount_minor, released_carrying_amount_minor, realized_fx_amount_minor, exchange_rate_to_base FROM receipts ORDER BY id"),
    all("SELECT id, amount_minor, base_amount_minor FROM supplier_payments ORDER BY id"),
    all("SELECT id, default_currency_code FROM customers ORDER BY id"), all("SELECT id, reconciliation_id, statement_line_id, journal_entry_id, created_at FROM bank_reconciliation_items"),
  ]);
  const before = figures();

  migrateBusinessDatabase(sqlite, seeded.business.id);
  assert.equal(sqlite.prepare("SELECT name FROM schema_migrations WHERE version = 100").pluck().get(), "finish_money");
  sqlite.transaction(() => finishMoney(sqlite))();
  assert.equal(figures(), before);
  assert.equal(sqlite.prepare("SELECT COUNT(*) FROM sqlite_master WHERE name GLOB '*_party_currency_*'").pluck().get(), 0);
  assert.deepEqual(all("SELECT id, is_owner, currency_code FROM bank_accounts WHERE is_owner = 1"), [{ id: OWNER_MONEY_ACCOUNT_ID, is_owner: 1, currency_code: "AED" }]);
  assert.equal(sqlite.prepare("SELECT COUNT(*) FROM payslips p INNER JOIN employees e ON e.id = p.employee_id WHERE p.document_status = 'posted' AND p.joining_date IS NOT e.joining_date").pluck().get(), 0);
  sqlite.prepare("INSERT INTO bank_reconciliation_items VALUES (?, ?, NULL, ?, 'x')").run(randomUUID(), reconciliation, entry);
  assert.throws(() => sqlite.prepare("INSERT INTO bank_reconciliation_items VALUES (?, ?, NULL, ?, 'x')").run(randomUUID(), reconciliation, entry), /UNIQUE/);

  const receipt = sqlite.prepare("SELECT id FROM receipts WHERE document_status = 'posted' LIMIT 1").pluck().get() as string;
  assert.throws(() => sqlite.prepare("UPDATE receipts SET currency_code = 'EUR' WHERE id = ?").run(receipt), /immutable/);
  sqlite.prepare("UPDATE receipts SET exchange_rate_to_base = exchange_rate_to_base WHERE id = ?").run(receipt);
});

test("a migrated business has the columns a new one has", () => {
  for (const table of ["receipts", "supplier_payments", "bank_transactions", "bank_accounts", "payslips", "bank_reconciliation_items"]) {
    for (const { name } of sqlite.pragma(`table_info(${table})`) as { name: string }[]) assert.ok(BUSINESS_BASELINE_SQL.includes(name), `${table}.${name}`);
  }
});
