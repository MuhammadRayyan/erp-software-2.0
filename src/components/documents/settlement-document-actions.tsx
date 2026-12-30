"use client";

import { useState } from "react";
import { BookOpenText } from "lucide-react";
import { DocumentViewActions } from "@/components/document-view-actions";
import { MONEY_DOCUMENTS, type MoneyDocumentKind } from "@/components/documents/settlement-document-config";
import { PostDocumentButton } from "@/components/documents/post-document-button";
import { useDocumentSteps } from "@/components/documents/use-document-steps";
import { useActionPermission } from "@/components/permissions-provider";
import { DropdownMenuItem } from "@/components/ui/dropdown-menu";
import Link from "@/components/ui/link";
import type { DocumentLink } from "@/lib/document-links";
import type { StepName } from "@/modules/documents/document-steps";
import { DELETE_VOID_TEXT } from "@/modules/history/deletable";
import { DocumentEmailDialog, type DocumentEmailDefaults } from "@/modules/email/email-compose-dialog";

/**
 * Header actions of a receipt, supplier payment or refund: the steps of its
 * status (`document-steps.ts`), as in its row of the list, and its journal
 * entry. What stands in the way of deleting it is said before one clicks.
 */
export function SettlementDocumentViewActions({
  kind, businessId, documentId, documentNumber, status, journalEntryId, listHref, reopensDocuments = [], bankNote, deleteLock, emailDefaults,
}: {
  kind: MoneyDocumentKind;
  businessId: string;
  documentId: string;
  documentNumber: string;
  status: "draft" | "pending_approval" | "posted" | "void";
  journalEntryId?: string | null;
  /** Where a deleted one leads back to. */
  listHref: string;
  /** Documents this one settles or pays back; deleting it opens them again. */
  reopensDocuments?: string[];
  /** What deleting it does to the bank line it is matched with (`voidMatchText`). */
  bankNote?: string;
  /** Why it can't be deleted (`moneyDeleteLock`). */
  deleteLock: { text: string; links?: readonly DocumentLink[] } | null;
  /** Without defaults (not posted) there is no email action. */
  emailDefaults?: DocumentEmailDefaults;
}) {
  const { offered, stepOf, hintOf, run, page } = useDocumentSteps(businessId, kind);
  const canViewAccounting = useActionPermission("view", "accounting");
  const [emailOpen, setEmailOpen] = useState(false);
  const has = (name: StepName) => offered(name, status);
  const remove = (name: "delete" | "deleteDraft") => ({
    label: stepOf(name).label,
    description: status === "void" ? DELETE_VOID_TEXT : [name === "delete" && reopensDocuments.length > 0 && `${MONEY_DOCUMENTS[kind].deleteEffect}: ${reopensDocuments.join(", ")}.`, bankNote, stepOf(name).asks!.description].filter(Boolean).join(" "),
    action: async () => run(name, documentId, { quiet: true, after: listHref }),
  });

  return (
    <>
      <DocumentViewActions
        documentNumber={documentNumber}
        editHref={has("edit") ? `${page(documentId)}/edit` : undefined}
        pdfHref={`/api/businesses/${businessId}/documents/${kind}/${documentId}/pdf`}
        onEmail={emailDefaults && has("email") ? () => setEmailOpen(true) : undefined}
        hint={hintOf(status)}
        extraPrimaryActions={has("issue") ? <PostDocumentButton label={stepOf("issue").label} permission={stepOf("issue").permission} action={() => run("issue", documentId, { quiet: true })} /> : undefined}
        onDelete={has("delete") ? (deleteLock ? { label: stepOf("delete").label, description: deleteLock.text, links: deleteLock.links, action: null } : remove("delete")) : has("deleteDraft") ? remove("deleteDraft") : undefined}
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
          documentId={documentId}
          documentNumber={documentNumber}
          defaults={emailDefaults}
        />
      )}
    </>
  );
}
