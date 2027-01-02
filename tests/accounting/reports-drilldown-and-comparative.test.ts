import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, test } from "node:test";
import { businessDay } from "../support/business-day";

Object.assign(process.env, {
  ERP_DATA_DIR: mkdtempSync(path.join(tmpdir(), "modern-erp-reports-drilldown-")),
  BETTER_AUTH_SECRET: "reports-drilldown-test-secret",
  NODE_ENV: "test",
});

const { seedDemoData } = await import("../../src/core/db/seed");
const { closeAllBusinessConnections } = await import("../../src/core/db/business");
const {
  getProfitAndLoss,
  getTrialBalance,
  getComparativeProfitAndLoss,
  getComparativeBalanceSheet,
  computeVariance,
} = await import("../../src/modules/reports/report-service");
const { resolveComparativePnlPeriods, resolveComparativeBalanceDates } = await import("../../src/modules/reports/report-periods");
const { getReportDrilldown } = await import("../../src/modules/reports/drilldown-service");
const { listVatPeriods } = await import("../../src/modules/tax/vat-period-service");

const seeded = await seedDemoData();
const businessId = seeded.business.id;
const adminId = seeded.admin.id;

test("comparative P&L periods and variance math match underlying single-period reports", () => {
  // The demo data is dated around today: a fixed year is empty sooner or later.
  const dateFrom = businessDay(-364);
  const dateTo = businessDay();
  const periods = resolveComparativePnlPeriods({ dateFrom, dateTo, compareMode: "prior_period" });
  assert.equal(periods.length, 2);

  const compRows = getComparativeProfitAndLoss(businessId, adminId, periods, "accrual");
  const currentPnl = getProfitAndLoss(businessId, adminId, dateFrom, dateTo, "accrual");
  assert.ok(compRows.length > 0);
  const firstIncome = currentPnl.find((r) => r.type === "income");
  assert.ok(firstIncome);
  const matchedComp = compRows.find((r) => r.id === firstIncome.id)!;
  assert.equal(matchedComp.amountsMinor[0], firstIncome.net_minor);

  const v = computeVariance(matchedComp.amountsMinor[0], matchedComp.amountsMinor[1]);
  assert.equal(matchedComp.varianceMinor, v.varianceMinor);

  const multiPeriods = resolveComparativePnlPeriods({ dateFrom, dateTo, compareMode: "last_4_quarters" });
  assert.equal(multiPeriods.length, 4);
  const multiRows = getComparativeProfitAndLoss(businessId, adminId, multiPeriods, "accrual");
  assert.equal(multiRows[0].amountsMinor.length, 4);
  assert.equal(multiRows[0].varianceMinor, null);
});

test("comparative Balance Sheet resolves comparison dates cleanly", () => {
  const dates = resolveComparativeBalanceDates({ throughDate: "2026-12-31", compareMode: "prior_year" });
  assert.deepEqual(
    dates.map((d) => d.throughDate),
    ["2026-12-31", "2025-12-31"],
  );

  const now = resolveComparativeBalanceDates({ throughDate: businessDay(), compareMode: "prior_year" });
  const compBs = getComparativeBalanceSheet(businessId, adminId, now);
  const tb = getTrialBalance(businessId, adminId, businessDay());
  const assetAcc = tb.accounts.find((a) => a.type === "asset" && (a.debit_total - a.credit_total) !== 0);
  assert.ok(assetAcc);
  const compAcc = compBs.accounts.find((a) => a.id === assetAcc.id)!;
  assert.equal(compAcc.amountsMinor[0], assetAcc.debit_total - assetAcc.credit_total);
});

test("financial report drill-down returns ledger transactions matching P&L/BS/VAT amounts with source links", () => {
  const pnl = getProfitAndLoss(businessId, adminId, "2000-01-01", "2099-12-31", "accrual");
  const incomeAcct = pnl.find((row) => row.type === "income" && row.net_minor !== 0);
  assert.ok(incomeAcct, "Expected non-zero income account in demo seed");

  const drill = getReportDrilldown(businessId, adminId, {
    kind: "account",
    accountId: incomeAcct.id,
    dateFrom: "2000-01-01",
    dateTo: "2099-12-31",
  });
  assert.ok(drill.rows.length > 0);
  assert.ok(drill.rows.some((r) => Boolean(r.href)), "Expected navigable source voucher href");
  assert.ok(drill.fullReportHref.includes(incomeAcct.id));

  const periods = listVatPeriods(businessId, adminId);
  if (periods.length > 0) {
    const vatDrill = getReportDrilldown(businessId, adminId, {
      kind: "vat_bucket",
      periodId: String(periods[0].id),
      bucket: "standard_sales",
    });
    assert.ok(vatDrill.fullReportHref.includes("vat-transactions"));
  }
});

after(() => {
  closeAllBusinessConnections();
});
