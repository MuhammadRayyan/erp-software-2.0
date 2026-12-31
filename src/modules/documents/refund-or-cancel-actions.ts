"use server";

import { z } from "zod";
import { getBusinessDb } from "@/core/db/business";
import { requirePermission } from "@/core/permissions/require-module";
import { errorLinks, type DocumentLink } from "@/lib/document-links";
import { APPROVALS_AND_OVERVIEW, actionErrorMessage, businessPath, revalidateBusinessDocument } from "@/modules/documents/engine/document-action-helpers";
import type { InvoiceSide } from "@/modules/documents/engine/cancel-or-correct";
import { getRefundOrCancelPlan, refundOrCancelInvoice, type RefundOrCancelPlan } from "@/modules/documents/engine/refund-or-cancel";

const PAGES = {
  sales: { invoices: "sales/invoices", related: ["sales/credit-notes", "sales/orders", "sales/quotes", "sales/delivery-notes", "purchases/payments", { layout: "sales" }, { layout: "customers" }, { layout: "banking" }], voided: "Invoice cancelled", noteTable: "sales_credit_notes", noteNumber: "credit_note_number", moved: "refunded" },
  purchases: { invoices: "purchases/invoices", related: ["purchases/debit-notes", "purchases/orders", "purchases/payments", "purchases/goods-receipts", "sales/receipts", { layout: "purchases" }, { layout: "suppliers" }, { layout: "banking" }], voided: "Purchase invoice cancelled", noteTable: "debit_notes", noteNumber: "debit_note_number", moved: "received back" },
} as const;
const sideSchema = z.enum(["sales", "purchases"]);
const typed = z.array(z.string().trim().max(40)).max(200);
const minor = z.number().int().min(0).max(Number.MAX_SAFE_INTEGER);
const inputSchema = z.object({
  answer: z.enum(["cancelled", "goods", "price", "wrong"]),
  way: z.enum(["void", "note", "none"]),
  quantities: typed,
  amounts: typed,
  startKey: z.string().max(40),
  reason: z.string().trim().max(300, "Use at most 300 characters for the reason."),
  reference: z.string().trim().max(100, "Use at most 100 characters for the number."),
  noteMinor: minor,
  freedMinor: minor,
  day: z.iso.date("Enter a valid date.").optional(),
  money: z.discriminatedUnion("to", [
    z.object({ to: z.literal("keep") }),
    z.object({ to: z.literal("use"), documentId: z.string().min(1, "Choose an invoice.") }),
    z.object({ to: z.literal("refund"), date: z.iso.date("Enter a valid date."), bankAccountId: z.string().min(1, "Choose a bank or cash account.") }),
  ]),
});

/** What the window "Refund or cancel" can offer for this invoice. */
export async function getRefundOrCancelPlanAction(businessId: string, side: InvoiceSide, invoiceId: string): Promise<{ plan?: RefundOrCancelPlan; error?: string }> {
  try {
    sideSchema.parse(side);
    const { user } = await requirePermission(businessId, side, "view");
    return { plan: getRefundOrCancelPlan(businessId, user.id, side, invoiceId) };
  } catch (error) {
    return { error: actionErrorMessage(error, "This could not be checked. Try again.") };
  }
}

/** Does it. `href`: the corrected copy; without one the person stays where he is. */
export async function refundOrCancelInvoiceAction(businessId: string, side: InvoiceSide, invoiceId: string, input: unknown): Promise<{ done?: string; href?: string; error?: string; links?: DocumentLink[] }> {
  try {
    sideSchema.parse(side);
    const parsed = inputSchema.safeParse(input);
    if (!parsed.success) return { error: parsed.error.issues[0]?.message ?? "Check the fields and try again." };
    const { answer, way } = parsed.data;
    const { user } = await requirePermission(businessId, side, answer === "wrong" ? "create" : answer === "cancelled" && way === "void" ? "delete" : "post");
    const { copyId, noteId, refund, used } = refundOrCancelInvoice(businessId, user.id, side, invoiceId, parsed.data);
    const pages = PAGES[side];
    revalidateBusinessDocument(businessId, pages.invoices, [invoiceId, copyId], [...pages.related, ...APPROVALS_AND_OVERVIEW]);
    const note = noteId && (getBusinessDb(businessId, user.id).sqlite.prepare(`SELECT ${pages.noteNumber} AS number FROM ${pages.noteTable} WHERE id = ?`).get(noteId) as { number: string }).number;
    const first = note ? `${note} issued` : way === "void" ? pages.voided : "";
    if (copyId) return { done: `${first && `${first}. `}Correct the copy and post it.`, href: `${businessPath(businessId, pages.invoices)}/${copyId}/edit` };
    // One stays on the invoice, now marked as cancelled, with the note as a link.
    if (refund) return { done: refund.documentStatus === "posted" ? `${first}, ${refund.amountText} ${pages.moved} (${refund.number})` : `${first}. Refund submitted for approval` };
    return { done: used ? `${first}, ${used.amountText} used on ${used.number}` : first };
  } catch (error) {
    return { error: actionErrorMessage(error, "This could not be saved."), links: errorLinks(error) };
  }
}
