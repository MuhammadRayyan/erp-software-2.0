import assert from "node:assert/strict";
import test from "node:test";
import { randomUUID } from "node:crypto";
import Database from "better-sqlite3";

// "Track stock" on an item, off for new ones: without it a purchase is a cost at
// once and nothing speaks of stock; what was booked before a change stays.
const { seedDemoData } = await import("../../src/core/db/seed");
const { getBusinessDb } = await import("../../src/core/db/business");
const { migrateBusinessDatabase } = await import("../../src/core/db/business-migrations");
const { createBusiness } = await import("../../src/core/businesses/business-service");
const { reconcileBusinessDatabase } = await import("../../src/core/db/reconciliation");
const { createCustomer } = await import("../../src/modules/customers/customer-service");
const { createSupplier } = await import("../../src/modules/suppliers/supplier-service");
const items = await import("../../src/modules/inventory/inventory-item-service");
const { saveStockAdjustment } = await import("../../src/modules/inventory/stock-adjustment-service");
const { keepsStock } = await import("../../src/modules/inventory/stock-use");
const deliveries = await import("../../src/modules/inventory/delivery-note-service");
const receipts = await import("../../src/modules/inventory/goods-receipt-service");
const formData = await import("../../src/modules/inventory/stock-document-form-data");
const reports = await import("../../src/modules/inventory/inventory-report-service");
const { notStockedNotice } = await import("../../src/modules/inventory/billed-goods");
const purchaseOrders = await import("../../src/modules/purchase-orders/purchase-order-service");
const bills = await import("../../src/modules/purchase-invoices/purchase-invoice-service");
const { createInvoice } = await import("../../src/modules/sales-invoices/invoice-service");
const { saveDebitNote } = await import("../../src/modules/debit-notes/debit-note-service");
const { cancelOrCorrectInvoice } = await import("../../src/modules/documents/engine/cancel-or-correct");
const { createProject } = await import("../../src/modules/projects/project-service");
const { importCsv, inspectImportFile } = await import("../../src/modules/csv-import/csv-import-service");

const seeded = await seedDemoData();
const u = seeded.admin.id;
const b = createBusiness({ name: "Price list LLC", country: "United Arab Emirates", currency: "AED", financialYearStartMonth: 1 }, u).id;
const { sqlite } = getBusinessDb(b, u);
const DAY = "2026-11-10";
const STOCK = "acct-inventory-1210";
const COST = "acct-cost-sales-5000";
const idOf = (value: unknown) => (typeof value === "string" ? value : (value as { id: string }).id);
const pluck = <T>(sql: string, ...params: unknown[]) => sqlite.prepare(sql).pluck().get(...params) as T;
const customerId = idOf(createCustomer(b, u, { name: "Harbour Shop" }));
const supplierId = idOf(createSupplier(b, u, { name: "Fan Factory" } as never));
const newItem = (name: string, extra: object = {}) => items.saveInventoryItem(b, u, { ...items.newInventoryItemInput(b, u), name, ...extra });
const change = (id: string, extra: object) => items.saveInventoryItem(b, u, { ...items.inventoryItemToInput(items.getInventoryItem(b, u, id)!.item), ...extra } as never, id);
const track = (id: string, trackStock: boolean, extra: object = {}) => change(id, { trackStock, ...extra });
const line = (itemId: string, quantity: string, unitPrice = "100.00", extra: object = {}) => ({ itemId, description: "Fan", quantity, unitPrice, taxCodeId: "tax-uae-vat-5-purchases", expenseAccountId: "x", ...extra });
let number = 0;
const bill = (lines: object[], extra: object = {}, id?: string, intent: "post" | "draft" = "post") =>
  idOf(bills.savePurchaseInvoice(b, u, { supplierId, supplierInvoiceNumber: `FF-${++number}`, invoiceDate: DAY, dueDate: DAY, lines, ...extra } as never, intent, id));
const receive = (source: object, set: object = {}) => receipts.saveGoodsReceipt(b, u, { ...formData.newGoodsReceiptInput(b, u, source), date: DAY, ...set } as never, "post");
const deliver = (itemId: string, quantity: string) => deliveries.saveDeliveryNote(b, u, { customerId, date: DAY, lines: [{ itemId, description: "", quantity }] }, "post");
/** An entry as [account, debit less credit], VAT and the supplier left out. */
const booked = (sourceId: string) => (sqlite.prepare(`SELECT l.account_id, SUM(l.debit_minor - l.credit_minor) FROM journal_lines l INNER JOIN journal_entries e ON e.id = l.journal_entry_id
  WHERE e.source_id = ? AND l.account_id IN (?, ?) GROUP BY 1 HAVING SUM(l.debit_minor - l.credit_minor) <> 0 ORDER BY 1`).raw().all(sourceId, STOCK, COST));
const movements = (sourceId: string) => sqlite.prepare("SELECT quantity_delta_micros FROM inventory_movements WHERE source_id = ? ORDER BY rowid").pluck().all(sourceId);
const inStock = (id: string) => items.getInventoryItem(b, u, id)!.quantityMicros / 10_000;
const ledger = () => pluck<string>("SELECT json_group_array(json_array(account_id, project_id, debit_minor, credit_minor)) FROM (SELECT * FROM journal_lines ORDER BY rowid)");
/** The inventory account agrees with the value of the stock: nothing waits on it. */
const agrees = () => assert.equal(
  pluck<number>("SELECT COALESCE(SUM(l.debit_minor - l.credit_minor), 0) FROM journal_lines l INNER JOIN journal_entries e ON e.id = l.journal_entry_id AND e.status = 'posted' WHERE l.account_id = ?", STOCK),
  pluck<number>("SELECT COALESCE(SUM(value_delta_minor), 0) FROM inventory_movements"));
test.afterEach(() => reconcileBusinessDatabase(sqlite));

test("a new item is not tracked: bought it is a cost on its project, sold it posts no cost, and no paper speaks of stock", () => {
  const fan = newItem("Ceiling fan");
  const projectId = idOf(createProject(b, u, { code: "P-1", name: "Villa", description: "", customerId: "", status: "active", isActive: true } as never));
  const invoice = bill([line(fan, "4")], { projectId });
  assert.deepEqual(booked(invoice), [[COST, 40_000]]);
  assert.equal(pluck("SELECT l.project_id FROM journal_lines l INNER JOIN journal_entries e ON e.id = l.journal_entry_id WHERE e.source_id = ? AND l.account_id = ?", invoice, COST), projectId);
  assert.equal(bills.getPurchaseInvoice(b, u, invoice)!.goodsReceived, null, "nothing to receive");
  const sale = idOf(createInvoice(b, u, { customerId, invoiceDate: DAY, dueDate: DAY, lines: [{ itemId: fan, description: "Fan", quantity: "4", unitPrice: "150.00", taxCodeId: "tax-uae-vat-5-sales", salesAccountId: "x" }] } as never, "post"));
  const receipt = receive({ invoiceId: invoice });
  const note = deliver(fan, "4");
  assert.deepEqual([booked(sale), booked(note), movements(receipt), movements(note)], [[], [], [], []]);
  assert.equal(notStockedNotice(sqlite, receipt), null);

  assert.equal(keepsStock(b, u), false);
  const record = items.getInventoryItem(b, u, fan)!;
  assert.deepEqual([record.inStock, record.toReceiveMicros, record.toDeliverMicros], [false, 0, 0]);
  assert.deepEqual([items.listStockItemOptions(b, u), items.listStockItems(b, u), reports.getStockOnHandReport(b, u, {}), reports.getItemsToReceiveReport(b, u), reports.getItemsToDeliverReport(b, u)], [[], [], [], [], []]);
  assert.throws(() => saveStockAdjustment(b, u, { date: DAY, itemId: fan, quantityChange: "1", unitCost: "5", reason: "Other" }, "post"), /The stock of Ceiling fan isn't tracked\. Tick "Track stock" on the item first\./);

  // Taken back, the cost leaves its project too.
  const back = idOf(saveDebitNote(b, u, { supplierId, purchaseInvoiceId: invoice, date: DAY, projectId, lines: [line(fan, "1", "100.00", { expenseAccountId: COST })] } as never, "post"));
  assert.deepEqual(booked(back), [[COST, -10_000]]);
  assert.equal(pluck("SELECT l.project_id FROM journal_lines l INNER JOIN journal_entries e ON e.id = l.journal_entry_id WHERE e.source_id = ? AND l.account_id = ?", back, COST), projectId);
  agrees();
});

test("turned on it starts at zero: what is posted stays, also when it is edited or voided", () => {
  const pump = newItem("Pump");
  const invoice = bill([line(pump, "10")]);
  const paper = receive({ invoiceId: invoice });
  const loose = receive({ itemId: pump }, { supplierId });
  const delivered = deliver(pump, "2");
  const before = ledger();
  track(pump, true);
  assert.equal(ledger(), before);
  assert.deepEqual([inStock(pump), keepsStock(b, u), items.getInventoryItem(b, u, pump)!.toReceiveMicros], [0, true, 0]);
  assert.equal(pluck("SELECT summary FROM activity_logs WHERE entity_id = ? ORDER BY rowid DESC LIMIT 1", pump), 'Updated inventory item "Pump": Track stock on');

  bill([line(pump, "12", "90.00")], {}, invoice);
  assert.deepEqual(booked(invoice), [[COST, 108_000]], "still the cost it was");
  receipts.saveGoodsReceipt(b, u, { ...receipts.goodsReceiptToInput(receipts.getGoodsReceipt(b, u, paper)!), reference: "Later" }, "post", paper);
  deliveries.saveDeliveryNote(b, u, { ...deliveries.deliveryNoteToInput(deliveries.getDeliveryNote(b, u, delivered)!), reference: "Later" }, "post", delivered);
  assert.deepEqual([movements(paper), movements(delivered), inStock(pump)], [[], [], 0]);
  // Received on paper before its bill comes: a cost too, not an amount that waits on the inventory account.
  assert.deepEqual(booked(bill([line(pump, "1")], { goodsReceiptId: loose })), [[COST, 10_000]]);
  agrees();

  // From now on it is stock.
  const next = bill([line(pump, "3", "50.00")]);
  assert.deepEqual(booked(next), [[STOCK, 15_000]]);
  receive({ invoiceId: next });
  assert.equal(inStock(pump), 3);
  assert.deepEqual(booked(deliver(pump, "1")), [[COST, 5_000], [STOCK, -5_000]]);
  agrees();
  receipts.voidGoodsReceipt(b, u, paper);
  bills.voidPurchaseInvoice(b, u, invoice, { reason: "Wrong" } as never);
  agrees();
});

test("opening stock can be typed when it is turned on, and only then", () => {
  const cable = newItem("Cable");
  bill([line(cable, "10", "8.00")]);
  track(cable, true, { openingQuantity: "5", openingUnitCost: "8.00", openingDate: DAY });
  const adjustment = sqlite.prepare("SELECT id, reason FROM stock_adjustments WHERE item_id = ?").get(cable) as { id: string; reason: string };
  assert.equal(adjustment.reason, "Opening Balance");
  assert.deepEqual([booked(adjustment.id), inStock(cable)], [[[STOCK, 4_000]], 5]);
  assert.throws(() => track(cable, true, { openingQuantity: "5", openingUnitCost: "8.00", openingDate: DAY }), /tracked already\. Use a stock adjustment/);
  assert.throws(() => track(newItem("Plug"), false, { openingQuantity: "1", openingUnitCost: "1", openingDate: DAY }), /Track stock is off for this item/);
  assert.throws(() => track(newItem("Tape"), true, { openingQuantity: "0", openingUnitCost: "1", openingDate: DAY }));
  agrees();
});

test("turned off only without stock and with nothing to receive; what it posted stays", () => {
  const valve = newItem("Valve", { openingQuantity: "5", openingUnitCost: "10.00", openingDate: "2026-11-01" });
  assert.equal(items.getInventoryItem(b, u, valve)!.item.track_stock, 1, "opening stock alone turns it on");
  assert.throws(() => track(valve, false), /^Error: There are 5 pcs of Valve in stock\. Adjust the stock to 0 first\.|There are 5 pcs of Valve in stock\. Adjust the stock to 0 first\./);
  const invoice = bill([line(valve, "2", "10.00")]);
  const out = deliver(valve, "5");
  assert.throws(() => track(valve, false), /2 pcs of Valve on purchase invoice \S+ are still to receive\. Receive them first\. If they were never for stock, use Cancel or correct/);
  receive({ invoiceId: invoice });
  const last = deliver(valve, "2");
  const before = ledger();
  // A change that doesn't name the tick leaves it.
  change(valve, { trackStock: undefined, name: "Valve 1/2" });
  assert.equal(items.getInventoryItem(b, u, valve)!.item.track_stock, 1);
  track(valve, false);
  assert.equal(ledger(), before);
  assert.deepEqual([items.getInventoryItem(b, u, valve)!.inStock, items.listStockItems(b, u).some((item) => item.id === valve)], [false, false]);

  // An edit of the posted papers keeps their stock; the next bill is a cost.
  assert.throws(() => bill([line(valve, "2", "12.00")], {}, invoice), /moved stock for this purchase invoice/);
  bill([line(valve, "2", "10.00")], { supplierInvoiceNumber: "FF-B" }, invoice);
  assert.deepEqual(booked(invoice), [[STOCK, 2_000]]);
  deliveries.saveDeliveryNote(b, u, { ...deliveries.deliveryNoteToInput(deliveries.getDeliveryNote(b, u, out)!), reference: "Later" }, "post", out);
  assert.deepEqual([movements(out), movements(last)], [[-50_000], [-20_000]]);
  assert.deepEqual(booked(bill([line(valve, "1")])), [[COST, 10_000]]);
  agrees();

  // Voided, the goods are back: in the lists until they are adjusted away.
  deliveries.voidDeliveryNote(b, u, last);
  assert.deepEqual([items.getInventoryItem(b, u, valve)!.inStock, reports.getStockOnHandReport(b, u, { itemId: valve })[0].quantity_micros], [true, 20_000]);
  saveStockAdjustment(b, u, { date: DAY, itemId: valve, quantityChange: "-2", reason: "Stock count correction" }, "post");
  assert.equal(items.getInventoryItem(b, u, valve)!.inStock, false);
  agrees();
});

test("a draft takes the item as it is when it is posted", () => {
  const lamp = newItem("Lamp");
  const on = bill([line(lamp, "2")], {}, undefined, "draft");
  track(lamp, true);
  bills.postPurchaseInvoiceDoc(b, u, on);
  assert.deepEqual(booked(on), [[STOCK, 20_000]]);
  receive({ invoiceId: on });
  deliver(lamp, "2");
  const off = bill([line(lamp, "3")], {}, undefined, "draft");
  track(lamp, false);
  bills.postPurchaseInvoiceDoc(b, u, off);
  assert.deepEqual(booked(off), [[COST, 30_000]]);
  agrees();
});

test("order, receipt and bill with tracked, untracked and service lines", () => {
  const tracked = newItem("Compressor", { trackStock: true });
  const plain = newItem("Pipe");
  const service = newItem("Fitting", { itemType: "S", trackStock: true });
  assert.equal(items.getInventoryItem(b, u, service)!.item.track_stock, 0, "never for a service");
  const orderId = idOf(purchaseOrders.savePurchaseOrder(b, u, { supplierId, date: DAY, lines: [line(tracked, "2"), line(plain, "2", "10.00"), line(service, "1", "30.00")] } as never, "issue"));
  assert.deepEqual(reports.getItemsToReceiveReport(b, u).filter((row) => row.document_id === orderId).map((row) => row.item_id), [tracked]);
  const receipt = receive({ orderId });
  assert.deepEqual(movements(receipt), [20_000]);
  assert.equal(receipts.getGoodsReceipt(b, u, receipt)!.lines.length, 3);
  const invoice = bill([line(tracked, "2"), line(plain, "2", "10.00"), line(service, "1", "30.00")], { purchaseOrderId: orderId });
  assert.deepEqual(booked(invoice), [[COST, 5_000], [STOCK, 20_000]]);
  assert.equal(bills.getPurchaseInvoice(b, u, invoice)!.goodsReceived, true);
  agrees();
  const options = formData.getStockDocumentFormOptions("goods-receipt", b, u).items;
  assert.deepEqual([tracked, plain, service].map((id) => options.find((item) => item.id === id)!.trackStock), [true, false, false]);
});

test("import: tracked with opening stock or when the file says so", () => {
  const text = "Name,Item type,Track stock,Opening quantity,Opening unit cost\nBolt,,,,\nNut,,yes,,\nWasher,,,10,2.50\nSurvey,Service,yes,,\nScrew,,no,3,1\n";
  const bytes = new TextEncoder().encode(text);
  const run = (options: object) => importCsv(b, u, "inventory_items", bytes, { mapping: inspectImportFile(b, u, "inventory_items", bytes).mapping, ...options });
  assert.equal(run({}).problems, 1);
  const good = new TextEncoder().encode(text.replace("Screw,,no,3,1\n", "Screw,,no,,\n"));
  assert.equal(importCsv(b, u, "inventory_items", good, { mapping: inspectImportFile(b, u, "inventory_items", good).mapping, commit: true }).imported, true);
  assert.deepEqual(sqlite.prepare("SELECT name, track_stock FROM inventory_items WHERE name IN ('Bolt', 'Nut', 'Washer', 'Survey', 'Screw') ORDER BY name").raw().all(),
    [["Bolt", 0], ["Nut", 1], ["Screw", 0], ["Survey", 0], ["Washer", 1]]);
  agrees();
});

test("migration: on for goods that moved, also with none left; off for the others and for services; no figure moves", () => {
  const db = new Database(":memory:");
  migrateBusinessDatabase(db, "fresh");
  db.exec("ALTER TABLE inventory_items DROP COLUMN track_stock; DELETE FROM schema_migrations WHERE name = 'track_stock'");
  const add = db.prepare(`INSERT INTO inventory_items (id, name, item_type, unit_id, sales_account_id, inventory_asset_account_id, cost_of_sales_account_id, is_active, created_at, updated_at)
    SELECT ?, ?, ?, (SELECT id FROM units_of_measure LIMIT 1), default_sales_account_id, default_inventory_asset_account_id, default_cost_of_sales_account_id, 1, '', '' FROM business_accounting_settings`);
  const move = db.prepare(`INSERT INTO inventory_movements (id, date, item_id, location_id, movement_type, quantity_delta_micros, unit_cost_micros, value_delta_minor, source_type, source_id, created_at)
    VALUES (?, '2026-01-01', ?, (SELECT id FROM inventory_locations LIMIT 1), 'adjustment_in', ?, 0, ?, 'stock_adjustment', ?, '')`);
  for (const [id, type, moved] of [["left", "G", [30_000]], ["gone", "G", [30_000, -30_000]], ["both", "B", [10_000]], ["never", "G", []], ["service", "S", []], ["old-service", "S", [10_000]]] as const) {
    add.run(id, id, type);
    for (const quantity of moved) move.run(randomUUID(), id, quantity, quantity / 10, randomUUID());
  }
  const figures = () => db.prepare("SELECT item_id, quantity_delta_micros, value_delta_minor FROM inventory_movements ORDER BY rowid").raw().all();
  const before = figures();
  migrateBusinessDatabase(db, "upgrade");
  migrateBusinessDatabase(db, "again");
  assert.deepEqual(db.prepare("SELECT id FROM inventory_items WHERE track_stock = 1 ORDER BY id").pluck().all(), ["both", "gone", "left"]);
  assert.deepEqual(figures(), before);
  db.close();
});

test("a bill from before that waits on the inventory account goes to the cost with Cancel or correct", () => {
  const door = newItem("Fire door", { trackStock: true });
  const invoice = bill([line(door, "10", "300.00")]);
  sqlite.prepare("UPDATE inventory_items SET track_stock = 0 WHERE id = ?").run(door); // as the migration leaves an item that never moved
  assert.deepEqual([booked(invoice), bills.getPurchaseInvoice(b, u, invoice)!.goodsReceived], [[[STOCK, 300_000]], null]);
  const copyId = cancelOrCorrectInvoice(b, u, "purchases", invoice, { choice: "copy", way: "void", reason: "It is a cost" }).copyId!;
  bills.postPurchaseInvoiceDoc(b, u, copyId);
  assert.deepEqual(booked(copyId), [[COST, 300_000]]);
  agrees();
});
