import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { currentActor } from "@/core/db/actor";
import { getSystemDb } from "@/core/db/system";
import { users } from "@/core/db/system-schema";
import { HISTORY_DOCUMENTS, isHistoryType } from "@/modules/history/history-service";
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

/** `reason`: why it is moved back or taken away, which opens months for good (the form asks for it). */
export function setFinancialLockDate(businessId: string, userId: string, lockDate: string | null, reason = ""): void {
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
  // Set anew, it holds from now on.
  endOpenings(sqlite, now, userName(userId));

  recordActivity(businessId, {
    userId,
    action: "settings_changed",
    entityType: "financial_lock",
    entityId: "default",
    entityNumber: normalized ? formatDate(normalized) : null,
    summary: `${normalized ? `Closed the books up to ${formatDate(normalized)}` : "Opened the books: no lock date"}${reason.trim() ? `: ${reason.trim()}` : ""}`,
    details: { financialLockDate: normalized, ...(reason.trim() ? { reason: reason.trim() } : {}) },
  });
}

/**
 * The last closed day for whoever is working now, for work that looks at many
 * dates. While an administrator has opened a closed period, for everyone or for
 * this person, the books are closed only up to the day before it.
 */
export function lockDateOf(sqlite: Database.Database): string | null {
  const locked = sqlite.prepare("SELECT financial_lock_date FROM business_accounting_settings WHERE id = 'default'").pluck().get() as string | null | undefined;
  if (!locked) return null;
  const openFrom = sqlite.prepare(`
    SELECT MIN(open_from) FROM books_openings WHERE closed_at IS NULL AND closes_at > ? AND (for_user_id IS NULL OR for_user_id = ?)
  `).pluck().get(new Date().toISOString(), currentActor() ?? "") as string | null;
  return openFrom && openFrom <= locked ? addDaysIso(openFrom, -1) : locked;
}

/** For a form: the last day this person can't post on, which an opening moves back. `getFinancialLockDate` is the setting itself. */
export const getClosedUpTo = (businessId: string, userId: string): string | null => lockDateOf(getBusinessDb(businessId, userId).sqlite);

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
  const lockDate = lockDateOf(sqlite);
  if (lockDate && date <= lockDate) throw new Error(`${closedText(lockDate)} Choose a later date, or open the period in Settings.`);
}

export const OPENING_DAYS = [0, 3, 7] as const;
export type BooksOpening = {
  id: string; openFrom: string; lockDate: string; reason: string; forUserId: string | null; openedBy: string; openedByName: string; openedAt: string; closesAt: string;
  closedAt: string | null; closedByName: string | null;
  /** Documents of the period that were added, changed, voided or deleted while it was open. */
  changed: { type: string; id: string; number: string; /** Its history has a page. */ kept: boolean }[];
};

/**
 * Opens closed months for a while. The lock date stays: it holds again by
 * itself at the end of the last day, or when somebody closes them. A finalized
 * VAT return and a sent e-invoice stay closed.
 */
export function openBooks(businessId: string, userId: string, input: { from: string; reason: string; onlyMe: boolean; days: number }): void {
  assertBusinessAdministrator(businessId, userId);
  const { sqlite } = getBusinessDb(businessId, userId);
  const reason = input.reason.trim();
  if (!isDateOnly(input.from)) throw new Error("Enter the first day to open.");
  if (!reason) throw new Error("Enter a reason.");
  if (!OPENING_DAYS.includes(input.days as (typeof OPENING_DAYS)[number])) throw new Error("Choose how long the books stay open.");
  sqlite.transaction(() => {
    const locked = sqlite.prepare("SELECT financial_lock_date FROM business_accounting_settings WHERE id = 'default'").pluck().get() as string | null;
    if (!locked) throw new Error("The books are open already.");
    if (input.from > locked) throw new Error(`The books are closed up to ${formatDate(locked)}. Choose a day before that.`);
    const now = new Date().toISOString();
    // The end of the day where the business is, not where the server stands.
    const closesAt = new Date(`${addDaysIso(getBusinessTodayIso(), input.days)}T23:59:59+04:00`).toISOString();
    // One opening at a time: a new one takes the place of the old.
    endOpenings(sqlite, now, userName(userId));
    sqlite.prepare(`
      INSERT INTO books_openings (id, open_from, lock_date, reason, for_user_id, opened_by, opened_by_name, opened_at, closes_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(randomUUID(), input.from, locked, reason, input.onlyMe ? userId : null, userId, userName(userId), now, closesAt);
    recordActivity(businessId, {
      userId, action: "settings_changed", entityType: "financial_lock", entityId: "default", entityNumber: formatDate(input.from),
      summary: `Opened the books from ${formatDate(input.from)} for ${input.onlyMe ? userName(userId) : "everyone"} until ${formatDate(addDaysIso(getBusinessTodayIso(), input.days))}: ${reason}`,
      details: { openFrom: input.from, lockDate: locked, reason, onlyMe: input.onlyMe, closesAt }, sqlite,
    });
  }).immediate();
}

export function closeBooksAgain(businessId: string, userId: string): void {
  assertBusinessAdministrator(businessId, userId);
  const { sqlite } = getBusinessDb(businessId, userId);
  sqlite.transaction(() => {
    if (!endOpenings(sqlite, new Date().toISOString(), userName(userId))) return;
    recordActivity(businessId, { userId, action: "settings_changed", entityType: "financial_lock", entityId: "default", summary: "Closed the opened period again", sqlite });
  }).immediate();
}

const endOpenings = (sqlite: Database.Database, now: string, name: string) =>
  sqlite.prepare("UPDATE books_openings SET closed_at = ?, closed_by_name = ? WHERE closed_at IS NULL AND closes_at > ?").run(now, name, now).changes;
const userName = (userId: string) => getSystemDb().select({ name: users.name }).from(users).where(eq(users.id, userId)).get()?.name ?? "Team member";

/** The last times closed months were opened, newest first; the first may still be open. */
export function listBooksOpenings(businessId: string, userId: string): BooksOpening[] {
  assertBusinessAdministrator(businessId, userId);
  const { sqlite } = getBusinessDb(businessId, userId);
  const openings = sqlite.prepare(`
    SELECT id, open_from AS openFrom, lock_date AS lockDate, reason, for_user_id AS forUserId, opened_by AS openedBy, opened_by_name AS openedByName, opened_at AS openedAt, closes_at AS closesAt, closed_at AS closedAt, closed_by_name AS closedByName
    FROM books_openings ORDER BY opened_at DESC LIMIT 10
  `).all() as Omit<BooksOpening, "changed">[];
  const changed = sqlite.prepare(`
    SELECT type, id, MAX(number) AS number FROM (
      SELECT h.document_type AS type, h.document_id AS id, h.document_number AS number FROM document_history h, json_each(h.snapshot_json, '$.entries') e
      WHERE h.created_at BETWEEN @start AND @end AND json_extract(e.value, '$.date') BETWEEN @from AND @lock
      UNION ALL
      SELECT source_type, source_id, NULL FROM journal_entries WHERE posted_at BETWEEN @start AND @end AND date BETWEEN @from AND @lock
    ) GROUP BY type, id ORDER BY number LIMIT 50
  `);
  return openings.map((opening) => ({
    ...opening,
    changed: (changed.all({ start: opening.openedAt, end: opening.closedAt ?? opening.closesAt, from: opening.openFrom, lock: opening.lockDate }) as { type: string; id: string; number: string | null }[])
      .map((row) => ({ ...row, kept: row.number !== null && isHistoryType(row.type), number: row.number ?? numberOf(sqlite, row.type, row.id) })),
  }));
}

function numberOf(sqlite: Database.Database, type: string, id: string): string {
  const spec = isHistoryType(type) ? HISTORY_DOCUMENTS[type] : null;
  return (spec && (sqlite.prepare(`SELECT ${spec.number} FROM ${spec.table} WHERE id = ?`).pluck().get(id) as string | undefined))
    ?? (sqlite.prepare("SELECT entry_number FROM journal_entries WHERE source_type = ? AND source_id = ?").pluck().get(type, id) as string | undefined) ?? "";
}

