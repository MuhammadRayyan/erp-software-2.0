import type Database from "better-sqlite3";
import { randomUUID } from "node:crypto";

/**
 * Whether anybody answered "Is the business registered for VAT?". The settings
 * only hold yes or no, and "no" is also what a new business starts with, so the
 * answer is remembered as a row beside the form defaults (as the menu's setup
 * is), without a column of its own.
 */
const VAT_ANSWER = "vat-registration";

export function vatAnswered(sqlite: Database.Database): boolean {
  const tax = sqlite.prepare("SELECT vat_registered, trn FROM business_tax_settings WHERE id = 'default'").get() as { vat_registered: number; trn: string | null } | undefined;
  if (tax?.vat_registered || tax?.trn?.trim()) return true;
  return Boolean(sqlite.prepare("SELECT 1 FROM form_defaults WHERE form_type = ?").get(VAT_ANSWER));
}

export function markVatAnswered(sqlite: Database.Database, now: string) {
  sqlite.prepare(`INSERT INTO form_defaults (id, form_type, payload_json, updated_at) VALUES (?, ?, '{}', ?)
    ON CONFLICT(form_type) DO UPDATE SET updated_at = excluded.updated_at`).run(randomUUID(), VAT_ANSWER, now);
}
