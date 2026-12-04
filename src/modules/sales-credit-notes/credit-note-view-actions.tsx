"use client";

import Link from "@/components/ui/link";
import { BookOpenText } from "lucide-react";
import { useRouter } from "next/navigation";
import { toast } from "@/lib/toast";
import { DropdownMenuItem } from "@/components/ui/dropdown-menu";
import { deleteCreditNoteAction, duplicateCreditNoteAction, voidCreditNoteAction, postDraftCreditNoteAction } from "./actions";
import type { CreditNoteStatus } from "./credit-note-service";
import { DocumentViewActions } from "@/components/document-view-actions";
import { PostDocumentButton } from "@/components/documents/post-document-button";
import { DocumentEmailDialog, type DocumentEmailDefaults } from "@/modules/email/email-compose-dialog";
import { useActionPermission } from "@/components/permissions-provider";
import { useState } from "react";

export function CreditNoteViewActions({
  businessId,
  noteId,
  creditNoteNumber,
  documentStatus,
  journalEntryId,
  emailDefaults,
  eInvoiceLock = null,
}: {
  businessId: string;
  noteId: string;
  creditNoteNumber: string;
  documentStatus: CreditNoteStatus;
  journalEntryId: string | null;
  emailDefaults: DocumentEmailDefaults;
  /** Set when the e-invoice is queued, sent or accepted: editing and voiding are blocked. */
  eInvoiceLock?: string | null;
}) {
  const router = useRouter();
  const canViewAccounting = useActionPermission("view", "accounting");
  const [emailOpen, setEmailOpen] = useState(false);

  return (
    <>
      <DocumentViewActions
        extraPrimaryActions={documentStatus === "draft" ? <PostDocumentButton label="Post Credit Note" success="Credit note posted." action={() => postDraftCreditNoteAction(businessId, noteId)} /> : undefined}
        documentNumber={creditNoteNumber}
        documentType="Credit Note"
        editHref={documentStatus !== "void" && !eInvoiceLock ? `/b/${businessId}/sales/credit-notes/${noteId}/edit` : undefined}
        pdfHref={`/api/businesses/${businessId}/documents/sales-credit-note/${noteId}/pdf`}
        onEmail={() => setEmailOpen(true)}
        onDuplicate={async () => {
          const result = await duplicateCreditNoteAction(businessId, noteId);
          if (result?.error) throw new Error(result.error);
        }}
        onVoid={documentStatus === "posted" && !eInvoiceLock ? {
          label: "Void",
          description: "This retains the credit note and creates a balanced reversing journal entry. A credit note with refund allocations cannot be voided.",
          action: async () => {
            const result = await voidCreditNoteAction(businessId, noteId);
            if (result.error) throw new Error(result.error);
            toast.success("Credit note voided.");
            router.refresh();
          }
        } : undefined}
        onDelete={documentStatus === "draft" ? {
          label: "Delete draft",
          description: "This permanently removes the draft.",
          action: async () => {
            const result = await deleteCreditNoteAction(businessId, noteId);
            if (result.error) throw new Error(result.error);
            toast.success("Draft credit note deleted.");
            router.push(`/b/${businessId}/sales/credit-notes`);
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
      <DocumentEmailDialog
        open={emailOpen}
        onOpenChange={setEmailOpen}
        businessId={businessId}
        documentType="sales-credit-note"
        documentId={noteId}
        documentNumber={creditNoteNumber}
        defaults={emailDefaults}
        pdfAvailable
      />
    </>
  );
}
