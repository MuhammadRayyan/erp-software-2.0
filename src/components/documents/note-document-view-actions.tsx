"use client";

import { VoidDayText } from "@/modules/history/void-day-text";
import type { DocumentLink } from "@/lib/document-links";
import { useRef, useState } from "react";
import { BookOpenText } from "lucide-react";
import Link from "@/components/ui/link";
import { DropdownMenuItem } from "@/components/ui/dropdown-menu";
import { DocumentViewActions } from "@/components/document-view-actions";
import { ASK_APPROVER_TO_POST } from "@/modules/approvals/approval-constants";
import { PostDocumentButton } from "@/components/documents/post-document-button";
import { useDocumentSteps } from "@/components/documents/use-document-steps";
import { useActionPermission } from "@/components/permissions-provider";
import type { StepName } from "@/modules/documents/document-steps";
import { DocumentEmailDialog } from "@/modules/email/email-compose-lazy";
import type { DocumentEmailDefaults } from "@/modules/email/email-compose-dialog";

/**
 * Header actions of a credit or debit note: the steps of its status
 * (`document-steps.ts`), less what its e-invoice or its used credit holds, and
 * the journal link.
 */
export function NoteDocumentViewActions({
  kind, businessId, noteId, noteNumber, documentStatus, journalEntryId, emailDefaults, locked = false, voidLock, needsApproval,
}: {
  kind: "sales-credit-note" | "debit-note";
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
}) {
  const { offered, stepOf, hintOf, run, page, listHref } = useDocumentSteps(businessId, kind);
  const canViewAccounting = useActionPermission("view", "accounting");
  const [emailOpen, setEmailOpen] = useState(false);
  const day = useRef<string | undefined>(undefined);
  const has = (name: StepName) => offered(name, documentStatus);
  const ask = (name: "void" | "deleteDraft", after?: string) => ({
    label: stepOf(name).label,
    description: stepOf(name).asks!.description,
    content: name === "void" && <VoidDayText businessId={businessId} id={noteId} text={stepOf(name).asks!.description} dayRef={day} {...stepOf(name).asks!.day!} />,
    action: async () => run(name, noteId, { quiet: true, after, day: day.current }),
  });

  return (
    <>
      <DocumentViewActions
        extraPrimaryActions={has("issue") && !needsApproval ? <PostDocumentButton label={stepOf("issue").label} action={() => run("issue", noteId, { quiet: true })} editHref={has("edit") ? `${page(noteId)}/edit` : undefined} /> : undefined}
        hint={needsApproval ? ASK_APPROVER_TO_POST : hintOf(documentStatus)}
        documentNumber={noteNumber}
        editHref={has("edit") && !locked ? `${page(noteId)}/edit` : undefined}
        pdfHref={`/api/businesses/${businessId}/documents/${kind}/${noteId}/pdf`}
        onEmail={emailDefaults && has("email") ? () => setEmailOpen(true) : undefined}
        onVoid={has("void") && !locked ? (voidLock ? { label: stepOf("void").label, description: voidLock.text, links: voidLock.links, action: null } : ask("void")) : undefined}
        onDelete={has("deleteDraft") ? ask("deleteDraft", listHref) : undefined}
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
          documentType={kind}
          documentId={noteId}
          documentNumber={noteNumber}
          defaults={emailDefaults}
          pdfAvailable
        />
      )}
    </>
  );
}
