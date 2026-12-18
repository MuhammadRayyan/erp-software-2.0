import assert from "node:assert/strict";
import { test } from "node:test";
import {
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

test("sections group accounts under their subtypes in a fixed order, accounts by name, unknown subtypes under Other", () => {
  const row = (key: string, name: string, subtype: string, amountMinor: number, type: SummaryRow["type"] = "asset"): SummaryRow =>
    ({ key, name, type, subtype, amountMinor, link: { kind: "account", accountId: key, scope: "balance" } });
  const section = buildSummarySection("assets", "Assets", "asset", [
    row("fixed", "Vehicles", "fixed_asset", 500_00),
    row("cash", "Petty cash", "cash", 0),
    row("bank", "Bank", "bank", 1_234_56),
    row("ar", "Accounts Receivable", "accounts_receivable", -10_00),
    row("legacy", "Legacy asset", "something_old", 1),
    row("sales", "Sales", "sales", 999_99, "income"),
  ]);
  assert.deepEqual(section.groups.map((group) => [group.label, group.lines.map((line) => line.name), group.totalMinor]), [
    ["Bank & cash", ["Bank", "Petty cash"], 1_234_56],
    ["Accounts receivable", ["Accounts Receivable"], -10_00],
    ["Fixed assets", ["Vehicles"], 500_00],
    ["Other", ["Legacy asset"], 1],
  ]);
  assert.equal(section.totalMinor, 1_234_56 - 10_00 + 500_00 + 1, "income rows stay out of the asset section");

  const empty = buildSummarySection("liabilities", "Liabilities", "liability", []);
  assert.deepEqual(empty.groups, []);
  assert.equal(empty.totalMinor, 0);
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
  // Retained earnings is all profit to date; net profit is the period's.
  assert.equal(href({ kind: "retained_earnings" }, period), "/b/biz/reports/profit-loss?dateTo=2026-03-31");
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
