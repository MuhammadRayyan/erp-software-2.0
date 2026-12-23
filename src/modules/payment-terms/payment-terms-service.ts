import { assertMutationPermission } from "@/core/permissions/mutation-permissions";
import { addDaysIso } from "@/core/dates";
import { getBusinessDb } from "@/core/db/business";
import { randomUUID } from "node:crypto";
import type Database from "better-sqlite3";
import { recordActivity } from "@/modules/activity-log/activity-log-service";

export type PaymentTerm = {
  id: string;
  name: string;
  days: number;
  is_eom: number; // 0 or 1
  is_default: number; // 0 or 1
  is_active: number;
  created_at: string;
  updated_at: string;
};

export function listPaymentTerms(businessId: string, userId: string): PaymentTerm[] {
  const { sqlite } = getBusinessDb(businessId, userId);
  return sqlite
    .prepare(
      `SELECT id, name, days, is_eom, is_default, is_active, created_at, updated_at
       FROM payment_terms
       ORDER BY is_default DESC, days ASC, name ASC`
    )
    .all() as PaymentTerm[];
}

function getPaymentTerm(businessId: string, userId: string, id: string): PaymentTerm | null {
  const { sqlite } = getBusinessDb(businessId, userId);
  return (
    (sqlite
      .prepare(
        `SELECT id, name, days, is_eom, is_default, is_active, created_at, updated_at
         FROM payment_terms
         WHERE id = ?`
      )
      .get(id) as PaymentTerm | undefined) ?? null
  );
}

function getDefaultPaymentTerm(businessId: string, userId: string): PaymentTerm | null {
  const { sqlite } = getBusinessDb(businessId, userId);
  return (
    (sqlite
      .prepare(
        `SELECT id, name, days, is_eom, is_default, is_active, created_at, updated_at
         FROM payment_terms
         WHERE is_default = 1
         LIMIT 1`
      )
      .get() as PaymentTerm | undefined) ?? null
  );
}

function logPaymentTerm(businessId: string, userId: string, sqlite: Database.Database, action: "created" | "updated" | "deleted", id: string, name: string, summary: string) {
  recordActivity(businessId, { userId, action, entityType: "payment_term", entityId: id, entityNumber: name, summary, sqlite });
}

export function createPaymentTerm(
  businessId: string, userId: string,
  input: {
    name: string;
    days?: number;
    days_count?: number;
    is_eom?: boolean | number;
    term_type?: "days_after_invoice" | "end_of_month";
    is_default?: boolean;
  }
): PaymentTerm {
  assertMutationPermission(businessId, userId, "settings", "edit");
  const { sqlite } = getBusinessDb(businessId, userId);
  const id = randomUUID();
  const name = input.name.trim();
  const days = Math.max(0, input.days ?? input.days_count ?? 0);
  const isEom = input.is_eom === 1 || input.is_eom === true || input.term_type === "end_of_month" ? 1 : 0;
  const isDefault = input.is_default ? 1 : 0;
  const now = new Date().toISOString();

  if (!name) {
    throw new Error("Payment term name is required.");
  }

  const tx = sqlite.transaction(() => {
    if (isDefault === 1) {
      sqlite.prepare(`UPDATE payment_terms SET is_default = 0`).run();
    }

    sqlite.prepare(
      `INSERT INTO payment_terms (id, name, days, is_eom, is_default, is_active, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, 1, ?, ?)`
    ).run(id, name, days, isEom, isDefault, now, now);
    logPaymentTerm(businessId, userId, sqlite, "created", id, name, `Created payment term "${name}"`);
  });

  tx();
  return getPaymentTerm(businessId, userId, id)!;
}

export function updatePaymentTerm(
  businessId: string, userId: string,
  id: string,
  input: {
    name: string;
    days?: number;
    days_count?: number;
    is_eom?: boolean | number;
    term_type?: "days_after_invoice" | "end_of_month";
    is_default?: boolean;
  }
): PaymentTerm {
  assertMutationPermission(businessId, userId, "settings", "edit");
  const { sqlite } = getBusinessDb(businessId, userId);
  const existing = getPaymentTerm(businessId, userId, id);
  if (!existing) {
    throw new Error("Payment term not found.");
  }

  const name = input.name.trim();
  const days = Math.max(0, input.days ?? input.days_count ?? 0);
  const isEom = input.is_eom === 1 || input.is_eom === true || input.term_type === "end_of_month" ? 1 : 0;
  const isDefault = input.is_default ? 1 : 0;
  const now = new Date().toISOString();

  if (!name) {
    throw new Error("Payment term name is required.");
  }

  const tx = sqlite.transaction(() => {
    if (isDefault === 1) {
      sqlite.prepare(`UPDATE payment_terms SET is_default = 0`).run();
    }

    sqlite.prepare(
      `UPDATE payment_terms
       SET name = ?, days = ?, is_eom = ?, is_default = ?, updated_at = ?
       WHERE id = ?`
    ).run(name, days, isEom, isDefault, now, id);
    logPaymentTerm(businessId, userId, sqlite, "updated", id, name, `Updated payment term "${name}"`);
  });

  tx();
  return getPaymentTerm(businessId, userId, id)!;
}

export function deletePaymentTerm(businessId: string, userId: string, id: string): void {
  assertMutationPermission(businessId, userId, "settings", "edit");
  const { sqlite } = getBusinessDb(businessId, userId);
  const term = getPaymentTerm(businessId, userId, id);
  if (!term) return;
  sqlite.prepare(`DELETE FROM payment_terms WHERE id = ?`).run(id);
  logPaymentTerm(businessId, userId, sqlite, "deleted", id, term.name, `Deleted payment term "${term.name}"`);
}

export function setDefaultPaymentTerm(businessId: string, userId: string, id: string): void {
  assertMutationPermission(businessId, userId, "settings", "edit");
  const { sqlite } = getBusinessDb(businessId, userId);
  const tx = sqlite.transaction(() => {
    sqlite.prepare(`UPDATE payment_terms SET is_default = 0`).run();
    sqlite.prepare(`UPDATE payment_terms SET is_default = 1 WHERE id = ?`).run(id);
    const term = getPaymentTerm(businessId, userId, id);
    if (term) logPaymentTerm(businessId, userId, sqlite, "updated", id, term.name, `Made "${term.name}" the default payment term`);
  });
  tx();
}

/**
 * Calculates due date based on issue date and payment term definition.
 */
export function calculateDueDate(
  issueDateStr: string,
  term: { days?: number; days_count?: number; is_eom?: boolean | number; term_type?: string }
): string {
  if (!issueDateStr) return "";
  const parts = issueDateStr.split("-").map(Number);
  if (parts.length !== 3 || parts.some(isNaN)) return issueDateStr;
  const [year, month, day] = parts;
  const d = new Date(Date.UTC(year, month - 1, day));
  if (isNaN(d.getTime())) return issueDateStr;

  const isEom = term.is_eom === 1 || term.is_eom === true || term.term_type === "end_of_month";
  const days = term.days ?? term.days_count ?? 0;

  if (isEom) {
    // Last day of current month: month is 1-indexed here, so passing month to Date.UTC(year, month, 0) gives last day of month
    const lastDay = new Date(Date.UTC(year, month, 0));
    return addDaysIso(lastDay.toISOString().slice(0, 10), days > 0 ? days : 0);
  }
  // Date.UTC normalized the parts above, so this is always a real date.
  return addDaysIso(d.toISOString().slice(0, 10), days);
}

/**
 * Days until due for a new document dated `fromIso` under the business's
 * default payment term (end-of-month terms count from the month's end), or
 * null when no default term is set.
 */
/**
 * Days from `fromIso` to the due date under a payment term: the given term
 * (a form default) when it is active, else the business's default term.
 */
export function defaultPaymentTermDays(businessId: string, userId: string, fromIso: string, termId?: string): number | null {
  const chosen = termId ? listPaymentTerms(businessId, userId).find((row) => row.id === termId && row.is_active) : undefined;
  const term = chosen ?? getDefaultPaymentTerm(businessId, userId);
  if (!term || !term.is_active) return null;
  const days = Number(term.days) || 0;
  if (!term.is_eom) return days;
  const from = new Date(`${fromIso}T00:00:00Z`);
  const monthEnd = new Date(Date.UTC(from.getUTCFullYear(), from.getUTCMonth() + 1, 0));
  return Math.round((monthEnd.getTime() - from.getTime()) / 86_400_000) + days;
}
