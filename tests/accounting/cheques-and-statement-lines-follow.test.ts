import assert from "node:assert/strict";
import { AsyncLocalStorage } from "node:async_hooks";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";

Object.assign(process.env, {
  ERP_DATA_DIR: mkdtempSync(path.join(tmpdir(), "modern-erp-follow-")),
  BETTER_AUTH_SECRET: "cheques-and-statement-lines-secret",
  NODE_ENV: "test",
});

// A cheque follows its invoice to the corrected copy, and a statement line is matched to the money recorded from it.
// The server actions run in a minimal request scope with a stubbed session, as in read-only-account-actions.test.ts.
(globalThis as { AsyncLocalStorage?: unknown }).AsyncLocalStorage = AsyncLocalStorage;
const { workAsyncStorage } = await import("next/dist/server/app-render/work-async-storage.external.js");
const { workUnitAsyncStorage } = await import("next/dist/server/app-render/work-unit-async-storage.external.js");
const { auth } = await import("../../src/core/auth/auth");
const { getTrustedOrigins } = await import("../../src/core/config/app-url");
const { seedDemoData } = await import("../../src/core/db/seed");
const { createBusiness } = await import("../../src/core/businesses/business-service");
const { getBusinessDb } = await import("../../src/core/db/business");
const { reconcileBusinessDatabase } = await import("../../src/core/db/reconciliation");
const { getBusinessTodayIso } = await import("../../src/core/format");
const { addDaysIso } = await import("../../src/core/dates");
const { createCustomer } = await import("../../src/modules/customers/customer-service");
const { createSupplier } = await import("../../src/modules/suppliers/supplier-service");
const { createInvoice, deleteInvoice, postInvoice } = await import("../../src/modules/sales-invoices/invoice-service");
const { deletePurchaseInvoice, postPurchaseInvoiceDoc, savePurchaseInvoice } = await import("../../src/modules/purchase-invoices/purchase-invoice-service");
const { createReceipt, receiptConfig, voidReceipt } = await import("../../src/modules/receipts/receipt-service");
const { supplierPaymentConfig, createSupplierPayment, voidSupplierPayment } = await import("../../src/modules/supplier-payments/supplier-payment-service");
const { getOpenState } = await import("../../src/modules/settlement/settlement-service");
const { getCreditState } = await import("../../src/modules/settlement/party-credit-service");
const { cancelOrCorrectInvoice, getCancelPlan } = await import("../../src/modules/documents/engine/cancel-or-correct");
const { saveBankAccount } = await import("../../src/modules/banking/bank-account-service");
const cheques = await import("../../src/modules/banking/pdc-service");
const { listHeldCheques } = await import("../../src/modules/banking/invoice-cheques");
const { importBankStatement } = await import("../../src/modules/banking/statement-service");
const { confirmStatementMatch, findReconciliationOfRecord } = await import("../../src/modules/banking/matching-service");
const { completeReconciliation, startReconciliation } = await import("../../src/modules/banking/reconciliation-service");
const { saveEmployee } = await import("../../src/modules/payroll/services/employee-service");
const { savePayslip } = await import("../../src/modules/payroll/services/payslip-service");
const { recordAdvanceRepayment, saveAdvance, voidAdvanceRepayment } = await import("../../src/modules/payroll/services/advance-service");
const { saveSalaryPayment } = await import("../../src/modules/payroll/services/salary-payment-service");
const { createReceiptAction } = await import("../../src/modules/receipts/actions");
const { createSupplierPaymentAction } = await import("../../src/modules/supplier-payments/actions");
const { createRefundAction } = await import("../../src/modules/settlement/refund-actions");
const { recordAdvanceRepaymentsAction, saveSalaryPaymentAction } = await import("../../src/modules/payroll/actions/payroll-actions");

const seeded = await seedDemoData();
const user = seeded.admin.id;
const today = getBusinessTodayIso();
const ago = (days: number) => addDaysIso(today, -days);
const lastMonth = addDaysIso(`${today.slice(0, 7)}-01`, -1).slice(0, 7);

const b = createBusiness({ name: "Cheques and lines", country: "United Arab Emirates", currency: "AED", financialYearStartMonth: 1 }, user).id;
const { sqlite } = getBusinessDb(b, user);
sqlite.prepare("UPDATE business_tax_settings SET vat_registered = 1, default_supply_emirate = 'dubai'").run();
const bankId = saveBankAccount(b, user, { name: "Main", currencyCode: "AED" } as never) as string;
const otherBankId = saveBankAccount(b, user, { name: "Other", currencyCode: "AED" } as never) as string;
const ledgerOf = (id: string) => sqlite.prepare("SELECT ledger_account_id FROM bank_accounts WHERE id = ?").pluck().get(id) as string;
const idOf = (made: unknown) => (typeof made === "string" ? made : (made as { id: string }).id);
const customer = idOf(createCustomer(b, user, { name: "Customer" }));
const supplier = idOf(createSupplier(b, user, { name: "Supplier" }));
const line = (price: string, extra: object) => [{ description: "Work", quantity: "1", unitPrice: price, discountType: "none", discountValue: "0", ...extra }];
const invoice = (price: string, date = ago(20)) => createInvoice(b, user, { customerId: customer, invoiceDate: date, taxDate: date, dueDate: date, currencyCode: "AED", lines: line(price, { salesAccountId: "acct-sales-4000", taxCodeId: "tax-uae-vat-5" }) } as never, "post") as string;
let bills = 0;
const bill = (price: string, date = ago(20)) => idOf(savePurchaseInvoice(b, user, { supplierId: supplier, supplierInvoiceNumber: `S-${++bills}`, invoiceDate: date, taxDate: date, dueDate: date, currencyCode: "AED", lines: line(price, { expenseAccountId: "acct-purchases-6100", taxCodeId: "tax-uae-vat-5-purchases" }) } as never, "post"));
const sides = {
  sales: { make: invoice, post: (id: string) => postInvoice(b, user, id), remove: (id: string) => deleteInvoice(b, user, id), number: (id: string) => sqlite.prepare("SELECT invoice_number FROM sales_invoices WHERE id = ?").pluck().get(id), config: receiptConfig, party: "customer" },
  purchases: { make: bill, post: (id: string) => postPurchaseInvoiceDoc(b, user, id), remove: (id: string) => deletePurchaseInvoice(b, user, id), number: (id: string) => sqlite.prepare("SELECT internal_number FROM purchase_invoices WHERE id = ?").pluck().get(id), config: supplierPaymentConfig, party: "supplier" },
} as const;
type Side = keyof typeof sides;

let chequeNumber = 100;
const chequeInput = (side: Side, invoiceId: string, amount: string) => ({
  direction: side === "sales" ? "receivable" as const : "payable" as const, chequeNumber: String(++chequeNumber), issueDate: ago(15), maturityDate: ago(10), bankAccountId: bankId, amount,
  ...(side === "sales" ? { customerId: customer, salesInvoiceId: invoiceId } : { supplierId: supplier, purchaseInvoiceId: invoiceId }),
});
const cheque = (side: Side, invoiceId: string, amount: string) => cheques.createPdc(b, user, chequeInput(side, invoiceId, amount) as never);
/** A received cheque goes to the bank; one of ours just waits until it is paid. */
const deposit = (side: Side, id: string) => { if (side === "sales") cheques.depositPdc(b, user, id, ago(10)); };
const chequeNow = (id: string) => cheques.getPdc(b, user, id)!;
const correct = (side: Side, id: string) => cancelOrCorrectInvoice(b, user, side, id, { choice: "copy", way: "void", reason: "Wrong text" }).copyId!;

for (const side of ["sales", "purchases"] as const) {
  const { make, post, remove, number, config, party } = sides[side];

  test(`${side}: every cheque not paid yet goes to the corrected copy and settles it when its money moves`, () => {
    const id = make("300");
    const held = cheque(side, id, "100"), deposited = cheque(side, id, "115"), cancelled = cheque(side, id, "50");
    deposit(side, deposited);
    cheques.cancelPdc(b, user, cancelled);
    const plan = getCancelPlan(b, user, side, id);
    const lines = plan.outcomes.find((entry) => entry.choice === "copy" && entry.way === "void")!.lines;
    assert.ok(lines.includes(`Cheques ${chequeNow(held).pdcNumber}, ${chequeNow(deposited).pdcNumber} and ${chequeNow(cancelled).pdcNumber} go to the copy.`), lines.join(" "));
    assert.ok(!plan.outcomes.filter((entry) => entry.choice === "cancel").some((entry) => entry.lines.join(" ").includes("Cheque")));

    const copy = correct(side, id);
    assert.deepEqual([held, deposited, cancelled].map((entry) => chequeNow(entry).invoiceNumber), [number(copy), number(copy), number(copy)]);
    assert.match(sqlite.prepare("SELECT summary FROM activity_logs WHERE entity_id = ? ORDER BY rowid DESC LIMIT 1").pluck().get(held) as string, new RegExp(`from ${number(id)} to its corrected copy ${number(copy)}`));
    // The held one can still be corrected while the copy is a draft.
    cheques.updatePdc(b, user, held, { ...chequeInput(side, copy, "110") } as never);
    assert.equal(chequeNow(held).amountMinor, 11_000);

    post(copy);
    deposit(side, held);
    cheques.clearPdc(b, user, held, ago(5));
    cheques.clearPdc(b, user, deposited, ago(5));
    assert.equal(getOpenState(sqlite, config, copy)!.foreign_open_minor, 31_500 - 11_000 - 11_500);
    for (const entry of [held, deposited]) assert.equal(getCreditState(sqlite, party, "payment", chequeNow(entry).settlementId!)!.unallocatedMinor, 0);
    assert.ok(Object.values(reconcileBusinessDatabase(sqlite)).every((count) => count === 0));
  });

  test(`${side}: the invoice names the cheques that will settle it, until they clear, bounce or are cancelled`, () => {
    const column = side === "sales" ? "sales_invoice_id" as const : "purchase_invoice_id" as const;
    const id = make("300"), other = make("100");
    const held = cheque(side, id, "100"), deposited = cheque(side, id, "115"), cancelled = cheque(side, id, "50"), elsewhere = cheque(side, other, "105");
    deposit(side, deposited);
    cheques.cancelPdc(b, user, cancelled);
    const on = (invoiceId: string) => (listHeldCheques(b, user, column, invoiceId).get(invoiceId) ?? []).map((entry) => [entry.id, entry.status, entry.amountMinor]);
    assert.deepEqual(on(id), [[held, "held", 10_000], [deposited, side === "sales" ? "deposited" : "held", 11_500]]);
    const all = listHeldCheques(b, user, column);
    assert.deepEqual([all.get(id)?.length, all.get(other)?.map((entry) => entry.id)], [2, [elsewhere]]);
    assert.equal(all.get(other)![0].href, `/b/${b}/banking/pdcs/${elsewhere}`);
    cheques.clearPdc(b, user, deposited, ago(5));
    assert.deepEqual(on(id).map(([entry]) => entry), [held]);
    deposit(side, held);
    cheques.bouncePdc(b, user, held, "No money", ago(5));
    assert.deepEqual(on(id), []);
  });

  test(`${side}: a cheque clears while the copy is a draft, and a deleted copy gives its cheques back`, () => {
    const id = make("300");
    const clears = cheque(side, id, "315"), waits = cheque(side, id, "20");
    deposit(side, clears);
    const copy = correct(side, id);
    cheques.clearPdc(b, user, clears, ago(5));
    assert.equal(chequeNow(clears).status, "cleared");
    assert.equal(getCreditState(sqlite, party, "payment", chequeNow(clears).settlementId!)!.unallocatedMinor, 31_500, "the money waits as credit");
    remove(copy);
    assert.deepEqual([clears, waits].map((entry) => chequeNow(entry).invoiceNumber), [number(id), number(id)]);
  });
}

for (const side of ["sales", "purchases"] as const) {
  const { make, post, remove, number, config } = sides[side];
  const again = (id: string) => { if (side === "sales") cheques.depositPdc(b, user, id, ago(4)); else cheques.reopenPdc(b, user, id); };
  const open = (id: string) => getOpenState(sqlite, config, id)!.foreign_open_minor;

  test(`${side}: a cheque that bounced or came back goes to the copy, is taken up again and pays it`, () => {
    const id = make("300");
    const failed = cheque(side, id, "315");
    deposit(side, failed);
    cheques.bouncePdc(b, user, failed, "No funds", ago(9));
    const lines = getCancelPlan(b, user, side, id).outcomes.find((entry) => entry.choice === "copy" && entry.way === "void")!.lines;
    assert.ok(lines.includes(`Cheque ${chequeNow(failed).pdcNumber} goes to the copy.`), lines.join(" "));
    const copy = correct(side, id);
    assert.deepEqual([chequeNow(failed).invoiceNumber, chequeNow(failed).status], [number(copy), "bounced"]);
    post(copy);
    again(failed);
    cheques.clearPdc(b, user, failed, ago(3));
    assert.equal(open(copy), 0);
    assert.ok(Object.values(reconcileBusinessDatabase(sqlite)).every((count) => count === 0));

    const second = make("20"), back = cheque(side, second, "21");
    deposit(side, back);
    cheques.bouncePdc(b, user, back, "No funds", ago(9));
    remove(correct(side, second));
    assert.equal(chequeNow(back).invoiceNumber, number(second), "a deleted copy gives it back");
  });

  test(`${side}: a cheque paid before the invoice was corrected follows once its money is taken back`, () => {
    const id = make("300");
    const paid = cheque(side, id, "315"), other = cheque(side, make("10"), "10.50");
    deposit(side, paid);
    deposit(side, other);
    for (const entry of [paid, other]) cheques.clearPdc(b, user, entry, ago(8));
    // Something is received on it, so a credit note cancels the sales invoice.
    const first = cancelOrCorrectInvoice(b, user, side, id, { choice: "copy", way: side === "sales" ? "note" : "void", reason: "Wrong text" }).copyId!;
    assert.equal(chequeNow(paid).invoiceNumber, number(id), "paid, it stays with what it paid");
    post(first);
    // The money is on that copy now, so a credit note cancels it as well.
    const copy = side === "sales" ? cancelOrCorrectInvoice(b, user, side, first, { choice: "copy", way: "note", reason: "Wrong text" }).copyId! : correct(side, first);
    const voidPaid = (entry: string) => (side === "sales" ? voidReceipt : voidSupplierPayment)(b, user, chequeNow(entry).settlementId!);
    voidPaid(paid);
    assert.equal(chequeNow(paid).invoiceNumber, number(copy), "the copy of the copy");
    const otherInvoice = chequeNow(other).invoiceNumber;
    voidPaid(other);
    assert.equal(chequeNow(other).invoiceNumber, otherInvoice, "nothing to follow");
    post(copy);
    cheques.clearPdc(b, user, paid, ago(3));
    assert.equal(open(copy), 0);
  });
}

test("a cheque also follows a paid invoice that a credit note cancels", () => {
  const id = invoice("300");
  createReceipt(b, user, { customerId: customer, date: ago(19), bankAccountId: ledgerOf(bankId), amount: "215", currencyCode: "AED", allocations: [{ invoiceId: id, amount: "215" }] } as never);
  const rest = cheque("sales", id, "100");
  const { copyId } = cancelOrCorrectInvoice(b, user, "sales", id, { choice: "copy", way: "note", reason: "Wrong text" });
  assert.equal(chequeNow(rest).salesInvoiceId, copyId);
  deleteInvoice(b, user, copyId!);
  assert.equal(chequeNow(rest).salesInvoiceId, id);
  const second = cancelOrCorrectInvoice(b, user, "sales", id, { choice: "copy", way: "none", reason: "Again" }).copyId;
  assert.equal(chequeNow(rest).salesInvoiceId, second);
});

// ---------------------------------------------------------------- statement lines

(auth.api as unknown as { getSession: () => Promise<unknown> }).getSession = async () => ({ user: { id: user, name: "Admin", email: "admin@demo.local", status: "active" }, session: { id: "s", userId: user } });
const origin = getTrustedOrigins()[0] ?? "http://localhost:3000";
/** Runs a server action; the redirect after a save is its success. */
async function run(action: () => Promise<{ error?: string } | undefined | void>) {
  const workStore = { route: "/test", incrementalCache: {}, forceStatic: false, dynamicShouldError: false };
  const requestStore = { type: "request", phase: "action", headers: new Headers({ origin }) };
  try {
    const result = await workAsyncStorage.run(workStore as never, () => workUnitAsyncStorage.run(requestStore as never, action));
    assert.equal(result?.error, undefined);
  } catch (error) {
    if (!String((error as { digest?: string }).digest).startsWith("NEXT_REDIRECT")) throw error;
  }
}
let statements = 0;
function statementLine(amount: string) {
  const text = `Line ${++statements}`;
  importBankStatement(b, user, bankId, `s${statements}.csv`, `Date,Description,Reference,Amount\n${ago(3)},${text},R${statements},${amount}`, { date: "Date", description: "Description", reference: "Reference", amount: "Amount" } as never);
  return sqlite.prepare("SELECT id FROM bank_statement_lines WHERE description = ?").pluck().get(text) as string;
}
const lineNow = (id: string) => Object.values(sqlite.prepare("SELECT match_status, matched_source_type FROM bank_statement_lines WHERE id = ?").get(id) as object);
const money = (amount: string, extra: object = {}) => ({ date: ago(3), bankAccountId: ledgerOf(bankId), amount, currencyCode: "AED", reference: "", description: "", allocations: [], ...extra });
const isNow = (id: string, sourceType: string | null) => assert.deepEqual(lineNow(id), sourceType ? ["matched", sourceType] : ["unmatched", null]);

test("a receipt, a payment and a refund recorded from a statement line are matched to it", async () => {
  const received = statementLine("100.00"), paid = statementLine("-70.00"), back = statementLine("-30.00"), fromSupplier = statementLine("25.00");
  await run(() => createReceiptAction(b, { ...money("100"), customerId: customer, statementLineId: received }));
  isNow(received, "receipt");
  await run(() => createSupplierPaymentAction(b, { ...money("70"), supplierId: supplier, statementLineId: paid }));
  isNow(paid, "supplier_payment");
  const receiptId = createReceipt(b, user, { ...money("30"), customerId: customer } as never).id;
  await run(() => createRefundAction(b, "customer", { ...money("30"), partyId: customer, lines: [{ sourceKind: "payment", sourceId: receiptId, amount: "30" }], statementLineId: back }));
  isNow(back, "customer_refund");
  const paymentId = createSupplierPayment(b, user, { ...money("25"), supplierId: supplier } as never).id;
  await run(() => createRefundAction(b, "supplier", { ...money("25"), partyId: supplier, lines: [{ sourceKind: "payment", sourceId: paymentId, amount: "25" }], statementLineId: fromSupplier }));
  isNow(fromSupplier, "supplier_refund");
});

test("another amount, account or direction, or a line already matched, leaves the line as it is; the money is saved all the same", async () => {
  const id = statementLine("200.00");
  const receipts = () => sqlite.prepare("SELECT COUNT(*) FROM receipts").pluck().get() as number;
  const before = receipts();
  await run(() => createReceiptAction(b, { ...money("199.99"), customerId: customer, statementLineId: id }));
  await run(() => createReceiptAction(b, { ...money("200"), bankAccountId: ledgerOf(otherBankId), customerId: customer, statementLineId: id }));
  await run(() => createSupplierPaymentAction(b, { ...money("200"), supplierId: supplier, statementLineId: id }));
  await run(() => createReceiptAction(b, { ...money("200"), customerId: customer }));
  await run(() => createReceiptAction(b, { ...money("200"), customerId: customer, statementLineId: "not-a-line" }));
  isNow(id, null);
  await run(() => createReceiptAction(b, { ...money("200"), customerId: customer, statementLineId: id }));
  const matched = sqlite.prepare("SELECT matched_source_id FROM bank_statement_lines WHERE id = ?").pluck().get(id);
  isNow(id, "receipt");
  await run(() => createReceiptAction(b, { ...money("200"), customerId: customer, statementLineId: id }));
  assert.equal(sqlite.prepare("SELECT matched_source_id FROM bank_statement_lines WHERE id = ?").pluck().get(id), matched);
  assert.equal(receipts(), before + 6);
});

test("salaries and an advance paid back are matched too; a draft salary payment is not", async () => {
  const employee = (name: string) => saveEmployee(b, user, { name, joiningDate: "2020-01-01", payItems: [{ itemId: "item-basic-salary", amountMinor: 100_000 }] } as never);
  const people = [employee("Ali"), employee("Sara")];
  const lines = people.map((employeeId) => ({ payslipId: savePayslip(b, user, { employeeId, period: lastMonth, date: ago(4), autoPost: true, lines: [{ type: "earnings", description: "Basic salary", accountId: "acct-salaries-expense-6100", amountMinor: 100_000 }] }), amountMinor: 50_000 }));
  const salary = (statementLineId: string, extra: object = {}) => ({ date: ago(3), bankAccountId: bankId, lines, statementLineId, ...extra });
  const draft = statementLine("-1000.00"), together = statementLine("-1000.00");
  await run(() => saveSalaryPaymentAction(b, salary(draft), "draft"));
  isNow(draft, null);
  await run(() => saveSalaryPaymentAction(b, salary(together), "post"));
  isNow(together, "salary_payment");
  // One payment per employee, one line at the bank after all: the line covers both.
  await run(() => saveSalaryPaymentAction(b, salary(draft, { separately: true }), "post"));
  isNow(draft, "multiple");

  saveAdvance(b, user, { employeeId: people[0], date: ago(10), amountMinor: 40_000, monthlyDeductionMinor: null, deductFrom: today.slice(0, 7), bankAccountId: bankId }, "post");
  const advanceId = sqlite.prepare("SELECT id FROM employee_advances").pluck().get() as string;
  const repaid = statementLine("150.00");
  await run(() => recordAdvanceRepaymentsAction(b, { date: ago(3), bankAccountId: bankId, reference: "", lines: [{ advanceId, amountMinor: 15_000 }], statementLineId: repaid }));
  isNow(repaid, "employee_advance_repayment");

  // Two advances handed back in one transfer.
  saveAdvance(b, user, { employeeId: people[0], date: ago(9), amountMinor: 20_000, monthlyDeductionMinor: null, deductFrom: today.slice(0, 7), bankAccountId: bankId }, "post");
  const second = sqlite.prepare("SELECT id FROM employee_advances WHERE id <> ?").pluck().get(advanceId) as string;
  const both = statementLine("120.00");
  await run(() => recordAdvanceRepaymentsAction(b, { date: ago(3), bankAccountId: bankId, reference: "", lines: [{ advanceId, amountMinor: 5_000 }, { advanceId: second, amountMinor: 7_000 }], statementLineId: both }));
  isNow(both, "multiple");
});

test("an advance and a salary payment keep their bank line on any date up to its own, as receipts do; another amount or a later date opens it", () => {
  const employeeId = saveEmployee(b, user, { name: "Omar", joiningDate: "2020-01-01", payItems: [{ itemId: "item-basic-salary", amountMinor: 100_000 }] } as never);
  const bank = saveBankAccount(b, user, { name: "Dates", currencyCode: "AED" } as never) as string;
  const lineAt = (amount: string) => {
    const text = `Dates ${++statements}`;
    importBankStatement(b, user, bank, `d${statements}.csv`, `Date,Description,Amount\n${ago(3)},${text},${amount}`, { date: "Date", description: "Description", amount: "Amount" } as never);
    return sqlite.prepare("SELECT id FROM bank_statement_lines WHERE description = ?").pluck().get(text) as string;
  };
  const terms = { employeeId, date: ago(5), amountMinor: 30_000, monthlyDeductionMinor: null, deductFrom: today.slice(0, 7), bankAccountId: bank };
  const advanceId = saveAdvance(b, user, terms, "post");
  const payslipId = savePayslip(b, user, { employeeId, period: lastMonth, date: ago(6), autoPost: true, lines: [{ type: "earnings", description: "Basic salary", accountId: "acct-salaries-expense-6100", amountMinor: 100_000 }] });
  const salary = { date: ago(5), bankAccountId: bank, reference: null, notes: null };
  const [salaryId] = [saveSalaryPayment(b, user, { ...salary, lines: [{ payslipId, amountMinor: 50_000 }] } as never, "post")].flat() as string[];
  const change = {
    employee_advance: (date: string, more = 0) => saveAdvance(b, user, { ...terms, id: advanceId, date, amountMinor: 30_000 + more }, "post"),
    salary_payment: (date: string, more = 0) => saveSalaryPayment(b, user, { ...salary, id: salaryId, date, lines: [{ payslipId, amountMinor: 50_000 + more }] } as never, "post"),
  };
  for (const [type, id, amount] of [["employee_advance", advanceId, "-300.00"], ["salary_payment", salaryId, "-500.00"]] as const) {
    const lineId = lineAt(amount);
    const match = () => { confirmStatementMatch(b, user, lineId, type, id); isNow(lineId, type); };
    match();
    change[type](ago(4)); isNow(lineId, type);
    change[type](ago(5)); isNow(lineId, type);
    change[type](ago(3)); isNow(lineId, type);
    change[type](ago(2)); isNow(lineId, null);
    match();
    change[type](ago(4)); isNow(lineId, type);
    change[type](ago(4), 1_000); isNow(lineId, null);
    change[type](ago(4)); match();
  }

  // Reconciled, the day is held in both directions. A repayment is found by its own id: its page is the advance's.
  recordAdvanceRepayment(b, user, advanceId, { date: ago(3), amountMinor: 10_000, bankAccountId: bank, reference: "" });
  const repaymentId = sqlite.prepare("SELECT id FROM employee_advance_repayments WHERE advance_id = ?").pluck().get(advanceId) as string;
  const back = lineAt("100.00");
  assert.equal(findReconciliationOfRecord(b, user, repaymentId), null);
  confirmStatementMatch(b, user, back, "employee_advance_repayment", repaymentId);
  const id = startReconciliation(b, user, bank, { statementDate: ago(3), statementEndingBalance: "-700.00" });
  completeReconciliation(b, user, bank, id);
  for (const date of [ago(5), ago(3)]) for (const type of ["employee_advance", "salary_payment"] as const) assert.throws(() => change[type](date), /^Error: Date, account and amount can't be changed\. It is in the reconciliation of/);
  assert.throws(() => voidAdvanceRepayment(b, user, repaymentId), /It is in the reconciliation of .* Undo that first/);
  assert.equal(findReconciliationOfRecord(b, user, repaymentId)?.id, id);
});
