import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";

Object.assign(process.env, {
  ERP_DATA_DIR: mkdtempSync(path.join(tmpdir(), "modern-erp-sections-everywhere-")),
  BETTER_AUTH_SECRET: "e2e-secret-sections-everywhere",
  NODE_ENV: "test",
});

const { seedDemoData } = await import("../../src/core/db/seed");
const { getBusinessDb } = await import("../../src/core/db/business");
const { migrateDocumentSectionsEverywhere } = await import("../../src/core/db/business-migrations");
const { createCustomer } = await import("../../src/modules/customers/customer-service");
const { createSupplier } = await import("../../src/modules/suppliers/supplier-service");
const orders = await import("../../src/modules/sales-orders/sales-order-service");
const invoices = await import("../../src/modules/sales-invoices/invoice-service");
const bills = await import("../../src/modules/purchase-invoices/purchase-invoice-service");
const creditNotes = await import("../../src/modules/sales-credit-notes/credit-note-service");
const debitNotes = await import("../../src/modules/debit-notes/debit-note-service");
const { documentSectionsInputOf } = await import("../../src/modules/document-sections/sections");
const { plainTextToRichDoc } = await import("../../src/modules/document-sections/rich-text");

const seeded = await seedDemoData();
const businessId = seeded.business.id;
const userId = seeded.admin.id;
const { sqlite } = getBusinessDb(businessId, userId);
const vat5 = (sqlite.prepare("SELECT id FROM tax_codes WHERE rate_basis_points = 500 AND direction IN ('sales','both') AND vat_category = 'standard' AND is_active = 1 LIMIT 1").get() as { id: string }).id;
const pvat5 = (sqlite.prepare("SELECT id FROM tax_codes WHERE rate_basis_points = 500 AND direction IN ('purchases','both') AND vat_category = 'standard' AND is_active = 1 LIMIT 1").get() as { id: string }).id;
const income = (sqlite.prepare("SELECT id FROM accounts WHERE type = 'income' AND is_active = 1 LIMIT 1").get() as { id: string }).id;
const expense = (sqlite.prepare("SELECT id FROM accounts WHERE type = 'expense' AND is_active = 1 LIMIT 1").get() as { id: string }).id;
const customerId = createCustomer(businessId, userId, { name: "Sections Customer", isActive: true });
const supplierId = createSupplier(businessId, userId, { name: "Sections Supplier", isActive: true });
const today = "2026-12-04";

const terms = [{ id: "t1", sourceId: null, title: "Payment Terms", body: plainTextToRichDoc("50% advance\n50% on delivery") }];
const table = { id: "s1", kind: "table", placement: "above", title: "Scope", columns: [{ id: "c1", name: "Item", width: null }], rows: [{ id: "r1", cells: ["Survey"] }], numberRows: false, totalRow: false };
const header = (name: string, id: string) => sqlite.prepare(`SELECT * FROM ${name} WHERE id = ?`).get(id) as Record<string, any>;
const salesLine = { description: "Work", quantity: "1", unitPrice: "100", salesAccountId: income, taxCodeId: vat5, discountType: "none", discountValue: "" };

test("orders and invoices keep their sections; the terms column holds them as plain text", () => {
  const orderId = orders.saveSalesOrder(businessId, userId, {
    customerId, date: today, contentSections: [table], termsSections: terms,
    lines: [{ description: "Work", quantity: "1", unitPrice: "100", discountType: "none", discountValue: "", taxCodeId: vat5 }],
  } as never, "draft");
  const order = header("sales_orders", orderId);
  assert.deepEqual(JSON.parse(order.terms_sections).map((s: { title: string }) => s.title), ["Payment Terms"]);
  assert.equal(JSON.parse(order.content_sections)[0].title, "Scope");
  assert.equal(order.terms, "Payment Terms:\n50% advance\n50% on delivery");

  // Carried onto the invoice made from the order.
  const record = orders.getSalesOrder(businessId, userId, orderId)!;
  const invoiceId = invoices.createInvoice(businessId, userId, {
    customerId, invoiceDate: today, dueDate: today, currencyCode: "AED", salesOrderId: orderId, ...documentSectionsInputOf(record.order), lines: [salesLine],
  } as never, "post");
  const invoice = header("sales_invoices", invoiceId);
  assert.equal(invoice.terms, order.terms);
  assert.equal(JSON.parse(invoice.content_sections)[0].title, "Scope");

  // Removing every terms section clears the text too (no stale terms).
  orders.saveSalesOrder(businessId, userId, {
    customerId, date: today, contentSections: [], termsSections: [],
    lines: [{ description: "Work", quantity: "1", unitPrice: "100", discountType: "none", discountValue: "", taxCodeId: vat5 }],
  } as never, "draft", orderId);
  const cleared = header("sales_orders", orderId);
  assert.deepEqual([cleared.terms_sections, cleared.content_sections, cleared.terms], [null, null, null]);
});

test("input without sections keeps its own terms text (API and older callers)", () => {
  const billId = bills.savePurchaseInvoice(businessId, userId, {
    supplierId, supplierInvoiceNumber: "SEC-1", invoiceDate: today, dueDate: today, currencyCode: "AED", terms: "Net 30",
    lines: [{ description: "Item", quantity: "1", unitPrice: "100", expenseAccountId: expense, taxCodeId: pvat5, discountType: "none", discountValue: "" }],
  } as never, "draft");
  assert.deepEqual([header("purchase_invoices", billId).terms, header("purchase_invoices", billId).terms_sections], ["Net 30", null]);
});

test("draft credit and debit notes post from their page with everything they were saved with", () => {
  const invoiceId = invoices.createInvoice(businessId, userId, { customerId, invoiceDate: today, dueDate: today, currencyCode: "AED", lines: [salesLine] } as never, "post");
  const noteId = creditNotes.saveCreditNote(businessId, userId, {
    customerId, sourceInvoiceId: invoiceId, date: "2026-12-03", reason: "Damaged", termsSections: terms, documentDiscountType: "percentage", documentDiscountValue: "10", lines: [salesLine],
  } as never, "draft");
  creditNotes.postDraftCreditNote(businessId, userId, noteId);
  const note = header("sales_credit_notes", noteId);
  assert.equal(note.document_status, "posted");
  assert.deepEqual([note.date, note.reason, note.document_discount_value, note.total_minor], ["2026-12-03", "Damaged", "10", 9_450]);
  assert.equal(JSON.parse(note.terms_sections)[0].title, "Payment Terms");
  assert.throws(() => creditNotes.postDraftCreditNote(businessId, userId, noteId), /Only a draft credit note/);

  const billId = bills.savePurchaseInvoice(businessId, userId, {
    supplierId, supplierInvoiceNumber: "SEC-2", invoiceDate: today, dueDate: today, currencyCode: "AED",
    lines: [{ description: "Item", quantity: "1", unitPrice: "100", expenseAccountId: expense, taxCodeId: pvat5, discountType: "none", discountValue: "" }],
  } as never, "post");
  const debitId = debitNotes.saveDebitNote(businessId, userId, {
    supplierId, purchaseInvoiceId: billId, date: "2026-12-03", termsSections: terms,
    lines: [{ description: "Return", quantity: "1", unitPrice: "40", expenseAccountId: expense, taxCodeId: pvat5, discountType: "none", discountValue: "" }],
  } as never, "draft");
  debitNotes.postDraftDebitNote(businessId, userId, debitId);
  const debit = header("debit_notes", debitId);
  assert.deepEqual([debit.document_status, debit.debit_note_date, debit.total_minor], ["posted", "2026-12-03", 4_200]);
  assert.equal(JSON.parse(debit.terms_sections)[0].title, "Payment Terms");
});

test("v60 moves existing notes and terms into sections and keeps the text in the terms column", () => {
  const orderId = orders.saveSalesOrder(businessId, userId, {
    customerId, date: today, lines: [{ description: "Work", quantity: "1", unitPrice: "100", discountType: "none", discountValue: "", taxCodeId: vat5 }],
  } as never, "draft");
  sqlite.prepare("UPDATE sales_orders SET notes = 'Deliver to gate 3', terms = 'Net 30', terms_sections = NULL WHERE id = ?").run(orderId);
  migrateDocumentSectionsEverywhere(sqlite);
  const order = header("sales_orders", orderId);
  assert.deepEqual(JSON.parse(order.terms_sections).map((s: { title: string }) => s.title), ["Terms & Conditions", "Notes"]);
  assert.equal(order.notes, null);
  assert.equal(order.terms, "Terms & Conditions:\nNet 30\n\nNotes:\nDeliver to gate 3");
  // Running it again changes nothing.
  migrateDocumentSectionsEverywhere(sqlite);
  assert.equal(header("sales_orders", orderId).terms_sections, order.terms_sections);
});
