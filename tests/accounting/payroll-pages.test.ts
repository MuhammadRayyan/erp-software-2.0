import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";

// What payroll's pages say before anything is typed: why something can't be
// voided or changed, which account a form starts with, what a final payslip is
// made of and by when it is due, and the numbers the ledger and the bank show.
Object.assign(process.env, { ERP_DATA_DIR: mkdtempSync(path.join(tmpdir(), "modern-erp-payroll-pages-")), BETTER_AUTH_SECRET: "payroll-pages-secret-0123456789", NODE_ENV: "test" });

const { getBusinessTodayIso } = await import("../../src/core/format");
const { seedDemoData } = await import("../../src/core/db/seed");
const { createBusiness } = await import("../../src/core/businesses/business-service");
const { closeAllBusinessConnections, getBusinessDb } = await import("../../src/core/db/business");
const { closedPeriodText, setFinancialLockDate } = await import("../../src/modules/accounting/services/financial-lock-service");
const { getBankTransactionHistory } = await import("../../src/modules/banking/banking-report-service");
const { importBankStatement } = await import("../../src/modules/banking/statement-service");
const { confirmStatementMatches, listUnmatchedMovements, suggestMatches } = await import("../../src/modules/banking/matching-service");
const { saveBankAccount } = await import("../../src/modules/banking/bank-account-service");
const { getDocumentViewData } = await import("../../src/modules/document-templates/document-data-extractor");
const { advanceFormData } = await import("../../src/modules/payroll/components/advance-form-data");
const { employeeFormData } = await import("../../src/modules/payroll/components/employee-form-data");
const { editPayslipFormData, newPayslipFormData } = await import("../../src/modules/payroll/components/payslip-form-data");
const { salaryPaymentFormData } = await import("../../src/modules/payroll/components/salary-payment-form-data");
const { closedDateText, openDate, periodEnd, shiftPeriod } = await import("../../src/modules/payroll/payroll-periods");
const { finalPayDueOn } = await import("../../src/modules/payroll/payroll-rules");
const advances = await import("../../src/modules/payroll/services/advance-service");
const { readPaidTooMuch } = await import("../../src/modules/payroll/services/corrections");
const { listGratuityAccruals, postGratuityAccrual } = await import("../../src/modules/payroll/services/gratuity-accrual-service");
const { recordLastWorkingDay, saveEmployee } = await import("../../src/modules/payroll/services/employee-service");
const { listPayrollBankAccounts, startAccount } = await import("../../src/modules/payroll/services/payroll-accounts");
const { getPayrollMonth, savePayrollMonth } = await import("../../src/modules/payroll/services/payroll-month-service");
const { getPayslipWithLines, savePayslip, voidPayslip } = await import("../../src/modules/payroll/services/payslip-service");
const { getSalaryPayment, saveSalaryPayment, voidSalaryPayment } = await import("../../src/modules/payroll/services/salary-payment-service");
const { saveSalary } = await import("../../src/modules/payroll/services/salary-service");

const u = (await seedDemoData()).admin.id;
test.after(closeAllBusinessConnections);
const today = getBusinessTodayIso();
const BASIC = "item-basic-salary", NOV = "2026-11";

function books(name: string) {
  const b = createBusiness({ name, country: "United Arab Emirates", currency: "AED", financialYearStartMonth: 1 }, u).id;
  const { sqlite } = getBusinessDb(b, u);
  sqlite.prepare("UPDATE bank_accounts SET is_active = 0").run();
  const account = (label: string, isCash = false) => saveBankAccount(b, u, { name: label, currencyCode: "AED", isCashAccount: isCash, isActive: true } as never) as string;
  const employee = (who: string, extra: object = {}) => saveEmployee(b, u, { name: who, joiningDate: "2025-10-01", payItems: [{ itemId: BASIC, amountMinor: 300_000 }], ...extra } as never);
  const post = (id: string, period: string) => savePayrollMonth(b, u, { period, date: periodEnd(period), rows: [{ employeeId: id, netMinor: getPayrollMonth(b, u, period).rows.find((row) => row.employeeId === id)!.netMinor }] }).payslipIds[0];
  const pay = (payslipId: string, bankAccountId: string, intent: "draft" | "post" = "post", extra: object = {}) => saveSalaryPayment(b, u, { date: today, bankAccountId, lines: [{ payslipId, amountMinor: 300_000 }], ...extra } as never, intent)[0];
  const payslip = (id: string) => getPayslipWithLines(b, u, id)!;
  return { b, sqlite, account, employee, post, pay, payslip };
}

test("a payslip on a salary payment, posted or draft, says so before it is voided, with the payment to open", () => {
  const { b, account, employee, post, pay, payslip } = books("Held LLC");
  const bank = account("Bank");
  const id = post(employee("Ann"), NOV);
  assert.equal(payslip(id).voidHold, null);
  const draft = pay(id, bank, "draft");
  assert.deepEqual(payslip(id).payments.map((payment) => [payment.id, payment.isDraft]), [[draft, true]], "a draft payment is on the page");
  assert.deepEqual(payslip(id).voidHold!.links, [{ text: "SAL-0001", href: `/b/${b}/payroll/payments/${draft}` }]);
  assert.equal(payslip(id).voidHold!.reason, `${payslip(id).payslip.payslipNumber} is on salary payment SAL-0001. Delete or change that payment first.`);
  assert.throws(() => voidPayslip(b, u, id), /is on salary payment SAL-0001/, "the refusal is the same");
  // On paper only what was paid.
  assert.deepEqual(getDocumentViewData(b, u, "Held LLC", "AED", "payslip", id).data.payslip!.payments, []);
  assert.equal(getSalaryPayment(b, u, draft)!.voidHold, null);
});

test("a closed month: void and edit say it at once, with the next payslip as the way out; a later date is offered", () => {
  const { b, sqlite, account, employee, post, pay, payslip } = books("Closed LLC");
  const bank = account("Bank");
  const ann = employee("Ann");
  const id = post(ann, NOV);
  const payment = pay(id, bank, "post", { date: "2026-11-30", reference: "WPS-11" });
  const advance = advances.saveAdvance(b, u, { employeeId: ann, date: "2026-11-05", amountMinor: 50_000, deductFrom: "2026-12", bankAccountId: bank }, "post");
  const other = post(employee("Ben"), NOV);
  setFinancialLockDate(b, u, "2026-11-30");
  const closed = closedPeriodText(sqlite, "2026-11-30")!;

  assert.deepEqual(payslip(other).voidHold, { reason: `${closed} Put the difference on the next payslip.`, links: [] });
  assert.throws(() => voidPayslip(b, u, other), /Books are closed up to [^.]+\. Put the difference on the next payslip\./);
  assert.deepEqual(payslip(id).voidHold, payslip(other).voidHold, "also when it is paid: the payment can't be voided either");
  assert.throws(() => voidPayslip(b, u, id), /Books are closed up to [^.]+\. Put the difference on the next payslip\./);
  assert.equal(getSalaryPayment(b, u, payment)!.voidHold!.reason, closed);
  assert.equal(advances.getAdvance(b, u, advance)!.voidHold!.reason, closed);
  assert.throws(() => voidSalaryPayment(b, u, payment), /Books are closed up to/);

  assert.equal(editPayslipFormData(b, u, other)!.form.closed, `${closed} Put the difference on the next payslip. Descriptions and notes can still be changed.`);
  assert.equal(salaryPaymentFormData(b, u, { paymentId: payment })!.form.closed, `${closed} Reference and notes can still be changed.`);
  assert.equal(advanceFormData(b, u, { advanceId: advance })!.form.closed, `${closed} The deductions, reference and notes can still be changed.`);
  // And so they can.
  saveSalaryPayment(b, u, { id: payment, date: "2026-11-30", bankAccountId: bank, reference: "Ann", notes: "", lines: [{ payslipId: id, amountMinor: 300_000 }] }, "post");
  assert.equal(getSalaryPayment(b, u, payment)!.payment.reference, "Ann");

  // A payslip for the closed month is offered today's date, and can be posted.
  const cy = employee("Cy");
  assert.equal(getPayrollMonth(b, u, NOV).date, today);
  assert.equal(newPayslipFormData(b, u, { employeeId: cy, period: NOV }).form.initial.date, today);
  assert.equal(openDate("2026-11-30", "2026-11-10", "2026-11-30"), "2026-12-01", "or the first open day, when today is closed too");
  assert.deepEqual([openDate("2026-12-01", today, "2026-11-30"), openDate("2026-11-30", today, null)], ["2026-12-01", "2026-11-30"]);
  assert.deepEqual([closedDateText("2026-11-30", "2026-11-30"), closedDateText("2026-12-01", "2026-11-30"), closedDateText("", "2026-11-30")], ["Choose a date after 30 Nov 2026.", undefined, undefined]);
});

test("a closed month comes before what is held in it: payslips, repayments, payments made earlier", () => {
  const { b, sqlite, account, employee, post, pay, payslip } = books("Order LLC");
  const bank = account("Bank");
  const [ann, ben] = [employee("Ann"), employee("Ben")];
  const give = (employeeId: string, deductFrom: string) => advances.saveAdvance(b, u, { employeeId, date: "2026-11-05", amountMinor: 50_000, deductFrom, bankAccountId: bank }, "post");
  const [onPayslip, repaid] = [give(ann, NOV), give(ben, "2027-01")];
  const november = post(ann, NOV);
  const early = advances.recordAdvanceRepayment(b, u, repaid, { date: "2026-11-20", amountMinor: 10_000, bankAccountId: bank });
  const late = advances.recordAdvanceRepayment(b, u, repaid, { date: "2026-12-10", amountMinor: 10_000, bankAccountId: bank });
  const holds = (id: string) => advances.getAdvance(b, u, id)!.history.map((event) => event.voidHold?.reason ?? null);
  assert.deepEqual([holds(onPayslip), holds(repaid)], [[null], [null, null]]);

  // Paid before the date of the payslip: only the payment is in the closed period, and it holds the payslip.
  pay(november, bank, "post", { date: "2026-11-25", lines: [{ payslipId: november, amountMinor: 250_000 }] });
  setFinancialLockDate(b, u, "2026-11-26");
  assert.match(payslip(november).voidHold!.reason, /^Books are closed up to [^.]+\. Put the difference on the next payslip\.$/);

  setFinancialLockDate(b, u, "2026-11-30");
  const closed = closedPeriodText(sqlite, "2026-11-30")!;
  for (const id of [onPayslip, repaid]) {
    assert.deepEqual(advances.getAdvance(b, u, id)!.voidHold, { reason: closed, links: [] });
    assert.throws(() => advances.voidAdvance(b, u, id), /Books are closed up to/);
  }
  assert.deepEqual([holds(onPayslip), holds(repaid)], [[null], [closed, null]], "only a repayment has a Void, and only the one in the closed month is held");
  assert.throws(() => advances.voidAdvanceRepayment(b, u, early), { message: closed });
  advances.voidAdvanceRepayment(b, u, late);
  assert.equal(advances.getAdvance(b, u, repaid)!.advance.repaidMinor, 10_000);

  // Closed up to today: a void is dated today, so nothing can be voided.
  const later = advances.recordAdvanceRepayment(b, u, repaid, { date: shiftPeriod(today.slice(0, 7), 1) + "-05", amountMinor: 1, bankAccountId: bank });
  setFinancialLockDate(b, u, today);
  assert.deepEqual(holds(repaid), Array(2).fill(closedPeriodText(sqlite, today)));
  assert.throws(() => advances.voidAdvanceRepayment(b, u, later), /Books are closed up to/);
});

test("a payslip that pays days after the last day, and gratuity set aside, say beforehand that their month is closed", () => {
  const { b, sqlite, employee, post } = books("Too much closed LLC");
  const ann = employee("Ann", { joiningDate: "2024-10-01" });
  post(ann, NOV);
  postGratuityAccrual(b, u, NOV);
  recordLastWorkingDay(b, u, [ann], "2026-11-15");
  const hold = () => readPaidTooMuch(sqlite).get(ann)![0].voidHold;
  assert.deepEqual([hold(), listGratuityAccruals(b, u)[0].closed], [null, null]);
  setFinancialLockDate(b, u, "2026-11-30");
  const closed = closedPeriodText(sqlite, "2026-11-30")!;
  assert.deepEqual([hold(), listGratuityAccruals(b, u)[0].closed], [{ reason: `${closed} Put the difference on the next payslip.`, links: [] }, closed]);
});

test("an advance on a payslip names it before it is voided; one paid back names that", () => {
  const { b, account, employee, post, payslip } = books("Advance LLC");
  const bank = account("Bank");
  const ann = employee("Ann");
  const id = advances.saveAdvance(b, u, { employeeId: ann, date: "2026-11-05", amountMinor: 50_000, deductFrom: NOV, bankAccountId: bank }, "post");
  const november = post(ann, NOV);
  assert.deepEqual(advances.getAdvance(b, u, id)!.voidHold, { reason: `ADV-0001 is deducted on ${payslip(november).payslip.payslipNumber}. Void or change that payslip first.`, links: [{ text: payslip(november).payslip.payslipNumber, href: `/b/${b}/payroll/payslips/${november}` }] });
  const second = advances.saveAdvance(b, u, { employeeId: ann, date: "2026-12-05", amountMinor: 85_000, deductFrom: "2027-01", bankAccountId: bank }, "post");
  assert.throws(() => advances.recordAdvanceRepayment(b, u, second, { date: today, amountMinor: 85_001, bankAccountId: bank }), /AED.850\.00 is left on ADV-0002\./);
  advances.recordAdvanceRepayment(b, u, second, { date: today, amountMinor: 1, bankAccountId: bank });
  assert.match(advances.getAdvance(b, u, second)!.voidHold!.reason, /has a repayment/);
});

test("the bank list shows our own numbers, never a name that was typed", () => {
  const { b, account, employee, post, pay } = books("Numbers LLC");
  const bank = account("Bank");
  const ann = employee("Zebedee");
  const advance = advances.saveAdvance(b, u, { employeeId: ann, date: "2026-11-05", amountMinor: 50_000, deductFrom: "2027-01", bankAccountId: bank, reference: "Rent of Zebedee" }, "post");
  advances.recordAdvanceRepayment(b, u, advance, { date: "2026-11-20", amountMinor: 10_000, bankAccountId: bank, reference: "Zebedee cash" });
  pay(post(ann, NOV), bank, "post", { reference: "Zebedee November" });
  const rows = getBankTransactionHistory(b, u, bank);
  assert.deepEqual(rows.map((row) => [row.number, row.name, row.description, row.reference]), [["ADV-0001", null, null, null], ["ADV-0001", null, null, null], ["SAL-0001", null, null, null]]);
  assert.doesNotMatch(JSON.stringify(rows), /Zebedee/);

  // Whoever reconciles reads the numbers too, and nothing that was typed.
  const open = () => listUnmatchedMovements(b, u, bank).map((row) => [row.sourceNumber, row.reference]);
  assert.deepEqual(open(), [["SAL-0001", null], ["ADV-0001", null], ["ADV-0001", null]]);
  // Only where the bank's own statement says the same, on this account: then it finds the match.
  const line = (bankAccountId: string, reference: string, amount: string) => {
    importBankStatement(b, u, bankAccountId, `${reference}.csv`, `Date,Description,Reference,Amount,ID\n2026-11-06,Transfer,${reference},${amount},${reference}\n`, { date: "Date", valueDate: "", description: "Description", reference: "Reference", amount: "Amount", debit: "", credit: "", externalId: "ID" });
    return getBusinessDb(b, u).sqlite.prepare("SELECT id FROM bank_statement_lines WHERE external_id = ?").pluck().get(reference) as string;
  };
  line(account("Other bank"), "Zebedee cash", "100.00");
  const statement = line(bank, "RENT of Zebedee", "-500.00");
  assert.deepEqual(open(), [["SAL-0001", null], ["ADV-0001", null], ["ADV-0001", "Rent of Zebedee"]]);
  assert.deepEqual(suggestMatches(b, u, statement).map((match) => [match.sourceNumber, match.referenceMatch]), [["ADV-0001", true]]);
  confirmStatementMatches(b, u, statement, [{ sourceType: "employee_advance", sourceId: advance }]);
  assert.deepEqual(open(), [["SAL-0001", null], ["ADV-0001", null]]);
});

test("the account a form starts with: the one used last, else the only one of the right kind", () => {
  const accounts = [{ id: "bank", name: "Bank", isCash: false }, { id: "box", name: "Cash box", isCash: true }];
  const starts = (list: typeof accounts, last?: string) => (["wps", "bank", "cash"] as const).map((method) => startAccount(list, method, last));
  assert.deepEqual(starts(accounts), ["bank", "bank", "box"]);
  assert.deepEqual(starts(accounts, "box"), ["bank", "bank", "box"], "never the cash box for WPS, also when it was used before");
  assert.deepEqual(starts(accounts, "bank"), ["bank", "bank", "bank"]);
  assert.deepEqual(starts([accounts[1]]), ["", "", "box"], "WPS never gets the cash box");
  assert.deepEqual(starts([accounts[0]]), ["bank", "bank", "bank"]);
  assert.deepEqual(starts([...accounts, { id: "second", name: "Second", isCash: false }]), ["", "", "box"], "a choice to make");
  assert.deepEqual(starts([...accounts, { id: "second", name: "Second", isCash: false }], "second"), ["second", "second", "second"]);
  assert.deepEqual(starts([], "bank"), ["", "", ""]);

  const { b, sqlite, account, employee, post } = books("Accounts LLC");
  const [bank, box] = [account("Bank"), account("Cash box", true)];
  assert.deepEqual(listPayrollBankAccounts(sqlite).map((row) => row.id), [bank, box]);
  const [wps, cash] = [employee("Wps"), employee("Cash", { payMethod: "cash" })];
  const form = salaryPaymentFormData(b, u, { payslipIds: [post(cash, NOV)] })!.form;
  assert.deepEqual([form.initial.bankAccountId, form.usualAccounts], ["", { wps: bank, bank, cash: box }], "the form follows who is ticked");
  assert.equal(salaryPaymentFormData(b, u, { bankAccountId: box })!.form.initial.bankAccountId, box, "one that was asked for stays");
  assert.deepEqual([wps, cash].map((employeeId) => advanceFormData(b, u, { employeeId })!.form.initial.bankAccountId), [bank, box]);
  assert.equal(advanceFormData(b, u, {})!.form.initial.bankAccountId, "", "nobody chosen yet");
});

test("nobody who left gets an advance after the last day; one given before can still be entered", () => {
  const { b, account, employee } = books("Left LLC");
  const bankAccountId = account("Bank");
  const [left, off] = [employee("Yusuf"), employee("Off", { isActive: false })];
  recordLastWorkingDay(b, u, [left], "2026-11-15");
  const give = (employeeId: string, date: string) => advances.saveAdvance(b, u, { employeeId, date, amountMinor: 70_000, deductFrom: "2027-01", bankAccountId }, "post");
  assert.throws(() => give(left, today), /Yusuf left on 15 Nov 2026\./);
  assert.throws(() => give(off, today), /Off is inactive/);
  assert.ok(give(left, "2026-11-10"));
});

test("a final payslip says what it is made of, on the form, on the paper and when it is edited", () => {
  const { b, employee, payslip } = books("Final LLC");
  const fadi = employee("Fadi");
  const { form } = newPayslipFormData(b, u, { employeeId: fadi, period: "2026-12", date: "2026-12-29", final: true, unusedDays: 4 });
  const { lines } = form.initial;
  assert.deepEqual(lines.map((line) => line.description).filter((text) => /Gratuity|leave/i.test(text)), ["Gratuity, 01 Oct 2025 to 29 Dec 2026", "Unused leave, 4 days"]);
  assert.equal(lines.find((line) => line.description.startsWith("Unused"))!.amount, "400.00");
  const id = savePayslip(b, u, { employeeId: fadi, period: "2026-12", date: "2026-12-29", leavingDate: "2026-12-29", autoPost: true, lines: lines.map(({ amount, days, ...line }) => ({ ...line, itemId: line.itemId || null, amountMinor: Math.round(Number(amount) * 100), quantityMicros: days ? Number(days) * 1_000_000 : null })) });
  assert.equal(editPayslipFormData(b, u, id)!.form.lastDay, "2026-12-29");
  const { data } = getDocumentViewData(b, u, "Final LLC", "AED", "payslip", id);
  assert.equal(data.invoiceTitle, "FINAL PAYSLIP");
  assert.ok(JSON.stringify(data).includes('"Last working day","value":"29 Dec 2026"'), JSON.stringify(data).slice(0, 2_000));
  assert.ok(data.payslip!.earnings.some((line) => line.label === "Gratuity, 01 Oct 2025 to 29 Dec 2026"));
  // The item stays what counts: the ledger has its name.
  assert.ok(payslip(id).lines.some((line) => line.itemKind === "gratuity"));
  assert.equal(finalPayDueOn("2026-12-29"), "2027-01-12");

  // An ordinary one stays as it is.
  const other = savePayslip(b, u, { employeeId: employee("Ann"), period: "2026-12", date: today, lines: [{ itemId: BASIC, type: "earnings", description: "Basic", accountId: "acct-salaries-expense-6100", amountMinor: 1_000 }] });
  const ordinary = getDocumentViewData(b, u, "Final LLC", "AED", "payslip", other).data;
  assert.equal(ordinary.invoiceTitle, "PAYSLIP");
  assert.ok(!JSON.stringify(ordinary).includes("Last working day"));
});

test("Edit employee has the salary: the one of now, the one to come, or none", () => {
  const { b, employee } = books("Edit LLC");
  const salary = (id: string) => employeeFormData(b, u, id)!.form.salaries;
  const ann = employee("Ann");
  const next = shiftPeriod(today.slice(0, 7), 2);
  saveSalary(b, u, { employeeId: ann, fromPeriod: next, items: [{ itemId: BASIC, amountMinor: 400_000 }] } as never);
  assert.deepEqual(salary(ann), [{ monthlyMinor: 300_000, from: null }, { monthlyMinor: 400_000, from: next }]);
  assert.deepEqual(salary(employee("Ines", { joiningDate: `${next}-18` })), [{ monthlyMinor: 300_000, from: next }]);
  assert.deepEqual(salary(employee("None", { payItems: [] })), []);
  assert.equal(employeeFormData(b, u)!.form.salaries, undefined);
});
