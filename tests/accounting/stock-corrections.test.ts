import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { addDaysIso } from "../../src/core/dates";
import { getBusinessTodayIso } from "../../src/core/format";

// What a posted stock document can still change once its item moved again: a
// void document and its void don't count, wording never needs the stock, and a
// refusal names the item and the later paper.

const { seedDemoData } = await import("../../src/core/db/seed");
const { getBusinessDb } = await import("../../src/core/db/business");
const { createCustomer } = await import("../../src/modules/customers/customer-service");
const { createSupplier } = await import("../../src/modules/suppliers/supplier-service");
const { createProject } = await import("../../src/modules/projects/project-service");
const { saveInventoryItem } = await import("../../src/modules/inventory/inventory-item-service");
const invoices = await import("../../src/modules/sales-invoices/invoice-service");
const deliveries = await import("../../src/modules/inventory/delivery-note-service");
const receipts = await import("../../src/modules/inventory/goods-receipt-service");
const adjustments = await import("../../src/modules/inventory/stock-adjustment-service");

const seeded = await seedDemoData();
const b = seeded.business.id;
const u = seeded.admin.id;
const { sqlite } = getBusinessDb(b, u);
const pluck = <T>(sql: string, ...params: unknown[]) => sqlite.prepare(sql).pluck().get(...params) as T;
const idOf = (value: unknown) => (typeof value === "string" ? value : (value as { id: string }).id);
const today = getBusinessTodayIso();
const day = (back: number) => addDaysIso(today, -back);
const locationId = pluck<string>("SELECT id FROM inventory_locations WHERE is_active = 1 LIMIT 1");
const income = pluck<string>("SELECT id FROM accounts WHERE type = 'income' LIMIT 1");
const customerId = createCustomer(b, u, { name: "Stock Customer", isActive: true });
const supplierId = idOf(createSupplier(b, u, { name: "Stock Supplier" } as never));
const projectId = idOf(createProject(b, u, { code: "SP-1", name: "Stock Project", customerId, status: "active", startDate: "", endDate: "" } as never));
const newItem = (name: string) => idOf(saveInventoryItem(b, u, {
  trackStock: true,
  sku: `SC-${randomUUID().slice(0, 6)}`, name, unitId: pluck<string>("SELECT id FROM units_of_measure LIMIT 1"), salesPrice: "20", purchasePrice: "10",
  salesAccountId: "acct-sales-4000", inventoryAssetAccountId: "acct-inventory-1210", costOfSalesAccountId: "acct-cost-sales-5000", isActive: true,
} as never));
const deliver = (itemId: string, quantity: string, date = today) => deliveries.saveDeliveryNote(b, u, { customerId, date, locationId, updatesStock: true, lines: [{ itemId, description: "Goods", quantity }] } as never, "post");
const receive = (itemId: string, quantity: string, unitCost: string, date = today) => receipts.saveGoodsReceipt(b, u, { supplierId, date, locationId, updatesStock: true, lines: [{ itemId, description: "Goods", quantity, unitCost }] } as never, "post");
const note = (id: string) => deliveries.deliveryNoteToInput(deliveries.getDeliveryNote(b, u, id)!);
const saveNote = (id: string, change: object) => deliveries.saveDeliveryNote(b, u, { ...note(id), ...change }, "post", id);
const receipt = (id: string) => receipts.goodsReceiptToInput(receipts.getGoodsReceipt(b, u, id)!);
const saveReceipt = (id: string, change: object) => receipts.saveGoodsReceipt(b, u, { ...receipt(id), ...change }, "post", id);
const numberOf = (id: string) => pluck<string>("SELECT delivery_number FROM delivery_notes WHERE id = ?", id);
/** Quantity and value in stock, and that the ledger's inventory and cost of sales follow the movements of deliveries. */
const stock = (itemId: string) => sqlite.prepare("SELECT SUM(quantity_delta_micros) / 10000.0 AS quantity, SUM(value_delta_minor) AS value FROM inventory_movements WHERE item_id = ?").get(itemId) as { quantity: number; value: number };
const costOfSales = (id: string) => sqlite.prepare(`SELECT jl.project_id AS projectId, SUM(jl.debit_minor) - SUM(jl.credit_minor) AS minor FROM journal_entries je INNER JOIN journal_lines jl ON jl.journal_entry_id = je.id
  WHERE je.source_id = ? AND jl.account_id = 'acct-cost-sales-5000' GROUP BY 1 HAVING minor <> 0`).all(id);

test("a voided later note and its void don't hold the earlier one", () => {
  const item = newItem("AC unit");
  receive(item, "10", "100", day(20));
  const first = deliver(item, "1", day(10));
  const second = deliver(item, "2", day(5));
  assert.throws(() => deliveries.voidDeliveryNote(b, u, first), { message: new RegExp(`^AC unit moved again on ${numberOf(second)} \\(.+\\)\\. Cancel ${numberOf(second)} first, or put the stock right with a stock adjustment\\.$`) });
  assert.match(deliveries.getDeliveryNote(b, u, first)!.editLock!.text, /^AC unit moved again on DEL-.+ Date, items, quantities and location stay/);
  deliveries.voidDeliveryNote(b, u, second);
  assert.equal(deliveries.getDeliveryNote(b, u, first)!.editLock, null);
  saveNote(first, { lines: [{ ...note(first).lines[0], quantity: "3" }] });
  assert.deepEqual(stock(item), { quantity: 7, value: 70000 });
  // A forgotten note can still be entered on its own day.
  const forgotten = deliver(item, "1", day(8));
  assert.throws(() => deliver(item, "1", day(12)), { message: /^AC unit already moved on DEL-.+\. Choose .+ or a later date, or untick "Update stock"\.$/ });
  deliveries.voidDeliveryNote(b, u, forgotten);
  deliveries.voidDeliveryNote(b, u, first);
  assert.deepEqual(stock(item), { quantity: 10, value: 100000 });
});

test("the wording, reference and project of a held note change; its stock and cost stay", () => {
  const item = newItem("Cable");
  receive(item, "10", "100", day(20));
  const first = deliver(item, "1", day(10));
  receive(item, "10", "200", day(9));
  deliver(item, "2", day(5));
  const before = [stock(item), sqlite.prepare("SELECT * FROM inventory_movements WHERE source_id = ?").all(first), costOfSales(first)];
  const journal = pluck("SELECT id FROM journal_entries WHERE source_id = ?", first);
  saveNote(first, { reference: "Signed by Ali", subject: "Block B", lines: [{ ...note(first).lines[0], description: "Cable, drum 3" }, { itemId: "", description: "Unloading", quantity: "1" }] });
  assert.deepEqual([stock(item), sqlite.prepare("SELECT * FROM inventory_movements WHERE source_id = ?").all(first), costOfSales(first)], before);
  assert.equal(pluck("SELECT id FROM journal_entries WHERE source_id = ?", first), journal);
  assert.deepEqual(note(first).lines.map((line) => line.description), ["Cable, drum 3", "Unloading"]);
  saveNote(first, { projectId });
  assert.deepEqual(costOfSales(first), [{ projectId, minor: 10000 }], "cost of sales goes to the project, at the same cost");
  assert.equal(pluck("SELECT project_id FROM inventory_movements WHERE source_id = ?", first), projectId);
  assert.throws(() => saveNote(first, { lines: [{ ...note(first).lines[0], quantity: "4" }] }), /moved again on/);
  assert.throws(() => saveNote(first, { updatesStock: false }), /moved again on/);
  assert.deepEqual(sqlite.pragma("foreign_key_check"), []);
});

test("goods receipts don't hold each other; what used their stock does", () => {
  const item = newItem("Pipe");
  const first = receive(item, "40", "10", day(10));
  receive(item, "60", "12", day(5));
  saveReceipt(first, { lines: [{ ...receipt(first).lines[0], quantity: "30" }] });
  assert.deepEqual(stock(item), { quantity: 90, value: 102000 });
  const late = receive(item, "10", "9", day(12));
  deliver(item, "90", day(1));
  assert.throws(() => saveReceipt(late, { lines: [{ ...receipt(late).lines[0], unitCost: "8" }] }), /Pipe moved again on DEL-/);
  saveReceipt(late, { reference: "SDN 55" });
  assert.equal(pluck("SELECT reference FROM goods_receipts WHERE id = ?", late), "SDN 55");
  assert.throws(() => receive(item, "1", "9", day(3)), /Pipe already moved on DEL-/);
});

test("a stock adjustment keeps its stock; notes always change, the account while the period is open", () => {
  const item = newItem("Tile");
  receive(item, "10", "10", day(10));
  const id = idOf(adjustments.saveStockAdjustment(b, u, { date: day(8), locationId, itemId: item, quantityChange: "-2", unitCost: "", reason: "Damage", accountId: "", projectId: "", notes: "" }, "post"));
  deliver(item, "1", day(2));
  const input = () => adjustments.stockAdjustmentToInput(adjustments.getStockAdjustment(b, u, id)!);
  const other = pluck<string>("SELECT id FROM accounts WHERE type = 'expense' AND is_active = 1 AND id <> COALESCE((SELECT inventory_adjustment_account_id FROM business_accounting_settings), '') LIMIT 1");
  adjustments.saveStockAdjustment(b, u, { ...input(), notes: "Rain", reason: "Water damage", accountId: other }, "post", id);
  assert.deepEqual(stock(item), { quantity: 7, value: 7000 });
  assert.equal(pluck("SELECT jl.debit_minor FROM journal_lines jl INNER JOIN journal_entries je ON je.id = jl.journal_entry_id WHERE je.source_id = ? AND jl.account_id = ?", id, other), 2000);
  assert.throws(() => adjustments.saveStockAdjustment(b, u, { ...input(), quantityChange: "-3" }, "post", id), /Tile moved again on/);
});

test("a delivered invoice: price, discount, account, project, date and free text change; goods don't", () => {
  const item = newItem("Pump");
  receive(item, "10", "10", day(10));
  const line = { itemId: item, description: "Pump", quantity: "4", unitPrice: "40", discountType: "none", discountValue: "0", taxCodeId: "tax-uae-vat-5", salesAccountId: income };
  const input = (lines: object[], extra: object = {}) => ({ customerId, invoiceDate: day(6), dueDate: today, currencyCode: "AED", lines, ...extra }) as never;
  const id = invoices.createInvoice(b, u, input([line]), "post");
  const own = invoices.getInvoice(b, u, id)!.lines[0];
  const delivery = deliveries.saveDeliveryNote(b, u, { customerId, salesInvoiceId: id, date: day(5), locationId, updatesStock: true, lines: [{ itemId: item, description: "Pump", quantity: "4", salesInvoiceLineId: own.id }] } as never, "post");
  deliver(item, "1", day(1));
  const cost = costOfSales(delivery);
  invoices.updateInvoice(b, u, id, input([{ ...line, unitPrice: "38", taxCodeId: "tax-out-of-scope" }, { ...line, itemId: "", description: "Transport", quantity: "1", unitPrice: "5" }], { invoiceDate: day(5), projectId }), "post");
  const after = invoices.getInvoice(b, u, id)!;
  assert.equal(after.invoice.totalMinor, 15725);
  assert.deepEqual([after.invoice.invoiceDate, after.invoice.projectId, costOfSales(delivery)], [day(5), projectId, cost]);
  assert.equal(pluck("SELECT sales_invoice_line_id FROM delivery_note_lines WHERE delivery_note_id = ?", delivery), after.lines[0].id, "the note follows the invoice's line");
  assert.equal(pluck("SELECT SUM(jl.debit_minor) - SUM(jl.credit_minor) FROM journal_lines jl"), 0);
  assert.throws(() => invoices.updateInvoice(b, u, id, input([{ ...line, quantity: "5" }], { projectId }), "post"), /so its items, their quantities and the sales order stay\. To change those, cancel the delivery note first\./);
  assert.throws(() => invoices.updateInvoice(b, u, id, input([{ ...line, itemId: "" }], { projectId }), "post"), /stay/);
});
