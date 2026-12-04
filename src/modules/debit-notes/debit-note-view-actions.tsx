"use client";
import { useState } from "react";
import Link from "@/components/ui/link";
import { BookOpenText } from "lucide-react";
import { useRouter } from "next/navigation";
import { toast } from "@/lib/toast";
import { DropdownMenuItem } from "@/components/ui/dropdown-menu";
import { deleteDebitNoteAction, duplicateDebitNoteAction, voidDebitNoteAction, postDraftDebitNoteAction } from "./actions";
import type { DebitNoteStatus } from "./debit-note-service";
import { DocumentViewActions } from "@/components/document-view-actions";
import { PostDocumentButton } from "@/components/documents/post-document-button";
import { DocumentEmailDialog, type DocumentEmailDefaults } from "@/modules/email/email-compose-dialog";
import { useActionPermission } from "@/components/permissions-provider";

export function DebitNoteViewActions({
  businessId,
  noteId,
  debitNoteNumber,
  documentStatus,
  journalEntryId,
  emailDefaults,
}: {
  businessId: string;
  noteId: string;
  debitNoteNumber: string;
  documentStatus: DebitNoteStatus;
  journalEntryId: string | null;
  emailDefaults?: DocumentEmailDefaults;
}) {
  const router = useRouter();
  const canViewAccounting = useActionPermission("view", "accounting");
  const [emailOpen, setEmailOpen] = useState(false);

  return (
    <>
      <DocumentViewActions
        extraPrimaryActions={documentStatus === "draft" ? <PostDocumentButton label="Post Debit Note" success="Debit note posted." action={() => postDraftDebitNoteAction(businessId, noteId)} /> : undefined}
        documentNumber={debitNoteNumber}
        documentType="Debit Note"
        editHref={documentStatus !== "void" ? `/b/${businessId}/purchases/debit-notes/${noteId}/edit` : undefined}
        pdfHref={`/api/businesses/${businessId}/documents/debit-note/${noteId}/pdf`}
        onEmail={emailDefaults ? () => { setEmailOpen(true); } : undefined}
        onDuplicate={async () => {
          const result = await duplicateDebitNoteAction(businessId, noteId);
          if (result?.error) throw new Error(result.error);
        }}
        onVoid={documentStatus === "posted" ? {
          label: "Void",
          description: "This retains the debit note and creates a balanced reversing journal entry.",
          action: async () => {
            const result = await voidDebitNoteAction(businessId, noteId);
            if (result.error) throw new Error(result.error);
            toast.success("Debit note voided.");
            router.refresh();
          }
        } : undefined}
        onDelete={documentStatus === "draft" ? {
          label: "Delete draft",
          description: "This permanently removes the draft.",
          action: async () => {
            const result = await deleteDebitNoteAction(businessId, noteId);
            if (result.error) throw new Error(result.error);
            toast.success("Draft debit note deleted.");
            router.push(`/b/${businessId}/purchases/debit-notes`);
          }
        } : undefined}
        extraActions={
          journalEntryId && canViewAccounting ? (
            <DropdownMenuItem permission="view" permissionModule="accounting" asChild>
              <Link href={`/b/${businessId}/accounting/journal/${journalEntryId}`}><BookOpenText className="size-4" /> View Journal Entry</Link>
            </DropdownMenuItem>
          ) : undefined
        }
      />
      {emailDefaults && (
        <DocumentEmailDialog
          open={emailOpen}
          onOpenChange={setEmailOpen}
          businessId={businessId}
          documentId={noteId}
          documentType="debit-note"
          documentNumber={debitNoteNumber}
          defaults={emailDefaults}
          pdfAvailable
        />
      )}
    </>
  );
}
