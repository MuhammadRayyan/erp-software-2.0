import type Database from "better-sqlite3";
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
  const ids = [...new Set(taxCodeIds)];
  const rows = sqlite.prepare(`
    SELECT vat_category FROM tax_codes WHERE id IN (${ids.map(() => "?").join(", ")})
  `).all(...ids) as { vat_category: VatCategory | null }[];
  if (rows.some((row) => categoryIsVatAffecting(row.vat_category))) throw lockedError(lockedThrough);
}

/** Whether a date is in a VAT period that is finalized. */
export function isVatDateLocked(sqlite: Database.Database, date: string): boolean {
  return lockHolding(sqlite, date) !== null;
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
 * A void reverses the document's VAT today, with no credit note. It is
 * allowed only when that reversal lands in the same VAT return as the
 * original: its tax date and today fall in the same, unfiled VAT period.
 * Periods are set up by hand (UAE VAT return); while neither date is
 * in one, only the VAT lock applies. Otherwise the correction is a tax credit
 * note.
 */
export function assertVoidInSameVatPeriod(
  sqlite: Database.Database,
  sourceType: string,
  sourceId: string,
  fallbackTaxDate: string,
  today: string,
) {
  const { taxDate, affectsVat } = vatSourceDate(sqlite, sourceType, sourceId, fallbackTaxDate);
  if (!affectsVat) return;
  const original = vatPeriodForDate(sqlite, taxDate);
  const current = vatPeriodForDate(sqlite, today);
  if (!original && !current) return;
  const samePeriod = original?.id === current?.id && !["finalized", "filed_externally"].includes(original!.status);
  if (!samePeriod) throw new Error("This invoice's VAT is in another VAT period. Cancel it with a credit note instead.");
}
