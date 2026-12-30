import { assertMutationPermission } from "@/core/permissions/mutation-permissions";
import { randomUUID } from "node:crypto";
import type Database from "better-sqlite3";
import { eq } from "drizzle-orm";
import { getBusinessDb } from "@/core/db/business";
import { formDefaults } from "@/core/db/business-schema";
import { recordActivity } from "@/modules/activity-log/activity-log-service";
import { whatChanged } from "@/modules/activity-log/what-changed";

/**
 * The shape of stored form defaults. All fields optional — a form falls
 * back to its own built-in defaults when a field isn't configured.
 */
export type FormDefaultValues = {
  /** Whether line amounts entered by the user include tax (VAT-inclusive pricing). */
  amountsIncludeTax?: boolean;
  /** Default payment term (Settings → Payment terms) for new invoices. */
  defaultPaymentTermId?: string;
  /** Older setting: payment terms as a number of days. Used when no payment term is chosen. */
  defaultPaymentTermsDays?: number;
  /** Default tax code id applied to new lines. */
  defaultTaxCodeId?: string;
  /** Default sales/expense account id applied to new lines (sales docs). */
  defaultSalesAccountId?: string;
  /** Default expense account id applied to new lines (purchase docs). */
  defaultExpenseAccountId?: string;
  /** Default notes text pre-filled on new documents. */
  defaultNotes?: string;
  /** Default terms text pre-filled on new documents. */
  defaultTerms?: string;
};

export const FORM_LABELS: Record<FormType, string> = {
  "sales-quote": "Sales quote", "sales-order": "Sales order", "sales-invoice": "Sales invoice", "sales-credit-note": "Credit note",
  "purchase-quote": "Purchase quote", "purchase-order": "Purchase order", "purchase-invoice": "Purchase invoice", "debit-note": "Debit note",
  "delivery-note": "Delivery note", "goods-receipt": "Goods receipt", "stock-adjustment": "Stock adjustment",
};

export const FORM_TYPES = [
  "sales-quote",
  "sales-order",
  "sales-invoice",
  "sales-credit-note",
  "purchase-quote",
  "purchase-order",
  "purchase-invoice",
  "debit-note",
  "delivery-note",
  "goods-receipt",
  "stock-adjustment",
] as const;

export type FormType = (typeof FORM_TYPES)[number];

export function isFormType(value: string): value is FormType {
  return (FORM_TYPES as readonly string[]).includes(value);
}

/** Used for any value a business has not set: new documents are VAT-inclusive. */
const BUILT_IN_FORM_DEFAULTS: FormDefaultValues = { amountsIncludeTax: true };

/** Get form defaults for a document type, or empty object if not configured. */
export function getFormDefaults(businessId: string, userId: string, formType: string): FormDefaultValues {
  const { db } = getBusinessDb(businessId, userId);
  const row = db.select().from(formDefaults).where(eq(formDefaults.formType, formType)).get();
  if (!row) return { ...BUILT_IN_FORM_DEFAULTS };
  try {
    return { ...BUILT_IN_FORM_DEFAULTS, ...(JSON.parse(row.payloadJson) as FormDefaultValues) };
  } catch {
    return { ...BUILT_IN_FORM_DEFAULTS };
  }
}

export function storeFormDefaults(sqlite: Database.Database, formType: FormType, values: FormDefaultValues) {
  sqlite.prepare(`INSERT INTO form_defaults (id, form_type, payload_json, updated_at) VALUES (?, ?, ?, ?)
    ON CONFLICT(form_type) DO UPDATE SET payload_json = excluded.payload_json, updated_at = excluded.updated_at`)
    .run(randomUUID(), formType, JSON.stringify(values), new Date().toISOString());
}

/** What is different, for the activity log; empty when nothing is. */
export function whatChangedInDefaults(sqlite: Database.Database, before: FormDefaultValues, after: FormDefaultValues) {
  const nameIn = (table: "payment_terms" | "tax_codes" | "accounts", id?: string) => (id ? ((sqlite.prepare(`SELECT name FROM ${table} WHERE id = ?`).pluck().get(id) as string | undefined) ?? "deleted") : "business default");
  return whatChanged([
    { label: "Prices include VAT", from: before.amountsIncludeTax, to: after.amountsIncludeTax },
    { label: "Payment term", from: nameIn("payment_terms", before.defaultPaymentTermId), to: nameIn("payment_terms", after.defaultPaymentTermId) },
    { label: "Days to pay", from: before.defaultPaymentTermsDays, to: after.defaultPaymentTermsDays },
    { label: "Tax code", from: nameIn("tax_codes", before.defaultTaxCodeId), to: nameIn("tax_codes", after.defaultTaxCodeId) },
    { label: "Income account", from: nameIn("accounts", before.defaultSalesAccountId), to: nameIn("accounts", after.defaultSalesAccountId) },
    { label: "Expense account", from: nameIn("accounts", before.defaultExpenseAccountId), to: nameIn("accounts", after.defaultExpenseAccountId) },
    { label: "Notes", from: before.defaultNotes, to: after.defaultNotes },
    { label: "Terms", from: before.defaultTerms, to: after.defaultTerms },
  ]);
}

/** Save (upsert) form defaults for a document type. */
export function saveFormDefaults(
  businessId: string,
  userId: string,
  formType: string,
  values: FormDefaultValues,
): void {
  assertMutationPermission(businessId, userId, "settings", "edit");
  const { sqlite } = getBusinessDb(businessId, userId);
  const payloadJson = JSON.stringify(values);
  if (!isFormType(formType)) throw new Error("Unsupported form type.");
  if (!values || typeof values !== "object" || Array.isArray(values) || payloadJson.length > 16_384) throw new Error("Form defaults must be an object smaller than 16 KB.");
  const before = getFormDefaults(businessId, userId, formType);
  storeFormDefaults(sqlite, formType, values);
  const after = { ...BUILT_IN_FORM_DEFAULTS, ...values };
  recordActivity(businessId, {
    userId, action: "settings_changed", entityType: "settings", entityId: `form-defaults-${formType}`,
    summary: `Defaults of a new ${FORM_LABELS[formType].toLowerCase()}: ${whatChangedInDefaults(sqlite, before, after) || "nothing changed"}`,
    details: { area: "form-defaults", formType, before, after }, sqlite,
  });
}
