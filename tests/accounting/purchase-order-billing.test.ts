import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";

// Purchase orders are billed in parts like sales orders (business schema v76):
// posted bills close the order, drafts don't; a closed order can be billed
// above its amount and edited; references hold the supplier's numbers.
Object.assign(process.env, {
  ERP_DATA_DIR: mkdtempSync(path.join(tmpdir(), "modern-erp-po-billing-")),
  BETTER_AUTH_SECRET: "e2e-secret-po-billing",
  NODE_ENV: "test",
});

const { seedDemoData } = await import("../../src/core/db/seed");
const { getBusinessDb } = await import("../../src/core/db/business");
const { createSupplier } = await import("../../src/modules/suppliers/supplier-service");
const quotes = await import("../../src/modules/purchase-quotes/purchase-quote-service");
const quoteActions = await import("../../src/modules/purchase-quotes/purchase-quote-service");
const orders = await import("../../src/modules/purchase-orders/purchase-order-service");
const bills = await import("../../src/modules/purchase-invoices/purchase-invoice-service");
const debitNotes = await import("../../src/modules/debit-notes/debit-note-service");
const payments = await import("../../src/modules/supplier-payments/supplier-payment-service");
const { saveGoodsReceipt, goodsReceiptLinesFromSource } = await import("../../src/modules/inventory/goods-receipt-service");
const { getDefaultInventoryLocation } = await import("../../src/modules/inventory/inventory-location-service");
const { saveInventoryItem } = await import("../../src/modules/inventory/inventory-item-service");
const { getItemsToReceiveReport } = await import("../../src/modules/inventory/inventory-report-service").catch(() => ({ getItemsToReceiveReport: undefined }));
const { migratePurchaseOrderBilling } = await import("../../src/core/db/business-migrations");
const { buildDocumentTemplateData } = await import("../../src/modules/document-templates/document-data-extractor");
const { getBusinessTodayIso } = await import("../../src/core/format");

const seeded = await seedDemoData();
const businessId = seeded.business.id;
const userId = seeded.admin.id;
const { sqlite } = getBusinessDb(businessId, userId);
const PVAT5 = "tax-uae-vat-5-purchases";
const REVERSE = "tax-reverse-charge-purchases";
const EXPENSE = (sqlite.prepare("SELECT id FROM accounts WHERE type = 'expense' LIMIT 1").get() as { id: string }).id;
const supplierId = createSupplier(businessId, userId, { name: "Gulf Steel Trading LLC" } as never) as unknown as string;
const otherSupplier = createSupplier(businessId, userId, { name: "Another Supplier LLC" } as never) as unknown as string;
const today = getBusinessTodayIso();
const id = (value: unknown) => (typeof value === "string" ? value : (value as { id: string }).id);

type Line = { description: string; quantity: string; unitPrice: string; taxCodeId?: string; itemId?: string };
const poLine = (l: Line) => ({ discountType: "none", discountValue: "0", taxCodeId: PVAT5, ...l });
const newOrder = (lines: Line[], extra: Record<string, unknown> = {}, intent: "issue" | "draft" = "issue") =>
  id(orders.savePurchaseOrder(businessId, userId, { supplierId, date: today, lines: lines.map(poLine), ...extra } as never, intent));
const editOrder = (orderId: string, lines: Line[], extra: Record<string, unknown> = {}) =>
  orders.savePurchaseOrder(businessId, userId, { supplierId, date: today, lines: lines.map(poLine), ...extra } as never, "issue", orderId);
const order = (orderId: string) => orders.getPurchaseOrder(businessId, userId, orderId)!;
const bill = (billId: string) => bills.getPurchaseInvoice(businessId, userId, billId)!;
let billNo = 0;
/** A bill from the order's dialog choice, as the bill form would save it once the supplier's invoice number is typed in. */
const billFromOrder = (orderId: string, mode: "remaining" | "percentage" | "amount", value = "", amountIncludesVat = false, intent: "draft" | "post" = "post") => {
  const part = orders.purchaseOrderBillInput(businessId, userId, orderId, { mode, value, amountIncludesVat });
  const header = order(orderId).order;
  return id(bills.savePurchaseInvoice(businessId, userId, {
    supplierId: header.supplierId, supplierInvoiceNumber: `SUP-INV-${++billNo}`, invoiceDate: today, dueDate: today, currencyCode: header.currencyCode,
    purchaseOrderId: orderId, amountsIncludeTax: header.amountsIncludeTax,
    documentDiscountType: part.documentDiscountType, documentDiscountValue: part.documentDiscountValue,
    lines: part.lines.map((line) => ({ ...line, expenseAccountId: EXPENSE })),
  } as never, intent));
};
const plainBill = (extra: Record<string, unknown> = {}, price = "100", intent: "draft" | "post" = "post", description = "Work") =>
  id(bills.savePurchaseInvoice(businessId, userId, {
    supplierId, supplierInvoiceNumber: `SUP-INV-${++billNo}`, invoiceDate: today, dueDate: today, currencyCode: "AED",
    lines: [{ description, quantity: "1", unitPrice: price, expenseAccountId: EXPENSE, taxCodeId: PVAT5, discountType: "none", discountValue: "0" }], ...extra,
  } as never, intent));

test("50% advance, 40% midway and the rest: drafts never close the order, posted bills do", () => {
  const orderId = newOrder([{ description: "Steel beams", quantity: "1", unitPrice: "50000" }], { reference: "GST-Q-881" });
  assert.equal(order(orderId).invoicing.status, "not_invoiced");
  const first = billFromOrder(orderId, "percentage", "50", false, "draft");
  assert.deepEqual([bill(first).invoice.subtotalMinor, bill(first).invoice.totalMinor], [2_500_000, 2_625_000]);
  assert.deepEqual([bill(first).lines[0].quantityMicros, bill(first).lines[0].unitPriceMinor], [10_000, 2_500_000], "a lump sum stays 1 unit at half the price");
  assert.equal(bill(first).invoice.reference, null, "our PO number is the link, not copied into the bill's reference");
  let inv = order(orderId).invoicing;
  assert.deepEqual([inv.status, inv.inDraftMinor, inv.remainingMinor], ["not_invoiced", 2_500_000, 2_500_000], "a draft is held back, not invoiced");
  bills.postPurchaseInvoiceDoc(businessId, userId, first);
  billFromOrder(orderId, "amount", "21000", true);
  inv = order(orderId).invoicing;
  assert.deepEqual([inv.status, inv.invoicedMinor, inv.remainingMinor], ["partly_invoiced", 4_500_000, 500_000]);
  assert.equal(order(orderId).order.status, "issued");
  billFromOrder(orderId, "remaining");
  const done = order(orderId);
  assert.deepEqual([done.order.status, done.order.closedByInvoicing, done.invoicing.status], ["closed", true, "invoiced"]);
  assert.deepEqual(done.invoicing.amounts.invoiced, { net: 5_000_000, vat: 250_000, total: 5_250_000 });
  assert.equal(done.relatedInvoices.length, 3);
  // The list shows it too.
  assert.equal(orders.listPurchaseOrders(businessId, userId).find((row) => row.id === orderId)?.invoicing_status, "invoiced");
});

test("a closed order is billed above its amount and edited: a variation reopens it and the rest is its own line", () => {
  const lines = [{ description: "Scaffolding hire", quantity: "1", unitPrice: "10000" }];
  const orderId = newOrder(lines);
  billFromOrder(orderId, "remaining");
  assert.equal(order(orderId).order.status, "closed");
  // Extra work billed on the closed order: stays linked, shown above the order.
  const extra = billFromOrder(orderId, "amount", "1000");
  assert.equal(bill(extra).invoice.purchaseOrderId, orderId);
  assert.equal(order(orderId).invoicing.aboveOrderMinor, 100_000);
  bills.voidPurchaseInvoice(businessId, userId, extra);
  // A variation: edit the closed order (allowed now); it reopens with exactly the new line left.
  editOrder(orderId, [...lines, { description: "Extra platform", quantity: "1", unitPrice: "2000" }]);
  assert.equal(order(orderId).order.status, "issued", "more work reopens the order");
  assert.equal(order(orderId).invoicing.remainingMinor, 200_000);
  const variation = billFromOrder(orderId, "remaining");
  assert.deepEqual(bill(variation).lines.map((l) => [l.description, l.unitPriceMinor]), [["Extra platform", 200_000]], "only the new line");
  assert.equal(order(orderId).order.status, "closed");
  // Lowering the order below what is billed keeps it closed (the difference is above the order).
  editOrder(orderId, [{ description: "Scaffolding hire", quantity: "1", unitPrice: "9000" }]);
  assert.deepEqual([order(orderId).order.status, order(orderId).invoicing.aboveOrderMinor], ["closed", 300_000]);
});

test("closing by hand, voiding and deleting: the status follows the bills", () => {
  const orderId = newOrder([{ description: "Cement", quantity: "10", unitPrice: "100" }]);
  const half = billFromOrder(orderId, "percentage", "50");
  assert.equal(bills.getPurchaseInvoice(businessId, userId, half)!.lines[0].quantityMicros, 50_000, "5 of 10 bags");
  orders.closePurchaseOrder(businessId, userId, orderId);
  assert.equal(order(orderId).order.status, "closed");
  bills.voidPurchaseInvoice(businessId, userId, half);
  assert.equal(order(orderId).order.status, "issued", "an order with no live bill reopens");
  const draft = billFromOrder(orderId, "remaining", "", false, "draft");
  assert.equal(order(orderId).invoicing.remainingMinor, 0);
  assert.equal(order(orderId).order.status, "issued", "a draft never closes the order");
  bills.deletePurchaseInvoice(businessId, userId, draft);
  assert.equal(order(orderId).invoicing.remainingMinor, 100_000);
  // Closed by hand with a part billed: stays closed until it is edited.
  billFromOrder(orderId, "percentage", "50");
  orders.closePurchaseOrder(businessId, userId, orderId);
  editOrder(orderId, [{ description: "Cement", quantity: "12", unitPrice: "100" }]);
  assert.equal(order(orderId).order.status, "issued", "editing a hand-closed order reopens it");
  // Cancelling an order that has bills is refused.
  assert.throws(() => orders.cancelPurchaseOrder(businessId, userId, orderId), /purchase invoice/);
});

test("debit notes: one for the bill's full amount takes it out of the order; a partial one is only debited", () => {
  const orderId = newOrder([{ description: "Pipes", quantity: "1", unitPrice: "4000" }]);
  const full = billFromOrder(orderId, "remaining");
  assert.equal(order(orderId).order.status, "closed");
  const partial = id(debitNotes.saveDebitNote(businessId, userId, {
    supplierId, purchaseInvoiceId: full, date: today, currencyCode: "AED",
    lines: [{ description: "Damaged pipes", quantity: "1", unitPrice: "500", expenseAccountId: EXPENSE, taxCodeId: PVAT5, discountType: "none", discountValue: "0" }],
  } as never, "post"));
  let record = order(orderId);
  assert.deepEqual([record.order.status, record.invoicing.invoicedMinor], ["closed", 400_000], "a partial debit note does not reopen");
  assert.equal(record.relatedInvoices[0].debited_minor, 52_500);
  assert.equal(record.relatedInvoices[0].balance_minor, 420_000 - 52_500);
  debitNotes.voidDebitNote(businessId, userId, partial);
  const cancel = id(debitNotes.saveDebitNote(businessId, userId, {
    supplierId, purchaseInvoiceId: full, date: today, currencyCode: "AED",
    lines: [{ description: "Order cancelled", quantity: "1", unitPrice: "4000", expenseAccountId: EXPENSE, taxCodeId: PVAT5, discountType: "none", discountValue: "0" }],
  } as never, "post"));
  record = order(orderId);
  assert.deepEqual([record.order.status, record.invoicing.invoicedMinor, record.relatedInvoices[0].payment_status], ["issued", 0, "debited"], "debited in full: out of the order");
  debitNotes.voidDebitNote(businessId, userId, cancel);
  assert.equal(order(orderId).order.status, "closed", "voiding the debit note brings the bill back");
});

test("payments show on the order: paid and still owed", () => {
  const orderId = newOrder([{ description: "Rebar", quantity: "1", unitPrice: "2000" }]);
  const billId = billFromOrder(orderId, "remaining");
  const bank = (sqlite.prepare("SELECT ledger_account_id AS id FROM bank_accounts LIMIT 1").get() as { id: string } | undefined)?.id
    ?? (sqlite.prepare("SELECT id FROM accounts WHERE id = 'acct-cash-1000'").get() as { id: string }).id;
  payments.createSupplierPayment(businessId, userId, { supplierId, date: today, bankAccountId: bank, amount: "1000", currencyCode: "AED", allocations: [{ invoiceId: billId, amount: "1000" }] } as never);
  const row = order(orderId).relatedInvoices[0];
  assert.deepEqual([row.paid_minor, row.balance_minor, row.payment_status], [100_000, 110_000, "partially_paid"]);
});

test("links: the order is chosen, never read from a reference; wrong orders are refused", () => {
  const orderId = newOrder([{ description: "Bolts", quantity: "1", unitPrice: "300" }]);
  const orderNumber = order(orderId).order.orderNumber;
  const typed = plainBill({ reference: orderNumber });
  assert.equal(bill(typed).invoice.purchaseOrderId, null, "a PO number typed in the reference does not link");
  assert.equal(order(orderId).invoicing.invoiceCount, 0);
  assert.throws(() => plainBill({ supplierId: otherSupplier, purchaseOrderId: orderId }), /belongs to another supplier/);
  const draft = newOrder([{ description: "x", quantity: "1", unitPrice: "1" }], {}, "draft");
  assert.throws(() => plainBill({ purchaseOrderId: draft }), /is a draft/);
  const cancelled = newOrder([{ description: "x", quantity: "1", unitPrice: "1" }]);
  orders.cancelPurchaseOrder(businessId, userId, cancelled);
  assert.throws(() => plainBill({ purchaseOrderId: cancelled }), /is cancelled/);
  // A bill already on an order can't be moved to another supplier.
  const linked = plainBill({ purchaseOrderId: orderId });
  const current = bill(linked).invoice;
  assert.throws(() => bills.savePurchaseInvoice(businessId, userId, {
    supplierId: otherSupplier, supplierInvoiceNumber: current.supplierInvoiceNumber, invoiceDate: today, dueDate: today, currencyCode: "AED", purchaseOrderId: orderId,
    lines: [{ description: "Work", quantity: "1", unitPrice: "100", expenseAccountId: EXPENSE, taxCodeId: PVAT5, discountType: "none", discountValue: "0" }],
  } as never, "post", linked), /another supplier|payments/);
  // A duplicate keeps the reference, not the order.
  const copy = id(bills.duplicatePurchaseInvoice(businessId, userId, linked));
  assert.equal(bill(copy).invoice.purchaseOrderId, null);
});

test("the purchase invoice list shows each bill's order and finds bills by order number", () => {
  const orderId = newOrder([{ description: "Listed", quantity: "1", unitPrice: "100" }]);
  const orderNumber = order(orderId).order.orderNumber;
  const billId = billFromOrder(orderId, "remaining");
  const row = bills.listPurchaseInvoices(businessId, userId).find((r) => r.id === billId)!;
  assert.deepEqual([row.purchase_order_id, row.order_number], [orderId, orderNumber]);
  assert.deepEqual(bills.listPurchaseInvoices(businessId, userId, { q: orderNumber }).map((r) => r.id), [billId]);
  assert.ok(bills.listPurchaseInvoices(businessId, userId, { sort: "orderNumber", dir: "asc" }).length > 0);
});

test("a supplier's quote is ordered in parts: several orders, its quote number carried as the supplier reference", () => {
  const quoteId = id(quotes.savePurchaseQuote(businessId, userId, {
    supplierId, date: today, reference: "GST/Q/2026/114",
    lines: [poLine({ description: "Batch 1", quantity: "1", unitPrice: "6000" }), poLine({ description: "Batch 2", quantity: "1", unitPrice: "4000" })],
  } as never, "issue"));
  const quoteNumber = quotes.getPurchaseQuote(businessId, userId, quoteId)!.quote.quoteNumber;
  const first = newOrder([{ description: "Batch 1", quantity: "1", unitPrice: "6000" }], { purchaseQuoteId: quoteId, reference: "GST/Q/2026/114" });
  assert.equal(quoteActions.getPurchaseQuote(businessId, userId, quoteId)!.quote.documentStatus, "accepted");
  const second = newOrder([{ description: "Batch 2", quantity: "1", unitPrice: "4000" }], { purchaseQuoteId: quoteId });
  const linked = quotes.getPurchaseQuote(businessId, userId, quoteId)!.linkedOrders;
  assert.deepEqual(linked.map((row) => row.id), [first, second], "both orders, oldest first");
  assert.deepEqual(linked.map((row) => row.total_minor), [630_000, 420_000]);
  // Typing our quote number in a PO's supplier reference never links it.
  const typed = newOrder([{ description: "x", quantity: "1", unitPrice: "1" }], { reference: quoteNumber });
  assert.equal(order(typed).order.purchaseQuoteId, null);
  // A cancelled quote takes no order.
  const cancelledQuote = id(quotes.savePurchaseQuote(businessId, userId, { supplierId, date: today, lines: [poLine({ description: "y", quantity: "1", unitPrice: "1" })] } as never, "issue"));
  quotes.cancelPurchaseQuote(businessId, userId, cancelledQuote);
  assert.throws(() => newOrder([{ description: "y", quantity: "1", unitPrice: "1" }], { purchaseQuoteId: cancelledQuote }), /cancelled purchase quote/);
});

test("goods: a closed order still receives; editing it after a receipt keeps the receipt's lines", () => {
  const unitId = sqlite.prepare("SELECT id FROM units_of_measure LIMIT 1").pluck().get() as string;
  const itemId = id(saveInventoryItem(businessId, userId, { sku: "STEEL-12", name: "Steel bar 12mm", unitId, salesPrice: "20.00", purchasePrice: "10.00", salesAccountId: "acct-sales-4000", inventoryAssetAccountId: "acct-inventory-1210", costOfSalesAccountId: "acct-cost-sales-5000", isActive: true } as never));
  const otherItem = id(saveInventoryItem(businessId, userId, { sku: "STEEL-16", name: "Steel bar 16mm", unitId, salesPrice: "30.00", purchasePrice: "15.00", salesAccountId: "acct-sales-4000", inventoryAssetAccountId: "acct-inventory-1210", costOfSalesAccountId: "acct-cost-sales-5000", isActive: true } as never));
  const location = getDefaultInventoryLocation(businessId, userId)!;
  const orderId = newOrder([{ itemId, description: "Steel bar 12mm", quantity: "10", unitPrice: "10" }]);
  billFromOrder(orderId, "remaining");
  assert.equal(order(orderId).order.status, "closed", "billed in full before the goods arrived");
  if (getItemsToReceiveReport) assert.ok(getItemsToReceiveReport(businessId, userId).some((row: { purchase_order_id: string }) => row.purchase_order_id === orderId), "still listed as to receive");
  const [line] = goodsReceiptLinesFromSource(businessId, userId, { orderId });
  assert.ok(line, "a closed order's lines can be received");
  saveGoodsReceipt(businessId, userId, { supplierId, purchaseOrderId: orderId, date: today, locationId: location.id, reference: "DN-7781", lines: [{ ...line, quantity: "6" }] } as never, "post");
  assert.equal(order(orderId).lines[0].receivedMicros, 60_000);
  // Edit after the receipt (was refused before v76): another item added, the received line stays linked.
  editOrder(orderId, [{ itemId, description: "Steel bar 12mm", quantity: "10", unitPrice: "10" }, { itemId: otherItem, description: "Steel bar 16mm", quantity: "5", unitPrice: "15" }]);
  const edited = order(orderId);
  assert.deepEqual(edited.lines.map((l) => l.receivedMicros), [60_000, 0]);
  assert.equal(edited.order.status, "issued", "the new item reopens it");
  // A receipt entered before the edit (naming the old order line) is taken as the same item's line.
  saveGoodsReceipt(businessId, userId, { supplierId, purchaseOrderId: orderId, date: today, locationId: location.id, reference: "DN-7790", lines: [{ ...line, quantity: "2" }] } as never, "post");
  assert.deepEqual(order(orderId).lines.map((l) => l.receivedMicros), [80_000, 0]);
  assert.throws(() => saveGoodsReceipt(businessId, userId, { supplierId, purchaseOrderId: orderId, date: today, locationId: location.id, lines: [{ ...line, quantity: "3" }] } as never, "post"), /exceeds the remaining/, "still no more than ordered");
  // Removing an item that was received is refused.
  assert.throws(() => editOrder(orderId, [{ itemId: otherItem, description: "Steel bar 16mm", quantity: "5", unitPrice: "15" }]), /was received on/);
  assert.equal(order(orderId).lines.length, 2, "nothing changed");
});

test("reverse charge: an amount including VAT on a self-assessed order is the amount itself", () => {
  const orderId = newOrder([{ description: "Imported consulting", quantity: "1", unitPrice: "10000", taxCodeId: REVERSE }]);
  const header = order(orderId).order;
  assert.equal(header.totalMinor, header.subtotalMinor, "self-assessed VAT is not added to the total");
  const part = orders.purchaseOrderBillInput(businessId, userId, orderId, { mode: "amount", value: "4000", amountIncludesVat: true });
  assert.deepEqual([part.preview.net, part.preview.total], [400_000, 400_000]);
});

test("PDFs carry the supplier's numbers and our order", () => {
  const orderId = newOrder([{ description: "Paint", quantity: "1", unitPrice: "100" }], { reference: "SUPP-SO-55" });
  const billId = billFromOrder(orderId, "remaining");
  const poData = buildDocumentTemplateData(businessId, userId, "Test", "AED", "purchase-order", orderId).data;
  assert.deepEqual(poData.references, [{ label: "Your ref.", value: "SUPP-SO-55" }]);
  const billData = buildDocumentTemplateData(businessId, userId, "Test", "AED", "purchase-invoice", billId).data;
  assert.deepEqual(billData.references?.map((r) => r.label), ["Supplier invoice no.", "PO no."]);
});

test("v76 data fix: our numbers leave purchase references; issued orders already billed in full close", () => {
  const quoteId = id(quotes.savePurchaseQuote(businessId, userId, { supplierId, date: today, reference: "SUPQ-9", lines: [poLine({ description: "Old", quantity: "1", unitPrice: "500" })] } as never, "issue"));
  const quoteNumber = quotes.getPurchaseQuote(businessId, userId, quoteId)!.quote.quoteNumber;
  const orderId = newOrder([{ description: "Old", quantity: "1", unitPrice: "500" }], { purchaseQuoteId: quoteId });
  const orderNumber = order(orderId).order.orderNumber;
  const fullBill = plainBill({ purchaseOrderId: orderId }, "500");
  const partOrder = newOrder([{ description: "Part", quantity: "1", unitPrice: "1000" }]);
  plainBill({ purchaseOrderId: partOrder }, "400");
  const closedByHand = newOrder([{ description: "Closed", quantity: "1", unitPrice: "100" }]);
  orders.closePurchaseOrder(businessId, userId, closedByHand);
  // How v75 left them: our quote number on the order, the PO number on the bill, never closed by billing.
  sqlite.prepare("UPDATE purchase_orders SET status = 'issued', closed_by_invoicing = 0, reference = ? WHERE id = ?").run(quoteNumber, orderId);
  sqlite.prepare("UPDATE purchase_orders SET status = 'issued', closed_by_invoicing = 0 WHERE id = ?").run(partOrder);
  sqlite.prepare("UPDATE purchase_orders SET closed_by_invoicing = 0 WHERE id = ?").run(closedByHand);
  sqlite.prepare("UPDATE purchase_invoices SET reference = ? WHERE id = ?").run(orderNumber, fullBill);

  migratePurchaseOrderBilling(sqlite);
  migratePurchaseOrderBilling(sqlite); // runs twice safely

  assert.equal(order(orderId).order.reference, "SUPQ-9", "the supplier's quote number takes the place of ours");
  assert.equal(bill(fullBill).invoice.reference, null);
  assert.deepEqual([order(orderId).order.status, order(orderId).order.closedByInvoicing], ["closed", true]);
  assert.equal(order(partOrder).order.status, "issued", "part billed: stays open");
  assert.deepEqual([order(closedByHand).order.status, order(closedByHand).order.closedByInvoicing], ["closed", false]);
});
