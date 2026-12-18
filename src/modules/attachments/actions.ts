"use server";

import { requirePermission } from "@/core/permissions/require-module";
import { actionErrorMessage } from "@/lib/action-result";
import { attachmentDocument, isAttachmentDocumentType } from "./attachment-documents";
import { removeDocumentAttachment, renameDocumentAttachment } from "./document-attachment-service";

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

/** Renames a file of a document (the name only); the panel refreshes the page itself. */
export async function renameDocumentAttachmentAction(businessId: string, documentType: string, documentId: string, attachmentId: string, name: string): Promise<{ error?: string }> {
  if (!isAttachmentDocumentType(documentType)) return { error: "Attachment not found." };
  try {
    const { user } = await requirePermission(businessId, attachmentDocument(documentType).module, "edit");
    renameDocumentAttachment(businessId, user.id, documentType, documentId, attachmentId, typeof name === "string" ? name : "");
  } catch (error) {
    return { error: actionErrorMessage(error, "The attachment couldn't be renamed.") };
  }
  return {};
}
