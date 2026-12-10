"use server";

import { revalidatePath } from "next/cache";
import { requirePermission } from "@/core/permissions/require-module";
import { actionErrorMessage } from "@/lib/action-result";
import { removePurchaseInvoiceAttachment } from "./document-attachment-service";

export async function removePurchaseInvoiceAttachmentAction(businessId: string, invoiceId: string, attachmentId: string): Promise<{ error?: string }> {
  try {
    const { user } = await requirePermission(businessId, "purchases", "edit");
    removePurchaseInvoiceAttachment(businessId, user.id, invoiceId, attachmentId);
  } catch (error) {
    return { error: actionErrorMessage(error, "The attachment couldn't be removed.") };
  }
  revalidatePath(`/b/${businessId}/purchases/invoices/${invoiceId}`);
  return {};
}
