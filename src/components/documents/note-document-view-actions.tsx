"use client";

import type { DocumentLink } from "@/lib/document-links";
import { NO_LONGER_COUNTS, VOID } from "@/lib/undo-words";
import { useState } from "react";
import { useRouter } from "next/navigation";
import { BookOpenText } from "lucide-react";
import Link from "@/components/ui/link";
import { DropdownMenuItem } from "@/components/ui/dropdown-menu";
import { DocumentViewActions } from "@/components/document-view-actions";
import { AskApprover } from "@/components/documents/ask-approver";
import { PostDocumentButton } from "@/components/documents/post-document-button";
import { useActionPermission, useMayEditDocument } from "@/components/permissions-provider";
import { toast } from "@/lib/toast";
import { DocumentEmailDialog, type DocumentEmailDefaults } from "@/modules/email/email-compose-dialog";

type Result = { error?: string };

/** Wording and routes that differ between sales credit notes and purchase debit notes. */
export type NoteDocumentViewConfig = {
  /** Document kind used by the PDF route and the email dialog. */
  kind: "sales-credit-note" | "debit-note";
  /** List path inside the business, e.g. "/sales/credit-notes". */
  basePath: string;
  /** "Credit Note": header type, "Post Credit Note". */
  documentType: string;
  /** "Credit note": sentence-case noun for toasts. */
  noun: string;
};

/**
 * Header actions of a credit or debit note: post a draft, edit, PDF, email,
 * duplicate, void a posted note, delete a draft and the journal link.
 */
export function NoteDocumentViewActions({
  config,
  businessId,
  noteId,
  noteNumber,
  documentStatus,
  journalEntryId,
  emailDefaults,
  locked = false,
  voidLock,
  needsApproval,
  post,
  duplicate,
  voidNote,
  deleteDraft,
}: {
  config: NoteDocumentViewConfig;
  businessId: string;
  noteId: string;
  noteNumber: string;
  documentStatus: string;
  journalEntryId: string | null;
  /** Without defaults the note has no email action. */
  emailDefaults?: DocumentEmailDefaults;
  /** Editing and voiding are blocked (credit notes: the e-invoice is queued with the module on, sent or accepted). */
  locked?: boolean;
  /** What stands in the way of voiding it (`noteVoidLock`). */
  voidLock: { text: string; links?: readonly DocumentLink[] } | null;
  /** A draft this person can't post alone (`draftNoteNeedsApprover`). */
  needsApproval: boolean;
  post: () => Promise<Result>;
  duplicate: () => Promise<Result | undefined>;
  voidNote: () => Promise<Result>;
  deleteDraft: () => Promise<Result>;
}) {
  const router = useRouter();
  const canViewAccounting = useActionPermission("view", "accounting");
  const mayEdit = useMayEditDocument();
  const [emailOpen, setEmailOpen] = useState(false);
  const listHref = `/b/${businessId}${config.basePath}`;
  const lowerNoun = config.noun.toLowerCase();

  return (
    <>
      {needsApproval && <AskApprover />}
      <DocumentViewActions
        extraPrimaryActions={documentStatus === "draft" && !needsApproval ? <PostDocumentButton label={`Post ${config.documentType.charAt(0).toLowerCase()}${config.documentType.slice(1)}`} success={`${config.noun} posted`} action={post} /> : undefined}
        documentNumber={noteNumber}
        editHref={documentStatus !== "void" && !locked && mayEdit(documentStatus) ? `${listHref}/${noteId}/edit` : undefined}
        pdfHref={`/api/businesses/${businessId}/documents/${config.kind}/${noteId}/pdf`}
        onEmail={emailDefaults && documentStatus !== "void" ? () => { setEmailOpen(true); } : undefined}
        onDuplicate={async () => {
          const result = await duplicate();
          if (result?.error) throw new Error(result.error);
        }}
        onVoid={documentStatus === "posted" && !locked ? {
          label: VOID,
          description: voidLock?.text ?? NO_LONGER_COUNTS,
          links: voidLock?.links,
          action: voidLock ? null : async () => {
            const result = await voidNote();
            if (result.error) throw new Error(result.error);
            toast.success(`${config.noun} voided`);
            router.refresh();
          }
        } : undefined}
        onDelete={documentStatus === "draft" ? {
          label: "Delete draft",
          description: "This permanently removes the draft.",
          action: async () => {
            const result = await deleteDraft();
            if (result.error) throw new Error(result.error);
            toast.success(`Draft ${lowerNoun} deleted`);
            router.push(listHref);
          }
        } : undefined}
        extraActions={
          journalEntryId && canViewAccounting ? (
            <DropdownMenuItem permission="view" permissionModule="accounting" asChild>
              <Link href={`/b/${businessId}/accounting/journal/${journalEntryId}`}><BookOpenText className="size-4" /> View journal entry</Link>
            </DropdownMenuItem>
          ) : undefined
        }
      />
      {emailDefaults && (
        <DocumentEmailDialog
          open={emailOpen}
          onOpenChange={setEmailOpen}
          businessId={businessId}
          documentType={config.kind}
          documentId={noteId}
          documentNumber={noteNumber}
          defaults={emailDefaults}
          pdfAvailable
        />
      )}
    </>
  );
}
