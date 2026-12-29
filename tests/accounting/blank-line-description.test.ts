import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";

// Owner decision 2026-12-18: a line may have no description, except on the
// documents that become UAE e-invoices (sales invoices and credit notes:
// PINT AE ibr-125-ae needs an item description on every line).
Object.assign(process.env, {
  ERP_DATA_DIR: mkdtempSync(path.join(tmpdir(), "modern-erp-blank-description-")),
  BETTER_AUTH_SECRET: "e2e-secret-blank-description",
  NODE_ENV: "test",
});

const { seedDemoData } = await import("../../src/core/db/seed");
const { getBusinessDb } = await import("../../src/core/db/business");
const { createCustomer } = await import("../../src/modules/customers/customer-service");
const { createSupplier } = await import("../../src/modules/suppliers/supplier-service");
const quotes = await import("../../src/modules/sales-quotes/quote-service");
const orders = await import("../../src/modules/sales-orders/sales-order-service");
const invoices = await import("../../src/modules/sales-invoices/invoice-service");
const purchaseOrders = await import("../../src/modules/purchase-orders/purchase-order-service");
const { creditNoteInputSchema } = await import("../../src/modules/sales-credit-notes/credit-note-input");
const { invoiceInputSchema } = await import("../../src/modules/sales-invoices/invoice-input");
const { purchaseInvoiceInputSchema } = await import("../../src/modules/purchase-invoices/purchase-invoice-input");
const { debitNoteInputSchema } = await import("../../src/modules/debit-notes/debit-note-input");
const { getBusinessTodayIso } = await import("../../src/core/format");

const seeded = await seedDemoData();
const businessId = seeded.business.id;
const userId = seeded.admin.id;
const { sqlite } = getBusinessDb(businessId, userId);
const vat5 = (sqlite.prepare("SELECT id FROM tax_codes WHERE rate_basis_points = 500 AND direction IN ('sales','both') AND is_active = 1 LIMIT 1").get() as { id: string }).id;
const purchaseVat = (sqlite.prepare("SELECT id FROM tax_codes WHERE rate_basis_points = 500 AND direction IN ('purchases','both') AND is_active = 1 LIMIT 1").get() as { id: string }).id;
const income = (sqlite.prepare("SELECT id FROM accounts WHERE type = 'income' LIMIT 1").get() as { id: string }).id;
const expense = (sqlite.prepare("SELECT id FROM accounts WHERE type = 'expense' LIMIT 1").get() as { id: string }).id;
const customerId = createCustomer(businessId, userId, { name: "Blank Lines LLC", isActive: true });
const today = getBusinessTodayIso();
const line = (description: string, unitPrice = "100") => ({ description, quantity: "1", unitPrice, discountType: "none", discountValue: "0", taxCodeId: vat5 });

test("quotes and orders save with a blank (or spaces-only) line description", () => {
  const quoteId = quotes.saveSalesQuote(businessId, userId, { customerId, date: today, lines: [line("Survey"), line("   ")] } as never, "draft");
  const savedQuote = quotes.getSalesQuote(businessId, userId, quoteId)!;
  assert.deepEqual(savedQuote.lines.map((l) => l.description), ["Survey", ""]);
  const orderId = orders.saveSalesOrder(businessId, userId, { customerId, date: today, lines: [line(""), line("Survey")] } as never, "issue");
  assert.equal(orders.getSalesOrder(businessId, userId, orderId)!.lines[0].description, "");
  assert.throws(() => orders.saveSalesOrder(businessId, userId, { customerId, date: today, lines: [line("")] } as never, "issue"), /at least one line with a description/);
});

test("an order with a blank line can't become an invoice until the line has a description", () => {
  const orderId = orders.saveSalesOrder(businessId, userId, { customerId, date: today, lines: [line("Fit-out"), line("", "50")] } as never, "issue");
  assert.throws(() => orders.createInvoiceFromSalesOrder(businessId, userId, orderId, { mode: "remaining" }), /A line has no description\. Add one before making the invoice\./);
  assert.equal(orders.getSalesOrder(businessId, userId, orderId)!.invoicing.inDraftMinor, 0, "no invoice was made");
});

test("sales invoices and credit notes still need a description on every line (e-invoicing)", () => {
  const invoiceLine = { description: "  ", quantity: "1", unitPrice: "100", salesAccountId: income, taxCodeId: vat5 };
  assert.throws(
    () => invoices.createInvoice(businessId, userId, { customerId, invoiceDate: today, dueDate: today, currencyCode: "AED", lines: [invoiceLine] } as never, "draft"),
    /Enter a description/,
  );
  const invoiceIssues = invoiceInputSchema.safeParse({ customerId, invoiceDate: today, dueDate: today, currencyCode: "AED", lines: [invoiceLine] });
  assert.ok(!invoiceIssues.success && invoiceIssues.error.issues.some((i) => i.path.join(".") === "lines.0.description"));
  const creditIssues = creditNoteInputSchema.safeParse({ customerId, date: today, lines: [{ ...invoiceLine }] });
  assert.ok(!creditIssues.success && creditIssues.error.issues.some((i) => i.path.join(".") === "lines.0.description"));
});

test("purchase documents (never e-invoiced by us) allow a blank description", () => {
  const supplierId = createSupplier(businessId, userId, { name: "Blank Supplier LLC", isActive: true });
  const poId = purchaseOrders.savePurchaseOrder(businessId, userId, { supplierId, date: today, lines: [{ ...line(""), taxCodeId: purchaseVat }] } as never, "draft");
  assert.ok(poId);
  const billLine = { description: "", quantity: "1", unitPrice: "100", expenseAccountId: expense, taxCodeId: purchaseVat };
  const bill = purchaseInvoiceInputSchema.safeParse({ supplierId, invoiceDate: today, dueDate: today, currencyCode: "AED", lines: [billLine] });
  assert.ok(bill.success || !bill.error.issues.some((i) => i.path.join(".") === "lines.0.description"), "no description issue on a bill line");
  const debit = debitNoteInputSchema.safeParse({ supplierId, date: today, lines: [billLine] });
  assert.ok(debit.success || !debit.error.issues.some((i) => i.path.join(".") === "lines.0.description"), "no description issue on a debit note line");
});
