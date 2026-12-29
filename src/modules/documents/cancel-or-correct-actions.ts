"use server";

import { z } from "zod";
import { getBusinessDb } from "@/core/db/business";
import { requirePermission } from "@/core/permissions/require-module";
import { APPROVALS_AND_OVERVIEW, actionErrorMessage, businessPath, revalidateBusinessDocument } from "@/modules/documents/engine/document-action-helpers";
import { cancelOrCorrectInvoice, getCancelPlan, type CancelPlan, type InvoiceSide } from "@/modules/documents/engine/cancel-or-correct";

const PAGES = {
  sales: { invoices: "sales/invoices", notes: "sales/credit-notes", related: ["sales/credit-notes", "sales/orders", "sales/quotes", "sales/delivery-notes"], voided: "Invoice voided", noteTable: "sales_credit_notes", noteNumber: "credit_note_number" },
  purchases: { invoices: "purchases/invoices", notes: "purchases/debit-notes", related: ["purchases/debit-notes", "purchases/orders", "purchases/payments", "purchases/goods-receipts"], voided: "Purchase invoice voided", noteTable: "debit_notes", noteNumber: "debit_note_number" },
} as const;
const sideSchema = z.enum(["sales", "purchases"]);
const inputSchema = z.object({
  choice: z.enum(["cancel", "copy"]),
  way: z.enum(["void", "note", "none"]),
  reason: z.string().trim().max(300, "Use at most 300 characters for the reason.").default(""),
});

/** What the "Cancel or correct" dialog can offer for this invoice. */
export async function getCancelPlanAction(businessId: string, side: InvoiceSide, invoiceId: string): Promise<{ plan?: CancelPlan; error?: string }> {
  try {
    sideSchema.parse(side);
    const { user } = await requirePermission(businessId, side, "view");
    return { plan: getCancelPlan(businessId, user.id, side, invoiceId) };
  } catch (error) {
    return { error: actionErrorMessage(error, "This could not be checked. Try again.") };
  }
}

/** Does it. `href`: the page to go to (the corrected copy, or the credit or debit note); none after a void. */
export async function cancelOrCorrectInvoiceAction(businessId: string, side: InvoiceSide, invoiceId: string, input: unknown): Promise<{ done?: string; href?: string; error?: string }> {
  try {
    sideSchema.parse(side);
    const parsed = inputSchema.safeParse(input);
    if (!parsed.success) return { error: parsed.error.issues[0]?.message ?? "Check the fields and try again." };
    const { choice, way } = parsed.data;
    const { user } = await requirePermission(businessId, side, choice === "copy" ? "create" : way === "void" ? "delete" : "post");
    const { copyId, noteId } = cancelOrCorrectInvoice(businessId, user.id, side, invoiceId, parsed.data);
    const pages = PAGES[side];
    revalidateBusinessDocument(businessId, pages.invoices, [invoiceId, copyId], [...pages.related, ...APPROVALS_AND_OVERVIEW]);
    const note = noteId && (getBusinessDb(businessId, user.id).sqlite.prepare(`SELECT ${pages.noteNumber} AS number FROM ${pages.noteTable} WHERE id = ?`).get(noteId) as { number: string }).number;
    if (copyId) return { done: `${note ? `${note} issued. ` : way === "void" ? `${pages.voided}. ` : ""}Correct the copy and post it.`, href: `${businessPath(businessId, pages.invoices)}/${copyId}/edit` };
    return noteId ? { done: `${note} issued`, href: `${businessPath(businessId, pages.notes)}/${noteId}` } : { done: pages.voided };
  } catch (error) {
    return { error: actionErrorMessage(error, "The invoice could not be cancelled.") };
  }
}
