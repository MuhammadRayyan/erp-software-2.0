import { assertUnchanged } from "@/modules/shared/record-version";
import { assertSavePermission, assertMutationPermission } from "@/core/permissions/mutation-permissions";
import { freeAccountName, insertAccountRow, isNameGivenFor } from "@/modules/accounting/services/account-group-service";
import { nameKey } from "@/lib/same-name";
import { cache } from "react";
import { randomUUID } from "node:crypto";
import { getBusinessDb } from "@/core/db/business";
import { getBaseCurrency, getCurrency } from "@/modules/currency/currency";
import { bankAccountInputSchema, type BankAccountInput } from "./bank-account-input";
import { BANK_AMOUNT_SQL } from "./bank-currency";
import { balanceDatedAhead, balanceUpToToday } from "@/modules/accounting/balance-today";
import { getBusinessTodayIso } from "@/core/format";
import { runBatch } from "@/modules/shared/batch";
import { recordActivity } from "@/modules/activity-log/activity-log-service";
import { isMoneyAccountUsed } from "@/modules/shared/delete-unused-service";
import { READY_MADE_BANK_ID } from "@/core/db/business-migrations";
import { formatIban } from "./iban";
import { saveStartingBalance } from "./starting-balance-service";

export type BankAccountRow = {
  id: string;
  name: string;
  account_code: string | null;
  bank_name: string | null;
  account_number_masked: string | null;
  iban: string | null;
  swift_bic: string | null;
  currency_code: string;
  ledger_account_id: string;
  ledger_name: string;
  is_cash_account: number;
  is_active: number;
  /** Balance up to today, in the account's own currency. */
  book_balance_minor: number;
  /** What the entries dated after today add to it. */
  later_balance_minor: number;
  /** The same balance in the base currency of the ledger (another figure for foreign accounts). */
  base_balance_minor: number;
  /** The bank's balance at the last completed reconciliation, and its date. */
  statement_balance_minor: number | null;
  statement_date: string | null;
  unreconciled_count: number;
  /** Cheques on it still to be paid. */
  open_cheque_count: number;
};

/** One account (`@id`) or all of them (`@id` null). */
const ACCOUNT_SELECT = `
    SELECT ba.id, ba.name, ba.account_code, ba.bank_name, ba.account_number_masked, ba.iban, ba.swift_bic,
      ba.currency_code, ba.ledger_account_id, ba.is_cash_account, ba.is_active,
      a.name AS ledger_name,
      COALESCE(held.book_minor, 0) AS book_balance_minor, COALESCE(held.later_minor, 0) AS later_balance_minor,
      COALESCE(held.base_minor, 0) AS base_balance_minor,
      last.statement_ending_balance_minor AS statement_balance_minor, last.statement_date,
      (
        SELECT COUNT(*) FROM bank_statement_lines bsl
        WHERE bsl.bank_account_id = ba.id AND bsl.match_status = 'unmatched'
      ) AS unreconciled_count,
      (SELECT COUNT(*) FROM post_dated_cheques p WHERE p.bank_account_id = ba.id AND p.status IN ('held', 'deposited')) AS open_cheque_count
    FROM bank_accounts ba
    INNER JOIN accounts a ON a.id = ba.ledger_account_id
    LEFT JOIN (
      SELECT jl.account_id, ${balanceUpToToday(BANK_AMOUNT_SQL)} AS book_minor, ${balanceDatedAhead(BANK_AMOUNT_SQL)} AS later_minor,
        ${balanceUpToToday("jl.debit_minor - jl.credit_minor")} AS base_minor
      FROM journal_lines jl
      INNER JOIN journal_entries je ON je.id = jl.journal_entry_id AND je.status = 'posted'
      WHERE jl.account_id IN (SELECT ledger_account_id FROM bank_accounts WHERE @id IS NULL OR id = @id)
      GROUP BY jl.account_id
    ) held ON held.account_id = ba.ledger_account_id
    LEFT JOIN bank_reconciliations last ON last.id = (
      SELECT br.id FROM bank_reconciliations br
      WHERE br.bank_account_id = ba.id AND br.status = 'completed'
      ORDER BY br.statement_date DESC, br.completed_at DESC LIMIT 1
    )
    WHERE ba.is_owner = 0 AND (@id IS NULL OR ba.id = @id)
  `;

export const listBankAccounts = cache((businessId: string, userId: string, includeInactive = true) => {
  const { sqlite } = getBusinessDb(businessId, userId);
  return sqlite.prepare(`${ACCOUNT_SELECT} ${includeInactive ? "" : "AND ba.is_active = 1"} ORDER BY ba.is_active DESC, ba.name`).all({ id: null, today: getBusinessTodayIso() }) as BankAccountRow[];
});

export function getBankAccount(businessId: string, userId: string, bankAccountId: string) {
  const { sqlite } = getBusinessDb(businessId, userId);
  return sqlite.prepare(ACCOUNT_SELECT).get({ id: bankAccountId, today: getBusinessTodayIso() }) as BankAccountRow | undefined;
}

function validateLedger(
  sqlite: ReturnType<typeof getBusinessDb>["sqlite"],
  ledgerAccountId: string,
  isCashAccount: boolean,
  excludeBankAccountId?: string,
) {
  const ledger = sqlite.prepare(`
    SELECT id, subtype FROM accounts
    WHERE id = ? AND is_active = 1 AND type = 'asset' AND subtype IN ('bank', 'cash')
  `).get(ledgerAccountId) as { id: string; subtype: "bank" | "cash" } | undefined;
  if (!ledger) throw new Error("Choose an active bank or cash account from the chart of accounts.");
  if (isCashAccount !== (ledger.subtype === "cash")) {
    throw new Error(isCashAccount
      ? "A cash account must use a cash account from the chart of accounts."
      : "A bank account must use a bank account from the chart of accounts.");
  }
  const duplicate = sqlite.prepare(`
    SELECT id FROM bank_accounts WHERE ledger_account_id = ?${excludeBankAccountId ? " AND id <> ?" : ""}
  `).get(...(excludeBankAccountId ? [ledgerAccountId, excludeBankAccountId] : [ledgerAccountId]));
  if (duplicate) throw new Error("This ledger account is already used by another bank account.");
}

/**
 * The "Bank" every business starts with, while nobody has used or filled it
 * in: the first bank account somebody adds takes its place, and with it the
 * ledger account whose bank details invoices print.
 */
function untouchedReadyMadeBank(sqlite: ReturnType<typeof getBusinessDb>["sqlite"], ledgerId: string) {
  const bank = sqlite.prepare(`
    SELECT id, ledger_account_id AS ledgerId FROM bank_accounts
    WHERE id = ? AND name = 'Bank' AND COALESCE(iban, '') = '' AND COALESCE(bank_name, '') = '' AND COALESCE(account_number_masked, '') = '' AND ? IN ('', ledger_account_id)
  `).get(READY_MADE_BANK_ID, ledgerId) as { id: string; ledgerId: string } | undefined;
  return bank && !isMoneyAccountUsed(sqlite, bank.id, bank.ledgerId) ? bank : undefined;
}

/** An IBAN stands on one account only. */
function assertIbanFree(sqlite: ReturnType<typeof getBusinessDb>["sqlite"], iban: string, exceptId: string) {
  const other = sqlite.prepare("SELECT name, is_active FROM bank_accounts WHERE iban = ? AND id <> ?").get(iban, exceptId) as { name: string; is_active: number } | undefined;
  if (other) throw new Error(`The IBAN ${formatIban(iban)} is already on ${other.name}.${other.is_active ? "" : " That account is inactive: activate it instead."}`);
}

/** Another account with this name, for the question before a second one is saved; null when there is none, or for the ready-made "Bank" a new bank account replaces. */
export function accountWithSameName(businessId: string, userId: string, input: BankAccountInput, bankAccountId?: string): string | null {
  const { sqlite } = getBusinessDb(businessId, userId);
  const current = bankAccountId ? sqlite.prepare("SELECT name FROM bank_accounts WHERE id = ?").pluck().get(bankAccountId) as string | undefined : undefined;
  if (current && nameKey(current) === nameKey(input.name)) return null;
  const same = (sqlite.prepare("SELECT id, name FROM bank_accounts WHERE id <> ?").all(bankAccountId ?? "") as { id: string; name: string }[]).filter((account) => nameKey(account.name) === nameKey(input.name));
  if (!same.length) return null;
  const replaced = !bankAccountId && !input.isCashAccount && input.currencyCode === getBaseCurrency(sqlite).code ? untouchedReadyMadeBank(sqlite, "")?.id : undefined;
  return same.find((account) => account.id !== replaced)?.name ?? null;
}

/**
 * Picks the GL account for a new bank or cash account so the user never has
 * to: the business's default Bank ledger for its first base-currency bank
 * account, the first unmapped Cash ledger for cash, otherwise a new ledger
 * named after the account. A foreign-currency account always gets a new,
 * empty ledger (its entries must all carry the account currency).
 */
function resolveLedgerForNewAccount(
  sqlite: ReturnType<typeof getBusinessDb>["sqlite"],
  name: string,
  isCashAccount: boolean,
  isForeign: boolean,
  now: string,
): { id: string; created: boolean } {
  const subtype = isCashAccount ? "cash" : "bank";
  if (!isForeign) {
    const existing = isCashAccount
      ? sqlite.prepare(`
          SELECT a.id FROM accounts a
          WHERE a.subtype = 'cash' AND a.type = 'asset' AND a.is_active = 1
            AND a.id NOT IN (SELECT ledger_account_id FROM bank_accounts)
          ORDER BY a.name LIMIT 1
        `).get() as { id: string } | undefined
      : sqlite.prepare(`
          SELECT a.id FROM business_accounting_settings s
          JOIN accounts a ON a.id = s.default_bank_account_id
          WHERE s.id = 'default' AND a.subtype = 'bank' AND a.type = 'asset' AND a.is_active = 1
            AND a.id NOT IN (SELECT ledger_account_id FROM bank_accounts)
        `).get() as { id: string } | undefined;
    if (existing) return { id: existing.id, created: false };
  }
  const id = randomUUID();
  insertAccountRow(sqlite, { id, name, type: "asset", subtype, isSystem: false, now });
  return { id, created: true };
}

/** Activates or deactivates accounts (the row menu and bulk actions). */
export function setBankAccountsActive(businessId: string, userId: string, ids: readonly string[], active: boolean) {
  assertMutationPermission(businessId, userId, "banking", "edit");
  const { sqlite } = getBusinessDb(businessId, userId);
  const update = sqlite.prepare("UPDATE bank_accounts SET is_active = ?, updated_at = ? WHERE id = ?");
  const name = sqlite.prepare("SELECT name FROM bank_accounts WHERE id = ?");
  const now = new Date().toISOString();
  return runBatch(ids, (id) => {
    if (update.run(active ? 1 : 0, now, id).changes !== 1) throw new Error("Account not found.");
    const accountName = (name.get(id) as { name: string }).name;
    recordActivity(businessId, {
      userId, action: "updated", entityType: "bank_account", entityId: id, entityNumber: accountName,
      summary: `${active ? "Activated" : "Deactivated"} account "${accountName}"`, sqlite,
    });
  }, (id) => (name.get(id) as { name: string } | undefined)?.name);
}

export function saveBankAccount(
  businessId: string,
  userId: string,
  input: BankAccountInput,
  editedId?: string,
) {
  assertSavePermission(businessId, userId, "banking", editedId, "draft");
  const data = bankAccountInputSchema.parse(input);
  const context = getBusinessDb(businessId, userId);
  // One transaction: a ledger created or renamed here is rolled back if a later check fails.
  return context.sqlite.transaction(() => {
  const base = getBaseCurrency(context.sqlite);
  const now = new Date().toISOString();
  const bankAccountId = editedId ?? (data.isCashAccount || data.currencyCode !== base.code ? undefined : untouchedReadyMadeBank(context.sqlite, data.ledgerAccountId)?.id);
  const id = bankAccountId ?? randomUUID();
  const current = bankAccountId
    ? context.sqlite.prepare("SELECT id, name, iban, ledger_account_id, currency_code, is_cash_account FROM bank_accounts WHERE id = ? AND is_owner = 0").get(bankAccountId) as { id: string; name: string; iban: string | null; ledger_account_id: string; currency_code: string; is_cash_account: number } | undefined
    : undefined;
  if (bankAccountId && !current) throw new Error("Bank account not found.");
  if (data.currencyCode !== current?.currency_code) getCurrency(context.sqlite, data.currencyCode, true);
  if (editedId) assertUnchanged(context.sqlite, "bank_accounts", editedId, data.version, "account");
  // The type (bank or cash) is chosen when the account is created and never changes.
  if (current) data.isCashAccount = Boolean(current.is_cash_account);
  if (!data.isCashAccount && data.iban && data.iban !== current?.iban) assertIbanFree(context.sqlite, data.iban, id);
  if (!data.ledgerAccountId) {
    if (current) {
      data.ledgerAccountId = current.ledger_account_id;
    } else {
      const resolved = resolveLedgerForNewAccount(context.sqlite, data.name, data.isCashAccount, data.currencyCode !== base.code, now);
      data.ledgerAccountId = resolved.id;
    }
  }
  validateLedger(context.sqlite, data.ledgerAccountId, data.isCashAccount, bankAccountId);
  const hasBankingActivity = () => Boolean(bankAccountId && context.sqlite.prepare(`
    SELECT 1 FROM (
      SELECT bank_account_id FROM bank_statement_imports WHERE bank_account_id = ?
      UNION ALL SELECT bank_account_id FROM bank_transactions WHERE bank_account_id = ?
      UNION ALL SELECT from_bank_account_id FROM bank_transfers WHERE from_bank_account_id = ?
      UNION ALL SELECT to_bank_account_id FROM bank_transfers WHERE to_bank_account_id = ?
      UNION ALL SELECT bank_account_id FROM bank_reconciliations WHERE bank_account_id = ?
      UNION ALL SELECT bank_account_id FROM post_dated_cheques WHERE bank_account_id = ?
    ) LIMIT 1
  `).get(bankAccountId, bankAccountId, bankAccountId, bankAccountId, bankAccountId, bankAccountId));
  const ledgerHasEntries = (ledgerId: string) => Boolean(context.sqlite.prepare(
    "SELECT 1 FROM journal_lines WHERE account_id = ? LIMIT 1",
  ).get(ledgerId));
  if (current && current.currency_code !== data.currencyCode
    && (hasBankingActivity() || ledgerHasEntries(current.ledger_account_id))) {
    throw new Error("The currency cannot change once the bank account has transactions.");
  }
  if (data.currencyCode !== base.code) {
    // Every entry on a foreign-currency bank ledger must carry its bank-currency
    // amount, so the account must start from an unused ledger.
    const settings = context.sqlite.prepare(`
      SELECT default_bank_account_id FROM business_accounting_settings WHERE id = 'default'
    `).get() as { default_bank_account_id: string | null } | undefined;
    if (settings?.default_bank_account_id === data.ledgerAccountId) {
      // The ledger is not chosen on screen: give the account its own new ledger.
      if (current && hasBankingActivity()) {
        throw new Error(`The default bank ledger must stay in ${base.code}. Create a separate ${data.currencyCode} account instead.`);
      }
      data.ledgerAccountId = resolveLedgerForNewAccount(context.sqlite, data.name, data.isCashAccount, true, now).id;
    }
    const ledgerIsNew = !current || current.ledger_account_id !== data.ledgerAccountId || current.currency_code !== data.currencyCode;
    if (ledgerIsNew && ledgerHasEntries(data.ledgerAccountId)) {
      throw new Error(`A ${data.currencyCode} bank account needs its own ledger account with no entries yet.`);
    }
  }
  // The ledger account is called what the account is called: from the start, and after a rename unless somebody gave it a name of its own in the chart.
  const ledgerName = context.sqlite.prepare("SELECT name FROM accounts WHERE id = ?").pluck().get(data.ledgerAccountId) as string;
  if (!isNameGivenFor(ledgerName, data.name) && (current?.ledger_account_id !== data.ledgerAccountId || isNameGivenFor(ledgerName, current.name))) {
    context.sqlite.prepare("UPDATE accounts SET name = ?, updated_at = ? WHERE id = ?")
      .run(freeAccountName(context.sqlite, data.name, data.ledgerAccountId), now, data.ledgerAccountId);
  }
  if (current) {
    if (current.ledger_account_id !== data.ledgerAccountId && hasBankingActivity()) {
      throw new Error("The ledger account can’t change once the bank account has transactions.");
    }
    context.sqlite.prepare(`
      UPDATE bank_accounts SET name = ?, account_code = ?, bank_name = ?,
        account_number_masked = ?, iban = ?, swift_bic = ?, currency_code = ?, ledger_account_id = ?,
        is_cash_account = ?, is_active = ?, updated_at = ? WHERE id = ?
    `).run(data.name, data.accountCode || null, data.isCashAccount ? null : data.bankName || null,
      data.isCashAccount ? null : data.accountNumberMasked || null, data.isCashAccount ? null : data.iban || null, data.isCashAccount ? null : data.swiftBic || null, data.currencyCode, data.ledgerAccountId,
      data.isCashAccount ? 1 : 0, data.isActive ? 1 : 0, now, bankAccountId);
  } else {
    context.sqlite.prepare(`
      INSERT INTO bank_accounts (
        id, name, account_code, bank_name, account_number_masked, iban, swift_bic, currency_code,
        ledger_account_id, is_cash_account, is_active, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(id, data.name, data.accountCode || null, data.isCashAccount ? null : data.bankName || null,
      data.isCashAccount ? null : data.accountNumberMasked || null, data.isCashAccount ? null : data.iban || null, data.isCashAccount ? null : data.swiftBic || null, data.currencyCode, data.ledgerAccountId,
      data.isCashAccount ? 1 : 0, data.isActive ? 1 : 0, now, now);
  }
  recordActivity(businessId, {
    userId, action: editedId ? "updated" : "created", entityType: "bank_account", entityId: id, entityNumber: data.name,
    summary: `${editedId ? "Updated" : "Created"} ${data.isCashAccount ? "cash" : "bank"} account "${data.name}" (${data.currencyCode})`,
    details: { currency: data.currencyCode, isActive: data.isActive, ...(editedId && current && current.name !== data.name ? { previousName: current.name } : {}) },
    sqlite: context.sqlite,
  });
  if (data.startingBalance) saveStartingBalance(businessId, userId, data.ledgerAccountId, data.startingBalance);
  return id;
  })();
}

/** True once the account (or its ledger) has entries, after which its currency is fixed. */
export function isBankAccountCurrencyLocked(businessId: string, userId: string, bankAccountId: string) {
  const { sqlite } = getBusinessDb(businessId, userId);
  return Boolean(sqlite.prepare(`
    SELECT 1 FROM bank_accounts ba WHERE ba.id = ? AND (
      EXISTS (SELECT 1 FROM journal_lines jl WHERE jl.account_id = ba.ledger_account_id)
      OR EXISTS (SELECT 1 FROM bank_transactions bt WHERE bt.bank_account_id = ba.id)
      OR EXISTS (SELECT 1 FROM bank_statement_imports bsi WHERE bsi.bank_account_id = ba.id)
      OR EXISTS (SELECT 1 FROM post_dated_cheques p WHERE p.bank_account_id = ba.id)
    )
  `).get(bankAccountId));
}

export function bankAccountToInput(account: BankAccountRow): BankAccountInput {
  return {
    name: account.name,
    accountCode: account.account_code ?? "",
    bankName: account.bank_name ?? "",
    accountNumberMasked: account.account_number_masked ?? "",
    iban: account.iban ?? "",
    swiftBic: account.swift_bic ?? "",
    currencyCode: account.currency_code,
    ledgerAccountId: account.ledger_account_id,
    isCashAccount: Boolean(account.is_cash_account),
    isActive: Boolean(account.is_active),
  };
}

export function ensureDefaultDemoBankAccounts(businessId: string, userId: string) {
  assertMutationPermission(businessId, userId, "banking", "create");
  const context = getBusinessDb(businessId, userId);
  const existing = listBankAccounts(businessId, userId);
  const settings = context.sqlite.prepare(`
    SELECT default_bank_account_id FROM business_accounting_settings WHERE id = 'default'
  `).get() as { default_bank_account_id: string };
  let mainBank = existing.find((account) => account.ledger_account_id === settings.default_bank_account_id);
  if (!mainBank || mainBank.name === "Bank") {
    const id = saveBankAccount(businessId, userId, {
      name: "Main Bank", accountCode: "MAIN", bankName: "Emirates NBD",
      accountNumberMasked: "1012345678", currencyCode: context.business.currency,
      ledgerAccountId: settings.default_bank_account_id, isCashAccount: false, isActive: true,
    }, mainBank?.id);
    mainBank = getBankAccount(businessId, userId, id);
  }
  const cash = existing.find((account) => account.is_cash_account && account.name === "Cash");
  if (cash) saveBankAccount(businessId, userId, { ...bankAccountToInput(cash), name: "Petty Cash", accountCode: "CASH" }, cash.id);
  return mainBank;
}

/** Active non-cash bank accounts a customer can pay into (invoice payment instructions). */
export function listPaymentBankAccounts(businessId: string, userId: string) {
  return getBusinessDb(businessId, userId).sqlite
    .prepare("SELECT id, name, iban FROM bank_accounts WHERE is_active = 1 AND is_cash_account = 0 ORDER BY name")
    .all() as { id: string; name: string; iban: string | null }[];
}
