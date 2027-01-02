import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";

// Decision 13: a foreign account at zero stands at zero in dirhams too, after
// whatever is posted, edited, moved or deleted, and its month-end value stays.

const { seedDemoData } = await import("../../src/core/db/seed");
const { getBusinessDb } = await import("../../src/core/db/business");
const { createCustomer } = await import("../../src/modules/customers/customer-service");
const { createSupplier } = await import("../../src/modules/suppliers/supplier-service");
const { saveBankAccount } = await import("../../src/modules/banking/bank-account-service");
const transfers = await import("../../src/modules/banking/bank-transfer-service");
const { saveBankTransaction, voidBankTransaction } = await import("../../src/modules/banking/bank-transaction-service");
const receipts = await import("../../src/modules/receipts/receipt-service");
const payments = await import("../../src/modules/supplier-payments/supplier-payment-service");
const { saveExchangeRate } = await import("../../src/modules/currency/exchange-rate");
const { setFinancialLockDate } = await import("../../src/modules/accounting/services/financial-lock-service");
const fx = await import("../../src/modules/accounting/services/fx-revaluation-service");
const { getCashFlowStatement } = await import("../../src/modules/reports/cash-flow-statement-service");
const { getProfitAndLoss } = await import("../../src/modules/reports/report-service");
const { reconcileBusinessDatabase } = await import("../../src/core/db/reconciliation");

const seeded = await seedDemoData();
const b = seeded.business.id;
const u = seeded.admin.id;
const { sqlite } = getBusinessDb(b, u);
const pluck = <T>(sql: string, ...params: unknown[]) => sqlite.prepare(sql).pluck().get(...params) as T;
const mainLedger = pluck<string>("SELECT default_bank_account_id FROM business_accounting_settings");
const main = pluck<string>("SELECT id FROM bank_accounts WHERE ledger_account_id = ?", mainLedger);
const expense = pluck<string>("SELECT default_purchase_expense_account_id FROM business_accounting_settings");
for (const [rateDate, rateToBase] of [["2036-12-01", "4.000000"], ["2036-12-20", "4.400000"], ["2036-12-31", "4.500000"], ["2037-01-10", "4.600000"]] as const) {
  saveExchangeRate(b, u, { currencyCode: "EUR", rateDate, rateToBase, source: "Manual", sourceReference: "test" });
}
const customerId = createCustomer(b, u, { name: "Euro Client", isActive: true } as never) as string;
const supplier = createSupplier(b, u, { name: "Euro Vendor", isActive: true } as never) as unknown;
const supplierId = typeof supplier === "string" ? supplier : (supplier as { id: string }).id;

function euros() {
  const id = saveBankAccount(b, u, { name: `Euro ${randomUUID().slice(0, 6)}`, bankName: "Test", accountNumberMasked: "", currencyCode: "EUR", ledgerAccountId: "", isCashAccount: false, isActive: true } as never);
  return { id, ledger: pluck<string>("SELECT ledger_account_id FROM bank_accounts WHERE id = ?", id) };
}
type Account = ReturnType<typeof euros>;
const into = (account: Account, amount: string, date = "2036-12-01") => receipts.createReceipt(b, u, { customerId, date, bankAccountId: account.ledger, currencyCode: "EUR", amount } as never).id;
const move = (account: Account, amount: string, toAmount: string, date = "2036-12-20") => transfers.createBankTransfer(b, u, { fromBankAccountId: account.id, toBankAccountId: main, date, amount, toAmount } as never);
/** An account's balance in its own currency and in dirhams, up to a day. */
const stands = (account: Account, date = "9999-12-31") => {
  const row = sqlite.prepare(`SELECT COALESCE(SUM(jl.currency_amount_minor), 0) AS own, COALESCE(SUM(jl.debit_minor - jl.credit_minor), 0) AS base FROM journal_lines jl
    INNER JOIN journal_entries je ON je.id = jl.journal_entry_id WHERE jl.account_id = ? AND je.date <= ?`).get(account.ledger, date) as { own: number; base: number };
  return [row.own, row.base];
};
const fxOf = (sourceId: string) => pluck<number>(`SELECT COALESCE(SUM(jl.credit_minor - jl.debit_minor), 0) FROM journal_lines jl INNER JOIN journal_entries je ON je.id = jl.journal_entry_id
  WHERE je.source_id = ? AND jl.account_id IN (SELECT realized_fx_gain_account_id FROM business_accounting_settings UNION SELECT realized_fx_loss_account_id FROM business_accounting_settings)`, sourceId);
test.afterEach(() => void reconcileBusinessDatabase(sqlite));

test("the case of the books: in at 4.00, out at 4.40, AED 8,780 arrived: a gain of 780 in one entry", () => {
  const account = euros();
  into(account, "2000.00");
  const id = move(account, "2000.00", "8780.00");
  assert.deepEqual(stands(account), [0, 0]);
  assert.equal(fxOf(id), 78_000);
  assert.equal(pluck("SELECT COUNT(*) FROM journal_entries WHERE source_id = ?", id), 1);
});

test("edit takes back exactly that: no longer empty, empty again, another day, deleted", () => {
  const account = euros();
  into(account, "2000.00");
  const id = move(account, "2000.00", "8780.00");
  const input = { fromBankAccountId: account.id, toBankAccountId: main, date: "2036-12-20" };
  transfers.updateBankTransfer(b, u, id, { ...input, amount: "1500.00", toAmount: "6585.00" } as never);
  assert.deepEqual(stands(account), [50_000, 800_000 - 660_000]);
  assert.equal(fxOf(id), 658_500 - 660_000);
  transfers.updateBankTransfer(b, u, id, { ...input, amount: "2000.00", toAmount: "8780.00" } as never);
  assert.deepEqual([stands(account), fxOf(id)], [[0, 0], 78_000]);
  transfers.updateBankTransfer(b, u, id, { ...input, date: "2036-12-25", amount: "2000.00", toAmount: "8780.00" } as never);
  assert.deepEqual([stands(account), stands(account, "2036-12-20"), fxOf(id)], [[0, 0], [200_000, 800_000], 78_000]);
  transfers.voidBankTransfer(b, u, id);
  assert.deepEqual(stands(account), [200_000, 800_000]);
});

test("payments and expenses close it as well, and so does deleting what was typed twice", () => {
  const account = euros();
  into(account, "300.00");
  const twice = into(account, "300.00", "2036-12-20");
  const payment = payments.createSupplierPayment(b, u, { supplierId, date: "2036-12-20", bankAccountId: account.ledger, currencyCode: "EUR", amount: "100.00" } as never).id;
  const spent = saveBankTransaction(b, u, { bankAccountId: account.id, date: "2036-12-21", type: "money_out", description: "Fair", lines: [{ accountId: expense, taxCodeId: "tax-out-of-scope", amount: "200.00" }] } as never, "post");
  assert.equal(stands(account)[0], 30_000);
  receipts.voidReceipt(b, u, twice);
  assert.deepEqual(stands(account), [0, 0]);
  assert.equal(fxOf(spent), 12_000, "300 euros worth 40 fils more each");
  voidBankTransaction(b, u, spent);
  assert.deepEqual(stands(account), [20_000, 120_000 - 44_000]);
  assert.equal(fxOf(payment), 0);
});

test("entered late, before the day it was emptied: the gain follows", () => {
  const account = euros();
  const id = move(account, "1000.00", "4400.00");
  assert.equal(stands(account)[0], -100_000);
  into(account, "1000.00", "2036-12-02");
  assert.deepEqual([stands(account), fxOf(id)], [[0, 0], 40_000]);
  // Money that came later does not hide the day it stood at zero.
  into(account, "50.00", "2037-01-10");
  assert.deepEqual([stands(account, "2037-01-09"), stands(account)], [[0, 0], [5_000, 23_000]]);
});

test("the last fils: a loss, and nothing to do at the fixed rate of the dollar", () => {
  const account = euros();
  into(account, "100.00", "2036-12-20");
  const id = move(account, "100.00", "400.00", "2036-12-02");
  assert.deepEqual(stands(account), [0, 0]);
  // 100 out at 4.00 on the 2nd, in at 4.40 on the 20th: the receipt's day empties it.
  assert.equal(fxOf(id), 0);
});

test("the value at month end stays with the bank account and is taken back for invoices", () => {
  const account = euros();
  into(account, "1000.00", "2036-12-20");
  const run = fx.postFxRevaluation(b, u, { date: "2036-12-31", rates: { EUR: "4.5", USD: "3.6725" } });
  assert.equal(stands(account, "2036-12-31")[1], 450_000);
  assert.deepEqual(stands(account), [100_000, 450_000], "also after the next day");
  assert.equal(fx.getFxRevaluationChange(b, u, run.id), null);
  const id = move(account, "1000.00", "4600.00", "2037-01-10");
  assert.deepEqual(stands(account), [0, 0]);
  assert.equal(fxOf(id), 10_000, "only what came after the valuation");
  fx.voidFxRevaluation(b, u, run.id);
  assert.deepEqual([stands(account), fxOf(id)], [[0, 0], 20_000], "without it, all of it is the transfer's");
});

test("a closed month is left alone", () => {
  const account = euros();
  into(account, "10.00");
  const id = move(account, "10.00", "44.00");
  sqlite.prepare("DELETE FROM journal_lines WHERE position >= 1000 AND journal_entry_id = (SELECT id FROM journal_entries WHERE source_id = ?)").run(id);
  setFinancialLockDate(b, u, "2036-12-31");
  into(account, "20.00", "2037-01-10");
  assert.equal(stands(account, "2036-12-31")[1], -400, "as it was left before the app closed it");
  move(account, "20.00", "92.00", "2037-01-11");
  assert.deepEqual(stands(account), [0, 0], "closed on the next day it stands at zero");
  setFinancialLockDate(b, u, "");
});

test("the cash flow statement still ends at what the accounts hold", () => {
  const statement = getCashFlowStatement(b, u, { dateFrom: "2036-12-01", dateTo: "2037-01-31" }) as unknown as { openingMinor: number; closingMinor: number };
  const held = pluck<number>("SELECT SUM(jl.debit_minor - jl.credit_minor) FROM journal_lines jl INNER JOIN journal_entries je ON je.id = jl.journal_entry_id INNER JOIN accounts a ON a.id = jl.account_id WHERE a.subtype IN ('bank', 'cash') AND je.date <= '2037-01-31'");
  assert.equal(statement.closingMinor, held, JSON.stringify(Object.keys(statement)));
  assert.ok(getProfitAndLoss(b, u, "2036-12-01", "2037-01-31", "cash"));
});

const unrealizedOf = (runId: string) => pluck<number>(`SELECT COALESCE(SUM(jl.credit_minor - jl.debit_minor), 0) FROM journal_lines jl INNER JOIN journal_entries je ON je.id = jl.journal_entry_id
  WHERE je.source_id = ? AND jl.account_id = (SELECT unrealized_fx_account_id FROM business_accounting_settings)`, runId);
const value = (date: string, rate: string) => fx.postFxRevaluation(b, u, { date, rates: { EUR: rate } }).id;

test("emptied late, before the month-end value: that value goes back inside its own entry, and comes again", () => {
  const [account, beside] = [euros(), euros()];
  into(account, "1000.00");
  into(beside, "100.00");
  const others = unrealizedOf("none");
  const run = value("2036-12-31", "4.500000");
  const booked = unrealizedOf(run);
  assert.deepEqual([stands(account, "2036-12-30"), stands(account)], [[100_000, 400_000], [100_000, 450_000]]);
  const id = move(account, "1000.00", "4100.00");
  assert.deepEqual([stands(account, "2036-12-20"), stands(account, "2036-12-31"), stands(account)], [[0, 0], [0, 0], [0, 0]]);
  assert.equal(fxOf(id), 10_000);
  assert.equal(unrealizedOf(run), booked - 50_000);
  assert.equal(stands(beside)[1], 45_000);
  // Changed: some is left, and then all of it goes again.
  const input = { fromBankAccountId: account.id, toBankAccountId: main, date: "2036-12-20" };
  transfers.updateBankTransfer(b, u, id, { ...input, amount: "400.00", toAmount: "1640.00" } as never);
  assert.equal(unrealizedOf(run), booked);
  transfers.updateBankTransfer(b, u, id, { ...input, amount: "1000.00", toAmount: "4000.00" } as never);
  assert.deepEqual([stands(account), fxOf(id), unrealizedOf(run)], [[0, 0], 0, booked - 50_000]);
  // Moved behind the value: it is money of the later day, and the gain of the month stays.
  transfers.updateBankTransfer(b, u, id, { ...input, date: "2037-01-10", amount: "1000.00", toAmount: "4600.00" } as never);
  assert.deepEqual([stands(account, "2036-12-31"), stands(account), unrealizedOf(run), fxOf(id)], [[100_000, 450_000], [0, 0], booked, 10_000]);
  transfers.voidBankTransfer(b, u, id);
  assert.deepEqual([stands(account), unrealizedOf(run)], [[100_000, 450_000], booked]);
  assert.equal(others, 0);

  // Two month ends behind it: each gives back its own.
  const next = value("2037-01-31", "4.700000");
  const before = [unrealizedOf(run), unrealizedOf(next)];
  const late = move(account, "1000.00", "4000.00", "2036-12-10");
  assert.deepEqual([unrealizedOf(run), unrealizedOf(next)], [before[0] - 50_000, before[1] - 20_000]);
  assert.deepEqual([stands(account, "2036-12-31"), stands(account)], [[0, 0], [0, 0]]);
  // The value itself taken back and done again, while the money is gone.
  fx.voidFxRevaluation(b, u, run);
  assert.deepEqual([stands(account, "2036-12-31"), stands(account)], [[0, 0], [0, 0]]);
  transfers.voidBankTransfer(b, u, late);
  assert.equal(stands(account)[0], 100_000);
  fx.voidFxRevaluation(b, u, next);
  assert.deepEqual(stands(account), [100_000, 400_000]);
});

test("a loss at month end goes back the same way, and two accounts of one valuation each keep their own", () => {
  const [one, two] = [euros(), euros()];
  into(one, "1000.00");
  into(two, "200.00");
  const run = value("2036-12-31", "3.900000");
  const [a, z] = [move(one, "1000.00", "4000.00"), move(two, "200.00", "800.00")];
  assert.deepEqual([stands(one), stands(two)], [[0, 0], [0, 0]]);
  transfers.voidBankTransfer(b, u, a);
  assert.deepEqual([stands(one), stands(two)], [[100_000, 390_000], [0, 0]]);
  transfers.voidBankTransfer(b, u, z);
  assert.deepEqual([stands(one), stands(two)], [[100_000, 390_000], [20_000, 78_000]]);
  assert.equal(pluck("SELECT COUNT(*) FROM journal_lines jl INNER JOIN journal_entries je ON je.id = jl.journal_entry_id WHERE je.source_id = ? AND jl.position >= 1000", run), 0);
  fx.voidFxRevaluation(b, u, run);
});
