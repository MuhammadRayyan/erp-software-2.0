"use client";

import { useRef, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { Download, FileText, Paperclip, Pencil, Trash2 } from "lucide-react";
import { FormError } from "@/components/form-error";
import { Callout } from "@/components/ui/callout";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { DialogContent, DialogRoot, DialogTitle } from "@/components/ui/dialog";
import { FormField } from "@/components/ui/form-field";
import { Input } from "@/components/ui/input";
import { toast } from "@/lib/toast";
import { formatBytes, formatDate } from "@/core/format";
import { removeDocumentAttachmentAction, renameDocumentAttachmentAction } from "./actions";
import { ATTACHMENT_LIMITS, attachmentDocument, type AttachmentDocumentType } from "./attachment-documents";
import { attachmentsUrl, NOT_ATTACHED, uploadAttachment } from "./files-to-attach";
import type { DocumentAttachment } from "./document-attachment-service";
import { saveAnswer } from "@/lib/action-result";

/**
 * A document's files (for a purchase invoice, its uploaded bill first; a
 * quote's or order's are shared by all its revisions). With
 * `canAttach` false (the Attachments feature off) only what is listed can be
 * opened, renamed or removed: a purchase invoice's uploaded bill.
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
  const { label } = attachmentDocument(documentType);
  const module = documentType === "bank_transaction" ? "expenses" : attachmentDocument(documentType).module;
  const limit = ATTACHMENT_LIMITS.perDocument;
  const router = useRouter();
  const inputRef = useRef<HTMLInputElement>(null);
  const [uploading, setUploading] = useState(false);
  const [removing, setRemoving] = useState<DocumentAttachment | null>(null);
  const [removePending, setRemovePending] = useState(false);
  const [removeError, setRemoveError] = useState("");
  const [renaming, setRenaming] = useState<DocumentAttachment | null>(null);
  const [newName, setNewName] = useState("");
  const [renamePending, setRenamePending] = useState(false);
  const [renameError, setRenameError] = useState("");
  const base = attachmentsUrl(businessId, documentType, documentId);
  const missing = (useSearchParams().get(NOT_ATTACHED) ?? "").split("/").filter((name) => name && !attachments.some((attachment) => attachment.name === name));
  const full = attachments.length >= limit;

  /** One file after another, so the limit and each refusal apply in order; stops at the first refusal. */
  async function upload(files: File[]) {
    setUploading(true);
    let attached = 0;
    try {
      for (const file of files) {
        await uploadAttachment(base, file);
        attached += 1;
      }
      toast.success(attached > 1 ? "Files attached" : "File attached");
    } catch (error) {
      const message = error instanceof Error ? error.message : "The file couldn't be attached.";
      toast.error(files.length > 1 ? `${files[attached]?.name}: ${message}` : message);
    } finally {
      setUploading(false);
      if (attached) router.refresh();
    }
  }

  async function rename(event: React.FormEvent) {
    event.preventDefault();
    if (!renaming || !newName.trim() || renamePending) return;
    setRenamePending(true);
    const result = await saveAnswer(renameDocumentAttachmentAction(businessId, documentType, documentId, renaming.id, newName));
    setRenamePending(false);
    if (result.error) {
      setRenameError(result.error);
      return;
    }
    setRenaming(null);
    toast.success("Attachment renamed");
    router.refresh();
  }

  return (
    <section aria-label="Attachments" className="rounded-lg border border-border bg-surface-raised p-4">
      <div className="flex items-center justify-between gap-3">
        <h2 className="text-sm font-semibold">Attachments</h2>
        {canAttach && (
          <>
            <input
              ref={inputRef}
              type="file"
              accept={accept}
              multiple
              className="sr-only"
              tabIndex={-1}
              aria-hidden
              onChange={(event) => {
                const files = Array.from(event.target.files ?? []);
                event.target.value = "";
                if (files.length) void upload(files);
              }}
            />
            <Button size="sm" variant="secondary" permission="edit" permissionModule={module} loading={uploading} disabled={full} onClick={() => inputRef.current?.click()}>
              <Paperclip className="size-4" /> Attach file
            </Button>
          </>
        )}
      </div>
      {canAttach && missing.length > 0 && <Callout tone="warning" role="alert" className="mt-3">{missing.join(", ")} {missing.length > 1 ? "were" : "was"} not attached. Attach {missing.length > 1 ? "them" : "it"} again.</Callout>}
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
              <Button variant="ghost" size="icon" permission="edit" permissionModule={module} aria-label={`Rename ${attachment.name}`} onClick={() => { setRenameError(""); setNewName(attachment.name); setRenaming(attachment); }}>
                <Pencil className="size-4" />
              </Button>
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
      <DialogRoot open={Boolean(renaming)} onOpenChange={(open) => { if (!open && !renamePending) setRenaming(null); }}>
        <DialogContent className="max-w-lg">
          <form onSubmit={rename}>
            <DialogTitle>Rename attachment</DialogTitle>
            <div className="mt-5">
              <FormField label="Name" htmlFor="attachment-name" required>
                <Input id="attachment-name" value={newName} maxLength={ATTACHMENT_LIMITS.nameLength} autoFocus disabled={renamePending} onChange={(event) => setNewName(event.target.value)} />
              </FormField>
            </div>
            <FormError message={renameError} />
            <div className="mt-5 flex justify-end gap-2">
              <Button type="button" press variant="ghost" disabled={renamePending} onClick={() => setRenaming(null)}>
                Cancel
              </Button>
              <Button type="submit" loading={renamePending} disabled={!newName.trim()}>
                Rename
              </Button>
            </div>
          </form>
        </DialogContent>
      </DialogRoot>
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
          const result = await saveAnswer(removeDocumentAttachmentAction(businessId, documentType, documentId, removing.id));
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
