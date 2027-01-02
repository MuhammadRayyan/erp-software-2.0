import assert from "node:assert/strict";
import test from "node:test";
import Database from "better-sqlite3";

const { seedDemoData } = await import("../../src/core/db/seed");
const { createBusiness } = await import("../../src/core/businesses/business-service");
const { getBusinessDb } = await import("../../src/core/db/business");
const { migrateBusinessDatabase } = await import("../../src/core/db/business-migrations");
const { addDaysIso } = await import("../../src/core/dates");
const { getBusinessTodayIso } = await import("../../src/core/format");
const accounts = await import("../../src/modules/accounting/services/account-service");
const opening = await import("../../src/modules/accounting/services/opening-balances-service");
const items = await import("../../src/modules/inventory/inventory-item-service");
const { getStockOnHandReport } = await import("../../src/modules/inventory/inventory-report-service");
const adjustments = await import("../../src/modules/inventory/stock-adjustment-service");
const reports = await import("../../src/modules/reports/report-service");

const seeded = await seedDemoData();
const userId = seeded.admin.id;
const template = items.inventoryItemToInput(items.getInventoryItem(seeded.business.id, userId, String(items.listInventoryItems(seeded.business.id, userId)[0].id))!.item);
// A business of its own: nothing else is in its ledger.
const businessId = createBusiness({ name: "Adjustment Accounts LLC", country: "United Arab Emirates", currency: "AED", financialYearStartMonth: 1 }, userId).id;
const { sqlite } = getBusinessDb(businessId, userId);
const today = getBusinessTodayIso();
const yesterday = addDaysIso(today, -1);
const one = <T>(sql: string, ...params: unknown[]) => sqlite.prepare(sql).get(...params) as T;
const EQUITY = opening.OPENING_BALANCE_EQUITY_ACCOUNT_ID;
const { stockAccount, defaultAccount } = one<{ stockAccount: string; defaultAccount: string }>("SELECT default_inventory_asset_account_id AS stockAccount, inventory_adjustment_account_id AS defaultAccount FROM business_accounting_settings");
const expense = one<{ id: string }>("SELECT id FROM accounts WHERE type = 'expense' AND subtype <> 'cost_of_sales' AND is_active = 1 AND id <> ? LIMIT 1", defaultAccount).id;

let sku = 0;
const newItem = (extra: Record<string, unknown> = {}) => items.saveInventoryItem(businessId, userId, { ...template, sku: `ACC-${++sku}`, name: `Account item ${sku}`, ...extra });
const save = (extra: Record<string, unknown>, intent: "draft" | "post" = "post", id?: string) =>
  adjustments.saveStockAdjustment(businessId, userId, { date: today, quantityChange: "-1", reason: "Damaged", ...extra } as never, intent, id);
const inputOf = (id: string) => adjustments.stockAdjustmentToInput(adjustments.getStockAdjustment(businessId, userId, id)!);
/** Debit less credit, everything posted. */
const balance = (accountId: string) => one<{ n: number }>("SELECT COALESCE(SUM(debit_minor - credit_minor), 0) AS n FROM journal_lines WHERE account_id = ?", accountId).n;
const posted = (id: string) => sqlite.prepare("SELECT l.account_id AS account, l.debit_minor - l.credit_minor AS amount FROM journal_lines l JOIN journal_entries e ON e.id = l.journal_entry_id WHERE e.source_type = 'stock_adjustment' AND e.source_id = ? ORDER BY l.position").raw().all(id);
const profit = () => reports.getProfitAndLoss(businessId, userId).reduce((sum, row) => sum + (row.type === "income" ? row.net_minor : -row.net_minor), 0);

/** The balance sheet balances, and the inventory account is what the stock report says is on hand. */
function booksAgree() {
  const sheet = reports.getComparativeBalanceSheet(businessId, userId, [{ label: "Now" }]);
  const total = (type: string) => sheet.accounts.filter((row) => row.type === type).reduce((sum, row) => sum + row.amountsMinor[0], 0);
  assert.equal(total("asset"), total("liability") + total("equity") + sheet.retainedEarningsMinor[0], "assets = liabilities + equity");
  assert.equal(balance(stockAccount), getStockOnHandReport(businessId, userId, {}).reduce((sum, row) => sum + row.value_minor, 0), "stock valuation");
}

test("opening stock goes against Opening Balance Equity from the item form and from an adjustment, and makes no profit", () => {
  sqlite.prepare("DELETE FROM accounts WHERE id = ?").run(EQUITY);
  const first = newItem({ openingQuantity: "10", openingUnitCost: "4.00", openingDate: yesterday });
  assert.equal(balance(EQUITY), -4000, "made when the business has none");
  const id = save({ itemId: newItem(), quantityChange: "3", unitCost: "0.33", reason: "Opening Balance", accountId: expense, date: yesterday });
  assert.deepEqual(posted(id), [[stockAccount, 99], [EQUITY, -99]]);
  assert.equal(one<{ a: string | null }>("SELECT account_id AS a FROM stock_adjustments WHERE id = ?", id).a, null, "an account sent with it is not kept");
  assert.deepEqual([profit(), balance(defaultAccount), balance(expense)], [0, 0, 0]);
  booksAgree();

  // Stock found later is a gain, as before.
  const found = save({ itemId: first, quantityChange: "2", reason: "Stock count correction" });
  assert.deepEqual(posted(found), [[stockAccount, 800], [defaultAccount, -800]]);
  assert.equal(profit(), 800);
  adjustments.voidStockAdjustment(businessId, userId, found);
  assert.equal(profit(), 0);
  booksAgree();
});

test("the opening balances page and opening stock add up on the equity account, and neither changes the other's entry", () => {
  const before = balance(EQUITY);
  const cash = one<{ id: string }>("SELECT id FROM accounts WHERE subtype IN ('bank', 'cash') AND is_active = 1 LIMIT 1").id;
  const page = (debitMinor: number) => opening.saveOpeningBalances(businessId, userId, yesterday, [{ accountId: cash, debitMinor, creditMinor: 0 }]);
  page(50_000);
  assert.equal(balance(EQUITY), before - 50_000);
  booksAgree();
  const shown = opening.getOpeningBalances(businessId, userId);
  assert.equal(shown.accounts.find((row) => row.accountId === EQUITY)!.creditMinor, 50_000, "the page shows its own entry, not the stock");
  assert.equal(shown.differenceMinor, 0);
  // Saving the page as it is shown, then a new figure.
  opening.saveOpeningBalances(businessId, userId, yesterday, shown.accounts.map(({ accountId, debitMinor, creditMinor }) => ({ accountId, debitMinor, creditMinor })));
  assert.equal(balance(EQUITY), before - 50_000);
  page(20_000);
  assert.equal(balance(EQUITY), before - 20_000);
  page(0);
  assert.equal(balance(EQUITY), before);
  booksAgree();
});

test("editing, re-reasoning and voiding opening stock keep it on the right account", () => {
  const start = balance(EQUITY);
  const item = newItem();
  const id = save({ itemId: item, quantityChange: "5", unitCost: "2.00", reason: "Opening Balance", date: yesterday });
  save({ ...inputOf(id), quantityChange: "6" }, "post", id);
  assert.deepEqual(posted(id), [[stockAccount, 1200], [EQUITY, -1200]]);
  adjustments.voidStockAdjustment(businessId, userId, id);
  assert.equal(balance(EQUITY), start);
  booksAgree();

  // Drafts post nothing until posted.
  const draft = save({ itemId: item, quantityChange: "5", unitCost: "2.00", reason: "Opening Balance" }, "draft");
  assert.deepEqual(posted(draft), []);
  save(inputOf(draft), "post", draft);
  assert.deepEqual(posted(draft), [[stockAccount, 1000], [EQUITY, -1000]]);

  // A count correction that was really opening stock.
  const correction = save({ itemId: item, quantityChange: "1", reason: "Stock count correction", accountId: expense });
  save({ ...inputOf(correction), reason: "Opening Balance", unitCost: "3.00" }, "post", correction);
  assert.deepEqual(posted(correction), [[stockAccount, 300], [EQUITY, -300]]);
  assert.equal(inputOf(correction).accountId, "");
  assert.equal(balance(expense), 0);
  booksAgree();
});

test("opening stock posted before the change keeps its entry; voiding it undoes that entry, editing it moves it to equity", () => {
  const old = () => {
    const id = save({ itemId: newItem(), quantityChange: "4", unitCost: "2.50", reason: "Opening Balance", date: yesterday });
    sqlite.prepare("UPDATE journal_lines SET account_id = ? WHERE account_id = ? AND journal_entry_id = (SELECT id FROM journal_entries WHERE source_type = 'stock_adjustment' AND source_id = ?)").run(defaultAccount, EQUITY, id);
    return id;
  };
  const start = [balance(EQUITY), balance(defaultAccount)];
  const voided = old();
  assert.deepEqual([balance(EQUITY), balance(defaultAccount)], [start[0], start[1] - 1000]);
  adjustments.voidStockAdjustment(businessId, userId, voided);
  assert.deepEqual([balance(EQUITY), balance(defaultAccount)], start);
  const edited = old();
  save(inputOf(edited), "post", edited);
  assert.deepEqual([balance(EQUITY), balance(defaultAccount)], [start[0] - 1000, start[1]]);
  booksAgree();
});

test("an adjustment posts to the account chosen on it, else to the inventory adjustment account", () => {
  const item = newItem({ openingQuantity: "20", openingUnitCost: "5.00", openingDate: yesterday });
  const plain = save({ itemId: item });
  assert.deepEqual(posted(plain), [[defaultAccount, 500], [stockAccount, -500]]);
  const written = save({ itemId: item, quantityChange: "-2", accountId: expense }, "draft");
  assert.equal(inputOf(written).accountId, expense, "a draft keeps it");
  save(inputOf(written), "post", written);
  assert.deepEqual(posted(written), [[expense, 1000], [stockAccount, -1000]]);
  save({ ...inputOf(written), quantityChange: "-3" }, "post", written);
  assert.deepEqual(posted(written), [[expense, 1500], [stockAccount, -1500]], "so does an edit");
  save({ ...inputOf(written), accountId: "" }, "post", written);
  assert.deepEqual(posted(written), [[defaultAccount, 1500], [stockAccount, -1500]], "cleared, it is the default again");
  const gain = save({ itemId: item, quantityChange: "1", reason: "Stock count correction", accountId: expense });
  assert.deepEqual(posted(gain), [[stockAccount, 500], [expense, -500]]);
  adjustments.voidStockAdjustment(businessId, userId, gain);
  assert.equal(balance(expense), 0);
  booksAgree();
});

test("only an active expense account can be chosen, and one a draft uses cannot be deleted", () => {
  const item = newItem({ openingQuantity: "5", openingUnitCost: "1.00", openingDate: yesterday });
  const income = one<{ id: string }>("SELECT id FROM accounts WHERE type = 'income' LIMIT 1").id;
  const group = one<{ id: string }>("SELECT group_id AS id FROM accounts WHERE id = ?", expense).id;
  const own = accounts.createAccount(businessId, userId, { name: "Written-off stock", groupId: group, isActive: true });
  const count = () => one<{ n: number }>("SELECT COUNT(*) AS n FROM stock_adjustments").n;
  const before = count();
  for (const accountId of [stockAccount, income, EQUITY, "missing"]) assert.throws(() => save({ itemId: item, accountId }), /active expense account/, accountId);
  assert.equal(count(), before);

  const draft = save({ itemId: item, accountId: own }, "draft");
  assert.throws(() => accounts.deleteAccount(businessId, userId, own), /stock adjustments use it/);
  accounts.updateAccount(businessId, userId, own, { name: "Written-off stock", groupId: group, isActive: false });
  assert.throws(() => save(inputOf(draft), "post", draft), /active expense account/);
  adjustments.deleteStockAdjustment(businessId, userId, draft);
  accounts.deleteAccount(businessId, userId, own);
});

test("v89 adds the account to a v88 database and changes no adjustment", () => {
  const db = new Database(":memory:");
  migrateBusinessDatabase(db, "fresh");
  db.exec("ALTER TABLE stock_adjustments DROP COLUMN account_id; DELETE FROM schema_migrations WHERE version >= 89;");
  const now = new Date().toISOString();
  const location = (db.prepare("SELECT id FROM inventory_locations").get() as { id: string }).id;
  db.prepare(`INSERT INTO inventory_items (id, name, unit_id, sales_account_id, inventory_asset_account_id, cost_of_sales_account_id, is_active, created_at, updated_at)
    SELECT 'item', 'Item', (SELECT id FROM units_of_measure LIMIT 1), default_sales_account_id, default_inventory_asset_account_id, default_cost_of_sales_account_id, 1, ?, ? FROM business_accounting_settings`).run(now, now);
  db.prepare("INSERT INTO stock_adjustments (id, adjustment_number, date, location_id, item_id, quantity_delta_micros, reason, document_status, created_by, created_at, updated_at) VALUES ('old', 'SA-1', ?, ?, 'item', 10000, 'Damaged', 'posted', 'me', ?, ?)").run(today, location, now, now);
  migrateBusinessDatabase(db, "upgrade");
  migrateBusinessDatabase(db, "again");
  assert.deepEqual(db.prepare("SELECT account_id AS account, document_status AS status, updated_at AS updated FROM stock_adjustments").all(), [{ account: null, status: "posted", updated: now }]);
  assert.equal((db.prepare("SELECT MAX(version) AS v FROM schema_migrations").get() as { v: number }).v >= 89, true);
  db.close();
});

// Last: it leaves stock on a second inventory account.
test("opening stock is entered once: on the items or on the opening balances page, not both", () => {
  const page = (lines: { accountId: string; debitMinor: number; creditMinor: number }[]) => opening.saveOpeningBalances(businessId, userId, yesterday, lines);
  assert.throws(() => page([{ accountId: stockAccount, debitMinor: 4000, creditMinor: 0 }]), /already has opening stock, entered on the items/);

  // The other way round, on an inventory account of its own: the page first, then an item.
  sqlite.prepare("INSERT INTO accounts (id, name, type, subtype, is_system, is_active, created_at, updated_at) SELECT 'acct-second-stock', 'Second stock', type, subtype, 0, 1, created_at, updated_at FROM accounts WHERE id = ?").run(stockAccount);
  const items = one<{ n: number }>("SELECT COUNT(*) AS n FROM inventory_items").n;
  page([{ accountId: "acct-second-stock", debitMinor: 4000, creditMinor: 0 }]);
  const second = { inventoryAssetAccountId: "acct-second-stock", openingQuantity: "1", openingUnitCost: "40", openingDate: yesterday };
  assert.throws(() => newItem(second), /would count twice/);
  assert.equal(one<{ n: number }>("SELECT COUNT(*) AS n FROM inventory_items").n, items, "the item is not saved either");
  page([{ accountId: "acct-second-stock", debitMinor: 0, creditMinor: 0 }]);
  newItem(second);
  assert.equal(balance("acct-second-stock"), 4000);
});
