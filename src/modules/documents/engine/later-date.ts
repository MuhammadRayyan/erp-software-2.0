import "server-only";

import { getBusinessDb } from "@/core/db/business";

/**
 * The due date and "Valid until" don't lie before the document's own date.
 * Asked where a person saves a form, so that an import or a copy never fails on
 * it, and an old document that has it so can still get other words.
 */
const DATES = {
  sales_invoices: { date: "invoice_date", later: "due_date", dateField: "invoiceDate", field: "dueDate", text: "The due date is before the invoice date." },
  purchase_invoices: { date: "COALESCE(supplier_invoice_date, invoice_date)", later: "due_date", dateField: "invoiceDate", field: "dueDate", text: "The due date is before the invoice date." },
  sales_quotes: { date: "quote_date", later: "expiry_date", dateField: "date", field: "expectedDate", text: "Valid until is before the quote date." },
  purchase_quotes: { date: "quote_date", later: "expiry_date", dateField: "date", field: "expiryDate", text: "Valid until is before the quote date." },
  sales_proformas: { date: "proforma_date", later: "expiry_date", dateField: "date", field: "expectedDate", text: "Valid until is before the pro forma date." },
  purchase_proformas: { date: "proforma_date", later: "expiry_date", dateField: "date", field: "expectedDate", text: "Valid until is before the pro forma date." },
} as const;

/** The refusal for the field, or null. `id`: the document being edited; its own dates may stay as they are. */
export function laterDateRefusal(businessId: string, userId: string, table: keyof typeof DATES, id: string | null, data: object): { fieldErrors: Record<string, string[]> } | null {
  const { date, later, dateField, field, text } = DATES[table];
  const { [dateField]: own, [field]: second } = data as Record<string, string | undefined>;
  if (!own || !second || second >= own) return null;
  if (id) {
    const stored = getBusinessDb(businessId, userId).sqlite.prepare(`SELECT ${date} AS own, ${later} AS second FROM ${table} WHERE id = ?`).get(id) as { own: string; second: string | null } | undefined;
    if (stored?.own === own && stored.second === second) return null;
  }
  return { fieldErrors: { [field]: [text] } };
}
