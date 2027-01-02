import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";

// Leave: what is earned and left of the annual leave, and unpaid days on the
// payslip and in the settlement. Days are worked out by hand, in millionths.

Object.assign(process.env, { ERP_DATA_DIR: mkdtempSync(path.join(tmpdir(), "modern-erp-payroll-leave-")), BETTER_AUTH_SECRET: "payroll-leave-secret", NODE_ENV: "test" });

const { seedDemoData } = await import("../../src/core/db/seed");
const { createBusiness } = await import("../../src/core/businesses/business-service");
const { getBusinessDb } = await import("../../src/core/db/business");
const { addDaysIso } = await import("../../src/core/dates");
const { createAndAddBusinessUser } = await import("../../src/core/permissions/membership-service");
const { getEmployee, recordLastWorkingDay, saveEmployee } = await import("../../src/modules/payroll/services/employee-service");
const { getSettlement } = await import("../../src/modules/payroll/services/end-of-service-service");
const { leaveNotes, monthLeaveNote } = await import("../../src/modules/payroll/leave-rules");
const { heldInBalance, leaveBalanceOf } = await import("../../src/modules/payroll/leave-balance");
const { deleteLeave, earnedLeaveMicros, getEmployeeLeave, leaveBalances, saveLeave } = await import("../../src/modules/payroll/services/leave-service");
const { getPayrollMonth, saveEntries, savePayrollMonth } = await import("../../src/modules/payroll/services/payroll-month-service");
const { newPayslipFormData } = await import("../../src/modules/payroll/components/payslip-form-data");
const { getPayslipDefaults, savePayslip, voidPayslip } = await import("../../src/modules/payroll/services/payslip-service");
const { periodEnd } = await import("../../src/modules/payroll/payroll-periods");

const { admin } = await seedDemoData();
const u = admin.id;
const DAY = 1_000_000;
const JAN = "2026-01", FEB = "2026-02";
/** Days without the last millionth, which rounding may turn either way. */
const near = (micros: number) => Math.round(micros / 10) / 100_000;

/** Each test has books of its own; everyone earns 9,000.00, so a day is 300.00. */
function books(name: string) {
  const b = createBusiness({ name, country: "United Arab Emirates", currency: "AED", financialYearStartMonth: 1 }, u).id;
  const { sqlite } = getBusinessDb(b, u);
  const employee = (who: string, extra: object = {}) => saveEmployee(b, u, { name: who, joiningDate: "2025-01-01", payItems: [{ itemId: "item-basic-salary", amountMinor: 900_000 }], ...extra } as never);
  const leave = (employeeId: string, type: string, fromDate: string, toDate: string, days: number, id?: string) => saveLeave(b, u, { id, employeeId, type, fromDate, toDate, daysMicros: days * DAY } as never);
  const balance = (id: string, asOf: string) => leaveBalances(sqlite, [getEmployee(b, u, id)!], asOf).get(id);
  const row = (period: string, id: string) => getPayrollMonth(b, u, period).rows.find((entry) => entry.employeeId === id)!;
  /** Days of unpaid leave the month takes off. */
  const unpaid = (period: string, id: string) => (900_000 - row(period, id).netMinor) / 30_000;
  const type = (period: string, employeeId: string, days: number) => saveEntries(b, u, { period, rows: [{ employeeId, unpaidDaysMicros: days * DAY }] });
  const post = (period: string, id: string) => savePayrollMonth(b, u, { period, date: periodEnd(period), rows: [{ employeeId: id, netMinor: row(period, id).netMinor }] }).payslipIds[0];
  return { b, sqlite, employee, leave, balance, row, unpaid, type, post };
}

test("leave earned: none before six months, two days a month up to a year, then thirty a year by the day", () => {
  for (const [until, micros] of [
    ["2025-01-01", 0], ["2025-05-31", 0], ["2025-06-29", 0], ["2025-06-30", 12 * DAY], ["2025-07-30", 12 * DAY], ["2025-11-30", 22 * DAY], ["2025-12-30", 22 * DAY],
    ["2025-12-31", 30 * DAY], ["2026-01-01", 30_082_192], ["2026-12-31", 60 * DAY], ["2027-06-30", 74_876_712],
  ] as const) assert.equal(earnedLeaveMicros("2025-01-01", until, 30), micros, until);
  // Joined on 29 February: 365 days are over on 27 February.
  assert.deepEqual(["2024-08-27", "2024-08-28", "2025-02-26", "2025-02-27"].map((until) => earnedLeaveMicros("2024-02-29", until, 30) / DAY), [0, 12, 22, 30]);
  // Other than thirty: the same share of it.
  assert.deepEqual(["2025-06-30", "2025-11-30", "2025-12-31", "2026-12-31"].map((until) => earnedLeaveMicros("2025-01-01", until, 45) / DAY), [18, 33, 45, 90]);
  assert.equal(earnedLeaveMicros("2025-01-01", "2025-06-30", 22), 8_800_000);
  assert.equal(earnedLeaveMicros("2025-01-01", "2030-12-31", 0), 0);
});

test("leave earned never falls from one day to the next, whatever day someone joined", () => {
  for (const joined of ["2024-02-29", "2024-08-31", "2025-01-31", "2023-12-01"]) {
    let before = 0;
    for (let index = 0; index < 1_200; index += 1) {
      const now = earnedLeaveMicros(joined, addDaysIso(joined, index), 30);
      assert.ok(now >= before, `${joined} + ${index}`);
      before = now;
    }
  }
});

test("a balance counts from its day, whatever was before; a later one takes its place, also below zero", () => {
  const { b, employee, leave, balance } = books("Balances LLC");
  const ann = employee("Ann");
  leave(ann, "annual", "2025-08-01", "2025-08-20", 20);
  const first = leave(ann, "balance", "2026-06-30", "2026-06-30", 10);
  // 184 days to the end of the year, 30 / 365 each.
  assert.deepEqual([balance(ann, "2026-06-30")!.leftMicros, balance(ann, "2026-12-31")!.leftMicros], [10 * DAY, 25_123_288]);
  leave(ann, "annual", "2026-08-01", "2026-08-10", 10);
  const second = leave(ann, "balance", "2026-09-30", "2026-09-30", 5);
  // 92 days.
  assert.deepEqual(balance(ann, "2026-12-31"), { since: "2026-09-30", isSet: true, openingMicros: 5 * DAY, earnedMicros: 7_561_644, takenMicros: 0, bookedMicros: 0, paidOutMicros: 0, leftMicros: 12_561_644, later: [] });
  leave(ann, "balance", "2026-09-30", "2026-09-30", -2, second);
  assert.equal(balance(ann, "2026-10-01")!.leftMicros, -2 * DAY + 82_192);
  deleteLeave(b, u, second);
  deleteLeave(b, u, first);
  assert.equal(balance(ann, "2026-06-30")!.leftMicros, 44_876_712 - 30 * DAY, "from joining again: 30 and 14.876712, less 20 and 10 booked");
});

test("a balance within the first year still brings the rest of that year's thirty", () => {
  const { employee, leave, balance } = books("First year LLC");
  const ann = employee("Ann");
  leave(ann, "balance", "2025-07-15", "2025-07-15", 12);
  assert.deepEqual(["2025-07-31", "2025-12-31"].map((day) => balance(ann, day)!.leftMicros / DAY), [14, 30]);
});

test("without a joining date a balance goes on by the day; sick and other leave take nothing off it, an unpaid day is no service", () => {
  const { employee, leave, balance } = books("Undated LLC");
  const ann = employee("Ann", { joiningDate: null, annualLeaveDays: 22 });
  assert.equal(balance(ann, "2026-06-30"), undefined);
  leave(ann, "balance", "2026-06-30", "2026-06-30", 10);
  for (const [type, day] of [["sick", "2026-07-01"], ["unpaid", "2026-07-02"], ["other", "2026-07-03"]]) leave(ann, type, day, day, 1);
  // A year brings 22, less one day of it.
  assert.equal(balance(ann, "2027-06-30")!.leftMicros, 31_939_726);
});

test("taken until today, booked after it; leave from the day of the balance on comes off it", () => {
  const { employee, leave, balance } = books("Taken LLC");
  const ann = employee("Ann");
  leave(ann, "balance", "2026-03-31", "2026-03-31", 20);
  leave(ann, "annual", "2026-03-31", "2026-03-31", 1);
  leave(ann, "annual", "2026-04-01", "2026-04-05", 4.5);
  leave(ann, "annual", "2026-06-30", "2026-07-02", 3);
  leave(ann, "annual", "2026-07-10", "2026-07-11", 2);
  // 91 days earn 7.479452.
  assert.deepEqual(balance(ann, "2026-06-30"), { since: "2026-03-31", isSet: true, openingMicros: 20 * DAY, earnedMicros: 7_479_452, takenMicros: 8.5 * DAY, bookedMicros: 2 * DAY, paidOutMicros: 0, leftMicros: 16_979_452, later: [] });
});

test("nothing is earned after the last working day", () => {
  const { employee, leave, balance } = books("Leaving LLC");
  const ann = employee("Ann", { leavingDate: "2026-03-31" });
  leave(ann, "balance", "2025-12-31", "2025-12-31", 0);
  assert.deepEqual(["2026-01-31", "2026-03-31", "2026-12-31"].map((day) => balance(ann, day)!.leftMicros), [2_547_945, 7_397_260, 7_397_260]);
});

test("unknown when they joined over a year ago and nothing was entered; known in the first year, and with leave recorded from it on", () => {
  const { employee, leave, balance } = books("Unknown LLC");
  const [ann, old, future] = [employee("Ann"), employee("Old", { joiningDate: "2015-01-01" }), employee("Future", { joiningDate: "2026-09-01" })];
  assert.deepEqual(["2025-05-31", "2025-12-31"].map((day) => balance(ann, day)!.leftMicros), [0, 30 * DAY]);
  assert.deepEqual([balance(ann, "2026-01-01"), balance(old, "2026-06-30"), balance(future, "2026-06-30")!.leftMicros], [undefined, undefined, 0], "who is still to start has none yet");
  leave(old, "sick", "2026-05-01", "2026-05-02", 2);
  assert.equal(balance(old, "2026-06-30"), undefined);
  leave(ann, "annual", "2025-08-01", "2025-08-10", 10);
  assert.equal(balance(ann, "2026-06-30")!.leftMicros, 34_876_712);
});

test("the first leave recorded for someone who joined years ago does not make years of leave appear", () => {
  const { employee, leave, balance } = books("Years ago LLC");
  const old = employee("Old", { joiningDate: "2015-01-01" });
  leave(old, "annual", "2026-05-01", "2026-05-05", 5);
  assert.equal(balance(old, "2026-06-30"), undefined);
});

test("a balance of a day still to come counts at once, with the leave booked from that day on", () => {
  // As a business enters it at the end of the year: joined long ago, 30 days from 1 January, 16 days in February.
  const { b, employee, leave, balance } = books("Later balance LLC");
  const old = employee("Old", { joiningDate: "2015-01-17" });
  const id = leave(old, "balance", "2027-01-01", "2027-01-01", 30);
  leave(old, "annual", "2027-02-01", "2027-02-16", 16);
  assert.deepEqual(balance(old, "2026-12-29"), { since: "2027-01-01", isSet: true, openingMicros: 30 * DAY, earnedMicros: 0, takenMicros: 0, bookedMicros: 16 * DAY, paidOutMicros: 0, leftMicros: 14 * DAY, later: [] });
  // On the day itself nothing changes; from then on it is earned and taken as always (47 days until 17 February: 3.863014).
  assert.equal(balance(old, "2027-01-01")!.leftMicros, 14 * DAY);
  assert.deepEqual([balance(old, "2027-02-17")!.takenMicros, near(balance(old, "2027-02-17")!.leftMicros)], [16 * DAY, 17.86301]);
  // The settlement on a last working day has the same days, and none before the balance begins.
  assert.equal(getSettlement(b, u, old, "2027-02-17")!.leave.unusedDays, 18);
  assert.equal(getSettlement(b, u, old, "2026-12-29")!.leave.unusedDays, null);
  // Changed and deleted.
  leave(old, "balance", "2027-01-01", "2027-01-01", 10, id);
  assert.equal(balance(old, "2026-12-29")!.leftMicros, -6 * DAY);
  deleteLeave(b, u, id);
  assert.equal(balance(old, "2026-12-29"), undefined);
});

test("a last working day on the eve of a balance has its days, an earlier one says for when they are set", () => {
  const { b, sqlite, employee, leave, balance } = books("Eve LLC");
  const ann = employee("Ann", { joiningDate: "2015-01-17" });
  leave(ann, "balance", "2027-01-01", "2027-01-01", 30);
  leave(ann, "annual", "2027-02-01", "2027-02-16", 16);
  const settled = (lastDay: string) => { const { unusedDays, setLater } = getSettlement(b, u, ann, lastDay)!.leave; return [unusedDays, setLater && [setLater.day, setLater.micros / DAY]]; };
  assert.deepEqual(["2026-12-30", "2026-12-31", "2027-01-01"].map(settled), [[null, ["2027-01-01", 30]], [30, null], [30, null]]);
  const form = (lastDay: string, extra: object = {}) => newPayslipFormData(b, u, { employeeId: ann, period: lastDay.slice(0, 7), date: lastDay, final: true, ...extra }).form;
  assert.equal(form("2026-12-30").leaveMissing, "30 days of annual leave are set for 01 Jan 2027, after the last working day. No unused leave is in this payslip.");
  assert.deepEqual([form("2026-12-30", { unusedDays: 0 }).leaveMissing, form("2026-12-31").leaveMissing], [undefined, undefined]);
  // Paid out on the eve: nothing is left, on the tab and to another settlement that ends later.
  const { initial, openedAt } = form("2026-12-31");
  savePayslip(b, u, { employeeId: ann, period: "2026-12", date: "2026-12-31", leavingDate: "2026-12-31", openedAt, autoPost: true, lines: initial.lines.map((line) => ({ itemId: line.itemId, type: line.type, description: line.description, accountId: line.accountId, amountMinor: Math.round(Number(line.amount) * 100), quantityMicros: line.days ? Number(line.days) * DAY : null })) } as never);
  assert.equal(sqlite.prepare("SELECT quantity_micros FROM payslip_lines l INNER JOIN payslip_items i ON i.id = l.item_id AND i.kind = 'leave_salary'").pluck().get(), 30 * DAY);
  assert.equal(balance(ann, "2026-12-31")!.leftMicros, 0);
  assert.equal(getSettlement(b, u, ann, "2027-01-01")!.leave.unusedDays, 0);
  // Leave paid out on an ordinary payslip before the balance was set is in it already.
  const other = employee("Ben", { joiningDate: "2015-01-01" });
  const entries = [{ type: "balance", fromDate: "2027-01-01", daysMicros: 20 * DAY }];
  const paid = (isFinal: boolean) => leaveBalanceOf(getEmployee(b, u, other)!, entries, [{ date: "2026-12-31", micros: 5 * DAY, isFinal }], "2027-01-01")!.leftMicros / DAY;
  assert.deepEqual([paid(false), paid(true)], [20, 15]);
});

test("today's balance stays while a later one waits: no day is counted twice, none is lost", () => {
  const { employee, leave, balance } = books("Two balances LLC");
  const ann = employee("Ann", { joiningDate: "2015-01-01" });
  leave(ann, "balance", "2026-12-29", "2026-12-29", 12);
  leave(ann, "balance", "2027-01-01", "2027-01-01", 30);
  leave(ann, "balance", "2028-01-01", "2028-01-01", 25);
  leave(ann, "annual", "2026-12-30", "2027-01-04", 6);
  leave(ann, "annual", "2027-02-01", "2027-02-16", 16);
  leave(ann, "annual", "2028-03-01", "2028-03-02", 2);
  const now = balance(ann, "2026-12-29")!;
  // Two of the six days are in December.
  assert.deepEqual([now.since, now.bookedMicros, now.leftMicros], ["2026-12-29", 2 * DAY, 10 * DAY]);
  assert.deepEqual(now.later, [
    { since: "2027-01-01", openingMicros: 30 * DAY, bookedMicros: 20 * DAY, leftMicros: 10 * DAY }, { since: "2028-01-01", openingMicros: 25 * DAY, bookedMicros: 2 * DAY, leftMicros: 23 * DAY },
  ]);
  assert.deepEqual([balance(ann, "2027-01-01")!.takenMicros, balance(ann, "2027-01-01")!.bookedMicros, balance(ann, "2027-01-01")!.later.length], [4 * DAY, 16 * DAY, 1]);
});

test("leave over the last working day takes the days up to it; half a day at the start of a balance", () => {
  const { b, employee, leave, balance } = books("Over the day LLC");
  const ann = employee("Ann", { joiningDate: "2015-01-01" });
  leave(ann, "balance", "2026-03-01", "2026-03-01", 10);
  leave(ann, "annual", "2026-03-30", "2026-04-02", 4);
  recordLastWorkingDay(b, u, [ann], "2026-03-31");
  // 30 days earn 2.465753; two of the four days are before the end.
  assert.equal(near(balance(ann, "2026-12-31")!.leftMicros), 10.46575);
  assert.throws(() => leave(ann, "balance", "2026-04-01", "2026-04-01", 5), /The last working day of Ann is 31 Mar 2026\./);
  const ben = employee("Ben", { joiningDate: "2015-01-01" });
  leave(ben, "annual", "2026-05-30", "2026-06-02", 2.5);
  leave(ben, "balance", "2026-06-01", "2026-06-01", 8);
  assert.equal(balance(ben, "2026-06-01")!.leftMicros, 7.5 * DAY);
});

test("somebody employed again starts afresh: a balance and leave from before say nothing", () => {
  const { b, employee, leave, balance } = books("Employed again LLC");
  const ann = employee("Ann", { joiningDate: "2015-01-01" });
  leave(ann, "balance", "2025-06-01", "2025-06-01", 20);
  leave(ann, "annual", "2025-07-01", "2025-07-05", 5);
  saveEmployee(b, u, { ...getEmployee(b, u, ann)!, documents: [], joiningDate: "2026-02-01" } as never);
  assert.deepEqual([balance(ann, "2026-06-30")!.leftMicros, balance(ann, "2026-07-31")!.leftMicros, balance(ann, "2026-07-31")!.isSet], [0, 12 * DAY, false]);
  assert.throws(() => leave(ann, "balance", "2026-01-31", "2026-01-31", 5), /Ann joined on 01 Feb 2026\./);
});

test("the days left before a leave are asked with it, and leave a balance holds is named", () => {
  const { b, employee } = books("Asked LLC");
  const ann = employee("Ann", { joiningDate: "2015-01-01" });
  const read = () => { const { rows, employee: person, paidOut } = getEmployeeLeave(b, u, getEmployee(b, u, ann)!); return { rows, person, entries: [...rows].reverse(), paidOut }; };
  const save = (fromDate: string, toDate: string, days: number, leftBefore?: number) => saveLeave(b, u, { employeeId: ann, type: "annual", fromDate, toDate, daysMicros: days * DAY, leftBeforeMicros: leftBefore === undefined ? undefined : leftBefore * DAY });
  save("2026-04-28", "2026-05-02", 5);
  save("2026-03-01", "2026-03-03", 3);
  assert.equal(leaveBalanceOf(read().person, read().entries, [], "2026-04-01"), null);
  // Refused as a whole: no balance stays behind.
  assert.throws(() => save("2026-05-01", "2026-05-04", 4, 20), /already leave/);
  assert.equal(read().rows.length, 2);
  save("2026-05-03", "2026-05-06", 4, 20);
  const { rows, person, entries } = read();
  const balance = leaveBalanceOf(person, entries, [], "2026-04-01")!;
  assert.deepEqual([balance.since, balance.leftMicros], ["2026-05-03", 16 * DAY]);
  assert.deepEqual(rows.map((row) => heldInBalance(person, entries, balance, row)), [null, null, { day: "2026-05-03", micros: 5 * DAY }, { day: "2026-05-03", micros: 3 * DAY }]);
});

test("unpaid leave comes off the month it is in, over the end of a month on both sides, by half days too", () => {
  const { employee, leave, unpaid, row } = books("Unpaid LLC");
  const [ann, long] = [employee("Ann"), employee("Long")];
  leave(ann, "unpaid", "2026-01-30", "2026-02-03", 5);
  leave(ann, "unpaid", "2026-02-10", "2026-02-10", 0.5);
  leave(ann, "annual", "2026-02-11", "2026-02-12", 2);
  leave(ann, "sick", "2026-02-13", "2026-02-13", 1);
  assert.deepEqual([unpaid(JAN, ann), unpaid(FEB, ann), unpaid("2026-03", ann), row(FEB, ann).unpaidDaysMicros], [2, 3.5, 0, 3.5 * DAY]);
  leave(long, "unpaid", "2026-01-31", "2026-03-01", 30);
  assert.deepEqual([unpaid(JAN, long), row(FEB, long).netMinor, unpaid("2026-03", long)], [1, 0, 1]);
});

test("unpaid leave over the end of a month takes off the days entered, when those are fewer than the calendar days", () => {
  const { employee, leave, unpaid } = books("Fewer days LLC");
  const ann = employee("Ann");
  leave(ann, "unpaid", "2026-01-30", "2026-02-03", 4.5);
  assert.equal(unpaid(JAN, ann) + unpaid(FEB, ann), 4.5);
});

test("leave can't overlap other leave, may touch it, and is moved or deleted with its pay", () => {
  const { b, employee, leave, unpaid } = books("Overlaps LLC");
  const [ann, ben] = [employee("Ann"), employee("Ben")];
  const id = leave(ann, "unpaid", "2026-01-10", "2026-01-12", 3);
  for (const [type, from, to] of [["annual", "2026-01-12", "2026-01-14"], ["sick", "2026-01-01", "2026-01-10"], ["unpaid", "2026-01-11", "2026-01-11"], ["other", "2026-01-01", "2026-01-31"]]) assert.throws(() => leave(ann, type, from, to, 1), /already leave from 10 Jan 2026 to 12 Jan 2026/);
  leave(ann, "unpaid", "2026-01-13", "2026-01-13", 1);
  leave(ann, "balance", "2026-01-11", "2026-01-11", 5);
  leave(ben, "unpaid", "2026-01-10", "2026-01-12", 3);
  assert.equal(unpaid(JAN, ann), 4);
  assert.throws(() => leave(ann, "unpaid", "2026-01-12", "2026-01-13", 2, id), /already leave from 13 Jan 2026/);
  leave(ann, "unpaid", "2026-02-10", "2026-02-11", 2, id);
  assert.deepEqual([unpaid(JAN, ann), unpaid(FEB, ann), unpaid(JAN, ben)], [1, 2, 3]);
  leave(ann, "annual", "2026-02-10", "2026-02-11", 2, id);
  assert.equal(unpaid(FEB, ann), 0, "now paid");
  deleteLeave(b, u, id);
  assert.throws(() => deleteLeave(b, u, id), /no longer exists/);
  assert.equal(getEmployeeLeave(b, u, getEmployee(b, u, ann)!).rows.length, 2);
});

test("days typed for the month win over those recorded; typing the recorded number goes back to following the leave", () => {
  const { b, employee, leave, unpaid, type } = books("Typed days LLC");
  const ann = employee("Ann");
  const id = leave(ann, "unpaid", "2026-01-10", "2026-01-12", 3);
  type(JAN, ann, 1);
  leave(ann, "unpaid", "2026-01-10", "2026-01-14", 5, id);
  assert.equal(unpaid(JAN, ann), 1);
  type(JAN, ann, 0);
  assert.equal(unpaid(JAN, ann), 0, "came to work after all");
  type(JAN, ann, 5);
  leave(ann, "unpaid", "2026-01-10", "2026-01-13", 4, id);
  assert.equal(unpaid(JAN, ann), 4);
  deleteLeave(b, u, id);
  assert.equal(unpaid(JAN, ann), 0);
});

test("unpaid leave recorded for a month already posted comes off the next payslip, until its own is made again", () => {
  const { b, employee, leave, unpaid, post } = books("Posted LLC");
  const ann = employee("Ann");
  const payslip = post(JAN, ann);
  leave(ann, "unpaid", "2026-01-30", "2026-02-01", 3);
  assert.deepEqual([unpaid(JAN, ann), unpaid(FEB, ann)], [0, 3]);
  voidPayslip(b, u, payslip);
  assert.deepEqual([unpaid(JAN, ann), unpaid(FEB, ann)], [2, 1]);
});

test("a settlement starts with the unpaid days on payslips and the annual leave left on the last day", () => {
  const { b, employee, leave, post } = books("Settlements LLC");
  const start = (id: string) => getSettlement(b, u, id)!.leave;
  const ann = employee("Ann", { leavingDate: "2026-03-31" });
  assert.deepEqual(start(ann), { unpaidDays: null, unusedDays: null, setLater: null }, "nothing is known");
  leave(ann, "unpaid", "2026-02-05", "2026-02-07", 3);
  assert.equal(start(ann).unpaidDays, 3, "recorded, and its payslip still to be posted");
  post(FEB, ann);
  leave(ann, "balance", "2026-01-31", "2026-01-31", 10);
  leave(ann, "annual", "2026-02-10", "2026-02-11", 2);
  // 10 and 4.602740 for 59 days less the 3 unpaid, less 2: 12.602740, to the half day.
  assert.deepEqual(start(ann), { unpaidDays: 3, unusedDays: 12.5, setLater: null });
  leave(ann, "balance", "2026-03-31", "2026-03-31", -4);
  assert.equal(start(ann).unusedDays, 0, "leave taken too much is not paid out");
});

test("annual leave booked for after the last working day is not taken off what is paid out", () => {
  const { b, employee, leave } = books("Booked LLC");
  const ann = employee("Ann");
  leave(ann, "balance", "2026-03-31", "2026-03-31", 10);
  const booked = leave(ann, "annual", "2026-04-10", "2026-04-14", 5);
  // She leaves before it.
  recordLastWorkingDay(b, u, [ann], "2026-03-31");
  assert.throws(() => leave(ann, "annual", "2026-03-30", "2026-04-02", 4), /The last working day of Ann is 31 Mar 2026\./);
  assert.throws(() => leave(ann, "annual", "2026-04-10", "2026-04-13", 4, booked), /last working day/, "nor moved to other days after it");
  leave(ann, "other", "2026-04-10", "2026-04-14", 4, booked);
  leave(ann, "annual", "2026-04-10", "2026-04-14", 5, booked);
  assert.equal(getSettlement(b, u, ann)!.leave.unusedDays, 10);
});

test("annual leave does not grow in unpaid leave", () => {
  const { employee, leave, balance } = books("No service LLC");
  // Joined long ago, 20 days on 1 December, away unpaid from the 1st to the 20th: 11 of the 30 days until the 31st count, less the 1st itself.
  const ann = employee("Ann", { joiningDate: "2020-01-01" });
  leave(ann, "balance", "2026-12-01", "2026-12-01", 20);
  leave(ann, "unpaid", "2026-12-02", "2026-12-20", 19);
  assert.equal(near(balance(ann, "2026-12-31")!.earnedMicros), near(Math.round((11 * 30 * DAY) / 365)));
  assert.equal(near(balance(ann, "2026-12-20")!.earnedMicros), 0);
  // The first year: half a year is over 20 days later.
  const ben = employee("Ben", { joiningDate: "2026-01-01" });
  leave(ben, "unpaid", "2026-03-01", "2026-03-20", 20);
  assert.deepEqual(["2026-06-30", "2026-07-19", "2026-07-20"].map((day) => balance(ben, day)!.leftMicros), [0, 0, 12 * DAY]);
  // Half days count once they make a whole one, and no day takes anything away.
  const cid = employee("Cid", { joiningDate: null });
  leave(cid, "balance", "2026-01-01", "2026-01-01", 5);
  for (const day of ["2026-02-01", "2026-02-10"]) leave(cid, "unpaid", day, day, 0.5);
  let before = 0;
  for (let index = 0; index < 60; index += 1) {
    const now = balance(cid, addDaysIso("2026-01-01", index))!.leftMicros;
    assert.ok(now >= before, String(index));
    before = now;
  }
  assert.equal(balance(cid, "2027-01-02")!.leftMicros, 35 * DAY, "366 days less one");
});

test("sick days of a calendar year with their split by law, and maternity leave beyond 45 days", () => {
  const entry = (type: string, fromDate: string, toDate: string, days?: number) => ({ type, fromDate, toDate, daysMicros: (days ?? (Date.parse(toDate) - Date.parse(fromDate)) / 86_400_000 + 1) * DAY });
  const long = [entry("sick", "2026-11-01", "2026-12-29")];
  assert.deepEqual(leaveNotes(long, "2026"), ["Sick days in 2026: 59. By law 15 at full pay, 30 at half pay, 14 unpaid."]);
  assert.deepEqual([monthLeaveNote(long, "2026-10"), monthLeaveNote(long, "2026-11"), monthLeaveNote(long, "2026-12")], [null, "Sick days in 2026: 30. By law 15 at full pay, 15 at half pay.", "Sick days in 2026: 59. By law 15 at full pay, 30 at half pay, 14 unpaid."]);
  assert.deepEqual(leaveNotes([entry("sick", "2026-05-04", "2026-05-05", 1.5)], "2026"), ["Sick days in 2026: 1.5. By law 1.5 at full pay."]);
  // Exactly fifteen are all at full pay; a month without sick leave says nothing.
  const some = [entry("sick", "2026-01-01", "2026-01-15"), entry("sick", "2026-03-10", "2026-03-10")];
  assert.deepEqual(["2026-01", "2026-02", "2026-03", "2026-04"].map((period) => monthLeaveNote(some, period)), [null, null, "Sick days in 2026: 16. By law 15 at full pay, 1 at half pay.", null]);
  // Over the end of the year each year counts its own days.
  const over = [entry("sick", "2026-12-20", "2027-01-20")];
  assert.deepEqual([leaveNotes(over, "2026")[0], leaveNotes(over, "2027")[0], monthLeaveNote(over, "2026-12")], ["Sick days in 2026: 12. By law 12 at full pay.", "Sick days in 2027: 20. By law 15 at full pay, 5 at half pay.", null]);
  assert.equal(monthLeaveNote(over, "2027-01"), "Sick days in 2027: 20. By law 15 at full pay, 5 at half pay.");
  // 60 days from 1 November: the last 15 begin on 16 December.
  const child = [entry("maternity", "2026-11-01", "2026-12-30")];
  assert.deepEqual([leaveNotes(child, "2026")[0], monthLeaveNote(child, "2026-11"), monthLeaveNote(child, "2026-12"), monthLeaveNote(child, "2027-01")], ["Maternity leave: 60 days. By law 45 at full pay, 15 at half pay.", null, "Maternity leave: 60 days. By law 45 at full pay, 15 at half pay.", null]);
  assert.deepEqual(leaveNotes([entry("maternity", "2026-11-01", "2026-12-15"), entry("annual", "2026-01-01", "2026-03-01")], "2026"), []);
});

test("long sick leave is said in the month and on the payslip, and nothing is taken off", () => {
  const { b, employee, leave, row, post } = books("Long sick LLC");
  const ann = employee("Ann", { payMethod: "bank" });
  leave(ann, "sick", "2026-01-10", "2026-02-10", 32);
  for (const [type, day] of [["maternity", "2026-03-01"], ["parental", "2026-03-02"], ["bereavement", "2026-03-03"], ["study", "2026-03-04"]]) leave(ann, type, day, day, 1);
  assert.deepEqual([row(JAN, ann).netMinor, row(JAN, ann).note], [900_000, "Sick days in 2026: 22. By law 15 at full pay, 7 at half pay."]);
  assert.deepEqual([row(FEB, ann).netMinor, row("2026-03", ann).netMinor, row("2026-03", ann).note], [900_000, 900_000, null]);
  assert.equal(getPayslipDefaults(b, u, ann, FEB).leaveNote, "Sick days in 2026: 32. By law 15 at full pay, 17 at half pay.");
  post(JAN, ann);
  assert.equal(row(JAN, ann).note, null, "posted: nothing to look at any more");
});

test("unpaid days typed on a payslip are listed with its number, less those recorded", () => {
  const { b, employee, leave, type, post } = books("Typed list LLC");
  const ann = employee("Ann");
  const typed = () => getEmployeeLeave(b, u, getEmployee(b, u, ann)!).typed.map(({ number, period, daysMicros }) => [number, period, daysMicros / DAY]);
  leave(ann, "unpaid", "2026-01-10", "2026-01-11", 2);
  post(JAN, ann);
  assert.deepEqual(typed(), []);
  type(FEB, ann, 3);
  const february = post(FEB, ann);
  assert.deepEqual(typed(), [["PS-0002", FEB, 3]]);
  // One of them gets its date later.
  leave(ann, "unpaid", "2026-02-03", "2026-02-03", 1);
  assert.deepEqual(typed(), [["PS-0002", FEB, 2]]);
  voidPayslip(b, u, february);
  assert.deepEqual(typed(), []);
});

test("days that can't be are refused, and so is one employee's leave under another's name", () => {
  const { b, employee, leave } = books("Refused LLC");
  const [ann, ben] = [employee("Ann"), employee("Ben")];
  for (const [from, to, days, message] of [
    ["2026-01-10", "2026-01-09", 1, /last day is before the first/], ["2026-01-10", "2026-01-12", 3.5, /up to 3 days/], ["2026-01-10", "2026-01-10", 2, /up to 1 day"/], ["2026-01-10", "2026-01-10", 0, /at least half a day/], ["2026-01-10", "2026-01-10", -1, /at least half a day/], ["2024-12-30", "2025-01-02", 4, /Ann joined on 01 Jan 2025\./], ["2026-02-30", "2026-03-01", 1, /Enter a date/],
  ] as const) assert.throws(() => leave(ann, "annual", from, to, days), message);
  assert.throws(() => leave("nobody", "annual", "2026-01-10", "2026-01-10", 1), /Employee not found/);
  const id = leave(ann, "annual", "2026-01-10", "2026-01-12", 3);
  assert.throws(() => leave(ben, "annual", "2026-01-10", "2026-01-12", 3, id), /This leave no longer exists/);
  assert.deepEqual([ann, ben].map((who) => getEmployeeLeave(b, u, getEmployee(b, u, who)!).rows.map((row) => row.id)), [[id], []]);
});

test("leave is seen with the right to view, recorded with create, changed and deleted with edit, and logged", async () => {
  const { b, sqlite, employee } = books("Rights LLC");
  const ann = employee("Ann");
  const user = async (name: string, ...payroll: string[]) => (await createAndAddBusinessUser(b, u, { name, email: `${name}@leave.test`, password: "password123", role: "standard", capabilities: { payroll } } as never)).userId;
  const [viewer, creator, editor, outsider] = [await user("viewer", "view"), await user("creator", "view", "create"), await user("editor", "view", "edit"), await user("outsider")];
  const input = { employeeId: ann, type: "annual" as const, fromDate: "2026-01-10", toDate: "2026-01-12", daysMicros: 3 * DAY };
  const denied = /PERMISSION_DENIED/;
  for (const who of [viewer, editor]) assert.throws(() => saveLeave(b, who, input), denied);
  const id = saveLeave(b, creator, input);
  for (const who of [viewer, creator]) for (const change of [() => saveLeave(b, who, { ...input, id }), () => deleteLeave(b, who, id)]) assert.throws(change, denied);
  assert.equal(getEmployeeLeave(b, viewer, getEmployee(b, viewer, ann)!).rows.length, 1);
  assert.throws(() => getEmployeeLeave(b, outsider, getEmployee(b, u, ann)!), denied);
  saveLeave(b, editor, { ...input, id, toDate: "2026-01-10", daysMicros: DAY });
  deleteLeave(b, editor, id);
  assert.deepEqual(sqlite.prepare("SELECT summary FROM activity_logs WHERE summary LIKE '%annual leave%' ORDER BY rowid").pluck().all(), [
    'Recorded annual leave (3 days) from 10 Jan 2026 for "Ann"', 'Changed annual leave (1 day) from 10 Jan 2026 for "Ann"', 'Deleted annual leave (1 day) from 10 Jan 2026 for "Ann"',
  ]);
});
