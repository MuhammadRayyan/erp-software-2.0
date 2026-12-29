import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";

// A month of payslips: worked out while nothing is made, typed into, posted all
// or none, and paid. Expected amounts are worked out by hand.

Object.assign(process.env, { ERP_DATA_DIR: mkdtempSync(path.join(tmpdir(), "modern-erp-payroll-month-")), BETTER_AUTH_SECRET: "payroll-month-secret", NODE_ENV: "test" });

const { seedDemoData } = await import("../../src/core/db/seed");
const { createBusiness } = await import("../../src/core/businesses/business-service");
const { getBusinessDb } = await import("../../src/core/db/business");
const { reconcileBusinessDatabase } = await import("../../src/core/db/reconciliation");
const { createAndAddBusinessUser } = await import("../../src/core/permissions/membership-service");
const { saveBankAccount } = await import("../../src/modules/banking/bank-account-service");
const { setFinancialLockDate } = await import("../../src/modules/accounting/services/financial-lock-service");
const { switchOff } = await import("../support/deactivate");
const { saveEmployee } = await import("../../src/modules/payroll/services/employee-service");
const { getPayslipWithLines, savePayslip, voidPayslip } = await import("../../src/modules/payroll/services/payslip-service");
const { setPayslipItemsActive } = await import("../../src/modules/payroll/services/payslip-item-service");
const { recordAdvanceRepayment, saveAdvance, voidAdvance } = await import("../../src/modules/payroll/services/advance-service");
const { saveLeave } = await import("../../src/modules/payroll/services/leave-service");
const { lastPaidFrom, listUnpaidPayslips, paySalaries, saveSalaryPayment, voidSalaryPayment } = await import("../../src/modules/payroll/services/salary-payment-service");
const { getMonthPay, getPayrollMonth, saveEntries, savePayrollMonth, workingPeriod } = await import("../../src/modules/payroll/services/payroll-month-service");
const { saveSalary } = await import("../../src/modules/payroll/services/salary-service");
const { postGratuityAccrual } = await import("../../src/modules/payroll/services/gratuity-accrual-service");
const { periodEnd } = await import("../../src/modules/payroll/payroll-periods");

const { admin } = await seedDemoData();
const u = admin.id;
const BASIC = "item-basic-salary", HOUSING = "item-housing-allowance", OVERTIME = "item-overtime-pay", BONUS = "item-bonus-commission", UNPAID = "item-unpaid-leave", OTHER = "item-other-deduction";
const JAN = "2026-01", FEB = "2026-02", MAR = "2026-03", DAY = 1_000_000;
const PAYABLE = "acct-payroll-payable-2200", PROVISION = "acct-eosb-provision-2250";

/** Each test has books of its own. */
function books(name: string) {
  const b = createBusiness({ name, country: "United Arab Emirates", currency: "AED", financialYearStartMonth: 1 }, u).id;
  const { sqlite } = getBusinessDb(b, u);
  const bank = (who = "Bank") => saveBankAccount(b, u, { name: who, currencyCode: "AED" } as never) as string;
  const count = (table: string) => sqlite.prepare(`SELECT COUNT(*) FROM ${table}`).pluck().get() as number;
  const account = (id: string) => sqlite.prepare("SELECT COALESCE(SUM(l.credit_minor - l.debit_minor), 0) FROM journal_lines l INNER JOIN journal_entries e ON e.id = l.journal_entry_id WHERE l.account_id = ?").pluck().get(id) as number;
  const employee = (who: string, basic = 1_000_000, extra: object = {}) => saveEmployee(b, u, { name: who, joiningDate: "2024-01-01", payItems: [{ itemId: BASIC, amountMinor: basic }], ...extra } as never);
  const advance = (employeeId: string, amountMinor: number, extra: object = {}) => saveAdvance(b, u, { employeeId, date: "2025-12-15", amountMinor, deductFrom: JAN, ...extra } as never, "post");
  const row = (period: string, id: string) => getPayrollMonth(b, u, period).rows.find((entry) => entry.employeeId === id)!;
  const type = (period: string, employeeId: string, entry: object) => saveEntries(b, u, { period, rows: [{ employeeId, ...entry }] } as never);
  const amounts = (...typed: [string, number, string?][]) => ({ items: Object.fromEntries(typed.map(([id, amountMinor, note]) => [id, { amountMinor, note }])) });
  /** Posts what the month shows for these people. */
  const post = (period: string, ids: string[], extra: object = {}) => savePayrollMonth(b, u, { period, date: periodEnd(period), rows: ids.map((employeeId) => ({ employeeId, netMinor: row(period, employeeId).netMinor })), ...extra });
  const lines = (payslipId: string) => getPayslipWithLines(b, u, payslipId)!.lines.map((line) => [line.description, line.type === "earnings" ? line.amountMinor : -line.amountMinor]);
  const line = (itemId: string, amountMinor: number) => ({ itemId, type: "earnings", description: itemId, accountId: sqlite.prepare("SELECT account_id FROM payslip_items WHERE id = ?").pluck().get(itemId) as string, amountMinor });
  const payslip = (employeeId: string, period: string, date: string, given: object[], autoPost = false) => savePayslip(b, u, { employeeId, period, date, lines: given, autoPost } as never);
  const extras = (period: string) => getPayrollMonth(b, u, period).rows.filter((entry) => entry.isExtra).length;
  const clean = () => assert.ok(Object.values(reconcileBusinessDatabase(sqlite)).every((found) => found === 0), JSON.stringify(reconcileBusinessDatabase(sqlite)));
  return { b, sqlite, bank, count, account, employee, advance, row, type, amounts, post, lines, line, payslip, extras, clean };
}

test("what is typed is in the pay, and its note on the payslip, exactly as the month showed it", () => {
  const { b, employee, type, amounts, row, post, lines, account, clean } = books("Typed LLC");
  const ann = employee("Ann", 900_000);
  // 900.00 a month is 30.00 a day.
  type(JAN, ann, { ...amounts([OVERTIME, 45_000, "Eid"], [BONUS, 80_000], [OTHER, 12_345, "Uniform"]), unpaidDaysMicros: 1.5 * DAY });
  const { salaryMinor, additionsMinor, deductionsMinor, netMinor, unpaidDaysMicros, items } = row(JAN, ann);
  assert.deepEqual([salaryMinor, additionsMinor, deductionsMinor, netMinor, unpaidDaysMicros], [900_000, 125_000, 57_345, 967_655, 1.5 * DAY]);
  assert.deepEqual([items[OVERTIME], items[BONUS], items[UNPAID], items[OTHER]], [45_000, 80_000, 45_000, 12_345]);
  assert.deepEqual(getMonthPay(b, u, ann, JAN).boxes.filter((box) => box.note).map((box) => [box.id, box.amountMinor, box.note]), [[OVERTIME, 45_000, "Eid"], [OTHER, 12_345, "Uniform"]]);
  const [id] = post(JAN, [ann]).payslipIds;
  assert.deepEqual(new Set(lines(id).map((entry) => entry.join())), new Set(["Basic Salary,900000", "Overtime Pay: Eid,45000", "Bonus / Commission,80000", "Unpaid Leave / Absence (1.5 days),-45000", "Other Deduction: Uniform,-12345"]));
  assert.deepEqual([row(JAN, ann).status, row(JAN, ann).netMinor, account(PAYABLE)], ["unpaid", 967_655, 967_655]);
  clean();
});

test("an amount the app works out by itself is not kept, so it goes on following the salary, the leave and the advance", () => {
  const { b, count, employee, advance, type, amounts, row } = books("Followed LLC");
  const items = (housing: number) => [{ itemId: BASIC, amountMinor: 900_000 }, { itemId: HOUSING, amountMinor: housing }];
  const ann = employee("Ann", 0, { payItems: items(300_000) });
  const loan = advance(ann, 500_000, { monthlyDeductionMinor: 100_000 });
  const leave = { employeeId: ann, type: "unpaid" as const, fromDate: "2026-01-05", toDate: "2026-01-07" };
  const leaveId = saveLeave(b, u, { ...leave, daysMicros: 3 * DAY });
  type(JAN, ann, { ...amounts([HOUSING, 300_000], [BONUS, 0]), unpaidDaysMicros: 3 * DAY, advances: { [loan]: 100_000 } });
  assert.equal(count("payroll_entries"), 0);
  saveSalary(b, u, { employeeId: ann, fromPeriod: JAN, items: items(600_000) });
  saveLeave(b, u, { ...leave, id: leaveId, toDate: "2026-01-06", daysMicros: 2 * DAY });
  assert.equal(row(JAN, ann).netMinor, 1_500_000 - 100_000 - 100_000, "2 days of 500.00, and the advance");
  type(JAN, ann, amounts([HOUSING, 600_000, "New flat"]));
  assert.equal(count("payroll_entries"), 1, "a note is worth keeping");
});

test("clearing a typed amount leaves nothing of it, and another month is never touched", () => {
  const { count, employee, type, amounts, row } = books("Cleared LLC");
  const ann = employee("Ann");
  type(JAN, ann, { ...amounts([BONUS, 50_000, "Sale"], [OVERTIME, 20_000]), unpaidDaysMicros: 3 * DAY });
  type(FEB, ann, amounts([BONUS, 70_000]));
  type(JAN, ann, amounts([OVERTIME, 25_000]));
  assert.equal(row(JAN, ann).netMinor, 1_000_000 + 50_000 + 25_000 - 100_000, "only what is named changes");
  type(JAN, ann, { ...amounts([BONUS, 0, "Sale"], [OVERTIME, 0]), unpaidDaysMicros: 0 });
  assert.deepEqual([row(JAN, ann).netMinor, row(FEB, ann).netMinor, count("payroll_entries")], [1_000_000, 1_070_000, 1]);
});

test("an advance: none this month and the normal amount the next, another amount, never more than is left", () => {
  const { employee, advance, type, row, post, clean } = books("Advances LLC");
  const ann = employee("Ann");
  const loan = advance(ann, 300_000, { monthlyDeductionMinor: 100_000 });
  type(JAN, ann, { advances: { [loan]: 0 } });
  assert.deepEqual([row(JAN, ann).advancesMinor, row(FEB, ann).advancesMinor], [0, 100_000]);
  post(JAN, [ann]);
  assert.throws(() => type(FEB, ann, { advances: { [loan]: 300_001 } }), /has less left than that/);
  type(FEB, ann, { advances: { [loan]: 250_000 } });
  assert.equal(row(FEB, ann).netMinor, 750_000);
  post(FEB, [ann]);
  assert.equal(row(MAR, ann).advancesMinor, 50_000, "the rest");
  post(MAR, [ann]);
  assert.equal(row("2026-04", ann).advancesMinor, 0);
  assert.throws(() => type("2026-04", ann, { advances: { [loan]: 1 } }), /nothing left to deduct/);
  clean();
});

test("by itself the app keeps advances within half of the pay, and makes room for unpaid days and for what is typed", () => {
  const { employee, advance, type, row } = books("Half LLC");
  const [ann, two] = [employee("Ann"), employee("Two")];
  const loan = advance(ann, 900_000);
  assert.equal(row(JAN, ann).advancesMinor, 500_000);
  type(JAN, ann, { unpaidDaysMicros: 15 * DAY });
  assert.deepEqual([row(JAN, ann).advancesMinor, row(JAN, ann).netMinor], [250_000, 250_000], "half of the 5,000.00 earned");
  type(JAN, ann, { advances: { [loan]: 400_000 } });
  assert.deepEqual([row(JAN, ann).advancesMinor, row(JAN, ann).netMinor], [400_000, 100_000]);
  assert.match(row(JAN, ann).note!, /more than half of the pay/);
  const [older, newer] = [advance(two, 300_000), advance(two, 400_000, { date: "2025-12-20" })];
  assert.equal(row(JAN, two).advancesMinor, 500_000);
  type(JAN, two, { advances: { [newer]: 400_000 } });
  assert.equal(row(JAN, two).advancesMinor, 500_000, "400,000 typed, and 100,000 of the other");
  type(JAN, two, { advances: { [newer]: 0 } });
  assert.equal(row(JAN, two).advancesMinor, 300_000);
  type(JAN, two, { advances: { [older]: 0 } });
  assert.equal(row(JAN, two).advancesMinor, 0);
});

test("a raise, a new advance, a repayment and a voided advance after typing are all in the pay", () => {
  const { b, bank, employee, advance, type, amounts, row } = books("Later LLC");
  const ann = employee("Ann");
  type(JAN, ann, { ...amounts([BONUS, 50_000]), unpaidDaysMicros: 3 * DAY });
  saveSalary(b, u, { employeeId: ann, fromPeriod: JAN, items: [{ itemId: BASIC, amountMinor: 1_200_000 }] });
  const loan = advance(ann, 200_000, { date: "2026-01-20" });
  assert.equal(row(JAN, ann).netMinor, 1_200_000 + 50_000 - 120_000 - 200_000);
  type(JAN, ann, { advances: { [loan]: 150_000 } });
  recordAdvanceRepayment(b, u, loan, { date: "2026-01-25", amountMinor: 140_000, bankAccountId: bank() });
  assert.equal(row(JAN, ann).advancesMinor, 60_000, "150,000 typed, 60,000 left");
  const other = advance(ann, 80_000, { date: "2026-01-26" });
  type(JAN, ann, { advances: { [other]: 70_000 } });
  voidAdvance(b, u, other);
  assert.equal(row(JAN, ann).advancesMinor, 60_000);
});

test("a bonus on its own payslip is not paid a second time with the salary", () => {
  const { b, employee, type, amounts, row, line, payslip, post, lines, extras } = books("Apart LLC");
  const ann = employee("Ann");
  type(JAN, ann, amounts([BONUS, 50_000], [OVERTIME, 20_000]));
  payslip(ann, JAN, "2026-01-10", [line(BONUS, 50_000)], true);
  assert.deepEqual([row(JAN, ann).status, extras(JAN), row(JAN, ann).netMinor], ["not_made", 1, 1_020_000]);
  assert.ok(!getMonthPay(b, u, ann, JAN).boxes.some((box) => box.id === BONUS));
  assert.deepEqual(lines(post(JAN, [ann]).payslipIds[0]), [["Basic Salary", 1_000_000], ["Overtime Pay", 20_000]]);
  assert.equal(row(FEB, ann).lastNetMinor, 1_070_000, "both count as last month's pay");
});

test("a bonus typed beside one paid apart is paid or refused, never dropped without a word", () => {
  const { employee, type, amounts, row, line, payslip } = books("Second bonus LLC");
  const ann = employee("Ann");
  payslip(ann, JAN, "2026-01-10", [line(BONUS, 50_000)], true);
  let refused = false;
  try { type(JAN, ann, amounts([BONUS, 30_000])); } catch { refused = true; }
  assert.ok(refused || row(JAN, ann).additionsMinor === 30_000);
});

test("a draft made by hand is what the month shows, says what it misses, and is what gets posted", () => {
  const { b, count, employee, advance, type, amounts, row, line, payslip, post } = books("By hand LLC");
  const ann = employee("Ann");
  const draft = payslip(ann, JAN, "2026-01-20", [line(BASIC, 1_000_000), line(BONUS, 30_000)]);
  assert.deepEqual([row(JAN, ann).status, row(JAN, ann).netMinor, row(JAN, ann).note], ["draft", 1_030_000, null]);
  assert.throws(() => type(JAN, ann, amounts([OVERTIME, 1])), /already has a draft payslip for January 2026/);
  assert.deepEqual(getMonthPay(b, u, ann, JAN).boxes, []);
  saveSalary(b, u, { employeeId: ann, fromPeriod: JAN, items: [{ itemId: BASIC, amountMinor: 1_200_000 }] });
  advance(ann, 40_000);
  saveLeave(b, u, { employeeId: ann, type: "unpaid", fromDate: "2026-01-05", toDate: "2026-01-05", daysMicros: DAY });
  assert.match(row(JAN, ann).note!, /^This draft was made before these changes: Basic Salary, Unpaid Leave \/ Absence \(1 day\), Advance \S+\.$/);
  const result = post(JAN, [ann]);
  assert.deepEqual([result, count("payslips")], [{ made: 0, posted: 1, payslipIds: [draft] }, 1]);
  const { payslip: posted } = getPayslipWithLines(b, u, draft)!;
  assert.deepEqual([posted.date, posted.netAmountMinor, posted.documentStatus, row(JAN, ann).note], ["2026-01-20", 1_030_000, "posted", null], "its own date and amounts");
});

test("payslips can be made as drafts first, and are posted once", () => {
  const { count, account, employee, post, row } = books("Drafts LLC");
  const ann = employee("Ann");
  assert.deepEqual([post(JAN, [ann], { post: false }).made, row(JAN, ann).status, count("journal_entries")], [1, "draft", 0]);
  assert.deepEqual([post(JAN, [ann], { post: false }), count("payslips")], [{ made: 0, posted: 0, payslipIds: [] }, 1]);
  assert.equal(post(JAN, [ann]).posted, 1);
  assert.throws(() => post(JAN, [ann]), /already has a posted payslip/);
  assert.deepEqual([count("payslips"), account(PAYABLE)], [1, 1_000_000]);
});

test("a month worked in part is paid by its days, and half a day away is rounded to the fil", () => {
  const { b, employee, type, row, post } = books("Part months LLC");
  const [joined, left, both, odd] = [employee("Joined", 1_000_000, { joiningDate: "2026-01-17" }), employee("Left", 1_000_000, { leavingDate: "2026-01-10" }), employee("Both", 1_000_000, { joiningDate: "2026-01-31", leavingDate: "2026-01-31" }), employee("Odd", 333_333)];
  const seen = (id: string) => [row(JAN, id).days, row(JAN, id).netMinor];
  assert.deepEqual([joined, left, both, odd].map(seen), [["15 of 31 days", 483_871], ["10 of 31 days", 322_581], ["1 of 31 days", 32_258], [null, 333_333]]);
  assert.match(row(JAN, left).note!, /^Last working day 10 Jan 2026\./);
  type(JAN, odd, { unpaidDaysMicros: DAY / 2 });
  type(JAN, joined, { unpaidDaysMicros: 15 * DAY });
  assert.deepEqual([row(JAN, odd).netMinor, row(JAN, joined).netMinor], [333_333 - 5_556, 0]);
  assert.equal(post(JAN, [joined, left, both, odd]).posted, 4);
  assert.deepEqual([getPayrollMonth(b, u, "2025-12").rows.length, getPayrollMonth(b, u, FEB).rows.map((entry) => entry.employeeId)], [2, [joined, odd]]);
  assert.throws(() => getMonthPay(b, u, left, FEB), /not paid in this month/);
  assert.throws(() => type(FEB, left, { unpaidDaysMicros: DAY }), /not paid in this month/);
});

test("someone switched off without a leaving date is not in the month, unless it already holds their salary", () => {
  const { b, employee, row, post } = books("Inactive LLC");
  const [paid, unpaid] = [employee("Paid"), employee("Unpaid")];
  post(JAN, [paid]);
  const { netMinor } = row(JAN, unpaid);
  switchOff(getBusinessDb(b, u).sqlite, [paid, unpaid]);
  assert.deepEqual(getPayrollMonth(b, u, JAN).rows.map((entry) => [entry.employeeId, entry.status]), [[paid, "unpaid"]]);
  assert.deepEqual(getPayrollMonth(b, u, FEB).rows, []);
  assert.throws(() => savePayrollMonth(b, u, { period: JAN, date: "2026-01-31", rows: [{ employeeId: unpaid, netMinor }] }), /not paid in this month any more/);
});

test("without a salary there is nothing to post, until a commission is typed for the month", () => {
  const { count, employee, type, amounts, row, post, extras } = books("Commission LLC");
  const sam = employee("Sam", 0);
  assert.equal(row(JAN, sam).status, "no_salary");
  assert.throws(() => post(JAN, [sam]), /Sam has no salary/);
  type(JAN, sam, amounts([BONUS, 250_000, "3 sales"]));
  assert.deepEqual([row(JAN, sam).status, row(JAN, sam).netMinor], ["not_made", 250_000]);
  post(JAN, [sam]);
  assert.deepEqual([row(JAN, sam).status, extras(JAN), row(FEB, sam).status, count("payslips")], ["unpaid", 0, "no_salary", 1]);
});

test("deductions above the pay are shown and refused on posting; exactly the pay is posted and owes nothing", () => {
  const { account, count, employee, type, amounts, row, post, clean } = books("Too much LLC");
  const ann = employee("Ann");
  type(JAN, ann, amounts([OTHER, 1_000_001]));
  assert.deepEqual([row(JAN, ann).netMinor, row(JAN, ann).note], [-1, "The deductions are more than the pay."]);
  assert.throws(() => post(JAN, [ann]), /The deductions of Ann are more than the pay/);
  assert.equal(count("payslips"), 0);
  type(JAN, ann, amounts([OTHER, 1_000_000]));
  post(JAN, [ann]);
  assert.deepEqual([row(JAN, ann).status, row(JAN, ann).toPayMinor, account(PAYABLE)], ["paid", 0, 0]);
  clean();
});

test("pay that changed since the page was opened is refused, and nobody of the list is posted", () => {
  const { b, count, employee, type, amounts, row, post } = books("Changed LLC");
  const [ann, ben] = [employee("Ann"), employee("Ben")];
  const rows = [ann, ben].map((employeeId) => ({ employeeId, netMinor: row(JAN, employeeId).netMinor }));
  type(JAN, ben, amounts([BONUS, 10_000]));
  assert.throws(() => savePayrollMonth(b, u, { period: JAN, date: "2026-01-31", rows, setGratuityAside: true }), /The pay of Ben changed since this page was opened, to AED\s10,100\.00/);
  assert.deepEqual([count("payslips"), count("journal_entries"), count("gratuity_accruals")], [0, 0, 0]);
  post(JAN, [ben, ann]);
  assert.deepEqual(new Set(rows.map(({ employeeId }) => row(JAN, employeeId).payslip!.number.at(-1))), new Set(["1", "2"]), "no number was used up");
});

test("the same employee twice in one posting is paid once", () => {
  const { account, count, employee, post } = books("Twice LLC");
  const ann = employee("Ann");
  try { post(JAN, [ann, ann]); } catch { /* refusing it is as good */ }
  assert.ok(count("payslips") <= 1 && account(PAYABLE) <= 1_000_000, `${count("payslips")} payslips, ${account(PAYABLE)} payable`);
});

test("a voided payslip made again pays the same, with everything typed for the month", () => {
  const { b, employee, advance, type, amounts, row, post, lines, account, clean } = books("Voided LLC");
  const ann = employee("Ann");
  const loan = advance(ann, 300_000, { monthlyDeductionMinor: 100_000 });
  type(JAN, ann, { ...amounts([OVERTIME, 45_000, "Eid"]), unpaidDaysMicros: 2 * DAY, advances: { [loan]: 120_000 } });
  const [first] = post(JAN, [ann]).payslipIds;
  voidPayslip(b, u, first);
  assert.deepEqual([row(JAN, ann).status, row(JAN, ann).payslip, row(FEB, ann).lastNetMinor], ["not_made", null, null]);
  const [second] = post(JAN, [ann]).payslipIds;
  assert.deepEqual(lines(second), lines(first));
  assert.equal(account(PAYABLE), 1_000_000 + 45_000 - 66_667 - 120_000);
  clean();
});

test("in a closed month nothing is posted; a later date is fine", () => {
  const { b, count, employee, post } = books("Closed LLC");
  const ids = [employee("Ann"), employee("Ben")];
  setFinancialLockDate(b, u, "2026-01-31");
  assert.throws(() => post(JAN, ids), /closed|locked/i);
  assert.deepEqual([count("payslips"), count("journal_entries")], [0, 0]);
  assert.equal(post(JAN, ids, { date: "2026-02-01" }).posted, 2);
});

test("an advance given after the date of the payslips stops the posting, whole", () => {
  const { count, employee, advance, post } = books("Dates LLC");
  const [ann, ben] = [employee("Ann"), employee("Ben")];
  advance(ben, 50_000, { date: "2026-01-28" });
  assert.throws(() => post(JAN, [ann, ben], { date: "2026-01-25" }), /was given on 28 Jan 2026, after this payslip's date/);
  assert.equal(count("payslips"), 0);
  assert.equal(post(JAN, [ann, ben]).posted, 2);
});

test("two items used for the same thing are typed and paid each on their own; days go to the active one", () => {
  const { sqlite, employee, type, amounts, row } = books("Same kind LLC");
  const ann = employee("Ann");
  const copy = (id: string, from: string) => sqlite.prepare("INSERT INTO payslip_items (id, name, type, account_id, kind, is_variable, is_active, position, created_at, updated_at) SELECT ?, name || ' 2', type, account_id, kind, 1, 1, 90, created_at, updated_at FROM payslip_items WHERE id = ?").run(id, from);
  copy("bonus-2", BONUS);
  copy("unpaid-2", UNPAID);
  type(JAN, ann, { ...amounts([BONUS, 10_000], ["bonus-2", 20_000]), unpaidDaysMicros: 3 * DAY });
  assert.deepEqual([row(JAN, ann).items[BONUS], row(JAN, ann).items["bonus-2"], row(JAN, ann).netMinor], [10_000, 20_000, 930_000]);
  sqlite.prepare("UPDATE payslip_items SET is_active = 0 WHERE id = ?").run(UNPAID);
  assert.deepEqual([row(JAN, ann).items["unpaid-2"], row(JAN, ann).netMinor], [100_000, 930_000], "typed with the one before");
});

test("an item switched off after an amount was typed still pays it, and can be corrected or cleared", () => {
  const { b, employee, type, amounts, row } = books("Off LLC");
  const [ann, ben] = [employee("Ann"), employee("Ben")];
  type(JAN, ann, amounts([BONUS, 50_000]));
  setPayslipItemsActive(b, u, [BONUS], false);
  assert.throws(() => type(JAN, ben, amounts([BONUS, 50_000])), /no longer active/);
  assert.ok(!getPayrollMonth(b, u, JAN).items.some((item) => item.id === BONUS));
  assert.equal(getMonthPay(b, u, ann, JAN).boxes.find((box) => box.id === BONUS)?.amountMinor, 50_000);
  type(JAN, ann, amounts([BONUS, 60_000]));
  assert.equal(row(JAN, ann).netMinor, 1_060_000);
  type(JAN, ann, amounts([BONUS, 0]));
  assert.equal(row(JAN, ann).netMinor, 1_000_000);
  assert.throws(() => type(JAN, ann, amounts([BONUS, 1])), /no longer active/);
});

test("what can't be typed for a month is refused, and one wrong row keeps the others out", () => {
  const { b, count, employee, advance, type, amounts, line, payslip } = books("Refused LLC");
  const [ann, ben] = [employee("Ann"), employee("Ben")];
  const loan = advance(ben, 50_000);
  for (const [entry, message] of [
    [amounts([BASIC, 5]), /Basic Salary can't be typed for a month/], [amounts(["item-eosb-gratuity", 5]), /can't be typed/], [amounts(["item-advance-deduction", 5]), /can't be typed/],
    [amounts([UNPAID, 5]), /entered in days/], [amounts(["item-gone", 5]), /no longer active/], [amounts([BONUS, -5]), /too_small|>=\s*0|Too small/], [{ unpaidDaysMicros: 32 * DAY }, /at most 31 days/],
    [{ advances: { [loan]: 5 } }, /nothing left to deduct/],
  ] as const) assert.throws(() => type(JAN, ann, entry), message);
  payslip(ben, JAN, "2026-01-31", [line(BASIC, 1_000_000)]);
  assert.throws(() => saveEntries(b, u, { period: JAN, rows: [ann, ben].map((employeeId) => ({ employeeId, ...amounts([BONUS, 5]) })) }), /Ben already has a draft payslip/);
  assert.equal(count("payroll_entries"), 0);
});

test("what an earlier month still owes can be lowered or cleared like any typed amount", () => {
  const { b, employee, type, amounts, row, post } = books("Difference LLC");
  const ann = employee("Ann");
  post(JAN, [ann]);
  saveSalary(b, u, { employeeId: ann, fromPeriod: JAN, items: [{ itemId: BASIC, amountMinor: 1_200_000 }], payDifference: true });
  const DIFFERENCE = "item-salary-difference";
  assert.deepEqual(getMonthPay(b, u, ann, FEB).boxes.filter((box) => box.amountMinor).map((box) => [box.id, box.amountMinor, box.note]), [[DIFFERENCE, 200_000, "January 2026"]]);
  type(FEB, ann, amounts([DIFFERENCE, 150_000, "Agreed"]));
  assert.equal(row(FEB, ann).netMinor, 1_350_000);
  type(FEB, ann, amounts([DIFFERENCE, 0]));
  assert.equal(row(FEB, ann).netMinor, 1_200_000);
});

test("payroll is at the month before until the 15th, while that is still to be finished", () => {
  const { b, employee, type, amounts, line, payslip, post } = books("Working month LLC");
  const [ann, ben] = [employee("Ann"), employee("Ben")];
  employee("No salary", 0);
  const at = (...days: string[]) => days.map((day) => workingPeriod(b, u, day));
  assert.deepEqual(at("2026-02-01", "2026-02-15", "2026-02-16"), [FEB, FEB, FEB], "nothing was ever made here");
  post(JAN, [ann, ben]);
  assert.deepEqual(at("2026-03-01", "2026-03-15", "2026-03-16"), [FEB, FEB, MAR], "February is not made");
  assert.deepEqual(at("2026-02-01", "2026-02-15", "2026-02-16"), [FEB, FEB, FEB], "January is done");
  assert.equal(workingPeriod(b, u, "2026-04-01"), "2026-04", "two months without payslips");
  post(FEB, [ann]);
  payslip(ben, FEB, "2026-02-28", [line(BASIC, 1_000_000)]);
  assert.equal(workingPeriod(b, u, "2026-03-01"), FEB, "one is a draft");
  post(FEB, [ben]);
  assert.equal(workingPeriod(b, u, "2026-03-01"), MAR);
  type("2025-12", ann, amounts([BONUS, 1]));
  post("2025-12", [ann]);
  assert.equal(workingPeriod(b, u, "2026-01-10"), "2025-12", "over the new year");
});

test("the pay of the month before is beside this one, voided payslips and drafts left out", () => {
  const { b, employee, row, line, payslip, post } = books("Before LLC");
  const [ann, ben] = [employee("Ann"), employee("Ben")];
  const { payslipIds: [id] } = post(JAN, [ann]);
  payslip(ben, JAN, "2026-01-31", [line(BASIC, 900_000)]);
  assert.deepEqual([row(FEB, ann).lastNetMinor, row(FEB, ben).lastNetMinor, row(MAR, ann).lastNetMinor], [1_000_000, null, null]);
  voidPayslip(b, u, id);
  assert.equal(row(FEB, ann).lastNetMinor, null);
});

test("the number of queries of a month does not grow with the number of employees", () => {
  const { b, sqlite, employee, advance, type, amounts, post } = books("Many LLC");
  const statement = Object.getPrototypeOf(sqlite.prepare("SELECT 1")) as Record<"get" | "all" | "run", (...args: unknown[]) => unknown>;
  const queries = () => {
    const original = { get: statement.get, all: statement.all, run: statement.run };
    let count = 0;
    for (const method of ["get", "all", "run"] as const) statement[method] = function (...args) { count += 1; return original[method].apply(this, args); };
    try { getPayrollMonth(b, u, FEB); } finally { Object.assign(statement, original); }
    return count;
  };
  const add = (index: number) => {
    const id = employee(`Employee ${index}`);
    advance(id, 90_000, { monthlyDeductionMinor: 10_000 });
    saveLeave(b, u, { employeeId: id, type: "unpaid", fromDate: "2026-02-02", toDate: "2026-02-02", daysMicros: DAY });
    type(FEB, id, amounts([BONUS, 5_000]));
    post(JAN, [id]);
    if (index % 2) post(FEB, [id]);
  };
  add(0);
  add(1);
  queries();
  const few = queries();
  for (let index = 2; index < 22; index += 1) add(index);
  assert.ok(few > 0);
  assert.equal(queries(), few);
  assert.equal(getPayrollMonth(b, u, FEB).rows.length, 22);
});

test("salaries paid from two accounts at once: a payment each, all or none", () => {
  const { b, bank, count, account, employee, post, clean } = books("Paying LLC");
  const [ann, ben, cat] = ["Ann", "Ben", "Cat"].map((name) => employee(name));
  const [first, second] = [bank("First"), bank("Second")];
  const [a, c, d] = post(JAN, [ann, ben, cat]).payslipIds;
  const [draft] = post(FEB, [ann], { post: false }).payslipIds;
  const pay = (...groups: [string, ...[string, number][]][]) => paySalaries(b, u, { date: "2026-01-31", groups: groups.map(([bankAccountId, ...given]) => ({ bankAccountId, lines: given.map(([payslipId, amountMinor]) => ({ payslipId, amountMinor })) })) });
  for (const [groups, message] of [
    [[[first, [a, 1_000_000]], [second, [a, 1_000_000]]], /already paid/], [[[first, [a, 600_000]], [second, [a, 600_000]]], /more than is left to pay/], [[[first, [a, 1_000_000]], [second, [draft, 1]]], /still a draft/],
    [[[first, [a, 1]], ["no-bank", [c, 1]]], /./], [[[first, [a, 1], [a, 1]]], /can be in a payment once/],
  ] as [Parameters<typeof pay>, RegExp][]) assert.throws(() => pay(...groups), message);
  assert.deepEqual([count("salary_payments"), account(PAYABLE)], [0, 3_000_000]);
  assert.equal(pay([first, [a, 1_000_000], [c, 400_000]], [second, [d, 1_000_000], [c, 600_000]]).length, 2, "one of them from both accounts");
  assert.deepEqual([account(PAYABLE), listUnpaidPayslips(b, u)], [0, []]);
  assert.throws(() => pay([first, [a, 1]]), /already paid/);
  clean();
});

test("each way of paying remembers the account it last left from", () => {
  const { b, sqlite, bank, employee, post } = books("Last paid LLC");
  const [wps, cash] = [employee("Wps"), employee("Cash", 1_000_000, { payMethod: "cash" })];
  const [first, second] = [bank("First"), bank("Second")];
  const [w, c] = post(JAN, [wps, cash]).payslipIds;
  const pay = (payslipId: string, date: string, bankAccountId: string, intent: "draft" | "post" = "post") => saveSalaryPayment(b, u, { date, bankAccountId, lines: [{ payslipId, amountMinor: 100 }] }, intent)[0];
  assert.deepEqual(lastPaidFrom(sqlite), {});
  pay(w, "2026-01-31", first);
  pay(c, "2026-01-31", second);
  const later = pay(w, "2026-02-01", second);
  pay(c, "2026-02-02", first, "draft");
  assert.deepEqual(lastPaidFrom(sqlite), { wps: second, cash: second });
  voidSalaryPayment(b, u, later);
  assert.deepEqual(lastPaidFrom(sqlite), { wps: first, cash: second });
});

test("setting gratuity aside with the payslips books the month once and brings it up to date the next time", () => {
  const { b, sqlite, account, employee, type, row, post, clean } = books("Set aside LLC");
  const [ann, ben] = [employee("Ann"), employee("Ben")];
  const booked = () => sqlite.prepare("SELECT COUNT(*) FROM gratuity_accruals WHERE status = 'posted'").pluck().get();
  type(JAN, ben, { unpaidDaysMicros: 31 * DAY });
  post(JAN, [ben], { post: false, setGratuityAside: true });
  assert.equal(booked(), 0, "drafts book nothing");
  // 21 of 30 days' pay a year: 762 days, and 731 for Ben, whose month away counts once, before and after it is on his payslip.
  post(JAN, [ann], { setGratuityAside: true });
  assert.deepEqual([booked(), account(PROVISION)], [1, 1_461_370 + 1_401_918]);
  post(JAN, [ben], { setGratuityAside: true });
  assert.deepEqual([booked(), account(PROVISION)], [1, 1_461_370 + 1_401_918]);
  postGratuityAccrual(b, u, MAR);
  assert.throws(() => post(FEB, [ann], { setGratuityAside: true }), /March 2026 is set aside already/);
  assert.equal(row(FEB, ann).status, "not_made", "nor is the payslip posted");
  clean();
});

test("who may create types and makes drafts, and only who may post posts and pays", async () => {
  const { b, bank, employee, row, amounts, post } = books("Rights LLC");
  const [ann, ben] = [employee("Ann"), employee("Ben")];
  const user = async (name: string, ...payroll: string[]) => (await createAndAddBusinessUser(b, u, { name, email: `${name}@month.test`, password: "password123", role: "standard", capabilities: { payroll } } as never)).userId;
  const [viewer, creator, outsider] = [await user("viewer", "view"), await user("creator", "view", "create"), await user("outsider")];
  const typed = { period: JAN, rows: [{ employeeId: ann, ...amounts([BONUS, 10_000]) }] };
  const month = (post: boolean) => ({ period: JAN, date: "2026-01-31", rows: [{ employeeId: ann, netMinor: 1_010_000 }], post });
  const denied = /PERMISSION_DENIED/;
  assert.throws(() => getPayrollMonth(b, outsider, JAN), denied);
  assert.throws(() => getMonthPay(b, outsider, ann, JAN), denied);
  assert.equal(getPayrollMonth(b, viewer, JAN).rows.length, 2);
  assert.throws(() => saveEntries(b, viewer, typed), denied);
  saveEntries(b, creator, typed);
  assert.throws(() => savePayrollMonth(b, viewer, month(false)), denied);
  assert.throws(() => savePayrollMonth(b, creator, month(true)), denied);
  assert.equal(savePayrollMonth(b, creator, month(false)).made, 1);
  assert.equal(row(JAN, ann).status, "draft");
  const [payslipId] = post(JAN, [ben]).payslipIds;
  const payment = { date: "2026-01-31", groups: [{ bankAccountId: bank(), lines: [{ payslipId, amountMinor: 1 }] }] };
  for (const who of [viewer, creator]) assert.throws(() => paySalaries(b, who, payment), denied);
});
