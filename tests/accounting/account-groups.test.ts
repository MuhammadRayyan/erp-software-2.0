import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { setOtherCurrencies } from "../support/other-currencies";

Object.assign(process.env, {
  ERP_DATA_DIR: mkdtempSync(path.join(tmpdir(), "modern-erp-account-groups-")),
  BETTER_AUTH_SECRET: "account-groups-test-secret",
  NODE_ENV: "test",
});

const { seedDemoData } = await import("../../src/core/db/seed");
const { createBusiness } = await import("../../src/core/businesses/business-service");
const { getBusinessDb } = await import("../../src/core/db/business");
const { getSystemDb } = await import("../../src/core/db/system");
const { users } = await import("../../src/core/db/system-schema");
const T = await import("../../src/core/admin/tenant-service");
const M = await import("../../src/core/permissions/membership-service");
const { createAccount, updateAccount, deleteAccount, listAccounts, listAccountsWithBalances } = await import("../../src/modules/accounting/services/account-service");
const G = await import("../../src/modules/accounting/services/account-group-service");
const { arrangeByGroups } = await import("../../src/modules/accounting/chart-layout");
const { getOverviewSummary, getTrialBalance } = await import("../../src/modules/reports/report-service");
const { listActivityLogs } = await import("../../src/modules/activity-log/activity-log-service");
const { createSupplier } = await import("../../src/modules/suppliers/supplier-service");
const { savePurchaseInvoice } = await import("../../src/modules/purchase-invoices/purchase-invoice-service");
const { saveBankAccount } = await import("../../src/modules/banking/bank-account-service");
const { saveOpeningBalances } = await import("../../src/modules/accounting/services/opening-balances-service");
const { getOpeningBalances } = await import("../../src/modules/accounting/services/opening-balances-service");
const { saveEmployee } = await import("../../src/modules/payroll/services/employee-service");
const { savePayslip } = await import("../../src/modules/payroll/services/payslip-service");

const seeded = await seedDemoData();
const owner = seeded.admin.id;
const businessId = createBusiness(
  { name: "Account Groups Fresh", country: "United Arab Emirates", currency: "AED", financialYearStartMonth: 1 },
  owner,
).id;
const { sqlite } = getBusinessDb(businessId, owner);
setOtherCurrencies(sqlite);

const superAdmin = `root-${randomUUID().slice(0, 8)}`;
{
  const now = new Date();
  getSystemDb().insert(users).values({ id: superAdmin, name: "Root", email: "root@account-groups.test", emailVerified: true, createdAt: now, updatedAt: now, isSuperAdmin: true, status: "active" }).run();
}
const viewer = await M.createAndAddBusinessUser(businessId, owner, {
  name: "Chart viewer", email: "viewer@account-groups.test", password: "password123", role: "standard",
  capabilities: { accounting: ["view"] },
});

type Row = { id: string; name: string; type: string; subtype: string; group_id: string | null; sort_order: number; is_active: number };
const account = (id: string) => sqlite.prepare("SELECT id, name, type, subtype, group_id, sort_order, is_active FROM accounts WHERE id = ?").get(id) as Row;
const lastOrder = (groupId: string) => (sqlite.prepare("SELECT MAX(sort_order) AS v FROM accounts WHERE group_id = ?").get(groupId) as { v: number }).v;
const groupIds = (section: string) => (sqlite.prepare("SELECT id FROM account_groups WHERE section = ? ORDER BY sort_order, name").all(section) as { id: string }[]).map((r) => r.id);
const accountIdsIn = (groupId: string) => (sqlite.prepare("SELECT id FROM accounts WHERE group_id = ? ORDER BY sort_order").all(groupId) as { id: string }[]).map((r) => r.id);
const logs = (entityType: string) => listActivityLogs(businessId, owner, { entityType, pageSize: 100 }).logs.map((log) => log.summary);

const supplierId = createSupplier(businessId, owner, { name: "Groups Supplier LLC", isActive: true } as never) as unknown as string;
function postBill(expenseAccountId: string, amount: string) {
  return savePurchaseInvoice(businessId, owner, {
    supplierId, supplierInvoiceNumber: `GRP-${randomUUID().slice(0, 6)}`, invoiceDate: "2026-03-01", dueDate: "2026-03-31",
    amountsIncludeTax: false, currencyCode: "AED",
    lines: [{ description: "Goods", quantity: "1", unitPrice: amount, expenseAccountId, taxCodeId: "tax-uae-vat-5-purchases" }],
  } as never, "post");
}

test("a new business starts with the seeded groups and every account in one", () => {
  const layout = G.getChartLayout(businessId, owner);
  assert.deepEqual(layout.groups.map((group) => group.name), [
    "Bank & cash", "Accounts receivable", "Current assets", "Fixed assets",
    "Accounts payable", "Tax payable", "Current liabilities", "Equity", "Sales", "Other income",
    "Cost of sales", "Operating expenses", "Other expenses",
  ]);
  assert.ok(layout.groups.every((group) => group.isSeeded));
  assert.deepEqual(sqlite.prepare("SELECT id FROM accounts WHERE group_id IS NULL").all(), []);
  assert.ok(!listAccounts(businessId, owner).some((entry) => /^\d{4} - /.test(entry.name)), "no number codes in names");
  // listAccounts and listAccountsWithBalances are in chart order: Bank & cash first, then by position.
  const listed = listAccountsWithBalances(businessId, owner);
  assert.deepEqual(listed.slice(0, 2).map((entry) => entry.name), ["Bank", "Cash"]);
  assert.deepEqual(listAccounts(businessId, owner).map((entry) => entry.id), listed.map((entry) => entry.id));
  assert.ok(listed.every((entry) => typeof entry.sortOrder === "number" && "groupId" in entry));
});

test("groups: create, rename and delete only when empty; names unique within a section", () => {
  const vehicles = G.createAccountGroup(businessId, owner, { name: " Vehicles ", section: "asset" });
  assert.equal(G.getChartLayout(businessId, owner).groups.find((group) => group.id === vehicles)?.name, "Vehicles");
  assert.equal(groupIds("asset").at(-1), vehicles, "new groups go last in their section");
  assert.throws(() => G.createAccountGroup(businessId, owner, { name: "vehicles", section: "asset" }), /Assets already has a group called "Vehicles"/);
  const expenseVehicles = G.createAccountGroup(businessId, owner, { name: "Vehicles", section: "expense" });
  assert.ok(expenseVehicles, "the same name is fine in another section");
  assert.throws(() => G.createAccountGroup(businessId, owner, { name: "  ", section: "asset" }), /Enter a group name/);
  assert.throws(() => G.createAccountGroup(businessId, owner, { name: "Bad", section: "nonsense" as never }));

  G.renameAccountGroup(businessId, owner, vehicles, { name: "Motor vehicles" });
  assert.throws(() => G.renameAccountGroup(businessId, owner, vehicles, { name: "Fixed assets" }), /already has a group called/);
  G.renameAccountGroup(businessId, owner, "grp-fixed-assets", { name: "Property & equipment" });
  assert.throws(() => G.renameAccountGroup(businessId, owner, "no-such-group", { name: "X" }), /Group not found/);

  const truck = createAccount(businessId, owner, { name: "Delivery truck", groupId: vehicles });
  assert.throws(() => G.deleteAccountGroup(businessId, owner, vehicles), /Move or delete the accounts in this group first/);
  deleteAccount(businessId, owner, truck);
  G.deleteAccountGroup(businessId, owner, vehicles);
  G.deleteAccountGroup(businessId, owner, expenseVehicles);
  assert.equal(groupIds("asset").includes(vehicles), false);
  G.renameAccountGroup(businessId, owner, "grp-fixed-assets", { name: "Fixed assets" });

  const entries = logs("account_group");
  for (const expected of [
    'Created group "Vehicles" (Assets)', 'Renamed group "Vehicles" to "Motor vehicles"',
    'Deleted group "Motor vehicles" (Assets)', 'Renamed group "Fixed assets" to "Property & equipment"',
  ]) assert.ok(entries.includes(expected), expected);
});

test("a seeded group can be deleted once empty; accounts made later go to the first group of their section", () => {
  const otherExpenses = accountIdsIn("grp-other-expenses");
  const holder = G.createAccountGroup(businessId, owner, { name: "Holding", section: "expense" });
  for (const id of otherExpenses) updateAccount(businessId, owner, id, { name: account(id).name, groupId: holder, isActive: true });
  G.deleteAccountGroup(businessId, owner, "grp-other-expenses");
  G.insertAccountRow(sqlite, { id: "acct-late-other-expense", name: "Late other expense", type: "expense", subtype: "other_expense", isSystem: true });
  assert.equal(account("acct-late-other-expense").group_id, "grp-operating-expenses");
  // Put things back for the tests below.
  sqlite.prepare("INSERT INTO account_groups (id, name, section, sort_order, created_at, updated_at) VALUES ('grp-other-expenses', 'Other expenses', 'expense', 20, ?, ?)").run(new Date().toISOString(), new Date().toISOString());
  for (const id of otherExpenses) updateAccount(businessId, owner, id, { name: account(id).name, groupId: "grp-other-expenses", isActive: true });
  G.deleteAccountGroup(businessId, owner, holder);
});

test("new accounts take their type and subtype from the group and go last in it", () => {
  const fixed = createAccount(businessId, owner, { name: "Laptops", groupId: "grp-fixed-assets" });
  assert.deepEqual([account(fixed).type, account(fixed).subtype, account(fixed).group_id], ["asset", "fixed_asset", "grp-fixed-assets"]);
  assert.equal(account(fixed).sort_order, lastOrder("grp-fixed-assets"));
  const second = createAccount(businessId, owner, { name: "A-first-alphabetically", groupId: "grp-fixed-assets" });
  assert.equal(account(second).sort_order, account(fixed).sort_order + 1, "last, not alphabetical");

  const grants = createAccount(businessId, owner, { name: "Grants", groupId: "grp-other-income" });
  assert.deepEqual([account(grants).type, account(grants).subtype], ["income", "other_income"]);
  const purchases = createAccount(businessId, owner, { name: "Freight in", groupId: "grp-cost-of-sales" });
  assert.deepEqual([account(purchases).type, account(purchases).subtype], ["expense", "cost_of_sales"]);
  const loan = createAccount(businessId, owner, { name: "Director loan", groupId: "grp-accounts-payable" });
  assert.deepEqual([account(loan).type, account(loan).subtype], ["liability", "current_liability"], "only Banking and the system make working accounts");
  const custom = G.createAccountGroup(businessId, owner, { name: "Marketing", section: "expense" });
  const ads = createAccount(businessId, owner, { name: "Ads", groupId: custom, isActive: false });
  assert.deepEqual([account(ads).type, account(ads).subtype, account(ads).is_active], ["expense", "operating_expense", 0]);

  assert.throws(() => createAccount(businessId, owner, { name: "Petty cash 2", groupId: "grp-bank-cash" }), /Bank and cash accounts are added in Banking › Accounts/);
  assert.throws(() => createAccount(businessId, owner, { name: "Lost", groupId: "no-such-group" }), /Choose a group/);
  assert.throws(() => createAccount(businessId, owner, { name: "X", groupId: "grp-sales" }), /Enter an account name/);
  assert.ok(logs("account").includes('Created account "Laptops" in group "Fixed assets" (Assets)'));
});

test("moving accounts: subtype follows heading groups, type changes only without transactions", () => {
  const fuel = createAccount(businessId, owner, { name: "Fuel", groupId: "grp-operating-expenses" });
  // No transactions: any section.
  updateAccount(businessId, owner, fuel, { name: "Fuel", groupId: "grp-current-assets", isActive: true });
  assert.deepEqual([account(fuel).type, account(fuel).subtype], ["asset", "current_asset"]);
  updateAccount(businessId, owner, fuel, { name: "Fuel", groupId: "grp-operating-expenses", isActive: true });
  assert.equal(account(fuel).sort_order, lastOrder("grp-operating-expenses"), "a moved account goes last in its new group");
  assert.ok(logs("account").includes('Moved account "Fuel" to group "Operating expenses"'));

  postBill(fuel, "200.00");
  assert.throws(() => updateAccount(businessId, owner, fuel, { name: "Fuel", groupId: "grp-current-assets", isActive: true }), /"Fuel" has transactions, so it stays in Expenses/);
  const trialBefore = getTrialBalance(businessId, owner);
  const before = getOverviewSummary(businessId, owner, {});
  // Same type: into Cost of sales and back, through Other expenses and a group of the business's own.
  updateAccount(businessId, owner, fuel, { name: "Fuel", groupId: "grp-cost-of-sales", isActive: true });
  assert.equal(account(fuel).subtype, "cost_of_sales");
  const after = getOverviewSummary(businessId, owner, {});
  assert.equal(after.netProfitMinor, before.netProfitMinor, "net profit unchanged");
  assert.equal(after.grossProfitMinor, before.grossProfitMinor! - 20_000, "gross profit takes the cost");
  assert.ok(after.costOfSales?.groups.flatMap((group) => group.lines).some((line) => line.key === fuel));
  const amounts = (trial: typeof trialBefore) => trial.accounts.map((row) => [row.id, row.debitMinor, row.creditMinor]);
  assert.deepEqual(amounts(getTrialBalance(businessId, owner)), amounts(trialBefore), "the ledger does not change");
  updateAccount(businessId, owner, fuel, { name: "Fuel", groupId: "grp-other-expenses", isActive: true });
  assert.equal(account(fuel).subtype, "other_expense");
  const custom = G.createAccountGroup(businessId, owner, { name: "Running costs", section: "expense" });
  updateAccount(businessId, owner, fuel, { name: "Fuel", groupId: custom, isActive: true });
  assert.equal(account(fuel).subtype, "other_expense", "a business's own group keeps the subtype");
  updateAccount(businessId, owner, fuel, { name: "Fuel", groupId: "grp-operating-expenses", isActive: true });
  assert.equal(account(fuel).subtype, "operating_expense");
  updateAccount(businessId, owner, fuel, { name: "Fuel", groupId: "grp-cost-of-sales", isActive: true });
  updateAccount(businessId, owner, fuel, { name: "Fuel", groupId: custom, isActive: true });
  assert.equal(account(fuel).subtype, "operating_expense", "leaving Cost of sales for an own group: the section's default");

  // Renaming in place keeps the position and logs an update.
  const position = account(fuel).sort_order;
  updateAccount(businessId, owner, fuel, { name: "Fuel & oil", groupId: custom, isActive: true });
  assert.equal(account(fuel).sort_order, position);
  assert.ok(logs("account").includes('Updated account "Fuel & oil"'));
  assert.throws(() => updateAccount(businessId, owner, "no-such-account", { name: "X1", groupId: custom }), /Account not found/);
});

let bankLedger = "";
test("system accounts stay in their section and keep their subtype; bank ledgers stay banks", () => {
  const purchases = "acct-purchases-6100";
  assert.throws(() => updateAccount(businessId, owner, purchases, { name: "General Purchases / Expenses", groupId: "grp-cost-of-sales", isActive: true }),
    /is built into the app, so it stays in Expenses/);
  updateAccount(businessId, owner, purchases, { name: "General Purchases / Expenses", groupId: "grp-other-expenses", isActive: false });
  assert.deepEqual([account(purchases).subtype, account(purchases).group_id, account(purchases).is_active], ["operating_expense", "grp-other-expenses", 1],
    "moved, subtype kept, system accounts stay active");
  updateAccount(businessId, owner, purchases, { name: "General Purchases / Expenses", groupId: "grp-operating-expenses", isActive: true });
  assert.throws(() => updateAccount(businessId, owner, "acct-ar-1100", { name: "Accounts Receivable", groupId: "grp-sales", isActive: true }), /built into the app/);
  updateAccount(businessId, owner, "acct-ar-1100", { name: "Accounts Receivable", groupId: "grp-current-assets", isActive: true });
  assert.equal(account("acct-ar-1100").subtype, "accounts_receivable");
  updateAccount(businessId, owner, "acct-ar-1100", { name: "Accounts Receivable", groupId: "grp-accounts-receivable", isActive: true });

  // A bank account's ledger (made in Banking: a foreign-currency account gets its own) moves within Assets but stays a bank.
  const bankId = saveBankAccount(businessId, owner, {
    name: "Euro Savings", accountCode: "", bankName: "Test Bank", accountNumberMasked: "", iban: "", currencyCode: "EUR",
    ledgerAccountId: "", isCashAccount: false, isActive: true,
  });
  const ledger = (sqlite.prepare("SELECT ledger_account_id AS id FROM bank_accounts WHERE id = ?").get(bankId) as { id: string }).id;
  bankLedger = ledger;
  assert.equal(account(ledger).group_id, "grp-bank-cash");
  const savings = G.createAccountGroup(businessId, owner, { name: "Savings", section: "asset" });
  updateAccount(businessId, owner, ledger, { name: account(ledger).name, groupId: savings, isActive: true });
  assert.equal(account(ledger).subtype, "bank");
  updateAccount(businessId, owner, ledger, { name: account(ledger).name, groupId: "grp-fixed-assets", isActive: true });
  assert.equal(account(ledger).subtype, "bank", "a heading group does not change a bank's subtype");
  assert.throws(() => updateAccount(businessId, owner, ledger, { name: account(ledger).name, groupId: "grp-operating-expenses", isActive: true }),
    /is a bank or cash ledger, so it stays in Assets/);
  updateAccount(businessId, owner, ledger, { name: account(ledger).name, groupId: "grp-bank-cash", isActive: true });
  // Only bank and cash accounts go in Bank & cash.
  const deposit = createAccount(businessId, owner, { name: "Rent deposit", groupId: "grp-current-assets" });
  assert.throws(() => updateAccount(businessId, owner, deposit, { name: "Rent deposit", groupId: "grp-bank-cash", isActive: true }), /added in Banking › Accounts/);

  // An account chosen in accounting settings keeps its type.
  const misc = createAccount(businessId, owner, { name: "Misc purchases", groupId: "grp-operating-expenses" });
  sqlite.prepare("UPDATE business_accounting_settings SET default_purchase_expense_account_id = ? WHERE id = 'default'").run(misc);
  assert.throws(() => updateAccount(businessId, owner, misc, { name: "Misc purchases", groupId: "grp-current-assets", isActive: true }), /chosen in accounting settings/);
  updateAccount(businessId, owner, misc, { name: "Misc purchases", groupId: "grp-other-expenses", isActive: true });
  assert.equal(account(misc).subtype, "other_expense", "the same type is fine");
  sqlite.prepare("UPDATE business_accounting_settings SET default_purchase_expense_account_id = 'acct-purchases-6100' WHERE id = 'default'").run();
});

test("deleting an account says what uses it", () => {
  const used = createAccount(businessId, owner, { name: "Used expense", groupId: "grp-operating-expenses" });
  postBill(used, "10.00");
  assert.throws(() => deleteAccount(businessId, owner, used), /Used expense can't be deleted: it has transactions\. Make it inactive instead\./);
  assert.throws(() => deleteAccount(businessId, owner, bankLedger), /under Bank & cash\. Delete it there\./);
  assert.throws(() => deleteAccount(businessId, owner, "acct-sales-4000"), /is built into the app, so it cannot be deleted/);
  const spare = createAccount(businessId, owner, { name: "Spare", groupId: "grp-sales" });
  deleteAccount(businessId, owner, spare);
  assert.equal(account(spare), undefined);
});

test("rearranging: complete lists only, positions 1..n, one log entry each time", () => {
  const assets = groupIds("asset");
  const reversed = [...assets].reverse();
  G.reorderChart(businessId, owner, { groups: reversed });
  assert.deepEqual(groupIds("asset"), reversed);
  assert.deepEqual((sqlite.prepare("SELECT sort_order FROM account_groups WHERE section = 'asset' ORDER BY sort_order").all() as { sort_order: number }[]).map((r) => r.sort_order),
    reversed.map((_, index) => index + 1));
  assert.equal(G.getChartLayout(businessId, owner).groups[0].id, reversed[0], "the layout follows the new order");
  G.reorderChart(businessId, owner, { groups: assets });

  assert.throws(() => G.reorderChart(businessId, owner, { groups: assets.slice(1) }), /changed since the page was opened/);
  assert.throws(() => G.reorderChart(businessId, owner, { groups: [...assets, "grp-sales"] }), /changed since the page was opened/);
  assert.throws(() => G.reorderChart(businessId, owner, { groups: [assets[0], assets[0], ...assets.slice(2)] }), /lists a group twice/);
  assert.throws(() => G.reorderChart(businessId, owner, { groups: ["no-such-group"] }), /changed since the page was opened/);

  const current = accountIdsIn("grp-current-assets");
  const moved = [current.at(-1)!, ...current.slice(0, -1)];
  const logCount = logs("account_group").filter((entry) => entry === "Rearranged chart of accounts").length;
  G.reorderChart(businessId, owner, { accounts: { groupId: "grp-current-assets", ids: moved } });
  assert.deepEqual(accountIdsIn("grp-current-assets"), moved);
  assert.deepEqual(moved.map((id) => account(id).sort_order), moved.map((_, index) => index + 1));
  assert.equal(listAccounts(businessId, owner).filter((entry) => entry.groupId === "grp-current-assets").map((entry) => entry.id).join(), moved.join());
  assert.throws(() => G.reorderChart(businessId, owner, { accounts: { groupId: "grp-current-assets", ids: [...moved, "acct-sales-4000"] } }), /changed since/);
  assert.throws(() => G.reorderChart(businessId, owner, { accounts: { groupId: "grp-current-assets", ids: moved.slice(1) } }), /changed since/);
  assert.throws(() => G.reorderChart(businessId, owner, { accounts: { groupId: "grp-current-assets", ids: [moved[0], ...moved.slice(0, -1)] } }), /twice/);
  assert.throws(() => G.reorderChart(businessId, owner, { accounts: { groupId: "no-such-group", ids: [] } }), /changed since/);
  // A failed reorder changes nothing (one transaction).
  assert.throws(() => G.reorderChart(businessId, owner, { groups: reversed, accounts: { groupId: "grp-current-assets", ids: ["bad"] } }));
  assert.deepEqual(groupIds("asset"), assets);
  G.reorderChart(businessId, owner, {});
  assert.equal(logs("account_group").filter((entry) => entry === "Rearranged chart of accounts").length, logCount + 1, "one entry per saved reorder, none for nothing");

  // arrangeByGroups over the layout matches listAccounts.
  const layout = G.getChartLayout(businessId, owner);
  const arranged = arrangeByGroups(listAccountsWithBalances(businessId, owner), layout.groups, layout.membership, { includeEmpty: false });
  assert.deepEqual(arranged.flatMap((group) => group.rows.map((row) => row.id)), listAccounts(businessId, owner).map((entry) => entry.id));
});

test("accounts made on first use land in their group, last", () => {
  // Opening Balance Equity.
  saveOpeningBalances(businessId, owner, "2025-12-31", [{ accountId: "acct-fixed-assets-1500", debitMinor: 50_000, creditMinor: 0 }]);
  assert.equal(account("acct-opening-balance-equity").group_id, "grp-equity");
  assert.equal(account("acct-opening-balance-equity").sort_order, lastOrder("grp-equity"));
  const opening = getOpeningBalances(businessId, owner);
  assert.equal(opening.accounts.find((line) => line.accountId === "acct-fixed-assets-1500")?.groupName, "Fixed assets", "opening balances show the group");

  // A foreign-currency bank account's own new ledger.
  const usd = saveBankAccount(businessId, owner, {
    name: "Dollar Account", accountCode: "", bankName: "", accountNumberMasked: "", iban: "", currencyCode: "USD",
    ledgerAccountId: "", isCashAccount: false, isActive: true,
  });
  const usdLedger = (sqlite.prepare("SELECT ledger_account_id AS id FROM bank_accounts WHERE id = ?").get(usd) as { id: string }).id;
  assert.deepEqual([account(usdLedger).group_id, account(usdLedger).sort_order], ["grp-bank-cash", lastOrder("grp-bank-cash")]);

  // Payroll Payable, made again when missing.
  sqlite.prepare("DELETE FROM accounts WHERE id = 'acct-payroll-payable-2200'").run();
  const employeeId = saveEmployee(businessId, owner, { name: "Groups Employee", isActive: true } as never);
  savePayslip(businessId, owner, {
    employeeId, date: "2026-03-31", period: "2026-03", autoPost: true,
    lines: [{ itemId: "item-basic-salary", type: "earnings", description: "Basic Salary", accountId: "acct-salaries-expense-6100", amountMinor: 100_000 }],
  } as never);
  const payable = account("acct-payroll-payable-2200");
  assert.deepEqual([payable.name, payable.group_id, payable.sort_order], ["Payroll Payable", "grp-current-liabilities", lastOrder("grp-current-liabilities")]);
});

test("a view-only member and a read-only account cannot change the chart", async () => {
  const viewerId = viewer.userId;
  const denied = [
    () => G.createAccountGroup(businessId, viewerId, { name: "Nope", section: "asset" }),
    () => G.renameAccountGroup(businessId, viewerId, "grp-sales", { name: "Nope" }),
    () => G.deleteAccountGroup(businessId, viewerId, "grp-other-income"),
    () => G.reorderChart(businessId, viewerId, { groups: groupIds("income") }),
    () => createAccount(businessId, viewerId, { name: "Nope", groupId: "grp-sales" }),
    () => updateAccount(businessId, viewerId, "acct-sales-4000", { name: "Nope", groupId: "grp-sales" }),
  ];
  for (const attempt of denied) assert.throws(attempt, /PERMISSION_DENIED/);
  assert.ok(G.getChartLayout(businessId, viewerId).groups.length > 0, "viewers can read the layout");

  T.setAccountReadOnly(owner, true, superAdmin);
  try {
    for (const attempt of [
      () => G.createAccountGroup(businessId, owner, { name: "Nope", section: "asset" }),
      () => G.renameAccountGroup(businessId, owner, "grp-sales", { name: "Nope" }),
      () => G.deleteAccountGroup(businessId, owner, "grp-other-income"),
      () => G.reorderChart(businessId, owner, { groups: groupIds("income") }),
      () => createAccount(businessId, owner, { name: "Nope", groupId: "grp-sales" }),
    ]) assert.throws(attempt, /read-only|read only|ACCOUNT_READ_ONLY/i);
  } finally {
    T.setAccountReadOnly(owner, false, superAdmin);
  }
  assert.equal(account("acct-sales-4000").name, "Sales");
});

test("renaming an account left in another section's group (older or hand-edited data) keeps its type", () => {
  const id = createAccount(businessId, owner, { name: "Misfiled Expense", groupId: "grp-operating-expenses", isActive: true });
  sqlite.prepare("UPDATE accounts SET group_id = 'grp-current-assets' WHERE id = ?").run(id);
  updateAccount(businessId, owner, id, { name: "Misfiled Expense renamed", groupId: "grp-current-assets", isActive: false });
  const row = sqlite.prepare("SELECT name, type, subtype, group_id AS groupId, is_active AS isActive FROM accounts WHERE id = ?").get(id) as Record<string, unknown>;
  assert.deepEqual(row, { name: "Misfiled Expense renamed", type: "expense", subtype: "operating_expense", groupId: "grp-current-assets", isActive: 0 }, "name and status change; type and subtype stay");
  // Choosing a proper group still places it by that group.
  updateAccount(businessId, owner, id, { name: "Misfiled Expense renamed", groupId: "grp-other-expenses", isActive: true });
  assert.deepEqual(sqlite.prepare("SELECT type, subtype FROM accounts WHERE id = ?").get(id), { type: "expense", subtype: "other_expense" });
});
