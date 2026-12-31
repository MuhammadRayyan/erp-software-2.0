import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { setOtherCurrencies } from "../support/other-currencies";

// One list of accounts to pay from and into: what a business starts with, what
// inactive accounts still do, which account a form starts with, one name for an
// account and its ledger account, and nothing entered twice without a word.

Object.assign(process.env, { ERP_DATA_DIR: mkdtempSync(path.join(tmpdir(), "modern-erp-money-accounts-")), BETTER_AUTH_SECRET: "money-accounts-test-secret-0123456789", NODE_ENV: "test" });

const { seedDemoData } = await import("../../src/core/db/seed");
const { createBusiness } = await import("../../src/core/businesses/business-service");
const { getBusinessDb, closeAllBusinessConnections } = await import("../../src/core/db/business");
const { migrateWalkthroughRepairs } = await import("../../src/core/db/business-migrations");
const { reconcileBusinessDatabase } = await import("../../src/core/db/reconciliation");
const chart = await import("../../src/modules/accounting/services/account-service");
const { getOpeningBalances, saveOpeningBalances } = await import("../../src/modules/accounting/services/opening-balances-service");
const A = await import("../../src/modules/banking/bank-account-service");
const { moneyAccounts, settlementAccounts, startingAccount } = await import("../../src/modules/banking/money-accounts");
const T = await import("../../src/modules/banking/bank-transaction-service");
const { getBankTransactionFormData, newBankTransactionInput } = await import("../../src/modules/banking/bank-transaction-form-data");
const { createBankTransfer } = await import("../../src/modules/banking/bank-transfer-service");
const P = await import("../../src/modules/banking/pdc-service");
const { loadChequeFormOptions } = await import("../../src/modules/banking/cheque-form-options");
const { deactivateQuestion } = await import("../../src/modules/banking/words");
const { saveExchangeRate } = await import("../../src/modules/currency/exchange-rate");
const { createCustomer } = await import("../../src/modules/customers/customer-service");
const { createSupplier } = await import("../../src/modules/suppliers/supplier-service");
const { createInvoice } = await import("../../src/modules/sales-invoices/invoice-service");
const R = await import("../../src/modules/receipts/receipt-service");
const { createSupplierPayment } = await import("../../src/modules/supplier-payments/supplier-payment-service");
const { getReceiptFormData } = await import("../../src/modules/receipts/receipt-form-data");
const { getSupplierPaymentFormData } = await import("../../src/modules/supplier-payments/supplier-payment-form-data");
const { getRefundFormData } = await import("../../src/modules/settlement/refund-form-data");
const { getUnusedMoneyOptions, createCustomerRefund, voidCustomerRefund } = await import("../../src/modules/settlement/party-credit-service");
const { cancelInvoiceWithCreditNote } = await import("../../src/modules/sales-credit-notes/credit-note-service");
const { listPayrollBankAccounts } = await import("../../src/modules/payroll/services/payroll-accounts");
const { getTrialBalance } = await import("../../src/modules/reports/report-service");
const { deleteUnusedRecords } = await import("../../src/modules/shared/delete-unused-service");
const { printedBankDetails } = await import("../../src/modules/document-templates/bank-details");

const u = (await seedDemoData()).admin.id;
test.after(closeAllBusinessConnections);

const [BANK, CASH, EQUITY, SALES] = ["acct-bank-1010", "acct-cash-1000", "acct-equity-3000", "acct-sales-4000"];
const [IBAN, IBAN_2] = ["AE070331234567890123456", "AE820260001015712345601"];
const DAY = "2026-03-10";

let made = 0;
function books(currency = "AED") {
  const b = createBusiness({ name: `Accounts ${++made} LLC`, country: "United Arab Emirates", currency, financialYearStartMonth: 1 }, u).id;
  const { sqlite } = getBusinessDb(b, u);
  setOtherCurrencies(sqlite);
  const pluck = <V>(sql: string, ...params: unknown[]) => sqlite.prepare(sql).pluck().get(...params) as V;
  const account = (name: string, more: object = {}, id?: string) => A.saveBankAccount(b, u, { name, currencyCode: currency, ...more } as never, id);
  const ledgerOf = (id: string) => pluck<string>("SELECT ledger_account_id FROM bank_accounts WHERE id = ?", id);
  const idOf = (name: string) => pluck<string>("SELECT id FROM bank_accounts WHERE name = ?", name);
  const names = () => A.listBankAccounts(b, u).map((row) => row.name).sort();
  const nameOfLedger = (id: string) => pluck<string>("SELECT name FROM accounts WHERE id = ?", id);
  const customer = createCustomer(b, u, { name: "Gulf Trading", isActive: true } as never) as unknown as string;
  const supplier = createSupplier(b, u, { name: "Rent Co", isActive: true } as never) as unknown as string;
  const receive = (ledger: string, amount = "100", more: object = {}) => R.createReceipt(b, u, { customerId: customer, date: DAY, bankAccountId: ledger, amount, currencyCode: currency, allocations: [], ...more } as never).id;
  const pay = (ledger: string, amount = "100", more: object = {}) => createSupplierPayment(b, u, { supplierId: supplier, date: DAY, bankAccountId: ledger, amount, currencyCode: currency, allocations: [], ...more } as never).id;
  const other = (id: string, type: "money_in" | "money_out" = "money_out", intent: "draft" | "post" = "post") =>
    T.saveBankTransaction(b, u, { bankAccountId: id, date: DAY, type, description: "Petrol", lines: [{ accountId: type === "money_in" ? EQUITY : "acct-operating-expenses-6000", taxCodeId: "tax-out-of-scope", projectId: "", amount: "50" }] } as never, intent);
  const cheque = (more: object = {}) => ({ direction: "receivable", chequeNumber: "778120", issueDate: DAY, maturityDate: DAY, customerId: customer, bankAccountId: idOf("Bank"), amount: "10", ...more }) as never;
  const agrees = () => { for (const [what, wrong] of Object.entries(reconcileBusinessDatabase(sqlite))) assert.equal(wrong, 0, what); };
  return { b, sqlite, pluck, account, ledgerOf, idOf, names, nameOfLedger, customer, supplier, receive, pay, other, cheque, agrees };
}

/** What each form offers, by name. */
function offered(b: string, currency = "AED") {
  const { sqlite } = getBusinessDb(b, u);
  const names = (rows: readonly { name: string }[]) => rows.map((row) => row.name);
  const inBase = (rows: readonly { name: string; currencyCode?: string | null }[]) => names(rows.filter((row) => !row.currencyCode));
  return {
    receipt: inBase(getReceiptFormData(b, u, currency).bankAccounts),
    payment: inBase(getSupplierPaymentFormData(b, u, currency).bankAccounts),
    customerRefund: inBase(getRefundFormData(b, u, "customer", currency).bankAccounts),
    supplierRefund: inBase(getRefundFormData(b, u, "supplier", currency).bankAccounts),
    other: inBase(getBankTransactionFormData(b, u).bankAccounts),
    cheque: inBase(loadChequeFormOptions(b, u).bankAccounts),
    transfer: inBase(moneyAccounts(sqlite)),
    payroll: names(listPayrollBankAccounts(sqlite)),
    openingBalances: getOpeningBalances(b, u).accounts.filter((row) => row.subtype === "bank" || row.subtype === "cash").map((row) => row.name),
  };
}
function assertOneList(b: string, expected: string[], currency = "AED") {
  // Receipts, payments, expenses and other income offer the owner's own money last; nothing else does.
  const owner = ["receipt", "payment", "other"];
  for (const [place, names] of Object.entries(offered(b, currency))) {
    if (owner.includes(place)) assert.equal(names.pop(), "Owner's own money", place);
    assert.deepEqual([...names].sort(), [...expected].sort(), place);
  }
}

test("a new business has Bank and Cash under Accounts, and every form offers just those", () => {
  const { b, names, ledgerOf, idOf, sqlite } = books();
  assert.deepEqual(names(), ["Bank", "Cash"]);
  assert.deepEqual([ledgerOf(idOf("Bank")), ledgerOf(idOf("Cash"))], [BANK, CASH]);
  assertOneList(b, ["Bank", "Cash"]);
  assert.deepEqual(settlementAccounts(sqlite).map((row) => row.name), ["Bank", "Cash"], "banks first");
  // In a business of another currency they are in that one.
  const dollars = books("USD");
  assert.deepEqual(A.listBankAccounts(dollars.b, u).map((row) => row.currency_code), ["USD", "USD"]);
  assertOneList(dollars.b, ["Bank", "Cash"], "USD");
});

test("the first bank account takes the place of the untouched Bank, with its ledger account; one that is used stays", () => {
  const { b, sqlite, account, names, ledgerOf, nameOfLedger } = books();
  const main = account("Emirates NBD", { iban: IBAN });
  assert.deepEqual(names(), ["Cash", "Emirates NBD"]);
  assert.equal(ledgerOf(main), BANK);
  assert.equal(nameOfLedger(BANK), "Emirates NBD");
  assert.ok(printedBankDetails(sqlite, "sales-invoice", null, "X")?.iban.replaceAll(" ", "") === IBAN, "invoices print it");
  const second = account("ADCB", { iban: IBAN_2 });
  assert.notEqual(ledgerOf(second), BANK);
  // A cash account is one more: Cash may well be in use soon.
  account("Petty Cash", { isCashAccount: true });
  assert.deepEqual(names(), ["ADCB", "Cash", "Emirates NBD", "Petty Cash"]);
  assertOneList(b, ["ADCB", "Cash", "Emirates NBD", "Petty Cash"]);

  const used = books();
  used.receive(BANK);
  used.account("Emirates NBD", { iban: IBAN });
  assert.deepEqual(used.names(), ["Bank", "Cash", "Emirates NBD"]);
  // A draft on it is use too, and so is a dollar account no replacement.
  const drafted = books();
  drafted.other(drafted.idOf("Bank"), "money_out", "draft");
  drafted.account("Emirates NBD", { iban: IBAN });
  assert.deepEqual(drafted.names(), ["Bank", "Cash", "Emirates NBD"]);
  saveExchangeRate(b, u, { currencyCode: "USD", rateDate: DAY, rateToBase: "3.6725", source: "Manual" } as never);
  const foreign = books();
  foreign.account("ADCB Dollar", { currencyCode: "USD", iban: IBAN });
  assert.deepEqual(foreign.names(), ["ADCB Dollar", "Bank", "Cash"]);
});

test("the ready-made accounts can be deleted while unused, and Bank comes back with the next bank account", () => {
  const { b, idOf, names, account, ledgerOf, nameOfLedger } = books();
  assert.equal(deleteUnusedRecords(b, u, "bank_account", [idOf("Bank"), idOf("Cash")]).successCount, 2);
  assert.deepEqual(names(), []);
  assertOneList(b, []);
  assert.throws(() => R.createReceipt(b, u, { customerId: createCustomer(b, u, { name: "Someone", isActive: true } as never), date: DAY, bankAccountId: BANK, amount: "1", allocations: [] } as never), /Choose an account from Bank & cash/);
  const id = account("Mashreq", { iban: IBAN });
  assert.equal(ledgerOf(id), BANK);
  assert.equal(nameOfLedger(BANK), "Mashreq");
});

test("migration 96: an old business finds its money under Accounts, once; no figure changes", () => {
  const { b, sqlite, account, receive, pay, names, idOf, nameOfLedger, pluck, agrees } = books();
  receive(BANK, "300");
  pay(CASH, "40");
  // As before: money on the built-in accounts, nothing under Accounts.
  sqlite.exec("DELETE FROM bank_accounts WHERE is_owner = 0");
  const before = getTrialBalance(b, u, {} as never);
  migrateWalkthroughRepairs(sqlite);
  assert.deepEqual(names(), ["Bank", "Cash"]);
  assert.deepEqual(getTrialBalance(b, u, {} as never), before);
  assert.equal(A.getBankAccount(b, u, idOf("Bank"))!.book_balance_minor, 30_000);
  assert.equal(A.getBankAccount(b, u, idOf("Cash"))!.book_balance_minor, -4_000);
  assertOneList(b, ["Bank", "Cash"]);
  migrateWalkthroughRepairs(sqlite);
  assert.deepEqual(names(), ["Bank", "Cash"], "twice is once");

  // Accounts of an old business carry their own names, their ledger accounts did not, and one was switched off in the chart.
  account("Main Bank", { iban: IBAN }, idOf("Bank"));
  sqlite.prepare("UPDATE accounts SET name = 'Bank' WHERE id = ?").run(BANK);
  sqlite.prepare("UPDATE accounts SET name = 'Shop till', is_active = 0 WHERE id = ?").run(CASH);
  const named = getTrialBalance(b, u, {} as never);
  migrateWalkthroughRepairs(sqlite);
  assert.deepEqual([nameOfLedger(BANK), nameOfLedger(CASH)], ["Main Bank", "Shop till"], "a name typed by hand stays");
  assert.equal(pluck("SELECT is_active FROM accounts WHERE id = ?", CASH), 1);
  const amounts = (report: unknown) => JSON.stringify(report).replaceAll('"Main Bank"', '"Bank"');
  assert.equal(amounts(getTrialBalance(b, u, {} as never)), amounts(named), "equal but for the name");
  agrees();

  // Money lies on the built-in account beside accounts of its own; an inactive ledger account with money comes back as an inactive account.
  const mixed = books();
  const own = mixed.account("Euro", { currencyCode: "EUR", iban: IBAN });
  mixed.receive(BANK, "5");
  mixed.receive(CASH, "6");
  mixed.sqlite.prepare("DELETE FROM bank_accounts WHERE id <> ?").run(own);
  mixed.sqlite.prepare("UPDATE accounts SET is_active = 0 WHERE id = ?").run(CASH);
  migrateWalkthroughRepairs(mixed.sqlite);
  assert.deepEqual(mixed.names(), ["Bank", "Cash", "Euro"]);
  assert.equal(A.getBankAccount(mixed.b, u, mixed.idOf("Cash"))!.is_active, 0);
  assert.equal(mixed.ledgerOf(mixed.idOf("Cash")), CASH);
  // With a bank account of its own and an unused, unlinked Bank there is nothing to show.
  const linked = books();
  linked.account("Own", { iban: IBAN });
  linked.sqlite.prepare("INSERT INTO accounts (id, name, type, subtype, is_system, is_active, created_at, updated_at) VALUES ('old-bank', 'Old bank', 'asset', 'bank', 0, 1, '2026', '2026')").run();
  migrateWalkthroughRepairs(linked.sqlite);
  assert.deepEqual(linked.names(), ["Cash", "Own"]);
});

test("an inactive account takes no new money and is offered nowhere; what is on it can still be put right", () => {
  const { b, sqlite, account, idOf, ledgerOf, receive, pay, other, cheque, customer, agrees } = books();
  const old = account("Checker FAB", { iban: IBAN });
  const main = account("Main Bank", { iban: IBAN_2 });
  const [oldLedger, mainLedger] = [ledgerOf(old), ledgerOf(main)];
  const receipt = receive(oldLedger, "300");
  const expense = other(old);
  const draft = other(old, "money_out", "draft");
  const waiting = P.createPdc(b, u, cheque({ bankAccountId: old }));
  assert.equal(deactivateQuestion(A.getBankAccount(b, u, old)!)?.replaceAll("\u00a0", " "), "Its balance is AED 250.00, and 1 cheque on it is still to be paid. It stays in your books, but can't be chosen for new money.");
  assert.equal(deactivateQuestion(A.getBankAccount(b, u, main)!), null);
  A.setBankAccountsActive(b, u, [old], false);
  assertOneList(b, ["Cash", "Main Bank"]);

  const inactive = /Checker FAB is inactive\. Choose another account, or activate it under Bank & cash\./;
  assert.throws(() => receive(oldLedger), inactive);
  assert.throws(() => pay(oldLedger), inactive);
  const credit = { sourceKind: "payment", sourceId: receipt, amount: "10" };
  assert.throws(() => createCustomerRefund(b, u, { ...credit, date: DAY, bankAccountId: oldLedger } as never), inactive);
  assert.throws(() => other(old), /active bank account/);
  assert.throws(() => T.postDraftBankTransaction(b, u, draft), /active bank account/);
  assert.throws(() => createBankTransfer(b, u, { fromBankAccountId: main, toBankAccountId: old, date: DAY, amount: "1", toAmount: "", reference: "", description: "" } as never), /two active/);
  assert.throws(() => P.createPdc(b, u, cheque({ bankAccountId: old, chequeNumber: "9" })), inactive);

  // The receipt keeps its account while something else on it changes, on its own form it is still there.
  const record = R.getReceipt(b, u, receipt)!;
  assert.ok(getReceiptFormData(b, u, "AED", record).bankAccounts.some((row) => row.id === oldLedger && row.name === "Checker FAB"));
  R.updateReceipt(b, u, receipt, { customerId: customer, date: DAY, bankAccountId: oldLedger, amount: "310", currencyCode: "AED", allocations: [] } as never);
  assert.equal(A.getBankAccount(b, u, old)!.book_balance_minor, 26_000);
  R.updateReceipt(b, u, receipt, { customerId: customer, date: DAY, bankAccountId: mainLedger, amount: "310", currencyCode: "AED", allocations: [] } as never);
  assert.throws(() => R.updateReceipt(b, u, receipt, { customerId: customer, date: DAY, bankAccountId: oldLedger, amount: "310", currencyCode: "AED", allocations: [] } as never), inactive, "back onto it is new money");
  T.saveBankTransaction(b, u, { ...T.bankTransactionToInput(T.getBankTransaction(b, u, expense)!), description: "Diesel", lines: [{ accountId: "acct-operating-expenses-6000", taxCodeId: "tax-out-of-scope", projectId: "", amount: "60", description: "" }] } as never, "post", expense);
  T.voidBankTransaction(b, u, expense);
  P.updatePdc(b, u, waiting, cheque({ bankAccountId: old, amount: "12" }));
  assert.throws(() => P.updatePdc(b, u, P.createPdc(b, u, cheque({ bankAccountId: main, chequeNumber: "10" })), cheque({ bankAccountId: old, chequeNumber: "10" })), inactive);
  assert.equal(sqlite.prepare("SELECT is_active FROM accounts WHERE id = ?").pluck().get(oldLedger), 1, "its ledger account goes on working");
  agrees();
  A.setBankAccountsActive(b, u, [old], true);
  receive(oldLedger);
  assert.ok(idOf("Checker FAB"));
});

test("a refund starts with the account the money came into", () => {
  const { b, account, ledgerOf, customer, receive } = books();
  const alpha = ledgerOf(account("Alpha Bank", { iban: IBAN }));
  const main = ledgerOf(account("Main Bank", { iban: IBAN_2 }));
  const receipt = receive(main, "3150");
  const panel = () => getUnusedMoneyOptions(b, u, "customer", { partyId: customer, currencyCode: "AED", source: { kind: "payment", sourceId: receipt } });
  assert.equal(panel().startAccountId, main);
  assert.equal(getUnusedMoneyOptions(b, u, "customer", { partyId: customer, currencyCode: "AED" }).startAccountId, main);
  // A refund paid from elsewhere since changes nothing about where this money came in.
  const refund = createCustomerRefund(b, u, { sourceKind: "payment", sourceId: receipt, amount: "10", date: DAY, bankAccountId: alpha } as never) as { id: string };
  assert.equal(panel().startAccountId, main);
  voidCustomerRefund(b, u, refund.id);

  // A credit note: the receipt on its invoice.
  const invoice = createInvoice(b, u, { customerId: customer, invoiceDate: DAY, dueDate: DAY, lines: [{ description: "Work", quantity: "1", unitPrice: "200", salesAccountId: SALES, taxCodeId: "tax-out-of-scope" }] } as never, "post") as unknown as string;
  receive(main, "200", { invoiceId: invoice, allocations: [{ invoiceId: invoice, amount: "200" }] });
  const noteId = cancelInvoiceWithCreditNote(b, u, invoice) as unknown as string;
  assert.equal(getUnusedMoneyOptions(b, u, "customer", { partyId: customer, currencyCode: "AED", source: { kind: "note", sourceId: noteId } }).startAccountId, main);

  // Inactive by now: what is usual instead.
  A.setBankAccountsActive(b, u, [getBusinessDb(b, u).sqlite.prepare("SELECT id FROM bank_accounts WHERE ledger_account_id = ?").pluck().get(main) as string], false);
  assert.equal(panel().startAccountId, alpha);
  assert.ok(!panel().bankAccounts.some((row) => row.id === main));
});

test("forms start with the page's account, else the one used last for this kind of money, else the main one; never in another currency", () => {
  const { b, sqlite, account, ledgerOf, idOf, receive, pay, other, cheque } = books();
  saveExchangeRate(b, u, { currencyCode: "USD", rateDate: "2026-01-01", rateToBase: "3.6725", source: "Manual" } as never);
  const dollar = account("ADCB Dollar", { currencyCode: "USD", iban: IBAN });
  const main = account("Main Bank", { iban: IBAN_2 });
  const start = (kind: Parameters<typeof startingAccount>[1], options: object = {}) => startingAccount(sqlite, kind, options)?.name;
  const form = () => getBankTransactionFormData(b, u);
  // Nothing used yet: the main bank account, not the first of the alphabet.
  for (const kind of ["receipt", "supplier_payment", "money_out", "transfer", "cheque_received"] as const) assert.equal(start(kind), "Main Bank", kind);
  assert.equal(moneyAccounts(sqlite).at(-1)!.name, "ADCB Dollar", "foreign accounts last");
  assert.equal(newBankTransactionInput(b, u, form(), { type: "money_out" }).bankAccountId, main);
  // Used last, for this kind only; the dollar account never by itself.
  other(idOf("Cash"));
  T.saveBankTransaction(b, u, { bankAccountId: dollar, date: DAY, type: "money_out", description: "Hosting", lines: [{ accountId: "acct-operating-expenses-6000", taxCodeId: "tax-out-of-scope", projectId: "", amount: "5" }] } as never, "post");
  assert.deepEqual([start("money_out"), start("money_in"), start("receipt")], ["Cash", "Main Bank", "Main Bank"]);
  pay(CASH);
  receive(CASH);
  const later = receive(ledgerOf(main));
  assert.deepEqual([start("supplier_payment"), start("receipt")], ["Cash", "Main Bank"]);
  R.voidReceipt(b, u, later);
  assert.equal(start("receipt"), "Cash", "a void one is no use");
  P.createPdc(b, u, cheque({ bankAccountId: idOf("Cash") }));
  assert.deepEqual([loadChequeFormOptions(b, u).startAccountIds.receivable, loadChequeFormOptions(b, u).startAccountIds.payable], [idOf("Cash"), main]);
  // The page's account wins, by either of its ids, unless the document is in another currency.
  assert.equal(start("receipt", { from: dollar }), "ADCB Dollar");
  assert.equal(start("receipt", { from: ledgerOf(dollar), currencyCode: "AED" }), "Cash");
  assert.equal(start("receipt", { currencyCode: "USD" }), "ADCB Dollar", "dollars go into the dollar account");
  assert.equal(start("receipt", { currencyCode: "EUR" }), "Cash");
  // Only a dollar account left: the person chooses.
  A.setBankAccountsActive(b, u, [main, idOf("Cash")], false);
  assert.equal(start("money_out"), undefined);
  assert.equal(newBankTransactionInput(b, u, form(), { type: "money_out" }).bankAccountId, "");
});

test("account and ledger account go by one name, whichever is renamed; the chart can't switch the ledger off", () => {
  const { b, account, idOf, nameOfLedger, pluck } = books();
  account("Main Bank", { iban: IBAN });
  account("Petty Cash", { isCashAccount: true }, idOf("Cash"));
  assert.deepEqual([nameOfLedger(BANK), nameOfLedger(CASH)], ["Main Bank", "Petty Cash"]);
  const group = pluck<string>("SELECT group_id FROM accounts WHERE id = ?", CASH);
  chart.updateAccount(b, u, CASH, { name: "Shop cash", groupId: group, isActive: true });
  assert.equal(pluck("SELECT name FROM bank_accounts WHERE ledger_account_id = ?", CASH), "Shop cash");
  for (const [id, name] of [[CASH, "Shop cash"], [BANK, "Main Bank"]]) {
    assert.throws(() => chart.updateAccount(b, u, id, { name, groupId: group, isActive: false }), new RegExp(`${name} is kept under Bank & cash\\. Deactivate it there\\.`));
    assert.throws(() => chart.deleteAccount(b, u, id), /is kept under Bank & cash\. Delete it there\./);
  }
  A.setBankAccountsActive(b, u, [idOf("Shop cash")], false);
  const row = () => chart.listAccountsWithBalances(b, u).find((entry) => entry.id === CASH)!;
  assert.deepEqual([row().isActive, row().moneyAccount], [false, true], "the chart shows what Accounts says");
  chart.updateAccount(b, u, CASH, { name: "Old shop cash", groupId: group, isActive: false });
  assert.equal(row().name, "Old shop cash");
  // A name that is taken in the chart gets a number there; the pair still belongs together.
  chart.createAccount(b, u, { name: "Mashreq", groupId: "grp-operating-expenses", isActive: true });
  account("Mashreq", { iban: IBAN }, idOf("Main Bank"));
  assert.equal(nameOfLedger(BANK), "Mashreq (2)");
  account("Mashreq Main", { iban: IBAN }, idOf("Mashreq"));
  assert.equal(nameOfLedger(BANK), "Mashreq Main");
});

test("an IBAN stands on one account; a second account or cheque alike is asked about", () => {
  const { b, account, idOf, cheque, supplier } = books();
  account("ADCB", { iban: IBAN });
  assert.throws(() => account("Main Bank", { iban: "AE07 0331 2345 6789 0123 456" }), /The IBAN AE07 .* is already on ADCB\./);
  A.setBankAccountsActive(b, u, [idOf("ADCB")], false);
  assert.throws(() => account("Main Bank", { iban: IBAN }), /already on ADCB\. That account is inactive: activate it instead\./);
  account("ADCB", { iban: IBAN }, idOf("ADCB"));

  const like = (name: string, more: object = {}, id?: string) => A.accountWithSameName(b, u, { name, currencyCode: "AED", ...more } as never, id);
  assert.equal(like(" adcb "), "ADCB");
  assert.equal(like("cash", { isCashAccount: true }), "Cash");
  assert.equal(like("ADCB", {}, idOf("ADCB")), null, "its own name");
  assert.equal(like("Cash", {}, idOf("ADCB")), "Cash");
  assert.equal(like("New"), null);
  const fresh = books();
  assert.equal(A.accountWithSameName(fresh.b, u, { name: "Bank", currencyCode: "AED" } as never), null, "it takes the ready-made one's place");

  const main = account("Main Bank", { iban: IBAN_2 });
  const first = P.createPdc(b, u, cheque({ bankAccountId: main }));
  const ask = (more: object = {}, id?: string) => P.chequeWithSameNumber(b, u, cheque({ bankAccountId: main, ...more }), id);
  assert.equal(ask(), "Cheque 778120 of Gulf Trading is already there: PDC-0001");
  assert.ok(ask({ chequeNumber: "0778120" }), "zeros in front are the same number");
  assert.equal(ask({ chequeNumber: "778121" }), null);
  assert.equal(ask({ customerId: createCustomer(b, u, { name: "Other", isActive: true } as never) }), null, "another customer's bank may have the same number");
  assert.equal(ask({ amount: "11" }, first), null, "the cheque itself");
  const second = P.createPdc(b, u, cheque({ bankAccountId: main, chequeNumber: "5" }));
  assert.ok(ask({}, second), "its number changed to a taken one");
  // Ours: one number per cheque book, whoever gets it.
  const issued = { direction: "payable", customerId: "", supplierId: supplier };
  P.createPdc(b, u, cheque({ bankAccountId: main, ...issued }));
  const another = createSupplier(b, u, { name: "Second supplier", isActive: true } as never);
  assert.match(ask({ ...issued, supplierId: another })!, /to Rent Co is already there/);
  assert.equal(ask({ ...issued, supplierId: another, bankAccountId: idOf("Cash") }), null);
  P.cancelPdc(b, u, first);
  assert.equal(ask(), null, "a cancelled one is out of the way");
});

test("opening balances go on the accounts under Accounts and show there", () => {
  const { b, idOf, account, agrees } = books();
  account("Main Bank", { iban: IBAN });
  saveOpeningBalances(b, u, "2025-12-31", [{ accountId: BANK, debitMinor: 100_000, creditMinor: 0 }, { accountId: CASH, debitMinor: 5_000, creditMinor: 0 }]);
  assert.deepEqual([idOf("Main Bank"), idOf("Cash")].map((id) => A.getBankAccount(b, u, id)!.book_balance_minor), [100_000, 5_000]);
  assertOneList(b, ["Cash", "Main Bank"]);
  agrees();
});
