import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { asOldDraft } from "../support/draft-money";

Object.assign(process.env, {
  ERP_DATA_DIR: mkdtempSync(path.join(tmpdir(), "modern-erp-cross-module-")),
  BETTER_AUTH_SECRET: "cross-module-quality-test-secret",
  NODE_ENV: "test",
});

const { seedDemoData } = await import("../../src/core/db/seed");
const { getBusinessDb } = await import("../../src/core/db/business");
const { createSupplier } = await import("../../src/modules/suppliers/supplier-service");
const { createCustomer } = await import("../../src/modules/customers/customer-service");
const { savePurchaseInvoice, batchVoidPurchaseInvoices, getPurchaseInvoice } = await import("../../src/modules/purchase-invoices/purchase-invoice-service");
const { saveDebitNote } = await import("../../src/modules/debit-notes/debit-note-service");
const { createInvoice } = await import("../../src/modules/sales-invoices/invoice-service");
const { createReceipt, postDraftReceipt } = await import("../../src/modules/receipts/receipt-service");
const { saveSalesQuote } = await import("../../src/modules/sales-quotes/quote-service");
const { getAccountingSettings, updateInvoiceNumbering } = await import("../../src/modules/accounting/services/accounting-settings-service");
const { buildDocumentTemplateData } = await import("../../src/modules/document-templates/document-data-extractor");

test("Phase 0 quality changes applied across modules", async (t) => {
  const seeded = await seedDemoData();
  const businessId = seeded.business.id;
  const adminId = seeded.admin.id;
  const { sqlite } = getBusinessDb(businessId, adminId);
  const settings = getAccountingSettings(businessId, adminId);
  const expense = settings.defaultPurchaseExpenseAccountId;
  const vatIn = (sqlite.prepare("SELECT id FROM tax_codes WHERE vat_category = 'standard' AND rate_basis_points = 500 AND direction IN ('purchases', 'both') LIMIT 1").get() as { id: string }).id;
  const vatOut = (sqlite.prepare("SELECT id FROM tax_codes WHERE vat_category = 'standard' AND rate_basis_points = 500 AND direction IN ('sales', 'both') LIMIT 1").get() as { id: string }).id;
  const supplierId = createSupplier(businessId, adminId, { name: "Cross Module Supplier LLC", trn: "100765432100003", countryCode: "AE" });
  const customerId = createCustomer(businessId, adminId, { name: "Cross Module Customer LLC", trn: "100765432199003", countryCode: "AE" });
  let billSeq = 0;
  const bill = (unitPrice: string) => ({
    supplierId, supplierInvoiceNumber: `SUP-CM-${++billSeq}`, invoiceDate: "2026-11-15", dueDate: "2026-12-15", currencyCode: "AED", exchangeRateToBase: "1", amountsIncludeTax: false,
    lines: [{ description: "Materials", quantity: "1", unitPrice, expenseAccountId: expense, taxCodeId: vatIn }],
  }) as never;
  const row = (table: string, column: string, id: string) => sqlite.prepare(`SELECT ${column} AS number, draft_number FROM ${table} WHERE id = ?`).get(id) as { number: string; draft_number: string | null };

  await t.test("purchase invoices: draft reference until posting; no gap from deleted drafts", () => {
    const before = getAccountingSettings(businessId, adminId).purchaseInvoiceNextNumber;
    const draft = savePurchaseInvoice(businessId, adminId, bill("100.00"), "draft");
    assert.match(row("purchase_invoices", "internal_number", draft).number, /^DRAFT-PI-\d+$/);
    savePurchaseInvoice(businessId, adminId, bill("100.00"), "post", draft);
    const posted = row("purchase_invoices", "internal_number", draft);
    const s = getAccountingSettings(businessId, adminId);
    assert.equal(posted.number, `${s.purchaseInvoicePrefix}${String(before).padStart(s.purchaseInvoicePadding, "0")}`);
    assert.match(String(posted.draft_number), /^DRAFT-PI-/);
    const journal = sqlite.prepare("SELECT description FROM journal_entries WHERE source_type = 'purchase_invoice' AND source_id = ?").get(draft) as { description: string };
    assert.match(journal.description, new RegExp(posted.number));
  });

  await t.test("purchase batch void never deletes drafts", () => {
    const draft = savePurchaseInvoice(businessId, adminId, bill("10.00"), "draft");
    const result = batchVoidPurchaseInvoices(businessId, adminId, [draft]);
    assert.equal(result.failedCount, 1);
    assert.equal(getPurchaseInvoice(businessId, adminId, draft)?.invoice.documentStatus, "draft");
  });

  await t.test("debit notes: draft reference, then an amendment overwrites its entry", () => {
    const billId = savePurchaseInvoice(businessId, adminId, bill("500.00"), "post");
    const input = (unitPrice: string) => ({
      supplierId, purchaseInvoiceId: billId, date: "2026-11-16", currencyCode: "AED", exchangeRateToBase: "1", amountsIncludeTax: false,
      lines: [{ description: "Return", quantity: "1", unitPrice, expenseAccountId: expense, taxCodeId: vatIn }],
    }) as never;
    const noteId = saveDebitNote(businessId, adminId, input("100.00"), "draft");
    assert.match(row("debit_notes", "debit_note_number", noteId).number, /^DRAFT-DN-\d+$/);
    saveDebitNote(businessId, adminId, input("100.00"), "post", noteId);
    assert.doesNotMatch(row("debit_notes", "debit_note_number", noteId).number, /^DRAFT-/);
    const original = sqlite.prepare("SELECT id FROM journal_entries WHERE source_type = 'debit_note' AND source_id = ?").get(noteId) as { id: string };
    saveDebitNote(businessId, adminId, input("120.00"), "post", noteId);
    const types = (sqlite.prepare("SELECT id, source_type FROM journal_entries WHERE source_id IN (?, ?)").all(noteId, `${noteId}:1`) as { id: string; source_type: string }[]);
    assert.deepEqual(types.map((j) => j.source_type).sort(), ["debit_note"]);
    assert.equal(types[0].id, original.id);
    const vat = sqlite.prepare("SELECT COALESCE(SUM(vat_amount_minor), 0) AS v FROM tax_entries WHERE source_id IN (?, ?)").get(noteId, `${noteId}:1`) as { v: number };
    assert.equal(vat.v, -600);
  });

  await t.test("a draft receipt of an older business carries a draft reference; posting assigns the number", () => {
    const invoiceId = createInvoice(businessId, adminId, {
      customerId, invoiceDate: "2026-11-15", dueDate: "2026-12-15", currencyCode: "AED", exchangeRateToBase: "1", amountsIncludeTax: false,
      lines: [{ description: "Service", quantity: "1", unitPrice: "100.00", salesAccountId: settings.defaultSalesAccountId, taxCodeId: vatOut }],
    } as never, "post");
    const created = createReceipt(businessId, adminId, { customerId, invoiceId, date: "2026-11-16", bankAccountId: settings.defaultBankAccountId, amount: "105.00", reference: "CM-RCPT" } as never);
    asOldDraft(sqlite, "receipts", created.id);
    assert.match(row("receipts", "receipt_number", created.id).number, /^DRAFT-RCT-\d+$/);
    postDraftReceipt(businessId, adminId, created.id);
    const posted = row("receipts", "receipt_number", created.id);
    assert.doesNotMatch(posted.number, /^DRAFT-/);
    assert.match(String(posted.draft_number), /^DRAFT-RCT-/);
    const journal = sqlite.prepare("SELECT description FROM journal_entries WHERE source_type = 'receipt' AND source_id = ?").get(created.id) as { description: string } | undefined;
    assert.ok(journal);
  });

  await t.test("fiscal counters of all posting-numbered documents cannot go backwards", () => {
    const s = getAccountingSettings(businessId, adminId);
    const base = { ...s, prefix: s.invoicePrefix, nextNumber: s.invoiceNextNumber, padding: s.invoicePadding } as Record<string, unknown>;
    assert.throws(() => updateInvoiceNumbering(businessId, adminId, { ...base, purchaseInvoiceNextNumber: 1 } as never), /next purchase invoice number must be above/);
    assert.throws(() => updateInvoiceNumbering(businessId, adminId, { ...base, debitNotePrefix: "Draft-DN-" } as never), /is kept for drafts/);
  });

  await t.test("every document line stores its unit; PDFs show it", () => {
    const item = sqlite.prepare("SELECT i.id, u.code FROM inventory_items i JOIN units_of_measure u ON u.id = i.unit_id LIMIT 1").get() as { id: string; code: string };
    const quoteId = saveSalesQuote(businessId, adminId, {
      customerId, date: "2026-11-15", currencyCode: "AED", exchangeRateToBase: "1", amountsIncludeTax: false,
      lines: [
        { itemId: item.id, description: "Item line", quantity: "2", unitPrice: "10.00", salesAccountId: settings.defaultSalesAccountId, taxCodeId: vatOut },
        { description: "Free text", quantity: "1", unitPrice: "5.00", salesAccountId: settings.defaultSalesAccountId, taxCodeId: vatOut },
      ],
    } as never, "draft");
    const units = (sqlite.prepare("SELECT u.code FROM sales_quote_lines l JOIN units_of_measure u ON u.id = l.unit_id WHERE l.quote_id = ? ORDER BY l.position").all(quoteId) as { code: string }[]).map((r) => r.code);
    assert.deepEqual(units, [item.code, "ea"]);
    const billId = savePurchaseInvoice(businessId, adminId, bill("10.00"), "draft");
    assert.equal((sqlite.prepare("SELECT u.code FROM purchase_invoice_lines l JOIN units_of_measure u ON u.id = l.unit_id WHERE l.purchase_invoice_id = ?").get(billId) as { code: string }).code, "ea");
    const pdf = buildDocumentTemplateData(businessId, adminId, "Test", "AED", "sales-quote", quoteId);
    assert.deepEqual(pdf.data.lines.map((line) => line.unit), [item.code, "ea"]);
  });
});
