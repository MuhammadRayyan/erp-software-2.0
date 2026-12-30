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
  assert.throws(() => orders.cancelPurchaseOrder(businessId, userId, orderId), /was billed on this order/);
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

test("the bill's Details tab lists its debit notes: posted with the amount used, drafts and voided ones without", () => {
  const billId = plainBill({}, "1000");
  assert.deepEqual(bill(billId).debitNotes, [], "no debit notes yet");
  const debit = (price: string, intent: "draft" | "post") => id(debitNotes.saveDebitNote(businessId, userId, {
    supplierId, purchaseInvoiceId: billId, date: today, currencyCode: "AED",
    lines: [{ description: "Short delivery", quantity: "1", unitPrice: price, expenseAccountId: EXPENSE, taxCodeId: PVAT5, discountType: "none", discountValue: "0" }],
  } as never, intent));
  const posted = debit("100", "post");
  const draft = debit("0.01", "draft");
  const voided = debit("50", "post");
  debitNotes.voidDebitNote(businessId, userId, voided);
  const rows = new Map(bill(billId).debitNotes.map((row) => [row.id, row]));
  assert.equal(rows.size, 3);
  assert.deepEqual([rows.get(posted)!.status, rows.get(posted)!.allocatedMinor], ["posted", 10_500]);
  assert.deepEqual([rows.get(draft)!.status, rows.get(draft)!.allocatedMinor], ["draft", null]);
  assert.equal(rows.get(voided)!.status, "void");
  assert.deepEqual(bill(plainBill()).debitNotes, [], "another bill of the same supplier lists none");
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

test("the order list shows what is billed, with VAT, in the order's currency (posted bills only)", () => {
  const listed = () => new Map(orders.listPurchaseOrders(businessId, userId).map((row) => [row.id, [row.invoicing_status, row.invoiced_minor] as const]));
  const noBills = newOrder([{ description: "x", quantity: "1", unitPrice: "100" }]);
  const draftOrder = newOrder([{ description: "x", quantity: "1", unitPrice: "100" }], {}, "draft");

  // Posted 25% + a draft for the rest + a posted bill then voided: only the posted 25% counts.
  const mixed = newOrder([{ description: "Mixed", quantity: "1", unitPrice: "1000" }]);
  billFromOrder(mixed, "percentage", "25");
  const voided = billFromOrder(mixed, "percentage", "10");
  bills.voidPurchaseInvoice(businessId, userId, voided);
  billFromOrder(mixed, "remaining", "", false, "draft");

  // Billed above the order: counts in full.
  const above = newOrder([{ description: "Above", quantity: "1", unitPrice: "100" }]);
  billFromOrder(above, "remaining");
  billFromOrder(above, "amount", "30");

  // A debit note for the bill's full amount takes it out; a partial one leaves it.
  const debitLine = (price: string) => [{ description: "Returned", quantity: "1", unitPrice: price, expenseAccountId: EXPENSE, taxCodeId: PVAT5, discountType: "none", discountValue: "0" }];
  const fullDebit = newOrder([{ description: "Cancelled", quantity: "1", unitPrice: "400" }]);
  const fullDebitBill = billFromOrder(fullDebit, "remaining");
  debitNotes.saveDebitNote(businessId, userId, { supplierId, purchaseInvoiceId: fullDebitBill, date: today, currencyCode: "AED", lines: debitLine("400") } as never, "post");
  const partDebit = newOrder([{ description: "Damaged", quantity: "1", unitPrice: "400" }]);
  const partDebitBill = billFromOrder(partDebit, "remaining");
  debitNotes.saveDebitNote(businessId, userId, { supplierId, purchaseInvoiceId: partDebitBill, date: today, currencyCode: "AED", lines: debitLine("40") } as never, "post");

  // Reverse charge: self-assessed VAT is not owed to the supplier, so it is not in the billed figure.
  const reverse = newOrder([{ description: "Imported service", quantity: "1", unitPrice: "1000", taxCodeId: REVERSE }]);
  billFromOrder(reverse, "percentage", "50");

  let rows = listed();
  assert.deepEqual(rows.get(noBills), ["not_invoiced", 0]);
  assert.deepEqual(rows.get(draftOrder), ["not_invoiced", 0], "a draft order has nothing billed (the list shows —)");
  assert.deepEqual(rows.get(mixed), ["partly_invoiced", 26_250], "250 + 12.50 VAT; the draft and the void bill do not count");
  assert.deepEqual(rows.get(above), ["invoiced", 13_650], "105 + 31.50: the part above the order counts in full");
  assert.deepEqual(rows.get(fullDebit), ["not_invoiced", 0], "debited in full: out of the order");
  assert.deepEqual(rows.get(partDebit), ["invoiced", 42_000], "a partial debit note leaves the billed figure as it was");
  assert.deepEqual(rows.get(reverse), ["partly_invoiced", 50_000], "half of 1,000, no VAT on top");
  assert.equal(order(reverse).invoicing.amounts.ordered.total, 100_000);
  for (const orderId of [mixed, above, partDebit, reverse]) {
    assert.equal(rows.get(orderId)![1], order(orderId).invoicing.amounts.invoiced.total, "the same figure as the order page");
  }

  // A bill moved from order A to order B changes both rows.
  const orderA = newOrder([{ description: "A", quantity: "1", unitPrice: "1000" }]);
  const orderB = newOrder([{ description: "B", quantity: "1", unitPrice: "1000" }]);
  const moved = plainBill({ purchaseOrderId: orderA }, "300");
  rows = listed();
  assert.deepEqual([rows.get(orderA), rows.get(orderB)], [["partly_invoiced", 31_500], ["not_invoiced", 0]]);
  bills.savePurchaseInvoice(businessId, userId, {
    supplierId, supplierInvoiceNumber: bill(moved).invoice.supplierInvoiceNumber, invoiceDate: today, dueDate: today, currencyCode: "AED", purchaseOrderId: orderB,
    lines: [{ description: "Work", quantity: "1", unitPrice: "300", expenseAccountId: EXPENSE, taxCodeId: PVAT5, discountType: "none", discountValue: "0" }],
  } as never, "post", moved);
  rows = listed();
  assert.deepEqual([rows.get(orderA), rows.get(orderB)], [["not_invoiced", 0], ["partly_invoiced", 31_500]]);

  // A USD order shows its figure in USD (not converted to AED).
  // (Its own supplier: a party's currency follows its latest document.)
  const usdSupplier = createSupplier(businessId, userId, { name: "Overseas Steel Inc" } as never) as unknown as string;
  const usdOrder = newOrder([{ description: "Imported steel", quantity: "1", unitPrice: "1000" }], { supplierId: usdSupplier, currencyCode: "USD", exchangeRateToBase: "3.672500", exchangeRateDate: today, exchangeRateSource: "CBUAE" });
  assert.equal(order(usdOrder).order.currencyCode, "USD");
  billFromOrder(usdOrder, "percentage", "40");
  const usdRow = orders.listPurchaseOrders(businessId, userId).find((row) => row.id === usdOrder)!;
  assert.deepEqual([usdRow.currency_code, usdRow.invoicing_status, usdRow.invoiced_minor], ["USD", "partly_invoiced", 42_000], "USD 400 + 20 VAT");

  // Pickers skip the billing work: nothing billed is reported.
  const picker = orders.listPurchaseOrders(businessId, userId, { withInvoicing: false }).find((row) => row.id === mixed)!;
  assert.deepEqual([picker.invoicing_status, picker.invoiced_minor], ["not_invoiced", 0]);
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

test("the purchase quote page lists its orders with what each is billed", () => {
  const quoteId = id(quotes.savePurchaseQuote(businessId, userId, { supplierId, date: today, lines: [poLine({ description: "Lots", quantity: "1", unitPrice: "3000" })] } as never, "issue"));
  const lot1 = newOrder([{ description: "Lot 1", quantity: "1", unitPrice: "1000" }], { purchaseQuoteId: quoteId });
  const lot2 = newOrder([{ description: "Lot 2", quantity: "1", unitPrice: "1000" }], { purchaseQuoteId: quoteId });
  const draftLot = newOrder([{ description: "Lot 3", quantity: "1", unitPrice: "1000" }], { purchaseQuoteId: quoteId }, "draft");
  const cancelledLot = newOrder([{ description: "Dropped", quantity: "1", unitPrice: "1000" }], { purchaseQuoteId: quoteId });
  orders.cancelPurchaseOrder(businessId, userId, cancelledLot);
  billFromOrder(lot1, "remaining");
  billFromOrder(lot1, "amount", "100"); // above the order
  billFromOrder(lot2, "percentage", "50", false, "draft");
  const linked = quotes.getPurchaseQuote(businessId, userId, quoteId)!.linkedOrders;
  assert.deepEqual(
    linked.map((o) => [o.id, o.date, o.status, o.invoicing_status, o.total_minor, o.invoiced_minor]),
    [
      [lot1, today, "closed", "invoiced", 105_000, 115_500],
      [lot2, today, "issued", "not_invoiced", 105_000, 0],
      [draftLot, today, "draft", "not_invoiced", 105_000, 0],
    ],
    "oldest first; the cancelled order is left out; the bill above the order counts; a draft bill does not",
  );
  assert.equal(linked[0].invoiced_minor, order(lot1).invoicing.amounts.invoiced.total, "the same figure as the order page");
});

test("goods: a closed order still receives; editing it after a receipt keeps the receipt's lines; no quantity limits", () => {
  const unitId = sqlite.prepare("SELECT id FROM units_of_measure LIMIT 1").pluck().get() as string;
  const itemId = id(saveInventoryItem(businessId, userId, { trackStock: true, sku: "STEEL-12", name: "Steel bar 12mm", unitId, salesPrice: "20.00", purchasePrice: "10.00", salesAccountId: "acct-sales-4000", inventoryAssetAccountId: "acct-inventory-1210", costOfSalesAccountId: "acct-cost-sales-5000", isActive: true } as never));
  const otherItem = id(saveInventoryItem(businessId, userId, { trackStock: true, sku: "STEEL-16", name: "Steel bar 16mm", unitId, salesPrice: "30.00", purchasePrice: "15.00", salesAccountId: "acct-sales-4000", inventoryAssetAccountId: "acct-inventory-1210", costOfSalesAccountId: "acct-cost-sales-5000", isActive: true } as never));
  const location = getDefaultInventoryLocation(businessId, userId)!;
  const orderId = newOrder([{ itemId, description: "Steel bar 12mm", quantity: "10", unitPrice: "10" }]);
  billFromOrder(orderId, "remaining");
  assert.equal(order(orderId).order.status, "closed", "billed in full before the goods arrived");
  if (getItemsToReceiveReport) assert.ok(getItemsToReceiveReport(businessId, userId).some((row: { document_id: string }) => row.document_id === orderId), "still listed as to receive");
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
  // More than ordered is accepted (as in Manager) and shown as over-received.
  saveGoodsReceipt(businessId, userId, { supplierId, purchaseOrderId: orderId, date: today, locationId: location.id, lines: [{ ...line, quantity: "3" }] } as never, "post");
  assert.deepEqual([order(orderId).lines[0].receivedMicros, order(orderId).lines[0].remainingMicros, order(orderId).fulfilment.surplusMicros], [110_000, 0, 10_000]);
  // Removing an item that was received is allowed now: its receipts stay, counted as over-received.
  editOrder(orderId, [{ itemId: otherItem, description: "Steel bar 16mm", quantity: "5", unitPrice: "15" }]);
  const without = order(orderId);
  assert.deepEqual(without.lines.map((l) => [l.itemId, l.receivedMicros]), [[otherItem, 0]]);
  assert.equal(without.fulfilment.surplusMicros, 110_000, "all 11 bars received are beyond the order now");
  assert.equal(without.fulfilment.documents.length, 3, "the receipts still count on the order");
  const detached = sqlite.prepare("SELECT COUNT(*) FROM goods_receipt_lines grl INNER JOIN goods_receipts gr ON gr.id = grl.goods_receipt_id WHERE gr.purchase_order_id = ? AND grl.purchase_order_line_id IS NULL").pluck().get(orderId);
  assert.equal(detached, 3, "the removed line's receipt lines are detached, not deleted");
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

test("a bill debited in full can't come back on a cancelled order (voiding or reducing the debit note)", () => {
  const orderId = newOrder([{ description: "Valves", quantity: "1", unitPrice: "400" }]);
  const bill = billFromOrder(orderId, "remaining");
  const lines = (price: string) => [{ description: "Order cancelled", quantity: "1", unitPrice: price, expenseAccountId: EXPENSE, taxCodeId: PVAT5, discountType: "none", discountValue: "0" }];
  const note = id(debitNotes.saveDebitNote(businessId, userId, { supplierId, purchaseInvoiceId: bill, date: today, currencyCode: "AED", lines: lines("400") } as never, "post"));
  assert.equal(order(orderId).order.status, "issued");
  orders.cancelPurchaseOrder(businessId, userId, orderId);
  assert.throws(() => debitNotes.voidDebitNote(businessId, userId, note), /would count again on PO-\d+, which has been cancelled/);
  assert.throws(() => debitNotes.saveDebitNote(businessId, userId, { supplierId, purchaseInvoiceId: bill, date: today, currencyCode: "AED", lines: lines("40") } as never, "post", note), /would count again/);
  assert.equal(order(orderId).order.status, "cancelled");
});
