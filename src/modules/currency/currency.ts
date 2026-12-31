import type Database from "better-sqlite3";
import { startCurrency } from "./rates";

type CurrencyRecord = {
  code: string;
  name: string;
  symbol: string | null;
  minor_unit: number;
  is_base: number;
  is_active: number;
};

export function getBaseCurrency(sqlite: Database.Database) {
  const row = sqlite.prepare(`
    SELECT c.code, c.name, c.symbol, c.minor_unit, c.is_base, c.is_active
    FROM business_currency_settings bcs
    INNER JOIN currencies c ON c.code = bcs.base_currency_code
    WHERE bcs.id = 'default'
  `).get() as CurrencyRecord | undefined;
  if (!row) throw new Error("Base currency is not configured.");
  return row;
}

/** Whether the business uses other currencies than its own: the one switch, in Settings → Currencies. */
export function otherCurrenciesOn(sqlite: Database.Database): boolean {
  return sqlite.prepare("SELECT other_currencies FROM business_currency_settings WHERE id = 'default'").pluck().get() === 1;
}

/**
 * While other currencies are off, only the business's own counts as active. So
 * every form offers just that one, and one more only where the record itself
 * has it; what exists in another currency keeps it.
 */
const IS_ACTIVE = "(is_active AND (is_base OR (SELECT other_currencies FROM business_currency_settings WHERE id = 'default')))";

export const OTHER_CURRENCIES_OFF = "Other currencies are switched off. An administrator can switch them on in Settings → Currencies.";

/** `requireActive`: for something new in this currency. What has it already is never refused. */
export function getCurrency(sqlite: Database.Database, code: string, requireActive = false) {
  const normalized = code.trim().toUpperCase();
  const row = sqlite.prepare(`
    SELECT code, name, symbol, minor_unit, is_base, ${IS_ACTIVE} AS is_active
    FROM currencies WHERE code = ?
  `).get(normalized) as CurrencyRecord | undefined;
  if (!row || (requireActive && !row.is_active)) {
    throw new Error(normalized && !otherCurrenciesOn(sqlite) ? OTHER_CURRENCIES_OFF : `${normalized || "This currency"} is switched off. Switch it on in Settings → Currencies.`);
  }
  return row;
}

export function listCurrencies(sqlite: Database.Database, activeOnly = false) {
  return sqlite.prepare(`
    SELECT code, name, symbol, minor_unit, is_base, ${IS_ACTIVE} AS is_active, created_at, updated_at
    FROM currencies ${activeOnly ? `WHERE ${IS_ACTIVE}` : ""}
    ORDER BY is_base DESC, code
  `).all() as (CurrencyRecord & { created_at: string; updated_at: string })[];
}

/** The currencies a customer or supplier can have; `current` stays on offer although it is inactive now. */
export function partyCurrencies(sqlite: Database.Database, current?: string | null) {
  const rows = sqlite.prepare(`SELECT code, name FROM currencies WHERE ${IS_ACTIVE} OR code = ? ORDER BY is_base DESC, code`).all(current ?? "") as { code: string; name: string }[];
  return { base: getBaseCurrency(sqlite).code, options: rows.map(({ code, name }) => ({ value: code, label: `${code} · ${name}` })) };
}

/** The currency typed for one: empty is the business's own, on a new one, and on an edit the one it has. */
export function partyCurrencyCode(sqlite: Database.Database, typed: string | undefined, current?: string | null) {
  if (!typed) return current || getBaseCurrency(sqlite).code;
  return typed === current ? typed : getCurrency(sqlite, typed, true).code;
}

/** The currency a new document for a customer or supplier starts in: theirs, while it is on offer. */
export function partyStartCurrency(sqlite: Database.Database, partyCurrency: string | null | undefined) {
  return startCurrency(listCurrencies(sqlite, true), partyCurrency, getBaseCurrency(sqlite).code);
}

/** The exchange gain and loss accounts nothing was ever booked on: while other currencies are off, nobody has to see them. */
export function idleExchangeAccounts(sqlite: Database.Database): Set<string> {
  if (otherCurrenciesOn(sqlite)) return new Set();
  return new Set(sqlite.prepare(`
    SELECT a.id FROM accounts a INNER JOIN business_accounting_settings s ON s.id = 'default'
    WHERE a.id IN (s.realized_fx_gain_account_id, s.realized_fx_loss_account_id, s.unrealized_fx_account_id)
      AND a.id NOT IN (COALESCE(s.default_sales_account_id, ''), COALESCE(s.default_purchase_expense_account_id, ''))
      AND NOT EXISTS (SELECT 1 FROM journal_lines jl WHERE jl.account_id = a.id)
  `).pluck().all() as string[]);
}
