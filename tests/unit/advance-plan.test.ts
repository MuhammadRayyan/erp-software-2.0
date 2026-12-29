import assert from "node:assert/strict";
import test from "node:test";
import { formatMoney } from "../../src/core/format";
import { deductionPlan, latestPeriod } from "../../src/modules/payroll/advance-plan";

const money = (minor: number) => formatMoney(minor, "AED").replace(/\u00a0/g, " ");
const plan = (amountMinor: number, monthlyMinor: number, options: { recoveredMinor?: number; from?: string; leavingDate?: string } = {}) => deductionPlan({ amountMinor, monthlyMinor, from: "2026-12", money, ...options });

test("the plan of an advance: all at once, in equal months, and with a smaller last one", () => {
  assert.equal(plan(50_000, 0), "All of it from the December 2026 salary.");
  assert.equal(plan(50_000, 10_000), "5 months, December 2026 to April 2027.");
  assert.equal(plan(45_000, 10_000), "5 months, December 2026 to April 2027. The last one is AED 50.00.");
  assert.equal(plan(50_000, 50_000), "All of it from the December 2026 salary.");
  assert.equal(plan(50_000, 80_000), "All of it from the December 2026 salary.", "one deduction larger than the amount is all of it");
  assert.equal(plan(50_001, 50_000), "2 months, December 2026 to January 2027. The last one is AED 0.01.");
});

test("the plan of an advance being edited covers what is left", () => {
  assert.equal(plan(50_000, 10_000, { recoveredMinor: 20_000, from: "2027-02" }), "AED 300.00 left: 3 months, February 2027 to April 2027.");
  assert.equal(plan(50_000, 0, { recoveredMinor: 20_000 }), "AED 300.00 left: all of it from the December 2026 salary.");
  assert.equal(plan(50_000, 10_000, { recoveredMinor: 50_000 }), "", "settled");
  assert.equal(plan(10_000, 5_000, { recoveredMinor: 20_000 }), "", "lowered under what was already deducted: saving refuses it");
});

test("somebody leaving pays the rest with the final payslip", () => {
  assert.equal(plan(50_000, 0, { leavingDate: "2026-12-31" }), "All of it from the final payslip.");
  assert.equal(plan(50_000, 0, { leavingDate: "2027-01-10" }), "All of it from the December 2026 salary.", "a whole month comes before it");
  assert.equal(plan(50_000, 10_000, { leavingDate: "2027-01-10" }), "December 2026, the rest from the final payslip.");
  assert.equal(plan(50_000, 10_000, { leavingDate: "2027-03-10" }), "December 2026 to February 2027, the rest from the final payslip.");
  assert.equal(plan(50_000, 10_000, { leavingDate: "2028-03-10" }), "5 months, December 2026 to April 2027.");
  assert.equal(plan(50_000, 10_000, { recoveredMinor: 20_000, leavingDate: "2026-12-20" }), "AED 300.00 left. All of it from the final payslip.");
});

test("nothing is said while the amounts or the month are not there yet", () => {
  assert.equal(plan(0, 0), "");
  assert.equal(plan(0, 10_000), "");
  assert.equal(plan(50_000, 0, { from: "" }), "");
  assert.equal(plan(100_000_000, 1), "", "a half-typed deduction");
});

test("the latest month wins, whatever is missing or half typed", () => {
  assert.equal(latestPeriod("2026-12", "2027-01", undefined), "2027-01");
  assert.equal(latestPeriod("2026-12", "", "2026-13"), "2026-12");
  assert.equal(latestPeriod("2026-12", "2025-03"), "2026-12", "an advance given earlier starts now");
  assert.equal(latestPeriod(undefined), "");
});
