import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { approvalTest } from "../support/approvals";
import { createElement } from "react";
import { renderNode } from "../support/render-node";

// A refund is a document like a receipt or payment: several credits in one,
// edited and voided the same way, approved by the rules of payments (money out
// to a customer) and receipts (money back from a supplier), matched on the
// bank statement. And an invoice that a credit note cancelled stays settled
// when the money on it is taken off.

Object.assign(process.env, {
  ERP_DATA_DIR: mkdtempSync(path.join(tmpdir(), "modern-erp-refunds-")),
  BETTER_AUTH_SECRET: "refunds-test-secret",
  NODE_ENV: "test",
});

const { seedDemoData } = await import("../../src/core/db/seed");
const { getBusinessDb } = await import("../../src/core/db/business");
const { reconcileBusinessDatabase } = await import("../../src/core/db/reconciliation");
const { createAndAddBusinessUser } = await import("../../src/core/permissions/membership-service");
const { createCustomer } = await import("../../src/modules/customers/customer-service");
const { createSupplier } = await import("../../src/modules/suppliers/supplier-service");
const invoices = await import("../../src/modules/sales-invoices/invoice-service");
const bills = await import("../../src/modules/purchase-invoices/purchase-invoice-service");
const receipts = await import("../../src/modules/receipts/receipt-service");
const payments = await import("../../src/modules/supplier-payments/supplier-payment-service");
const { cancelInvoiceWithCreditNote, saveCreditNote, voidCreditNote } = await import("../../src/modules/sales-credit-notes/credit-note-service");
const { saveDebitNote, voidDebitNote } = await import("../../src/modules/debit-notes/debit-note-service");
const { getCreditActivity, getCreditState, removeCreditAllocation } = await import("../../src/modules/settlement/party-credit-service");
const refunds = await import("../../src/modules/settlement/refund-service");
const { getRefundFormData, refundToInput } = await import("../../src/modules/settlement/refund-form-data");
const { saveApprovalRule } = await import("../../src/modules/approvals/approval-policy");
const { approveDocumentRequest, listApprovalRequests, rejectDocumentRequest, withdrawApprovalRequest } = await import("../../src/modules/approvals/approval-service");
const { getAccountingSettings, updateInvoiceNumbering } = await import("../../src/modules/accounting/services/accounting-settings-service");
const { setFinancialLockDate } = await import("../../src/modules/accounting/services/financial-lock-service");
const { getReceivablesAging, getPayablesAging } = await import("../../src/modules/reports/aging-service");
const { saveExchangeRate } = await import("../../src/modules/currency/exchange-rate");
const { saveBankAccount } = await import("../../src/modules/banking/bank-account-service");
const { importBankStatement } = await import("../../src/modules/banking/statement-service");
const { confirmStatementMatch, listUnmatchedMovements, suggestMatches } = await import("../../src/modules/banking/matching-service");
const { getAllBankTransactionsReport, getSourceBankingStatus } = await import("../../src/modules/banking/banking-report-service");
const { completeReconciliation, getReconciliationSnapshot, startReconciliation } = await import("../../src/modules/banking/reconciliation-service");
const { searchBusiness } = await import("../../src/modules/search/search-service");

const seeded = await seedDemoData();
const b = seeded.business.id;
const u = seeded.admin.id;
const { sqlite } = getBusinessDb(b, u);
const pluck = <T>(sql: string, ...params: unknown[]) => sqlite.prepare(sql).pluck().get(...params) as T;
const income = pluck<string>("SELECT id FROM accounts WHERE type = 'income' LIMIT 1");
const expense = pluck<string>("SELECT id FROM accounts WHERE type = 'expense' LIMIT 1");
const ar = pluck<string>("SELECT accounts_receivable_account_id FROM business_accounting_settings");
const ap = pluck<string>("SELECT accounts_payable_account_id FROM business_accounting_settings");
const newBank = (name: string, currencyCode = "AED") => {
  const id = saveBankAccount(b, u, { name, currencyCode } as never) as unknown as string;
  return { id, ledger: pluck<string>("SELECT ledger_account_id FROM bank_accounts WHERE id = ?", id) };
};
const main = newBank("Refunds main");
const second = newBank("Refunds second");
const dollars = newBank("Refunds dollars", "USD");
const RATES = { "3.600000": "2026-03-01", "3.700000": "2026-03-02", "3.672500": "2026-03-03" } as const;
for (const [rateToBase, rateDate] of Object.entries(RATES)) saveExchangeRate(b, u, { currencyCode: "USD", rateDate, rateToBase, source: "Manual" });
const usd = (rate: keyof typeof RATES) => ({ currencyCode: "USD", exchangeRateToBase: rate, exchangeRateDate: RATES[rate], exchangeRateSource: "Manual" as const });

const DAY = "2026-03-10";
const LATER = "2026-03-20";
const idOf = (value: unknown) => (typeof value === "string" ? value : (value as { id: string }).id);
const customer = (name: string) => idOf(createCustomer(b, u, { name: `${name} ${randomUUID().slice(0, 4)}` } as never));
const supplier = (name: string) => idOf(createSupplier(b, u, { name: `${name} ${randomUUID().slice(0, 4)}` } as never));
const line = (unitPrice: string) => ({ description: "Work", quantity: "1", unitPrice, taxCodeId: "tax-out-of-scope" });
const invoice = (customerId: string, amount: string, extra: object = {}) =>
  idOf(invoices.createInvoice(b, u, { customerId, invoiceDate: DAY, dueDate: DAY, lines: [{ ...line(amount), salesAccountId: income }], ...extra } as never, "post"));
const bill = (supplierId: string, amount: string, extra: object = {}) =>
  idOf(bills.savePurchaseInvoice(b, u, { supplierId, supplierInvoiceNumber: randomUUID().slice(0, 8), invoiceDate: DAY, dueDate: DAY, lines: [{ ...line(amount), expenseAccountId: expense }], ...extra } as never, "post"));
const pays = (customerId: string, amount: string, invoiceIds: string[] = [], extra: object = {}) =>
  receipts.createReceipt(b, u, { customerId, date: DAY, bankAccountId: main.ledger, amount, currencyCode: "AED", allocations: invoiceIds.map((invoiceId) => ({ invoiceId, amount })), ...extra } as never);
const paysSupplier = (supplierId: string, amount: string, invoiceIds: string[] = [], extra: object = {}) =>
  payments.createSupplierPayment(b, u, { supplierId, date: DAY, bankAccountId: main.ledger, amount, currencyCode: "AED", allocations: invoiceIds.map((invoiceId) => ({ invoiceId, amount })), ...extra } as never);
const creditNote = (customerId: string, sourceInvoiceId: string, amount: string, extra: object = {}) =>
  idOf(saveCreditNote(b, u, { customerId, einvoiceReasonCode: "DL8.61.1.D", sourceInvoiceId, date: LATER, reason: "Returned", lines: [{ ...line(amount), salesAccountId: income }], ...extra } as never, "post"));
const debitNote = (supplierId: string, purchaseInvoiceId: string, amount: string) =>
  idOf(saveDebitNote(b, u, { supplierId, purchaseInvoiceId, date: LATER, lines: [{ ...line(amount), expenseAccountId: expense }] } as never, "post"));
const from = (sourceKind: "payment" | "note", sourceId: string, amount: string) => ({ sourceKind, sourceId, amount });
const refund = (side: "customer" | "supplier", lines: ReturnType<typeof from>[], extra: object = {}, userId = u) =>
  refunds.createRefund(b, userId, side, { date: LATER, bankAccountId: main.ledger, lines, ...extra } as never);

const left = (side: "customer" | "supplier", kind: "payment" | "note", id: string) => getCreditState(sqlite, side, kind, id)!.unallocatedMinor;
const owed = (invoiceId: string) => invoices.getInvoice(b, u, invoiceId)!.balanceMinor;
const owedOnBill = (billId: string) => bills.listPurchaseInvoices(b, u, {}).find((row) => row.id === billId)!.balanceMinor;
const balance = (accountId: string) => pluck<number>("SELECT COALESCE(SUM(debit_minor - credit_minor), 0) FROM journal_lines WHERE account_id = ?", accountId);
const partyBalance = (column: "customer_id" | "supplier_id", id: string) => pluck<number>(`SELECT COALESCE(SUM(debit_minor - credit_minor), 0) FROM journal_lines WHERE ${column} = ? AND account_id = ?`, id, column === "customer_id" ? ar : ap);
const journal = (type: string, id: string) => sqlite.prepare(`
  SELECT jl.account_id AS account, jl.debit_minor AS debit, jl.credit_minor AS credit, jl.currency_amount_minor AS currency, jl.description
  FROM journal_lines jl INNER JOIN journal_entries je ON je.id = jl.journal_entry_id WHERE je.source_type = ? AND je.source_id = ? ORDER BY jl.position
`).all(type, id) as { account: string; debit: number; credit: number; currency: number | null; description: string }[];
const summaries = (entityId: string) => sqlite.prepare("SELECT summary FROM activity_logs WHERE entity_id = ? ORDER BY created_at, rowid").pluck().all(entityId) as string[];
const status = (side: "customer" | "supplier", id: string) => refunds.getRefund(b, u, side, id)?.refund.document_status;
const settings = () => sqlite.prepare("SELECT realized_fx_gain_account_id AS gain, realized_fx_loss_account_id AS loss FROM business_accounting_settings").get() as { gain: string; loss: string };
/** Every entry balances, and the aging reports equal the ledger, on every date that matters. */
const sound = () => {
  reconcileBusinessDatabase(sqlite);
  assert.deepEqual(sqlite.pragma("foreign_key_check"), []);
  for (const asOf of [DAY, LATER, "2026-06-30", "9999-12-30"]) {
    assert.deepEqual([getReceivablesAging(b, u, asOf).tieOut.differenceMinor, getPayablesAging(b, u, asOf).tieOut.differenceMinor], [0, 0], `aging equals the ledger at ${asOf}`);
  }
};
test.afterEach(sound);

test("one refund pays back an overpayment and a credit note: a line for each, one bank line", () => {
  const who = customer("Several");
  const paid = invoice(who, "500.00");
  const receipt = pays(who, "700.00", [], { allocations: [{ invoiceId: paid, amount: "500.00" }] });
  const note = creditNote(who, paid, "120.00");
  const before = balance(main.ledger);

  const created = refund("customer", [from("payment", receipt.id, "200.00"), from("note", note, "100.50")], { amount: "300.50", reference: "TT-9", description: "Back to you" });
  assert.match(created.refundNumber, /^PAY-\d+$/);
  assert.equal(created.documentStatus, "posted");
  assert.deepEqual([left("customer", "payment", receipt.id), left("customer", "note", note)], [0, 1_950]);
  assert.equal(balance(main.ledger) - before, -30_050);
  assert.deepEqual(journal("customer_refund", created.id).map(({ account, debit, credit }) => [account, debit, credit]), [[ar, 20_000, 0], [ar, 10_050, 0], [main.ledger, 0, 30_050]]);

  const record = refunds.getRefund(b, u, "customer", created.id)!;
  assert.deepEqual(record.lines.map((row) => [row.kind, row.sourceId, row.amountMinor]), [["payment", receipt.id, 20_000], ["note", note, 10_050]]);
  assert.deepEqual([record.refund.party_id, record.refund.amount_minor, record.refund.reference, record.refund.bank_account_name], [who, 30_050, "TT-9", "Refunds main"]);
  assert.deepEqual(record.journals.map((row) => row.source_type), ["customer_refund"]);

  // Its own history, and a line in that of each credit.
  assert.deepEqual(summaries(created.id), [`Recorded customer refund ${created.refundNumber} for AED 300.50`]);
  assert.equal(summaries(receipt.id).at(-1), `Refunded AED 200.00 to customer from ${receipt.paymentNumber} (${created.refundNumber})`);
  assert.match(summaries(note).at(-1)!, /^Refunded AED 100\.50 to customer/);

  // Found by its number, and with its own page.
  assert.deepEqual(searchBusiness(b, u, created.refundNumber).map((hit) => [hit.kind, hit.path]), [["Customer refund", `/sales/refunds/${created.id}`]]);

  assert.throws(() => receipts.voidReceipt(b, u, receipt.id), /Delete the refund first/);
  refunds.voidRefund(b, u, "customer", created.id);
  assert.deepEqual([left("customer", "payment", receipt.id), left("customer", "note", note), balance(main.ledger) - before], [20_000, 12_000, 0]);
  assert.match(summaries(note).at(-1)!, /^Cancelled refund PAY-\d+ \(AED 100\.50\)/);
  assert.throws(() => refunds.voidRefund(b, u, "customer", created.id), /Only a posted refund/);
});

test("what a refund refuses, and nothing is left behind", () => {
  const [who, other] = [customer("Refuses"), customer("Other")];
  const receipt = pays(who, "100.00");
  const theirs = pays(other, "100.00");
  const abroad = pays(who, "100.00", [], usd("3.600000"));
  const count = () => pluck<number>("SELECT COUNT(*) FROM customer_refunds");
  const before = count();
  const next = pluck<number>("SELECT customer_refund_next_number FROM business_accounting_settings");
  const mine = from("payment", receipt.id, "50.00");
  const cases: [ReturnType<typeof from>[], object, RegExp][] = [
    [[from("payment", receipt.id, "100.01")], {}, /Only AED 100\.00 of REC-\d+ is unused/],
    [[mine, mine], {}, /is listed twice/],
    [[mine, from("payment", theirs.id, "10.00")], {}, /belongs to another customer/],
    [[mine, from("payment", abroad.id, "10.00")], {}, /is in USD\. Make a separate refund for each currency/],
    [[mine], { amount: "49.99" }, /must be the AED 50\.00 taken from the credits/],
    [[mine], { date: "2026-03-09" }, /cannot be dated before REC-/],
    [[mine], { bankAccountId: dollars.ledger }, /USD bank account can only refund in USD/],
    [[mine], { bankAccountId: income }, /Choose a bank or cash account from Accounts/],
    [[mine], { partyId: other }, /belongs to another customer/],
    [[from("payment", receipt.id, "0.00")], {}, /greater than zero|Enter/],
    [[from("payment", receipt.id, "-5.00")], {}, /./],
    [[from("payment", receipt.id, "1.005")], {}, /decimal/],
    [[from("note", receipt.id, "1.00")], {}, /Only posted credit/],
    [[], {}, /Choose the credit/],
  ];
  for (const [lines, extra, message] of cases) assert.throws(() => refund("customer", lines, extra), message);
  assert.deepEqual([count(), pluck("SELECT customer_refund_next_number FROM business_accounting_settings"), left("customer", "payment", receipt.id)], [before, next, 10_000]);

  receipts.voidReceipt(b, u, theirs.id);
  assert.throws(() => refund("customer", [from("payment", theirs.id, "10.00")]), /is not posted, so it has no credit/);
});

test("foreign currency: each credit is released at its own value, the difference is an exchange gain or loss", () => {
  const who = customer("Dollars");
  // 100 USD at 3.60 and 100 USD at 3.70, paid back at 3.6725.
  const [low, high] = [pays(who, "100.00", [], usd("3.600000")), pays(who, "100.00", [], usd("3.700000"))];
  const both = [from("payment", low.id, "100.00"), from("payment", high.id, "100.00")];
  const { gain, loss } = settings();
  const fromDirhams = refund("customer", both, usd("3.672500"));
  assert.deepEqual(journal("customer_refund", fromDirhams.id).map(({ account, debit, credit, currency }) => [account, debit, credit, currency]), [
    [ar, 36_000, 0, null], [ar, 37_000, 0, null], [main.ledger, 0, 73_450, null], [loss, 725, 0, null], [gain, 0, 275, null],
  ]);
  assert.equal(partyBalance("customer_id", who), 0);
  refunds.voidRefund(b, u, "customer", fromDirhams.id);

  // From a dollar account the bank line also carries the dollars.
  const fromDollars = refund("customer", both, { ...usd("3.672500"), bankAccountId: dollars.ledger });
  assert.equal(journal("customer_refund", fromDollars.id).find((row) => row.account === dollars.ledger)!.currency, -20_000);
  sound();

  // The supplier's side mirrors it: money back for less than it cost is a loss.
  const them = supplier("Dollars");
  const paid = paysSupplier(them, "100.00", [], usd("3.700000"));
  const back = refund("supplier", [from("payment", paid.id, "33.33")], { ...usd("3.600000"), bankAccountId: dollars.ledger });
  assert.deepEqual(journal("supplier_refund", back.id).map(({ account, debit, credit, currency }) => [account, debit, credit, currency]), [
    [dollars.ledger, 11_999, 0, 3_333], [ap, 0, 12_332, null], [loss, 333, 0, null],
  ]);
});

test("the exchange rate is the one on file for the date, or the one typed", () => {
  const who = customer("Rates");
  const receipt = pays(who, "300.00", [], usd("3.600000"));
  const rateOf = (id: string) => { const { refund: row } = refunds.getRefund(b, u, "customer", id)!; return [row.exchange_rate_to_base, row.exchange_rate_date]; };
  // Without a rate (the Refund button): the latest on or before the refund's date.
  assert.deepEqual(rateOf(refund("customer", [from("payment", receipt.id, "100.00")]).id), ["3.672500", "2026-03-03"]);
  // One picked from the list keeps the day it is on file for.
  assert.deepEqual(rateOf(refund("customer", [from("payment", receipt.id, "100.00")], usd("3.700000")).id), ["3.700000", "2026-03-02"]);
  const typed = { currencyCode: "USD", exchangeRateToBase: "3.111111", exchangeRateDate: LATER, exchangeRateSource: "Manual" };
  assert.deepEqual(rateOf(refund("customer", [from("payment", receipt.id, "50.00")], typed).id), ["3.111111", LATER], "nor is another one refused");
  // One typed on the form counts there; the dollar's rate for others stays (`rememberTypedRate`).
  assert.deepEqual(rateOf(refund("customer", [from("payment", receipt.id, "50.00")], { ...typed, exchangeRateToBase: "3.65", exchangeRateSource: "Typed" }).id), ["3.65", LATER]);
  assert.deepEqual(sqlite.prepare("SELECT rate_to_base FROM exchange_rates WHERE currency_code = 'USD' AND rate_date = ?").all(LATER), []);
});

test("a posted refund is edited like a receipt: reversed on its own date and posted again", () => {
  const who = customer("Edited");
  const [one, two] = [pays(who, "100.00"), pays(who, "80.00")];
  const start = [balance(main.ledger), balance(second.ledger)];
  const { id, refundNumber } = refund("customer", [from("payment", one.id, "100.00")]);

  // Wording only: the ledger is left alone.
  refunds.updateRefund(b, u, "customer", id, { date: LATER, bankAccountId: main.ledger, lines: [from("payment", one.id, "100")], reference: "New ref" });
  assert.deepEqual([refunds.getRefund(b, u, "customer", id)!.refund.date === LATER, refunds.getRefund(b, u, "customer", id)!.refund.reference], [true, "New ref"]);

  const form = getRefundFormData(b, u, "customer", "AED", refunds.getRefund(b, u, "customer", id)!);
  assert.deepEqual(form.credits.filter((credit) => credit.partyId === who).map((credit) => [credit.sourceId, credit.leftMinor]), [[one.id, 10_000], [two.id, 8_000]], "its own share counts as left again");
  const input = refundToInput(refunds.getRefund(b, u, "customer", id)!, 2);
  const changed = { ...input, amount: "120.00", date: "2026-03-25", bankAccountId: second.ledger, lines: [from("payment", one.id, "40.00"), from("payment", two.id, "80.00")], version: form.editing!.version };
  refunds.updateRefund(b, u, "customer", id, changed);
  assert.throws(() => refunds.updateRefund(b, u, "customer", id, changed), /changed this refund .*after you opened it/);

  const record = refunds.getRefund(b, u, "customer", id)!;
  assert.deepEqual([record.refund.refund_number, record.refund.amount_minor, record.refund.date], [refundNumber, 12_000, "2026-03-25"]);
  assert.equal(record.edits, 2, "the words, then the money");
  assert.deepEqual([balance(main.ledger) - start[0], balance(second.ledger) - start[1]], [0, -12_000]);
  assert.deepEqual([left("customer", "payment", one.id), left("customer", "payment", two.id)], [6_000, 0]);
  assert.match(summaries(id).at(-1)!, /from AED 100\.00 to AED 120\.00; journal entry JE-\d+ updated; pays back REC-\d+ 40\.00, REC-\d+ 80\.00 instead of REC-\d+ 100\.00/);
  assert.match(summaries(two.id).at(-1)!, /it pays back AED 80\.00 of REC-/);
  sound();

  refunds.updateRefund(b, u, "customer", id, { ...changed, version: undefined, amount: "80.00", lines: [from("payment", two.id, "80.00")] });
  assert.match(summaries(one.id).at(-1)!, /no longer pays back REC-/);
  // More than there is: refused, and nothing has moved.
  assert.throws(() => refunds.updateRefund(b, u, "customer", id, { ...changed, version: undefined, amount: undefined, lines: [from("payment", two.id, "80.01")] }), /Only AED 80\.00/);
  assert.deepEqual([left("customer", "payment", one.id), left("customer", "payment", two.id)], [10_000, 0]);
  refunds.voidRefund(b, u, "customer", id);
  assert.throws(() => refunds.updateRefund(b, u, "customer", id, changed), /cancelled refund cannot be edited/);

  const abroad = pays(who, "50.00", [], usd("3.600000"));
  const kept = refund("customer", [from("payment", abroad.id, "20.00")], usd("3.672500"));
  assert.throws(() => refunds.updateRefund(b, u, "customer", kept.id, { ...usd("3.700000"), date: LATER, bankAccountId: main.ledger, lines: [from("payment", abroad.id, "20.00")] }), /exchange rate of a posted refund can't be changed/);
  refunds.updateRefund(b, u, "customer", kept.id, { date: LATER, bankAccountId: main.ledger, lines: [from("payment", abroad.id, "30.00")] });
  assert.equal(refunds.getRefund(b, u, "customer", kept.id)!.refund.exchange_rate_to_base, "3.672500");
});

test("both refunds match the bank statement and a reconciliation with them closes at zero", () => {
  const bank = newBank("Refunds reconciled");
  const [who, them] = [customer("Statement"), supplier("Statement")];
  const receipt = pays(who, "500.00", [], { bankAccountId: bank.ledger });
  const payment = paysSupplier(them, "300.00", [], { bankAccountId: bank.ledger });
  const out = refund("customer", [from("payment", receipt.id, "120.00")], { bankAccountId: bank.ledger, reference: "OUT", description: "Overpaid" });
  const back = refund("supplier", [from("payment", payment.id, "75.00")], { bankAccountId: bank.ledger, reference: "BACK" });
  assert.deepEqual(listUnmatchedMovements(b, u, bank.id).map((row) => [row.sourceType, row.amountMinor]).sort(), [["customer_refund", -12_000], ["receipt", 50_000], ["supplier_payment", -30_000], ["supplier_refund", 7_500]]);

  const mapping = { date: "Date", valueDate: "", description: "Description", reference: "Reference", amount: "Amount", debit: "", credit: "", externalId: "ID" };
  importBankStatement(b, u, bank.id, "march.csv", ["Date,Description,Reference,Amount,ID", `${DAY},In,,500.00,1`, `${DAY},Out,,-300.00,2`, `${LATER},Refund,OUT,-120.00,3`, `${LATER},Refund,BACK,75.00,4`].join("\n"), mapping);
  const statementLine = (externalId: string) => pluck<string>("SELECT id FROM bank_statement_lines WHERE bank_account_id = ? AND external_id = ?", bank.id, externalId);
  const matched = (externalId: string) => pluck<string>("SELECT match_status FROM bank_statement_lines WHERE id = ?", statementLine(externalId));
  for (const [externalId, type, id] of [["1", "receipt", receipt.id], ["2", "supplier_payment", payment.id], ["3", "customer_refund", out.id], ["4", "supplier_refund", back.id]] as const) {
    assert.deepEqual(suggestMatches(b, u, statementLine(externalId)).map((row) => [row.sourceType, row.sourceId]), [[type, id]]);
    confirmStatementMatch(b, u, statementLine(externalId), type, id);
  }

  // A new amount lets the statement line go; matched again it closes.
  refunds.updateRefund(b, u, "customer", out.id, { date: LATER, bankAccountId: bank.ledger, lines: [from("payment", receipt.id, "121.00")] });
  assert.equal(matched("3"), "unmatched");
  refunds.updateRefund(b, u, "customer", out.id, { date: LATER, bankAccountId: bank.ledger, lines: [from("payment", receipt.id, "120.00")], description: "Overpaid" });
  confirmStatementMatch(b, u, statementLine("3"), "customer_refund", out.id);

  const reconciliation = startReconciliation(b, u, bank.id, { statementDate: LATER, statementEndingBalance: "155.00" });
  const snapshot = getReconciliationSnapshot(b, u, reconciliation, bank.id)!;
  assert.deepEqual([snapshot.differenceMinor, snapshot.outstanding.length, snapshot.cleared.length], [0, 0, 4]);
  completeReconciliation(b, u, bank.id, reconciliation);
  assert.equal(getSourceBankingStatus(b, u, "customer_refund", out.id)?.reconciled, 1);
  assert.throws(() => refunds.voidRefund(b, u, "customer", out.id), /in the reconciliation of .* Undo that first/);
  assert.throws(() => refunds.updateRefund(b, u, "supplier", back.id, { date: LATER, bankAccountId: bank.ledger, lines: [from("payment", payment.id, "70.00")] }), /in the reconciliation of .* Undo that first/);
  refunds.updateRefund(b, u, "supplier", back.id, { date: LATER, bankAccountId: bank.ledger, lines: [from("payment", payment.id, "75.00")], reference: "Wording is free" });

  const report = getAllBankTransactionsReport(b, u, { bankAccountId: bank.id, sourceType: "customer_refund" });
  assert.deepEqual(report.map((row) => [row.description, row.money_out_minor]), [["Overpaid", 12_000]]);

  // Voided before it is reconciled, the statement line is free again.
  const more = refund("customer", [from("payment", receipt.id, "10.00")], { bankAccountId: bank.ledger, date: "2026-03-28" });
  importBankStatement(b, u, bank.id, "april.csv", `Date,Description,Reference,Amount,ID\n2026-03-28,Refund,,-10.00,5\n`, mapping);
  confirmStatementMatch(b, u, statementLine("5"), "customer_refund", more.id);
  refunds.voidRefund(b, u, "customer", more.id);
  assert.equal(matched("5"), "unmatched");
});

approvalTest("approval: a refund to a customer follows the rule of payments, one from a supplier the rule of receipts", async () => {
  const both = ["view", "create", "edit", "delete"];
  const maker = await createAndAddBusinessUser(b, u, { name: "Maker", email: "maker@refunds.test", password: "password123", role: "standard", requiresApproval: true, capabilities: { sales: both, purchases: both } } as never);
  const clerk = await createAndAddBusinessUser(b, u, { name: "Clerk", email: "clerk@refunds.test", password: "password123", role: "standard", capabilities: { sales: [...both, "post"], purchases: [...both, "post"] } } as never);
  const viewer = await createAndAddBusinessUser(b, u, { name: "Viewer", email: "viewer@refunds.test", password: "password123", role: "standard", capabilities: { sales: ["view"], purchases: ["view", "create", "post"] } } as never);
  const [who, them] = [customer("Approval"), supplier("Approval")];
  const receipt = pays(who, "1000.00");
  const payment = paysSupplier(them, "1000.00");
  const asked = (entityId: string) => listApprovalRequests(b, u, { status: "pending" }).find((row) => row.entityId === entityId);

  assert.throws(() => refund("customer", [from("payment", receipt.id, "1.00")], {}, viewer.userId), /PERMISSION_DENIED/);

  // Someone who needs approval for everything can't post a refund alone.
  const pending = refund("customer", [from("payment", receipt.id, "900.00")], {}, maker.userId);
  assert.deepEqual([pending.documentStatus, journal("customer_refund", pending.id).length, left("customer", "payment", receipt.id)], ["pending_approval", 0, 100_000], "it holds nothing back");
  const request = asked(pending.id)!;
  assert.deepEqual([request.entityLabel, request.entityNumber, request.module, request.entityUrl], ["Customer refund", pending.refundNumber, "sales", `/b/${b}/sales/refunds/${pending.id}`]);
  assert.throws(() => approveDocumentRequest(b, maker.userId, request.id), /cannot approve|PERMISSION_DENIED/);
  assert.throws(() => refunds.updateRefund(b, maker.userId, "customer", pending.id, { date: LATER, bankAccountId: main.ledger, lines: [from("payment", receipt.id, "1.00")] }), /waiting for approval/);
  assert.throws(() => refunds.voidRefund(b, u, "customer", pending.id), /Only a posted refund/);

  // Meanwhile part of the credit goes elsewhere: approving checks again.
  const quick = refund("customer", [from("payment", receipt.id, "200.00")]);
  assert.throws(() => approveDocumentRequest(b, clerk.userId, request.id), /Only AED 800\.00 of REC-\d+ is unused/);
  assert.deepEqual([asked(pending.id)?.status, status("customer", pending.id)], ["pending", "pending_approval"]);
  refunds.voidRefund(b, u, "customer", quick.id);
  approveDocumentRequest(b, clerk.userId, request.id);
  assert.deepEqual([status("customer", pending.id), left("customer", "payment", receipt.id)], ["posted", 10_000]);
  assert.match(summaries(receipt.id).at(-1)!, /^Refunded AED 900\.00 to customer/);

  // Rejected: a draft, which can be changed, submitted again, withdrawn and deleted.
  const draft = refund("supplier", [from("payment", payment.id, "50.00")], {}, maker.userId);
  rejectDocumentRequest(b, clerk.userId, asked(draft.id)!.id, "Wrong amount");
  assert.equal(status("supplier", draft.id), "draft");
  refunds.updateRefund(b, maker.userId, "supplier", draft.id, { date: LATER, bankAccountId: second.ledger, lines: [from("payment", payment.id, "60.00")] });
  assert.equal(refunds.submitOrPostDraftRefund(b, maker.userId, "supplier", draft.id).documentStatus, "pending_approval");
  assert.equal(asked(draft.id)!.amountMinor, 6_000);
  assert.throws(() => refunds.deleteDraftRefund(b, maker.userId, "supplier", draft.id), /Only a draft/);
  withdrawApprovalRequest(b, maker.userId, asked(draft.id)!.id);
  assert.equal(status("supplier", draft.id), "draft");
  refunds.deleteDraftRefund(b, maker.userId, "supplier", draft.id);
  assert.deepEqual([refunds.getRefund(b, u, "supplier", draft.id), pluck("SELECT COUNT(*) FROM supplier_refund_lines WHERE refund_id = ?", draft.id)], [null, 0]);

  // The rules by amount, crosswise: the clerk may post both until a rule says otherwise.
  assert.equal(refund("customer", [from("payment", receipt.id, "10.00")], {}, clerk.userId).documentStatus, "posted");
  const rule = (entityType: string, isEnabled: boolean) => saveApprovalRule(b, u, { entityType, isEnabled, thresholdMinor: 2_000, requireCheckerSeparation: true });
  rule("supplier_payment", true);
  assert.deepEqual([
    refund("customer", [from("payment", receipt.id, "19.99")], {}, clerk.userId).documentStatus,
    refund("customer", [from("payment", receipt.id, "20.00")], {}, clerk.userId).documentStatus,
    refund("supplier", [from("payment", payment.id, "20.00")], {}, clerk.userId).documentStatus,
  ], ["posted", "pending_approval", "posted"]);
  rule("supplier_payment", false);
  rule("receipt", true);
  const [free, held] = [refund("customer", [from("payment", receipt.id, "20.00")], {}, clerk.userId), refund("supplier", [from("payment", payment.id, "20.00")], {}, clerk.userId)];
  assert.deepEqual([free.documentStatus, held.documentStatus], ["posted", "pending_approval"]);
  // Raising a posted one past the limit is not a way around it.
  assert.throws(() => refunds.updateRefund(b, clerk.userId, "supplier", refund("supplier", [from("payment", payment.id, "5.00")], {}, clerk.userId).id, { date: LATER, bankAccountId: main.ledger, lines: [from("payment", payment.id, "25.00")] }), /needs approval/);
  rule("receipt", false);
});

test("refunds take the numbers of payments and receipts: no number twice, a draft reference until it is posted, old numbers stay", () => {
  const [who, theirs] = [customer("Numbers"), supplier("Numbers")];
  const receipt = pays(who, "100.00");
  const paid = paysSupplier(theirs, "100.00");
  const now = getAccountingSettings(b, u);
  const base = { ...now, prefix: now.invoicePrefix, nextNumber: now.invoiceNextNumber, padding: now.invoicePadding } as never as Parameters<typeof updateInvoiceNumbering>[2];
  updateInvoiceNumbering(b, u, { ...base, supplierPaymentPrefix: "OUT/", supplierPaymentNextNumber: 41, supplierPaymentPadding: 3, receiptPrefix: "IN/", receiptNextNumber: 7, receiptPadding: 2 });
  const give = () => refund("customer", [from("payment", receipt.id, "1.00")]).refundNumber;
  assert.equal(give(), "OUT/041");
  assert.equal(sqlite.prepare("SELECT payment_number FROM supplier_payments WHERE id = ?").pluck().get(paysSupplier(theirs, "5.00").id), "OUT/042");
  assert.equal(give(), "OUT/043");
  assert.equal(refund("supplier", [from("payment", paid.id, "1.00")]).refundNumber, "IN/07");
  // Setting the next number back below one that a refund has is refused, as for payments themselves.
  assert.throws(() => updateInvoiceNumbering(b, u, { ...base, supplierPaymentPrefix: "OUT/", supplierPaymentNextNumber: 43, supplierPaymentPadding: 3, receiptPrefix: "IN/", receiptNextNumber: 8, receiptPadding: 2 }), /43/);
  updateInvoiceNumbering(b, u, base);
});

test("closed periods: neither posting, editing nor voiding a refund reaches into one", () => {
  const who = customer("Locked");
  const receipt = pays(who, "100.00", [], { date: "2026-01-05" });
  const { id } = refund("customer", [from("payment", receipt.id, "10.00")], { date: "2026-01-06" });
  setFinancialLockDate(b, u, "2026-01-31");
  const edit = (date: string) => () => refunds.updateRefund(b, u, "customer", id, { date, bankAccountId: main.ledger, lines: [from("payment", receipt.id, "11.00")] });
  for (const attempt of [() => refund("customer", [from("payment", receipt.id, "1.00")], { date: "2026-01-07" }), edit(LATER), () => refunds.voidRefund(b, u, "customer", id, { day: "2026-01-06" })]) assert.throws(attempt, /Books are closed/);
  setFinancialLockDate(b, u, null);
});

// ------------------------------------------------------- a cancelled invoice stays settled

test("a credit note covers its invoice again when the money is taken off: voided, removed or edited away", () => {
  for (const takeOff of [
    (receiptId: string) => receipts.voidReceipt(b, u, receiptId),
    (receiptId: string) => removeCreditAllocation(b, u, "customer", "payment", getCreditActivity(b, u, "customer", "payment", receiptId).applications[0].allocationId),
    (receiptId: string, who: string) => receipts.updateReceipt(b, u, receiptId, { customerId: who, date: DAY, bankAccountId: main.ledger, amount: "1050.00", currencyCode: "AED", allocations: [] } as never),
  ]) {
    const who = customer("Cancelled");
    const paid = invoice(who, "1050.00");
    const receipt = pays(who, "1050.00", [paid]);
    const note = cancelInvoiceWithCreditNote(b, u, paid);
    assert.deepEqual([owed(paid), left("customer", "note", note)], [0, 105_000]);
    takeOff(receipt.id, who);
    assert.deepEqual([owed(paid), left("customer", "note", note)], [0, 0], "still settled, by the note");
    assert.match(summaries(note).at(-1)!, /^Used AED 1,050\.00 of CN-\d+ on INV-\d+, which it was issued against$/);
    assert.match(summaries(paid).at(-1)!, /which was open again$/);
    sound();
  }
});

test("only what is open and what the note has left: part paid, part refunded, a smaller note", () => {
  const who = customer("Parts");
  const target = invoice(who, "1000.00");
  const receipt = pays(who, "600.00", [target]);
  const note = creditNote(who, target, "1000.00"); // 400 on the invoice, 600 left
  assert.deepEqual([owed(target), left("customer", "note", note)], [0, 60_000]);
  const paidBack = refund("customer", [from("note", note, "250.00")]);
  // The receipt keeps 100 on the invoice: 500 opens, the note has 350.
  receipts.updateReceipt(b, u, receipt.id, { customerId: who, date: DAY, bankAccountId: main.ledger, amount: "600.00", currencyCode: "AED", allocations: [{ invoiceId: target, amount: "100.00" }] } as never);
  assert.deepEqual([owed(target), left("customer", "note", note)], [15_000, 0]);
  assert.equal(pluck("SELECT COUNT(*) FROM sales_credit_note_allocations WHERE credit_note_id = ?", note), 1, "one allocation, made larger");
  sound();
  refunds.voidRefund(b, u, "customer", paidBack.id);
  receipts.voidReceipt(b, u, receipt.id);
  assert.deepEqual([owed(target), left("customer", "note", note)], [0, 0]);

  // A note for another invoice of the same customer is not touched.
  const [first, other] = [invoice(who, "100.00"), invoice(who, "100.00")];
  const paid = pays(who, "200.00", [], { allocations: [{ invoiceId: first, amount: "100.00" }, { invoiceId: other, amount: "100.00" }] });
  const elsewhere = creditNote(who, other, "100.00");
  receipts.voidReceipt(b, u, paid.id);
  assert.deepEqual([owed(first), owed(other), left("customer", "note", elsewhere)], [10_000, 0, 0]);
});

test("foreign rounding differences are booked, and undone when the note is edited or voided", () => {
  // Amounts whose shares of the invoice and of the note round differently (+1, -1, -1 fils) when the last is taken off first.
  const parts = ["0.41", "0.35", "0.50", "0.50"];
  const entries = (side: "customer" | "supplier", note: string, suffix = "") => side === "customer"
    ? pluck<number>(`SELECT COUNT(*) FROM journal_entries WHERE source_type = 'sales_credit_note_allocation${suffix}' AND source_id IN (SELECT id FROM sales_credit_note_allocations WHERE credit_note_id = ?)`, note)
    : pluck<number>(`SELECT COUNT(*) FROM journal_entries WHERE source_type = 'debit_note_allocation${suffix}' AND source_id IN (SELECT id FROM debit_note_allocations WHERE debit_note_id = ?)`, note);

  const who = customer("Rounding");
  const target = invoice(who, "1.76", usd("3.672500"));
  const paid = parts.map((amount) => pays(who, amount, [target], usd("3.700000")));
  const note = creditNote(who, target, "1.76");
  const live = [3, 2, 1].map((index) => {
    receipts.voidReceipt(b, u, paid[index].id);
    assert.equal(owed(target), 0);
    sound();
    return entries("customer", note);
  });
  assert.deepEqual(live, [1, 0, 1], "one entry holds the whole difference, however often the note stepped in");
  const before = balance(settings().gain) + balance(settings().loss);
  voidCreditNote(b, u, note);
  assert.deepEqual([entries("customer", note), balance(settings().gain) + balance(settings().loss) - before], [0, -1]);
  assert.equal(owed(target), 135, "the invoice stands alone again");

  const them = supplier("Rounding");
  const owing = bill(them, "1.76", usd("3.672500"));
  const sent = parts.map((amount) => paysSupplier(them, amount, [owing], usd("3.600000")));
  const debit = debitNote(them, owing, "1.76");
  for (const index of [3, 2, 1]) payments.voidSupplierPayment(b, u, sent[index].id);
  assert.deepEqual([owedOnBill(owing), left("supplier", "note", debit), entries("supplier", debit)], [0, 41, 1]);
  sound();
  saveDebitNote(b, u, { supplierId: them, purchaseInvoiceId: owing, date: LATER, lines: [{ ...line("1.00"), expenseAccountId: expense }] } as never, "post", debit);
  assert.deepEqual([owedOnBill(owing), entries("supplier", debit)], [35, 0]);
  sound();
  payments.voidSupplierPayment(b, u, sent[0].id);
  voidDebitNote(b, u, debit);
  assert.deepEqual([owedOnBill(owing), partyBalance("supplier_id", them)], [176, -646]);
});

test("a bill debited in full stays settled when its payment is taken off", () => {
  const them = supplier("Bill");
  const owing = bill(them, "420.00");
  const payment = paysSupplier(them, "420.00", [owing]);
  const note = debitNote(them, owing, "420.00");
  payments.updateSupplierPayment(b, u, payment.id, { supplierId: them, date: DAY, bankAccountId: main.ledger, amount: "420.00", currencyCode: "AED", allocations: [{ invoiceId: owing, amount: "20.00" }] } as never);
  assert.deepEqual([owedOnBill(owing), left("supplier", "note", note)], [0, 2_000]);
  payments.voidSupplierPayment(b, u, payment.id);
  assert.deepEqual([owedOnBill(owing), left("supplier", "note", note)], [0, 0]);
  assert.match(summaries(owing).at(-1)!, /which was open again$/);
});

test("a refund's page links its party, what it pays back, the bank account, its journal and the PDF, and offers what its status allows", async () => {
  const { AppRouterContext } = await import("next/dist/shared/lib/app-router-context.shared-runtime");
  const { PathnameContext, SearchParamsContext } = await import("next/dist/shared/lib/hooks-client-context.shared-runtime");
  const { PermissionsProvider } = await import("../../src/components/permissions-provider");
  const { TooltipProvider } = await import("../../src/components/ui/tooltip");
  const { getBusinessAccess } = await import("../../src/core/permissions/permissions");
  const { RefundView } = await import("../../src/modules/settlement/refund-view");
  const both = ["view", "create", "edit", "delete", "post", "export"];
  const seller = (await createAndAddBusinessUser(b, u, { name: "Seller", email: "seller@refunds.test", password: "password123", role: "standard", capabilities: { sales: both } } as never)).userId;
  const page = async (side: "customer" | "supplier", refundId: string, userId = u, tab = "") => {
    const access = getBusinessAccess(b, userId)!;
    const root = side === "customer" ? "sales" : "purchases";
    const permissions: Parameters<typeof PermissionsProvider>[0] = {
      capabilities: access.capabilities,
      isAdministrator: access.membership.role === "administrator",
      children: createElement(TooltipProvider, null, createElement(RefundView, { businessId: b, userId, access, side, refundId })),
    };
    return renderNode(createElement(AppRouterContext.Provider, { value: {} as never },
      createElement(PathnameContext.Provider, { value: `/b/${b}/${root}/refunds/${refundId}` },
        createElement(SearchParamsContext.Provider, { value: new URLSearchParams(tab) },
          createElement(PermissionsProvider, permissions)))));
  };

  const who = customer("Page");
  const receipt = pays(who, "300.00");
  const paid = invoice(who, "200.00");
  pays(who, "200.00", [paid]);
  const note = creditNote(who, paid, "200.00");
  const made = refund("customer", [from("payment", receipt.id, "100.00"), from("note", note, "50.00")]);
  const html = await page("customer", made.id);
  const hrefs = (markup: string) => new Set([...markup.matchAll(/href="([^"]+)"/g)].map((match) => match[1].replace(`/b/${b}/`, "")));
  for (const href of [`customers/${who}?returnTo=${encodeURIComponent(`/sales/refunds/${made.id}`)}`, `sales/receipts/${receipt.id}`, `sales/credit-notes/${note}`, "purchases/payments", `sales/refunds/${made.id}/edit`, `/api/businesses/${b}/documents/customer-refund/${made.id}/pdf`]) assert.ok(hrefs(html).has(href), href);
  assert.match(html, new RegExp(`${made.refundNumber}[\\s\\S]*AED.150\\.00[\\s\\S]*PAID TO`));
  assert.match(html, />\s*Email</);

  assert.ok(!(await page("customer", made.id, u, "tab=operations")).includes("Bank statement"), "without a statement nothing is said about one");
  importBankStatement(b, u, main.id, "main.csv", "Date,Description,Amount\n2020-01-01,FIRST,1.00", { date: "Date", description: "Description", amount: "Amount" });
  const details = await page("customer", made.id, u, "tab=operations");
  for (const expected of ["Pays back", "2 credits", "Credit note ", "Refunds main", "Not on the statement yet", "Journal entry"]) assert.ok(details.includes(expected), expected);
  assert.ok([...hrefs(details)].some((href) => href.startsWith("accounting/journal/")));

  // Someone with sales only: back to Payments, which lists their refunds, no journal and no link to the bank account.
  const theirs = await page("customer", made.id, seller, "tab=operations");
  assert.ok(hrefs(theirs).has("purchases/payments") && ![...hrefs(theirs)].some((href) => /^(accounting|banking)\//.test(href)));

  refunds.voidRefund(b, u, "customer", made.id);
  const voided = await page("customer", made.id);
  assert.ok(!hrefs(voided).has(`sales/refunds/${made.id}/edit`) && !/>\s*Email</.test(voided), "a void refund is not edited or emailed");

  const them = supplier("Page");
  const back = refund("supplier", [from("payment", paysSupplier(them, "70.00").id, "70.00")]);
  const supplierPage = await page("supplier", back.id);
  assert.ok(hrefs(supplierPage).has(`suppliers/${them}?returnTo=${encodeURIComponent(`/purchases/refunds/${back.id}`)}`) && hrefs(supplierPage).has("sales/receipts") && supplierPage.includes("RECEIVED FROM"));
  await assert.rejects(() => page("customer", back.id), /NEXT_HTTP_ERROR_FALLBACK;404|NEXT_NOT_FOUND/, "a supplier refund has no page under Sales");
});
