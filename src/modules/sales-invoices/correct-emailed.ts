import "server-only";

import { getBusinessDb } from "@/core/db/business";
import { assertMutationPermission } from "@/core/permissions/mutation-permissions";
import type { EditQuestion } from "@/modules/documents/edit-question";
import { cancelOrCorrectInvoice, getCancelPlan } from "@/modules/documents/engine/cancel-or-correct";
import { formatMinor, getCreditState } from "@/modules/settlement/credit-sources";
import { assertUnchanged } from "@/modules/shared/record-version";
import type { InvoiceInput } from "./invoice-input";
import { updateInvoice } from "./invoice-service";

/**
 * An edit of an invoice the customer has by email, corrected the way the VAT
 * law asks for (articles 61 and 62): a credit note cancels it, and what was
 * typed stands in its corrected draft copy. The same as "The invoice was
 * wrong" under Refund or cancel, with the correction already made.
 */

/**
 * Whether that way is open here, for the question. It leaves the money on the
 * credit note, with the customer the note is for, so where it is open, whether
 * a receipt moves is asked only after "Just change it" (the save asks again).
 */
export function withCreditNote(businessId: string, userId: string, invoiceId: string, question: EditQuestion): EditQuestion {
  if (!question.emailed) return question;
  const plan = getCancelPlan(businessId, userId, "sales", invoiceId);
  const outcome = plan.outcomes.find((entry) => entry.choice === "copy" && entry.way === "note");
  const noNote = outcome ? outcome.blocked : plan.outcomes.find((entry) => entry.blocked)?.blocked ?? "A credit note can't correct it here.";
  return noNote ? { ...question, emailed: { ...question.emailed, noNote } } : { ...question, move: null };
}

export function correctWithCreditNote(businessId: string, userId: string, invoiceId: string, typed: InvoiceInput, customFieldValues?: Record<string, string>): { copyId: string; noteNumber: string; /** The invoice is for another customer now: what was paid is unused with the first one. */ stays: string | null } {
  assertMutationPermission(businessId, userId, "sales", "post");
  const { sqlite } = getBusinessDb(businessId, userId);
  return sqlite.transaction(() => {
    assertUnchanged(sqlite, "sales_invoices", invoiceId, typed.version, "invoice");
    const { noteId, copyId } = cancelOrCorrectInvoice(businessId, userId, "sales", invoiceId, { choice: "copy", way: "note", reason: "Invoice corrected" });
    const before = sqlite.prepare("SELECT invoice_date AS invoiceDate, due_date AS dueDate, customer_id AS customerId FROM sales_invoices WHERE id = ?").get(invoiceId) as { invoiceDate: string; dueDate: string; customerId: string };
    const copy = sqlite.prepare(`SELECT invoice_date AS invoiceDate, due_date AS dueDate, exchange_rate_to_base AS exchangeRateToBase, exchange_rate_date AS exchangeRateDate, exchange_rate_source AS exchangeRateSource
      FROM sales_invoices WHERE id = ?`).get(copyId) as Pick<InvoiceInput, "invoiceDate" | "dueDate" | "exchangeRateToBase" | "exchangeRateDate" | "exchangeRateSource">;
    // The copy is a new invoice of today, unless another date was typed.
    const dates = typed.invoiceDate === before.invoiceDate ? { ...copy, ...(typed.dueDate !== before.dueDate && typed.dueDate >= copy.invoiceDate ? { dueDate: typed.dueDate } : {}) } : {};
    updateInvoice(businessId, userId, copyId!, { ...typed, ...dates, taxDate: "", version: undefined, known: undefined }, "draft", customFieldValues);
    const note = getCreditState(sqlite, "customer", "note", noteId!)!;
    const stays = typed.customerId !== before.customerId && note.unallocatedMinor > 0
      ? `${formatMinor(sqlite, note.unallocatedMinor, note.currencyCode)} is unused with ${sqlite.prepare("SELECT name FROM customers WHERE id = ?").pluck().get(before.customerId)} now` : null;
    return { copyId: copyId!, noteNumber: note.number, stays };
  }).immediate();
}
