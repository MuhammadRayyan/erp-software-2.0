import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";

// Deliveries and goods receipts are flexible on both sides, as in Manager:
// no quantity limits (more than ordered or invoiced is accepted and shown as
// over-delivered / over-received), one rule for what counts on an order, and
// one rule for an item's "To deliver" / "To receive".
Object.assign(process.env, {
  ERP_DATA_DIR: mkdtempSync(path.join(tmpdir(), "modern-erp-order-fulfilment-")),
  BETTER_AUTH_SECRET: "e2e-secret-order-fulfilment",
  NODE_ENV: "test",
});

const { seedDemoData } = await import("../../src/core/db/seed");
const { getBusinessDb } = await import("../../src/core/db/business");
const { createCustomer } = await import("../../src/modules/customers/customer-service");
const { createSupplier } = await import("../../src/modules/suppliers/supplier-service");
const salesOrders = await import("../../src/modules/sales-orders/sales-order-service");
const invoices = await import("../../src/modules/sales-invoices/invoice-service");
const purchaseOrders = await import("../../src/modules/purchase-orders/purchase-order-service");
const bills = await import("../../src/modules/purchase-invoices/purchase-invoice-service");
const { saveGoodsReceipt, voidGoodsReceipt, goodsReceiptLinesFromSource, getGoodsReceipt, goodsReceiptToInput } = await import("../../src/modules/inventory/goods-receipt-service");
const { saveDeliveryNote } = await import("../../src/modules/inventory/delivery-note-service");
const { getDefaultInventoryLocation } = await import("../../src/modules/inventory/inventory-location-service");
const { saveInventoryItem, listInventoryItems, getInventoryItem } = await import("../../src/modules/inventory/inventory-item-service");
const { allocateFulfilment } = await import("../../src/modules/documents/engine/order-fulfilment");
const { getItemsToReceiveReport, getItemsToDeliverReport } = await import("../../src/modules/inventory/inventory-report-service");
const { cancelInvoiceWithCreditNote } = await import("../../src/modules/sales-credit-notes/credit-note-service");
const { fulfillmentFlowStep } = await import("../../src/components/documents/flow-steps");
const { getBusinessTodayIso } = await import("../../src/core/format");

const seeded = await seedDemoData();
const businessId = seeded.business.id;
const userId = seeded.admin.id;
const { sqlite } = getBusinessDb(businessId, userId);
const today = getBusinessTodayIso();
const id = (value: unknown) => (typeof value === "string" ? value : (value as { id: string }).id);
const SVAT5 = (sqlite.prepare("SELECT id FROM tax_codes WHERE rate_basis_points = 500 AND direction IN ('sales','both') AND is_active = 1 LIMIT 1").get() as { id: string }).id;
const PVAT5 = "tax-uae-vat-5-purchases";
const EXPENSE = (sqlite.prepare("SELECT id FROM accounts WHERE type = 'expense' LIMIT 1").get() as { id: string }).id;
const INCOME = (sqlite.prepare("SELECT id FROM accounts WHERE type = 'income' LIMIT 1").get() as { id: string }).id;
const customerId = createCustomer(businessId, userId, { name: "Fulfilment Customer LLC", isActive: true });
const supplierId = createSupplier(businessId, userId, { name: "Fulfilment Supplier LLC" } as never) as unknown as string;
const location = getDefaultInventoryLocation(businessId, userId)!.id;
const unitId = sqlite.prepare("SELECT id FROM units_of_measure LIMIT 1").pluck().get() as string;

let skus = 0;
/** A fresh item, so no demo document touches its figures. */
const newItem = (name: string) => id(saveInventoryItem(businessId, userId, {
  trackStock: true,
  sku: `FUL-${++skus}`, name, unitId, salesPrice: "20.00", purchasePrice: "10.00",
  salesAccountId: "acct-sales-4000", inventoryAssetAccountId: "acct-inventory-1210", costOfSalesAccountId: "acct-cost-sales-5000", isActive: true,
} as never));

type Line = { itemId?: string; description: string; quantity: string; unitPrice?: string };
const tradeLine = (taxCodeId: string) => (l: Line) => ({ discountType: "none", discountValue: "0", taxCodeId, unitPrice: "10", ...l });

// Purchases
const newPo = (lines: Line[], intent: "issue" | "draft" = "issue") =>
  id(purchaseOrders.savePurchaseOrder(businessId, userId, { supplierId, date: today, lines: lines.map(tradeLine(PVAT5)) } as never, intent));
const editPo = (orderId: string, lines: Line[]) =>
  purchaseOrders.savePurchaseOrder(businessId, userId, { supplierId, date: today, lines: lines.map(tradeLine(PVAT5)) } as never, "issue", orderId);
const po = (orderId: string) => purchaseOrders.getPurchaseOrder(businessId, userId, orderId)!;
let billNo = 0;
const billFromPo = (orderId: string) => {
  const part = purchaseOrders.purchaseOrderBillInput(businessId, userId, orderId, { mode: "remaining" });
  return id(bills.savePurchaseInvoice(businessId, userId, {
    supplierId, supplierInvoiceNumber: `FUL-BILL-${++billNo}`, invoiceDate: today, dueDate: today, currencyCode: "AED", purchaseOrderId: orderId,
    amountsIncludeTax: false, documentDiscountType: part.documentDiscountType, documentDiscountValue: part.documentDiscountValue,
    lines: part.lines.map((line) => ({ ...line, expenseAccountId: EXPENSE })),
  } as never, "post"));
};
const plainBill = (lines: Line[]) => id(bills.savePurchaseInvoice(businessId, userId, {
  supplierId, supplierInvoiceNumber: `FUL-BILL-${++billNo}`, invoiceDate: today, dueDate: today, currencyCode: "AED",
  lines: lines.map((l) => ({ ...tradeLine(PVAT5)(l), expenseAccountId: EXPENSE })),
} as never, "post"));
const billLines = (billId: string) => bills.getPurchaseInvoice(businessId, userId, billId)!.lines;
/** Posts a goods receipt; `from` links it to an order's or bill's lines (by item). */
const receive = (itemId: string, quantity: string, from: { orderId?: string; billId?: string } = {}) => {
  const orderLine = from.orderId ? po(from.orderId).lines.find((l) => l.itemId === itemId) : undefined;
  const billLine = from.billId ? billLines(from.billId).find((l) => l.itemId === itemId) : undefined;
  return id(saveGoodsReceipt(businessId, userId, {
    supplierId, purchaseOrderId: from.orderId ?? "", purchaseInvoiceId: from.billId ?? "", date: today, locationId: location, reference: "", projectId: "", notes: "",
    lines: [{ itemId, description: "Goods", quantity, unitCost: "10.00", projectId: "", purchaseOrderLineId: orderLine?.id ?? "", purchaseInvoiceLineId: billLine?.id ?? "" }],
  }, "post"));
};

// Sales
const newSo = (lines: Line[]) =>
  id(salesOrders.saveSalesOrder(businessId, userId, { customerId, date: today, lines: lines.map(tradeLine(SVAT5)) } as never, "issue"));
const so = (orderId: string) => salesOrders.getSalesOrder(businessId, userId, orderId)!;
const invoiceSo = (orderId: string) => {
  const invoiceId = salesOrders.createInvoiceFromSalesOrder(businessId, userId, orderId, { mode: "remaining" });
  invoices.postInvoice(businessId, userId, invoiceId);
  return invoiceId;
};
const plainInvoice = (lines: Line[]) => {
  const invoiceId = id(invoices.createInvoice(businessId, userId, {
    customerId, invoiceDate: today, dueDate: today, currencyCode: "AED",
    lines: lines.map((l) => ({ ...tradeLine(SVAT5)(l), salesAccountId: INCOME })),
  } as never, "draft"));
  invoices.postInvoice(businessId, userId, invoiceId);
  return invoiceId;
};
const deliver = (itemId: string, quantity: string, from: { orderId?: string; invoiceId?: string } = {}) => {
  const invoiceLine = from.invoiceId ? invoices.getInvoice(businessId, userId, from.invoiceId)!.lines.find((l) => l.itemId === itemId) : undefined;
  return id(saveDeliveryNote(businessId, userId, {
    customerId, salesInvoiceId: from.invoiceId ?? "", salesOrderId: from.orderId ?? "", date: today, locationId: location, reference: "", projectId: "", notes: "",
    lines: [{ itemId, description: "Goods", quantity, projectId: "", salesInvoiceLineId: invoiceLine?.id ?? "" }],
  }, "post"));
};

/** The item's rows on the Items to receive / Items to deliver reports. */
const reportRows = (itemId: string) => ({
  receive: getItemsToReceiveReport(businessId, userId).filter((r) => r.item_id === itemId),
  deliver: getItemsToDeliverReport(businessId, userId).filter((r) => r.item_id === itemId),
});
const sumLeft = (rows: readonly { left_micros: number }[]) => rows.reduce((total, r) => total + r.left_micros, 0);

/** The item list's and the item page's figures, which must agree, and the reports' rows, which must add up to them. */
const figures = (itemId: string) => {
  const row = listInventoryItems(businessId, userId).find((r) => r.id === itemId)!;
  const page = getInventoryItem(businessId, userId, itemId)!;
  assert.deepEqual([row.to_receive_micros, row.to_deliver_micros], [page.toReceiveMicros, page.toDeliverMicros], "the item list and the item page agree");
  const rows = reportRows(itemId);
  assert.deepEqual([sumLeft(rows.receive), sumLeft(rows.deliver)], [page.toReceiveMicros, page.toDeliverMicros], "the reports' rows add up to the item's figures");
  for (const r of [...rows.receive, ...rows.deliver]) {
    assert.ok(r.left_micros > 0, "only lines with something left are listed");
    assert.equal(r.left_micros, r.quantity_micros - r.done_micros, "left = quantity less what was delivered (received)");
  }
  return { toReceive: page.toReceiveMicros, toDeliver: page.toDeliverMicros };
};

test("allocation: pooled by item, in line order, each line up to its quantity; the rest is surplus", () => {
  const lines = [
    { id: "a", key: "x", quantityMicros: 60_000 },
    { id: "b", key: "text:fitting", quantityMicros: 10_000 },
    { id: "c", key: "x", quantityMicros: 40_000 },
    { id: "d", key: "y", quantityMicros: 0 },
  ];
  const partial = allocateFulfilment(lines, new Map([["x", 80_000]]));
  assert.deepEqual([...partial.doneByLine], [["a", 60_000], ["b", 0], ["c", 20_000], ["d", 0]]);
  assert.equal(partial.surplusMicros, 0);
  const over = allocateFulfilment(lines, new Map([["x", 125_000], ["y", 5_000], ["z", 7_500]]));
  assert.deepEqual([...over.doneByLine].map(([, v]) => v), [60_000, 0, 40_000, 0]);
  assert.equal(over.surplusMicros, 25_000 + 5_000 + 7_500, "beyond the lines, a zero-quantity line and an item not on the order");
  assert.equal(allocateFulfilment([], new Map()).surplusMicros, 0);
  assert.deepEqual([...over.overByLine], [["c", 25_000], ["d", 5_000]], "shown on the last line of those goods");
  // Goods that name a line go there first, as far as its quantity goes.
  const named = allocateFulfilment(lines, new Map([["x", 70_000]]), new Map([["c", 50_000]]));
  assert.deepEqual([[...named.doneByLine].map(([, v]) => v), named.surplusMicros], [[30_000, 0, 40_000, 0], 0]);
});

test("receive 12 against a purchase order of 10: allowed, over-received 2; voiding the receipt undoes it", () => {
  const item = newItem("Cement bag");
  const orderId = newPo([{ itemId: item, description: "Cement bag", quantity: "10" }]);
  assert.equal(figures(item).toReceive, 100_000);
  const receiptId = receive(item, "12", { orderId });
  let order = po(orderId);
  assert.deepEqual([order.lines[0].receivedMicros, order.lines[0].remainingMicros, order.fulfilment.surplusMicros], [120_000, 0, 20_000]);
  assert.deepEqual(order.fulfilment.documents.map((d) => [d.id, d.status]), [[receiptId, "posted"]]);
  const step = fulfillmentFlowStep(order.lines, { kind: "receipt", surplusMicros: order.fulfilment.surplusMicros, documents: order.fulfilment.documents.map((d) => ({ ...d, href: `/r/${d.id}` })) })!;
  assert.deepEqual([step.documentNumber, step.statusLabel, step.state, step.href], [order.fulfilment.documents[0].number, "Over-received", "completed", `/r/${receiptId}`]);
  assert.equal(figures(item).toReceive, 0, "a surplus does not go below zero");
  assert.deepEqual(goodsReceiptLinesFromSource(businessId, userId, { orderId }), [], "nothing left to receive on the order");

  voidGoodsReceipt(businessId, userId, receiptId);
  order = po(orderId);
  assert.deepEqual([order.lines[0].receivedMicros, order.lines[0].remainingMicros, order.fulfilment.surplusMicros], [0, 100_000, 0]);
  assert.deepEqual(order.fulfilment.documents, [], "a void receipt is not listed");
  assert.equal(figures(item).toReceive, 100_000);
});

test("partial quantities: 2.5 received of 4 leaves 1.5 on the order and the item", () => {
  const item = newItem("Copper wire (m)");
  const orderId = newPo([{ itemId: item, description: "Copper wire", quantity: "4" }]);
  receive(item, "2.5", { orderId });
  assert.deepEqual([po(orderId).lines[0].receivedMicros, po(orderId).lines[0].remainingMicros], [25_000, 15_000]);
  assert.equal(figures(item).toReceive, 15_000);
  const [line] = goodsReceiptLinesFromSource(businessId, userId, { orderId });
  assert.equal(line.quantity, "1.5", "the next receipt is filled in with what is left");
});

test("deliver from a sales order, then invoice it: To deliver is 0 (no double count)", () => {
  const item = newItem("Cable tray");
  receive(item, "50");
  const orderId = newSo([{ itemId: item, description: "Cable tray", quantity: "10" }]);
  assert.equal(figures(item).toDeliver, 100_000);
  deliver(item, "10", { orderId });
  assert.equal(figures(item).toDeliver, 0);
  invoiceSo(orderId);
  assert.equal(so(orderId).order.documentStatus, "completed");
  assert.deepEqual([so(orderId).lines[0].receivedMicros, figures(item).toDeliver], [100_000, 0], "the invoice of a delivered order adds nothing to deliver");
});

test("deliver partly from the order and partly from its invoice; over-deliver from the invoice", () => {
  const item = newItem("Junction box");
  receive(item, "50");
  const orderId = newSo([{ itemId: item, description: "Junction box", quantity: "10" }]);
  deliver(item, "4", { orderId });
  const invoiceId = invoiceSo(orderId);
  deliver(item, "3", { invoiceId });
  let order = so(orderId);
  assert.deepEqual([order.lines[0].receivedMicros, order.lines[0].remainingMicros, order.fulfilment.surplusMicros], [70_000, 30_000, 0]);
  assert.equal(order.fulfilment.documents.length, 2, "both delivery notes count on the order");
  assert.equal(figures(item).toDeliver, 30_000, "an order completed by its invoices still expects its goods");
  // Five more from the invoice: two beyond the order (no limit; stock on hand still checked).
  deliver(item, "5", { invoiceId });
  order = so(orderId);
  assert.deepEqual([order.lines[0].remainingMicros, order.fulfilment.surplusMicros], [0, 20_000]);
  const step = fulfillmentFlowStep(order.lines, { kind: "delivery", surplusMicros: order.fulfilment.surplusMicros, documents: order.fulfilment.documents.map((d) => ({ ...d, href: `/d/${d.id}` })) })!;
  assert.deepEqual([step.documentNumber, step.statusLabel, step.documents?.length], ["3 delivery notes", "Over-delivered", 3]);
  assert.equal(figures(item).toDeliver, 0);
  assert.throws(() => deliver(item, "1000", { invoiceId }), /are available/, "stock on hand still limits a delivery");
});

test("the same item on two order lines fills them in order", () => {
  const item = newItem("Steel bar");
  const orderId = newPo([
    { itemId: item, description: "Steel bar, phase 1", quantity: "6" },
    { description: "Cutting service", quantity: "1" },
    { itemId: item, description: "Steel bar, phase 2", quantity: "4" },
  ]);
  receive(item, "8", { orderId });
  let order = po(orderId);
  assert.deepEqual(order.lines.map((l) => [l.receivedMicros, l.itemId ? l.remainingMicros : null]), [[60_000, 0], [0, null], [20_000, 20_000]]);
  assert.equal(figures(item).toReceive, 20_000);
  const step = fulfillmentFlowStep(order.lines, { kind: "receipt", surplusMicros: order.fulfilment.surplusMicros, documents: order.fulfilment.documents.map((d) => ({ ...d, href: `/r/${d.id}` })) })!;
  assert.deepEqual([step.statusLabel, step.state], ["Partially received", "pending"]);
  receive(item, "3", { orderId });
  order = po(orderId);
  assert.deepEqual([order.lines.filter((l) => l.itemId).map((l) => l.remainingMicros), order.fulfilment.surplusMicros], [[0, 0], 10_000]);
});

test("a purchase order closed by billing still expects its goods; one closed by hand does not; drafts and cancelled never", () => {
  const item = newItem("Paint drum");
  const billed = newPo([{ itemId: item, description: "Paint drum", quantity: "10" }]);
  billFromPo(billed);
  assert.deepEqual([po(billed).order.status, po(billed).order.closedByInvoicing], ["closed", true]);
  assert.equal(figures(item).toReceive, 100_000, "billed before the goods arrived");
  receive(item, "4", { orderId: billed });
  assert.equal(figures(item).toReceive, 60_000);

  const byHand = newPo([{ itemId: item, description: "Paint drum", quantity: "5" }]);
  assert.equal(figures(item).toReceive, 110_000);
  purchaseOrders.closePurchaseOrder(businessId, userId, byHand);
  assert.equal(figures(item).toReceive, 60_000, "closed by hand: nothing more expected");
  newPo([{ itemId: item, description: "Paint drum", quantity: "7" }], "draft");
  const cancelled = newPo([{ itemId: item, description: "Paint drum", quantity: "9" }]);
  purchaseOrders.cancelPurchaseOrder(businessId, userId, cancelled);
  assert.equal(figures(item).toReceive, 60_000);
});

test("a purchase order line removed after its goods arrived: allowed, the goods show as over-received", () => {
  const item = newItem("Tile box");
  const other = newItem("Grout bag");
  const orderId = newPo([{ itemId: item, description: "Tile box", quantity: "5" }, { itemId: other, description: "Grout bag", quantity: "2" }]);
  receive(item, "5", { orderId });
  editPo(orderId, [{ itemId: other, description: "Grout bag", quantity: "2" }]);
  const order = po(orderId);
  assert.deepEqual([order.lines.length, order.fulfilment.surplusMicros, order.fulfilment.documents.length], [1, 50_000, 1]);
  assert.deepEqual([figures(item).toReceive, figures(other).toReceive], [0, 20_000]);
  // Put back: the receipt counts on the line again (by item).
  editPo(orderId, [{ itemId: item, description: "Tile box", quantity: "5" }, { itemId: other, description: "Grout bag", quantity: "2" }]);
  assert.deepEqual([po(orderId).lines[0].receivedMicros, po(orderId).fulfilment.surplusMicros], [50_000, 0]);
  // Its detached receipt can still be edited: the line is taken as the order's line for the same item.
  const receiptId = order.fulfilment.documents[0].id;
  const record = getGoodsReceipt(businessId, userId, receiptId)!;
  const input = goodsReceiptToInput(record);
  assert.equal(input.lines[0].purchaseOrderLineId, "", "detached when the line was removed");
  saveGoodsReceipt(businessId, userId, { ...input, lines: [{ ...input.lines[0], quantity: "6" }] }, "post", receiptId);
  assert.deepEqual([po(orderId).lines[0].receivedMicros, po(orderId).fulfilment.surplusMicros], [60_000, 10_000]);
  assert.equal(getGoodsReceipt(businessId, userId, receiptId)!.lines[0].purchase_order_line_id, po(orderId).lines[0].id, "linked again");
  // An item that is not on the order can be received against it too (as a sales delivery can): it shows as over-received.
  const before = po(orderId).fulfilment.surplusMicros;
  receive(newItem("Not ordered"), "1", { orderId });
  assert.equal(po(orderId).fulfilment.surplusMicros, before + 10_000);
});

test("a receipt made from a purchase order's bill counts as received on the order", () => {
  const item = newItem("Pipe length");
  const orderId = newPo([{ itemId: item, description: "Pipe length", quantity: "10" }]);
  const billId = billFromPo(orderId);
  const receiptId = receive(item, "10", { billId });
  const order = po(orderId);
  assert.deepEqual([order.lines[0].receivedMicros, order.lines[0].remainingMicros], [100_000, 0]);
  assert.deepEqual(order.fulfilment.documents.map((d) => d.id), [receiptId], "listed in the order's goods receipt step");
  assert.deepEqual(goodsReceiptLinesFromSource(businessId, userId, { orderId }), [], "the order has nothing left to receive");
  assert.deepEqual(goodsReceiptLinesFromSource(businessId, userId, { invoiceId: billId }), [], "nor does the bill");
  assert.equal(figures(item).toReceive, 0);
});

test("invoices and bills without an order count on their own, each at zero at least", () => {
  const item = newItem("Sealant tube");
  receive(item, "40");
  const overDelivered = plainInvoice([{ itemId: item, description: "Sealant tube", quantity: "5" }]);
  deliver(item, "7", { invoiceId: overDelivered });
  plainInvoice([{ itemId: item, description: "Sealant tube", quantity: "3" }]);
  assert.equal(figures(item).toDeliver, 30_000, "two over on one invoice do not cover another");

  const billId = plainBill([{ itemId: item, description: "Sealant tube", quantity: "4" }]);
  receive(item, "1", { billId });
  assert.equal(figures(item).toReceive, 30_000);
  const [left] = goodsReceiptLinesFromSource(businessId, userId, { invoiceId: billId });
  assert.equal(left.quantity, "3", "a bill's next receipt is filled in with what is left on it");
  receive(item, "6", { billId });
  assert.equal(figures(item).toReceive, 0);
});

test("Items to receive / Items to deliver list the lines behind the item figures", () => {
  const short = (rows: ReturnType<typeof reportRows>["receive"]) => rows.map((r) => [r.source, r.document_id, r.quantity_micros, r.done_micros, r.left_micros]);

  // Received from the purchase order's bill: the order line shows it, the bill is not listed again.
  const piped = newItem("Report pipe");
  const pipeOrder = newPo([{ itemId: piped, description: "Report pipe", quantity: "10" }]);
  const pipeBill = billFromPo(pipeOrder);
  receive(piped, "4", { billId: pipeBill });
  assert.equal(figures(piped).toReceive, 60_000);
  assert.deepEqual(short(reportRows(piped).receive), [["order", pipeOrder, 100_000, 40_000, 60_000]]);
  const [pipeRow] = reportRows(piped).receive;
  assert.deepEqual([pipeRow.document_number, pipeRow.party_name], [sqlite.prepare("SELECT order_number FROM purchase_orders WHERE id = ?").pluck().get(pipeOrder), "Fulfilment Supplier LLC"]);
  receive(piped, "6", { billId: pipeBill });
  assert.deepEqual([figures(piped).toReceive, reportRows(piped).receive.length], [0, 0]);

  // Over-received on one order does not reduce another order's line.
  const over = newItem("Report beam");
  const overOrder = newPo([{ itemId: over, description: "Report beam", quantity: "3" }]);
  const openOrder = newPo([{ itemId: over, description: "Report beam", quantity: "2.5" }]);
  receive(over, "5", { orderId: overOrder });
  assert.equal(figures(over).toReceive, 25_000);
  assert.deepEqual(short(reportRows(over).receive), [["order", openOrder, 25_000, 0, 25_000]]);
  // Closed by hand: nothing more expected, the line leaves the report.
  purchaseOrders.closePurchaseOrder(businessId, userId, openOrder);
  assert.deepEqual([figures(over).toReceive, reportRows(over).receive.length], [0, 0]);

  // A bill without an order, part received; the same item on two of its lines fills them in order.
  const loose = newItem("Report panel");
  const looseBill = plainBill([{ itemId: loose, description: "Report panel A", quantity: "2" }, { itemId: loose, description: "Report panel B", quantity: "3" }]);
  receive(loose, "3", { billId: looseBill });
  assert.equal(figures(loose).toReceive, 20_000);
  assert.deepEqual(short(reportRows(loose).receive), [["invoice", looseBill, 30_000, 10_000, 20_000]]);
  assert.equal(reportRows(loose).receive[0].expected_date, null, "a bill has no expected date");

  // Delivered from the sales order, then invoiced: nothing listed (not the order, not its invoice).
  const tray = newItem("Report tray");
  receive(tray, "30");
  const trayOrder = newSo([{ itemId: tray, description: "Report tray", quantity: "8" }]);
  deliver(tray, "5", { orderId: trayOrder });
  assert.equal(figures(tray).toDeliver, 30_000);
  assert.deepEqual(short(reportRows(tray).deliver), [["order", trayOrder, 80_000, 50_000, 30_000]], "a sales order is listed, not only invoices");
  assert.equal(reportRows(tray).deliver[0].expected_date, sqlite.prepare("SELECT delivery_date FROM sales_orders WHERE id = ?").pluck().get(trayOrder));
  invoiceSo(trayOrder);
  assert.deepEqual(short(reportRows(tray).deliver), [["order", trayOrder, 80_000, 50_000, 30_000]], "its invoice is not listed as well");
  deliver(tray, "3", { orderId: trayOrder });
  assert.deepEqual([figures(tray).toDeliver, reportRows(tray).deliver.length], [0, 0]);

  // An invoice without an order is listed; one credited in full is not.
  const kept = plainInvoice([{ itemId: tray, description: "Report tray", quantity: "2" }]);
  const credited = plainInvoice([{ itemId: tray, description: "Report tray", quantity: "4" }]);
  assert.equal(figures(tray).toDeliver, 60_000);
  cancelInvoiceWithCreditNote(businessId, userId, credited);
  assert.equal(figures(tray).toDeliver, 20_000);
  assert.deepEqual(short(reportRows(tray).deliver), [["invoice", kept, 20_000, 0, 20_000]]);
  const [keptRow] = reportRows(tray).deliver;
  assert.deepEqual([keptRow.document_number, keptRow.party_name, keptRow.expected_date], [sqlite.prepare("SELECT invoice_number FROM sales_invoices WHERE id = ?").pluck().get(kept), "Fulfilment Customer LLC", null], "an invoice has no expected date (its due date is for payment)");

  // Every item of the business (demo documents and this file's alike): the reports add up to the item list.
  const toReceive = getItemsToReceiveReport(businessId, userId);
  const toDeliver = getItemsToDeliverReport(businessId, userId);
  for (const item of listInventoryItems(businessId, userId)) {
    assert.equal(sumLeft(toReceive.filter((r) => r.item_id === item.id)), item.to_receive_micros, `${item.name}: To receive`);
    assert.equal(sumLeft(toDeliver.filter((r) => r.item_id === item.id)), item.to_deliver_micros, `${item.name}: To deliver`);
  }
  assert.ok(toReceive.every((r) => r.document_number && r.party_name && r.item_name), "every row names its document, party and item");
});

test("over-receipt and over-delivery post balanced entries; receipts post no journal", () => {
  const unbalanced = sqlite.prepare(`SELECT je.id FROM journal_entries je INNER JOIN journal_lines jl ON jl.journal_entry_id = je.id
    GROUP BY je.id HAVING SUM(jl.debit_minor) <> SUM(jl.credit_minor)`).all();
  assert.deepEqual(unbalanced, []);
  assert.equal(sqlite.prepare("SELECT COUNT(*) FROM journal_entries WHERE source_type = 'goods_receipt'").pluck().get(), 0);
});
