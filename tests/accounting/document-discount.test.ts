import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";

Object.assign(process.env, {
  ERP_DATA_DIR: mkdtempSync(path.join(tmpdir(), "modern-erp-document-discount-")),
  BETTER_AUTH_SECRET: "e2e-secret-document-discount",
  NODE_ENV: "test",
});

const { seedDemoData } = await import("../../src/core/db/seed");
const { getBusinessDb } = await import("../../src/core/db/business");
const { createCustomer } = await import("../../src/modules/customers/customer-service");
const { createSupplier } = await import("../../src/modules/suppliers/supplier-service");
const invoices = await import("../../src/modules/sales-invoices/invoice-service");
const bills = await import("../../src/modules/purchase-invoices/purchase-invoice-service");
const quotes = await import("../../src/modules/sales-quotes/quote-service");
const orders = await import("../../src/modules/sales-orders/sales-order-service");
const purchaseOrders = await import("../../src/modules/purchase-orders/purchase-order-service");
const creditNotes = await import("../../src/modules/sales-credit-notes/credit-note-service");
const debitNotes = await import("../../src/modules/debit-notes/debit-note-service");
const { recodeSelectedLines } = await import("../../src/modules/accounting/services/find-and-recode-service");
const { documentDiscountInputOf } = await import("../../src/modules/accounting/calculations/document-pricing");

const seeded = await seedDemoData();
const businessId = seeded.business.id;
const userId = seeded.admin.id;
const { sqlite } = getBusinessDb(businessId, userId);
const taxCode = (rate: number, direction: "sales" | "purchases", category = "standard") =>
  (sqlite.prepare(`SELECT id FROM tax_codes WHERE rate_basis_points = ? AND direction IN (?, 'both') AND is_active = 1 ${category === "standard" ? "AND vat_category = 'standard'" : "AND vat_category = ?"} LIMIT 1`).get(rate, direction, ...(category === "standard" ? [] : [category])) as { id: string }).id;
const vat5 = taxCode(500, "sales");
const zero = taxCode(0, "sales", "zero_rated");
const pvat5 = taxCode(500, "purchases");
const income = (sqlite.prepare("SELECT id FROM accounts WHERE type = 'income' AND is_active = 1 LIMIT 1").get() as { id: string }).id;
const expense = (sqlite.prepare("SELECT id FROM accounts WHERE type = 'expense' AND is_active = 1 LIMIT 1").get() as { id: string }).id;
const customerId = createCustomer(businessId, userId, { name: "Discount Customer", isActive: true });
const supplierId = createSupplier(businessId, userId, { name: "Discount Supplier", isActive: true });
const today = "2026-12-04";

const salesLine = (unitPrice: string, taxCodeId = vat5, extra: Record<string, string> = {}) => ({ description: "Item", quantity: "1", unitPrice, salesAccountId: income, taxCodeId, discountType: "none", discountValue: "", ...extra });
const purchaseLine = (unitPrice: string, extra: Record<string, string> = {}) => ({ description: "Item", quantity: "1", unitPrice, expenseAccountId: expense, taxCodeId: pvat5, discountType: "none", discountValue: "", ...extra });
const header = (table: string, id: string) => sqlite.prepare(`SELECT * FROM ${table} WHERE id = ?`).get(id) as Record<string, any>;
const linesOf = (table: string, column: string, id: string) => sqlite.prepare(`SELECT * FROM ${table} WHERE ${column} = ? ORDER BY position`).all(id) as Record<string, any>[];
const journal = (sourceType: string, sourceId: string) =>
  sqlite.prepare(`SELECT jl.account_id, jl.debit_minor, jl.credit_minor FROM journal_lines jl JOIN journal_entries je ON je.id = jl.journal_entry_id WHERE je.source_type = ? AND je.source_id = ?`).all(sourceType, sourceId) as { account_id: string; debit_minor: number; credit_minor: number }[];

test("sales invoice: line discount, then a document %, before VAT; ledger and VAT follow the reduced amounts", () => {
  // 100 less 10% line discount = 90 (5% VAT) and 50 zero-rated; 10% off the 140 = 14, split 9 / 5.
  const id = invoices.createInvoice(businessId, userId, {
    customerId, invoiceDate: today, dueDate: today, currencyCode: "AED",
    documentDiscountType: "percentage", documentDiscountValue: "10",
    lines: [salesLine("100", vat5, { discountType: "percentage", discountValue: "10" }), salesLine("50", zero)],
  } as never, "post");
  const h = header("sales_invoices", id);
  assert.deepEqual([h.document_discount_type, h.document_discount_value, h.document_discount_minor], ["percentage", "10", 1_400]);
  assert.deepEqual([h.subtotal_minor, h.tax_minor, h.total_minor], [12_600, 405, 13_005], "taxable 126.00, VAT 4.05 on 81.00, total 130.05");
  const lines = linesOf("sales_invoice_lines", "invoice_id", id);
  assert.deepEqual(lines.map((l) => [l.net_amount_minor, l.tax_amount_minor, l.document_discount_net_minor, l.document_discount_tax_minor]), [[8_100, 405, 900, 45], [4_500, 0, 500, 0]]);

  const entries = journal("sales_invoice", id);
  const debit = entries.reduce((s, l) => s + l.debit_minor, 0);
  const credit = entries.reduce((s, l) => s + l.credit_minor, 0);
  assert.equal(debit, credit, "journal balances");
  assert.equal(debit, 13_005, "receivable is the discounted total");
  assert.equal(entries.filter((l) => l.account_id === income).reduce((s, l) => s + l.credit_minor, 0), 12_600, "revenue is net of the discount");
});

test("sales invoice, tax-inclusive: a fixed discount is gross and the total drops by exactly that much", () => {
  const id = invoices.createInvoice(businessId, userId, {
    customerId, invoiceDate: today, dueDate: today, currencyCode: "AED", amountsIncludeTax: true,
    documentDiscountType: "fixed", documentDiscountValue: "10.50",
    lines: [salesLine("105"), salesLine("21")],
  } as never, "draft");
  const h = header("sales_invoices", id);
  assert.equal(h.total_minor, 12_600 - 1_050);
  assert.equal(h.document_discount_minor, 1_050);
  assert.equal(h.subtotal_minor + h.tax_minor, h.total_minor);
  // Editing the lines splits the discount again.
  invoices.updateInvoice(businessId, userId, id, {
    customerId, invoiceDate: today, dueDate: today, currencyCode: "AED", amountsIncludeTax: true,
    documentDiscountType: "fixed", documentDiscountValue: "10.50",
    lines: [salesLine("105")],
  } as never, "draft");
  assert.equal(header("sales_invoices", id).total_minor, 9_450);
  assert.deepEqual(linesOf("sales_invoice_lines", "invoice_id", id).map((l) => [l.net_amount_minor, l.tax_amount_minor, l.document_discount_gross_minor]), [[9_000, 450, 1_050]]);
  // Removing the discount restores the plain figures.
  invoices.updateInvoice(businessId, userId, id, {
    customerId, invoiceDate: today, dueDate: today, currencyCode: "AED", amountsIncludeTax: true,
    documentDiscountType: "none", documentDiscountValue: "",
    lines: [salesLine("105")],
  } as never, "draft");
  const cleared = header("sales_invoices", id);
  assert.deepEqual([cleared.document_discount_type, cleared.document_discount_minor, cleared.total_minor], ["none", 0, 10_500]);
});

test("a percentage over 100 is refused, and so is a fixed amount above the total (never capped to a zero total)", () => {
  assert.throws(() => invoices.createInvoice(businessId, userId, {
    customerId, invoiceDate: today, dueDate: today, currencyCode: "AED",
    documentDiscountType: "percentage", documentDiscountValue: "120", lines: [salesLine("100")],
  } as never, "draft"), /Invalid discount percentage/);
  assert.throws(() => invoices.createInvoice(businessId, userId, {
    customerId, invoiceDate: today, dueDate: today, currencyCode: "AED",
    documentDiscountType: "fixed", documentDiscountValue: "500", lines: [salesLine("100")],
  } as never, "draft"), /The discount on the total can't be more than the lines it comes off \(100\.00\)/);
  const id = invoices.createInvoice(businessId, userId, {
    customerId, invoiceDate: today, dueDate: today, currencyCode: "AED",
    documentDiscountType: "fixed", documentDiscountValue: "100", lines: [salesLine("100")],
  } as never, "draft");
  assert.deepEqual([header("sales_invoices", id).document_discount_minor, header("sales_invoices", id).total_minor], [10_000, 0]);
});

test("purchase invoice: the tax-inclusive flag is now stored, and the discount reduces cost and recoverable VAT", () => {
  const id = bills.savePurchaseInvoice(businessId, userId, {
    supplierId, supplierInvoiceNumber: "SUP-DISC-1", invoiceDate: today, dueDate: today, currencyCode: "AED", amountsIncludeTax: true,
    documentDiscountType: "percentage", documentDiscountValue: "5",
    lines: [purchaseLine("210"), purchaseLine("105", { discountType: "fixed", discountValue: "5" })],
  } as never, "post");
  const h = header("purchase_invoices", id);
  assert.equal(h.amounts_include_tax, 1);
  // Bases 210 + 100 = 310 gross; 5% = 15.50 off → 294.50 gross.
  assert.equal(h.document_discount_minor, 1_550);
  assert.equal(h.total_minor, 29_450);
  const entries = journal("purchase_invoice", id);
  assert.equal(entries.reduce((s, l) => s + l.debit_minor, 0), entries.reduce((s, l) => s + l.credit_minor, 0));
  // The form gets the same discount back for editing.
  const record = bills.getPurchaseInvoice(businessId, userId, id)!;
  assert.deepEqual(documentDiscountInputOf(record.invoice), { documentDiscountType: "percentage", documentDiscountValue: "5" });
  assert.equal(record.invoice.amountsIncludeTax, true);
});

test("quotes and orders store the discount, revisions copy it, and it carries into the order", () => {
  const quoteId = quotes.saveSalesQuote(businessId, userId, {
    customerId, date: today, documentDiscountType: "fixed", documentDiscountValue: "30",
    lines: [{ description: "A", quantity: "2", unitPrice: "100", discountType: "none", discountValue: "", taxCodeId: vat5 }, { description: "B", quantity: "1", unitPrice: "100", discountType: "none", discountValue: "", taxCodeId: vat5 }],
  } as never, "issue");
  const q = header("sales_quotes", quoteId);
  assert.deepEqual([q.document_discount_minor, q.subtotal_minor, q.tax_minor, q.total_minor], [3_000, 27_000, 1_350, 28_350]);
  assert.deepEqual(linesOf("sales_quote_lines", "quote_id", quoteId).map((l) => l.document_discount_net_minor), [2_000, 1_000]);

  const revision = quotes.createSalesQuoteRevision(businessId, userId, quoteId);
  assert.equal(header("sales_quotes", revision).document_discount_minor, 3_000, "the revision keeps the discount");
  assert.deepEqual(linesOf("sales_quote_lines", "quote_id", revision).map((l) => l.document_discount_net_minor), [2_000, 1_000]);

  quotes.issueSalesQuote(businessId, userId, revision);
  const quote = quotes.getSalesQuote(businessId, userId, revision)!;
  const orderId = orders.saveSalesOrder(businessId, userId, {
    customerId, date: today, salesQuoteId: revision, ...documentDiscountInputOf(quote.quote),
    lines: quote.lines.map((l) => ({ description: l.description, quantity: "1", unitPrice: "100", discountType: "none", discountValue: "", taxCodeId: vat5 })).concat([{ description: "A", quantity: "1", unitPrice: "100", discountType: "none", discountValue: "", taxCodeId: vat5 }]),
  } as never, "draft");
  assert.equal(header("sales_orders", orderId).total_minor, 28_350, "the order prices the same lines and discount to the same total");

  const poId = purchaseOrders.savePurchaseOrder(businessId, userId, {
    supplierId, date: today, documentDiscountType: "percentage", documentDiscountValue: "12.5",
    lines: [{ description: "P", quantity: "3", unitPrice: "33.33", discountType: "none", discountValue: "", taxCodeId: pvat5 }],
  } as never, "draft");
  const po = header("purchase_orders", poId);
  // 99.99 × 12.5% = 12.49875 → 12.50; net 87.49; VAT 4.37 (4.3745 rounds down).
  assert.deepEqual([po.document_discount_minor, po.subtotal_minor, po.tax_minor, po.total_minor], [1_250, 8_749, 437, 9_186]);
});

test("credit and debit notes carry their own document discount", () => {
  const invoiceId = invoices.createInvoice(businessId, userId, {
    customerId, invoiceDate: today, dueDate: today, currencyCode: "AED", lines: [salesLine("200")],
  } as never, "post");
  const noteId = creditNotes.saveCreditNote(businessId, userId, {
    customerId, einvoiceReasonCode: "DL8.61.1.D", sourceInvoiceId: invoiceId, date: today, documentDiscountType: "percentage", documentDiscountValue: "50", lines: [salesLine("200")],
  } as never, "post");
  const note = header("sales_credit_notes", noteId);
  assert.deepEqual([note.document_discount_minor, note.subtotal_minor, note.tax_minor, note.total_minor], [10_000, 10_000, 500, 10_500]);
  const entries = journal("sales_credit_note", noteId);
  assert.equal(entries.reduce((s, l) => s + l.debit_minor, 0), entries.reduce((s, l) => s + l.credit_minor, 0));

  const billId = bills.savePurchaseInvoice(businessId, userId, {
    supplierId, supplierInvoiceNumber: "SUP-DISC-2", invoiceDate: today, dueDate: today, currencyCode: "AED", lines: [purchaseLine("100")],
  } as never, "post");
  const debitId = debitNotes.saveDebitNote(businessId, userId, {
    supplierId, purchaseInvoiceId: billId, date: today, documentDiscountType: "fixed", documentDiscountValue: "20",
    lines: [{ description: "Return", quantity: "1", unitPrice: "100", expenseAccountId: expense, taxCodeId: pvat5, discountType: "none", discountValue: "" }],
  } as never, "draft");
  const debit = header("debit_notes", debitId);
  assert.deepEqual([debit.document_discount_minor, debit.subtotal_minor, debit.tax_minor, debit.total_minor], [2_000, 8_000, 400, 8_400]);
  assert.deepEqual(documentDiscountInputOf(debitNotes.getDebitNote(businessId, userId, debitId)!.note), { documentDiscountType: "fixed", documentDiscountValue: "20" });
});

test("bulk tax-code recode is refused on a document with a discount on the total", () => {
  const id = invoices.createInvoice(businessId, userId, {
    customerId, invoiceDate: today, dueDate: today, currencyCode: "AED", documentDiscountType: "percentage", documentDiscountValue: "10", lines: [salesLine("100")],
  } as never, "post");
  const lineId = linesOf("sales_invoice_lines", "invoice_id", id)[0].id;
  assert.throws(
    () => recodeSelectedLines(businessId, userId, { lines: [{ sourceType: "sales_invoice", sourceId: id, lineId }], action: { type: "taxCode", targetTaxCodeId: zero } } as never),
    /discount on the total/,
  );
});
