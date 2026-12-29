import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";

Object.assign(process.env, {
  ERP_DATA_DIR: mkdtempSync(path.join(tmpdir(), "modern-erp-reports-by-group-")),
  BETTER_AUTH_SECRET: "reports-by-group-test-secret",
  NODE_ENV: "test",
});

const { seedDemoData } = await import("../../src/core/db/seed");
const { createBusiness } = await import("../../src/core/businesses/business-service");
const { getBusinessDb } = await import("../../src/core/db/business");
const R = await import("../../src/modules/reports/report-service");
const { arrangeBalanceSheet, arrangeProfitAndLoss } = await import("../../src/modules/reports/report-groups");
const { sortByChart, accountSections, sectionOfAccount } = await import("../../src/modules/accounting/chart-layout");
const G = await import("../../src/modules/accounting/services/account-group-service");
const { createAccount, updateAccount } = await import("../../src/modules/accounting/services/account-service");
const { createCustomer } = await import("../../src/modules/customers/customer-service");
const { createSupplier } = await import("../../src/modules/suppliers/supplier-service");
const { createInvoice } = await import("../../src/modules/sales-invoices/invoice-service");
const { createReceipt } = await import("../../src/modules/receipts/receipt-service");
const { createSupplierPayment } = await import("../../src/modules/supplier-payments/supplier-payment-service");
const { savePurchaseInvoice } = await import("../../src/modules/purchase-invoices/purchase-invoice-service");
const { saveBankAccount } = await import("../../src/modules/banking/bank-account-service");
const { saveBankTransaction } = await import("../../src/modules/banking/bank-transaction-service");

type Layout = ReturnType<typeof G.getChartLayout>;

const seeded = await seedDemoData();
const userId = seeded.admin.id;
const businessId = createBusiness(
  { name: "Reports By Group", country: "United Arab Emirates", currency: "AED", financialYearStartMonth: 1 },
  userId,
).id;
const { sqlite } = getBusinessDb(businessId, userId);
const settings = sqlite.prepare(`
  SELECT accounts_receivable_account_id AS ar, accounts_payable_account_id AS ap, default_sales_account_id AS sales,
    default_purchase_expense_account_id AS purchases, default_cost_of_sales_account_id AS cos
  FROM business_accounting_settings WHERE id = 'default'
`).get() as { ar: string; ap: string; sales: string; purchases: string; cos: string };
const accountId = (name: string) => (sqlite.prepare("SELECT id FROM accounts WHERE name = ?").get(name) as { id: string }).id;
const operatingExpenses = accountId("Operating Expenses");
const otherIncome = accountId("Other Income");

// Postings: sales with an overpayment (customer credit), a supplier advance,
// a bill to purchases, cost of sales, other income, bank charges, and
// expenses on accounts with no group, a dangling group, and the business's own group.
const bankId = saveBankAccount(businessId, userId, {
  name: "Group Bank", accountCode: "", bankName: "", accountNumberMasked: "", iban: "", currencyCode: "AED",
  ledgerAccountId: "", isCashAccount: false, isActive: true,
});
const bankLedger = (sqlite.prepare("SELECT ledger_account_id AS id FROM bank_accounts WHERE id = ?").get(bankId) as { id: string }).id;
const customerId = createCustomer(businessId, userId, { name: "Group Customer" } as never) as unknown as string;
const supplierId = createSupplier(businessId, userId, { name: "Group Supplier" } as never) as unknown as string;
const invoiceId = createInvoice(businessId, userId, {
  customerId, invoiceDate: "2026-01-10", taxDate: "2026-01-10", dueDate: "2026-01-31",
  lines: [{ description: "Consulting", quantity: "1", unitPrice: "1000.00", salesAccountId: settings.sales, taxCodeId: "tax-uae-vat-5-sales" }],
}, "post") as unknown as string;
createInvoice(businessId, userId, {
  customerId, invoiceDate: "2026-02-12", taxDate: "2026-02-12", dueDate: "2026-02-28",
  lines: [{ description: "Half-paid work", quantity: "1.5", unitPrice: "333.33", salesAccountId: settings.sales, taxCodeId: "tax-uae-vat-5-sales" }],
}, "post");
createReceipt(businessId, userId, {
  customerId, date: "2026-01-20", bankAccountId: bankLedger, amount: "1200.01",
  allocations: [{ invoiceId, amount: "1050.00" }],
});
const advanceSupplier = createSupplier(businessId, userId, { name: "Paid Ahead Supplier" } as never) as unknown as string;
createSupplierPayment(businessId, userId, { supplierId: advanceSupplier, date: "2026-02-01", bankAccountId: bankLedger, amount: "250.00" } as never);
savePurchaseInvoice(businessId, userId, {
  supplierId, supplierInvoiceNumber: "GRP-1", invoiceDate: "2026-02-05", taxDate: "2026-02-05", dueDate: "2026-02-28",
  lines: [
    { description: "Supplies", quantity: "1", unitPrice: "300.00", expenseAccountId: settings.purchases, taxCodeId: "tax-uae-vat-5-purchases" },
    { description: "Stock bought", quantity: "2", unitPrice: "70.05", expenseAccountId: settings.cos, taxCodeId: "tax-uae-vat-5-purchases" },
  ],
}, "post");

const ownGroup = G.createAccountGroup(businessId, userId, { name: "Premises", section: "expense" });
const rent = createAccount(businessId, userId, { name: "Rent", groupId: ownGroup });
const utilities = createAccount(businessId, userId, { name: "Utilities", groupId: ownGroup });
const loose = createAccount(businessId, userId, { name: "Loose expense", groupId: "grp-operating-expenses" });
const stray = createAccount(businessId, userId, { name: "Stray expense", groupId: "grp-operating-expenses" });
const spend = (date: string, lines: { accountId: string; amount: string }[], type: "money_out" | "money_in" = "money_out") =>
  saveBankTransaction(businessId, userId, {
    bankAccountId: bankId, date, taxDate: date, type, description: "Group test",
    lines: lines.map((line) => ({ ...line, taxCodeId: "tax-out-of-scope", description: "Line" })),
  }, "post");
spend("2026-02-10", [{ accountId: operatingExpenses, amount: "50.00" }, { accountId: rent, amount: "400.00" }]);
spend("2026-03-03", [{ accountId: utilities, amount: "33.34" }, { accountId: loose, amount: "12.00" }, { accountId: stray, amount: "8.00" }]);
spend("2026-03-04", [{ accountId: otherIncome, amount: "25.50" }, { accountId: utilities, amount: "0.01" }], "money_in");
// An account with no group, and one whose group is gone (older data).
sqlite.prepare("UPDATE accounts SET group_id = NULL WHERE id = ?").run(loose);
sqlite.pragma("foreign_keys = OFF");
sqlite.prepare("UPDATE accounts SET group_id = 'grp-long-gone' WHERE id = ?").run(stray);
sqlite.pragma("foreign_keys = ON");

const periods = [
  { label: "Q1", dateFrom: "2026-01-01", dateTo: "2026-03-31" },
  { label: "Prior", dateFrom: "2025-10-01", dateTo: "2025-12-31" },
];
const dates = [{ label: "Now", throughDate: "2026-03-31" }, { label: "Jan", throughDate: "2026-01-31" }];
const layout = () => G.getChartLayout(businessId, userId);

/** The figures straight from the report rows, with no groups at all. */
function plainPnl(rows: ReturnType<typeof R.getComparativeProfitAndLoss>, columns: number) {
  const sum = (filter: (row: (typeof rows)[number]) => boolean) =>
    Array.from({ length: columns }, (_, idx) => rows.filter(filter).reduce((total, row) => total + row.amountsMinor[idx], 0));
  const income = sum((row) => row.type === "income");
  const cos = sum((row) => row.type === "expense" && row.subtype === "cost_of_sales");
  const expenses = sum((row) => row.type === "expense");
  return { income, gross: income.map((value, idx) => value - cos[idx]), net: income.map((value, idx) => value - expenses[idx]) };
}
function plainBalanceSheet(sheet: ReturnType<typeof R.getComparativeBalanceSheet>, columns: number) {
  const sum = (type: string) => Array.from({ length: columns }, (_, idx) =>
    sheet.accounts.filter((row) => row.type === type).reduce((total, row) => total + row.amountsMinor[idx], 0));
  const liabilities = sum("liability");
  const equity = sum("equity");
  return { assets: sum("asset"), liabilitiesAndEquity: liabilities.map((value, idx) => value + equity[idx] + sheet.retainedEarningsMinor[idx]) };
}
/** Row id → the name of the group it is listed under. */
const groupNameByRow = (groups: { name: string; rows: { id: string }[] }[]) => new Map(groups.flatMap((group) => group.rows.map((row) => [row.id, group.name] as const)));
const rowIds = (groups: { rows: { id: string }[] }[]) => groups.flatMap((group) => group.rows.map((row) => row.id));

function assertPnlUnchanged(basis: "accrual" | "cash", reportPeriods: typeof periods, chart: Layout = layout()) {
  const rows = R.getComparativeProfitAndLoss(businessId, userId, reportPeriods, basis);
  const grouped = arrangeProfitAndLoss(rows, chart, reportPeriods.length);
  const plain = plainPnl(rows, reportPeriods.length);
  assert.deepEqual(grouped.totalIncomeMinor, plain.income, `${basis}: total income`);
  assert.deepEqual(grouped.grossProfitMinor, plain.gross, `${basis}: gross profit`);
  assert.deepEqual(grouped.netProfitMinor, plain.net, `${basis}: net profit`);
  const listed = rowIds([...grouped.income, ...grouped.costOfSales, ...grouped.expenses]);
  assert.equal(listed.length, rows.length, `${basis}: every row listed once`);
  assert.deepEqual(new Set(listed), new Set(rows.map((row) => row.id)));
  for (const group of [...grouped.income, ...grouped.costOfSales, ...grouped.expenses]) {
    assert.ok(group.rows.length > 0, "groups without rows stay out of the report");
    group.totalsMinor.forEach((total, idx) => assert.equal(total, group.rows.reduce((sum, row) => sum + row.amountsMinor[idx], 0), `${group.name} subtotal`));
  }
  return { rows, grouped };
}

function assertBalanceSheetUnchanged(chart: Layout = layout()) {
  const sheet = R.getComparativeBalanceSheet(businessId, userId, dates);
  const grouped = arrangeBalanceSheet(sheet.accounts, sheet.retainedEarningsMinor, chart, dates.length);
  const plain = plainBalanceSheet(sheet, dates.length);
  assert.deepEqual(grouped.totalAssetsMinor, plain.assets, "total assets");
  assert.deepEqual(grouped.totalLiabilitiesAndEquityMinor, plain.liabilitiesAndEquity, "total liabilities and equity");
  assert.deepEqual(grouped.totalAssetsMinor, grouped.totalLiabilitiesAndEquityMinor, "the balance sheet balances");
  const listed = rowIds([...grouped.assets, ...grouped.liabilities, ...grouped.equity]);
  assert.equal(listed.length, sheet.accounts.length, "every line listed once");
  return { sheet, grouped };
}

test("grouping never changes P&L totals: accrual, cash basis and a two-period comparative", () => {
  for (const basis of ["accrual", "cash"] as const) {
    assertPnlUnchanged(basis, periods);
    assertPnlUnchanged(basis, [periods[0]]);
  }
  const { grouped } = assertPnlUnchanged("accrual", [periods[0]]);
  // 1000.00 + 499.995 → 500.00 sales, 25.50 other income; 140.10 cost of sales.
  assert.deepEqual(grouped.totalIncomeMinor, [1525_50]);
  assert.deepEqual(grouped.totalCostOfSalesMinor, [140_10]);
  assert.deepEqual(grouped.grossProfitMinor, [1385_40]);
  assert.deepEqual(grouped.income.map((group) => group.name), ["Sales", "Other income"]);
  assert.deepEqual(grouped.costOfSales.map((group) => group.name), ["Cost of sales"]);
  // The business's own group, then "Other" for no group and a gone group.
  assert.deepEqual(grouped.expenses.map((group) => group.name), ["Operating expenses", "Premises", "Other"]);
  const other = grouped.expenses.at(-1)!;
  assert.equal(other.id, null);
  assert.deepEqual(other.rows.map((row) => row.name), ["Loose expense", "Stray expense"], "ungrouped and dangling accounts still show and count");
  assert.deepEqual(other.totalsMinor, [20_00]);
  // A refund nets inside its group (33.34 − 0.01 + 400.00).
  assert.deepEqual(grouped.expenses.find((group) => group.id === ownGroup)?.totalsMinor, [433_33]);
});

test("grouping never changes the balance sheet; report-only lines sit in current liabilities / assets", () => {
  const { grouped, sheet } = assertBalanceSheetUnchanged();
  const groupOf = groupNameByRow([...grouped.assets, ...grouped.liabilities, ...grouped.equity]);
  assert.ok(sheet.accounts.some((row) => row.id === "reclass:customer-credits"), "the overpayment shows as customer credit");
  assert.ok(sheet.accounts.some((row) => row.id === "reclass:supplier-advances"), "the advance shows as an asset");
  assert.equal(groupOf.get("reclass:customer-credits"), "Current liabilities");
  assert.equal(groupOf.get("reclass:supplier-advances"), "Current assets");
  const currentAssets = grouped.assets.find((group) => group.id === "grp-current-assets")!;
  assert.equal(currentAssets.rows.at(-1)?.id, "reclass:supplier-advances", "last in its group");
  // Equity holds only accounts; the profit to date is added to its total on its own.
  assert.ok(!rowIds(grouped.equity).includes("retained-earnings"));
  sheet.retainedEarningsMinor.forEach((retained, idx) =>
    assert.equal(grouped.totalEquityMinor[idx], grouped.equity.reduce((sum, group) => sum + group.totalsMinor[idx], 0) + retained));

  // Renamed: the lines follow the group. Deleted: they fall back to "Other", still counted.
  G.renameAccountGroup(businessId, userId, "grp-current-liabilities", { name: "Short-term debts" });
  const renamed = assertBalanceSheetUnchanged().grouped;
  assert.equal(groupNameByRow(renamed.liabilities).get("reclass:customer-credits"), "Short-term debts");
  const chart = layout();
  const gone = { ...chart, groups: chart.groups.filter((group) => group.id !== "grp-current-liabilities" && group.id !== "grp-current-assets") };
  const fallback = assertBalanceSheetUnchanged(gone).grouped;
  assert.equal(groupNameByRow(fallback.liabilities).get("reclass:customer-credits"), "Other");
  assert.equal(groupNameByRow(fallback.assets).get("reclass:supplier-advances"), "Other");
  G.renameAccountGroup(businessId, userId, "grp-current-liabilities", { name: "Current liabilities" });
});

test("the business's own order shows in the reports: groups and the accounts inside them", () => {
  const premises = () => arrangeProfitAndLoss(R.getComparativeProfitAndLoss(businessId, userId, [periods[0]]), layout(), 1)
    .expenses.find((group) => group.id === ownGroup)!.rows.map((row) => row.name);
  assert.deepEqual(premises(), ["Rent", "Utilities"]);
  G.reorderChart(businessId, userId, { accounts: { groupId: ownGroup, ids: [utilities, rent] } });
  assert.deepEqual(premises(), ["Utilities", "Rent"], "accounts follow the chart, not the alphabet");

  const expenseGroups = layout().groups.filter((group) => group.section === "expense").map((group) => group.id);
  G.reorderChart(businessId, userId, { groups: [...expenseGroups].reverse() });
  const order = arrangeProfitAndLoss(R.getComparativeProfitAndLoss(businessId, userId, [periods[0]]), layout(), 1).expenses.map((group) => group.name);
  assert.deepEqual(order, ["Premises", "Operating expenses", "Other"], "groups follow the chart; Other stays last");
  G.reorderChart(businessId, userId, { groups: expenseGroups });
});

test("moving an expense account into Cost of sales changes gross profit, not net profit", () => {
  const before = assertPnlUnchanged("accrual", periods).grouped;
  const beforeCash = assertPnlUnchanged("cash", periods).grouped;
  const beforeSheet = assertBalanceSheetUnchanged().grouped;
  updateAccount(businessId, userId, rent, { name: "Rent", groupId: "grp-cost-of-sales", isActive: true });
  const after = assertPnlUnchanged("accrual", periods).grouped;
  const afterCash = assertPnlUnchanged("cash", periods).grouped;
  assert.deepEqual(after.netProfitMinor, before.netProfitMinor);
  assert.deepEqual(afterCash.netProfitMinor, beforeCash.netProfitMinor);
  assert.deepEqual(after.grossProfitMinor, before.grossProfitMinor.map((value, idx) => value - [400_00, 0][idx]));
  assert.ok(after.costOfSales.some((group) => group.rows.some((row) => row.id === rent)));
  assert.deepEqual(assertBalanceSheetUnchanged().grouped.totalAssetsMinor, beforeSheet.totalAssetsMinor);
  updateAccount(businessId, userId, rent, { name: "Rent", groupId: ownGroup, isActive: true });
});

test("the trial balance lists accounts in chart order, same lines and totals", () => {
  const report = R.getTrialBalance(businessId, userId, "2026-03-31");
  const chart = layout();
  const sorted = sortByChart(report.accounts, chart.groups, chart.membership);
  assert.equal(sorted.length, report.accounts.length);
  assert.deepEqual(new Set(sorted.map((row) => row.id)), new Set(report.accounts.map((row) => row.id)));
  const sections = sorted.map((row) => accountSections.indexOf(sectionOfAccount(row)));
  assert.deepEqual(sections, [...sections].sort((a, b) => a - b), "assets, liabilities, equity, income, cost of sales, expenses");
  assert.equal(report.debitMinor, report.creditMinor);
  assert.ok(sorted.findIndex((row) => row.id === bankLedger) < sorted.findIndex((row) => row.id === settings.ar), "Bank & cash before Accounts receivable");
});

test("the Overview follows the same groups and figures as the reports", () => {
  const summary = R.getOverviewSummary(businessId, userId, { from: "2026-01-01", to: "2026-03-31" });
  const pnl = arrangeProfitAndLoss(R.getComparativeProfitAndLoss(businessId, userId, [periods[0]]), layout(), 1);
  assert.equal(summary.netProfitMinor, pnl.netProfitMinor[0]);
  assert.equal(summary.grossProfitMinor, pnl.grossProfitMinor[0]);
  assert.equal(summary.income.totalMinor, pnl.totalIncomeMinor[0]);
  assert.deepEqual(summary.expenses.groups.map((group) => group.label), ["Operating expenses", "Premises", "Other"]);
  const sheet = R.getComparativeBalanceSheet(businessId, userId, [dates[0]]);
  const grouped = arrangeBalanceSheet(sheet.accounts, sheet.retainedEarningsMinor, layout(), 1);
  assert.equal(summary.assets.totalMinor, grouped.totalAssetsMinor[0]);
  assert.equal(summary.liabilities.totalMinor + summary.equity.totalMinor, grouped.totalLiabilitiesAndEquityMinor[0]);
  assert.equal(summary.equity.groups.at(-1)?.key, "profit-this-year");
});
