import assert from "node:assert/strict";
import test from "node:test";
import { addDaysIso, addMonthsIso } from "../../src/core/dates";
import { financialYearOf } from "../../src/core/financial-year";
import { getBusinessTodayIso } from "../../src/core/format";
import { pageGroups } from "../../src/lib/page-rows";
import { ownPurchaseNumber, purchaseDocumentName } from "../../src/modules/documents/engine/purchase-document-name";
import { datesReversed, periodBefore, periodText, periodYearBefore, reportEnd, resolveComparativeBalanceDates, resolveComparativePnlPeriods, shownPeriod } from "../../src/modules/reports/report-periods";

const before = (from: string, to: string) => Object.values(periodBefore(from, to)).join("..");
const yearBefore = (from: string, to: string) => Object.values(periodYearBefore(from, to)).join("..");

test("the period before: whole months beside whole months, whatever their length", () => {
  assert.equal(before("2026-12-01", "2026-12-31"), "2026-11-01..2026-11-30");
  assert.equal(before("2026-11-01", "2026-11-30"), "2026-10-01..2026-10-31");
  assert.equal(before("2026-03-01", "2026-03-31"), "2026-02-01..2026-02-28");
  assert.equal(before("2028-03-01", "2028-03-31"), "2028-02-01..2028-02-29");
  assert.equal(before("2027-01-01", "2027-01-31"), "2026-12-01..2026-12-31");
  assert.equal(before("2026-04-01", "2026-06-30"), "2026-01-01..2026-03-31");
  assert.equal(before("2026-02-01", "2026-04-30"), "2025-11-01..2026-01-31");
  assert.equal(before("2026-01-01", "2026-12-31"), "2025-01-01..2025-12-31");
});

test("the period before: a month so far beside the same days of the month before, any other period by its days", () => {
  assert.equal(before("2026-12-01", "2026-12-29"), "2026-11-01..2026-11-29");
  assert.equal(before("2026-03-01", "2026-03-30"), "2026-02-01..2026-02-28");
  assert.equal(before("2026-12-10", "2026-12-16"), "2026-12-03..2026-12-09");
  assert.equal(before("2026-12-31", "2026-12-31"), "2026-12-30..2026-12-30");
  assert.equal(before("2026-12-01", "2026-12-01"), "2026-11-01..2026-11-01");
});

test("a year before, with and without a 29 February", () => {
  assert.equal(yearBefore("2028-02-01", "2028-02-29"), "2027-02-01..2027-02-28");
  assert.equal(yearBefore("2029-02-01", "2029-02-28"), "2028-02-01..2028-02-29");
  assert.equal(yearBefore("2029-03-01", "2029-03-31"), "2028-03-01..2028-03-31");
  // 29 February as the first day begins on 28 February.
  assert.equal(yearBefore("2028-02-29", "2028-02-29"), "2027-02-28..2027-02-28");
  assert.equal(yearBefore("2028-02-29", "2028-03-31"), "2027-02-28..2027-03-31");
  assert.equal(yearBefore("2028-02-28", "2028-02-28"), "2027-02-28..2027-02-28");
  assert.equal(yearBefore("2028-03-01", "2028-03-31"), "2027-03-01..2027-03-31");
  for (let day = "2026-01-01"; day < "2030-01-01"; day = addDaysIso(day, 1)) {
    const { from, to } = periodYearBefore(day, day);
    assert.ok(from <= to, `${day}: ${from} to ${to}`);
  }
  assert.equal(yearBefore("2026-07-15", "2026-08-14"), "2025-07-15..2025-08-14");
});

test("months back from the end of a month end at the end of a month", () => {
  assert.deepEqual(["2026-12-31", "2026-11-30", "2026-03-31", "2028-03-31", "2026-02-28", "2026-07-30"].map((day) => addMonthsIso(day, -1)),
    ["2026-11-30", "2026-10-31", "2026-02-28", "2028-02-29", "2026-01-31", "2026-06-30"]);
  const dates = (throughDate: string, compareMode: string) => resolveComparativeBalanceDates({ throughDate, compareMode }).map((column) => column.throughDate);
  assert.deepEqual(dates("2026-12-31", "prior_month"), ["2026-12-31", "2026-11-30"]);
  assert.deepEqual(dates("2026-06-30", "prior_quarter"), ["2026-06-30", "2026-03-31"]);
  assert.deepEqual(dates("2028-02-29", "prior_year"), ["2028-02-29", "2027-02-28"]);
  assert.deepEqual(resolveComparativeBalanceDates({ throughDate: "2026-06-30", compareMode: "custom", compareThroughDate: "2026-02-30" }).length, 1, "a day that does not exist is no column");
});

test("the profit and loss counts up to today, and a comparison says which days it took", () => {
  const today = getBusinessTodayIso();
  const [open] = resolveComparativePnlPeriods({});
  assert.deepEqual([open.dateFrom, open.dateTo], [undefined, today]);
  const query = { compareMode: "prior_period" };
  const periods = resolveComparativePnlPeriods(query);
  assert.deepEqual(shownPeriod(query, periods), { dateFrom: `${today.slice(0, 7)}-01`, dateTo: today });
  assert.deepEqual(shownPeriod({}, [open]), { dateFrom: undefined, dateTo: undefined }, "nothing is filled in without a comparison");
  // A year without a first day begins with the financial year.
  assert.deepEqual(resolveComparativePnlPeriods({ dateTo: "2026-02-28", compareMode: "prior_year" }, 4).map((period) => [period.dateFrom, period.dateTo]),
    [["2025-04-01", "2026-02-28"], ["2024-04-01", "2025-02-28"]]);
  // Months side by side stop where the report does.
  assert.deepEqual(resolveComparativePnlPeriods({ dateTo: "2026-03-15", compareMode: "last_3_months" }).map((period) => [period.dateFrom, period.dateTo]),
    [["2026-01-01", "2026-01-31"], ["2026-02-01", "2026-02-28"], ["2026-03-01", "2026-03-15"]]);
  assert.deepEqual(resolveComparativePnlPeriods({ dateTo: "2026-12-31", compareMode: "last_4_quarters" }).map((period) => period.dateFrom), ["2026-01-01", "2026-04-01", "2026-07-01", "2026-10-01"]);
  assert.deepEqual(shownPeriod({ dateFrom: "2026-01-20", compareMode: "last_3_months" }, resolveComparativePnlPeriods({ dateTo: "2026-03-15", compareMode: "last_3_months" })), { dateFrom: "2026-01-01", dateTo: "2026-03-15" });
});

test("a period that begins later has no end, and the wrong way round is refused", () => {
  const today = getBusinessTodayIso();
  assert.equal(reportEnd(), today);
  assert.equal(reportEnd("2020-01-31"), "2020-01-31");
  assert.equal(reportEnd("2020-02-31"), today, "a day that does not exist");
  assert.equal(reportEnd("", "2999-01-01"), "9999-12-31");
  assert.deepEqual(resolveComparativePnlPeriods({ dateFrom: "2999-02-01", compareMode: "prior_period" }).map((period) => [period.dateFrom, period.dateTo]), [["2999-02-01", "2999-02-28"], ["2999-01-01", "2999-01-31"]]);
  assert.equal(datesReversed({ dateFrom: "2026-12-31", dateTo: "2026-12-01" }), true);
  assert.equal(datesReversed({ dateFrom: "2026-12-01", dateTo: "2026-12-01" }), false, "one day");
  assert.equal(datesReversed({ dateFrom: "2026-12-31" }), false);
  assert.equal(datesReversed({ compareMode: "custom", compareDateFrom: "2026-02-01", compareDateTo: "2026-01-01" }), true);
  assert.equal(datesReversed({ compareMode: "none", compareDateFrom: "2026-02-01", compareDateTo: "2026-01-01" }), false, "dates that are not in use");
});

test("a period in words", () => {
  assert.equal(periodText("2026-12-01", "2026-12-31"), "1 to 31 Dec 2026");
  assert.equal(periodText("2026-11-01", "2026-12-31"), "1 Nov to 31 Dec 2026");
  assert.equal(periodText("2025-12-01", "2026-01-31"), "1 Dec 2025 to 31 Jan 2026");
  assert.equal(periodText(undefined, "2026-12-29"), "Up to 29 Dec 2026");
  assert.equal(periodText("2026-12-29", "2026-12-29"), "29 Dec 2026");
  assert.equal(periodText("2027-01-01", "9999-12-31"), "From 1 Jan 2027");
});

test("the financial year of a day, for a year from January, April, July and December", () => {
  const year = (day: string, month: number) => Object.values(financialYearOf(day, month)).join("..");
  assert.equal(year("2026-12-29", 1), "2026-01-01..2026-12-31");
  assert.equal(year("2026-03-31", 4), "2025-04-01..2026-03-31");
  assert.equal(year("2026-04-01", 4), "2026-04-01..2027-03-31");
  assert.equal(year("2027-12-31", 3), "2027-03-01..2028-02-29");
  assert.equal(year("2026-11-30", 12), "2025-12-01..2026-11-30");
  assert.equal(year("2026-05-01", 0), "2026-01-01..2026-12-31", "a month that does not exist is January");
});

test("a bill goes by the supplier's number, ours beside it", () => {
  assert.deepEqual([{ supplierInvoiceNumber: " S-1 ", internalNumber: "PI-0001" }, { supplierInvoiceNumber: "", internalNumber: "PI-0002" }, { internalNumber: "PI-0003" }].map((bill) => [purchaseDocumentName(bill), ownPurchaseNumber(bill)]),
    [["S-1", "PI-0001"], ["PI-0002", null], ["PI-0003", null]]);
});

test("a report in groups is cut into pages without losing a row or a group", () => {
  const groups = [{ id: "a", rows: [1, 2, 3] }, { id: "b", rows: [] as number[] }, { id: "c", rows: [4, 5] }];
  const page = (page: number, pageSize = 25) => pageGroups(groups, (group) => group.rows, { page: String(page), pageSize: String(pageSize) });
  assert.deepEqual(page(1).groups.map(({ group, rows, start, last }) => [group.id, rows, start, last]), [["a", [1, 2, 3], 0, true], ["b", [], 0, true], ["c", [4, 5], 0, true]]);
  const many = [{ id: "x", rows: Array.from({ length: 30 }, (_, index) => index) }, { id: "y", rows: [100] }];
  const second = pageGroups(many, (group) => group.rows, { page: "2", pageSize: "25" });
  assert.equal(second.info.total, 31);
  assert.deepEqual(second.groups.map(({ group, rows, start, last }) => [group.id, rows.length, start, last]), [["x", 5, 25, true], ["y", 1, 0, true]]);
  assert.equal(pageGroups(many, (group) => group.rows, { pageSize: "25" }).groups[0].last, false);
});
