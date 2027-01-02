"use server";

import { requirePermission } from "@/core/permissions/require-module";
import { actionErrorMessage } from "@/lib/action-result";
import { noteFormStart, type NoteFormStart } from "./note-start-service";

/** The lines, VAT setting, discount, project and reference of the invoice chosen on a credit or debit note, less what earlier notes took. */
export async function startNoteFromInvoiceAction(businessId: string, side: "sales" | "purchases", invoiceId: string): Promise<{ start?: NoteFormStart; error?: string }> {
  try {
    if (side !== "sales" && side !== "purchases") throw new Error("Choose an invoice.");
    const { user } = await requirePermission(businessId, side, "view");
    return { start: noteFormStart(businessId, user.id, side, String(invoiceId)) ?? undefined };
  } catch (error) {
    return { error: actionErrorMessage(error, "The lines of this invoice could not be read. Choose it again.") };
  }
}
