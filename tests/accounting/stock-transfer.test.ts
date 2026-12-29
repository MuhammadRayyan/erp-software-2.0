import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";

Object.assign(process.env, {
  ERP_DATA_DIR: mkdtempSync(path.join(tmpdir(), "modern-erp-stock-transfer-")),
  BETTER_AUTH_SECRET: "stock-transfer-secret-stock-transfer-0123456789",
  NODE_ENV: "test",
});

const { seedDemoData } = await import("../../src/core/db/seed");
const { getBusinessDb } = await import("../../src/core/db/business");
const { addDaysIso } = await import("../../src/core/dates");
const { getBusinessTodayIso } = await import("../../src/core/format");
const { setFinancialLockDate } = await import("../../src/modules/accounting/services/financial-lock-service");
const { getInventoryItem, listInventoryItems, saveInventoryItem, inventoryItemToInput } = await import("../../src/modules/inventory/inventory-item-service");
const { getInventoryLocation, saveInventoryLocation } = await import("../../src/modules/inventory/inventory-location-service");
const { getInventoryMovementReport } = await import("../../src/modules/inventory/inventory-report-service");
const { saveStockAdjustment } = await import("../../src/modules/inventory/stock-adjustment-service");
const { createStockTransfer, deleteStockTransfer } = await import("../../src/modules/inventory/stock-transfer-service");

const seeded = await seedDemoData();
const businessId = seeded.business.id;
const adminId = seeded.admin.id;
const { sqlite } = getBusinessDb(businessId, adminId);
const today = getBusinessTodayIso();
const yesterday = addDaysIso(today, -1);

const location = (code: string, isActive = true) => saveInventoryLocation(businessId, adminId, { code, name: `Store ${code}`, isDefault: false, isActive });
const template = inventoryItemToInput(getInventoryItem(businessId, adminId, String(listInventoryItems(businessId, adminId)[0].id))!.item);
let sku = 0;
const newItem = () => saveInventoryItem(businessId, adminId, { ...template, sku: `TR-${++sku}`, name: `Transfer item ${sku}` });
const adjust = (itemId: string, locationId: string, quantityChange: string, unitCost = "", date = yesterday) =>
  saveStockAdjustment(businessId, adminId, { date, itemId, locationId, quantityChange, unitCost, reason: unitCost ? "Opening Balance" : "Damaged", projectId: "", notes: "" }, "post");
const transfer = (itemId: string, fromLocationId: string, toLocationId: string, quantity: string, date = today) =>
  createStockTransfer(businessId, adminId, { date, itemId, fromLocationId, toLocationId, quantity });
const stock = (itemId: string) => {
  const record = getInventoryItem(businessId, adminId, itemId)!;
  return {
    total: [record.quantityMicros, record.valueMinor],
    at: (id: string) => { const row = record.locations.find((entry) => entry.id === id); return row ? [row.quantity_micros, row.value_minor] : [0, 0]; },
  };
};
const journals = () => (sqlite.prepare("SELECT COUNT(*) AS n FROM journal_entries").get() as { n: number }).n;

const a = location("TRA");
const b = location("TRB");

test("a transfer moves quantity and value between locations; the total and the ledger do not change", () => {
  const item = newItem();
  adjust(item, a, "3", "0.33"); // value 0.99
  const before = journals();

  transfer(item, a, b, "1.5"); // 0.495 rounds to 0.50
  assert.deepEqual(stock(item).at(a), [15_000, 49]);
  assert.deepEqual(stock(item).at(b), [15_000, 50]);
  transfer(item, a, b, "1.5"); // the rest takes all that is left, so no value stays behind
  assert.deepEqual(stock(item).at(a), [0, 0]);
  assert.deepEqual(stock(item).at(b), [30_000, 99]);
  assert.deepEqual(stock(item).total, [30_000, 99]);
  assert.equal(journals(), before, "nothing is posted");

  // The second location's stock can be used like any other.
  adjust(item, b, "-1", "", today);
  assert.deepEqual(stock(item).at(b), [20_000, 66]);
  assert.throws(() => adjust(item, a, "-1", "", today), /Only 0 .* are available/);
});

test("transfers are refused when they cannot be right", () => {
  const item = newItem();
  adjust(item, a, "2", "10.00");
  assert.throws(() => transfer(item, a, a, "1"), /different location/);
  for (const quantity of ["0", "-1", "abc", "1.00001", ""]) assert.throws(() => transfer(item, a, b, quantity), /quantity/i);
  assert.throws(() => transfer(item, a, b, "2.0001"), /Only 2 .* are available at TRA/);
  assert.throws(() => transfer(item, b, a, "1"), /Only 0 .* are available at TRB/);
  assert.throws(() => transfer(item, a, "missing", "1"), /active inventory location/);
  assert.throws(() => transfer("missing", a, b, "1"), /item not found/);
  assert.throws(() => transfer(item, a, b, "1", addDaysIso(today, -5)), /already moved on SA-.+ or a later date/);
  assert.throws(() => createStockTransfer(businessId, "someone-else", { date: today, itemId: item, fromLocationId: a, toLocationId: b, quantity: "1" }));
  assert.deepEqual(stock(item).at(a), [20_000, 2000]);

  setFinancialLockDate(businessId, adminId, today);
  try {
    assert.throws(() => transfer(item, a, b, "1"), /Books are closed up to/);
  } finally {
    setFinancialLockDate(businessId, adminId, null);
  }
});

test("stock left at a location made inactive can be transferred out, not in", () => {
  const item = newItem();
  const closed = location("TRC");
  adjust(item, closed, "4", "5.00");
  saveInventoryLocation(businessId, adminId, { code: "TRC", name: "Closed store", isDefault: false, isActive: false }, closed);
  assert.throws(() => transfer(item, a, closed, "1"), /active inventory location/);
  transfer(item, closed, a, "4");
  assert.deepEqual(stock(item).at(a), [40_000, 2000]);
  assert.equal(getInventoryLocation(businessId, adminId, closed)!.stock.length, 0);
});

test("a transfer can be deleted until stock moves again at either location", () => {
  const item = newItem();
  adjust(item, a, "5", "2.00");
  const first = transfer(item, a, b, "2");
  deleteStockTransfer(businessId, adminId, first);
  assert.deepEqual(stock(item).at(a), [50_000, 1000]);
  assert.deepEqual(stock(item).at(b), [0, 0]);
  assert.throws(() => deleteStockTransfer(businessId, adminId, first), /not found/);

  const second = transfer(item, a, b, "2");
  adjust(item, b, "-1", "", today);
  assert.throws(() => deleteStockTransfer(businessId, adminId, second), /moved again on .+ Transfer the stock back instead/);
  assert.deepEqual(stock(item).total, [40_000, 800]);
});

test("movements saved in the same millisecond keep the order they were written in", () => {
  const item = newItem();
  adjust(item, a, "20", "2.00", today);
  // Ids are random: enough transfers that an order by id would not come out right by chance.
  const transfers = Array.from({ length: 8 }, () => transfer(item, a, b, "1"));
  sqlite.prepare("UPDATE inventory_movements SET created_at = '2026-01-01T00:00:00.000Z' WHERE item_id = ?").run(item);

  const running = getInventoryMovementReport(businessId, adminId, { itemId: item, locationId: a }).map((row) => row.running_quantity_micros);
  assert.deepEqual(running, [12, 13, 14, 15, 16, 17, 18, 19, 20].map((quantity) => quantity * 10_000), "newest first, each after the one before");
  for (const earlier of transfers.slice(0, -1)) assert.throws(() => deleteStockTransfer(businessId, adminId, earlier), /moved again on .+ Transfer the stock back instead/);
  for (const latest of [...transfers].reverse()) deleteStockTransfer(businessId, adminId, latest);
  assert.deepEqual(stock(item).at(a), [200_000, 4000]);
});

test("the movement report shows a transfer as its own type, not as adjustments", () => {
  const item = newItem();
  adjust(item, a, "5", "2.00");
  adjust(item, a, "-1");
  transfer(item, a, b, "2");
  const rows = (movementType: string) => getInventoryMovementReport(businessId, adminId, { itemId: item, movementType }).length;
  assert.equal(rows("stock_transfer"), 2);
  assert.equal(rows("adjustment_out"), 1);
  assert.equal(rows("adjustment_in"), 0);
  assert.equal(rows(""), 4);
});

test("the default location cannot be switched off, and the message names it", () => {
  const current = sqlite.prepare("SELECT * FROM inventory_locations WHERE is_default = 1").get() as { id: string; code: string; name: string };
  assert.throws(() => saveInventoryLocation(businessId, adminId, { code: current.code, name: current.name, isDefault: false, isActive: true }, current.id),
    new RegExp(`${current.name} is the default location`));
});
