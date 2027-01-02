import assert from "node:assert/strict";
import test from "node:test";

// A service never moves stock and never waits for delivery; buying it is a cost
// at once. A business that tracks the stock of no item keeps none: its delivery
// notes are proof only, and no screen asks about stock.
const { seedDemoData } = await import("../../src/core/db/seed");
const { getBusinessDb } = await import("../../src/core/db/business");
const { createBusiness } = await import("../../src/core/businesses/business-service");
const { reconcileBusinessDatabase } = await import("../../src/core/db/reconciliation");
const { createCustomer } = await import("../../src/modules/customers/customer-service");
const { createSupplier } = await import("../../src/modules/suppliers/supplier-service");
const items = await import("../../src/modules/inventory/inventory-item-service");
const { saveStockAdjustment } = await import("../../src/modules/inventory/stock-adjustment-service");
const { getDefaultInventoryLocation, saveInventoryLocation, setInventoryLocationsActive } = await import("../../src/modules/inventory/inventory-location-service");
const { keepsStock } = await import("../../src/modules/inventory/stock-use");
const { itemLineText } = await import("../../src/modules/inventory/item-line-text");
const deliveries = await import("../../src/modules/inventory/delivery-note-service");
const receipts = await import("../../src/modules/inventory/goods-receipt-service");
const formData = await import("../../src/modules/inventory/stock-document-form-data");
const { getItemsToDeliverReport, getItemsToReceiveReport } = await import("../../src/modules/inventory/inventory-report-service");
const orders = await import("../../src/modules/sales-orders/sales-order-service");
const purchaseOrders = await import("../../src/modules/purchase-orders/purchase-order-service");
const bills = await import("../../src/modules/purchase-invoices/purchase-invoice-service");
const { saveDebitNote } = await import("../../src/modules/debit-notes/debit-note-service");
const { notStockedNotice } = await import("../../src/modules/inventory/billed-goods");
const { addDeliveriesToInvoice } = await import("../../src/modules/documents/engine/delivery-links");
const { cancelOrCorrectInvoice } = await import("../../src/modules/documents/engine/cancel-or-correct");
const { deliveredLines, fulfillmentFlowStep } = await import("../../src/components/documents/flow-steps");
const { saveNavCustomization } = await import("../../src/modules/preferences/nav-customization-service");
const { importCsv, inspectImportFile } = await import("../../src/modules/csv-import/csv-import-service");

const seeded = await seedDemoData();
const u = seeded.admin.id;
const b = createBusiness({ name: "Services and goods LLC", country: "United Arab Emirates", currency: "AED", financialYearStartMonth: 1 }, u).id;
const { sqlite } = getBusinessDb(b, u);
const DAY = "2026-11-10";
const idOf = (value: unknown) => (typeof value === "string" ? value : (value as { id: string }).id);
const count = (sql: string, ...params: unknown[]) => sqlite.prepare(sql).pluck().get(...params) as number;
const customerId = idOf(createCustomer(b, u, { name: "Tower Management" }));
const supplierId = idOf(createSupplier(b, u, { name: "Parts and People LLC" } as never));
const newItem = (name: string, extra: object = {}) => items.saveInventoryItem(b, u, { ...items.newInventoryItemInput(b, u), name, trackStock: true, openingDate: "2026-11-01", ...extra });
const itemInput = (id: string) => items.inventoryItemToInput(items.getInventoryItem(b, u, id)!.item);
const line = (itemId: string, quantity: string, extra: object = {}) => ({ itemId, description: "Line", quantity, unitPrice: "100.00", taxCodeId: "tax-out-of-scope", ...extra });
const order = (lines: object[]) => idOf(orders.saveSalesOrder(b, u, { customerId, date: DAY, lines } as never, "issue"));
const movementsOf = (type: string, id: string) => sqlite.prepare("SELECT item_id, quantity_delta_micros FROM inventory_movements WHERE source_type = ? AND source_id = ?").raw().all(type, id);
const journalsOf = (id: string) => count("SELECT COUNT(*) FROM journal_entries WHERE source_id = ?", id);
test.afterEach(() => reconcileBusinessDatabase(sqlite));
const inventoryAccount = () => count("SELECT inventory_asset_account_id FROM inventory_items LIMIT 1") as unknown as string;
/** Inventory Asset in the ledger less the value of the stock: moves only by what is billed and not received yet. */
const gap = () => count("SELECT COALESCE(SUM(debit_minor - credit_minor), 0) FROM journal_lines l INNER JOIN journal_entries e ON e.id = l.journal_entry_id AND e.status = 'posted' WHERE l.account_id = ?", inventoryAccount())
  - count("SELECT COALESCE(SUM(value_delta_minor), 0) FROM inventory_movements");
const setType = (id: string, itemType: string) => items.saveInventoryItem(b, u, { ...itemInput(id), itemType, trackStock: itemType !== "S" } as never, id);
let billNumber = 0;
const billInput = (lines: object[], extra: object = {}) => ({ supplierId, supplierInvoiceNumber: `BG-${++billNumber}`, invoiceDate: DAY, dueDate: DAY, lines, ...extra }) as never;
const bill = (lines: object[], extra: object = {}) => idOf(bills.savePurchaseInvoice(b, u, billInput(lines, extra), "post"));
const buy = (itemId: string, quantity: string, extra: object = {}) => line(itemId, quantity, { expenseAccountId: "x", ...extra });
const receive = (source: object, change: (input: ReturnType<typeof formData.newGoodsReceiptInput>) => object = () => ({})) => {
  const input = { ...formData.newGoodsReceiptInput(b, u, source), date: DAY };
  return receipts.saveGoodsReceipt(b, u, { ...input, ...change(input) } as never, "post");
};
const correct = (id: string) => cancelOrCorrectInvoice(b, u, "purchases", id, { choice: "copy", way: "void", reason: "Wrong item type" }).copyId!;
const inStock = (id: string) => items.getInventoryItem(b, u, id)!.quantityMicros / 10_000;

test("no item is tracked: notes are proof only, whatever the item", () => {
  const goods = newItem("Not kept", { trackStock: false });
  assert.equal(keepsStock(b, u), false);
  const orderId = order([line(goods, "3")]);
  const input = formData.newDeliveryNoteInput(b, u, { orderId });
  assert.equal(input.updatesStock, false);
  assert.equal(formData.getStockDocumentFormOptions("delivery-note", b, u).stockKept, false);
  assert.equal(formData.newGoodsReceiptInput(b, u, {}).updatesStock, false);
  const id = deliveries.saveDeliveryNote(b, u, input, "post");
  assert.deepEqual([movementsOf("delivery_note", id), journalsOf(id)], [[], 0]);
  assert.equal(deliveries.getDeliveryNote(b, u, id)!.movedStock, false);
  assert.equal(formData.newDeliveryNoteInput(b, u, { orderId }).lines[0].itemId, "", "it counts as delivered all the same");
  deliveries.voidDeliveryNote(b, u, id);
  assert.equal(items.getInventoryItem(b, u, goods)!.inStock, false);
});

let compressor = "";
let visit = "";

test("opening stock starts it; hiding Inventory in the menu ends it", () => {
  compressor = newItem("Compressor 2 HP", { openingQuantity: "5", openingUnitCost: "400" });
  visit = newItem("AC maintenance visit", { itemType: "S" });
  assert.equal(keepsStock(b, u), true);
  assert.equal(formData.newDeliveryNoteInput(b, u, {}).updatesStock, true);
  saveNavCustomization(b, u, { hiddenPaths: ["/inventory/items", "/inventory/adjustments"] });
  assert.equal(keepsStock(b, u), true, "a page of it is still in the menu");
  saveNavCustomization(b, u, { hiddenPaths: ["/inventory/items", "/inventory/locations", "/inventory/adjustments"] });
  assert.equal(keepsStock(b, u), false);
  saveNavCustomization(b, u, { hiddenPaths: [] });
  assert.equal(items.getInventoryItem(b, u, compressor)!.inStock, true);
  assert.equal(items.getInventoryItem(b, u, visit)!.inStock, false, "not for a service");
});

test("an order with a service on it is delivered: the goods go out, the service moves nothing and waits for nothing", () => {
  const orderId = order([line(compressor, "2"), line(visit, "1")]);
  assert.deepEqual(getItemsToDeliverReport(b, u).filter((row) => row.document_id === orderId).map((row) => [row.item_id, row.left_micros]), [[compressor, 20_000]]);
  const input = formData.newDeliveryNoteInput(b, u, { orderId });
  assert.equal(input.lines.length, 2);
  const goodsOnly = { ...input, lines: input.lines.slice(0, 1) };
  const first = deliveries.saveDeliveryNote(b, u, goodsOnly, "post");
  const lines = orders.getSalesOrder(b, u, orderId)!.lines;
  assert.deepEqual(deliveredLines(lines).map((row) => row.itemId), [compressor]);
  assert.equal(fulfillmentFlowStep(lines, { kind: "delivery", documents: [{ id: "n", number: "DN-1", href: "", status: "posted" }] })!.state, "completed", "the service doesn't hold it open");
  assert.equal(getItemsToDeliverReport(b, u).some((row) => row.document_id === orderId), false);
  deliveries.voidDeliveryNote(b, u, first);

  const both = deliveries.saveDeliveryNote(b, u, input, "post");
  assert.deepEqual(movementsOf("delivery_note", both), [[compressor, -20_000]]);
  assert.equal(count("SELECT SUM(debit_minor) FROM journal_lines l INNER JOIN journal_entries e ON e.id = l.journal_entry_id WHERE e.source_id = ?", both), 80_000);
  assert.deepEqual(deliveredLines(orders.getSalesOrder(b, u, orderId)!.lines).map((row) => row.remainingMicros), [0, 0], "delivered on paper, it is listed");
  // Saving it again keeps its movement; voiding brings back the goods only.
  const movement = count("SELECT id FROM inventory_movements WHERE source_id = ?", both);
  deliveries.saveDeliveryNote(b, u, { ...deliveries.deliveryNoteToInput(deliveries.getDeliveryNote(b, u, both)!), reference: "LPO-7" }, "post", both);
  assert.equal(count("SELECT id FROM inventory_movements WHERE source_id = ?", both), movement);
  deliveries.voidDeliveryNote(b, u, both);
  assert.deepEqual(movementsOf("delivery_note_void", both), [[compressor, 20_000]]);
  assert.equal(items.getInventoryItem(b, u, compressor)!.quantityMicros, 50_000);
  // Only a service: nothing is posted at all.
  const paper = deliveries.saveDeliveryNote(b, u, { customerId, date: DAY, lines: [{ itemId: visit, description: "Visit done", quantity: "1" }] }, "post");
  assert.deepEqual([movementsOf("delivery_note", paper), journalsOf(paper)], [[], 0]);
});

test("too little stock names the item", () => {
  assert.throws(() => deliveries.saveDeliveryNote(b, u, { customerId, date: DAY, lines: [{ itemId: visit, description: "", quantity: "9" }, { itemId: compressor, description: "", quantity: "9" }] }, "post"),
    /^Error: Cannot deliver 9 pcs of Compressor 2 HP\. Only 5 pcs are available\. Untick "Update stock"/);
});

test("buying a service is its cost at once, goods go into inventory; a receipt with both brings in the goods", () => {
  const accounts = items.getInventoryItem(b, u, compressor)!.item;
  const bill = idOf(bills.savePurchaseInvoice(b, u, { supplierId, supplierInvoiceNumber: "PP-1", invoiceDate: DAY, dueDate: DAY, lines: [line(compressor, "1", { expenseAccountId: "x", unitPrice: "500.00" }), line(visit, "1", { expenseAccountId: "x", unitPrice: "150.00" })] } as never, "post"));
  const debits = sqlite.prepare("SELECT account_id, debit_minor FROM journal_lines l INNER JOIN journal_entries e ON e.id = l.journal_entry_id WHERE e.source_id = ? AND debit_minor > 0 ORDER BY debit_minor DESC").raw().all(bill);
  assert.deepEqual(debits, [[accounts.inventory_asset_account_id, 50_000], [accounts.cost_of_sales_account_id, 15_000]]);
  assert.deepEqual(items.listInventoryItemOptions(b, u).filter((item) => [compressor, visit].includes(item.id)).map((item) => [item.name, item.purchaseAccountId]).sort(),
    [["AC maintenance visit", accounts.cost_of_sales_account_id], ["Compressor 2 HP", accounts.inventory_asset_account_id]], "and the form says so");

  assert.deepEqual(getItemsToReceiveReport(b, u).filter((row) => row.document_id === bill).map((row) => row.item_id), [compressor]);
  const receipt = receipts.saveGoodsReceipt(b, u, formData.newGoodsReceiptInput(b, u, { invoiceId: bill }), "post");
  assert.deepEqual(movementsOf("goods_receipt", receipt), [[compressor, 10_000]]);
  assert.equal(bills.getPurchaseInvoice(b, u, bill)!.goodsReceived, true);
  const onlyService = idOf(bills.savePurchaseInvoice(b, u, { supplierId, supplierInvoiceNumber: "PP-2", invoiceDate: DAY, dueDate: DAY, lines: [line(visit, "1", { expenseAccountId: "x" })] } as never, "post"));
  assert.equal(bills.getPurchaseInvoice(b, u, onlyService)!.goodsReceived, null, "nothing to receive");
  // A debit note can take it back, which goods on the inventory account can't.
  saveDebitNote(b, u, { supplierId, purchaseInvoiceId: onlyService, date: DAY, lines: [line(visit, "1", { expenseAccountId: accounts.cost_of_sales_account_id })] } as never, "post");
  const po = idOf(purchaseOrders.savePurchaseOrder(b, u, { supplierId, date: DAY, lines: [line(visit, "4")] } as never, "issue"));
  assert.equal(getItemsToReceiveReport(b, u).some((row) => row.document_id === po), false);
});

test("a service that moved before services were told apart keeps its movements", () => {
  const old = newItem("Calibration kit", { openingQuantity: "3", openingUnitCost: "10" });
  const note = deliveries.saveDeliveryNote(b, u, { customerId, date: DAY, lines: [{ itemId: old, description: "", quantity: "1" }] }, "post");
  assert.throws(() => items.saveInventoryItem(b, u, { ...itemInput(old), itemType: "S" }, old), /A service has no stock, but there are 2 pcs of Calibration kit/);
  sqlite.prepare("UPDATE inventory_items SET item_type = 'S', track_stock = 0 WHERE id = ?").run(old);

  // Saved again, also with another quantity, the posted note still moves it.
  const input = deliveries.deliveryNoteToInput(deliveries.getDeliveryNote(b, u, note)!);
  deliveries.saveDeliveryNote(b, u, { ...input, reference: "Later" }, "post", note);
  deliveries.saveDeliveryNote(b, u, { ...input, lines: [{ ...input.lines[0], quantity: "2" }] }, "post", note);
  assert.deepEqual(movementsOf("delivery_note", note), [[old, -20_000]]);
  deliveries.voidDeliveryNote(b, u, note);
  assert.equal(items.getInventoryItem(b, u, old)!.quantityMicros, 30_000);
  assert.equal(items.getInventoryItem(b, u, old)!.inStock, true, "its page still shows what is there");
  // A new note doesn't; what is left can be adjusted away.
  const next = deliveries.saveDeliveryNote(b, u, { customerId, date: DAY, lines: [{ itemId: old, description: "", quantity: "1" }] }, "post");
  assert.deepEqual(movementsOf("delivery_note", next), []);
  const adjust = (itemId: string) => saveStockAdjustment(b, u, { date: DAY, itemId, quantityChange: "-3", reason: "Stock count correction" }, "post");
  adjust(old);
  assert.throws(() => adjust(visit), /AC maintenance visit is a service, so it has no stock/);
  assert.deepEqual(items.listStockItemOptions(b, u).map((item) => item.name).sort(), ["Compressor 2 HP"]);
  assert.throws(() => newItem("Training", { itemType: "S", openingQuantity: "2", openingUnitCost: "5" }), /A service has no stock/);
});

test("billed as a service and goods by the time it comes: a cost already, so it goes into no stock", () => {
  const before = gap();
  const item = newItem("Site visit", { itemType: "S" });
  const invoice = bill([buy(item, "10", { unitPrice: "100.00", taxCodeId: "tax-uae-vat-5-purchases" })], { amountsIncludeTax: true });
  setType(item, "G");
  assert.equal(items.getInventoryItem(b, u, item)!.toReceiveMicros, 0);
  assert.equal(getItemsToReceiveReport(b, u).some((row) => row.document_id === invoice), false);
  assert.equal(bills.getPurchaseInvoice(b, u, invoice)!.goodsReceived, null);
  const receipt = receive({ invoiceId: invoice });
  assert.deepEqual([movementsOf("goods_receipt", receipt), inStock(item), gap()], [[], 0, before]);
  assert.match(notStockedNotice(sqlite, receipt)!, /^Site visit didn't go into stock, because purchase invoice \S+ has it as a cost\. To stock it, cancel this goods receipt, cancel that invoice with a corrected copy/);
  // Saved again, or with another price on the bill, it stays that way.
  receipts.saveGoodsReceipt(b, u, { ...receipts.goodsReceiptToInput(receipts.getGoodsReceipt(b, u, receipt)!), reference: "GRN" }, "post", receipt);
  bills.savePurchaseInvoice(b, u, billInput([buy(item, "10", { unitPrice: "90.00" })]), "post", invoice);
  assert.deepEqual([inStock(item), gap()], [0, before]);

  // What the notice says to do: the copy is goods, and brings them in.
  receipts.voidGoodsReceipt(b, u, receipt);
  assert.equal(notStockedNotice(sqlite, receipt), null);
  const copyId = correct(invoice);
  bills.postPurchaseInvoiceDoc(b, u, copyId);
  assert.equal(gap(), before + 90_000);
  receive({ invoiceId: copyId });
  assert.deepEqual([inStock(item), gap()], [10, before]);
});

test("the same on an order: what its bills have as a cost stays out, the rest comes in", () => {
  const before = gap();
  const item = newItem("Cable tray", { itemType: "S" });
  const orderId = idOf(purchaseOrders.savePurchaseOrder(b, u, { supplierId, date: DAY, lines: [line(item, "10")] } as never, "issue"));
  const invoice = bill([buy(item, "4")], { purchaseOrderId: orderId });
  setType(item, "G");
  assert.throws(() => receive({ orderId }), /Line 1: 4 pcs of Cable tray are a cost on purchase invoice \S+, so they don't go into stock\. Put them on a line of their own\./);
  const split = receive({ orderId }, (input) => ({ lines: [{ ...input.lines[0], quantity: "4" }, { ...input.lines[0], quantity: "6" }] }));
  assert.deepEqual(movementsOf("goods_receipt", split), [[item, 60_000]]);
  bill([buy(item, "6")], { purchaseOrderId: orderId });
  assert.deepEqual([inStock(item), gap()], [6, before]);
  assert.ok(invoice);
});

test("received as goods, a service by the time the bill comes: the bill goes on the inventory account", () => {
  const before = gap();
  for (const source of ["receipt", "order"] as const) {
    const item = newItem(`Calibration ${source}`);
    const orderId = source === "order" ? idOf(purchaseOrders.savePurchaseOrder(b, u, { supplierId, date: DAY, lines: [line(item, "2")] } as never, "issue")) : "";
    const receipt = source === "order" ? receive({ orderId }) : receive({ itemId: item }, (input) => ({ supplierId, lines: [{ ...input.lines[0], quantity: "2", unitCost: "100.00" }] }));
    assert.equal(gap(), before - 20_000, "in stock, not billed yet");
    // Used up, so its type can change.
    deliveries.saveDeliveryNote(b, u, { customerId, date: DAY, lines: [{ itemId: item, description: "", quantity: "2" }] }, "post");
    assert.throws(() => setType(item, "S"), /2 pcs of Calibration \w+ on goods receipt \S+ are not on a purchase invoice yet\. Bill them first\./);
    sqlite.prepare("UPDATE inventory_items SET item_type = 'S', track_stock = 0 WHERE id = ?").run(item); // as it could be before that was refused
    bill([buy(item, "2")], source === "order" ? { purchaseOrderId: orderId } : { goodsReceiptId: receipt });
    assert.equal(gap(), before);
    // Everything received is billed: the next one is a service like any other.
    bill([buy(item, "1")], source === "order" ? { purchaseOrderId: orderId } : {});
    assert.equal(gap(), before);
  }
  // Old stock of a service, put on a bill that has it as a cost.
  const old = newItem("Old service");
  const receipt = receive({ itemId: old }, (input) => ({ supplierId, lines: [{ ...input.lines[0], quantity: "2", unitCost: "100.00" }] }));
  sqlite.prepare("UPDATE inventory_items SET item_type = 'S', track_stock = 0 WHERE id = ?").run(old);
  const invoice = bill([buy(old, "2")]);
  assert.throws(() => addDeliveriesToInvoice(b, u, "goods-receipt", invoice, [receipt]), /because the purchase invoice has the goods as a cost/);
  receipts.voidGoodsReceipt(b, u, receipt);
  assert.equal(gap(), before);
});

test("goods billed and not received stay goods until they are, or the bill is corrected", () => {
  const before = gap();
  const item = newItem("Pump");
  const invoice = bill([buy(item, "10")]);
  assert.throws(() => setType(item, "S"), /10 pcs of Pump on purchase invoice \S+ are still to receive\. Receive them first\. If they were never goods, cancel that invoice with a corrected copy, change the item, then post the copy\./);
  receive({ invoiceId: invoice }, (input) => ({ lines: [{ ...input.lines[0], quantity: "3" }] }));
  assert.throws(() => setType(item, "S"), /there are 3 pcs of Pump/);
  const wrong = newItem("Pump repair");
  const wrongBill = bill([buy(wrong, "1")]);
  const copyId = correct(wrongBill);
  setType(wrong, "S");
  bills.postPurchaseInvoiceDoc(b, u, copyId);
  assert.equal(gap(), before + 70_000, "the copy is a cost; 7 pumps are still to come");
  receive({ invoiceId: invoice });
  assert.equal(gap(), before);
});

test("a posted delivery note of a service takes no stock when it is saved again after the item became goods", () => {
  const item = newItem("Filter set", { itemType: "S" });
  const note = deliveries.saveDeliveryNote(b, u, { customerId, date: DAY, lines: [{ itemId: item, description: "", quantity: "1" }] }, "post");
  setType(item, "G");
  saveStockAdjustment(b, u, { date: DAY, itemId: item, quantityChange: "5", unitCost: "10", reason: "Opening Balance" }, "post");
  deliveries.saveDeliveryNote(b, u, { ...deliveries.deliveryNoteToInput(deliveries.getDeliveryNote(b, u, note)!), reference: "Later" }, "post", note);
  assert.deepEqual([movementsOf("delivery_note", note), inStock(item)], [[], 5]);
});

test("items and locations are switched off in the row menu, and logged", () => {
  const spare = newItem("Spare");
  assert.deepEqual(items.setInventoryItemsActive(b, u, [spare, "missing"], false), { successCount: 1, failedCount: 1, errors: [{ id: "missing", number: undefined, error: "Item not found." }] });
  assert.equal(items.listInventoryItemOptions(b, u).some((item) => item.id === spare), false);
  items.setInventoryItemsActive(b, u, [spare], true);
  assert.deepEqual(sqlite.prepare("SELECT summary FROM activity_logs WHERE entity_id = ? ORDER BY rowid").pluck().all(spare).slice(1), ['Deactivated inventory item "Spare"', 'Activated inventory item "Spare"']);

  const main = getDefaultInventoryLocation(b, u)!;
  const yard = saveInventoryLocation(b, u, { code: "YARD", name: "Yard" });
  assert.equal(setInventoryLocationsActive(b, u, [yard], false).successCount, 1);
  assert.match(setInventoryLocationsActive(b, u, [main.id], false).errors[0].error, /is the default location/);
  assert.throws(() => saveInventoryLocation(b, u, { code: "YARD", name: "Yard", isDefault: true, isActive: false }, yard), /Activate it first/);
});

test("import: common words for units are known; for another the unit is chosen once", () => {
  const text = "Name,Unit,Item type\nWire,mtr,\nInstallation,hour,Service\nLamp,Piece,\nTile,SQ.M,\nPipe A,length,\nPipe B, Length ,\n";
  const bytes = new TextEncoder().encode(text);
  const run = (options: object = {}) => importCsv(b, u, "inventory_items", bytes, { mapping: inspectImportFile(b, u, "inventory_items", bytes).mapping, ...options });
  const preview = run();
  assert.deepEqual([preview.added, preview.problems, preview.units?.words], [4, 2, ["length"]]);
  assert.ok(preview.units!.options.some((option) => option.label === "m — Meters"));
  assert.equal(run({ units: { length: "not-a-unit" }, commit: true }).imported, false);
  const done = run({ units: { length: "uom_m" }, commit: true });
  assert.deepEqual([done.added, done.imported, done.units?.words], [6, true, ["length"]]);
  assert.deepEqual(sqlite.prepare("SELECT i.name, un.code FROM inventory_items i INNER JOIN units_of_measure un ON un.id = i.unit_id WHERE i.name IN ('Wire', 'Installation', 'Lamp', 'Tile', 'Pipe A', 'Pipe B') ORDER BY i.name").raw().all(),
    [["Installation", "hrs"], ["Lamp", "pcs"], ["Pipe A", "m"], ["Pipe B", "m"], ["Tile", "sqm"], ["Wire", "m"]]);
});

test("a chosen item fills its name and, under it, its description", () => {
  assert.equal(itemLineText({ name: "Cable tray 3 m", description: " Galvanised, 300 mm wide " }), "Cable tray 3 m\nGalvanised, 300 mm wide");
  assert.equal(itemLineText({ name: "Cable tray 3 m", description: "" }), "Cable tray 3 m");
  const id = newItem("Tray", { description: "With cover" });
  assert.equal(formData.newDeliveryNoteInput(b, u, { itemId: id }).lines[0].description, "Tray\nWith cover");
});
