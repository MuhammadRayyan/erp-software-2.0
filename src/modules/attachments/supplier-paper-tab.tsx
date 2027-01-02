import "server-only";

import { ScanLine } from "lucide-react";
import type { DocumentViewTab } from "@/modules/document-templates/components/document-view-layout";
import { hasActionPermission } from "@/core/permissions/permissions";
import { attachmentDocument, type AttachmentDocumentType } from "./attachment-documents";
import { listDocumentAttachments } from "./document-attachment-service";

const PICTURES = ["image/png", "image/jpeg", "image/webp", "image/gif"];

/** The first tab of a paper a supplier wrote: the attached file itself, the uploaded bill before any other. Undefined without one a browser can show. */
export function supplierPaperTab(businessId: string, userId: string, documentType: AttachmentDocumentType, documentId: string): DocumentViewTab | undefined {
  if (!hasActionPermission(businessId, userId, attachmentDocument(documentType).module, "view")) return undefined;
  const files = listDocumentAttachments(businessId, userId, documentType, documentId).filter((file) => file.mimeType === "application/pdf" || PICTURES.includes(file.mimeType));
  const paper = files.find((file) => file.kind === "bill") ?? files[0];
  if (!paper) return undefined;
  const src = `/api/businesses/${businessId}/documents/${documentType}/${documentId}/attachments/${paper.id}`;
  return {
    value: "paper",
    label: "Supplier's paper",
    icon: <ScanLine className="size-3.5" />,
    content: paper.mimeType === "application/pdf" ? (
      <iframe src={`${src}#view=FitH`} title={paper.name} className="h-[80vh] w-full rounded-2xl border border-border bg-surface-muted" />
    ) : (
      // eslint-disable-next-line @next/next/no-img-element -- an attached file served by our own route
      <img src={src} alt={paper.name} className="mx-auto max-w-full rounded-2xl border border-border bg-surface-muted" />
    ),
  };
}
