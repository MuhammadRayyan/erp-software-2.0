import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";

const { seedDemoData } = await import("../../src/core/db/seed");
const { createBusiness } = await import("../../src/core/businesses/business-service");
const { getBusinessDb } = await import("../../src/core/db/business");
const { getSystemDb } = await import("../../src/core/db/system");
const { memberships, users } = await import("../../src/core/db/system-schema");
const { addDaysIso } = await import("../../src/core/dates");
const { getBusinessTodayIso } = await import("../../src/core/format");
const { setFinancialLockDate } = await import("../../src/modules/accounting/services/financial-lock-service");
const { listActivityLogs } = await import("../../src/modules/activity-log/activity-log-service");
const { getDocumentViewData } = await import("../../src/modules/document-templates/document-data-extractor");
const deliveries = await import("../../src/modules/inventory/delivery-note-service");
const receipts = await import("../../src/modules/inventory/goods-receipt-service");
const items = await import("../../src/modules/inventory/inventory-item-service");
const locations = await import("../../src/modules/inventory/inventory-location-service");
const reports = await import("../../src/modules/inventory/inventory-report-service");
const adjustments = await import("../../src/modules/inventory/stock-adjustment-service");
const formData = await import("../../src/modules/inventory/stock-document-form-data");
const { createStockTransfer } = await import("../../src/modules/inventory/stock-transfer-service");
const { REPORT_PRINTS } = await import("../../src/modules/reports/report-prints");
const { listDocuments } = await import("../../src/modules/documents/lists/document-list-sources");

// The tests run in order: the business has one location until "a second location" adds one.
const seeded = await seedDemoData();
const businessId = seeded.business.id;
const userId = seeded.admin.id;
const { sqlite } = getBusinessDb(businessId, userId);
const today = getBusinessTodayIso();
const one = <T>(sql: string, ...params: unknown[]) => sqlite.prepare(sql).get(...params) as T;
const count = (table: string) => one<{ n: number }>(`SELECT COUNT(*) AS n FROM ${table}`).n;
const main = one<{ id: string; code: string; name: string }>("SELECT id, code, name FROM inventory_locations");
const customer = one<{ id: string }>("SELECT id FROM customers WHERE is_active = 1 LIMIT 1").id;
const supplier = one<{ id: string }>("SELECT id FROM suppliers WHERE is_active = 1 LIMIT 1").id;
const template = items.inventoryItemToInput(items.getInventoryItem(businessId, userId, String(items.listInventoryItems(businessId, userId)[0].id))!.item);

let sku = 0;
const itemInput = (extra: Record<string, unknown> = {}) => ({ ...template, sku: `LOC-${++sku}`, name: `Location item ${sku}`, ...extra });
const newItem = (extra: Record<string, unknown> = {}, actor = userId) => items.saveInventoryItem(businessId, actor, itemInput(extra));
const stocked = (quantity = "10", unitCost = "4.00") => newItem({ openingQuantity: quantity, openingUnitCost: unitCost, openingDate: addDaysIso(today, -10) });
const note = (itemId: string, extra: Record<string, unknown> = {}) => ({ customerId: customer, date: today, lines: [{ itemId, description: "Goods", quantity: "2" }], ...extra }) as never;
const receipt = (itemId: string, extra: Record<string, unknown> = {}) => ({ supplierId: supplier, date: today, lines: [{ itemId, description: "Goods", quantity: "3", unitCost: "5.00" }], ...extra }) as never;
const adjustment = (itemId: string, extra: Record<string, unknown> = {}) => ({ date: today, itemId, quantityChange: "-1", reason: "Damaged", ...extra });
const movementsOf = (sourceId: string) => sqlite.prepare("SELECT location_id, quantity_delta_micros AS quantity, value_delta_minor AS value, date FROM inventory_movements WHERE source_id = ?").all(sourceId) as { location_id: string; quantity: number; value: number; date: string }[];
const references = (type: string, id: string) => getDocumentViewData(businessId, userId, "Demo", "AED", type, id).data.references?.map((entry) => entry.label) ?? [];
const columns = (report: "stock-on-hand" | "inventory-movement", query: Record<string, string> = {}) => {
  const print = REPORT_PRINTS[report].build({ businessId, userId, currency: "AED", query, day: (iso: string) => iso } as never);
  const [table] = print.tables;
  for (const row of table.rows as { cells: unknown[] }[]) assert.equal(row.cells.length, table.columns.length, `${report}: every row fills its columns`);
  return { headers: table.columns.map((column) => column.label), details: print.details.filter((detail) => detail.value).map((detail) => detail.label) };
};

function member(actions: string[]) {
  const id = randomUUID();
  getSystemDb().insert(users).values({ id, name: "Storekeeper", email: `${id}@example.test`, emailVerified: true, createdAt: new Date(), updatedAt: new Date(), isSuperAdmin: false, status: "active", maxBusinesses: 0, maxUsers: 0, isTenantAdmin: false }).run();
  getSystemDb().insert(memberships).values({ id: randomUUID(), businessId, userId: id, role: "standard", modulesJson: JSON.stringify({ inventory: actions }), createdAt: new Date().toISOString() }).run();
  return id;
}

// Made while there is one location, looked at again once there are two.
const early: { note?: string; receipt?: string; adjustment?: string; draft?: string } = {};
let shop = "";

test("with one location a blank location is the default one, and nothing names it", () => {
  assert.equal(locations.usesInventoryLocations(businessId, userId), false);
  const item = stocked();
  early.receipt = receipts.saveGoodsReceipt(businessId, userId, receipt(item), "post");
  early.note = deliveries.saveDeliveryNote(businessId, userId, note(item), "post");
  early.adjustment = adjustments.saveStockAdjustment(businessId, userId, adjustment(item), "post");
  for (const id of [early.receipt, early.note, early.adjustment]) assert.deepEqual(movementsOf(id).map((row) => row.location_id), [main.id]);

  assert.equal(deliveries.getDeliveryNote(businessId, userId, early.note)!.delivery.location_name, null);
  assert.equal(receipts.getGoodsReceipt(businessId, userId, early.receipt)!.receipt.location_name, null);
  assert.equal(adjustments.getStockAdjustment(businessId, userId, early.adjustment)!.adjustment.location_name, null);
  assert.ok(listDocuments("delivery-note", businessId, userId).rows.every((row) => row.locationCode === null));
  assert.ok(listDocuments("goods-receipt", businessId, userId).rows.every((row) => row.locationCode === null));
  const listed = adjustments.listStockAdjustments(businessId, userId);
  assert.equal(listed.length, count("stock_adjustments"), "no adjustment drops out of the list");
  assert.ok(listed.every((row) => row.location_code === null));
  assert.equal(items.getInventoryItem(businessId, userId, item)!.usesLocations, false);

  assert.ok(!references("delivery-note", early.note).includes("Location"));
  assert.ok(!references("goods-receipt", early.receipt).includes("Location"));
  for (const report of ["stock-on-hand", "inventory-movement"] as const) assert.ok(!columns(report).headers.includes("Location"), report);

  assert.throws(() => deliveries.saveDeliveryNote(businessId, userId, note(item, { lines: [{ itemId: item, description: "Goods", quantity: "999" }] }), "post"),
    (error: Error) => /Only 10 \S+ are available\. Untick/.test(error.message) && !error.message.includes(main.name));
  assert.throws(() => adjustments.saveStockAdjustment(businessId, userId, adjustment(item, { locationId: "elsewhere" }), "post"), /active inventory location/, "a location of nobody's is still refused");
});

test("a draft saved without stock can be switched on later", () => {
  const item = stocked();
  early.draft = deliveries.saveDeliveryNote(businessId, userId, note(item, { updatesStock: false }), "draft");
  assert.equal(one<{ l: string | null }>("SELECT location_id AS l FROM delivery_notes WHERE id = ?", early.draft).l, null);
  const saved = deliveries.deliveryNoteToInput(deliveries.getDeliveryNote(businessId, userId, early.draft)!);
  deliveries.saveDeliveryNote(businessId, userId, { ...saved, updatesStock: true }, "post", early.draft);
  assert.deepEqual(movementsOf(early.draft).map((row) => [row.location_id, row.quantity, row.value]), [[main.id, -20_000, -800]]);

  const other = receipts.saveGoodsReceipt(businessId, userId, receipt(item, { updatesStock: false }), "post");
  const input = receipts.goodsReceiptToInput(receipts.getGoodsReceipt(businessId, userId, other)!);
  receipts.saveGoodsReceipt(businessId, userId, { ...input, updatesStock: true }, "post", other);
  assert.equal(movementsOf(other)[0].location_id, main.id, "a posted one too");
});

test("a new item's opening stock is posted with it", () => {
  const date = addDaysIso(today, -3);
  const id = newItem({ openingQuantity: "2.5", openingUnitCost: "3.33", openingDate: date });
  const record = items.getInventoryItem(businessId, userId, id)!;
  assert.deepEqual([record.quantityMicros, record.valueMinor], [25_000, 833], "2.5 x 3.33 = 8.325, rounded half up");
  const saved = one<{ id: string; document_status: string; reason: string }>("SELECT id, document_status, reason FROM stock_adjustments WHERE item_id = ?", id);
  assert.deepEqual([saved.document_status, saved.reason], ["posted", "Opening Balance"]);
  assert.deepEqual(movementsOf(saved.id).map((row) => [row.location_id, row.date]), [[main.id, date]]);
  const lines = sqlite.prepare("SELECT l.account_id, l.debit_minor AS debit, l.credit_minor AS credit FROM journal_lines l JOIN journal_entries e ON e.id = l.journal_entry_id WHERE e.source_type = 'stock_adjustment' AND e.source_id = ? ORDER BY l.position").all(saved.id) as { account_id: string; debit: number; credit: number }[];
  assert.deepEqual(lines.map((line) => [line.debit, line.credit]), [[833, 0], [0, 833]]);
  assert.deepEqual(lines.map((line) => line.account_id), [template.inventoryAssetAccountId, "acct-opening-balance-equity"]);

  const plain = newItem();
  assert.equal(one<{ n: number }>("SELECT COUNT(*) AS n FROM stock_adjustments WHERE item_id = ?", plain).n, 0, "no quantity, nothing posted");
  assert.equal(newItem({ openingDate: today, openingLocationId: main.id }).length > 0, true, "a date alone is no opening stock");
});

test("opening stock is dated on the opening balances date while that is open, else today", () => {
  assert.equal(items.openingStockDate(businessId, userId), today);
  const opening = addDaysIso(today, -30);
  sqlite.prepare("UPDATE business_accounting_settings SET opening_balances_date = ?").run(opening);
  try {
    assert.equal(items.openingStockDate(businessId, userId), opening);
    const id = newItem({ openingQuantity: "1", openingUnitCost: "1" });
    assert.equal(one<{ date: string }>("SELECT date FROM stock_adjustments WHERE item_id = ?", id).date, opening);
    setFinancialLockDate(businessId, userId, opening);
    assert.equal(items.openingStockDate(businessId, userId), today);
  } finally {
    setFinancialLockDate(businessId, userId, null);
    sqlite.prepare("UPDATE business_accounting_settings SET opening_balances_date = NULL").run();
  }
});

test("when the opening stock can't be posted, the item isn't made either", () => {
  const state = () => [count("inventory_items"), count("stock_adjustments"), count("inventory_movements"), count("journal_entries"), one<{ n: number }>("SELECT stock_adjustment_next_number AS n FROM business_accounting_settings").n, count("activity_logs")];
  const before = state();
  const good = { openingQuantity: "5", openingUnitCost: "2.00" };
  for (const [extra, message] of [
    [{ ...good, openingUnitCost: "" }, /unit cost greater than zero/],
    [{ ...good, openingUnitCost: "0" }, /unit cost greater than zero/],
    [{ ...good, openingUnitCost: "0.00" }, /unit cost greater than zero/],
    [{ ...good, openingUnitCost: "-2" }, /unit cost with up to 2 decimals/],
    [{ ...good, openingUnitCost: "1.234" }, /unit cost with up to 2 decimals/],
    [{ ...good, openingQuantity: "" }, /Enter a quantity/],
    [{ ...good, openingQuantity: "0" }, /greater than zero/],
    [{ ...good, openingQuantity: "-5" }, /up to 4 decimals/],
    [{ ...good, openingQuantity: "٥" }, /up to 4 decimals/],
    [{ ...good, openingQuantity: "1,5" }, /up to 4 decimals/],
    [{ ...good, openingQuantity: "1.00001" }, /up to 4 decimals/],
    [{ ...good, openingQuantity: "123456789" }, /up to 4 decimals/],
    [{ ...good, openingDate: "2026-02-30" }, /valid date/],
    [{ ...good, openingLocationId: "elsewhere" }, /active inventory location/],
    [{ ...good, isActive: false }, /inactive item/],
  ] as const) {
    assert.throws(() => newItem(extra), message, JSON.stringify(extra));
    assert.deepEqual(state(), before, JSON.stringify(extra));
  }

  const keeper = member(["view", "create", "edit"]);
  assert.throws(() => newItem(good, keeper), /PERMISSION_DENIED.*post/);
  assert.deepEqual(state(), before);
  assert.ok(newItem({}, keeper), "without opening stock, create is enough");
});

test("a locked period refuses opening stock dated in it, not the item on its own", () => {
  setFinancialLockDate(businessId, userId, addDaysIso(today, -1));
  try {
    const before = [count("inventory_items"), count("stock_adjustments")];
    assert.throws(() => newItem({ openingQuantity: "1", openingUnitCost: "1", openingDate: addDaysIso(today, -1) }), /Books are closed/);
    assert.deepEqual([count("inventory_items"), count("stock_adjustments")], before);
    assert.ok(newItem({ openingQuantity: "1", openingUnitCost: "1", openingDate: today }));
    assert.ok(newItem());
  } finally {
    setFinancialLockDate(businessId, userId, null);
  }
});

test("the same request twice posts opening stock once, and an existing item takes none", () => {
  const input = itemInput({ openingQuantity: "4", openingUnitCost: "2.50" });
  const id = items.saveInventoryItem(businessId, userId, input);
  assert.throws(() => items.saveInventoryItem(businessId, userId, input), /SKU already exists/);
  assert.throws(() => items.saveInventoryItem(businessId, userId, input, id), /tracked already/);
  assert.deepEqual([items.getInventoryItem(businessId, userId, id)!.quantityMicros, one<{ n: number }>("SELECT COUNT(*) AS n FROM stock_adjustments WHERE item_id = ?", id).n], [40_000, 1]);
  assert.equal(items.saveInventoryItem(businessId, userId, { ...input, name: "Renamed", openingQuantity: "", openingUnitCost: "" }, id), id, "an ordinary edit still works");
});

test("a second location shows on every document and report, the earlier ones included", () => {
  assert.throws(() => locations.saveInventoryLocation(businessId, userId, { code: main.code.toLowerCase(), name: "Mine", isActive: true }), new RegExp(`${main.code} is already used by ${main.name}`));
  shop = locations.saveInventoryLocation(businessId, userId, { code: "SHOP", name: "Shop floor", isDefault: false, isActive: true });
  assert.equal(locations.usesInventoryLocations(businessId, userId), true);

  assert.equal(deliveries.getDeliveryNote(businessId, userId, early.note!)!.delivery.location_name, main.name);
  assert.equal(deliveries.getDeliveryNote(businessId, userId, early.draft!)!.delivery.location_name, main.name);
  assert.equal(receipts.getGoodsReceipt(businessId, userId, early.receipt!)!.receipt.location_name, main.name);
  assert.equal(adjustments.getStockAdjustment(businessId, userId, early.adjustment!)!.adjustment.location_code, main.code);
  assert.ok(references("delivery-note", early.note!).includes("Location"));
  assert.ok(references("goods-receipt", early.receipt!).includes("Location"));
  for (const report of ["stock-on-hand", "inventory-movement"] as const) assert.ok(columns(report).headers.includes("Location"), report);
  assert.ok(columns("stock-on-hand", { locationId: shop }).details.includes("Location"));

  const options = formData.getStockDocumentFormOptions("delivery-note", businessId, userId);
  assert.deepEqual([options.usesLocations, options.locations.map((entry) => entry.id)], [true, [main.id, shop]], "the default comes first");
  assert.equal(formData.newDeliveryNoteInput(businessId, userId, {}).locationId, main.id);
});

test("with two locations the chosen one counts, blank is the default, and saving without one keeps the document's own", () => {
  const item = newItem({ openingQuantity: "10", openingUnitCost: "4.00", openingDate: addDaysIso(today, -10), openingLocationId: shop });
  const at = (id: string) => items.getInventoryItem(businessId, userId, item)!.locations.find((row) => row.id === id)!.quantity_micros;
  assert.deepEqual([at(main.id), at(shop)], [0, 100_000]);
  assert.throws(() => deliveries.saveDeliveryNote(businessId, userId, note(item), "post"), new RegExp(`Only 0 \\S+ are available at ${main.name}`));
  const delivery = deliveries.saveDeliveryNote(businessId, userId, note(item, { locationId: shop }), "post");
  assert.equal(at(shop), 80_000);

  // Making the shop the default, then saving an older document that names no location, moves nothing.
  const mainInput = { code: main.code, name: main.name, isActive: true };
  const kept = adjustments.saveStockAdjustment(businessId, userId, { date: today, itemId: item, quantityChange: "1", unitCost: "4.00", reason: "Opening Balance" }, "post");
  locations.saveInventoryLocation(businessId, userId, { code: "SHOP", name: "Shop floor", isDefault: true, isActive: true }, shop);
  adjustments.saveStockAdjustment(businessId, userId, { date: today, itemId: item, quantityChange: "2", unitCost: "4.00", reason: "Opening Balance" }, "post", kept);
  assert.deepEqual(movementsOf(kept).map((row) => [row.location_id, row.quantity]), [[main.id, 20_000]]);
  const second = deliveries.saveDeliveryNote(businessId, userId, note(item), "post");
  assert.equal(movementsOf(second)[0].location_id, shop, "a new one goes to the new default");
  locations.saveInventoryLocation(businessId, userId, { ...mainInput, isDefault: true }, main.id);
  const input = deliveries.deliveryNoteToInput(deliveries.getDeliveryNote(businessId, userId, second)!);
  deliveries.saveDeliveryNote(businessId, userId, { ...input, locationId: "" }, "post", second);
  assert.equal(movementsOf(second)[0].location_id, shop);

  // Taking the stock back leaves no location behind, and the note says so.
  deliveries.saveDeliveryNote(businessId, userId, { ...input, locationId: "", updatesStock: false }, "post", second);
  assert.deepEqual(movementsOf(second), []);
  assert.ok(!references("delivery-note", second).includes("Location"));
  assert.ok(movementsOf(delivery).length);

  createStockTransfer(businessId, userId, { date: today, itemId: item, fromLocationId: shop, toLocationId: main.id, quantity: "1" });
  const rows = reports.getStockOnHandReport(businessId, userId, { itemId: item, locationId: shop });
  assert.deepEqual(rows.map((row) => [row.location_id, row.quantity_micros]), [[shop, 70_000]]);
});

test("only an unused location that is not the default can be deleted", () => {
  const add = (code: string) => locations.saveInventoryLocation(businessId, userId, { code, name: `Store ${code}`, isDefault: false, isActive: true });
  assert.throws(() => locations.deleteInventoryLocation(businessId, userId, main.id), /is the default location/);
  assert.throws(() => locations.deleteInventoryLocation(businessId, userId, shop), /Shop floor has stock movements or documents/);
  assert.throws(() => locations.deleteInventoryLocation(businessId, userId, "elsewhere"), /not found/);

  // A draft that has moved nothing yet counts as well.
  const item = stocked();
  const drafts: [string, () => void][] = [];
  for (const [code, make] of [
    ["DN", (locationId: string) => { const id = deliveries.saveDeliveryNote(businessId, userId, note(item, { locationId }), "draft"); return () => deliveries.deleteDeliveryNote(businessId, userId, id); }],
    ["GR", (locationId: string) => { const id = receipts.saveGoodsReceipt(businessId, userId, receipt(item, { locationId }), "draft"); return () => receipts.deleteGoodsReceipt(businessId, userId, id); }],
    ["SA", (locationId: string) => { const id = adjustments.saveStockAdjustment(businessId, userId, adjustment(item, { locationId }), "draft"); return () => adjustments.deleteStockAdjustment(businessId, userId, id); }],
  ] as const) {
    const id = add(code);
    drafts.push([id, make(id)]);
  }
  for (const [id, removeDraft] of drafts) {
    const listed = () => locations.listInventoryLocations(businessId, userId).find((row) => row.id === id);
    assert.equal(listed()!.in_use, 1);
    assert.throws(() => locations.deleteInventoryLocation(businessId, userId, id), /movements or documents/);
    removeDraft();
    assert.equal(listed()!.in_use, 0);
    assert.throws(() => locations.deleteInventoryLocation(businessId, member(["view", "create", "edit", "post"]), id), /PERMISSION_DENIED/);
    locations.deleteInventoryLocation(businessId, userId, id);
    assert.equal(listed(), undefined);
  }

  const logged = listActivityLogs(businessId, userId, { entityType: "inventory_location" }).logs;
  assert.equal(logged.filter((entry) => entry.action === "deleted").length, 3);
  assert.equal(logged.filter((entry) => entry.action === "created").length, 4);
  assert.ok(logged.some((entry) => entry.action === "updated" && entry.summary.includes("Shop floor")));
});

test("a new business has no locations to choose, and is back to that after deleting the ones it added", () => {
  const id = createBusiness({ name: "One Place LLC", country: "United Arab Emirates", currency: "AED", financialYearStartMonth: 1 }, userId).id;
  const item = items.saveInventoryItem(id, userId, { ...template, openingQuantity: "6", openingUnitCost: "2.00" });
  const extra = locations.saveInventoryLocation(id, userId, { code: "TMP", name: "Temporary", isDefault: false, isActive: true });
  const rows = (locationId: string) => reports.getStockOnHandReport(id, userId, { locationId }).length;
  assert.deepEqual([locations.usesInventoryLocations(id, userId), rows(extra)], [true, 0]);
  locations.deleteInventoryLocation(id, userId, extra);
  assert.equal(locations.usesInventoryLocations(id, userId), false);
  // A bookmarked report still filtered on it shows the stock: nothing on screen could clear the filter.
  assert.equal(rows(extra), 1);
  assert.equal(reports.getInventoryMovementReport(id, userId, { locationId: extra }).length, 1);
  assert.equal(items.getInventoryItem(id, userId, item)!.quantityMicros, 60_000);
});
