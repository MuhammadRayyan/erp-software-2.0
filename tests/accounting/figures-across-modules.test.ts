import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { setOtherCurrencies } from "../support/other-currencies";

Object.assign(process.env, {
  ERP_DATA_DIR: mkdtempSync(path.join(tmpdir(), "modern-erp-figures-")),
  BETTER_AUTH_SECRET: "figures-across-modules-secret",
  NODE_ENV: "test",
});

// The same money seen from different screens: each figure must agree with the ledger and with the list behind it.

const { seedDemoData } = await import("../../src/core/db/seed");
const { createBusiness } = await import("../../src/core/businesses/business-service");
const { getBusinessDb } = await import("../../src/core/db/business");
const { getBusinessTodayIso } = await import("../../src/core/format");
const { addDaysIso } = await import("../../src/core/dates");
const { saveCurrency, saveExchangeRate } = await import("../../src/modules/currency/exchange-rate");
const { createCustomer } = await import("../../src/modules/customers/customer-service");
const { createSupplier } = await import("../../src/modules/suppliers/supplier-service");
const { createInvoice, getOverviewInvoiceMetrics, postInvoice } = await import("../../src/modules/sales-invoices/invoice-service");
const { savePurchaseInvoice, postPurchaseInvoiceDoc } = await import("../../src/modules/purchase-invoices/purchase-invoice-service");
const { createReceipt } = await import("../../src/modules/receipts/receipt-service");
const { createSupplierPayment, voidSupplierPayment } = await import("../../src/modules/supplier-payments/supplier-payment-service");
const { saveCreditNote, voidCreditNote } = await import("../../src/modules/sales-credit-notes/credit-note-service");
const { saveDebitNote } = await import("../../src/modules/debit-notes/debit-note-service");
const { applyPartyCredit } = await import("../../src/modules/settlement/party-credit-service");
const { cancelOrCorrectInvoice, getCancelPlan } = await import("../../src/modules/documents/engine/cancel-or-correct");
const { saveBankAccount } = await import("../../src/modules/banking/bank-account-service");
const { saveBankTransaction } = await import("../../src/modules/banking/bank-transaction-service");
const { getAllBankTransactionsReport } = await import("../../src/modules/banking/banking-report-service");
const { saveEmployee } = await import("../../src/modules/payroll/services/employee-service");
const payslips = await import("../../src/modules/payroll/services/payslip-service");
const { saveAdvance } = await import("../../src/modules/payroll/services/advance-service");
const { saveSalaryPayment, voidSalaryPayment } = await import("../../src/modules/payroll/services/salary-payment-service");
const { getPayablesAging, getReceivablesAging } = await import("../../src/modules/reports/aging-service");
const { getBankBalance, getOverviewSummary, getProfitAndLoss } = await import("../../src/modules/reports/report-service");
const { getReportDrilldown } = await import("../../src/modules/reports/drilldown-service");
const { getCashFlowForecast } = await import("../../src/modules/reports/cash-flow-forecast-service");
const { postFxRevaluation, previewFxRevaluation } = await import("../../src/modules/accounting/services/fx-revaluation-service");
const { setFinancialLockDate } = await import("../../src/modules/accounting/services/financial-lock-service");
const { generateFtaAuditFile } = await import("../../src/modules/tax/faf-service");
const { getVatTransactionDetail } = await import("../../src/modules/tax/vat-report-service");

const seeded = await seedDemoData();
const user = seeded.admin.id;
const today = getBusinessTodayIso();
const ago = (days: number) => addDaysIso(today, -days);
const ahead = (days: number) => addDaysIso(today, days);
/** The month `n` months back, as payslips name it. */
const month = (n: number) => { const date = new Date(`${today.slice(0, 7)}-01T00:00:00Z`); date.setUTCMonth(date.getUTCMonth() - n); return date.toISOString().slice(0, 7); };

const SALES = "acct-sales-4000", PURCHASES = "acct-purchases-6100", WAGES = "acct-salaries-expense-6100", OTHER_INCOME = "acct-other-income-4100";
const RATE_CHANGE = ago(30);

/** A business of its own for each test, with USD worth 3.6, and 3.7 from thirty days ago. */
function setUp(name: string) {
  const b = createBusiness({ name, country: "United Arab Emirates", currency: "AED", financialYearStartMonth: 1 }, user).id;
  const { sqlite } = getBusinessDb(b, user);
  setOtherCurrencies(sqlite);
  sqlite.prepare("UPDATE business_tax_settings SET vat_registered = 1, default_supply_emirate = 'dubai'").run();
  try { saveCurrency(b, user, { code: "USD", name: "US Dollar", symbol: "$", minorUnit: 2, isActive: true } as never); } catch { /* there already */ }
  for (let date = ago(130); date <= ahead(5); date = addDaysIso(date, 1)) {
    saveExchangeRate(b, user, { currencyCode: "USD", rateDate: date, rateToBase: date < RATE_CHANGE ? "3.600000" : "3.700000", source: "CBUAE", sourceReference: "test" } as never);
  }
  const value = (sql: string, ...params: unknown[]) => sqlite.prepare(sql).pluck().get(...params) as number;
  const account = (label: string, currencyCode: string) => {
    const id = saveBankAccount(b, user, { name: label, currencyCode } as never) as string;
    return { id, ledger: sqlite.prepare("SELECT ledger_account_id FROM bank_accounts WHERE id = ?").pluck().get(id) as string };
  };
  const bank = account("Main", "AED");
  const idOf = (made: unknown) => (typeof made === "string" ? made : (made as { id: string }).id);
  const customer = idOf(createCustomer(b, user, { name: "Customer" }));
  const supplier = idOf(createSupplier(b, user, { name: "Supplier", trn: "100000000000003" } as never));
  const line = (price: string, extra: object) => [{ description: "Work", quantity: "1", unitPrice: price, discountType: "none", discountValue: "0", ...extra }];
  const dates = (date: string, dueDate = date) => ({ invoiceDate: date, taxDate: date, dueDate });
  let bills = 0;
  return {
    b, sqlite, value, account, bank, customer, supplier, line,
    capital: (amount: string) => saveBankTransaction(b, user, { bankAccountId: bank.id, date: ago(120), type: "money_in", description: "Capital", lines: [{ accountId: "acct-equity-3000", taxCodeId: "tax-out-of-scope", description: "Capital", amount }] } as never, "post"),
    invoice: (price: string, date: string, extra: { currencyCode?: string; dueDate?: string } = {}) =>
      createInvoice(b, user, { customerId: customer, ...dates(date, extra.dueDate), currencyCode: extra.currencyCode ?? "AED", lines: line(price, { salesAccountId: SALES, taxCodeId: extra.currencyCode ? "tax-zero-rated-sales" : "tax-uae-vat-5" }) } as never, "post") as string,
    bill: (price: string, date: string, extra: { currencyCode?: string; dueDate?: string } = {}) =>
      idOf(savePurchaseInvoice(b, user, { supplierId: supplier, supplierInvoiceNumber: `S-${++bills}`, ...dates(date, extra.dueDate), currencyCode: extra.currencyCode ?? "AED", lines: line(price, { expenseAccountId: PURCHASES, taxCodeId: extra.currencyCode ? "tax-out-of-scope" : "tax-uae-vat-5-purchases" }) } as never, "post")),
    receipt: (amount: string, date: string, extra: { currencyCode?: string; invoiceId?: string } = {}) =>
      createReceipt(b, user, { customerId: customer, date, bankAccountId: bank.ledger, amount, currencyCode: extra.currencyCode ?? "AED", allocations: extra.invoiceId ? [{ invoiceId: extra.invoiceId, amount }] : [] } as never).id,
    payment: (amount: string, date: string, extra: { currencyCode?: string; billId?: string; bankLedger?: string } = {}) =>
      createSupplierPayment(b, user, { supplierId: supplier, date, bankAccountId: extra.bankLedger ?? bank.ledger, amount, currencyCode: extra.currencyCode ?? "AED", allocations: extra.billId ? [{ invoiceId: extra.billId, amount }] : [] } as never).id,
    employee: (name: string, amountMinor: number) => saveEmployee(b, user, { name, joiningDate: "2020-01-01", payItems: [{ itemId: "item-basic-salary", amountMinor }] } as never),
    pay: (date: string, lines: { payslipId: string; amountMinor: number }[]) => saveSalaryPayment(b, user, { date, bankAccountId: bank.id, lines }, "post")[0],
    /** Bank and cash in the ledger at the end of a day. */
    cashAt: (date: string) => value("SELECT COALESCE(SUM(l.debit_minor - l.credit_minor), 0) FROM journal_lines l INNER JOIN journal_entries e ON e.id = l.journal_entry_id INNER JOIN accounts a ON a.id = l.account_id WHERE a.subtype IN ('bank', 'cash') AND e.status = 'posted' AND e.date <= ?", date),
  };
}
type Books = ReturnType<typeof setUp>;

/** The cash-basis figures by account, each checked against the list behind it. */
function cashBasis({ b }: Books, dateFrom?: string, dateTo?: string) {
  return Object.fromEntries(getProfitAndLoss(b, user, dateFrom, dateTo, "cash").map((row) => {
    assert.equal(getReportDrilldown(b, user, { kind: "cash_pnl", accountId: row.id, dateFrom, dateTo }).totalNetMinor, row.net_minor, `the list behind ${row.name}`);
    return [row.id, row.net_minor];
  }));
}
const accrual = ({ b }: Books) => Object.fromEntries(getProfitAndLoss(b, user).map((row) => [row.id, row.net_minor]));

test("cash basis: a salary counts on the day it is paid, in parts too, and not at all once the payment is void", () => {
  const books = setUp("Cash basis salaries");
  books.capital("50000");
  const employee = books.employee("Ali", 1_000_000);
  const payslipId = payslips.savePayslip(books.b, user, { employeeId: employee, period: month(2), date: ago(60), autoPost: true, lines: [{ type: "earnings", itemId: "item-basic-salary", description: "Basic salary", accountId: WAGES, amountMinor: 1_000_000 }] });
  assert.deepEqual(accrual(books), { [WAGES]: 1_000_000 });
  assert.deepEqual(cashBasis(books), {}, "nothing was paid yet");
  books.pay(ago(50), [{ payslipId, amountMinor: 333_333 }]);
  assert.deepEqual(cashBasis(books), { [WAGES]: 333_333 });
  const second = books.pay(ago(20), [{ payslipId, amountMinor: 666_667 }]);
  assert.deepEqual(cashBasis(books), { [WAGES]: 1_000_000 });
  assert.deepEqual(cashBasis(books, ago(55), ago(45)), { [WAGES]: 333_333 }, "each part in its own month");
  assert.deepEqual(cashBasis(books, ago(25), ago(15)), { [WAGES]: 666_667 });
  voidSalaryPayment(books.b, user, second);
  assert.deepEqual(cashBasis(books), { [WAGES]: 333_333 });
  const list = getReportDrilldown(books.b, user, { kind: "cash_pnl", accountId: WAGES });
  assert.deepEqual(list.rows.map((row) => [row.date, row.sourceLabel, row.debitMinor, row.creditMinor]), [[ago(50), "Salary payment", 333_333, 0]]);
  assert.match(list.rows[0].href!, /\/payroll\/payments\//);

  // One payment for several people is one row, without what each of them got.
  const pay = (name: string) => payslips.savePayslip(books.b, user, { employeeId: books.employee(name, 70_000), period: month(1), date: ago(12), autoPost: true, lines: [{ type: "earnings", description: "Basic salary", accountId: WAGES, amountMinor: 70_000 }] });
  books.pay(ago(10), [pay("Omar"), pay("Lina")].map((id) => ({ payslipId: id, amountMinor: 70_000 })));
  assert.deepEqual(cashBasis(books, ago(11), today), { [WAGES]: 140_000 });
  assert.deepEqual(getReportDrilldown(books.b, user, { kind: "cash_pnl", accountId: WAGES, dateFrom: ago(11) }).rows.map((row) => [row.description, row.name, row.netMinor]), [["2 payslips: Basic salary", "", 140_000]]);
});

test("cash basis: deductions and an advance taken back, to the last fil however it is paid", () => {
  const books = setUp("Cash basis deductions");
  books.capital("50000");
  const employee = books.employee("Sara", 100_001);
  saveAdvance(books.b, user, { employeeId: employee, date: ago(100), amountMinor: 20_003, monthlyDeductionMinor: null, deductFrom: month(2), bankAccountId: books.bank.id }, "post");
  const advanceId = books.sqlite.prepare("SELECT id FROM employee_advances").pluck().get() as string;
  assert.deepEqual(cashBasis(books), {}, "an advance is owed back, so it is no cost yet");
  const payslipId = payslips.savePayslip(books.b, user, {
    employeeId: employee, period: month(2), date: ago(60), autoPost: true,
    lines: [
      // A deduction first: the order of the lines makes no difference.
      { type: "deduction", description: "Parking fine", accountId: OTHER_INCOME, amountMinor: 1_111 },
      { type: "earnings", itemId: "item-basic-salary", description: "Basic salary", accountId: WAGES, amountMinor: 100_001 },
      { type: "earnings", description: "Tickets", accountId: PURCHASES, amountMinor: 33_333 },
      { type: "deduction", itemId: "item-advance-deduction", description: "Advance", accountId: "acct-employee-advances-1220", amountMinor: 20_003, advanceId },
    ],
  });
  const net = 100_001 + 33_333 - 1_111 - 20_003;
  const all = { [WAGES]: 100_001, [PURCHASES]: 33_333, [OTHER_INCOME]: 1_111 };
  assert.deepEqual(accrual(books), all);
  // Three parts that divide badly: each adds up on its own day, and together they are the payslip exactly.
  const parts = [[ago(50), 1], [ago(40), 37_407], [ago(30), net - 37_408]] as const;
  for (const [date, amountMinor] of parts) books.pay(date, [{ payslipId, amountMinor }]);
  const sums = { [WAGES]: 0, [PURCHASES]: 0, [OTHER_INCOME]: 0 } as Record<string, number>;
  for (const [date] of parts) for (const [id, amount] of Object.entries(cashBasis(books, date, date))) sums[id] += amount;
  assert.deepEqual(sums, all);
  assert.deepEqual(cashBasis(books), all, "the wage was earned in full; the advance went out earlier");
  // All of it: what left the bank for this employee is what the cash basis counts.
  assert.equal(20_003 + net, all[WAGES] + all[PURCHASES] - all[OTHER_INCOME]);
});

test("cash basis: every part of a payment adds up to what was paid when nothing else is on the payslip", () => {
  const books = setUp("Cash basis rounding");
  books.capital("50000");
  const lines = [[WAGES, 33_333], [PURCHASES, 33_333], ["acct-operating-expenses-6000", 33_335]] as const;
  const payslipId = payslips.savePayslip(books.b, user, { employeeId: books.employee("Omar", 33_333), period: month(1), date: ago(40), autoPost: true, lines: lines.map(([accountId, amountMinor]) => ({ type: "earnings", description: "Pay", accountId, amountMinor })) });
  let day = 39;
  for (const amountMinor of [50_000, 1, 2, 49_998]) {
    books.pay(ago(day), [{ payslipId, amountMinor }]);
    const counted = Object.values(cashBasis(books, ago(day), ago(day))).reduce((sum, amount) => sum + amount, 0);
    assert.equal(counted, amountMinor, `paid ${amountMinor}`);
    day -= 1;
  }
  assert.deepEqual(cashBasis(books), Object.fromEntries(lines));
});

test("cash basis: a payslip with nothing left to pay, and one paid before salary payments existed, count on their own date", () => {
  const books = setUp("Cash basis without a payment");
  books.capital("50000");
  const employee = books.employee("Lina", 50_000);
  saveAdvance(books.b, user, { employeeId: employee, date: ago(100), amountMinor: 50_000, monthlyDeductionMinor: null, deductFrom: month(2), bankAccountId: books.bank.id }, "post");
  const advanceId = books.sqlite.prepare("SELECT id FROM employee_advances").pluck().get() as string;
  payslips.savePayslip(books.b, user, {
    employeeId: employee, period: month(2), date: ago(60), autoPost: true,
    lines: [
      { type: "earnings", itemId: "item-basic-salary", description: "Basic salary", accountId: WAGES, amountMinor: 50_000 },
      { type: "deduction", itemId: "item-advance-deduction", description: "Advance", accountId: "acct-employee-advances-1220", amountMinor: 50_000, advanceId },
    ],
  });
  assert.deepEqual(cashBasis(books), { [WAGES]: 50_000 });
  const old = payslips.savePayslip(books.b, user, { employeeId: employee, period: month(1), date: ago(30), autoPost: true, lines: [{ type: "earnings", description: "Basic salary", accountId: WAGES, amountMinor: 50_000 }] });
  books.sqlite.prepare("UPDATE payslips SET settled_minor = 20000 WHERE id = ?").run(old);
  assert.deepEqual(cashBasis(books, ago(35), ago(25)), { [WAGES]: 20_000 });
  books.pay(ago(10), [{ payslipId: old, amountMinor: 30_000 }]);
  assert.deepEqual(cashBasis(books), { [WAGES]: 100_000 });
  payslips.savePayslip(books.b, user, { employeeId: employee, period: month(0), date: today, lines: [{ type: "earnings", description: "Basic salary", accountId: WAGES, amountMinor: 50_000 }] });
  assert.deepEqual(cashBasis(books), { [WAGES]: 100_000 }, "a draft counts nowhere");
});

test("forecast: money recorded with a date ahead moves on its day and is lost nowhere", () => {
  const books = setUp("Forecast ahead");
  books.capital("50000");
  const forecast = () => {
    const { summary, dailyLedger, inflows, outflows } = getCashFlowForecast(books.b, user, { horizonDays: 30 });
    return { start: summary.startingCashMinor, in: summary.totalInflowsMinor, out: summary.totalOutflowsMinor, closing: summary.projectedClosingCashMinor, dailyLedger, inflows, outflows };
  };
  const payslipId = payslips.savePayslip(books.b, user, { employeeId: books.employee("Ali", 1_000_000), period: month(1), date: ago(10), autoPost: true, lines: [{ type: "earnings", description: "Basic salary", accountId: WAGES, amountMinor: 1_000_000 }] });
  const billId = books.bill("2000", ago(20), { dueDate: ahead(10) });
  const invoiceId = books.invoice("1000", ago(20), { dueDate: ahead(10) });
  const before = forecast();
  assert.deepEqual([before.start, before.in, before.out, before.closing], [5_000_000, 105_000, 1_210_000, 3_895_000]);

  const salaryPayment = books.pay(ahead(3), [{ payslipId, amountMinor: 1_000_000 }]);
  books.payment("2100", ahead(4), { billId });
  books.receipt("1050", ahead(2), { invoiceId });
  const after = forecast();
  assert.deepEqual([after.start, after.in, after.out, after.closing], [5_000_000, 105_000, 1_210_000, 3_895_000]);
  assert.equal(after.closing, books.cashAt("9999-12-31"), "nothing is open any more, so the forecast ends where the ledger does");
  assert.deepEqual(after.dailyLedger.slice(1, 5).map((day) => day.netChangeMinor), [0, 105_000, -1_000_000, -210_000]);
  assert.deepEqual(after.outflows.map((item) => [item.dueDate, item.baseCarryingMinor]), [[ahead(3), 1_000_000], [ahead(4), 210_000]]);
  assert.match(after.outflows[0].href ?? "", new RegExp(`/payroll/payments/${salaryPayment}$`));

  // Between own accounts nothing comes in or goes out; an edited payment counts once.
  const second = books.account("Second", "AED");
  saveSalaryPayment(books.b, user, { id: salaryPayment, date: ahead(5), bankAccountId: second.id, lines: [{ payslipId, amountMinor: 900_000 }] }, "post");
  const edited = forecast();
  assert.equal(edited.dailyLedger[3].netChangeMinor, 0);
  assert.equal(edited.dailyLedger[5].netChangeMinor, -900_000);
  assert.equal(edited.closing, books.cashAt("9999-12-31") - 100_000, "100,000 of the salary is still to be paid");
  voidSalaryPayment(books.b, user, salaryPayment);
  assert.equal(forecast().closing, 3_895_000);
  // A past date is a report on that date: what came later is not in it.
  const past = getCashFlowForecast(books.b, user, { horizonDays: 30, asOfDate: ago(60) }).summary;
  assert.deepEqual([past.startingCashMinor, past.projectedClosingCashMinor], [5_000_000, 5_000_000]);
});

/** Foreign balances in the ageing, as the revaluation should see them. */
const foreignOpen = ({ b }: Books, date: string) => [...getReceivablesAging(b, user, date).rows, ...getPayablesAging(b, user, date).rows]
  .filter((row) => row.currency_code !== "AED").map((row) => [row.document_number, Math.abs(row.foreign_open_minor), Math.abs(row.base_carrying_minor)]).sort();
const revalued = ({ b }: Books, date: string, rate: string) => previewFxRevaluation(b, user, { date, rates: { USD: rate } });

test("FX revaluation sees the open documents of the ageing: notes count, and what a note cancelled does not", () => {
  const books = setUp("Revaluation and notes");
  const billId = books.bill("1000", ago(60), { currencyCode: "USD" });
  setFinancialLockDate(books.b, user, ago(55));
  const plan = getCancelPlan(books.b, user, "purchases", billId).outcomes.find((entry) => entry.choice === "cancel")!;
  assert.equal(plan.way, "note");
  assert.equal(revalued(books, ago(1), "3.8").netAdjustmentMinor, -20_000);
  cancelOrCorrectInvoice(books.b, user, "purchases", billId, { choice: "cancel", way: "note", reason: "Wrong supplier" });
  setFinancialLockDate(books.b, user, null);
  assert.deepEqual(revalued(books, today, "3.8").lines, [], "a cancelled bill is worth nothing at any rate");
  assert.throws(() => postFxRevaluation(books.b, user, { date: today, rates: { USD: "3.8" } }), /Nothing to revalue/);

  const invoiceId = books.invoice("500", ago(59), { currencyCode: "USD" });
  books.receipt("500", ago(58), { currencyCode: "USD", invoiceId });
  saveCreditNote(books.b, user, { customerId: books.customer, einvoiceReasonCode: "DL8.61.1.D", sourceInvoiceId: invoiceId, date: ago(20), taxDate: ago(20), reason: "Return", lines: books.line("200", { salesAccountId: SALES, taxCodeId: "tax-zero-rated-sales" }) } as never, "post");
  const partly = books.bill("300", ago(50), { currencyCode: "USD" });
  saveDebitNote(books.b, user, { supplierId: books.supplier, purchaseInvoiceId: partly, date: ago(20), taxDate: ago(20), currencyCode: "USD", lines: books.line("100", { expenseAccountId: PURCHASES, taxCodeId: "tax-out-of-scope" }) } as never, "post");
  books.payment("50", ago(45), { currencyCode: "USD" });
  for (const date of [ago(52), ago(21), today]) {
    assert.deepEqual(revalued(books, date, "3.8").lines.map((line) => [line.sourceNumber, line.foreignOpenMinor, line.carryingBaseMinor]).sort(), foreignOpen(books, date), date);
  }
  const kinds = Object.fromEntries(revalued(books, today, "3.8").lines.map((line) => [line.kind, line.adjustmentMinor]));
  // Customer credit of 200 at 3.6 costs 40 more; 200 still owed at 3.6 costs 40 more; 50 paid ahead is worth 10 more.
  assert.deepEqual(kinds, { customer_credit: -4_000, payable: -4_000, supplier_credit: 1_000 });
  const { netAdjustmentMinor } = postFxRevaluation(books.b, user, { date: today, rates: { USD: "3.8" } });
  assert.equal(netAdjustmentMinor, -7_000);
});

test("Overview: Posted sales is less credit notes, and a cancelled invoice is not counted", () => {
  const books = setUp("Posted sales");
  const invoiceId = books.invoice("1000", ago(20));
  books.receipt("1050", ago(19), { invoiceId });
  const { copyId } = cancelOrCorrectInvoice(books.b, user, "sales", invoiceId, { choice: "copy", way: "note", reason: "Wrong text" });
  const posted = (from?: string, to?: string) => { const { postedSalesBaseMinor, postedSalesCount } = getOverviewInvoiceMetrics(books.b, user, { from, to }); return [postedSalesBaseMinor, postedSalesCount]; };
  assert.deepEqual(posted(), [0, 0]);
  postInvoice(books.b, user, copyId!);
  assert.deepEqual(posted(), [105_000, 1]);
  assert.deepEqual(posted(ago(25), ago(15)), [105_000, 0], "the note is dated today, so the old month keeps the sale it had");
  assert.deepEqual(posted(today, today), [0, 1]);
  // A credit note for a part leaves the invoice in the count; a void one takes nothing off.
  const partly = books.invoice("200", ago(10));
  const note = saveCreditNote(books.b, user, { customerId: books.customer, einvoiceReasonCode: "DL8.61.1.D", sourceInvoiceId: partly, date: ago(9), taxDate: ago(9), reason: "Discount", lines: books.line("50", { salesAccountId: SALES, taxCodeId: "tax-uae-vat-5" }) } as never, "post") as unknown;
  assert.deepEqual(posted(), [120_750, 2]);
  voidCreditNote(books.b, user, typeof note === "string" ? note : (note as { id: string }).id);
  assert.deepEqual(posted(), [126_000, 2]);
});

test("Overview: Bank & cash is the balance today, as in the Financial summary beside it", () => {
  const books = setUp("Bank balance today");
  books.capital("50000");
  const payslipId = payslips.savePayslip(books.b, user, { employeeId: books.employee("Ali", 1_000_000), period: month(1), date: ago(10), autoPost: true, lines: [{ type: "earnings", description: "Basic salary", accountId: WAGES, amountMinor: 1_000_000 }] });
  books.pay(ahead(3), [{ payslipId, amountMinor: 1_000_000 }]);
  assert.equal(getBankBalance(books.b, user), 5_000_000);
  assert.equal(getBankBalance(books.b, user), getOverviewSummary(books.b, user, {}).assets.totalMinor);
  books.payment("100", today);
  assert.equal(getBankBalance(books.b, user), 4_990_000);
});

test("bank transactions report: a filter leaves out rows, not their amounts from the balance", () => {
  const books = setUp("Bank report filters");
  books.capital("50000");
  const payslipId = payslips.savePayslip(books.b, user, { employeeId: books.employee("Ali", 1_000_000), period: month(1), date: ago(30), autoPost: true, lines: [{ type: "earnings", description: "Basic salary", accountId: WAGES, amountMinor: 1_000_000 }] });
  books.receipt("200", ago(25));
  books.pay(ago(20), [{ payslipId, amountMinor: 1_000_000 }]);
  books.payment("300", ago(10));
  const report = (filters: object) => getAllBankTransactionsReport(books.b, user, { bankAccountId: books.bank.id, ...filters }).map((row) => [row.source_type, row.balance_minor]);
  assert.deepEqual(report({}), [["supplier_payment", 3_990_000], ["salary_payment", 4_020_000], ["receipt", 5_020_000], ["bank_transaction", 5_000_000]]);
  assert.deepEqual(report({ sourceType: "salary_payment" }), [["salary_payment", 4_020_000]]);
  assert.deepEqual(report({ sourceType: "salary_payment", dateFrom: ago(22) }), [["salary_payment", 4_020_000]]);
  assert.equal(report({ reconciled: "no" }).length, 4);
  assert.deepEqual(report({ reconciled: "yes" }), []);
});

test("the name on other money, and the supplier's TRN on a debit note, reach the VAT detail and the FTA audit file", () => {
  const books = setUp("Names and TRNs");
  books.capital("50000");
  const billId = books.bill("100", ago(20));
  saveDebitNote(books.b, user, { supplierId: books.supplier, purchaseInvoiceId: billId, date: ago(19), taxDate: ago(19), currencyCode: "AED", lines: books.line("40", { expenseAccountId: PURCHASES, taxCodeId: "tax-uae-vat-5-purchases" }) } as never, "post");
  saveBankTransaction(books.b, user, { bankAccountId: books.bank.id, date: ago(18), type: "money_out", contactName: "Petrol station", description: "Fuel", lines: [{ accountId: "acct-operating-expenses-6000", taxCodeId: "tax-uae-vat-5-purchases", description: "Fuel", amount: "105" }] } as never, "post");
  assert.deepEqual(getVatTransactionDetail(books.b, user, { party: "petrol" } as never).map((row) => (row as { party_name: string | null }).party_name), ["Petrol station"]);

  const abroad = createCustomer(books.b, user, { name: "Abroad", countryCode: "SA" } as never) as unknown;
  const abroadId = typeof abroad === "string" ? abroad : (abroad as { id: string }).id;
  books.sqlite.prepare("UPDATE customers SET country_code = 'SA' WHERE id = ?").run(abroadId);
  const invoiceId = createInvoice(books.b, user, { customerId: abroadId, invoiceDate: ago(15), taxDate: ago(15), dueDate: ago(15), currencyCode: "AED", lines: books.line("100", { salesAccountId: SALES, taxCodeId: "tax-zero-rated-sales" }) } as never, "post");
  saveCreditNote(books.b, user, { customerId: abroadId, einvoiceReasonCode: "DL8.61.1.D", sourceInvoiceId: invoiceId, date: ago(14), taxDate: ago(14), reason: "Return", lines: books.line("100", { salesAccountId: SALES, taxCodeId: "tax-zero-rated-sales" }) } as never, "post");
  const section = (name: string) => {
    const rows = generateFtaAuditFile(books.b, user, { dateFrom: ago(30), dateTo: today }).csvContent.split("\r\n").map((row) => row.split(",").map((cell) => cell.replaceAll('"', "")));
    return rows.slice(rows.findIndex(([first]) => first === `${name}Start`) + 2, rows.findIndex(([first]) => first === `${name}End`));
  };
  assert.deepEqual(section("PurData").map(([name, , trn]) => [name, trn]), [["Supplier", "100000000000003"], ["Supplier", "100000000000003"], ["Petrol station", ""]]);
  assert.deepEqual(section("SupData").map((row) => [row[0], row[11]]), [["Abroad", "SA"], ["Abroad", "SA"]]);
});

for (const [label, paidOn, applied] of [["an advance used on it", 85, true], ["a payment made for it", 5, false]] as const) {
  test(`payables ageing equals the ledger on every day after a foreign bill is corrected whose payment was voided: ${label}`, () => {
    const books = setUp(`Corrected after a void ${paidOn}`);
    const dollars = books.account("Dollar", "USD");
    const billId = applied ? books.bill("1000", ago(23), { currencyCode: "USD" }) : books.bill("1000", ago(40), { currencyCode: "USD" });
    const paymentId = books.payment("1000", ago(paidOn), { currencyCode: "USD", bankLedger: dollars.ledger, ...(applied ? {} : { billId }) });
    if (applied) applyPartyCredit(books.b, user, "supplier", { sourceKind: "payment", sourceId: paymentId, documentId: billId, amount: "1000" });
    voidSupplierPayment(books.b, user, paymentId);
    const { copyId } = cancelOrCorrectInvoice(books.b, user, "purchases", billId, { choice: "copy", way: "void", reason: "Wrong account" });
    postPurchaseInvoiceDoc(books.b, user, copyId!);
    for (let day = 90; day >= 0; day -= 1) assert.equal(getPayablesAging(books.b, user, ago(day)).tieOut.differenceMinor, 0, ago(day));
  });
}

test("a foreign bill whose payment had no exchange difference is still corrected on its own dates", () => {
  const books = setUp("Corrected on its dates");
  const billId = books.bill("1000", ago(20), { currencyCode: "USD" });
  voidSupplierPayment(books.b, user, books.payment("1000", ago(10), { currencyCode: "USD", billId }));
  const { copyId } = cancelOrCorrectInvoice(books.b, user, "purchases", billId, { choice: "copy", way: "void", reason: "Wrong account" });
  assert.equal(books.sqlite.prepare("SELECT invoice_date FROM purchase_invoices WHERE id = ?").pluck().get(copyId), ago(20));
});
