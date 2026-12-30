import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";

Object.assign(process.env, {
  ERP_DATA_DIR: mkdtempSync(path.join(tmpdir(), "modern-erp-bank-auto-ledger-")),
  BETTER_AUTH_SECRET: "e2e-secret-bank-auto-ledger",
  NODE_ENV: "test",
});

const { seedDemoData } = await import("../../src/core/db/seed");
const { getBusinessDb } = await import("../../src/core/db/business");
const { saveBankAccount, getBankAccount, setBankAccountsActive } = await import("../../src/modules/banking/bank-account-service");

// The Accounts screens no longer ask for a GL account: saving picks or creates one.
test("bank and cash accounts get their own ledgers without a GL field", async () => {
  const seeded = await seedDemoData();
  const businessId = seeded.business.id;
  const userId = seeded.admin.id;
  const { sqlite } = getBusinessDb(businessId, userId);
  const base = seeded.business.currency;
  const blank = { accountCode: "", bankName: "", accountNumberMasked: "", iban: "", currencyCode: base, ledgerAccountId: "", isActive: true };
  const countAccounts = () => (sqlite.prepare("SELECT COUNT(*) AS n FROM accounts").get() as { n: number }).n;
  const ledgerOf = (id: string) => sqlite.prepare("SELECT a.name, a.type, a.subtype FROM bank_accounts b JOIN accounts a ON a.id = b.ledger_account_id WHERE b.id = ?").get(id) as { name: string; type: string; subtype: string };

  // A new bank account gets a new Bank ledger named after it.
  const bankId = saveBankAccount(businessId, userId, { ...blank, name: "Mashreq Current", bankName: "Mashreq", iban: "AE070331234567890123456", isCashAccount: false });
  assert.deepEqual(ledgerOf(bankId), { name: "Mashreq Current", type: "asset", subtype: "bank" });

  // A new cash account maps to a Cash ledger.
  const cashId = saveBankAccount(businessId, userId, { ...blank, name: "Front Desk Cash", isCashAccount: true });
  assert.equal(ledgerOf(cashId).subtype, "cash");

  // Renaming the account renames the ledger it created; the type can't be switched by the client.
  saveBankAccount(businessId, userId, { ...blank, name: "Mashreq Main", bankName: "Mashreq", iban: "AE070331234567890123456", isCashAccount: true }, bankId);
  assert.equal(ledgerOf(bankId).name, "Mashreq Main");
  assert.equal(getBankAccount(businessId, userId, bankId)?.is_cash_account, 0);

  // Only the name is needed; an IBAN is checked when it starts with a country.
  const numberOf = (id: string) => getBankAccount(businessId, userId, id)?.iban;
  assert.equal(numberOf(saveBankAccount(businessId, userId, { ...blank, name: "Company card", isCashAccount: false })), null);
  assert.equal(numberOf(saveBankAccount(businessId, userId, { ...blank, name: "Account in India", iban: "5010 0234 567891", isCashAccount: false })), "50100234567891");
  assert.throws(() => saveBankAccount(businessId, userId, { ...blank, name: "Typing mistake", iban: "AE070331234567890123457", isCashAccount: false }), /valid IBAN/);

  // A rejected save adds no ledger to the chart of accounts.
  const before = countAccounts();
  assert.throws(() => saveBankAccount(businessId, userId, { ...blank, name: "Bad Currency", currencyCode: "ZZZ", isCashAccount: false }));
  assert.equal(countAccounts(), before);

  // Activate / deactivate from the row menu.
  const result = setBankAccountsActive(businessId, userId, [cashId], false);
  assert.equal(result.successCount, 1);
  assert.equal(getBankAccount(businessId, userId, cashId)?.is_active, 0);
});
