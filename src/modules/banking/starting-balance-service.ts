import Decimal from "decimal.js";
import type Database from "better-sqlite3";
import { getBusinessTodayIso, formatDate, minorToDecimalString } from "@/core/format";
import { getBusinessDb } from "@/core/db/business";
import { hasActionPermission } from "@/core/permissions/permissions";
import { OPENING_BALANCE_EQUITY_ACCOUNT_ID, readOpeningBalances, saveOpeningBalances } from "@/modules/accounting/services/opening-balances-service";
import { convertToBase, parseCurrencyAmountToMinor } from "@/modules/currency/conversion";
import type { StartingBalanceInput } from "./bank-account-input";
import { ledgerBankCurrency } from "./bank-currency";

/**
 * What was in a bank or cash account on the day the business started here. It
 * is this account's line of the one opening entry (Settings → Opening
 * balances), so all starting balances have the same day.
 */
export function readStartingBalance(sqlite: Database.Database, ledgerId: string | null): StartingBalanceInput & { /** Other accounts have an opening balance: the day is theirs too. */ dayIsShared: boolean } {
  const { entryDate, balances } = readOpeningBalances(sqlite);
  const chosen = sqlite.prepare("SELECT opening_balances_date FROM business_accounting_settings WHERE id = 'default'").pluck().get() as string | null | undefined;
  const dayIsShared = [...balances.keys()].some((id) => id !== ledgerId && id !== OPENING_BALANCE_EQUITY_ACCOUNT_ID);
  const empty = { amount: "", date: entryDate ?? chosen ?? getBusinessTodayIso(), rate: "", dayIsShared };
  const line = ledgerId ? balances.get(ledgerId) : undefined;
  if (!ledgerId || !line) return empty;
  const currency = ledgerBankCurrency(sqlite, ledgerId);
  const baseMinor = line.debitMinor - line.creditMinor;
  const amountMinor = line.currencyAmountMinor ?? baseMinor;
  return {
    ...empty,
    amount: minorToDecimalString(amountMinor, currency.code, currency.minorUnit),
    rate: currency.isBase || !amountMinor ? "" : shortestRate(Math.abs(amountMinor), Math.abs(baseMinor), currency),
  };
}

/** Only the two amounts are kept, not the rate: the shortest one that gives the same amount is the one that was typed, or as good. */
function shortestRate(amountMinor: number, baseMinor: number, currency: { minorUnit: number; baseMinorUnit: number }) {
  const exact = new Decimal(baseMinor).div(new Decimal(10).pow(currency.baseMinorUnit)).div(new Decimal(amountMinor).div(new Decimal(10).pow(currency.minorUnit)));
  for (let decimals = 0; decimals < 12; decimals++) {
    const rate = exact.toDecimalPlaces(decimals);
    if (rate.gt(0) && convertToBase(amountMinor, currency.minorUnit, currency.baseMinorUnit, rate.toFixed()) === baseMinor) return rate.toFixed();
  }
  return exact.toDecimalPlaces(12).toFixed();
}

/** For the account's form: nothing for a person who may not change opening balances. */
export function getStartingBalanceForForm(businessId: string, userId: string, ledgerId: string | null) {
  if (!hasActionPermission(businessId, userId, "settings", "edit") || !hasActionPermission(businessId, userId, "accounting", "post")) return null;
  const { dayIsShared, ...startingBalance } = readStartingBalance(getBusinessDb(businessId, userId).sqlite, ledgerId);
  return { startingBalance: { ...startingBalance, opened: startingBalance }, dayIsShared };
}

/**
 * Puts it into the opening entry, beside what other accounts have there.
 * Nothing happens when it wasn't changed in the form, and it is refused when
 * somebody else changed it since the form opened.
 */
export function saveStartingBalance(businessId: string, userId: string, ledgerId: string, input: StartingBalanceInput) {
  const { sqlite } = getBusinessDb(businessId, userId);
  const currency = ledgerBankCurrency(sqlite, ledgerId);
  const minorOf = (text: string) => {
    const typed = text.trim();
    if (!typed) return 0;
    const minus = /^[-\u2212]/.test(typed);
    const minor = parseCurrencyAmountToMinor(minus ? typed.slice(1) : typed, currency.minorUnit, "Starting balance");
    return minus && minor ? -minor : minor;
  };
  const before = readStartingBalance(sqlite, ledgerId);
  const amountMinor = minorOf(input.amount);
  const beforeMinor = minorOf(before.amount);
  const { opened } = input;
  if (opened) {
    const openedMinor = minorOf(opened.amount);
    if (amountMinor === openedMinor && input.rate.trim() === opened.rate && (input.date === opened.date || !amountMinor)) return;
    if (beforeMinor !== openedMinor || before.rate !== opened.rate || (beforeMinor && before.date !== opened.date)) {
      throw new Error("The starting balance was changed after you opened this form. Open the account again to change it.");
    }
  }
  if (!amountMinor && !beforeMinor) return;
  const rate = currency.isBase ? "1" : input.rate.trim();
  if (amountMinor === beforeMinor && input.date === before.date && (currency.isBase || rate === before.rate)) return;
  if (amountMinor && !rate) throw new Error(`Enter the rate: how much ${currency.baseCode} one ${currency.code} was worth on that day.`);
  if (before.dayIsShared && input.date !== before.date) throw new Error(`All starting balances are of one day, ${formatDate(before.date)}. Change it in Settings > Opening balances.`);
  const baseMinor = amountMinor ? convertToBase(amountMinor, currency.minorUnit, currency.baseMinorUnit, rate) : 0;
  if (amountMinor && !baseMinor) throw new Error("The starting balance is too small.");
  saveOpeningBalances(businessId, userId, input.date, [{
    accountId: ledgerId, debitMinor: Math.max(baseMinor, 0), creditMinor: Math.max(-baseMinor, 0),
    ...(currency.isBase ? {} : { currencyAmountMinor: amountMinor }),
  }]);
}
