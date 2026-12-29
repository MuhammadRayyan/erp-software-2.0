import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";

Object.assign(process.env, {
  ERP_DATA_DIR: mkdtempSync(path.join(tmpdir(), "modern-erp-flow-links-")),
  BETTER_AUTH_SECRET: "e2e-secret-flow-links",
  NODE_ENV: "test",
});

const { seedDemoData } = await import("../../src/core/db/seed");
const { getBusinessDb } = await import("../../src/core/db/business");
const { createCustomer } = await import("../../src/modules/customers/customer-service");
const quotes = await import("../../src/modules/sales-quotes/quote-service");
const orders = await import("../../src/modules/sales-orders/sales-order-service");
const invoices = await import("../../src/modules/sales-invoices/invoice-service");
const { saveGoodsReceipt } = await import("../../src/modules/inventory/goods-receipt-service");
const { saveDeliveryNote } = await import("../../src/modules/inventory/delivery-note-service");
const { getBusinessTodayIso } = await import("../../src/core/format");

const seeded = await seedDemoData();
const businessId = seeded.business.id;
const userId = seeded.admin.id;
const { sqlite } = getBusinessDb(businessId, userId);
const salesTax = (sqlite.prepare("SELECT id FROM tax_codes WHERE rate_basis_points = 500 AND direction IN ('sales','both') AND is_active = 1 LIMIT 1").get() as { id: string }).id;
const incomeAccount = (sqlite.prepare("SELECT id FROM accounts WHERE type = 'income' LIMIT 1").get() as { id: string }).id;
const customerId = createCustomer(businessId, userId, { name: "Flow Links Customer", isActive: true });
const line = (price = "100") => ({ description: "Work", quantity: "1", unitPrice: price, discountType: "none" as const, discountValue: "0", taxCodeId: salesTax });
const orderInput = (extra: Record<string, unknown> = {}) => ({ customerId, date: "2026-12-01", lines: [line()], ...extra }) as never;
const invoiceInput = (extra: Record<string, unknown> = {}) =>
  ({ customerId, invoiceDate: "2026-12-02", dueDate: "2026-12-30", currencyCode: "AED", lines: [{ description: "Work", quantity: "1", unitPrice: "100", salesAccountId: incomeAccount, taxCodeId: salesTax }], ...extra }) as never;
const order = (id: string) => orders.getSalesOrder(businessId, userId, id)!;

test("an invoice links only to the current, active revision of an order, and never from its reference text", () => {
  const original = orders.saveSalesOrder(businessId, userId, orderInput(), "issue");
  const base = order(original).order.orderNumber;
  const r1 = orders.createSalesOrderRevision(businessId, userId, original);
  orders.issueSalesOrder(businessId, userId, r1);
  assert.equal(order(original).order.documentStatus, "superseded");

  // The reference is the customer's PO number: an order number typed there links nothing (v75).
  const byBase = invoices.createInvoice(businessId, userId, invoiceInput({ reference: base }), "draft");
  assert.equal(invoices.getInvoice(businessId, userId, byBase)!.invoice.salesOrderId, null);
  invoices.deleteInvoice(businessId, userId, byBase);

  assert.throws(() => invoices.createInvoice(businessId, userId, invoiceInput({ salesOrderId: original }), "draft"), /replaced by a newer revision/);
  const cancelled = orders.saveSalesOrder(businessId, userId, orderInput(), "issue");
  orders.cancelSalesOrder(businessId, userId, cancelled);
  assert.throws(() => invoices.createInvoice(businessId, userId, invoiceInput({ salesOrderId: cancelled }), "draft"), /is cancelled/);
  const draft = orders.saveSalesOrder(businessId, userId, orderInput(), "draft");
  assert.throws(() => invoices.createInvoice(businessId, userId, invoiceInput({ salesOrderId: draft }), "draft"), /is a draft/);
  const current = invoices.createInvoice(businessId, userId, invoiceInput({ salesOrderId: r1 }), "draft");
  assert.equal(invoices.getInvoice(businessId, userId, current)!.invoice.salesOrderId, r1);
});

test("a voided invoice no longer counts against its order", () => {
  const orderId = orders.saveSalesOrder(businessId, userId, orderInput(), "issue");
  const draftInvoice = invoices.createInvoice(businessId, userId, invoiceInput({ salesOrderId: orderId }), "draft");
  assert.equal(order(orderId).relatedInvoices.length, 1);
  invoices.deleteInvoice(businessId, userId, draftInvoice);

  const invoiceId = invoices.createInvoice(businessId, userId, invoiceInput({ salesOrderId: orderId }), "post");
  assert.equal(order(orderId).order.documentStatus, "completed");
  invoices.voidInvoice(businessId, userId, invoiceId);
  assert.equal(order(orderId).relatedInvoices.length, 0, "void invoices are not shown as the order's invoice");
  assert.equal(order(orderId).order.documentStatus, "active", "the order is open to invoice again");
});

test("a sales quote can take several orders (one per LPO); it is released when none is left", () => {
  const quoteId = quotes.saveSalesQuote(businessId, userId, { customerId, date: "2026-12-01", lines: [line()] } as never, "issue");
  const first = orders.saveSalesOrder(businessId, userId, orderInput({ salesQuoteId: quoteId }), "draft");
  assert.equal(quotes.getSalesQuote(businessId, userId, quoteId)!.quote.documentStatus, "accepted");
  assert.throws(() => quotes.cancelSalesQuote(businessId, userId, quoteId), /cannot be cancelled|linked to order/, "a quote with a live order can't be cancelled");

  const second = orders.saveSalesOrder(businessId, userId, orderInput(), "draft");
  orders.saveSalesOrder(businessId, userId, orderInput({ salesQuoteId: quoteId }), "draft", second);
  assert.equal(order(second).order.salesQuoteId, quoteId, "an accepted sales quote takes a further order");

  // Moving both orders off the quote releases it.
  orders.saveSalesOrder(businessId, userId, orderInput({ salesQuoteId: "" }), "draft", first);
  assert.equal(quotes.getSalesQuote(businessId, userId, quoteId)!.quote.documentStatus, "accepted", "still accepted by the second order");
  orders.saveSalesOrder(businessId, userId, orderInput({ salesQuoteId: "" }), "draft", second);
  assert.equal(order(first).order.salesQuoteId, null);
  assert.equal(quotes.getSalesQuote(businessId, userId, quoteId)!.quote.documentStatus, "sent");
});

test("an order's delivered quantity comes from posted delivery notes made from it", () => {
  const location = (sqlite.prepare("SELECT id FROM inventory_locations WHERE is_default = 1 LIMIT 1").get() as { id: string }).id;
  const item = sqlite.prepare("SELECT id, name FROM inventory_items WHERE sku = 'COPPER-CABLE'").get() as { id: string; name: string };
  const supplierId = (sqlite.prepare("SELECT id FROM suppliers LIMIT 1").get() as { id: string }).id;
  saveGoodsReceipt(businessId, userId, {
    supplierId, purchaseOrderId: "", purchaseInvoiceId: "", date: getBusinessTodayIso(), locationId: location, reference: "FLOW-STOCK", projectId: "", notes: "",
    lines: [{ itemId: item.id, description: item.name, quantity: "50", unitCost: "2.00", projectId: "", purchaseOrderLineId: "", purchaseInvoiceLineId: "" }],
  }, "post");

  const orderId = orders.saveSalesOrder(businessId, userId, orderInput({ lines: [{ ...line(), itemId: item.id, quantity: "5" }, line()] }), "issue");
  const itemLine = () => order(orderId).lines.find((l) => l.itemId === item.id)!;
  const ordered = itemLine().quantityMicros;
  assert.deepEqual([itemLine().receivedMicros, itemLine().remainingMicros], [0, ordered]);

  saveDeliveryNote(businessId, userId, {
    customerId, salesInvoiceId: "", salesOrderId: orderId, date: getBusinessTodayIso(), locationId: location, reference: "", projectId: "", notes: "",
    lines: [{ itemId: item.id, description: item.name, quantity: "2", projectId: "", salesInvoiceLineId: "" }],
  }, "post");
  assert.deepEqual([itemLine().receivedMicros, itemLine().remainingMicros], [(ordered * 2) / 5, (ordered * 3) / 5]);
  // A revision would take a new number and lose the delivery, so it is refused.
  assert.throws(() => orders.createSalesOrderRevision(businessId, userId, orderId), /linked to delivery note/);
});

test("a revised quote dates the revision today, keeps the original date for print, and the order links to the revision it came from", async () => {
  const { tradeDocumentRevisionDates } = await import("../../src/modules/documents/engine/trade-document-engine");
  const today = getBusinessTodayIso();
  const quoteInput = { customerId, date: "2026-11-01", expectedDate: "2026-11-16", lines: [line()] } as never;
  const r0 = quotes.saveSalesQuote(businessId, userId, quoteInput, "issue");
  assert.equal(tradeDocumentRevisionDates(quotes.salesQuoteDocument, businessId, userId, r0), null);

  const r1 = quotes.createSalesQuoteRevision(businessId, userId, r0);
  quotes.issueSalesQuote(businessId, userId, r1);
  const r2 = quotes.createSalesQuoteRevision(businessId, userId, r1);
  quotes.issueSalesQuote(businessId, userId, r2);
  const rev = quotes.getSalesQuote(businessId, userId, r2)!.quote;
  assert.equal(rev.quoteDate, today);
  // The 15-day validity moves with the new date.
  assert.equal(rev.expiryDate, new Date(Date.parse(today) + 15 * 86_400_000).toISOString().slice(0, 10));
  // Only the original and the latest date are printed, not R1's.
  assert.deepEqual(tradeDocumentRevisionDates(quotes.salesQuoteDocument, businessId, userId, r2), { originalDate: "2026-11-01", revisedDate: today });

  // Converted (as the convert action does): the order points at R2, not R0 or R1.
  const orderId = orders.saveSalesOrder(businessId, userId, orderInput({ salesQuoteId: r2, reference: rev.quoteNumber }), "draft");
  const linked = order(orderId);
  assert.equal(linked.linkedQuote?.id, r2);
  assert.equal(linked.linkedQuote?.quote_number, rev.quoteNumber);
  assert.ok(rev.quoteNumber.endsWith("-R2"));
  assert.equal(quotes.getSalesQuote(businessId, userId, r2)!.linkedOrders.length, 1);
  for (const older of [r0, r1]) assert.equal(quotes.getSalesQuote(businessId, userId, older)!.linkedOrders.length, 0);
  // A quote with an issued order can't be revised or replaced by an older revision.
  orders.issueSalesOrder(businessId, userId, orderId);
  assert.throws(() => quotes.createSalesQuoteRevision(businessId, userId, r2), /linked to/);
  assert.throws(() => quotes.makeSalesQuoteRevisionCurrent(businessId, userId, r1), /linked to/);
});
