import assert from "node:assert/strict";
import test from "node:test";
import Database from "better-sqlite3";
import { migrateBusinessDatabase } from "../../src/core/db/business-migrations";
import { findSchemaObjectDrift, referenceTriggerNames } from "../../src/core/db/schema-objects";

// Every trigger a business database must have. A migration that rebuilds a
// table drops its triggers unless it re-creates them (production lost three
// that way; v66 restored them). Removing or renaming a trigger is a deliberate
// change: update this list in the same commit.
const EXPECTED_TRIGGERS = [
  "books_openings_no_delete",
  "debit_notes_party_currency_delete",
  "debit_notes_party_currency_insert",
  "debit_notes_party_currency_update",
  "document_history_no_delete",
  "document_history_no_update",
  "document_templates_builtin_locked",
  "einvoice_document_production_accepted_final",
  "einvoice_document_submitted_immutable",
  "einvoice_document_submitted_undeletable",
  "einvoice_submission_append_only",
  "einvoice_submission_undeletable",
  "employee_advances_posted_undeletable",
  "inbound_einvoice_events_no_delete",
  "inbound_einvoice_events_no_update",
  "inbound_einvoice_line_source_immutable",
  "inbound_einvoice_no_delete",
  "inbound_einvoice_original_immutable",
  "manual_journals_posted_undeletable",
  "posted_credit_note_currency_immutable",
  "posted_debit_note_currency_immutable",
  "posted_purchase_invoice_currency_immutable",
  "posted_receipt_currency_immutable",
  "posted_sales_invoice_currency_immutable",
  "posted_supplier_payment_currency_immutable",
  "purchase_invoice_currency_exists_insert",
  "purchase_invoice_currency_exists_update",
  "purchase_invoices_party_currency_delete",
  "purchase_invoices_party_currency_insert",
  "purchase_invoices_party_currency_update",
  "purchase_order_currency_exists_insert",
  "purchase_order_currency_exists_update",
  "purchase_orders_party_currency_delete",
  "purchase_orders_party_currency_insert",
  "purchase_orders_party_currency_update",
  "purchase_quotes_party_currency_delete",
  "purchase_quotes_party_currency_insert",
  "purchase_quotes_party_currency_update",
  "receipt_currency_exists_insert",
  "receipt_currency_exists_update",
  "salary_payments_posted_undeletable",
  "sales_credit_note_currency_exists_insert",
  "sales_credit_note_currency_exists_update",
  "sales_credit_note_lines_einvoice_locked_delete",
  "sales_credit_note_lines_einvoice_locked_insert",
  "sales_credit_note_lines_einvoice_locked_update",
  "sales_credit_notes_einvoice_locked_delete",
  "sales_credit_notes_einvoice_locked_update",
  "sales_credit_notes_party_currency_delete",
  "sales_credit_notes_party_currency_insert",
  "sales_credit_notes_party_currency_update",
  "sales_invoice_currency_exists_insert",
  "sales_invoice_currency_exists_update",
  "sales_invoice_lines_einvoice_locked_delete",
  "sales_invoice_lines_einvoice_locked_insert",
  "sales_invoice_lines_einvoice_locked_update",
  "sales_invoices_einvoice_locked_delete",
  "sales_invoices_einvoice_locked_update",
  "sales_invoices_party_currency_delete",
  "sales_invoices_party_currency_insert",
  "sales_invoices_party_currency_update",
  "sales_orders_party_currency_delete",
  "sales_orders_party_currency_insert",
  "sales_orders_party_currency_update",
  "sales_quotes_party_currency_delete",
  "sales_quotes_party_currency_insert",
  "sales_quotes_party_currency_update",
  "supplier_payment_currency_exists_insert",
  "supplier_payment_currency_exists_update",
];

function freshBusiness() {
  const sqlite = new Database(":memory:");
  sqlite.pragma("foreign_keys = ON");
  migrateBusinessDatabase(sqlite, "trigger test");
  return sqlite;
}

test("a freshly migrated business database has exactly the expected triggers", () => {
  assert.deepEqual(referenceTriggerNames(), [...EXPECTED_TRIGGERS].sort());
});

test("trigger drift: none on a fresh database", () => {
  const sqlite = freshBusiness();
  try {
    assert.deepEqual(findSchemaObjectDrift(sqlite), []);
  } finally {
    sqlite.close();
  }
});

test("trigger drift: a dropped trigger is reported as missing", () => {
  const sqlite = freshBusiness();
  try {
    sqlite.exec('DROP TRIGGER "posted_receipt_currency_immutable"');
    assert.deepEqual(findSchemaObjectDrift(sqlite), ["missing trigger posted_receipt_currency_immutable"]);
  } finally {
    sqlite.close();
  }
});

test("trigger drift: a weakened trigger and an extra trigger are both reported", () => {
  const sqlite = freshBusiness();
  try {
    sqlite.exec('DROP TRIGGER "posted_sales_invoice_currency_immutable"');
    sqlite.exec(`CREATE TRIGGER "posted_sales_invoice_currency_immutable" BEFORE UPDATE ON sales_invoices WHEN 0 BEGIN SELECT 1; END`);
    sqlite.exec(`CREATE TRIGGER "rogue_rewrite" AFTER INSERT ON journal_lines BEGIN SELECT 1; END`);
    const drift = findSchemaObjectDrift(sqlite);
    assert.ok(drift.includes("trigger posted_sales_invoice_currency_immutable differs from the application schema"), drift.join("; "));
    assert.ok(drift.includes("unexpected trigger rogue_rewrite"), drift.join("; "));
  } finally {
    sqlite.close();
  }
});
