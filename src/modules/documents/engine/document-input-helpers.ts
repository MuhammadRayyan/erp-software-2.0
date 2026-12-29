import type Database from "better-sqlite3";
import { getBusinessTodayIso, getCurrencyMinorUnit } from "@/core/format";
import { addDaysIso, daysBetweenIso } from "@/core/dates";
import { getCurrency } from "@/modules/currency/currency";
import type { RateSource } from "@/modules/currency/rates";
import { correctedCopyRate } from "@/modules/currency/validation";
import type { PricedLineInput } from "./document-prefill";

/**
 * Helpers that turn a stored document into input for the document made from
 * it (convert, prefill, duplicate). No Next.js imports, so services (not only
 * server actions) can use them.
 */

/** The currency's configured minor unit, falling back to the built-in table. */
export function documentCurrencyMinorUnit(sqlite: Database.Database, currencyCode: string) {
  try {
    return getCurrency(sqlite, currencyCode, false).minor_unit;
  } catch {
    return getCurrencyMinorUnit(currencyCode);
  }
}

/**
 * The ledger account a new invoice line starts with when it comes from a quote
 * or order (which store none): the business default from Accounting settings.
 * Item lines post to the item's own account whatever this is.
 */
export function defaultInvoiceLineAccountId(sqlite: Database.Database, direction: "sales" | "purchases", formDefaultAccountId?: string | null) {
  // The invoice form's own default (Form defaults) wins when it is still an active account of the right type.
  if (formDefaultAccountId) {
    const chosen = sqlite.prepare("SELECT id FROM accounts WHERE id = ? AND type = ? AND is_active = 1")
      .get(formDefaultAccountId, direction === "sales" ? "income" : "expense") as { id: string } | undefined;
    if (chosen) return chosen.id;
  }
  const row = sqlite.prepare(`
    SELECT a.id FROM business_accounting_settings s
    JOIN accounts a ON a.id = s.${direction === "sales" ? "default_sales_account_id" : "default_purchase_expense_account_id"}
    WHERE s.id = 'default' AND a.is_active = 1
  `).get() as { id: string } | undefined;
  if (row) return row.id;
  const first = sqlite.prepare("SELECT id FROM accounts WHERE type = ? AND is_active = 1 ORDER BY name LIMIT 1")
    .get(direction === "sales" ? "income" : "expense") as { id: string } | undefined;
  return first?.id ?? "";
}

/** Stored lines → form input lines: see document-prefill.ts. */
/** "Valid until" of a copy made today: as many days as the original had; none stays none. */
export function sameValidity(date: string, validUntil: string | null | undefined): string {
  return validUntil ? addDaysIso(getBusinessTodayIso(), Math.max(0, daysBetweenIso(date, validUntil))) : "";
}

export { pricedLinesToInput } from "./document-prefill";

/** Invoice lines from an order: every line starts on the given account (item lines post to the item's). */
export function withLineAccount<Field extends "salesAccountId" | "expenseAccountId">(
  lines: PricedLineInput[],
  field: Field,
  accountId: string,
) {
  return lines.map((line) => ({ ...line, [field]: accountId })) as (PricedLineInput & Record<Field, string>)[];
}

/**
 * Exchange-rate fields for a new document dated today, made from a stored one:
 * its rate only when that is today's and wasn't typed there, else blank (today's
 * stored rate is taken); a typed one too when none is stored (`correctedCopyRate`).
 */
export function exchangeRateToInput(
  sqlite: Database.Database,
  header: { currencyCode: string; exchangeRateToBase: string | number; exchangeRateDate: string | null; exchangeRateSource: string | null },
  fallbackSource: "Manual" | "Base",
) {
  return {
    currencyCode: header.currencyCode,
    exchangeRateToBase: String(header.exchangeRateToBase),
    exchangeRateDate: header.exchangeRateDate || "",
    exchangeRateSource: (header.exchangeRateSource || fallbackSource) as "" | RateSource,
    ...correctedCopyRate(sqlite, { currencyCode: header.currencyCode, exchangeRateSource: header.exchangeRateSource || fallbackSource, exchangeRateDate: header.exchangeRateDate || "" }, getBusinessTodayIso()),
  };
}

/** 1 in the base currency, else filled in by the form. */
function newRateInput(currencyCode: string, baseCode: string): { currencyCode: string; exchangeRateToBase: string; exchangeRateDate: string; exchangeRateSource: "" | "Base" } {
  if (currencyCode === baseCode) return { currencyCode, exchangeRateToBase: "1", exchangeRateDate: getBusinessTodayIso(), exchangeRateSource: "Base" };
  return { currencyCode, exchangeRateToBase: "", exchangeRateDate: "", exchangeRateSource: "" };
}

type SourceRate = { currencyCode: string; exchangeRateToBase: string; exchangeRateDate: string; exchangeRateSource: string };

/**
 * The rate of a new document, also one made from another (an invoice from its
 * order): that of its own date, never the source's. Only while none is known
 * for the currency does the one typed on the source go along, or the new
 * document would count as 0.
 */
export function rateInputFrom(sqlite: Database.Database, source: SourceRate | null | undefined, currencyCode: string, baseCode: string) {
  if (source?.currencyCode === currencyCode && source.exchangeRateSource === "Typed") return exchangeRateToInput(sqlite, source, "Manual");
  return newRateInput(currencyCode, baseCode);
}
