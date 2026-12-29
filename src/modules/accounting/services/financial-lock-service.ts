import { assertBusinessAdministrator } from "@/core/permissions/mutation-permissions";
import { addDaysIso, isDateOnly } from "@/core/dates";
import { getBusinessDb } from "@/core/db/business";
import { formatDate, getBusinessTodayIso } from "@/core/format";
import type Database from "better-sqlite3";
import { recordActivity } from "@/modules/activity-log/activity-log-service";

export function getFinancialLockDate(businessId: string, userId: string): string | null {
  const { sqlite } = getBusinessDb(businessId, userId);
  const row = sqlite
    .prepare("SELECT financial_lock_date FROM business_accounting_settings WHERE id = 'default'")
    .get() as { financial_lock_date?: string | null } | undefined;
  return row?.financial_lock_date ?? null;
}

export function setFinancialLockDate(businessId: string, userId: string, lockDate: string | null): void {
  assertBusinessAdministrator(businessId, userId);
  const normalized = lockDate?.trim() || null;
  if (normalized) {
    if (!isDateOnly(normalized)) {
      throw new Error("Enter a valid lock date.");
    }
  }
  const { sqlite } = getBusinessDb(businessId, userId);
  const now = new Date().toISOString();
  sqlite
    .prepare("UPDATE business_accounting_settings SET financial_lock_date = ?, updated_at = ? WHERE id = 'default'")
    .run(normalized, now);

  recordActivity(businessId, {
    userId,
    action: "settings_changed",
    entityType: "financial_lock",
    entityId: "default",
    entityNumber: normalized ? formatDate(normalized) : null,
    summary: normalized ? `Closed the books up to ${formatDate(normalized)}` : "Opened the books: no lock date",
    details: { financialLockDate: normalized },
  });
}

/** The last closed day, for work that looks at many dates. */
export const lockDateOf = (sqlite: Database.Database) =>
  sqlite.prepare("SELECT financial_lock_date FROM business_accounting_settings WHERE id = 'default'").pluck().get() as string | null | undefined;

/** Whether a date is in a closed period, for work that is left out of it rather than refused. */
export function isDateLocked(sqlite: Database.Database, date: string): boolean {
  const lockDate = lockDateOf(sqlite);
  return Boolean(lockDate && date <= lockDate);
}

const closedText = (lockDate: string) => `Books are closed up to ${formatDate(lockDate)}.`;

/** "Books are closed up to 30 Nov 2026.", or null while the date is open. Whoever asks adds what still can be done. */
export function closedPeriodText(sqlite: Database.Database, date: string): string | null {
  const lockDate = lockDateOf(sqlite);
  return lockDate && date <= lockDate ? closedText(lockDate) : null;
}

/**
 * The date for an entry nobody chose the date of: the one that belongs to it,
 * or when that is in a closed period today (the first open day, if that is later).
 */
export function openDateFor(sqlite: Database.Database, date: string): string {
  const lockDate = lockDateOf(sqlite);
  if (!lockDate || date > lockDate) return date;
  const today = getBusinessTodayIso();
  return today > lockDate ? today : addDaysIso(lockDate, 1);
}

/** The same words for every record: the person sees what they were doing. `_what` says it for whoever reads the caller. */
// eslint-disable-next-line @typescript-eslint/no-unused-vars
export function assertDateNotLocked(sqlite: Database.Database, date: string, _what?: string): void {
  try {
    const row = sqlite
      .prepare("SELECT financial_lock_date FROM business_accounting_settings WHERE id = 'default'")
      .get() as { financial_lock_date?: string | null } | undefined;
    if (row?.financial_lock_date && date <= row.financial_lock_date) {
      throw new Error(`${closedText(row.financial_lock_date)} Choose a later date, or open the period in Settings.`);
    }
  } catch (err: unknown) {
    if (err instanceof Error && err.message.includes("closed")) {
      throw err;
    }
    // Only tolerate missing column or table from baseline migrations before migration 27
    if (err instanceof Error && (err.message.includes("no such column") || err.message.includes("no such table"))) {
      return;
    }
    throw err;
  }
}

