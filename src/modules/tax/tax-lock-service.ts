import type Database from "better-sqlite3";
import { addDaysIso } from "@/core/dates";
import { formatDate } from "@/core/format";
import { categoryIsVatAffecting, type VatCategory } from "./uae-vat-config";

/**
 * The day up to which VAT is locked, when that holds `date`; else null. The end
 * of the last finalized period locks everything before it, but not an earlier
 * period that is not finalized itself: a return that was reopened can be put
 * right although later ones are finalized.
 */
function lockHolding(sqlite: Database.Database, date: string): string | null {
  const lockedThrough = (sqlite.prepare(
    "SELECT tax_lock_date FROM business_tax_settings WHERE id = 'default'",
  ).get() as { tax_lock_date: string | null } | undefined)?.tax_lock_date;
  if (!lockedThrough || date > lockedThrough) return null;
  const period = vatPeriodForDate(sqlite, date);
  return period && !["finalized", "filed_externally"].includes(period.status) ? null : lockedThrough;
}

function lockedError(date: string) {
  return new Error(
    `This VAT period is finalized, up to ${formatDate(date)}. Choose a later date, or reopen the period in UAE VAT return.`,
  );
}

export function assertVatDateUnlocked(
  sqlite: Database.Database,
  taxDate: string,
  taxCodeIds: string[],
) {
  const lockedThrough = taxCodeIds.length ? lockHolding(sqlite, taxDate) : null;
  if (!lockedThrough) return;
  if (codesReachVat(sqlite, taxCodeIds)) throw lockedError(lockedThrough);
}

/** For something that is known to reach the return. */
export function assertVatDayOpen(sqlite: Database.Database, date: string) {
  const lockedThrough = lockHolding(sqlite, date);
  if (lockedThrough) throw lockedError(lockedThrough);
}

/** Whether one of these tax codes reaches the VAT return. */
export function codesReachVat(sqlite: Database.Database, taxCodeIds: readonly string[]): boolean {
  const ids = [...new Set(taxCodeIds)];
  return ids.length > 0 && (sqlite.prepare(`SELECT vat_category FROM tax_codes WHERE id IN (${ids.map(() => "?").join(", ")})`).pluck().all(...ids) as (VatCategory | null)[]).some(categoryIsVatAffecting);
}

/** Whether a posted source stands in a VAT return, open or not. */
export const reachesVat = (sqlite: Database.Database, sourceType: string, sourceId: string): boolean =>
  vatSourceDate(sqlite, sourceType, sourceId, "").affectsVat;

/** Whether a date is in a VAT period that is finalized. */
export function isVatDateLocked(sqlite: Database.Database, date: string): boolean {
  return lockHolding(sqlite, date) !== null;
}

/** The first day from `date` on that no finalized return holds: in a return that was reopened, else after the last finalized one. */
export function firstOpenVatDay(sqlite: Database.Database, date: string): string {
  const lockedThrough = lockHolding(sqlite, date);
  if (!lockedThrough) return date;
  const reopened = sqlite.prepare("SELECT MIN(start_date) FROM vat_periods WHERE start_date > ? AND start_date <= ? AND status NOT IN ('finalized', 'filed_externally')").pluck().get(date, lockedThrough) as string | null;
  return reopened ?? addDaysIso(lockedThrough, 1);
}

/** A source's VAT date and whether it reaches the VAT return: its earliest tax entry that does, else an open VAT review row, else the fallback. */
function vatSourceDate(sqlite: Database.Database, sourceType: string, sourceId: string, fallbackTaxDate: string) {
  const entry = sqlite.prepare(`
    SELECT tax_date, vat_category FROM tax_entries
    WHERE source_type = ? AND source_id = ?
    ORDER BY vat_category = 'out_of_scope', tax_date LIMIT 1
  `).get(sourceType, sourceId) as { tax_date: string; vat_category: VatCategory } | undefined;
  const review = sqlite.prepare(`
    SELECT tax_date FROM vat_data_review
    WHERE source_type = ? AND source_id = ? AND status = 'open' LIMIT 1
  `).get(sourceType, sourceId) as { tax_date: string } | undefined;
  return {
    taxDate: entry?.tax_date ?? review?.tax_date ?? fallbackTaxDate,
    affectsVat: entry ? categoryIsVatAffecting(entry.vat_category) : Boolean(review),
  };
}

/** The lock that holds a posted source because it is in a finalized VAT return, or null. */
function lockOfSource(sqlite: Database.Database, sourceType: string, sourceId: string, fallbackTaxDate: string): string | null {
  const { taxDate, affectsVat } = vatSourceDate(sqlite, sourceType, sourceId, fallbackTaxDate);
  return affectsVat ? lockHolding(sqlite, taxDate) : null;
}

/** Whether a posted source is in a finalized VAT return. */
export const isVatSourceLocked = (sqlite: Database.Database, sourceType: string, sourceId: string, fallbackTaxDate: string): boolean =>
  lockOfSource(sqlite, sourceType, sourceId, fallbackTaxDate) !== null;

export function assertVatSourceUnlocked(
  sqlite: Database.Database,
  sourceType: string,
  sourceId: string,
  fallbackTaxDate: string,
) {
  const lockedThrough = lockOfSource(sqlite, sourceType, sourceId, fallbackTaxDate);
  if (lockedThrough) throw lockedError(lockedThrough);
}

/** The VAT period row covering a date, if one was set up. */
function vatPeriodForDate(sqlite: Database.Database, date: string) {
  return sqlite.prepare("SELECT id, status FROM vat_periods WHERE start_date <= ? AND end_date >= ? LIMIT 1").get(date, date) as { id: string; status: string } | undefined;
}

/**
 * The VAT return a date belongs to, when its filing day has passed although
 * nobody finalized it here: it was probably filed outside. A tax invoice in it
 * is cancelled by a credit note (VAT law, article 62) and not taken out of it.
 */
export function overdueVatReturn(sqlite: Database.Database, taxDate: string, today: string): { name: string; dueDate: string } | null {
  return (sqlite.prepare(`
    SELECT period_reference AS name, filing_due_date AS dueDate FROM vat_periods
    WHERE start_date <= ? AND end_date >= ? AND filing_due_date < ? AND status NOT IN ('finalized', 'filed_externally') LIMIT 1
  `).get(taxDate, taxDate, today) as { name: string; dueDate: string } | undefined) ?? null;
}
