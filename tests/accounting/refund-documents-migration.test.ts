import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";

// Business schema v95 (refund_documents_and_bill_reissue): every refund made
// before gets one line with the receipt, payment or note it paid back; its
// journal, the ageing and what is left of each credit stay as they were, and
// the numbers go on after the last one used.
Object.assign(process.env, {
  ERP_DATA_DIR: mkdtempSync(path.join(tmpdir(), "modern-erp-refund-documents-")),
  BETTER_AUTH_SECRET: "refund-documents-migration-test-secret",
  NODE_ENV: "test",
});

const { seedDemoData } = await import("../../src/core/db/seed");
const { getBusinessDb } = await import("../../src/core/db/business");
const { migrateBusinessDatabase, migrateRefundDocuments } = await import("../../src/core/db/business-migrations");
const { getTrialBalance } = await import("../../src/modules/reports/report-service");
const { getReceivablesAging, getPayablesAging } = await import("../../src/modules/reports/aging-service");
const { createCustomer } = await import("../../src/modules/customers/customer-service");
const { createSupplier } = await import("../../src/modules/suppliers/supplier-service");
const { createReceipt } = await import("../../src/modules/receipts/receipt-service");
const { createSupplierPayment } = await import("../../src/modules/supplier-payments/supplier-payment-service");
const credit = await import("../../src/modules/settlement/party-credit-service");

const seeded = await seedDemoData();
const b = seeded.business.id;
const u = seeded.admin.id;
const { sqlite } = getBusinessDb(b, u);
const { bank } = sqlite.prepare("SELECT default_bank_account_id AS bank FROM business_accounting_settings WHERE id = 'default'").get() as { bank: string };
const id = (value: unknown) => (typeof value === "string" ? value : (value as { id: string }).id);
const customerId = id(createCustomer(b, u, { name: "Refund Client LLC" }));
const supplierId = id(createSupplier(b, u, { name: "Refund Supplier LLC" } as never));
const date = "2035-03-01";

/** The tables as v94 left them, with the refunds made since. */
function backToV94() {
  sqlite.pragma("foreign_keys = OFF");
  for (const [side, party, note, payment] of [["customer", "customers", "credit_note_id", "receipt_id"], ["supplier", "suppliers", "debit_note_id", "supplier_payment_id"]] as const) {
    sqlite.exec(`
      CREATE TABLE old_refunds AS SELECT r.*, l.${note}, l.${payment} FROM ${side}_refunds r INNER JOIN ${side}_refund_lines l ON l.refund_id = r.id;
      DROP TABLE ${side}_refund_lines; DROP TABLE ${side}_refunds;
      CREATE TABLE ${side}_refunds (id TEXT PRIMARY KEY NOT NULL, refund_number TEXT NOT NULL, ${side}_id TEXT NOT NULL REFERENCES ${party}(id), ${note} TEXT, ${payment} TEXT,
        date TEXT NOT NULL, bank_account_id TEXT NOT NULL, amount_minor INTEGER NOT NULL, currency_code TEXT NOT NULL, exchange_rate_to_base TEXT NOT NULL, exchange_rate_date TEXT NOT NULL,
        exchange_rate_source TEXT NOT NULL, base_amount_minor INTEGER NOT NULL, released_carrying_amount_minor INTEGER NOT NULL, realized_fx_amount_minor INTEGER NOT NULL, reference TEXT, description TEXT,
        document_status TEXT NOT NULL CHECK (document_status IN ('posted', 'void')), created_by TEXT NOT NULL, created_at TEXT NOT NULL, posted_at TEXT, voided_at TEXT,
        CHECK ((${note} IS NULL) <> (${payment} IS NULL)));
      INSERT INTO ${side}_refunds SELECT id, refund_number, ${side}_id, ${note}, ${payment}, date, bank_account_id, amount_minor, currency_code, exchange_rate_to_base, exchange_rate_date, exchange_rate_source,
        base_amount_minor, released_carrying_amount_minor, realized_fx_amount_minor, reference, description, document_status, created_by, created_at, posted_at, voided_at FROM old_refunds;
      DROP TABLE old_refunds;
      CREATE UNIQUE INDEX ${side}_refund_number_idx ON ${side}_refunds(refund_number);
      CREATE INDEX ${side}_refund_${side}_idx ON ${side}_refunds(${side}_id);`);
    for (const column of ["prefix", "next_number", "padding"]) sqlite.exec(`ALTER TABLE business_accounting_settings DROP COLUMN ${side}_refund_${column}`);
  }
  sqlite.exec("DELETE FROM schema_migrations WHERE version >= 95");
  sqlite.pragma("foreign_keys = ON");
}

const figures = () => ({
  trial: getTrialBalance(b, u),
  ar: getReceivablesAging(b, u, "2035-12-31"),
  ap: getPayablesAging(b, u, "2035-12-31"),
  customer: credit.listPartyCredits(b, u, "customer", customerId),
  supplier: credit.listPartyCredits(b, u, "supplier", supplierId),
  journals: sqlite.prepare("SELECT * FROM journal_lines ORDER BY id").all(),
});

test("refunds made before keep their figures and get a line each", () => {
  const receipt = id(createReceipt(b, u, { customerId, date, bankAccountId: bank, amount: "500.00", allocations: [] }));
  const payment = id(createSupplierPayment(b, u, { supplierId, date, bankAccountId: bank, amount: "300.00", allocations: [] } as never));
  const refund = (amount: string, sourceId: string) => ({ sourceKind: "payment" as const, sourceId, date, bankAccountId: bank, amount, reference: "", description: "" });
  credit.createCustomerRefund(b, u, refund("120.00", receipt));
  const voided = credit.createCustomerRefund(b, u, refund("80.00", receipt));
  credit.voidCustomerRefund(b, u, voided.id);
  credit.createSupplierRefund(b, u, refund("300.00", payment));
  // Refunds had series of their own then.
  for (const [table, prefix] of [["customer_refunds", "CRF-"], ["supplier_refunds", "SRF-"]]) {
    sqlite.prepare(`SELECT id FROM ${table} ORDER BY refund_number`).pluck().all().forEach((refundId, index) => sqlite.prepare(`UPDATE ${table} SET refund_number = ? WHERE id = ?`).run(`${prefix}000${index + 1}`, refundId));
  }
  sqlite.prepare("UPDATE business_accounting_settings SET customer_refund_next_number = 3, supplier_refund_next_number = 2").run();
  const before = figures();
  const rows = sqlite.prepare("SELECT id, refund_number, amount_minor, document_status FROM customer_refunds ORDER BY refund_number").all();

  backToV94();
  migrateBusinessDatabase(sqlite, "v94 copy");
  assert.deepEqual(figures(), before);
  assert.deepEqual(sqlite.prepare("SELECT id, refund_number, amount_minor, document_status FROM customer_refunds ORDER BY refund_number").all(), rows);
  assert.deepEqual(
    sqlite.prepare("SELECT r.refund_number AS number, l.receipt_id, l.credit_note_id, l.amount_minor, l.position FROM customer_refund_lines l INNER JOIN customer_refunds r ON r.id = l.refund_id ORDER BY 1").all(),
    [{ number: "CRF-0001", receipt_id: receipt, credit_note_id: null, amount_minor: 12000, position: 1 }, { number: "CRF-0002", receipt_id: receipt, credit_note_id: null, amount_minor: 8000, position: 1 }],
  );
  assert.deepEqual(sqlite.prepare("SELECT customer_refund_next_number AS c, supplier_refund_next_number AS s FROM business_accounting_settings").get(), { c: 3, s: 2 });
  assert.deepEqual(sqlite.pragma("foreign_key_check"), []);

  // Running it again changes nothing.
  migrateRefundDocuments(sqlite);
  assert.deepEqual(figures(), before);
});
