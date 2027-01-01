"use server";

import { z } from "zod";
import { getBusinessDb } from "@/core/db/business";
import { requirePermission } from "@/core/permissions/require-module";
import { errorLinks, type DocumentLink } from "@/lib/document-links";
import { APPROVALS_AND_OVERVIEW, actionErrorMessage, businessPath, revalidateBusinessDocument } from "@/modules/documents/engine/document-action-helpers";
import { cancelOrCorrectInvoice, getCancelPlan, type CancelPlan, type InvoiceSide } from "@/modules/documents/engine/cancel-or-correct";
import { formatMinor, getCreditState } from "@/modules/settlement/credit-sources";

const PAGES = {
  sales: { invoices: "sales/invoices", notes: "sales/credit-notes", party: "customer", related: ["sales/credit-notes", "sales/orders", "sales/quotes", "sales/delivery-notes", "purchases/payments", { layout: "sales" }, { layout: "customers" }, { layout: "banking" }], voided: "Invoice cancelled" },
  purchases: { invoices: "purchases/invoices", notes: "purchases/debit-notes", party: "supplier", related: ["purchases/debit-notes", "purchases/orders", "purchases/payments", "purchases/goods-receipts", "sales/receipts", { layout: "purchases" }, { layout: "suppliers" }, { layout: "banking" }], voided: "Purchase invoice cancelled" },
} as const;
const sideSchema = z.enum(["sales", "purchases"]);
const inputSchema = z.object({
  choice: z.enum(["cancel", "copy"]),
  way: z.enum(["void", "note", "none"]),
  reason: z.string().trim().max(300, "Use at most 300 characters for the reason."),
  reference: z.string().trim().max(100, "Use at most 100 characters for the number."),
  day: z.iso.date("Enter a valid date.").optional(),
});

/** What the window "Cancel" can offer for this invoice. */
export async function getCancelPlanAction(businessId: string, side: InvoiceSide, invoiceId: string): Promise<{ plan?: CancelPlan; error?: string }> {
  try {
    sideSchema.parse(side);
    const { user } = await requirePermission(businessId, side, "view");
    return { plan: getCancelPlan(businessId, user.id, side, invoiceId) };
  } catch (error) {
    return { error: actionErrorMessage(error, "This could not be checked. Try again.") };
  }
}

/** Does it. `href`: the corrected copy, or the note when money is unused on it: there it is used or refunded. */
export async function cancelInvoiceAction(businessId: string, side: InvoiceSide, invoiceId: string, input: unknown): Promise<{ done?: string; href?: string; error?: string; links?: DocumentLink[] }> {
  try {
    sideSchema.parse(side);
    const parsed = inputSchema.safeParse(input);
    if (!parsed.success) return { error: parsed.error.issues[0]?.message ?? "Check the fields and try again." };
    const { choice, way } = parsed.data;
    const { user } = await requirePermission(businessId, side, choice === "copy" ? "create" : way === "void" ? "delete" : "post");
    const { copyId, noteId, freed } = cancelOrCorrectInvoice(businessId, user.id, side, invoiceId, parsed.data);
    const pages = PAGES[side];
    revalidateBusinessDocument(businessId, pages.invoices, [invoiceId, copyId], [...pages.related, ...APPROVALS_AND_OVERVIEW]);
    const { sqlite } = getBusinessDb(businessId, user.id);
    const note = noteId ? getCreditState(sqlite, pages.party, "note", noteId) : undefined;
    const first = note ? `${note.number} issued` : way === "void" ? pages.voided : "";
    if (copyId) return { done: `${first && `${first}. `}Correct the copy and post it.`, href: `${businessPath(businessId, pages.invoices)}/${copyId}/edit` };
    if (note && note.unallocatedMinor > 0) return { done: `${first}. ${formatMinor(sqlite, note.unallocatedMinor, note.currencyCode)} is unused: use or refund it here`, href: `${businessPath(businessId, pages.notes)}/${noteId}` };
    return { done: freed.some((row) => row.amountMinor > 0) ? `${first}. What was paid stays unused` : first };
  } catch (error) {
    return { error: actionErrorMessage(error, "This could not be saved."), links: errorLinks(error) };
  }
}
