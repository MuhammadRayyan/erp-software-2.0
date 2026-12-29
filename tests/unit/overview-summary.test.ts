import assert from "node:assert/strict";
import { test } from "node:test";
import { seededAccountGroups, type ChartGroup, type ChartMembership } from "../../src/modules/accounting/chart-layout";
import {
  appendSummaryLine,
  buildSummarySection,
  isSummaryAccountVisible,
  summaryLinkHref,
  type SummaryRow,
} from "../../src/modules/reports/overview-summary";

test("the summary lists user and core accounts at zero, feature accounts once in use, inactive ones only with an amount", () => {
  const visible = (overrides: Partial<Parameters<typeof isSummaryAccountVisible>[0]>) =>
    isSummaryAccountVisible({ role: "user", isActive: true, featureInUse: false, hasActivity: false, amountMinor: 0, ...overrides });

  // A fresh chart: every account the user made and every core account shows at zero.
  assert.equal(visible({ role: "user" }), true);
  assert.equal(visible({ role: "core" }), true);
  // A feature's system account (payroll, PDC, FX, inventory) waits for the feature...
  assert.equal(visible({ role: "feature" }), false);
  assert.equal(visible({ role: "feature", featureInUse: true }), true);
  // ...or for any posting, even one that nets to zero.
  assert.equal(visible({ role: "feature", hasActivity: true }), true);
  // Anything with an amount always shows, so totals add up — negative and inactive included.
  assert.equal(visible({ role: "feature", amountMinor: -1 }), true);
  assert.equal(visible({ role: "feature", isActive: false, amountMinor: 5 }), true);
  assert.equal(visible({ role: "user", isActive: false, amountMinor: -250 }), true);
  // Inactive accounts at zero stay hidden, whatever their role or history.
  assert.equal(visible({ role: "user", isActive: false }), false);
  assert.equal(visible({ role: "core", isActive: false }), false);
  assert.equal(visible({ role: "feature", isActive: false, featureInUse: true, hasActivity: true }), false);
});

const seededGroups: ChartGroup[] = seededAccountGroups.map(({ id, name, section, sortOrder }) => ({ id, name, section, sortOrder }));

test("sections list accounts under the chart's groups in chart order; no group, a gone group or one of another section is Other", () => {
  const row = (key: string, name: string, subtype: string, amountMinor: number, type: SummaryRow["type"] = "asset"): SummaryRow =>
    ({ key, name, type, subtype, amountMinor, link: { kind: "account", accountId: key, scope: "balance" } });
  const membership = new Map<string, ChartMembership>([
    ["fixed", { groupId: "grp-fixed-assets", sortOrder: 1 }],
    ["cash", { groupId: "grp-bank-cash", sortOrder: 2 }],
    ["bank", { groupId: "grp-bank-cash", sortOrder: 1 }],
    ["ar", { groupId: "grp-accounts-receivable", sortOrder: 1 }],
    ["legacy", { groupId: null, sortOrder: 0 }],
    ["dangling", { groupId: "grp-deleted", sortOrder: 0 }],
    ["misfiled", { groupId: "grp-sales", sortOrder: 0 }],
    ["sales", { groupId: "grp-sales", sortOrder: 1 }],
  ]);
  const section = buildSummarySection("assets", "Assets", "asset", [
    row("fixed", "Vehicles", "fixed_asset", 500_00),
    row("cash", "Petty cash", "cash", 0),
    row("bank", "Zed Bank", "bank", 1_234_56),
    row("ar", "Accounts Receivable", "accounts_receivable", -10_00),
    row("legacy", "Legacy asset", "something_old", 1),
    row("dangling", "Deposits", "current_asset", 2),
    row("misfiled", "Misfiled", "current_asset", 3),
    row("unknown", "Not in the layout", "current_asset", 4),
    row("sales", "Sales", "sales", 999_99, "income"),
  ], { groups: seededGroups, membership });
  assert.deepEqual(section.groups.map((group) => [group.key, group.label, group.lines.map((line) => line.name), group.totalMinor]), [
    ["grp-bank-cash", "Bank & cash", ["Zed Bank", "Petty cash"], 1_234_56],
    ["grp-accounts-receivable", "Accounts receivable", ["Accounts Receivable"], -10_00],
    ["grp-fixed-assets", "Fixed assets", ["Vehicles"], 500_00],
    ["other_asset", "Other", ["Deposits", "Legacy asset", "Misfiled", "Not in the layout"], 10],
  ], "chart order inside a group, not name order; empty groups (Current assets) left out");
  assert.equal(section.totalMinor, 1_234_56 - 10_00 + 500_00 + 10, "income rows stay out of the asset section");

  // A group the business made, and its own order, show as they are in the chart.
  const own: ChartGroup = { id: "grp-own", name: "Vehicles & plant", section: "asset", sortOrder: 5 };
  const reordered = buildSummarySection("assets", "Assets", "asset", [row("fixed", "Vehicles", "fixed_asset", 500_00), row("bank", "Bank", "bank", 1)], {
    groups: [...seededGroups, own],
    membership: new Map([["fixed", { groupId: "grp-own", sortOrder: 1 }], ["bank", { groupId: "grp-bank-cash", sortOrder: 1 }]]),
  });
  assert.deepEqual(reordered.groups.map((group) => group.label), ["Vehicles & plant", "Bank & cash"]);

  // Cost of sales is its own section; the rest of the expenses stay in Expenses.
  const expenseRows = [row("cogs", "Purchases", "cost_of_sales", 70_00, "expense"), row("rent", "Rent", "operating_expense", 30_00, "expense")];
  const layout = { groups: seededGroups, membership: new Map<string, ChartMembership>() };
  assert.deepEqual(buildSummarySection("cos", "Cost of sales", "cost_of_sales", expenseRows, layout).groups.map((group) => group.lines.map((line) => line.name)), [["Purchases"]]);
  assert.deepEqual(buildSummarySection("expenses", "Expenses", "expense", expenseRows, layout).groups.map((group) => group.lines.map((line) => line.name)), [["Rent"]]);

  const empty = buildSummarySection("liabilities", "Liabilities", "liability", [], layout);
  assert.deepEqual(empty.groups, []);
  assert.equal(empty.totalMinor, 0);

  // The profit to date closes a section on its own line, counted in the total.
  const equity = appendSummaryLine(empty, { key: "profit-this-year", name: "Profit this year", amountMinor: -5_00, link: { kind: "profit", dateFrom: "2026-01-01", dateTo: "2026-03-31" } });
  assert.equal(equity.totalMinor, -5_00);
  assert.deepEqual(equity.groups.map((group) => [group.key, group.standalone]), [["profit-this-year", true]]);
});

test("report-only lines sit last in Current liabilities / Current assets, or under Other when that group is gone", () => {
  const credits: SummaryRow = { key: "reclass:customer-credits", name: "Customer credits", type: "liability", subtype: "current_liability", amountMinor: 50_00, link: { kind: "receivables" } };
  const accrual: SummaryRow = { key: "accrual", name: "Accruals", type: "liability", subtype: "current_liability", amountMinor: 1_00, link: { kind: "account", accountId: "accrual", scope: "balance" } };
  const membership = new Map<string, ChartMembership>([["accrual", { groupId: "grp-current-liabilities", sortOrder: 99 }]]);
  const withGroup = buildSummarySection("liabilities", "Liabilities", "liability", [credits, accrual], { groups: seededGroups, membership });
  assert.deepEqual(withGroup.groups.map((group) => [group.label, group.lines.map((line) => line.name)]), [["Current liabilities", ["Accruals", "Customer credits"]]]);
  const renamed = seededGroups.map((group) => group.id === "grp-current-liabilities" ? { ...group, name: "Short-term" } : group);
  assert.equal(buildSummarySection("liabilities", "Liabilities", "liability", [credits], { groups: renamed, membership }).groups[0].label, "Short-term");
  const deleted = seededGroups.filter((group) => group.id !== "grp-current-liabilities");
  const fallback = buildSummarySection("liabilities", "Liabilities", "liability", [credits], { groups: deleted, membership });
  assert.deepEqual(fallback.groups.map((group) => [group.label, group.totalMinor]), [["Other", 50_00]]);
});

test("summary amounts open the report behind them for the same period", () => {
  const href = (link: Parameters<typeof summaryLinkHref>[1], period: { from?: string; to?: string }) => summaryLinkHref("biz", link, period);
  const period = { from: "2026-01-01", to: "2026-03-31" };

  // Balance sheet accounts open the ledger up to the date; P&L accounts the period.
  assert.equal(href({ kind: "account", accountId: "a1", scope: "balance" }, period), "/b/biz/reports/general-ledger?accountId=a1&dateTo=2026-03-31");
  assert.equal(href({ kind: "account", accountId: "a1", scope: "period" }, period), "/b/biz/reports/general-ledger?accountId=a1&dateFrom=2026-01-01&dateTo=2026-03-31");
  assert.equal(href({ kind: "receivables" }, period), "/b/biz/reports/accounts-receivable?asOf=2026-03-31");
  assert.equal(href({ kind: "payables" }, period), "/b/biz/reports/accounts-payable?asOf=2026-03-31");
  assert.equal(href({ kind: "vat" }, period), "/b/biz/tax/vat");
  // The profit lines of the balance sheet have days of their own; net profit is the period's.
  assert.equal(href({ kind: "profit", dateTo: "2025-12-31" }, period), "/b/biz/reports/profit-loss?dateTo=2025-12-31");
  assert.equal(href({ kind: "profit_loss" }, period), "/b/biz/reports/profit-loss?dateFrom=2026-01-01&dateTo=2026-03-31");
  assert.equal(href({ kind: "balance_sheet" }, period), "/b/biz/reports/balance-sheet?throughDate=2026-03-31");

  // All time: no dates at all, so each report opens on its own default.
  assert.equal(href({ kind: "account", accountId: "a 1", scope: "period" }, {}), "/b/biz/reports/general-ledger?accountId=a+1");
  assert.equal(href({ kind: "receivables" }, {}), "/b/biz/reports/accounts-receivable");
  assert.equal(href({ kind: "profit_loss" }, {}), "/b/biz/reports/profit-loss");
  assert.equal(href({ kind: "balance_sheet" }, {}), "/b/biz/reports/balance-sheet");
  // From without to.
  assert.equal(href({ kind: "profit_loss" }, { from: "2026-02-01" }), "/b/biz/reports/profit-loss?dateFrom=2026-02-01");
});
