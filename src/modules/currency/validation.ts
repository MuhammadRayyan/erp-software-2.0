import { CANCEL_OR_CORRECT } from "@/lib/undo-words";
import type Database from "better-sqlite3";
import { getBaseCurrency, getCurrency } from "./currency";
import { validateExchangeRate } from "./conversion";
import { randomUUID } from "node:crypto";
import Decimal from "decimal.js";
import { formatDate } from "@/core/format";
import { recordActivity } from "@/modules/activity-log/activity-log-service";
import { BANK_RATE_REFERENCE, fixedRateOf, hasRate, NO_RATE, type RateSource } from "./rates";

export type RateSnapshot = {
  currencyCode: string;
  exchangeRateToBase: string;
  exchangeRateDate: string;
  exchangeRateSource: RateSource;
  currencyMinorUnit: number;
  baseCurrencyCode: string;
  baseMinorUnit: number;
};

export function storedRateSnapshot(
  sqlite: Database.Database,
  row: {
    currencyCode: string;
    exchangeRateToBase: string;
    exchangeRateDate: string;
    exchangeRateSource: string;
  },
): RateSnapshot {
  const base = getBaseCurrency(sqlite);
  const currency = getCurrency(sqlite, row.currencyCode, false);
  if (row.exchangeRateToBase !== NO_RATE) validateExchangeRate(row.exchangeRateToBase);
  if (!(["Base", "Manual", "CBUAE", "Typed"] as const).includes(row.exchangeRateSource as RateSource)) {
    throw new Error("Stored exchange-rate source is invalid.");
  }
  return {
    currencyCode: currency.code,
    exchangeRateToBase: row.exchangeRateToBase,
    exchangeRateDate: row.exchangeRateDate,
    exchangeRateSource: row.exchangeRateSource as RateSource,
    currencyMinorUnit: currency.minor_unit,
    baseCurrencyCode: base.code,
    baseMinorUnit: base.minor_unit,
  };
}

/**
 * The rate fields of a copy dated `date`: the original's while that is the rate
 * of the same day, else blank, so the one that counts on `date` is taken
 * (`resolveRateSnapshot`). One typed on the original stays there, unless no
 * other is known on `date`: without it the copy would have none at all. The
 * copy that `replaces` the original, being the same document, has it on the same day.
 */
export function correctedCopyRate(
  sqlite: Database.Database,
  original: { currencyCode: string; exchangeRateSource: string; exchangeRateDate: string },
  date: string,
  { replaces = false } = {},
) {
  if (original.exchangeRateSource === "Base") return {};
  const typed = original.exchangeRateSource === "Typed";
  if (original.exchangeRateDate === date && (replaces || !typed)) return {};
  if (typed && !automaticRate(sqlite, original.currencyCode, getBaseCurrency(sqlite).code, date)) return { exchangeRateDate: date };
  return { exchangeRateToBase: "", exchangeRateDate: "", exchangeRateSource: "" as const };
}

function isVatRelevant(
  sqlite: Database.Database,
  taxCodeIds: readonly string[],
) {
  if (!taxCodeIds.length) return false;
  const ids = [...new Set(taxCodeIds)];
  const rows = sqlite.prepare(`
    SELECT vat_category FROM tax_codes WHERE id IN (${ids.map(() => "?").join(", ")})
  `).all(...ids) as { vat_category: string | null }[];
  return rows.some((row) => row.vat_category !== "out_of_scope");
}

type RateRequest = {
  currencyCode: string;
  exchangeRateToBase?: string | null;
  exchangeRateDate?: string | null;
  /** "Typed" (or a rate without a source): entered on the document, where it stays. */
  exchangeRateSource?: string | null;
  relevantDate: string;
  taxCodeIds?: readonly string[];
  enforceVatPolicy?: boolean;
  /** A draft is never refused for a rate: without one it is saved with none. */
  draft?: boolean;
  /** Money received or paid: without VAT on it, a rate is the bank's, not the Central Bank's. */
  bankRate?: boolean;
  /**
   * The currencies of what the document comes from: itself before the edit, its
   * order, invoice or bank account. One of these is never refused, also when it
   * is switched off, or all other currencies are.
   */
  follows?: readonly (string | null | undefined)[];
};

type StoredRate = { rate_to_base: string; rate_date: string; source: "Manual" | "CBUAE" };

/** The newest rate on or before `date`. One typed on a receipt, payment or refund counts for `bank` money only. */
function newestRate(sqlite: Database.Database, currencyCode: string, date: string, of: "CBUAE" | "Manual" | "any" | "bank") {
  return sqlite.prepare(`
    SELECT rate_to_base, rate_date, source FROM exchange_rates
    WHERE currency_code = ? AND rate_date <= ?
      ${of === "CBUAE" || of === "Manual" ? `AND source = '${of}'` : ""}
      ${of === "bank" ? "" : "AND NOT (source = 'Manual' AND source_reference IS ?)"}
    ORDER BY rate_date DESC, CASE source WHEN 'CBUAE' THEN 0 ELSE 1 END, created_at DESC, rowid DESC
    LIMIT 1
  `).get(currencyCode, date, ...(of === "bank" ? [] : [BANK_RATE_REFERENCE])) as StoredRate | undefined;
}

type RatePurpose = "vat" | "bank" | "other";

/**
 * The rate a document gets by itself, the same as `pickAutoExchangeRate` shows
 * on the form: whoever saves must get what they saw. The Central Bank's newest
 * on or before the date, then the dollar's fixed one, and only then one by hand,
 * with VAT or without. Money moved (`bank`) takes the newest, whoever it is
 * from, then the fixed one, and as a last resort one of a later day.
 */
function automaticRate(sqlite: Database.Database, currencyCode: string, baseCode: string, date: string, purpose: RatePurpose = "other"): StoredRate | undefined {
  const fixed = fixedRateOf(currencyCode, baseCode);
  const fixedRow = fixed ? { rate_to_base: fixed, rate_date: date, source: "CBUAE" as const } : undefined;
  if (purpose === "bank") return newestRate(sqlite, currencyCode, date, "bank") ?? fixedRow ?? newestRate(sqlite, currencyCode, "9999-12-31", "bank");
  return newestRate(sqlite, currencyCode, date, "CBUAE") ?? fixedRow ?? newestRate(sqlite, currencyCode, date, "Manual");
}

/** With VAT the Central Bank's rate counts; on other money moved the bank's. */
function ratePurpose(sqlite: Database.Database, input: Pick<RateRequest, "taxCodeIds" | "enforceVatPolicy" | "bankRate">): RatePurpose {
  const registered = () => Boolean((sqlite.prepare("SELECT vat_registered FROM business_tax_settings WHERE id = 'default'").get() as { vat_registered: number } | undefined)?.vat_registered);
  if (input.enforceVatPolicy && registered() && isVatRelevant(sqlite, input.taxCodeIds ?? [])) return "vat";
  return input.bankRate ? "bank" : "other";
}

/** Whether the Central Bank's rate of `date` in the list is this one; also the dollar's fixed one. */
function isCentralBankRate(sqlite: Database.Database, currencyCode: string, baseCode: string, rate: string, date: string) {
  const fixed = fixedRateOf(currencyCode, baseCode);
  if (fixed && sameRate(fixed, rate)) return true;
  const stored = sqlite.prepare("SELECT rate_to_base FROM exchange_rates WHERE currency_code = ? AND rate_date = ? AND source = 'CBUAE'").pluck().get(currencyCode, date) as string | undefined;
  return stored !== undefined && sameRate(stored, rate);
}

export const sameRate = (a: string, b: string) => hasRate(a) && hasRate(b) && new Decimal(a).equals(new Decimal(b));

/**
 * The rate of a posted invoice that is edited. It keeps the one it was posted
 * with, also when that was changed in the rates list or the currency made
 * inactive since. With another date it takes the rate of that date (one typed
 * on it stays) while nothing is settled on it (`settled`); after that only when
 * it is the same.
 */
export function rateOfPostedEdit(
  sqlite: Database.Database,
  posted: { currencyCode: string; exchangeRateToBase: string; exchangeRateDate: string; exchangeRateSource: string; taxDate: string },
  input: RateRequest,
  settled: boolean,
): RateSnapshot {
  if (input.currencyCode !== posted.currencyCode || posted.exchangeRateSource === "Base") return resolveRateSnapshot(sqlite, input);
  const unchanged = !hasRate(input.exchangeRateToBase) || sameRate(input.exchangeRateToBase, posted.exchangeRateToBase);
  if (input.relevantDate === posted.taxDate) return unchanged ? storedRateSnapshot(sqlite, posted) : resolveRateSnapshot(sqlite, input);
  // The old rate may be sent along; the new date has its own.
  const own = posted.exchangeRateSource === "Typed" ? { exchangeRateToBase: posted.exchangeRateToBase, exchangeRateSource: "Typed" } : { exchangeRateToBase: "", exchangeRateSource: "" };
  const next = resolveRateSnapshot(sqlite, unchanged ? { ...input, ...own, exchangeRateDate: "" } : input);
  if (!settled) return next;
  if (sameRate(next.exchangeRateToBase, posted.exchangeRateToBase)) return storedRateSnapshot(sqlite, posted);
  throw new Error(`Its rate is fixed at ${posted.exchangeRateToBase}, because something is paid on it. Use ${CANCEL_OR_CORRECT} to give it another date.`);
}

/**
 * Puts the rate of the new date on a posted invoice (`rateOfPostedEdit`), before
 * it is posted again. The database refuses another rate on a posted document,
 * so it is a draft for this one statement.
 */
export function moveToRate(sqlite: Database.Database, table: "sales_invoices" | "purchase_invoices", id: string, rate: RateSnapshot) {
  if (!sqlite.inTransaction) throw new Error("A posted rate can only change inside a transaction.");
  sqlite.prepare(`UPDATE ${table} SET document_status = 'draft' WHERE id = ?`).run(id);
  sqlite.prepare(`UPDATE ${table} SET exchange_rate_to_base = ?, exchange_rate_date = ?, exchange_rate_source = ? WHERE id = ?`).run(rate.exchangeRateToBase, rate.exchangeRateDate, rate.exchangeRateSource, id);
  sqlite.prepare(`UPDATE ${table} SET document_status = 'posted' WHERE id = ?`).run(id);
}

/**
 * The rate a document gets, with the date it is from:
 * 1. the one typed on it, marked "Typed", unless it is the very rate of 3;
 * 2. the one it has, unless VAT is on it and the Central Bank has one on or
 *    before its tax date (newer, when its own is the Central Bank's too);
 * 3. `automaticRate`: the Central Bank's newest on or before the date first.
 * "CBUAE" is given only to a rate that is the Central Bank's.
 *
 * VAT in a foreign currency is converted at the Central Bank's rate on the date
 * of supply (VAT Decree-Law Art. 69). The bank publishes in the evening and not
 * at weekends, and the FTA accepts "the exchange rate published on the UAE
 * Central Bank website at the time the tax invoice is raised, i.e. the rate for
 * the day before" (VATP004, page 4,
 * https://tax.gov.ae/DataFolder/Files/Pdf/04-use-of-exchange-rates.pdf, read
 * 2026-12-29). So the last published rate counts, and its own date is printed.
 */
export function resolveRateSnapshot(
  sqlite: Database.Database,
  input: RateRequest,
): RateSnapshot {
  const base = getBaseCurrency(sqlite);
  const currency = getCurrency(sqlite, input.currencyCode, !input.follows?.includes(input.currencyCode));
  const snapshot = (exchangeRateToBase: string, exchangeRateDate: string, exchangeRateSource: RateSnapshot["exchangeRateSource"]): RateSnapshot => ({
    currencyCode: currency.code,
    exchangeRateToBase,
    exchangeRateDate,
    exchangeRateSource,
    currencyMinorUnit: currency.minor_unit,
    baseCurrencyCode: base.code,
    baseMinorUnit: base.minor_unit,
  });
  if (currency.code === base.code) return snapshot("1", input.relevantDate, "Base");

  const purpose = ratePurpose(sqlite, input);
  const withVat = purpose === "vat";
  const date = input.relevantDate;
  // "Base": left from a currency chosen before.
  const own = hasRate(input.exchangeRateToBase) && input.exchangeRateSource !== "Base" ? validateExchangeRate(input.exchangeRateToBase) : null;
  const typed = (rate: string) => {
    const known = automaticRate(sqlite, currency.code, base.code, date, purpose);
    return known && known.rate_date <= date && sameRate(rate, known.rate_to_base)
      ? snapshot(known.rate_to_base, known.rate_date, known.source)
      : snapshot(rate, date, "Typed");
  };

  if (own && (!input.exchangeRateSource || input.exchangeRateSource === "Typed")) return typed(own);
  const ownDate = input.exchangeRateDate?.trim() || date;
  if (own && (!withVat || ownDate <= date)) {
    const fromCentralBank = input.exchangeRateSource === "CBUAE";
    const newer = withVat ? newestRate(sqlite, currency.code, date, "CBUAE") : undefined;
    if (newer && (!fromCentralBank || newer.rate_date > ownDate)) return snapshot(validateExchangeRate(newer.rate_to_base), newer.rate_date, "CBUAE");
    // Changed or taken off the list since: it stays, but it isn't the Central Bank's.
    if (fromCentralBank && !isCentralBankRate(sqlite, currency.code, base.code, own, ownDate)) return typed(own);
    return snapshot(own, ownDate, fromCentralBank ? "CBUAE" : "Manual");
  }

  const stored = automaticRate(sqlite, currency.code, base.code, date, purpose);
  if (stored) return snapshot(validateExchangeRate(stored.rate_to_base), stored.rate_date, stored.source);
  if (input.draft) return snapshot(NO_RATE, date, "Manual");
  throw new Error(`${currency.code} has no exchange rate for ${formatDate(date)}. Type ${withVat ? "the Central Bank's rate" : "it"} on the document, or add it in Settings → Currencies.`);
}

/**
 * A rate typed on a document stays on that document. Only while no rate at all
 * is stored for its currency is it kept for later ones, as an entry by hand, so
 * that nobody has to type it again; it never changes a stored rate. The list has
 * one rate by hand a day: beside a receipt's of the same day none is kept, and
 * the next document asks again. Whoever may
 * post the document may do this; the Central Bank's rates are entered in
 * Settings → Currencies. Call it only when the document is posted: a rate on a
 * draft or a quote may be a mistake, or agreed for that one deal.
 */
export function rememberTypedRate(sqlite: Database.Database, businessId: string, userId: string, rate: RateSnapshot, request: Pick<RateRequest, "taxCodeIds" | "enforceVatPolicy" | "bankRate">) {
  if (rate.exchangeRateSource !== "Typed" || !hasRate(rate.exchangeRateToBase)) return;
  if (fixedRateOf(rate.currencyCode, rate.baseCurrencyCode)) return;
  // The bank's rate of money moved is for such money only (`newestRate`): other documents still have none.
  const bank = ratePurpose(sqlite, request) === "bank";
  if (newestRate(sqlite, rate.currencyCode, "9999-12-31", bank ? "bank" : "any")) return;
  const { changes } = sqlite.prepare(`INSERT INTO exchange_rates (id, currency_code, rate_date, rate_to_base, source, source_reference, created_by, created_at)
    VALUES (?, ?, ?, ?, 'Manual', ?, ?, ?)
    ON CONFLICT(currency_code, rate_date, source) DO NOTHING`)
    .run(randomUUID(), rate.currencyCode, rate.exchangeRateDate, rate.exchangeRateToBase, bank ? BANK_RATE_REFERENCE : null, userId, new Date().toISOString());
  if (!changes) return;
  recordActivity(businessId, {
    userId, action: "settings_changed", entityType: "currency", entityId: rate.currencyCode, entityNumber: rate.currencyCode,
    summary: `Kept the first ${rate.currencyCode} exchange rate, typed on a ${bank ? "receipt or payment" : "document"} of ${rate.exchangeRateDate}: ${rate.exchangeRateToBase}`,
    details: { rateDate: rate.exchangeRateDate, rateToBase: rate.exchangeRateToBase, source: "Manual" }, sqlite,
  });
}
