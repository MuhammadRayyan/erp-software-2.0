import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";

Object.assign(process.env, {
  ERP_DATA_DIR: mkdtempSync(path.join(tmpdir(), "modern-erp-sales-flow-")),
  BETTER_AUTH_SECRET: "e2e-secret-sales-flow",
  NODE_ENV: "test",
});

/**
 * The whole sales flow with its links: quote → one or several orders → part
 * invoices → receipts, and what editing, cancelling and voiding at each step
 * does to the others.
 */
const { seedDemoData } = await import("../../src/core/db/seed");
const { getBusinessDb } = await import("../../src/core/db/business");
const { createCustomer } = await import("../../src/modules/customers/customer-service");
const quotes = await import("../../src/modules/sales-quotes/quote-service");
const orders = await import("../../src/modules/sales-orders/sales-order-service");
const invoices = await import("../../src/modules/sales-invoices/invoice-service");
const { createReceipt, voidReceipt } = await import("../../src/modules/receipts/receipt-service");
const { getBusinessTodayIso } = await import("../../src/core/format");

const seeded = await seedDemoData();
const businessId = seeded.business.id;
const userId = seeded.admin.id;
const { sqlite } = getBusinessDb(businessId, userId);
const vat5 = (sqlite.prepare("SELECT id FROM tax_codes WHERE rate_basis_points = 500 AND direction IN ('sales','both') AND is_active = 1 LIMIT 1").get() as { id: string }).id;
const income = (sqlite.prepare("SELECT id FROM accounts WHERE type = 'income' LIMIT 1").get() as { id: string }).id;
const bank = (sqlite.prepare("SELECT default_bank_account_id AS id FROM business_accounting_settings WHERE id = 'default'").get() as { id: string }).id;
const customerId = createCustomer(businessId, userId, { name: "Flow End To End LLC", isActive: true });
const otherCustomer = createCustomer(businessId, userId, { name: "Flow Other LLC", isActive: true });
const today = getBusinessTodayIso();

const line = (description: string, unitPrice: string, quantity = "1") => ({ description, quantity, unitPrice, discountType: "none", discountValue: "0", taxCodeId: vat5 });
const quote = (id: string) => quotes.getSalesQuote(businessId, userId, id)!;
const order = (id: string) => orders.getSalesOrder(businessId, userId, id)!;
const invoice = (id: string) => invoices.getInvoice(businessId, userId, id)!;
const saveOrder = (lines: ReturnType<typeof line>[], extra: Record<string, unknown> = {}, intent: "issue" | "draft" = "issue", id?: string) =>
  orders.saveSalesOrder(businessId, userId, { customerId, date: today, lines, ...extra } as never, intent, id);
const convert = (orderId: string, mode: "remaining" | "percentage" | "amount", value?: string) => orders.createInvoiceFromSalesOrder(businessId, userId, orderId, { mode, value });
const post = (id: string) => invoices.postInvoice(businessId, userId, id);
const pay = (invoiceId: string, amount: string) => createReceipt(businessId, userId, { customerId, invoiceId, date: today, bankAccountId: bank, amount, reference: `RCPT-${amount}` } as never);

test("one quote, several orders (separate LPOs per phase); the quote stays accepted while any order is live", () => {
  const quoteId = quotes.saveSalesQuote(businessId, userId, { customerId, date: today, reference: "RFQ-1", lines: [line("Phase 1", "30000"), line("Phase 2", "20000")] } as never, "issue");
  const phase1 = saveOrder([line("Phase 1", "30000")], { salesQuoteId: quoteId, reference: "LPO-P1" });
  assert.equal(quote(quoteId).quote.documentStatus, "accepted");
  const phase2 = saveOrder([line("Phase 2", "20000")], { salesQuoteId: quoteId, reference: "LPO-P2" });
  assert.equal(order(phase2).order.salesQuoteId, quoteId, "an accepted quote takes a further order");
  assert.deepEqual(quote(quoteId).linkedOrders.map((o) => o.id).sort(), [phase1, phase2].sort());

  orders.cancelSalesOrder(businessId, userId, phase2);
  assert.equal(quote(quoteId).quote.documentStatus, "accepted", "one live order keeps it accepted");
  orders.cancelSalesOrder(businessId, userId, phase1);
  assert.equal(quote(quoteId).quote.documentStatus, "sent", "no live order left: the quote is open again");

  // Invoices made through the orders count as the quote's.
  const phase3 = saveOrder([line("Phase 3", "1000")], { salesQuoteId: quoteId });
  post(convert(phase3, "remaining"));
  assert.equal(quote(quoteId).linkedInvoices.length, 1);
});

test("a cancelled quote can't take an order", () => {
  const cancelledQuote = quotes.saveSalesQuote(businessId, userId, { customerId, date: today, lines: [line("x", "10")] } as never, "issue");
  quotes.cancelSalesQuote(businessId, userId, cancelledQuote);
  assert.throws(() => saveOrder([line("x", "10")], { salesQuoteId: cancelledQuote }), /cancelled sales quote/);
});

test("part invoices, receipts and the order's payment figures", () => {
  const orderId = saveOrder([line("Fit-out", "10000")]);
  const advance = convert(orderId, "percentage", "50");
  post(advance);
  pay(advance, "5250.00");
  const second = convert(orderId, "remaining");
  post(second);
  pay(second, "2000.00");
  const record = order(orderId);
  const posted = record.relatedInvoices.filter((i) => i.document_status === "posted");
  assert.deepEqual(posted.map((i) => [i.paid_minor, i.balance_minor, i.payment_status]), [[525_000, 0, "paid"], [200_000, 325_000, "partially_paid"]]);
  assert.equal(record.order.documentStatus, "completed", "invoicing completes the order; payments do not change it");
  // A voided receipt only changes what is due.
  const receiptId = (sqlite.prepare("SELECT id FROM receipts WHERE reference = 'RCPT-2000.00' ORDER BY created_at DESC LIMIT 1").get() as { id: string }).id;
  voidReceipt(businessId, userId, receiptId);
  assert.equal(order(orderId).relatedInvoices[1].balance_minor, 525_000);
  assert.equal(order(orderId).order.documentStatus, "completed");
});

test("editing a completed order: more work reopens it, less keeps it completed", () => {
  const orderId = saveOrder([line("Design", "10000")]);
  post(convert(orderId, "remaining"));
  assert.equal(order(orderId).order.documentStatus, "completed");

  // Extra work added to the completed order: it is open again with exactly that left.
  saveOrder([line("Design", "10000"), line("Change order: extra room", "2000")], {}, "issue", orderId);
  let after = order(orderId);
  assert.equal(after.order.documentStatus, "active");
  assert.deepEqual(after.invoicing.amounts.remaining, { net: 200_000, vat: 10_000, total: 210_000 });
  post(convert(orderId, "remaining"));
  assert.equal(order(orderId).order.documentStatus, "completed");

  // The amount lowered below what is invoiced: still completed, the excess shown above the order.
  saveOrder([line("Design", "9000")], {}, "issue", orderId);
  after = order(orderId);
  assert.equal(after.order.documentStatus, "completed");
  assert.equal(after.invoicing.aboveOrderMinor, 300_000);

  // Saved with "Save draft" from the form, a completed order keeps its status (never back to draft).
  saveOrder([line("Design", "9000")], {}, "draft", orderId);
  assert.equal(order(orderId).order.documentStatus, "completed");
});

test("an order closed by hand reopens when edited to a larger amount; a cancelled one can't be edited", () => {
  const orderId = saveOrder([line("Supply", "1000")]);
  post(convert(orderId, "percentage", "50"));
  orders.closeSalesOrder(businessId, userId, orderId);
  assert.equal(order(orderId).order.documentStatus, "completed");
  saveOrder([line("Supply", "1200")], {}, "issue", orderId);
  assert.equal(order(orderId).order.documentStatus, "active", "the edit reopens it; it can be closed again");

  const cancelled = saveOrder([line("x", "10")]);
  orders.cancelSalesOrder(businessId, userId, cancelled);
  assert.throws(() => saveOrder([line("x", "20")], {}, "issue", cancelled), /This order is cancelled\. Reopen it to change it/);
});

test("links stay consistent: an invoice can't move to another customer while on the order; revisions wait for no invoices", () => {
  const orderId = saveOrder([line("Work", "1000")]);
  const part = convert(orderId, "percentage", "50");
  const record = invoice(part);
  assert.throws(() => invoices.updateInvoice(businessId, userId, part, {
    customerId: otherCustomer, invoiceDate: today, dueDate: today, currencyCode: "AED", salesOrderId: orderId,
    lines: record.lines.map((l) => ({ description: l.description, quantity: "0.5", unitPrice: "1000", salesAccountId: l.salesAccountId, taxCodeId: l.taxCodeId })),
  } as never, "draft"), /another customer/);
  // Unlinking it from the order frees the amount.
  invoices.updateInvoice(businessId, userId, part, {
    customerId, invoiceDate: today, dueDate: today, currencyCode: "AED", salesOrderId: "",
    lines: [{ description: "Work", quantity: "0.5", unitPrice: "1000", salesAccountId: income, taxCodeId: vat5 }],
  } as never, "draft");
  assert.equal(order(orderId).invoicing.inDraftMinor, 0);
  assert.equal(order(orderId).invoicing.remainingMinor, 100_000);

  post(convert(orderId, "percentage", "10"));
  assert.throws(() => orders.createSalesOrderRevision(businessId, userId, orderId), /invoice/);
});
