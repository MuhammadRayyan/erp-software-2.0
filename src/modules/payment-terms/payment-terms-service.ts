import { assertMutationPermission } from "@/core/permissions/mutation-permissions";
import { getBusinessDb } from "@/core/db/business";
import { randomUUID } from "node:crypto";
import type Database from "better-sqlite3";
import { getFormDefaults } from "@/modules/form-defaults/form-defaults-service";
import { BUILT_IN_TERM, type PaymentTermRule, type PaymentTermRules } from "./terms";
import { recordActivity } from "@/modules/activity-log/activity-log-service";
import { whatChanged } from "@/modules/activity-log/what-changed";
import { assertNameFree } from "@/lib/same-name";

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

const termWords = (term: { days: number; is_eom: number }) => (term.is_eom ? `end of month${term.days ? ` + ${term.days} days` : ""}` : `${term.days} days from invoice date`);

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
  assertNameFree(listPaymentTerms(businessId, userId), "payment term", name);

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
  // There is always one default: it moves only when another term takes over.
  const isDefault = input.is_default || existing.is_default ? 1 : 0;
  const now = new Date().toISOString();

  if (!name) {
    throw new Error("Payment term name is required.");
  }
  assertNameFree(listPaymentTerms(businessId, userId), "payment term", name, existing);

  const tx = sqlite.transaction(() => {
    if (isDefault === 1) {
      sqlite.prepare(`UPDATE payment_terms SET is_default = 0`).run();
    }

    sqlite.prepare(
      `UPDATE payment_terms
       SET name = ?, days = ?, is_eom = ?, is_default = ?, updated_at = ?
       WHERE id = ?`
    ).run(name, days, isEom, isDefault, now, id);
    logPaymentTerm(businessId, userId, sqlite, "updated", id, name, `Updated payment term "${name}": ${whatChanged([
      { label: "Name", from: existing.name, to: name },
      { label: "Due", from: termWords(existing), to: termWords({ days, is_eom: isEom }) },
      { label: "Default", from: Boolean(existing.is_default), to: isDefault === 1 },
    ]) || "nothing changed"}`);
  });

  tx();
  return getPaymentTerm(businessId, userId, id)!;
}

export function deletePaymentTerm(businessId: string, userId: string, id: string): void {
  assertMutationPermission(businessId, userId, "settings", "edit");
  const { sqlite } = getBusinessDb(businessId, userId);
  const term = getPaymentTerm(businessId, userId, id);
  if (!term) return;
  if (term.is_default) throw new Error("This is the default payment term. Make another one the default first.");
  sqlite.transaction(() => {
    // Whoever agreed it keeps its number of days. A form opened before must not put the deleted term back.
    const now = new Date().toISOString();
    for (const table of ["customers", "suppliers"]) sqlite.prepare(`UPDATE ${table} SET payment_terms_days = ?, payment_terms_id = NULL, updated_at = ? WHERE payment_terms_id = ?`).run(term.is_eom ? 0 : term.days, now, id);
    sqlite.prepare(`DELETE FROM payment_terms WHERE id = ?`).run(id);
    logPaymentTerm(businessId, userId, sqlite, "deleted", id, term.name, `Deleted payment term "${term.name}"`);
  })();
}

export function setDefaultPaymentTerm(businessId: string, userId: string, id: string): void {
  assertMutationPermission(businessId, userId, "settings", "edit");
  const { sqlite } = getBusinessDb(businessId, userId);
  const tx = sqlite.transaction(() => {
    const term = getPaymentTerm(businessId, userId, id);
    if (!term) throw new Error("Payment term not found.");
    const before = sqlite.prepare("SELECT name FROM payment_terms WHERE is_default = 1 AND id <> ?").pluck().get(id) as string | undefined;
    sqlite.prepare(`UPDATE payment_terms SET is_default = 0`).run();
    sqlite.prepare(`UPDATE payment_terms SET is_default = 1 WHERE id = ?`).run(id);
    logPaymentTerm(businessId, userId, sqlite, "updated", id, term.name, before ? `Default payment term: ${before} → ${term.name}` : `Made "${term.name}" the default payment term`);
  });
  tx();
}

export { calculateDueDate } from "./terms";

/**
 * The terms and the default a new sales or purchase invoice goes by: the
 * payment term set for the document in Settings → Defaults (older ones hold a
 * number of days), else the business's default term, else 30 days.
 */
export function getPaymentTermRules(businessId: string, userId: string, side: "sales" | "purchases"): PaymentTermRules {
  const rows = listPaymentTerms(businessId, userId);
  const toRule = (term: PaymentTerm): PaymentTermRule => ({ id: term.id, name: term.name, days: Number(term.days) || 0, isEom: Boolean(term.is_eom) });
  const { defaultPaymentTermId, defaultPaymentTermsDays: days } = getFormDefaults(businessId, userId, side === "sales" ? "sales-invoice" : "purchase-invoice");
  const chosen = rows.find((term) => term.id === defaultPaymentTermId && term.is_active);
  const business = rows.find((term) => term.is_default && term.is_active);
  return {
    terms: rows.map(toRule),
    fallback: chosen ? toRule(chosen) : !defaultPaymentTermId && days != null ? { id: null, name: `${days} days`, days, isEom: false } : business ? toRule(business) : BUILT_IN_TERM,
  };
}

/** A customer's or supplier's columns for the term chosen from the list, or a number of days. */
export function agreedTermColumns(sqlite: Database.Database, input: { paymentTermsId?: string; paymentTermsDays?: number }) {
  if (!input.paymentTermsId) return { paymentTermsId: null, paymentTermsDays: input.paymentTermsDays ?? 0 };
  const days = sqlite.prepare("SELECT days FROM payment_terms WHERE id = ?").pluck().get(input.paymentTermsId) as number | undefined;
  if (days === undefined) throw new Error("Choose a payment term from the list.");
  return { paymentTermsId: input.paymentTermsId, paymentTermsDays: days };
}

/** An imported number of days as a term of the list ("0" is "Due on receipt"), or the days themselves. */
export function termForDays(terms: readonly PaymentTerm[], days: number) {
  const term = terms.find((row) => row.is_active && !row.is_eom && row.days === days);
  return term ? { paymentTermsId: term.id } : { paymentTermsDays: days };
}
