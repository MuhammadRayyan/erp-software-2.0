import { assertMutationPermission } from "@/core/permissions/mutation-permissions";
import { getBusinessDb } from "@/core/db/business";
import { formatDate } from "@/core/format";
import { randomUUID } from "node:crypto";
import { moneyAccounts } from "@/modules/banking/money-accounts";
import { payrollAccountHint } from "@/modules/payroll/services/payroll-control-accounts";
import { listAccounts } from "./account-service";
import { insertAccountRow, readAccountGroups } from "./account-group-service";
import { FIRST_POSITION } from "./emptied-account-service";
import { assertDateNotLocked } from "./financial-lock-service";
import { foreignBankLedgers } from "./posting-service";
import { recordActivity } from "@/modules/activity-log/activity-log-service";

type OpeningBalanceLine = {
  accountId: string;
  name: string;
  type: string;
  subtype: string;
  /** The chart group it is listed under ("Other" when none). */
  groupName: string;
  isActive: boolean;
  /** A bank account in another currency: its amount is typed on the account itself. */
  foreignCurrency?: string;
  debitMinor: number;
  creditMinor: number;
};

export type OpeningBalancesData = {
  openingDate: string | null;
  accounts: OpeningBalanceLine[];
  totalDebitsMinor: number;
  totalCreditsMinor: number;
  differenceMinor: number;
};

/**
 * The posted opening balances, one net amount per account. An account can have
 * two lines: Opening Balance Equity entered by hand, and the difference.
 */
export function readOpeningBalances(sqlite: ReturnType<typeof getBusinessDb>["sqlite"]) {
  const entry = sqlite
    .prepare("SELECT id, date FROM journal_entries WHERE source_type = 'opening_balance' AND source_id = 'default'")
    .get() as { id: string; date: string } | undefined;
  const nets = entry
    ? sqlite.prepare(`SELECT account_id AS accountId, SUM(debit_minor - credit_minor) AS net, SUM(currency_amount_minor) AS inCurrency FROM journal_lines WHERE journal_entry_id = ? AND position < ${FIRST_POSITION} GROUP BY account_id`).all(entry.id) as { accountId: string; net: number; inCurrency: number | null }[]
    : [];
  return {
    entryDate: entry?.date ?? null,
    balances: new Map(nets.filter(({ net }) => net !== 0).map(({ accountId, net, inCurrency }) => [accountId, {
      debitMinor: Math.max(net, 0), creditMinor: Math.max(-net, 0), ...(inCurrency === null ? {} : { currencyAmountMinor: inCurrency }),
    }])),
  };
}

export function getOpeningBalances(businessId: string, userId: string): OpeningBalancesData {
  const { sqlite } = getBusinessDb(businessId, userId);
  const settings = sqlite
    .prepare("SELECT opening_balances_date FROM business_accounting_settings WHERE id = 'default'")
    .get() as { opening_balances_date?: string | null } | undefined;

  const openingDate = settings?.opening_balances_date ?? null;

  const { entryDate, balances: existingLines } = readOpeningBalances(sqlite);

  // An inactive account with an amount is still in the books, so it is listed too.
  const underAccounts = new Set(moneyAccounts(sqlite).map((account) => account.ledgerId));
  const allAccounts = listAccounts(businessId, userId).filter((a) => existingLines.has(a.id) || (a.subtype === "bank" || a.subtype === "cash" ? underAccounts.has(a.id) : a.isActive));
  const groupNames = new Map(readAccountGroups(sqlite).map((group) => [group.id, group.name]));
  const foreignBanks = foreignBankLedgers(sqlite);
  let totalDebits = 0;
  let totalCredits = 0;

  const accountRows: OpeningBalanceLine[] = allAccounts.map((a) => {
    const existing = existingLines.get(a.id) ?? { debitMinor: 0, creditMinor: 0 };
    totalDebits += existing.debitMinor;
    totalCredits += existing.creditMinor;
    return {
      accountId: a.id,
      name: a.name,
      type: a.type,
      subtype: a.subtype,
      groupName: (a.groupId && groupNames.get(a.groupId)) || "Other",
      isActive: a.isActive,
      foreignCurrency: foreignBanks.get(a.id),
      debitMinor: existing.debitMinor,
      creditMinor: existing.creditMinor,
    };
  });

  return {
    openingDate: openingDate ?? entryDate,
    accounts: accountRows,
    totalDebitsMinor: totalDebits,
    totalCreditsMinor: totalCredits,
    differenceMinor: totalDebits - totalCredits,
  };
}

/** `currencyAmountMinor`: the amount of a bank account in another currency, in that currency (minus for a credit). */
type OpeningAmount = { accountId: string; debitMinor: number; creditMinor: number; currencyAmountMinor?: number };

/** Saves the amounts given. An account that isn't among them keeps what it has; zero clears it. */
export function saveOpeningBalances(
  businessId: string,
  userId: string,
  date: string,
  given: readonly OpeningAmount[],
): void {
  assertMutationPermission(businessId, userId, "settings", "edit");
  assertMutationPermission(businessId, userId, "accounting", "post");
  const { sqlite } = getBusinessDb(businessId, userId);

  sqlite.transaction(() => {
    assertDateNotLocked(sqlite, date, "Opening balances");
    const existingSettings = sqlite
      .prepare("SELECT opening_balances_date FROM business_accounting_settings WHERE id = 'default'")
      .get() as { opening_balances_date?: string | null } | undefined;
    if (existingSettings?.opening_balances_date) {
      assertDateNotLocked(sqlite, existingSettings.opening_balances_date, "Opening balances");
    }

    const now = new Date().toISOString();
    sqlite
      .prepare("UPDATE business_accounting_settings SET opening_balances_date = ?, updated_at = ? WHERE id = 'default'")
      .run(date, now);

    // Existing journal entry
    const existing = sqlite
      .prepare("SELECT id FROM journal_entries WHERE source_type = 'opening_balance' AND source_id = 'default'")
      .get() as { id: string } | undefined;

    const kept = readOpeningBalances(sqlite).balances;
    const foreignBanks = foreignBankLedgers(sqlite, given.map((line) => line.accountId));
    // The amount in the account's own currency is typed on the account; this page only passes on what stands there.
    const balances = given.map((line) => {
      const currency = foreignBanks.get(line.accountId);
      if (!currency || line.currencyAmountMinor !== undefined || (!line.debitMinor && !line.creditMinor)) return line;
      const before = kept.get(line.accountId);
      if (before && before.debitMinor === line.debitMinor && before.creditMinor === line.creditMinor) return { ...line, ...before };
      const name = sqlite.prepare("SELECT name FROM bank_accounts WHERE ledger_account_id = ?").pluck().get(line.accountId) as string;
      throw new Error(`Enter the starting balance of ${name} on the account itself, in ${currency}.`);
    });

    for (const line of balances) {
      const debit = line.debitMinor ?? 0;
      const credit = line.creditMinor ?? 0;
      if (!Number.isSafeInteger(debit) || !Number.isSafeInteger(credit) || debit < 0 || credit < 0) {
        throw new Error("Opening balances must be non-negative amounts.");
      }
      if (debit > 0 && credit > 0) {
        throw new Error("An opening balance line can have a debit or a credit, not both.");
      }
    }
    const activeLines = balances.filter((b) => (b.debitMinor ?? 0) > 0 || (b.creditMinor ?? 0) > 0);
    assertNoControlAccountBalances(sqlite, activeLines.map((line) => line.accountId));
    assertNoItemOpeningStock(sqlite, activeLines.map((line) => line.accountId));
    assertNoPayrollBalances(sqlite, activeLines);

    const named = new Set(given.map((line) => line.accountId));
    for (const [accountId, amount] of kept) if (!named.has(accountId)) activeLines.push({ accountId, ...amount });

    // Calculate totals
    const totalDebit = activeLines.reduce((sum, l) => sum + (l.debitMinor || 0), 0);
    const totalCredit = activeLines.reduce((sum, l) => sum + (l.creditMinor || 0), 0);
    const diff = totalDebit - totalCredit;

    // Any difference goes to a dedicated, clearly named "Opening Balance
    // Equity" account so it stays visible on the balance sheet until the
    // accountant clears it, instead of silently landing in whichever equity
    // account happens to sort first.
    let finalLines: OpeningAmount[] = [...activeLines];
    if (diff !== 0) {
      // What was kept there before and the new difference are one amount: balances changed one at a time never pile up lines.
      const equityAccountId = ensureOpeningBalanceEquityAccount(sqlite);
      const before = named.has(equityAccountId) ? undefined : finalLines.find((line) => line.accountId === equityAccountId);
      if (before) finalLines = finalLines.filter((line) => line !== before);
      const net = (before ? before.debitMinor - before.creditMinor : 0) - diff;
      if (net !== 0) finalLines.push({ accountId: equityAccountId, debitMinor: Math.max(net, 0), creditMinor: Math.max(-net, 0) });
    }

    recordActivity(businessId, {
      userId, action: "settings_changed", entityType: "opening_balances", entityId: "default",
      summary: `${finalLines.length ? "Saved" : "Cleared"} opening balances as of ${date}`,
      details: { date, accounts: activeLines.length, totalDebitMinor: totalDebit, totalCreditMinor: totalCredit }, sqlite,
    });

    if (finalLines.length === 0) {
      if (existing) {
        sqlite.prepare("DELETE FROM journal_lines WHERE journal_entry_id = ?").run(existing.id);
        sqlite.prepare("DELETE FROM journal_entries WHERE id = ?").run(existing.id);
      }
      return;
    }

    const description = `Opening balances, ${formatDate(date)}`;
    const journalId = existing?.id ?? randomUUID();
    if (existing) {
      sqlite.prepare("DELETE FROM journal_lines WHERE journal_entry_id = ?").run(journalId);
      sqlite
        .prepare("UPDATE journal_entries SET date = ?, description = ?, posted_at = ? WHERE id = ?")
        .run(date, description, now, journalId);
    } else {
      sqlite
        .prepare(`
          INSERT INTO journal_entries (id, entry_number, date, source_type, source_id, description, status, created_at, posted_at)
          VALUES (?, 'OPENING-BALANCES', ?, 'opening_balance', 'default', ?, 'posted', ?, ?)
        `)
        .run(journalId, date, description, now, now);
    }

    const insertLine = sqlite.prepare(`
      INSERT INTO journal_lines (id, journal_entry_id, account_id, description, debit_minor, credit_minor, currency_amount_minor, position)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `);

    finalLines.forEach((line, index) => {
      insertLine.run(
        randomUUID(),
        journalId,
        line.accountId,
        description,
        line.debitMinor ?? 0,
        line.creditMinor ?? 0,
        line.currencyAmountMinor ?? null,
        index,
      );
    });
  })();
}

/**
 * Accounts receivable and payable are control accounts: their balance must be
 * the sum of open customer / supplier documents, or the aging never ties out.
 * An opening balance there has no customer or supplier, so it is refused;
 * opening customer and supplier balances are entered as invoices and bills.
 */
export function controlAccountKind(sqlite: ReturnType<typeof getBusinessDb>["sqlite"], accountId: string): "receivable" | "payable" | null {
  const row = sqlite.prepare(`
    SELECT a.subtype,
      (SELECT accounts_receivable_account_id FROM business_accounting_settings WHERE id = 'default') AS ar,
      (SELECT accounts_payable_account_id FROM business_accounting_settings WHERE id = 'default') AS ap
    FROM accounts a WHERE a.id = ?
  `).get(accountId) as { subtype: string; ar: string | null; ap: string | null } | undefined;
  if (!row) return null;
  if (row.subtype === "accounts_receivable" || row.ar === accountId) return "receivable";
  if (row.subtype === "accounts_payable" || row.ap === accountId) return "payable";
  return null;
}

function assertNoControlAccountBalances(sqlite: ReturnType<typeof getBusinessDb>["sqlite"], accountIds: string[]) {
  for (const accountId of accountIds) {
    const kind = controlAccountKind(sqlite, accountId);
    if (kind === "receivable") {
      throw new Error("Accounts receivable cannot take an opening balance. Enter each unpaid sales invoice instead, with tax No VAT and the full amount.");
    }
    if (kind === "payable") {
      throw new Error("Accounts payable cannot take an opening balance. Enter each unpaid purchase invoice instead, with tax No VAT and the full amount.");
    }
  }
}

/** Once payroll is used, what was owed to and by employees is entered per employee. An amount already here can stay, or be cleared. */
function assertNoPayrollBalances(sqlite: ReturnType<typeof getBusinessDb>["sqlite"], lines: { accountId: string; debitMinor: number; creditMinor: number }[]) {
  const { balances } = readOpeningBalances(sqlite);
  for (const line of lines) {
    const before = balances.get(line.accountId);
    if (before?.debitMinor === line.debitMinor && before?.creditMinor === line.creditMinor) continue;
    if (!payrollAccountHint(sqlite, line.accountId)) continue;
    const { name, type } = sqlite.prepare("SELECT name, type FROM accounts WHERE id = ?").get(line.accountId) as { name: string; type: string };
    throw new Error(type === "asset"
      ? `${name} is kept per employee. Enter each advance under HR & payroll > Advances and choose "Given earlier" as the account.`
      : `${name} is kept per employee. Enter salary you owed as a payslip dated on or before the opening date.`);
  }
}

/** Opening stock is entered once: on the items, or as one amount on the opening balances page. */
function assertNoItemOpeningStock(sqlite: ReturnType<typeof getBusinessDb>["sqlite"], accountIds: string[]) {
  const find = sqlite.prepare(`
    SELECT a.name FROM stock_adjustments sa
    INNER JOIN journal_entries je ON je.source_type = 'stock_adjustment' AND je.source_id = sa.id AND je.status = 'posted'
    INNER JOIN journal_lines jl ON jl.journal_entry_id = je.id
    INNER JOIN accounts a ON a.id = jl.account_id
    WHERE jl.account_id = ? AND a.type = 'asset' AND sa.document_status = 'posted' AND lower(sa.reason) = 'opening balance'
    LIMIT 1
  `);
  for (const accountId of accountIds) {
    const account = find.get(accountId) as { name: string } | undefined;
    if (account) throw new Error(`${account.name} already has opening stock, entered on the items. Leave it empty here, or it would count twice.`);
  }
}

/** The other way round: whether the opening balances page has an amount on this account. */
export function hasOpeningBalance(sqlite: ReturnType<typeof getBusinessDb>["sqlite"], accountId: string) {
  return Boolean(sqlite.prepare(`
    SELECT 1 FROM journal_entries je INNER JOIN journal_lines jl ON jl.journal_entry_id = je.id
    WHERE je.source_type = 'opening_balance' AND je.source_id = 'default' AND je.status = 'posted' AND jl.account_id = ? LIMIT 1
  `).get(accountId));
}

export const OPENING_BALANCE_EQUITY_ACCOUNT_ID = "acct-opening-balance-equity";

/** Finds or makes the account the other side of opening balances goes to: the opening balances page's difference, and opening stock. */
export function ensureOpeningBalanceEquityAccount(sqlite: ReturnType<typeof getBusinessDb>["sqlite"]) {
  insertAccountRow(sqlite, {
    id: OPENING_BALANCE_EQUITY_ACCOUNT_ID, name: "Opening Balance Equity", type: "equity", subtype: "equity", isSystem: true, orIgnore: true,
  });
  sqlite.prepare("UPDATE accounts SET is_active = 1 WHERE id = ?").run(OPENING_BALANCE_EQUITY_ACCOUNT_ID);
  return OPENING_BALANCE_EQUITY_ACCOUNT_ID;
}
