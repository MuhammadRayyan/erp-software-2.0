import "server-only";

import { Paperclip } from "lucide-react";
import { hasActionPermission, type BusinessAccess } from "@/core/permissions/permissions";
import type { DocumentViewTab } from "@/modules/document-templates/components/document-view-layout";
import { attachmentDocument, type AttachmentDocumentType } from "./attachment-documents";
import { DocumentAttachmentsPanel } from "./attachments-panel";
import { ATTACHMENT_ACCEPT, attachmentScope, listDocumentAttachments } from "./document-attachment-service";

/**
 * The Attachments tab of a document page, for `extraTabs`:
 * `extraTabs={[...attachmentsTab(businessId, user.id, access, "sales_quote", quoteId)]}`.
 *
 * Empty when the person can't view the document's module, or when the account
 * has the Attachments feature off (then a purchase invoice still shows its
 * uploaded bill, without Attach file).
 */
export function attachmentsTab(
  businessId: string,
  userId: string,
  access: Pick<BusinessAccess, "features">,
  documentType: AttachmentDocumentType,
  documentId: string,
): DocumentViewTab[] {
  const target = attachmentDocument(documentType);
  if (!hasActionPermission(businessId, userId, attachmentScope(businessId, userId, documentType, documentId), "view")) return [];
  const enabled = access.features[target.feature];
  const attachments = listDocumentAttachments(businessId, userId, documentType, documentId);
  if (!enabled && attachments.length === 0) return [];
  return [{
    value: "attachments",
    label: attachments.length ? `Attachments (${attachments.length})` : "Attachments",
    icon: <Paperclip className="size-3.5" />,
    content: (
      <DocumentAttachmentsPanel
        businessId={businessId}
        documentType={documentType}
        documentId={documentId}
        attachments={attachments}
        accept={ATTACHMENT_ACCEPT}
        canAttach={enabled}
      />
    ),
  }];
}
