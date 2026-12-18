"use server";

import { requirePermission } from "@/core/permissions/require-module";
import { actionErrorMessage } from "@/lib/action-result";
import { attachmentDocument, isAttachmentDocumentType } from "./attachment-documents";
import { removeDocumentAttachment } from "./document-attachment-service";

/** Removes a file from a document; the panel refreshes the page itself. */
export async function removeDocumentAttachmentAction(businessId: string, documentType: string, documentId: string, attachmentId: string): Promise<{ error?: string }> {
  if (!isAttachmentDocumentType(documentType)) return { error: "Attachment not found." };
  try {
    const { user } = await requirePermission(businessId, attachmentDocument(documentType).module, "edit");
    removeDocumentAttachment(businessId, user.id, documentType, documentId, attachmentId);
  } catch (error) {
    return { error: actionErrorMessage(error, "The attachment couldn't be removed.") };
  }
  return {};
}
