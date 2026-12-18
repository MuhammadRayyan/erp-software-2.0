"use client";

import { useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { Download, FileText, Paperclip, Trash2 } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { toast } from "@/lib/toast";
import { formatBytes, formatDate } from "@/core/format";
import { uploadFile } from "@/lib/upload-file";
import { removeDocumentAttachmentAction } from "./actions";
import { ATTACHMENT_LIMITS, attachmentDocument, attachmentUrlType, type AttachmentDocumentType } from "./attachment-documents";
import type { DocumentAttachment } from "./document-attachment-service";

/**
 * A document's files (for a purchase invoice, its uploaded bill first). With
 * `canAttach` false (the Attachments feature off) only what is listed can be
 * opened or removed: a purchase invoice's uploaded bill.
 */
export function DocumentAttachmentsPanel({
  businessId,
  documentType,
  documentId,
  attachments,
  accept,
  canAttach = true,
}: {
  businessId: string;
  documentType: AttachmentDocumentType;
  documentId: string;
  attachments: DocumentAttachment[];
  accept: string;
  canAttach?: boolean;
}) {
  const { module, label } = attachmentDocument(documentType);
  const limit = ATTACHMENT_LIMITS.perDocument;
  const router = useRouter();
  const inputRef = useRef<HTMLInputElement>(null);
  const [uploading, setUploading] = useState(false);
  const [removing, setRemoving] = useState<DocumentAttachment | null>(null);
  const [removePending, setRemovePending] = useState(false);
  const [removeError, setRemoveError] = useState("");
  const base = `/api/businesses/${businessId}/documents/${attachmentUrlType(documentType)}/${documentId}/attachments`;
  const full = attachments.length >= limit;

  async function upload(file: File) {
    setUploading(true);
    try {
      await uploadFile(base, file, { maxBytes: ATTACHMENT_LIMITS.maxBytes, tooLarge: "Files must be 10 MB or smaller.", fallbackError: "The file couldn't be attached." });
      toast.success("File attached");
      router.refresh();
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "The file couldn't be attached.");
    } finally {
      setUploading(false);
    }
  }

  return (
    <section aria-label="Attachments" className="rounded-xl border border-border bg-surface-raised p-5">
      <div className="flex items-center justify-between gap-3">
        <h2 className="text-sm font-semibold">Attachments</h2>
        {canAttach && (
          <>
            <input
              ref={inputRef}
              type="file"
              accept={accept}
              className="sr-only"
              tabIndex={-1}
              aria-hidden
              onChange={(event) => {
                const file = event.target.files?.[0];
                event.target.value = "";
                if (file) void upload(file);
              }}
            />
            <Button size="sm" variant="secondary" permission="edit" permissionModule={module} loading={uploading} disabled={full} onClick={() => inputRef.current?.click()}>
              <Paperclip className="size-4" /> Attach file
            </Button>
          </>
        )}
      </div>
      {canAttach && full && <p className="mt-2 text-xs text-muted-foreground">Up to {limit} files. Remove one to attach another.</p>}
      {attachments.length === 0 ? (
        <p className="mt-3 text-sm text-muted-foreground">No attachments.</p>
      ) : (
        <ul className="mt-3 divide-y divide-border rounded-md border border-border">
          {attachments.map((attachment) => (
            <li key={attachment.id} className="flex items-center gap-3 px-3 py-2.5">
              <FileText className="size-4 shrink-0 text-muted-foreground" aria-hidden />
              <div className="min-w-0 flex-1">
                <a href={`${base}/${attachment.id}`} target="_blank" rel="noopener noreferrer" className="block truncate text-sm font-medium text-primary hover:underline" title={attachment.name}>
                  {attachment.name}
                </a>
                <p className="text-xs text-muted-foreground">
                  {formatBytes(attachment.sizeBytes)} · {formatDate(attachment.createdAt)}
                </p>
              </div>
              {attachment.kind === "bill" && <Badge tone="neutral">Uploaded bill</Badge>}
              <Button variant="ghost" size="icon" asChild aria-label={`Download ${attachment.name}`}>
                <a href={`${base}/${attachment.id}?download=1`}><Download className="size-4" /></a>
              </Button>
              <Button variant="ghost" size="icon" permission="edit" permissionModule={module} aria-label={`Remove ${attachment.name}`} onClick={() => { setRemoveError(""); setRemoving(attachment); }}>
                <Trash2 className="size-4" />
              </Button>
            </li>
          ))}
        </ul>
      )}
      <ConfirmDialog
        open={Boolean(removing)}
        onOpenChange={(open) => { if (!open) setRemoving(null); }}
        title={`Remove ${removing?.name ?? "this file"}?`}
        description={removing?.kind === "bill" ? `The uploaded bill is deleted. The ${label} stays as it is.` : "The file is deleted."}
        confirmLabel="Remove"
        pending={removePending}
        error={removeError}
        onConfirm={async () => {
          if (!removing) return;
          setRemovePending(true);
          const result = await removeDocumentAttachmentAction(businessId, documentType, documentId, removing.id);
          setRemovePending(false);
          if (result.error) {
            setRemoveError(result.error);
            return;
          }
          setRemoving(null);
          toast.success("Attachment removed");
          router.refresh();
        }}
      />
    </section>
  );
}

/**
 * The purchase invoice page's panel until that page uses `attachmentsTab`;
 * delete it then.
 */
export function AttachmentsPanel({ businessId, invoiceId, attachments, accept }: { businessId: string; invoiceId: string; attachments: DocumentAttachment[]; accept: string; limit?: number }) {
  return <DocumentAttachmentsPanel businessId={businessId} documentType="purchase_invoice" documentId={invoiceId} attachments={attachments} accept={accept} />;
}
