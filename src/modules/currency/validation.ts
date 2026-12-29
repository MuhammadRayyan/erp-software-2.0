import { CANCEL_OR_CORRECT } from "@/lib/undo-words";
import type Database from "better-sqlite3";
import { getBaseCurrency, getCurrency } from "./currency";
import { validateExchangeRate } from "./conversion";
import { randomUUID } from "node:crypto";
import Decimal from "decimal.js";
import { formatDate } from "@/core/format";
import { recordActivity } from "@/modules/activity-log/activity-log-service";
import { BANK_RATE_REFERENCE, farFromLastRate, fixedRateOf, hasRate, NO_RATE } from "./rates";

export type RateSnapshot = {
  currencyCode: string;
  exchangeRateToBase: string;
  exchangeRateDate: string;
  exchangeRateSource: "Base" | "Manual" | "CBUAE";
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
  if (!(["Base", "Manual", "CBUAE"] as const).includes(row.exchangeRateSource as "Base" | "Manual" | "CBUAE")) {
    throw new Error("Stored exchange-rate source is invalid.");
  }
  return {
    currencyCode: currency.code,
    exchangeRateToBase: row.exchangeRateToBase,
    exchangeRateDate: row.exchangeRateDate,
    exchangeRateSource: row.exchangeRateSource as "Base" | "Manual" | "CBUAE",
    currencyMinorUnit: currency.minor_unit,
    baseCurrencyCode: base.code,
    baseMinorUnit: base.minor_unit,
  };
}

/**
 * The rate fields of a copy (corrected or not) dated `date`: the original's
 * while that is the rate of the same day, else blank, so the one that counts on
 * `date` is taken (`resolveRateSnapshot`).
 */
export function correctedCopyRate(original: { exchangeRateSource: string; exchangeRateDate: string }, date: string) {
  if (original.exchangeRateSource === "Base" || original.exchangeRateDate === date) return {};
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
  /** "Typed": entered on the document, so it is the rate of the document's date. */
  exchangeRateSource?: string | null;
  relevantDate: string;
  taxCodeIds?: readonly string[];
  enforceVatPolicy?: boolean;
  /** A draft is never refused for a rate: without one it is saved with none. */
  draft?: boolean;
  /** Money received or paid: without VAT on it, a rate is the bank's, not the Central Bank's. */
  bankRate?: boolean;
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
 * The rate a document gets by itself (`pickAutoExchangeRate` on the form). With
 * VAT the Central Bank's, then the dollar's fixed one, and only then another;
 * for other documents and for money moved the newest, then the fixed one.
 */
function automaticRate(sqlite: Database.Database, currencyCode: string, baseCode: string, date: string, purpose: RatePurpose): StoredRate | undefined {
  const fixed = fixedRateOf(currencyCode, baseCode);
  const fixedRow = fixed ? { rate_to_base: fixed, rate_date: date, source: "CBUAE" as const } : undefined;
  if (purpose === "vat") return newestRate(sqlite, currencyCode, date, "CBUAE") ?? fixedRow ?? newestRate(sqlite, currencyCode, date, "Manual");
  const of = purpose === "bank" ? "bank" : "any";
  return newestRate(sqlite, currencyCode, date, of) ?? fixedRow ?? newestRate(sqlite, currencyCode, "9999-12-31", of);
}

export const sameRate = (a: string, b: string) => hasRate(a) && hasRate(b) && new Decimal(a).equals(new Decimal(b));

/**
 * The rate of a posted invoice that is edited. It keeps the one it was posted
 * with, also when that was changed in the rates list or the currency made
 * inactive since. With another date it takes the rate of that date while
 * nothing is settled on it (`settled`); after that only when it is the same.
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
  // The form sends the old rate along; the new date has its own.
  const next = resolveRateSnapshot(sqlite, unchanged ? { ...input, exchangeRateToBase: "", exchangeRateDate: "", exchangeRateSource: "" } : input);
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
 * 1. the one typed on it, as the rate of the document's own date;
 * 2. the one it has, unless VAT is on it and the Central Bank has a newer one
 *    on or before its tax date;
 * 3. `automaticRate`: with VAT the Central Bank's newest on or before the date.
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
  const currency = getCurrency(sqlite, input.currencyCode, true);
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

  const registered = Boolean((sqlite.prepare("SELECT vat_registered FROM business_tax_settings WHERE id = 'default'").get() as { vat_registered: number } | undefined)?.vat_registered);
  const withVat = Boolean(input.enforceVatPolicy && registered && isVatRelevant(sqlite, input.taxCodeIds ?? []));
  const date = input.relevantDate;
  const purpose: RatePurpose = withVat ? "vat" : input.bankRate ? "bank" : "other";
  // "Base": left from a currency chosen before.
  const own = hasRate(input.exchangeRateToBase) && input.exchangeRateSource !== "Base" ? validateExchangeRate(input.exchangeRateToBase) : null;

  if (own && input.exchangeRateSource === "Typed") return snapshot(own, date, registered && purpose !== "bank" ? "CBUAE" : "Manual");
  const ownDate = input.exchangeRateDate?.trim() || date;
  if (own && (!withVat || ownDate <= date)) {
    const newer = withVat ? newestRate(sqlite, currency.code, date, "CBUAE") : undefined;
    if (newer && newer.rate_date > ownDate) return snapshot(validateExchangeRate(newer.rate_to_base), newer.rate_date, "CBUAE");
    return snapshot(own, ownDate, input.exchangeRateSource === "CBUAE" ? "CBUAE" : "Manual");
  }

  const stored = automaticRate(sqlite, currency.code, base.code, date, purpose);
  if (stored) return snapshot(validateExchangeRate(stored.rate_to_base), stored.rate_date, stored.source);
  if (input.draft) return snapshot(NO_RATE, date, "Manual");
  throw new Error(`${currency.code} has no exchange rate for ${formatDate(date)}. Type ${withVat ? "the Central Bank's rate" : "it"} on the document, or add it in Settings → Currencies.`);
}

/**
 * Keeps a rate typed on a document as the rate of that day, for the next
 * document. Whoever may post the document may do this; it needs no right to
 * the settings. Other documents keep the rate they have. Call it only when the
 * document is posted: one on a draft or a quote may be a mistake, or agreed for
 * that one deal. Never kept:
 * - for the dollar, which has its fixed rate;
 * - one far from the last known (`farFromLastRate`, which the form warns of).
 *   A real change of that size is entered in Settings → Currencies.
 */
export function rememberTypedRate(
  sqlite: Database.Database,
  businessId: string,
  userId: string,
  rate: RateSnapshot,
  { typed, wasDraft = false, relevantDate, bankRate = false }: {
    /** Typed in this save (source "Typed"). */
    typed: boolean;
    /** Posted from a saved draft: a rate of its own date that isn't in the list was typed on that draft. */
    wasDraft?: boolean;
    relevantDate: string;
    /** From money received or paid without VAT: kept for the next receipt or payment only. */
    bankRate?: boolean;
  },
) {
  if (rate.exchangeRateSource === "Base" || !hasRate(rate.exchangeRateToBase) || rate.exchangeRateDate !== relevantDate) return;
  if (!typed && !wasDraft) return;
  if (fixedRateOf(rate.currencyCode, rate.baseCurrencyCode)) return;
  const known = sqlite.prepare("SELECT rate_to_base, source_reference FROM exchange_rates WHERE currency_code = ? AND rate_date = ? AND source = ?")
    .get(rate.currencyCode, rate.exchangeRateDate, rate.exchangeRateSource) as { rate_to_base: string; source_reference: string | null } | undefined;
  const bank = bankRate && rate.exchangeRateSource === "Manual";
  const fromBank = known?.source_reference === BANK_RATE_REFERENCE;
  if (known && (!typed || (fromBank === bank && sameRate(known.rate_to_base, rate.exchangeRateToBase)))) return;
  // The bank's rate of a day doesn't replace one that other documents go by.
  if (known && bank && !fromBank) return;
  const last = automaticRate(sqlite, rate.currencyCode, rate.baseCurrencyCode, relevantDate, bank ? "bank" : rate.exchangeRateSource === "CBUAE" ? "vat" : "other");
  if (last && farFromLastRate(rate.exchangeRateToBase, last.rate_to_base)) return;
  const was = known ? ` (it was ${known.rate_to_base})` : "";
  sqlite.prepare(`INSERT INTO exchange_rates (id, currency_code, rate_date, rate_to_base, source, source_reference, created_by, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(currency_code, rate_date, source) DO UPDATE SET rate_to_base = excluded.rate_to_base, source_reference = excluded.source_reference, created_by = excluded.created_by, created_at = excluded.created_at`)
    .run(randomUUID(), rate.currencyCode, rate.exchangeRateDate, rate.exchangeRateToBase, rate.exchangeRateSource, bank ? BANK_RATE_REFERENCE : null, userId, new Date().toISOString());
  recordActivity(businessId, {
    userId, action: "settings_changed", entityType: "currency", entityId: rate.currencyCode, entityNumber: rate.currencyCode,
    summary: `Typed the ${rate.currencyCode} exchange rate for ${rate.exchangeRateDate} on a ${bank ? "receipt or payment" : "document"}: ${rate.exchangeRateToBase}${was}`,
    details: { rateDate: rate.exchangeRateDate, rateToBase: rate.exchangeRateToBase, source: rate.exchangeRateSource }, sqlite,
  });
}
