import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { businessDay } from "../support/business-day";

// The amounts and goods of an invoice (bill) are locked by a delivery note
// (goods receipt) only while that note is not void and moved stock. Editing it otherwise keeps the notes'
// links to its lines, and what is left to deliver, right.

const { seedDemoData } = await import("../../src/core/db/seed");
const { getBusinessDb } = await import("../../src/core/db/business");
const { createCustomer } = await import("../../src/modules/customers/customer-service");
const { createSupplier } = await import("../../src/modules/suppliers/supplier-service");
const { saveInventoryItem, getInventoryItem } = await import("../../src/modules/inventory/inventory-item-service");
const orders = await import("../../src/modules/sales-orders/sales-order-service");
const invoices = await import("../../src/modules/sales-invoices/invoice-service");
const bills = await import("../../src/modules/purchase-invoices/purchase-invoice-service");
const purchaseOrders = await import("../../src/modules/purchase-orders/purchase-order-service");
const deliveries = await import("../../src/modules/inventory/delivery-note-service");
const receipts = await import("../../src/modules/inventory/goods-receipt-service");
const { matchEditedLines } = await import("../../src/modules/documents/engine/invoice-deliveries");

const seeded = await seedDemoData();
const businessId = seeded.business.id;
const userId = seeded.admin.id;
const { sqlite } = getBusinessDb(businessId, userId);
const pluck = <T>(sql: string, ...params: unknown[]) => sqlite.prepare(sql).pluck().get(...params) as T;
const idOf = (value: unknown) => (typeof value === "string" ? value : (value as { id: string }).id);
const today = businessDay();
const income = pluck<string>("SELECT id FROM accounts WHERE type = 'income' LIMIT 1");
const expense = pluck<string>("SELECT id FROM accounts WHERE type = 'expense' LIMIT 1");
const location = pluck<string>("SELECT id FROM inventory_locations WHERE is_active = 1 LIMIT 1");
const customerId = createCustomer(businessId, userId, { name: "Edit Customer", isActive: true });
const otherCustomer = createCustomer(businessId, userId, { name: "Other Customer", isActive: true });
const supplierId = idOf(createSupplier(businessId, userId, { name: "Edit Supplier" } as never));
const otherSupplier = idOf(createSupplier(businessId, userId, { name: "Other Supplier" } as never));
const newItem = (name: string) => idOf(saveInventoryItem(businessId, userId, {
  trackStock: true,
  sku: `EDL-${randomUUID().slice(0, 6)}`, name, unitId: pluck<string>("SELECT id FROM units_of_measure LIMIT 1"), salesPrice: "20", purchasePrice: "10",
  salesAccountId: "acct-sales-4000", inventoryAssetAccountId: "acct-inventory-1210", costOfSalesAccountId: "acct-cost-sales-5000", isActive: true,
} as never));
const valve = newItem("Valve");
const pump = newItem("Pump");

type Line = { itemId?: string; description: string; quantity: string };
const priced = (line: Line) => ({ unitPrice: "10", discountType: "none", discountValue: "0", taxCodeId: "tax-out-of-scope", ...line });
const invoiceInput = (lines: Line[], extra: object = {}) => ({ customerId, invoiceDate: today, dueDate: today, currencyCode: "AED", lines: lines.map((line) => ({ ...priced(line), salesAccountId: income })), ...extra }) as never;
const invoice = (lines: Line[], extra?: object) => invoices.createInvoice(businessId, userId, invoiceInput(lines, extra), "post");
const edit = (invoiceId: string, lines: Line[], extra?: object) => invoices.updateInvoice(businessId, userId, invoiceId, invoiceInput(lines, extra), "post");
const invoiceLines = (invoiceId: string) => invoices.getInvoice(businessId, userId, invoiceId)!.lines;
/** A delivery note of the invoice's own lines, `quantity` of each. */
const deliver = (invoiceId: string, quantity: string, options: { stock?: boolean; intent?: "draft" | "post"; orderId?: string } = {}) =>
  deliveries.saveDeliveryNote(businessId, userId, {
    customerId, salesInvoiceId: invoiceId, salesOrderId: options.orderId ?? "", date: today, locationId: options.stock ? location : "", updatesStock: Boolean(options.stock),
    lines: invoiceLines(invoiceId).map((line) => ({ itemId: line.itemId ?? "", description: line.description, quantity, salesInvoiceLineId: line.id })),
  } as never, options.intent ?? "post");
/** Each delivery line's description → the description of the invoice line it is linked to. */
const links = (deliveryId: string) => sqlite.prepare(`SELECT dl.description AS note, il.description AS invoice, il.invoice_id AS invoiceId
  FROM delivery_note_lines dl LEFT JOIN sales_invoice_lines il ON il.id = dl.sales_invoice_line_id WHERE dl.delivery_note_id = ? ORDER BY dl.position`).all(deliveryId) as { note: string; invoice: string | null; invoiceId: string | null }[];
const toDeliver = (itemId: string) => getInventoryItem(businessId, userId, itemId)!.toDeliverMicros;
const lockOf = (invoiceId: string) => invoices.getInvoice(businessId, userId, invoiceId)!.editLock?.text ?? null;

// Stock to deliver from.
receipts.saveGoodsReceipt(businessId, userId, { supplierId, date: today, locationId: location, lines: [valve, pump].map((itemId) => ({ itemId, description: "Opening", quantity: "100", unitCost: "10" })) } as never, "post");

test("a note that moved stock locks the invoice until it is void; then the edit goes through", () => {
  const invoiceId = invoice([{ itemId: valve, description: "Valve", quantity: "5" }]);
  const deliveryId = deliver(invoiceId, "2", { stock: true });
  const number = pluck<string>("SELECT delivery_number FROM delivery_notes WHERE id = ?", deliveryId);
  const expected = `Delivery note ${number} moved stock for this sales invoice, so its items, their quantities and the sales order stay. To change those, cancel the delivery note first.`;
  assert.equal(lockOf(invoiceId), expected);
  assert.throws(() => edit(invoiceId, [{ itemId: valve, description: "Valve", quantity: "6" }]), { message: expected });

  deliveries.voidDeliveryNote(businessId, userId, deliveryId);
  assert.equal(lockOf(invoiceId), null);
  const before = toDeliver(valve);
  edit(invoiceId, [{ itemId: valve, description: "Valve", quantity: "6" }]);
  assert.equal(toDeliver(valve), before + 10_000, "one more to deliver");
  assert.equal(links(deliveryId)[0].invoiceId, invoiceId, "the void note still points at the invoice");
  assert.deepEqual(sqlite.pragma("foreign_key_check"), []);
});

test("free text, stock not updated and drafts don't lock, and their links follow the edited lines", () => {
  const invoiceId = invoice([{ itemId: valve, description: "Valve", quantity: "5" }, { itemId: pump, description: "Pump", quantity: "2" }, { description: "Installation", quantity: "1" }]);
  const posted = deliver(invoiceId, "1");
  const draft = deliver(invoiceId, "2", { stock: true, intent: "draft" });
  assert.equal(lockOf(invoiceId), null);
  const [valveLeft, pumpLeft] = [toDeliver(valve), toDeliver(pump)];

  // Reordered, a new line in front, one quantity changed and the free text reworded.
  edit(invoiceId, [{ description: "Transport", quantity: "1" }, { itemId: pump, description: "Pump", quantity: "2" }, { itemId: valve, description: "Valve", quantity: "7.5" }]);
  assert.deepEqual([toDeliver(valve), toDeliver(pump)], [valveLeft + 25_000, pumpLeft], "the posted note still counts once; the draft never does");
  for (const noteId of [posted, draft]) {
    assert.deepEqual(links(noteId).map((line) => [line.note, line.invoice]), [["Valve", "Valve"], ["Pump", "Pump"], ["Installation", null]]);
  }
  // What a next note offers: the invoice less what the posted one delivered.
  const offered = deliveries.getDeliverySourceLines(businessId, userId, invoiceId).map((row) => [row.description, Number(row.quantity_micros) - Number(row.completed_micros)]);
  assert.deepEqual(offered, [["Transport", 10_000], ["Pump", 10_000], ["Valve", 65_000]]);

  // The draft can still be posted; from then on the invoice is locked.
  const input = deliveries.deliveryNoteToInput(deliveries.getDeliveryNote(businessId, userId, draft)!);
  deliveries.saveDeliveryNote(businessId, userId, input, "post", draft);
  assert.match(lockOf(invoiceId)!, /moved stock for this sales invoice/);
});

test("two notes: one void, one that moved stock still locks", () => {
  const invoiceId = invoice([{ itemId: valve, description: "Valve", quantity: "4" }, { itemId: pump, description: "Pump", quantity: "4" }]);
  const [first, second] = [valve, pump].map((itemId) => deliveries.saveDeliveryNote(businessId, userId, {
    customerId, salesInvoiceId: invoiceId, date: today, locationId: location, updatesStock: true, lines: [{ itemId, description: "Goods", quantity: "1" }],
  } as never, "post"));
  const number = (id: string) => pluck<string>("SELECT delivery_number FROM delivery_notes WHERE id = ?", id);
  assert.ok(lockOf(invoiceId)!.includes(number(first)), "the oldest is named");
  deliveries.voidDeliveryNote(businessId, userId, first);
  assert.ok(lockOf(invoiceId)!.includes(number(second)));
  deliveries.voidDeliveryNote(businessId, userId, second);
  assert.equal(lockOf(invoiceId), null);
});

test("an invoiced item taken off the invoice leaves the note's line unlinked, and nothing below zero to deliver", () => {
  const invoiceId = invoice([{ itemId: valve, description: "Valve", quantity: "3" }, { itemId: pump, description: "Pump", quantity: "1" }]);
  const before = toDeliver(valve);
  const noteId = deliver(invoiceId, "1");
  edit(invoiceId, [{ itemId: pump, description: "Pump", quantity: "1" }]);
  assert.deepEqual(links(noteId).map((line) => line.invoice), [null, "Pump"]);
  assert.equal(toDeliver(valve), before - 30_000);
  assert.deepEqual(sqlite.pragma("foreign_key_check"), []);
});

test("the customer can't change under a note that isn't void", () => {
  const invoiceId = invoice([{ description: "Works", quantity: "1" }]);
  const noteId = deliver(invoiceId, "1");
  assert.throws(() => edit(invoiceId, [{ description: "Works", quantity: "1" }], { customerId: otherCustomer }), /Cannot change the customer: delivery note .+ belongs to this invoice/);
  deliveries.voidDeliveryNote(businessId, userId, noteId);
  edit(invoiceId, [{ description: "Works", quantity: "1" }], { customerId: otherCustomer });
  assert.equal(pluck("SELECT customer_id FROM sales_invoices WHERE id = ?", invoiceId), otherCustomer);
});

test("an invoice moved to another order takes its delivery along", () => {
  const order = () => orders.saveSalesOrder(businessId, userId, { customerId, date: today, lines: [priced({ itemId: pump, description: "Pump", quantity: "4" })] } as never, "issue");
  const [first, second] = [order(), order()];
  const lines = [{ itemId: pump, description: "Pump", quantity: "4" }];
  const invoiceId = invoice(lines, { salesOrderId: first });
  const noteId = deliver(invoiceId, "3", { orderId: first });
  const before = toDeliver(pump);
  edit(invoiceId, lines, { salesOrderId: second });
  assert.equal(pluck("SELECT sales_order_id FROM delivery_notes WHERE id = ?", noteId), second);
  assert.equal(toDeliver(pump), before, "3 delivered on one order or the other");
  // Taken off its order, the invoice keeps its note, which no longer counts on that order.
  edit(invoiceId, lines, { salesOrderId: "" });
  assert.equal(pluck("SELECT sales_order_id FROM delivery_notes WHERE id = ?", noteId), null);
  // And the note can still be saved.
  deliveries.saveDeliveryNote(businessId, userId, deliveries.deliveryNoteToInput(deliveries.getDeliveryNote(businessId, userId, noteId)!), "post", noteId);
});

test("bills and goods receipts follow the same rule", () => {
  let number = 0;
  const billInput = (lines: Line[], extra: object = {}) => ({ supplierId, supplierInvoiceNumber: `EDL-${++number}`, invoiceDate: today, dueDate: today, currencyCode: "AED", lines: lines.map((line) => ({ ...priced(line), expenseAccountId: line.itemId ? "acct-inventory-1210" : expense })), ...extra }) as never;
  const bill = (lines: Line[], extra?: object) => idOf(bills.savePurchaseInvoice(businessId, userId, billInput(lines, extra), "post"));
  const editBill = (billId: string, lines: Line[], extra?: object) => bills.savePurchaseInvoice(businessId, userId, billInput(lines, extra), "post", billId);
  const receive = (billId: string, stock: boolean, orderId = "") => receipts.saveGoodsReceipt(businessId, userId, {
    supplierId, purchaseInvoiceId: billId, purchaseOrderId: orderId, date: today, locationId: stock ? location : "", updatesStock: stock,
    lines: bills.getPurchaseInvoice(businessId, userId, billId)!.lines.map((line) => ({ itemId: line.itemId ?? "", description: line.description, quantity: "1", unitCost: "10", purchaseInvoiceLineId: line.id })),
  } as never, "post");
  const lines = [{ itemId: valve, description: "Valve", quantity: "2" }, { description: "Freight", quantity: "1" }];
  const more = [{ description: "Freight", quantity: "1" }, { itemId: valve, description: "Valve", quantity: "3" }];

  const locked = bill(lines);
  const moved = receive(locked, true);
  assert.throws(() => editBill(locked, more), /Goods receipt .+ moved stock for this purchase invoice\. .+ cancel the goods receipt first\./);
  receipts.voidGoodsReceipt(businessId, userId, moved);
  editBill(locked, more);

  const order = () => idOf(purchaseOrders.savePurchaseOrder(businessId, userId, { supplierId, date: today, lines: lines.map(priced) } as never, "issue"));
  const [first, second] = [order(), order()];
  const open = bill(lines, { purchaseOrderId: first });
  const receiptId = receive(open, false, first);
  editBill(open, more, { purchaseOrderId: second });
  assert.equal(pluck("SELECT purchase_order_id FROM goods_receipts WHERE id = ?", receiptId), second);
  const linked = sqlite.prepare("SELECT gl.description AS receipt, pl.description AS bill FROM goods_receipt_lines gl LEFT JOIN purchase_invoice_lines pl ON pl.id = gl.purchase_invoice_line_id WHERE gl.goods_receipt_id = ? ORDER BY gl.position").all(receiptId);
  assert.deepEqual(linked, [{ receipt: "Valve", bill: "Valve" }, { receipt: "Freight", bill: "Freight" }]);
  assert.throws(() => editBill(open, more, { supplierId: otherSupplier, purchaseOrderId: "" }), /Cannot change the supplier: goods receipt/);
  assert.deepEqual(sqlite.pragma("foreign_key_check"), []);
});

test("matching edited lines: wording and place first, split lines share what is left, a reworded text keeps its place", () => {
  const line = (id: string, item_id: string | null, description: string) => ({ id, item_id, description });
  const match = (before: ReturnType<typeof line>[], after: ReturnType<typeof line>[]) => Object.fromEntries(matchEditedLines(before, after));
  assert.deepEqual(match([line("a", "x", "One"), line("b", "x", "Two")], [line("1", "x", "Two"), line("2", "x", "One")]), { a: "2", b: "1" });
  assert.deepEqual(match([line("a", "x", "One"), line("b", "x", "Two")], [line("1", "x", "Both")]), { a: "1", b: "1" });
  assert.deepEqual(match([line("a", null, "Labour")], [line("1", null, "Labour, 2 days")]), { a: "1" });
  assert.deepEqual(match([line("a", null, "Labour")], [line("1", "x", "Labour")]), {}, "a text line does not become an item");
  assert.deepEqual(match([], [line("1", "x", "New")]), {});
});
