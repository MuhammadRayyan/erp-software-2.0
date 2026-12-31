import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { setOtherCurrencies } from "../support/other-currencies";

// The starting balance on a bank account's form: an older open form never puts an older balance back, and a rate
// comes back as it was typed.
Object.assign(process.env, { ERP_DATA_DIR: mkdtempSync(path.join(tmpdir(), "modern-erp-starting-")), BETTER_AUTH_SECRET: "e2e-secret-starting", NODE_ENV: "test" });

const { seedDemoData } = await import("../../src/core/db/seed");
const { getBusinessDb } = await import("../../src/core/db/business");
const { createBusiness } = await import("../../src/core/businesses/business-service");
const { saveBankAccount } = await import("../../src/modules/banking/bank-account-service");
const { getStartingBalanceForForm } = await import("../../src/modules/banking/starting-balance-service");
const { saveCurrency } = await import("../../src/modules/currency/exchange-rate");

const u = (await seedDemoData()).admin.id;
const b = createBusiness({ name: "Starting LLC", country: "United Arab Emirates", currency: "AED", financialYearStartMonth: 1 }, u).id;
const { sqlite } = getBusinessDb(b, u);
setOtherCurrencies(sqlite);
saveCurrency(b, u, { code: "USD", name: "US Dollar", symbol: "$", minorUnit: 2, isActive: true });
const ledgerOf = (accountId: string | null) => (accountId ? (sqlite.prepare("SELECT ledger_account_id FROM bank_accounts WHERE id = ?").pluck().get(accountId) as string) : null);
const open = (accountId: string | null) => getStartingBalanceForForm(b, u, ledgerOf(accountId))!.startingBalance;
const save = (accountId: string | null, name: string, currencyCode: string, startingBalance: object) =>
  saveBankAccount(b, u, { name, currencyCode, isActive: true, ledgerAccountId: ledgerOf(accountId) ?? "", startingBalance } as never, accountId ?? undefined) as unknown as string;
const nameOf = (accountId: string) => sqlite.prepare("SELECT name FROM bank_accounts WHERE id = ?").pluck().get(accountId);

test("a rate comes back as it was typed", () => {
  const account = save(null, "Dollars", "USD", { ...open(null), amount: "1234.56", rate: "3.6725" });
  assert.deepEqual([open(account).amount, open(account).rate], ["1234.56", "3.6725"]);
  for (const [amount, rate] of [["-987654.32", "3.6725"], ["1000", "3.67"], ["50000.01", "3.672512"], ["200", "4"]]) {
    save(account, "Dollars", "USD", { ...open(account), amount, rate });
    assert.equal(open(account).rate, rate, amount);
  }
  // Few cents carry few decimals; the dirhams stay the same whatever is shown.
  save(account, "Dollars", "USD", { ...open(account), amount: "0.10", rate: "3.6725" });
  const books = () => sqlite.prepare("SELECT debit_minor, credit_minor, currency_amount_minor FROM journal_lines ORDER BY debit_minor").all();
  const before = books();
  save(account, "Dollars", "USD", { ...open(account), opened: undefined });
  assert.deepEqual(books(), before);
  save(account, "Dollars", "USD", { ...open(account), amount: "0" });
});

test("only the name changed: a newer starting balance stays; both changed: it is refused and nothing is stored", () => {
  const account = save(null, "Main", "AED", { ...open(null), amount: "100.00" });
  const older = open(account);
  save(account, "Main", "AED", { ...open(account), amount: "250.00" });
  save(account, "Main renamed", "AED", older);
  assert.deepEqual([nameOf(account), open(account).amount], ["Main renamed", "250.00"]);
  assert.throws(() => save(account, "Third name", "AED", { ...older, amount: "300.00" }), /^Error: The starting balance was changed after you opened this form\. Open the account again to change it\.$/);
  assert.deepEqual([nameOf(account), open(account).amount], ["Main renamed", "250.00"]);
  save(account, "Main renamed", "AED", { ...open(account), amount: "300" });
  assert.equal(open(account).amount, "300.00");
  save(account, "Main renamed", "AED", { ...open(account), amount: "" });
  assert.equal(open(account).amount, "");
});
