import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test, { afterEach } from "node:test";
import { approvalTest } from "../support/approvals";

// A purchase invoice made from a goods receipt: received quantities at the
// order's prices, one receipt on one bill, and stock that takes the bill's
// cost when it is posted. Stock value and the inventory account must agree
// afterwards wherever nothing stands in the way.

const { seedDemoData } = await import("../../src/core/db/seed");
const { getBusinessDb } = await import("../../src/core/db/business");
const { getSystemDb } = await import("../../src/core/db/system");
const { memberships, users } = await import("../../src/core/db/system-schema");
const { getBusinessTodayIso } = await import("../../src/core/format");
const { addDaysIso } = await import("../../src/core/dates");
const { createSupplier } = await import("../../src/modules/suppliers/supplier-service");
const { createProject } = await import("../../src/modules/projects/project-service");
const { createCustomer } = await import("../../src/modules/customers/customer-service");
const { saveInventoryItem, getInventoryItem } = await import("../../src/modules/inventory/inventory-item-service");
const { saveCurrency, saveExchangeRate } = await import("../../src/modules/currency/exchange-rate");
const { setFinancialLockDate } = await import("../../src/modules/accounting/services/financial-lock-service");
const approvals = await import("../../src/modules/approvals/approval-service");
const quotes = await import("../../src/modules/purchase-quotes/purchase-quote-service");
const orders = await import("../../src/modules/purchase-orders/purchase-order-service");
const bills = await import("../../src/modules/purchase-invoices/purchase-invoice-service");
const { goodsReceiptBillInput } = await import("../../src/modules/purchase-invoices/bill-from-receipt");
const { purchaseInvoiceInputSchema } = await import("../../src/modules/purchase-invoices/purchase-invoice-input");
const { cancelOrCorrectInvoice } = await import("../../src/modules/documents/engine/cancel-or-correct");
const { recodeSelectedLines } = await import("../../src/modules/accounting/services/find-and-recode-service");
const debitNotes = await import("../../src/modules/debit-notes/debit-note-service");
const receipts = await import("../../src/modules/inventory/goods-receipt-service");
const deliveries = await import("../../src/modules/inventory/delivery-note-service");
const formData = await import("../../src/modules/inventory/stock-document-form-data");
const { listDocuments } = await import("../../src/modules/documents/lists/document-list-sources");
const { getDocumentViewData } = await import("../../src/modules/document-templates/document-data-extractor");

const seeded = await seedDemoData();
const businessId = seeded.business.id;
const userId = seeded.admin.id;
const { sqlite } = getBusinessDb(businessId, userId);
const pluck = <T>(sql: string, ...params: unknown[]) => sqlite.prepare(sql).pluck().get(...params) as T;
const idOf = (value: unknown) => (typeof value === "string" ? value : (value as { id: string }).id);
const today = getBusinessTodayIso();
const EXPENSE = "acct-purchases-6100";
const INVENTORY = "acct-inventory-1210";
const VAT = "tax-uae-vat-5-purchases";
const location = pluck<string>("SELECT id FROM inventory_locations WHERE is_active = 1 LIMIT 1");
const unitId = pluck<string>("SELECT id FROM units_of_measure LIMIT 1");
const newSupplier = (name: string, currency = "AED") => idOf(createSupplier(businessId, userId, { name, defaultCurrencyCode: currency } as never));
const supplierId = newSupplier("Receipt Supplier LLC");
const customerId = idOf(createCustomer(businessId, userId, { name: "Receipt Customer", isActive: true } as never));
const projectId = idOf(createProject(businessId, userId, { name: "Tower", code: "TWR", customerId, status: "active" } as never));
const newItem = (name: string, purchasePrice = "10") => idOf(saveInventoryItem(businessId, userId, {
  trackStock: true,
  sku: `BFR-${randomUUID().slice(0, 6)}`, name, unitId, salesPrice: "20", purchasePrice,
  salesAccountId: "acct-sales-4000", inventoryAssetAccountId: INVENTORY, costOfSalesAccountId: "acct-cost-sales-5000", isActive: true,
} as never));
saveCurrency(businessId, userId, { code: "USD", name: "US Dollar", symbol: "$", minorUnit: 2, isActive: true } as never);
const yesterday = addDaysIso(today, -1);
for (const [rateDate, rateToBase] of [[today, "3.672500"], [yesterday, "3.700000"]]) saveExchangeRate(businessId, userId, { currencyCode: "USD", rateDate, rateToBase, source: "CBUAE", sourceReference: "receipt test" } as never);
const USD = { currencyCode: "USD", exchangeRateToBase: "3.672500", exchangeRateDate: today, exchangeRateSource: "CBUAE" };

type Line = { itemId?: string; description: string; quantity: string; unitPrice?: string; [key: string]: unknown };
const priced = (line: Line) => ({ discountType: "none", discountValue: "0", unitPrice: "10", taxCodeId: VAT, ...line });
const newOrder = (lines: Line[], extra: object = {}) => idOf(orders.savePurchaseOrder(businessId, userId, { supplierId, date: today, lines: lines.map(priced), ...extra } as never, "issue"));
/** Receives on an order (or freely) as the form does; `quantities` per offered line, null leaves a line out. */
let clock = Date.parse("2026-01-01T00:00:00.000Z");
const back = (table: string, documentId: string) => sqlite.prepare(`UPDATE ${table} SET created_at = ? WHERE id = ?`).run(new Date((clock += 1_000)).toISOString(), documentId);
const receive = (source: { orderId?: string; quoteId?: string }, quantities: (string | null)[], extra: object = {}, intent: "draft" | "post" = "post") => {
  const input = formData.newGoodsReceiptInput(businessId, userId, source);
  const receiptId = receipts.saveGoodsReceipt(businessId, userId, { ...input, locationId: location, lines: input.lines.flatMap((line, index) => (quantities[index] === null ? [] : [{ ...line, quantity: quantities[index] ?? line.quantity }])), ...extra } as never, intent);
  // Two saves can share a millisecond here, never in use: the receipt is the older one.
  back("goods_receipts", receiptId);
  return receiptId;
};
const receiveFree = (lines: (Line & { unitCost?: string })[], extra: object = {}) => {
  const receiptId = receipts.saveGoodsReceipt(businessId, userId, { supplierId, date: today, locationId: location, lines: lines.map((line) => ({ unitCost: "10", ...line })), ...extra } as never, "post");
  back("goods_receipts", receiptId);
  return receiptId;
};
let billNo = 0;
/** The bill form as it opens from the receipt, with the supplier's number typed in. */
const formOf = (receiptId: string, extra: object = {}) => {
  const prefill = goodsReceiptBillInput(businessId, userId, receiptId);
  return { ...prefill.initial, invoiceDate: today, dueDate: today, supplierInvoiceNumber: `SI-${++billNo}`, lines: prefill.lines.map((line) => ({ ...line, expenseAccountId: EXPENSE, taxCodeId: line.taxCodeId || VAT })), ...extra };
};
const billReceipt = (receiptId: string, intent: "draft" | "post" | "submit_approval" = "post", extra: object = {}) => idOf(bills.savePurchaseInvoice(businessId, userId, formOf(receiptId, extra) as never, intent));
const billOrder = (orderId: string, percentage: string, intent: "draft" | "post" = "post") => {
  const part = orders.purchaseOrderBillInput(businessId, userId, orderId, { mode: "percentage", value: percentage });
  return idOf(bills.savePurchaseInvoice(businessId, userId, { supplierId, purchaseOrderId: orderId, supplierInvoiceNumber: `SI-${++billNo}`, invoiceDate: today, dueDate: today, currencyCode: "AED",
    documentDiscountType: part.documentDiscountType, documentDiscountValue: part.documentDiscountValue, lines: part.lines.map((line) => ({ ...line, expenseAccountId: EXPENSE })) } as never, intent));
};
/** A posted bill edited as its form would save it. */
const billInput = (billId: string, extra: object = {}) => {
  const { invoice, lines } = bills.getPurchaseInvoice(businessId, userId, billId)!;
  return { supplierId: invoice.supplierId, purchaseOrderId: invoice.purchaseOrderId ?? "", supplierInvoiceNumber: invoice.supplierInvoiceNumber, invoiceDate: invoice.invoiceDate, dueDate: invoice.dueDate, currencyCode: invoice.currencyCode,
    lines: lines.map((line) => ({ itemId: line.itemId ?? "", description: line.description, quantity: String(line.quantityMicros / 10_000), unitPrice: (line.unitPriceMinor / 100).toFixed(2), discountType: line.discountType, discountValue: line.discountValue, expenseAccountId: EXPENSE, taxCodeId: line.taxCodeId })), ...extra } as never;
};
const order = (orderId: string) => orders.getPurchaseOrder(businessId, userId, orderId)!;
const status = (orderId: string) => { const { order: header, invoicing } = order(orderId); return [header.status, invoicing.status, invoicing.invoicedMinor, invoicing.orderedMinor]; };
const linesOf = (receiptId: string) => goodsReceiptBillInput(businessId, userId, receiptId).lines.map((line) => [line.quantity, line.unitPrice]);
const noticeOf = (receiptId: string) => goodsReceiptBillInput(businessId, userId, receiptId).notice.replaceAll("\u00a0", " ");
const numberOf = (receiptId: string) => pluck<string>("SELECT receipt_number FROM goods_receipts WHERE id = ?", receiptId);
const billNumber = (billId: string) => pluck<string>("SELECT internal_number FROM purchase_invoices WHERE id = ?", billId);
const billOf = (receiptId: string) => pluck<string | null>("SELECT purchase_invoice_id FROM goods_receipts WHERE id = ?", receiptId);
const linkedLines = (receiptId: string) => sqlite.prepare("SELECT pil.position FROM goods_receipt_lines grl LEFT JOIN purchase_invoice_lines pil ON pil.id = grl.purchase_invoice_line_id WHERE grl.goods_receipt_id = ? ORDER BY grl.position").pluck().all(receiptId);
const stockValue = (itemId: string) => pluck<number>("SELECT COALESCE(SUM(value_delta_minor), 0) FROM inventory_movements WHERE item_id = ?", itemId);
const stockQuantity = (itemId: string) => pluck<number>("SELECT COALESCE(SUM(quantity_delta_micros), 0) FROM inventory_movements WHERE item_id = ?", itemId);
const ledgerInventory = () => pluck<number>("SELECT COALESCE(SUM(debit_minor - credit_minor), 0) FROM journal_lines WHERE account_id = ?", INVENTORY);
const allStock = () => pluck<number>("SELECT COALESCE(SUM(m.value_delta_minor), 0) FROM inventory_movements m INNER JOIN inventory_items i ON i.id = m.item_id WHERE i.inventory_asset_account_id = ?", INVENTORY);
/** Inventory account less stock value; the same before and after a scenario means both moved together. */
const gap = () => ledgerInventory() - allStock();
const lastActivity = (entityId: string) => pluck<string>("SELECT summary FROM activity_logs WHERE entity_id = ? ORDER BY created_at DESC, rowid DESC LIMIT 1", entityId);
const toReceive = (itemId: string) => getInventoryItem(businessId, userId, itemId)!.toReceiveMicros;
const deliver = (itemId: string, quantity: string, date = today) => deliveries.saveDeliveryNote(businessId, userId, { customerId, date, locationId: location, updatesStock: true, lines: [{ itemId, description: "Out", quantity }] } as never, "post");

afterEach(() => {
  assert.deepEqual(sqlite.pragma("foreign_key_check"), []);
  assert.equal(pluck("SELECT COUNT(*) FROM (SELECT 1 FROM journal_lines GROUP BY journal_entry_id HAVING SUM(debit_minor) <> SUM(credit_minor))"), 0, "every journal balances");
});

test("6 of 10 received and billed, then the other 4: partly invoiced, then closed, stock and ledger agree", () => {
  const item = newItem("Valve");
  const start = gap();
  const orderId = newOrder([{ itemId: item, description: "Valve", quantity: "10", unitPrice: "12.50" }]);
  const first = receive({ orderId }, ["6"]);
  assert.deepEqual(linesOf(first), [["6", "12.50"]]);
  const before = toReceive(item);
  const billId = billReceipt(first);
  assert.equal(toReceive(item), before, "billing receives nothing");
  assert.deepEqual(status(orderId), ["issued", "partly_invoiced", 7_500, 12_500]);
  assert.deepEqual(linkedLines(first), [0]);
  assert.equal(bills.getPurchaseInvoice(businessId, userId, billId)!.goodsReceived, true);
  assert.deepEqual(receipts.goodsReceiptLinesFromSource(businessId, userId, { invoiceId: billId }), [], "New goods receipt on this bill has nothing to offer");
  assert.equal(lastActivity(first), `Added goods receipt ${numberOf(first)} to purchase invoice ${billNumber(billId)}`);

  const second = receive({ orderId }, []);
  assert.deepEqual(linesOf(second), [["4", "12.50"]]);
  billReceipt(second);
  assert.deepEqual(status(orderId), ["closed", "invoiced", 12_500, 12_500]);
  assert.deepEqual([stockValue(item), gap()], [12_500, start]);
});

test("an advance bill, then all goods: only the rest is offered, and stock keeps the full cost", () => {
  const start = gap();
  const pumps = newItem("Pumps");
  const orderId = newOrder([{ itemId: pumps, description: "Pumps", quantity: "10", unitPrice: "100" }]);
  billOrder(orderId, "50");
  const receiptId = receive({ orderId }, []);
  assert.deepEqual(linesOf(receiptId), [["10", "100.00"]], "the received quantity at the agreed price; the advance comes off as already invoiced");
  assert.equal(noticeOf(receiptId), `${order(orderId).order.orderNumber}: AED 500.00 of these goods is already invoiced.`);
  billReceipt(receiptId);
  assert.deepEqual(status(orderId), ["closed", "invoiced", 100_000, 100_000]);
  assert.deepEqual([stockValue(pumps), gap()], [100_000, start]);

  // In parts, the advance comes off the last goods.
  const parts = newOrder([{ itemId: pumps, description: "Pumps", quantity: "10", unitPrice: "100" }]);
  billOrder(parts, "50");
  const first = receive({ orderId: parts }, ["4"]);
  assert.deepEqual([linesOf(first), noticeOf(first)], [[["4", "100.00"]], ""]);
  billReceipt(first);
  const last = receive({ orderId: parts }, []);
  assert.equal(linesOf(last)[0][0], "6");
  billReceipt(last);
  assert.deepEqual([status(parts)[0], stockValue(pumps), gap()], ["closed", 200_000, start]);

  // One unit: half of it is already invoiced, which is not what it cost.
  const machine = newItem("Machine");
  const single = newOrder([{ itemId: machine, description: "Machine", quantity: "1", unitPrice: "1000" }]);
  billOrder(single, "50");
  const machineIn = receive({ orderId: single }, []);
  assert.deepEqual(linesOf(machineIn), [["1", "1000.00"]]);
  const billId = billReceipt(machineIn);
  assert.deepEqual([stockValue(machine), gap()], [100_000, start], "not halved");
  assert.match(lastActivity(billId), new RegExp(`stock value of goods receipt ${numberOf(machineIn)} not changed \\(difference AED -500\\.00\\): part of its order was billed in advance$`));
  // Saving the receipt again doesn't halve it either.
  receipts.saveGoodsReceipt(businessId, userId, receipts.goodsReceiptToInput(receipts.getGoodsReceipt(businessId, userId, machineIn)!), "post", machineIn);
  assert.equal(stockValue(machine), 100_000);

  // An advance on part of an order, with only one of its items in: what is left of that item.
  const [a, b] = [newItem("A"), newItem("B")];
  const mixed = newOrder([{ itemId: a, description: "A", quantity: "10" }, { itemId: b, description: "B", quantity: "10" }]);
  billOrder(mixed, "50");
  assert.deepEqual(linesOf(receive({ orderId: mixed }, [undefined as never, null])), [["10", "10.00"]]);
});

test("another price on goods already received and billed never lowers the next receipt's bill", () => {
  const start = gap();
  for (const [quantity, price] of [["6", "12"], ["6", "17"], ["5", "10.50"], ["8", "12.50"], ["6", "8"]]) {
    const item = newItem(`Repriced ${price}`);
    const orderId = newOrder([{ itemId: item, description: "Repriced", quantity: "10" }]);
    const first = receive({ orderId }, [quantity]);
    billReceipt(first, "post", { lines: formOf(first).lines.map((line) => ({ ...line, unitPrice: price })) });
    const second = receive({ orderId }, []);
    assert.deepEqual(linesOf(second), [[String(10 - Number(quantity)), "10.00"]], `${quantity} at ${price}`);
    billReceipt(second);
    assert.deepEqual([stockValue(item), gap()], [Number(quantity) * Number(price) * 100 + (10 - Number(quantity)) * 1_000, start]);
  }
});

test("received lines split over two bill lines, or joined on one, are valued per item over the whole bill", () => {
  const start = gap();
  const item = newItem("Split");
  const receiptId = receiveFree([{ itemId: item, description: "Split", quantity: "10" }]);
  const [line] = formOf(receiptId).lines;
  const billId = billReceipt(receiptId, "post", { lines: [{ ...line, quantity: "6" }, { ...line, quantity: "4", unitPrice: "12" }] });
  assert.deepEqual([stockValue(item), gap()], [10_800, start]);
  assert.deepEqual(receipts.goodsReceiptLinesFromSource(businessId, userId, { invoiceId: billId }), [], "nothing left to receive");

  // Three lines of one piece on one bill line of 100.00: 33.33 + 33.34 + 33.33.
  const joined = newItem("Joined");
  const three = receiveFree([1, 2, 3].map(() => ({ itemId: joined, description: "Joined", quantity: "1" })));
  billReceipt(three, "post", { lines: [{ ...priced({ itemId: joined, description: "Joined", quantity: "3", unitPrice: "100", discountType: "fixed", discountValue: "200" }), expenseAccountId: EXPENSE }] });
  assert.deepEqual([stockValue(joined), gap()], [10_000, start]);
});

test("a receipt saved again without a change to its goods keeps its exact value", () => {
  const start = gap();
  const usdSupplier = newSupplier("Exact Supplier", "USD");
  const item = newItem("Exact");
  const orderId = newOrder([{ itemId: item, description: "Exact", quantity: "1000", unitPrice: "1" }], { supplierId: usdSupplier, ...USD });
  const receiptId = receive({ orderId }, []);
  billReceipt(receiptId);
  assert.equal(stockValue(item), 367_250);
  const resave = (extra: object = {}) => receipts.saveGoodsReceipt(businessId, userId, { ...receipts.goodsReceiptToInput(receipts.getGoodsReceipt(businessId, userId, receiptId)!), ...extra } as never, "post", receiptId);
  // Freight billed beside the goods is no advance.
  bills.savePurchaseInvoice(businessId, userId, { supplierId: usdSupplier, purchaseOrderId: orderId, supplierInvoiceNumber: `SI-${++billNo}`, invoiceDate: today, dueDate: today, ...USD, lines: [{ ...priced({ description: "Freight", quantity: "1", unitPrice: "50" }), expenseAccountId: EXPENSE }] } as never, "post");
  resave({ notes: "Checked" });
  assert.deepEqual([stockValue(item), gap()], [367_250, start]);

  const loose = newItem("Thirds");
  const third = receiveFree([{ itemId: loose, description: "Thirds", quantity: "3", unitCost: "33.33" }]);
  const billId = billReceipt(third, "post", { lines: [{ ...priced({ itemId: loose, description: "Thirds", quantity: "3", unitPrice: "40", discountType: "fixed", discountValue: "20" }), expenseAccountId: EXPENSE }] });
  bills.voidPurchaseInvoice(businessId, userId, billId);
  receipts.saveGoodsReceipt(businessId, userId, receipts.goodsReceiptToInput(receipts.getGoodsReceipt(businessId, userId, third)!), "post", third);
  assert.equal(stockValue(loose), 10_000);
});

test("freight billed first is no advance: the goods are offered in full and take their bill's cost", () => {
  const start = gap();
  const item = newItem("With freight");
  const orderId = newOrder([{ itemId: item, description: "With freight", quantity: "10" }]);
  bills.savePurchaseInvoice(businessId, userId, { supplierId, purchaseOrderId: orderId, supplierInvoiceNumber: `SI-${++billNo}`, invoiceDate: today, dueDate: today, currencyCode: "AED", lines: [{ ...priced({ description: "Freight", quantity: "1", unitPrice: "5" }), expenseAccountId: EXPENSE }] } as never, "post");
  const receiptId = receive({ orderId }, []);
  assert.deepEqual(linesOf(receiptId), [["10", "10.00"]]);
  assert.equal(noticeOf(receiptId), `${order(orderId).order.orderNumber}: AED 95.00 is left to invoice, so this invoice is above the order.`);
  billReceipt(receiptId, "post", { lines: formOf(receiptId).lines.map((line) => ({ ...line, unitPrice: "15" })) });
  assert.deepEqual([stockValue(item), gap()], [15_000, start]);
});

test("an advance worded in its own line: the goods are offered in full, and the form says that goes above the order", () => {
  const item = newItem("Boiler");
  const orderId = newOrder([{ itemId: item, description: "Boiler", quantity: "10" }]);
  bills.savePurchaseInvoice(businessId, userId, { supplierId, purchaseOrderId: orderId, supplierInvoiceNumber: `SI-${++billNo}`, invoiceDate: today, dueDate: today, currencyCode: "AED", lines: [{ ...priced({ description: "Advance 40%", quantity: "1", unitPrice: "40" }), expenseAccountId: EXPENSE }] } as never, "post");
  assert.deepEqual(linesOf(receive({ orderId }, ["3"])), [["3", "10.00"]], "30 of the 60 that are left");
  const all = receive({ orderId }, ["7"]);
  assert.deepEqual([linesOf(all), noticeOf(all)], [[["7", "10.00"]], `${order(orderId).order.orderNumber}: AED 60.00 is left to invoice, so this invoice is above the order.`]);
});

test("a fully billed order: nothing to offer, and the form says so", () => {
  const item = newItem("Billed first");
  const orderId = newOrder([{ itemId: item, description: "Billed first", quantity: "2" }]);
  billOrder(orderId, "100");
  const receiptId = receive({ orderId }, []);
  const prefill = goodsReceiptBillInput(businessId, userId, receiptId);
  assert.deepEqual([prefill.lines, prefill.notice], [[], `${order(orderId).order.orderNumber}: fully invoiced, so this invoice is above the order.`]);
  // The same words when there still is something to offer.
  const more = newOrder([{ itemId: item, description: "Billed first", quantity: "2" }]);
  billReceipt(receive({ orderId: more }, []));
  const extra = receiveFree([{ itemId: item, description: "Billed first", quantity: "1" }], { purchaseOrderId: more });
  assert.deepEqual([linesOf(extra), noticeOf(extra)], [[["1", "10.00"]], `${order(more).order.orderNumber}: fully invoiced, so this invoice is above the order.`]);

  // Only the received line is billed: the other one is still open on the order.
  const other = newItem("Not billed");
  const half = newOrder([{ itemId: item, description: "Billed first", quantity: "2" }, { itemId: other, description: "Not billed", quantity: "2" }]);
  bills.savePurchaseInvoice(businessId, userId, { supplierId, purchaseOrderId: half, supplierInvoiceNumber: `SI-${++billNo}`, invoiceDate: today, dueDate: today, currencyCode: "AED", lines: [{ ...priced({ itemId: item, description: "Billed first", quantity: "2" }), expenseAccountId: EXPENSE }] } as never, "post");
  assert.match(goodsReceiptBillInput(businessId, userId, receive({ orderId: half }, [undefined as never, null])).notice, /these goods are already invoiced/);
});

test("over-received: 12 of 10 are billed as 12, the excess shows on the order", () => {
  const item = newItem("Bolts");
  const start = gap();
  const orderId = newOrder([{ itemId: item, description: "Bolts", quantity: "10" }]);
  const receiptId = receive({ orderId }, ["12"]);
  assert.deepEqual(linesOf(receiptId), [["12", "10.00"]]);
  billReceipt(receiptId);
  assert.deepEqual([order(orderId).invoicing.aboveOrderMinor, order(orderId).fulfilment.surplusMicros, gap()], [2_000, 20_000, start]);
});

test("extra work on an earlier bill of received goods doesn't hold back the goods received next", () => {
  const item = newItem("Pipe");
  const orderId = newOrder([{ itemId: item, description: "Pipe", quantity: "10" }]);
  const form = formOf(receive({ orderId }, ["6"]));
  bills.savePurchaseInvoice(businessId, userId, { ...form, lines: [...form.lines, { ...priced({ description: "Freight", quantity: "1", unitPrice: "5" }), expenseAccountId: EXPENSE }] } as never, "post");
  assert.deepEqual(linesOf(receive({ orderId }, [])), [["4", "10.00"]]);
});

test("one item on two lines at two prices: each received line keeps its price and its bill line", () => {
  const item = newItem("Cable");
  const start = gap();
  const orderId = newOrder([{ itemId: item, description: "Cable", quantity: "5", unitPrice: "10" }, { itemId: item, description: "Cable", quantity: "5", unitPrice: "12" }]);
  const later = receive({ orderId }, [null, "5"]);
  assert.deepEqual(linesOf(later), [["5", "12.00"]]);
  billReceipt(later);
  assert.deepEqual(order(orderId).lines.map((line) => line.receivedMicros), [0, 50_000], "it came on the line it names");
  const rest = receive({ orderId }, []);
  assert.deepEqual(linesOf(rest), [["5", "10.00"]]);
  billReceipt(rest);
  assert.deepEqual([status(orderId)[0], stockValue(item), gap()], ["closed", 11_000, start]);

  // Every receipt offers what is left of each line, and so do the bills.
  const parts = newOrder([{ itemId: item, description: "Cable", quantity: "3", unitPrice: "7.35" }, { itemId: item, description: "Cable", quantity: "5", unitPrice: "33.33" }]);
  billReceipt(receive({ orderId: parts }, ["1", "2"]));
  assert.deepEqual(formData.newGoodsReceiptInput(businessId, userId, { orderId: parts }).lines.map((line) => [line.quantity, line.unitCost]), [["2", "7.35"], ["3", "33.33"]]);
  billReceipt(receive({ orderId: parts }, []));
  assert.deepEqual(status(parts), ["closed", "invoiced", 18_870, 18_870]);
  assert.equal(gap(), start);

  // A receipt that names a line that is already full (as they were saved until now) is billed at the price of the one still open.
  const named = newOrder([{ itemId: item, description: "Cable", quantity: "3", unitPrice: "7.35" }, { itemId: item, description: "Cable", quantity: "5", unitPrice: "33.33" }]);
  billReceipt(receive({ orderId: named }, [null, "5"]));
  const [, full] = order(named).lines;
  const late = receiveFree([{ itemId: item, description: "Cable", quantity: "3", purchaseOrderLineId: full.id }], { purchaseOrderId: named });
  assert.deepEqual([linesOf(late), order(named).lines.map((line) => line.receivedMicros)], [[["3", "7.35"]], [30_000, 50_000]]);
  billReceipt(late);

  // Both in one go, at a changed price each.
  const both = receive({ orderId: newOrder([{ itemId: item, description: "Cable", quantity: "5", unitPrice: "10" }, { itemId: item, description: "Cable", quantity: "5", unitPrice: "12" }]) }, []);
  const form = formOf(both);
  billReceipt(both, "post", { lines: form.lines.map((line, index) => ({ ...line, unitPrice: index ? "13" : "11" })) });
  assert.deepEqual(linkedLines(both), [0, 1]);
  assert.deepEqual(sqlite.prepare("SELECT value_delta_minor FROM inventory_movements WHERE source_id = ? ORDER BY value_delta_minor").pluck().all(both), [5_500, 6_500]);
  assert.equal(gap(), start);
});

test("discounts: a percentage stays, fixed ones scale, and three thirds close the order to the fil", () => {
  const start = gap();
  const item = newItem("Panel");
  const orderId = newOrder([
    { itemId: item, description: "Panel", quantity: "3", unitPrice: "33.33", discountType: "fixed", discountValue: "10" },
    { description: "Glue", quantity: "3", unitPrice: "7.77", discountType: "percentage", discountValue: "12.5" },
  ], { documentDiscountType: "fixed", documentDiscountValue: "5" });
  for (let third = 1; third <= 3; third += 1) {
    const form = formOf(receive({ orderId }, ["1", "1"]));
    assert.deepEqual(form.lines.map((line) => [line.quantity, line.discountType]), [["1", "fixed"], ["1", "percentage"]]);
    assert.equal(form.lines[1].discountValue, "12.5");
    if (third === 1) assert.deepEqual([form.lines[0].discountValue, form.documentDiscountType, form.documentDiscountValue], ["3.33", "fixed", "1.67"]);
    bills.savePurchaseInvoice(businessId, userId, form as never, "post");
  }
  const [state, invoicing, invoiced, ordered] = status(orderId);
  assert.deepEqual([state, invoicing, invoiced], ["closed", "invoiced", ordered]);
  assert.equal(gap(), start);

  // Quantities stay the received ones, also where only the last bill's cents differ.
  const many = newOrder([{ itemId: item, description: "Panel", quantity: "12", unitPrice: "33.33", discountType: "fixed", discountValue: "10" }]);
  for (let third = 1; third <= 3; third += 1) {
    const receiptId = receive({ orderId: many }, ["4"]);
    assert.equal(linesOf(receiptId)[0][0], "4");
    billReceipt(receiptId);
  }
  assert.deepEqual([status(many)[0], order(many).invoicing.aboveOrderMinor, order(many).invoicing.remainingMinor, gap()], ["closed", 0, 0, start]);
});

test("a percentage discount on the total, prices including VAT and reverse charge follow the order", () => {
  const start = gap();
  const item = newItem("Inclusive");
  const orderId = newOrder([{ itemId: item, description: "Inclusive", quantity: "3", unitPrice: "9.99" }], { amountsIncludeTax: true, documentDiscountType: "percentage", documentDiscountValue: "7" });
  for (let third = 1; third <= 3; third += 1) {
    const receiptId = receive({ orderId }, ["1"]);
    const prefill = goodsReceiptBillInput(businessId, userId, receiptId);
    assert.deepEqual([prefill.initial.amountsIncludeTax, prefill.initial.documentDiscountType, prefill.initial.documentDiscountValue, prefill.lines[0].quantity], [true, "percentage", "7", "1"]);
    billReceipt(receiptId);
  }
  assert.deepEqual([status(orderId)[0], gap()], ["closed", start]);

  const service = newOrder([{ itemId: item, description: "Imported", quantity: "2", unitPrice: "100", taxCodeId: "tax-reverse-charge-purchases" }]);
  const billId = billReceipt(receive({ orderId: service }, []));
  const { totalMinor, taxMinor } = bills.getPurchaseInvoice(businessId, userId, billId)!.invoice;
  assert.deepEqual([totalMinor, taxMinor, status(service)[0], gap()], [20_000, 1_000, "closed", start]);
});

test("without an order: the receipt's cost, else the item's purchase price; prices are before VAT", () => {
  const item = newItem("Loose", "7.25");
  const receiptId = receiveFree([{ itemId: item, description: "Loose", quantity: "2", unitCost: "11" }, { itemId: item, description: "No cost", quantity: "1", unitCost: "0" }, { description: "Pallet", quantity: "1", unitCost: "0" }], { subject: "Site B", projectId });
  const prefill = goodsReceiptBillInput(businessId, userId, receiptId);
  assert.deepEqual(prefill.lines.map((line) => [line.description, line.quantity, line.unitPrice, line.taxCodeId]), [["Loose", "2", "11.00", ""], ["No cost", "1", "7.25", ""], ["Pallet", "1", "0.00", ""]]);
  assert.deepEqual([prefill.initial.amountsIncludeTax, prefill.initial.currencyCode, prefill.initial.purchaseOrderId, prefill.initial.subject, prefill.initial.projectId], [false, "AED", "", "Site B", projectId]);
  const start = gap();
  billReceipt(receiptId);
  // The receipt put 22.00 in stock before; the bill put 29.25 in the ledger and in stock.
  assert.deepEqual([stockValue(item), gap()], [2_925, start + 2_200]);
});

test("foreign currency: the order's prices, the quote's, or 0.00 to fill in; the rate is that of the bill's day", () => {
  const usdSupplier = newSupplier("Dollar Supplier Inc", "USD");
  const item = newItem("Import");
  const start = gap();
  const line = priced({ itemId: item, description: "Import", quantity: "3", unitPrice: "10", discountType: "percentage", discountValue: "10" });
  const orderId = newOrder([line], { supplierId: usdSupplier, ...USD });
  const receiptId = receive({ orderId }, ["2"]);
  const prefill = goodsReceiptBillInput(businessId, userId, receiptId);
  assert.deepEqual([prefill.lines[0].unitPrice, prefill.initial.currencyCode, prefill.initial.exchangeRateToBase], ["10.00", "USD", ""]);
  // 2 x 10 less 10% = 18.00 USD at another rate than the order's: stock takes the bill's 66.60.
  billReceipt(receiptId, "post", { exchangeRateToBase: "3.700000", exchangeRateDate: yesterday, invoiceDate: yesterday });
  assert.deepEqual([stockValue(item), gap()], [6_660, start]);

  const quoteId = idOf(quotes.savePurchaseQuote(businessId, userId, { supplierId: usdSupplier, date: today, ...USD, lines: [line] } as never, "issue"));
  const quoted = goodsReceiptBillInput(businessId, userId, receive({ quoteId }, ["1"]));
  assert.deepEqual([quoted.lines[0].quantity, quoted.lines[0].unitPrice, quoted.lines[0].discountValue, quoted.initial.currencyCode, quoted.initial.purchaseOrderId], ["1", "10.00", "10", "USD", ""]);

  const loose = goodsReceiptBillInput(businessId, userId, receiveFree([{ itemId: item, description: "Import", quantity: "1", unitCost: "40" }], { supplierId: usdSupplier }));
  assert.deepEqual([loose.lines[0].unitPrice, loose.initial.currencyCode, loose.initial.exchangeRateToBase], ["0.00", "USD", ""], "a cost in dirhams is no price in dollars");
});

test("VAT that can't be recovered is part of the stock's cost", () => {
  const item = newItem("Car part");
  const code = "vat5-blocked-receipts";
  const columns = (sqlite.pragma("table_info(tax_codes)") as { name: string }[]).map((column) => column.name);
  sqlite.prepare(`INSERT INTO tax_codes (${columns.join(", ")}) SELECT ${columns.map((name) => (name === "id" ? "?" : name === "name" ? "'Blocked 5%'" : name === "is_recoverable" ? "0" : name)).join(", ")} FROM tax_codes WHERE id = ?`).run(code, VAT);
  const start = gap();
  const receiptId = receive({ orderId: newOrder([{ itemId: item, description: "Car part", quantity: "2", unitPrice: "100", taxCodeId: code }]) }, []);
  assert.equal(stockValue(item), 21_000);
  assert.deepEqual(linesOf(receiptId), [["2", "100.00"]], "the price, not the cost with VAT");
  billReceipt(receiptId, "post", { lines: formOf(receiptId).lines.map((line) => ({ ...line, unitPrice: "110" })) });
  assert.deepEqual([stockValue(item), gap()], [23_100, start]);
});

test("free text and 'Update stock' off: links only, no lock and nothing revalued", () => {
  const item = newItem("Unstocked");
  const orderId = newOrder([{ description: "Hired scaffold", quantity: "4", unitPrice: "50" }, { itemId: item, description: "Unstocked", quantity: "2" }]);
  const receiptId = receive({ orderId }, ["1", "2"], { updatesStock: false });
  assert.deepEqual(linesOf(receiptId), [["1", "50.00"], ["2", "10.00"]]);
  const billId = billReceipt(receiptId);
  assert.deepEqual([linkedLines(receiptId), stockValue(item), bills.getPurchaseInvoice(businessId, userId, billId)!.editLock], [[0, 1], 0, null]);
  // It can still be edited, and voiding it leaves the receipt.
  bills.savePurchaseInvoice(businessId, userId, billInput(billId, { reference: "Again" }), "post", billId);
  assert.deepEqual(linkedLines(receiptId), [0, 1]);
  bills.voidPurchaseInvoice(businessId, userId, billId);
  assert.equal(billOf(receiptId), null);
});

test("a draft bill can be edited, posted and deleted; posted it is locked, and voided it lets the goods be billed again", () => {
  const start = gap();
  const item = newItem("Fan");
  const orderId = newOrder([{ itemId: item, description: "Fan", quantity: "2", unitPrice: "10" }]);
  const receiptId = receive({ orderId }, []);
  const draft = billReceipt(receiptId, "draft");
  assert.equal(billOf(receiptId), draft);
  // The receipt can still be saved while its bill is a draft, and takes no cost from it.
  bills.savePurchaseInvoice(businessId, userId, billInput(draft, { lines: formOfLines("12") }), "draft", draft);
  receipts.saveGoodsReceipt(businessId, userId, receipts.goodsReceiptToInput(receipts.getGoodsReceipt(businessId, userId, receiptId)!), "post", receiptId);
  assert.deepEqual([stockValue(item), linkedLines(receiptId)], [2_000, [0]]);
  function formOfLines(price: string) { return [{ ...priced({ itemId: item, description: "Fan", quantity: "2", unitPrice: price }), expenseAccountId: EXPENSE }]; }

  // Deleted: the goods stay and are free again.
  bills.deletePurchaseInvoice(businessId, userId, draft);
  assert.deepEqual([billOf(receiptId), linkedLines(receiptId), stockQuantity(item)], [null, [null], 20_000]);
  assert.match(lastActivity(receiptId), /^Took goods receipt .+ off deleted draft purchase invoice/);

  const billId = billReceipt(receiptId, "draft", { lines: formOfLines("12") });
  assert.equal(bills.postPurchaseInvoiceDoc(businessId, userId, billId), "posted");
  assert.deepEqual([stockValue(item), gap()], [2_400, start]);
  assert.equal(pluck("SELECT unit_cost_minor FROM goods_receipt_lines WHERE goods_receipt_id = ?", receiptId), 1_200);
  const lock = `Goods receipt ${numberOf(receiptId)} moved stock for this purchase invoice. Only the due date, reference and wording can be changed. For the rest, make a corrected copy with Refund or cancel.`;
  assert.equal(bills.getPurchaseInvoice(businessId, userId, billId)!.editLock?.text, lock);
  assert.throws(() => bills.savePurchaseInvoice(businessId, userId, billInput(billId, { lines: formOfLines("13") }), "post", billId), { message: lock });

  bills.voidPurchaseInvoice(businessId, userId, billId);
  assert.deepEqual([billOf(receiptId), stockQuantity(item), status(orderId)[0]], [null, 20_000, "issued"]);
  assert.match(lastActivity(receiptId), /off voided purchase invoice/);
  billReceipt(receiptId);
  assert.deepEqual([stockValue(item), gap(), status(orderId)[0]], [2_000, start, "closed"]);
});

test("a receipt made from its bill still keeps the bill from being voided; a void receipt goes with a deleted draft", () => {
  const item = newItem("Lamp");
  const billId = billOrder(newOrder([{ itemId: item, description: "Lamp", quantity: "1" }]), "100");
  back("purchase_invoices", billId);
  const input = formData.newGoodsReceiptInput(businessId, userId, { invoiceId: billId });
  const receiptId = receipts.saveGoodsReceipt(businessId, userId, { ...input, locationId: location }, "post");
  assert.throws(() => bills.voidPurchaseInvoice(businessId, userId, billId), { message: `Goods receipt ${numberOf(receiptId)} moved stock for this purchase invoice. Void the goods receipt first.` });
  assert.match(bills.getPurchaseInvoice(businessId, userId, billId)!.editLock!.text, /void the goods receipt first/);
  receipts.voidGoodsReceipt(businessId, userId, receiptId);
  bills.voidPurchaseInvoice(businessId, userId, billId);

  const voided = receiveFree([{ itemId: item, description: "Lamp", quantity: "1" }]);
  const draft = billReceipt(voided, "draft");
  receipts.voidGoodsReceipt(businessId, userId, voided);
  bills.deletePurchaseInvoice(businessId, userId, draft);
  assert.equal(billOf(voided), null);
});

approvalTest("approval: the link waits with the bill; approved it posts, returned to draft and deleted it frees the receipt", () => {
  const start = gap();
  const item = newItem("Approved");
  const submit = () => {
    const receiptId = receive({ orderId: newOrder([{ itemId: item, description: "Approved", quantity: "1" }]) }, []);
    const billId = billReceipt(receiptId, "submit_approval", { lines: formOf(receiptId).lines.map((line) => ({ ...line, unitPrice: "15" })) });
    return { receiptId, billId, request: approvals.getLatestApprovalForEntity(businessId, userId, "purchase_invoice", billId)! };
  };
  const first = submit();
  assert.deepEqual([billOf(first.receiptId), stockValue(item)], [first.billId, 1_000]);
  sqlite.prepare("UPDATE approval_requests SET requested_by = 'someone-else' WHERE id = ?").run(first.request.id);
  approvals.approveDocumentRequest(businessId, userId, first.request.id);
  assert.deepEqual([bills.getPurchaseInvoice(businessId, userId, first.billId)!.invoice.documentStatus, stockValue(item), gap()], ["posted", 1_500, start]);

  const second = submit();
  bills.revertPurchaseInvoiceToDraft(businessId, userId, second.billId);
  bills.deletePurchaseInvoice(businessId, userId, second.billId);
  assert.equal(billOf(second.receiptId), null);
});

test("goods used before the bill, or received in a closed period, keep their cost: the difference is a cost of sales", () => {
  const start = gap();
  const [used, kept] = [newItem("Used"), newItem("Kept")];
  const receiptId = receiveFree([{ itemId: used, description: "Used", quantity: "2" }, { itemId: kept, description: "Kept", quantity: "2" }], { date: addDaysIso(today, -3) });
  deliver(used, "1");
  const dearer = { lines: formOf(receiptId).lines.map((line) => ({ ...line, unitPrice: "12" })) };
  const billId = billReceipt(receiptId, "post", dearer);
  // The item nobody used takes the bill's cost; the other one's 4.00 is a cost of sales.
  assert.deepEqual([stockValue(used), stockValue(kept), gap() - start], [1_000, 2_400, 0]);
  assert.deepEqual(bills.getPurchaseInvoice(businessId, userId, billId)!.stockDifferences, [{ amountMinor: 400, why: "Used was used before the invoice" }]);
  assert.match(lastActivity(billId), new RegExp(`stock value of goods receipt ${numberOf(receiptId)} not changed \\(difference AED 4\\.00, booked as cost of sales\\): its goods were used before the purchase invoice$`));

  // Another receipt of the item afterwards doesn't use it.
  const twice = newItem("Twice");
  const [one, two] = [receiveFree([{ itemId: twice, description: "Twice", quantity: "1" }]), receiveFree([{ itemId: twice, description: "Twice", quantity: "1" }])];
  billReceipt(one, "post", { lines: formOf(one).lines.map((line) => ({ ...line, unitPrice: "13" })) });
  assert.equal(stockValue(twice), 2_300);
  billReceipt(two, "post", { lines: formOf(two).lines.map((line) => ({ ...line, unitPrice: "14" })) });
  assert.deepEqual([stockValue(twice), gap() - start], [2_700, 0]);

  const closed = newItem("Closed period");
  const old = receiveFree([{ itemId: closed, description: "Closed period", quantity: "1" }], { date: addDaysIso(today, -2) });
  setFinancialLockDate(businessId, userId, addDaysIso(today, -1));
  try {
    const lockedBill = billReceipt(old, "post", { lines: formOf(old).lines.map((line) => ({ ...line, unitPrice: "9" })) });
    assert.deepEqual([stockValue(closed), gap() - start], [1_000, 0]);
    assert.match(lastActivity(lockedBill), /\(difference AED -1\.00, booked as cost of sales\): its date is in a closed period$/);
  } finally {
    setFinancialLockDate(businessId, userId, null);
  }
});

test("a bill with fewer goods than were received: those on it take its price, the rest keeps its cost; one box for ten pieces is all of them", () => {
  const start = gap();
  const item = newItem("Boxed");
  const receiptId = receiveFree([{ itemId: item, description: "Boxed", quantity: "10", unitCost: "10" }]);
  // Ten pieces, billed as one box of 100.00.
  const billId = billReceipt(receiptId, "post", { lines: formOf(receiptId).lines.map((line) => ({ ...line, quantity: "1", unitPrice: "100" })) });
  assert.deepEqual([stockValue(item), gap()], [10_000, start]);
  assert.doesNotMatch(lastActivity(billId), /stock value/, "the same 100.00: nothing to name");
  receipts.saveGoodsReceipt(businessId, userId, receipts.goodsReceiptToInput(receipts.getGoodsReceipt(businessId, userId, receiptId)!), "post", receiptId);
  assert.equal(stockValue(item), 10_000, "nor when the receipt is saved again");

  // Only 6 of 10 billed, at 12: those are worth 72.00, and the other 4 wait for their bill at 10.
  const part = receiveFree([{ itemId: item, description: "Boxed", quantity: "10" }]);
  const partBill = billReceipt(part, "post", { lines: formOf(part).lines.map((line) => ({ ...line, quantity: "6", unitPrice: "12" })) });
  assert.deepEqual([stockValue(item), gap() - start, differences(partBill)], [21_200, -4_000, []]);
  const again = () => receipts.saveGoodsReceipt(businessId, userId, { ...receipts.goodsReceiptToInput(receipts.getGoodsReceipt(businessId, userId, part)!), notes: "Again" }, "post", part);
  again();
  again();
  assert.deepEqual([stockValue(item), gap() - start], [21_200, -4_000], "nor does saving it again add to it");
  // Void, and billed for all ten.
  bills.voidPurchaseInvoice(businessId, userId, partBill);
  billReceipt(part, "post", { lines: formOf(part).lines.map((line) => ({ ...line, quantity: "10", unitPrice: "12" })) });
  assert.deepEqual([stockValue(item), gap()], [22_000, start]);
});

test("fewer billed than received: no cost while nothing was used, whatever the prices are; the used goods' difference is one", () => {
  // Received, unit cost, billed, price; stock afterwards; what waits for its bill.
  for (const [cost, billed, price, stock, waiting] of [["40", "6", "55", 49_000, 16_000], ["0", "6", "40", 24_000, 0], ["40", "6", "90", 70_000, 16_000], ["40", "5", "85", 62_500, 20_000], ["40", "6", "10", 22_000, 16_000]] as const) {
    const start = gap();
    const item = newItem(`Fewer at ${price}`);
    const receiptId = receiveFree([{ itemId: item, description: "Fewer", quantity: "10", unitCost: cost }]);
    const billId = billReceipt(receiptId, "post", { lines: formOf(receiptId).lines.map((line) => ({ ...line, quantity: billed, unitPrice: price })) });
    assert.deepEqual([stockValue(item), gap() - start, booked(billId, COST)], [stock, 0 - waiting, 0], `${billed} at ${price}, received at ${cost}`);
  }
  const start = gap();
  const item = newItem("Fewer, used");
  const receiptId = receiveFree([{ itemId: item, description: "Fewer", quantity: "10", unitCost: "40" }]);
  deliver(item, "2");
  const billId = billReceipt(receiptId, "post", { lines: formOf(receiptId).lines.map((line) => ({ ...line, quantity: "6", unitPrice: "55" })) });
  assert.deepEqual([stockValue(item), booked(billId, COST), gap() - start], [32_000, 9_000, -16_000]);
});

/** What a document's entries, live and taken back, put on an account. */
const booked = (sourceId: string, accountId: string) => pluck<number>("SELECT COALESCE(SUM(jl.debit_minor - jl.credit_minor), 0) FROM journal_entries je INNER JOIN journal_lines jl ON jl.journal_entry_id = je.id WHERE jl.account_id = ? AND (je.source_id = ? OR je.source_id LIKE ? || ':%')", accountId, sourceId, sourceId);
const COST = "acct-cost-sales-5000";
const differences = (billId: string) => bills.getPurchaseInvoice(businessId, userId, billId)!.stockDifferences.map((entry) => entry.amountMinor);

test("10 received at 40, 15 delivered, billed at 55: nothing left on the inventory account, 150.00 more cost of sales, and all of it taken back", () => {
  const start = gap();
  const item = newItem("Valve V2");
  billReceipt(receiveFree([{ itemId: item, description: "Valve V2", quantity: "5", unitCost: "40" }]), "post", {});
  const receiptId = receiveFree([{ itemId: item, description: "Valve V2", quantity: "10", unitCost: "40" }]);
  deliver(item, "15");
  assert.deepEqual([stockQuantity(item), stockValue(item)], [0, 0]);
  const at = (unitPrice: string, more: object = {}) => ({ lines: formOf(receiptId).lines.map((line) => ({ ...line, unitPrice, ...more })) });

  const first = billReceipt(receiptId, "post", at("55", { projectId }));
  assert.deepEqual([booked(first, INVENTORY), booked(first, COST), stockValue(item), gap()], [40_000, 15_000, 0, start]);
  assert.equal(pluck("SELECT project_id FROM journal_lines WHERE account_id = ? AND reference = ?", COST, billNumber(first)), projectId, "on the project of the bill's line");

  // Its words can change; its price is held. Find & recode moves the difference to the line's new project.
  bills.savePurchaseInvoice(businessId, userId, billInput(first, { projectId, reference: "Ours" }), "post", first);
  const [line] = (billInput(first) as { lines: object[] }).lines;
  assert.throws(() => bills.savePurchaseInvoice(businessId, userId, billInput(first, { projectId, lines: [{ ...line, unitPrice: "50" }] }), "post", first), /make a corrected copy/);
  const tower = idOf(createProject(businessId, userId, { name: "Second tower", code: "TW2", customerId, status: "active" } as never));
  const lineId = pluck<string>("SELECT id FROM purchase_invoice_lines WHERE purchase_invoice_id = ?", first);
  recodeSelectedLines(businessId, userId, { lines: [{ lineId, sourceType: "purchase_invoice", sourceId: first }], action: { type: "project", targetProjectId: tower } });
  assert.deepEqual([booked(first, INVENTORY), booked(first, COST), differences(first), gap()], [40_000, 15_000, [15_000], start]);
  assert.equal(pluck("SELECT SUM(jl.debit_minor - jl.credit_minor) FROM journal_lines jl WHERE jl.account_id = ? AND jl.project_id = ?", COST, tower), 15_000);
  const otherTax = pluck<string>("SELECT id FROM tax_codes WHERE direction IN ('purchases', 'both') AND is_active = 1 AND id <> ? LIMIT 1", VAT);
  assert.throws(() => recodeSelectedLines(businessId, userId, { lines: [{ lineId, sourceType: "purchase_invoice", sourceId: first }], action: { type: "taxCode", targetTaxCodeId: otherTax } }), /moved stock for this purchase invoice/);
  assert.throws(() => recodeSelectedLines(businessId, userId, { lines: [{ lineId, sourceType: "purchase_invoice", sourceId: first }], action: { type: "account", targetAccountId: EXPENSE } }), { message: `Valve V2 on ${billNumber(first)} is an item, so its account comes from the item. Leave that line out.` });

  bills.voidPurchaseInvoice(businessId, userId, first);
  assert.deepEqual([booked(first, INVENTORY), booked(first, COST), differences(first), stockValue(item)], [0, 0, [], 0]);

  // Cheaper than it was received: cost of sales gets it back.
  const second = billReceipt(receiptId, "post", at("30"));
  assert.deepEqual([booked(second, INVENTORY), booked(second, COST), differences(second), gap()], [40_000, -10_000, [-10_000], start]);

  // Refund or cancel: the copy at another price books its own difference.
  const copyId = cancelOrCorrectInvoice(businessId, userId, "purchases", second, { choice: "copy", way: "void", reason: "Price" }).copyId!;
  bills.savePurchaseInvoice(businessId, userId, billInput(copyId, { ...at50(copyId), supplierInvoiceNumber: `SI-${++billNo}` }), "post", copyId);
  assert.deepEqual([booked(second, INVENTORY), booked(second, COST)], [0, 0]);
  assert.deepEqual([billOf(receiptId), booked(copyId, INVENTORY), booked(copyId, COST), gap()], [copyId, 40_000, 10_000, start]);
  function at50(id: string) { return { lines: (billInput(id) as { lines: object[] }).lines.map((line) => ({ ...line, unitPrice: "50" })) }; }

  // Credited: the note takes the money back on the account of stock corrections; the bill's own booking stays.
  debitNotes.saveDebitNote(businessId, userId, { supplierId, purchaseInvoiceId: copyId, date: today, currencyCode: "AED", lines: [{ ...priced({ description: "Back", quantity: "2", unitPrice: "50" }), expenseAccountId: "acct-inventory-adjustment-5010" }] } as never, "post");
  assert.deepEqual([booked(copyId, INVENTORY), booked(copyId, COST), gap()], [40_000, 10_000, start]);
});

test("foreign currency, VAT that can't be recovered and an inactive cost account: the difference is the bill's, to the fil", () => {
  const start = gap();
  const usd = newSupplier("Used in dollars", "USD");
  const item = newItem("Dollar valve");
  const receiptId = receiveFree([{ itemId: item, description: "Dollar valve", quantity: "3", unitCost: "33.33" }], { supplierId: usd });
  deliver(item, "1");
  sqlite.prepare("UPDATE accounts SET is_active = 0 WHERE id = ?").run(COST);
  try {
    const billId = billReceipt(receiptId, "post", { ...USD, lines: formOf(receiptId).lines.map((line) => ({ ...line, unitPrice: "11.11" })) });
    const inBase = pluck<number>("SELECT base_subtotal_minor FROM purchase_invoices WHERE id = ?", billId);
    assert.deepEqual([booked(billId, INVENTORY), booked(billId, COST), gap()], [9_999, inBase - 9_999, start]);
  } finally {
    sqlite.prepare("UPDATE accounts SET is_active = 1 WHERE id = ?").run(COST);
  }
});

test("a receipt put right after its bill: the stock and the booked difference follow", () => {
  const start = gap();
  // Ten received by mistake, six billed at 12: corrected to six, the stock takes the bill's price.
  const item = newItem("Miscounted");
  const receiptId = receiveFree([{ itemId: item, description: "Miscounted", quantity: "10" }]);
  const billId = billReceipt(receiptId, "post", { lines: formOf(receiptId).lines.map((line) => ({ ...line, quantity: "6", unitPrice: "12" })) });
  assert.deepEqual([differences(billId), stockValue(item)], [[], 11_200]);
  const input = receipts.goodsReceiptToInput(receipts.getGoodsReceipt(businessId, userId, receiptId)!);
  receipts.saveGoodsReceipt(businessId, userId, { ...input, lines: input.lines.map((line) => ({ ...line, quantity: "6" })) }, "post", receiptId);
  assert.deepEqual([differences(billId), booked(billId, COST), stockValue(item), gap()], [[], 0, 7_200, start]);

  // Used, billed dearer, then the delivery and the receipt are void: received again from the bill, at its price.
  const back = newItem("Received again");
  const first = receiveFree([{ itemId: back, description: "Received again", quantity: "2" }]);
  const out = deliver(back, "1");
  const second = billReceipt(first, "post", { lines: formOf(first).lines.map((line) => ({ ...line, unitPrice: "13" })) });
  assert.deepEqual([differences(second), gap()], [[600], start]);
  deliveries.voidDeliveryNote(businessId, userId, idOf(out));
  receipts.voidGoodsReceipt(businessId, userId, first);
  assert.deepEqual([differences(second), stockValue(back)], [[], 0]);
  receipts.saveGoodsReceipt(businessId, userId, { ...formData.newGoodsReceiptInput(businessId, userId, { invoiceId: second }), locationId: location }, "post");
  assert.deepEqual([stockValue(back), gap()], [2_600, start]);
});

test("refusals: draft, void, already billed, other supplier, other order, inactive supplier", () => {
  const item = newItem("Refused");
  const orderId = newOrder([{ itemId: item, description: "Refused", quantity: "5" }]);
  const open = (receiptId: string) => () => goodsReceiptBillInput(businessId, userId, receiptId);
  const draft = receive({ orderId }, ["1"], {}, "draft");
  assert.throws(open(draft), { message: `Post goods receipt ${numberOf(draft)} first.` });
  const voided = receive({ orderId }, ["1"]);
  receipts.voidGoodsReceipt(businessId, userId, voided);
  assert.throws(open(voided), { message: `Goods receipt ${numberOf(voided)} is void.` });
  assert.throws(open(randomUUID()), { message: "Goods receipt not found." });

  const receiptId = receive({ orderId }, ["1"]);
  const inTwoTabs = formOf(receiptId);
  const elsewhere = `Goods receipt ${numberOf(receiptId)} on this invoice belongs to order ${order(orderId).order.orderNumber}. Keep that order, or leave the order empty.`;
  const count = () => pluck<number>("SELECT COUNT(*) FROM purchase_invoices");
  const before = count();
  assert.throws(() => billReceipt(receiptId, "draft", { supplierId: newSupplier("Somebody else"), purchaseOrderId: "" }), { message: `Goods receipt ${numberOf(receiptId)} is from another supplier.` });
  assert.throws(() => billReceipt(receiptId, "draft", { purchaseOrderId: newOrder([{ itemId: item, description: "Refused", quantity: "1" }]) }), { message: elsewhere });
  assert.equal(count(), before, "nothing was saved");
  const billId = billReceipt(receiptId, "draft");
  const taken = `Goods receipt ${numberOf(receiptId)} is already on purchase invoice ${billNumber(billId)}. Delete that draft to invoice it again.`;
  assert.throws(open(receiptId), { message: taken });
  assert.throws(() => bills.savePurchaseInvoice(businessId, userId, { ...inTwoTabs, supplierInvoiceNumber: "TAB-2" } as never, "post"), { message: taken });

  // The draft moved to another order: its goods came on their own one.
  assert.throws(() => bills.savePurchaseInvoice(businessId, userId, billInput(billId, { purchaseOrderId: newOrder([{ itemId: item, description: "Refused", quantity: "1" }]) }), "draft", billId), { message: elsewhere });
  bills.savePurchaseInvoice(businessId, userId, billInput(billId, { purchaseOrderId: "" }), "draft", billId);
  assert.equal(pluck("SELECT purchase_order_id FROM goods_receipts WHERE id = ?", receiptId), orderId);

  const gone = newSupplier("Gone");
  const last = receiveFree([{ description: "Paper", quantity: "1" }], { supplierId: gone });
  sqlite.prepare("UPDATE suppliers SET is_active = 0 WHERE id = ?").run(gone);
  // An inactive supplier is still billed for what he delivered.
  billReceipt(last);
});

test("a bill debited in full still holds the receipt until it is void; the list and the receipt page know", () => {
  const item = newItem("Returned");
  const receiptId = receive({ orderId: newOrder([{ itemId: item, description: "Returned", quantity: "1", unitPrice: "100" }]) }, []);
  const offered = () => [
    Boolean(receipts.getGoodsReceipt(businessId, userId, receiptId)!.receipt.can_be_invoiced),
    Boolean(listDocuments("goods-receipt", businessId, userId, { q: numberOf(receiptId) } as never).rows[0].canBeInvoiced),
  ];
  assert.deepEqual(offered(), [true, true]);
  const billId = billReceipt(receiptId);
  assert.deepEqual(offered(), [false, false]);
  const debit = (price: string) => idOf(debitNotes.saveDebitNote(businessId, userId, { supplierId, purchaseInvoiceId: billId, date: today, currencyCode: "AED", lines: [{ ...priced({ description: "Back", quantity: "1", unitPrice: price }), expenseAccountId: EXPENSE }] } as never, "post"));
  // A debit note takes nothing off the inventory account: a second bill would count the goods twice.
  const note = debit("100");
  assert.deepEqual(offered(), [false, false]);
  assert.throws(() => goodsReceiptBillInput(businessId, userId, receiptId), { message: `Goods receipt ${numberOf(receiptId)} is already on purchase invoice ${billNumber(billId)}. Use Refund or cancel on that invoice first.` });
  debitNotes.voidDebitNote(businessId, userId, note);
  bills.voidPurchaseInvoice(businessId, userId, billId);
  assert.deepEqual(offered(), [true, true]);
  const again = billReceipt(receiptId);
  assert.equal(billOf(receiptId), again);
});

test("as on the sales side: the cost isn't discounted twice, the bill's order keeps the goods, an inactive item is named", () => {
  const start = gap();
  const [item, extra] = [newItem("Ordered"), newItem("Beside the order")];
  const orderId = newOrder([{ itemId: item, description: "Ordered", quantity: "2", unitPrice: "100" }], { documentDiscountType: "percentage", documentDiscountValue: "10" });
  const receiptId = receiveFree([{ itemId: item, description: "Ordered", quantity: "2", unitCost: "90" }, { itemId: extra, description: "Beside the order", quantity: "3", unitCost: "11.40" }], { purchaseOrderId: orderId });
  billReceipt(receiptId);
  assert.deepEqual([stockValue(item), stockValue(extra), gap()], [18_000, 3_420, start]);

  const another = newOrder([{ itemId: item, description: "Ordered", quantity: "1" }]);
  const loose = receiveFree([{ itemId: item, description: "Ordered", quantity: "1" }]);
  bills.voidPurchaseInvoice(businessId, userId, billReceipt(loose, "post", { purchaseOrderId: another }));
  assert.equal(order(another).lines[0].receivedMicros, 10_000);

  sqlite.prepare("UPDATE inventory_items SET is_active = 0 WHERE id = ?").run(item);
  assert.throws(() => goodsReceiptBillInput(businessId, userId, loose), { message: "Item Ordered is inactive. Activate it first." });
});

test("the receipt's PDF names its bill once that is posted", () => {
  const receiptId = receiveFree([{ description: "Printed", quantity: "1" }]);
  const printed = (number: string) => JSON.stringify(getDocumentViewData(businessId, userId, "Demo", "AED", "goods-receipt", receiptId).data).includes(number);
  const billId = billReceipt(receiptId, "draft");
  assert.equal(printed(billNumber(billId)), false);
  bills.postPurchaseInvoiceDoc(businessId, userId, billId);
  assert.equal(printed(pluck("SELECT COALESCE(NULLIF(supplier_invoice_number, ''), internal_number) FROM purchase_invoices WHERE id = ?", billId)), true);
});

test("formatting, sections, terms and projects come along", () => {
  const rich = (text: string) => ({ type: "doc", content: [{ type: "paragraph", content: [{ type: "text", marks: [{ type: "bold" }], text }] }] });
  const section = { id: "s1", kind: "text", placement: "above", title: "Scope", body: rich("Level 2") };
  const terms = [{ id: "t1", title: "Payment", body: rich("30 days") }];
  const orderId = newOrder([{ description: "Duct work", descriptionRich: rich("Duct work"), quantity: "2", unitPrice: "80", projectId }], { subject: "Phase 1", contentSections: [section], termsSections: terms });
  const receiptId = receiveFree([
    { description: "Duct work", quantity: "1", projectId },
    { description: "Extra bracket", descriptionRich: rich("Extra bracket"), quantity: "3", unitCost: "4" },
  ], { purchaseOrderId: orderId });
  const form = formOf(receiptId);
  assert.deepEqual(form.lines.map((line) => [line.description, line.quantity, line.unitPrice, line.projectId]), [["Duct work", "1", "80.00", projectId], ["Extra bracket", "3", "4.00", ""]]);
  const parsed = purchaseInvoiceInputSchema.parse(form);
  assert.deepEqual([parsed.subject, (parsed.contentSections as { title: string }[])[0].title, (parsed.termsSections as { title: string }[])[0].title], ["Phase 1", "Scope", "Payment"]);
  const billId = idOf(bills.savePurchaseInvoice(businessId, userId, form as never, "draft"));
  const { lines } = bills.getPurchaseInvoice(businessId, userId, billId)!;
  for (const [index, text] of ["Duct work", "Extra bracket"].entries()) assert.ok(lines[index].descriptionRich?.includes("bold") && lines[index].descriptionRich.includes(text), `${text} is still bold`);
});

test("permissions: Inventory alone can't bill a receipt; Purchases alone can, stock value included", () => {
  const member = (modules: Record<string, string[]>) => {
    const id = randomUUID();
    getSystemDb().insert(users).values({ id, name: "Member", email: `${id}@example.test`, emailVerified: true, createdAt: new Date(), updatedAt: new Date(), isSuperAdmin: false, status: "active", maxBusinesses: 0, maxUsers: 0, isTenantAdmin: false }).run();
    getSystemDb().insert(memberships).values({ id: randomUUID(), businessId, userId: id, role: "standard", modulesJson: JSON.stringify(modules), createdAt: new Date().toISOString() }).run();
    return id;
  };
  const all = ["view", "create", "edit", "post", "delete"];
  const [storekeeper, buyer] = [member({ inventory: all }), member({ purchases: all })];
  const start = gap();
  const item = newItem("Shared");
  const receiptId = receiveFree([{ itemId: item, description: "Shared", quantity: "1" }]);
  const form = formOf(receiptId, { lines: formOf(receiptId).lines.map((line) => ({ ...line, unitPrice: "12" })) });
  assert.throws(() => bills.savePurchaseInvoice(businessId, storekeeper, form as never, "draft"), /PERMISSION_DENIED/);
  assert.equal(billOf(receiptId), null);
  bills.savePurchaseInvoice(businessId, buyer, form as never, "post");
  assert.deepEqual([stockValue(item), gap()], [1_200, start]);
});
