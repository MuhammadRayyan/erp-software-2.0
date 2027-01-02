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
const { isEmptyLine } = await import("../../src/modules/documents/empty-lines");
const { savePurchaseInvoice } = await import("../../src/modules/purchase-invoices/purchase-invoice-service");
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

test("empty lines are dropped on saving, in every document; a draft of only empty lines is kept with one", () => {
  const supplierId = createSupplier(businessId, userId, { name: "Empty Lines Supplies LLC", isActive: true });
  const empty = { itemId: "", description: " ", quantity: "1", unitPrice: "0.00", discountType: "none", discountValue: "0", taxCodeId: vat5, salesAccountId: income, projectId: "", customFields: { note: "" } };
  const work = { ...empty, description: "Survey", unitPrice: "100" };
  const invoice = (lines: object[], intent: "draft" | "post", id?: string) => {
    const input = { customerId, invoiceDate: today, dueDate: today, currencyCode: "AED", lines } as never;
    return id ? (invoices.updateInvoice(businessId, userId, id, input, intent), id) : invoices.createInvoice(businessId, userId, input, intent) as unknown as string;
  };
  const words = (id: string) => invoices.getInvoice(businessId, userId, id)!.lines.map((entry) => entry.description);
  assert.deepEqual(words(invoice([empty, work, empty], "draft")), ["Survey"]);

  const nothing = invoice([empty, { ...empty, quantity: "3" }], "draft");
  assert.deepEqual(words(nothing), [""]);
  assert.equal(invoices.getInvoice(businessId, userId, nothing)!.invoice.totalMinor, 0);
  const SAYS_NOTHING = /at least one line with a description/;
  assert.throws(() => invoices.postInvoice(businessId, userId, nothing), SAYS_NOTHING);
  assert.throws(() => invoice([empty], "post"), SAYS_NOTHING);
  invoice([empty, work], "post", nothing);
  assert.deepEqual(words(nothing), ["Survey"]);
  assert.throws(() => invoice([empty], "draft", nothing), SAYS_NOTHING, "a posted invoice can't be emptied");

  const quoteId = quotes.saveSalesQuote(businessId, userId, { customerId, date: today, lines: [line("Survey"), empty] } as never, "draft");
  assert.deepEqual(quotes.getSalesQuote(businessId, userId, quoteId)!.lines.map((entry) => entry.description), ["Survey"]);

  const bill = (intent: "draft" | "post", lines: object[]) => savePurchaseInvoice(businessId, userId, { supplierId, supplierInvoiceNumber: `E-${intent}-${lines.length}`, invoiceDate: today, dueDate: today, currencyCode: "AED",
    lines: lines.map((entry) => ({ ...entry, expenseAccountId: expense, taxCodeId: purchaseVat })) } as never, intent) as unknown as string;
  assert.ok(bill("draft", [empty]));
  assert.throws(() => bill("post", [empty]), SAYS_NOTHING);
  assert.ok(bill("post", [{ ...empty, unitPrice: "20" }]), "a price without words says something on a bill");
});

test("what a line says decides, and a mistake keeps its place in the form", () => {
  const empty = { description: "", quantity: "1", unitPrice: "" };
  for (const filled of [{ itemId: "i1" }, { description: "x" }, { unitPrice: "-5" }, { unitPrice: "abc" }, { unitCost: "3" }, { discountType: "percentage" }, { customFields: { size: "L" } }, { salesInvoiceLineId: "l1" }]) {
    assert.equal(isEmptyLine({ ...empty, ...filled }), false, JSON.stringify(filled));
  }
  for (const still of [{}, { unitPrice: "0.000" }, { quantity: "7" }, { projectId: "p1" }, { customFields: { done: "false" } }, { discountType: "none", discountValue: "5" }]) {
    assert.equal(isEmptyLine({ ...empty, ...still }), true, JSON.stringify(still));
  }
  const parsed = invoiceInputSchema.safeParse({ customerId, invoiceDate: today, dueDate: today, currencyCode: "AED",
    lines: [{ ...empty, salesAccountId: income, taxCodeId: vat5 }, { ...empty, unitPrice: "10", salesAccountId: "", taxCodeId: vat5 }] });
  assert.deepEqual(parsed.success ? [] : parsed.error.issues.map((issue) => issue.path.join(".")), ["lines.1.salesAccountId"]);
  assert.ok(!invoiceInputSchema.safeParse({ customerId, invoiceDate: today, dueDate: today, lines: [] }).success);
});
