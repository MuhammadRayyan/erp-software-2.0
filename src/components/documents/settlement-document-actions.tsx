"use client";

import { DELETE_POSTED_TEXT } from "@/modules/history/deletable";
import { useState } from "react";
import { useRouter } from "next/navigation";
import { BookOpenText, CheckCircle2 } from "lucide-react";
import Link from "@/components/ui/link";
import { Button } from "@/components/ui/button";
import { DropdownMenuItem } from "@/components/ui/dropdown-menu";
import { DocumentViewActions } from "@/components/document-view-actions";
import { DocumentEmailDialog, type DocumentEmailDefaults } from "@/modules/email/email-compose-dialog";
import { someoneElseCan } from "@/core/permissions/module-access";
import { useActionPermission, useMayEditDocument, useSubmitsForApproval } from "@/components/permissions-provider";
import { broadcastLiveRefresh } from "@/components/use-live-refresh";
import { toast } from "@/lib/toast";
import type { SettlementViewConfig } from "./settlement-document-config";
import { actionErrorMessage } from "@/lib/action-result";

const cap = (value: string) => value[0].toUpperCase() + value.slice(1);

/**
 * Header actions of a receipt, supplier payment or refund: submit for approval or
 * post a draft, delete a draft, void a posted one, open its journal.
 */
export function SettlementDocumentViewActions({
  config,
  businessId,
  documentId,
  documentNumber,
  status,
  journalEntryId,
  listHref = `/b/${businessId}${config.basePath}`,
  reopensDocuments = [],
  voidNote,
  emailDefaults,
  submitOrPost,
  deleteDraft,
  deletePosted,
}: {
  config: SettlementViewConfig;
  businessId: string;
  documentId: string;
  documentNumber: string;
  status: "draft" | "pending_approval" | "posted" | "void";
  journalEntryId?: string | null;
  /** Where a deleted draft leads back to. */
  listHref?: string;
  /** Documents this one settles or pays back; deleting it opens them again. */
  reopensDocuments?: string[];
  /** What deleting it does to the bank line it is matched with (`voidMatchText`). */
  voidNote?: string;
  /** Without defaults (not posted) there is no email action. */
  emailDefaults?: DocumentEmailDefaults;
  submitOrPost: (intent: "submit_approval" | "post") => Promise<{ error?: string; documentStatus?: string }>;
  deleteDraft: () => Promise<{ error?: string }>;
  deletePosted: () => Promise<{ error?: string }>;
}) {
  const router = useRouter();
  const canPost = useActionPermission("post");
  const mayEdit = useMayEditDocument();
  const canEdit = useActionPermission("edit");
  const canViewAccounting = useActionPermission("view", "accounting");
  const mustSubmitForApproval = useSubmitsForApproval(canPost);
  const showSubmitOrPost = status === "draft" && (mustSubmitForApproval ? canEdit : canPost);
  const [submitting, setSubmitting] = useState(false);
  const [emailOpen, setEmailOpen] = useState(false);

  const handleSubmitOrPost = async () => {
    setSubmitting(true);
    try {
      const result = await submitOrPost(mustSubmitForApproval ? "submit_approval" : "post");
      if (result.error) throw new Error(result.error);
      broadcastLiveRefresh();
      toast.success(result.documentStatus === "pending_approval" ? `${config.documentType} submitted for approval` : config.postedMessage);
      router.refresh();
    } catch (err: unknown) {
      toast.error(actionErrorMessage(err, `Could not submit the ${config.noun}. Try again.`));
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <>
    <DocumentViewActions
      documentNumber={documentNumber}
      editHref={(status === "draft" || status === "posted") && mayEdit(status) ? `/b/${businessId}${config.basePath}/${documentId}/edit` : undefined}
      pdfHref={`/api/businesses/${businessId}/documents/${config.pdfType}/${documentId}/pdf`}
      onEmail={emailDefaults ? () => { setEmailOpen(true); } : undefined}
      hint={status === "draft" && !showSubmitOrPost ? someoneElseCan(config.basePath.startsWith("/sales") ? "sales" : "purchases", "Post") : undefined}
      extraPrimaryActions={
        showSubmitOrPost ? (
          <Button permission={mustSubmitForApproval ? "edit" : "post"} loading={submitting} onClick={handleSubmitOrPost}>
            <CheckCircle2 className="size-4" />
            {mustSubmitForApproval ? "Submit for approval" : `Post ${config.noun}`}
          </Button>
        ) : undefined
      }
      onDelete={
        status === "draft"
          ? {
              label: "Delete draft",
              description: `This draft ${config.noun} will be permanently removed.`,
              action: async () => {
                const res = await deleteDraft();
                if (res.error) throw new Error(res.error);
                broadcastLiveRefresh();
                toast.success(`Draft ${config.noun} deleted`);
                router.push(listHref);
              },
            }
          : status === "posted" || status === "void"
          ? {
              label: "Delete",
              description: [
                status === "posted" && reopensDocuments.length > 0 && `${config.voidEffect}: ${reopensDocuments.join(", ")}.`,
                status === "posted" && voidNote,
                DELETE_POSTED_TEXT,
              ].filter(Boolean).join(" "),
              action: async () => {
                const res = await deletePosted();
                if (res.error) throw new Error(res.error);
                broadcastLiveRefresh();
                toast.success(`${cap(config.noun)} deleted`);
                router.push(listHref);
              },
            }
          : undefined
      }
      extraActions={
        journalEntryId && canViewAccounting ? (
          <DropdownMenuItem permission="view" permissionModule="accounting" asChild>
            <Link href={`/b/${businessId}/accounting/journal/${journalEntryId}`}>
              <BookOpenText className="size-4" /> View journal entry
            </Link>
          </DropdownMenuItem>
        ) : undefined
      }
    />
    {emailDefaults && (
      <DocumentEmailDialog
        open={emailOpen}
        onOpenChange={setEmailOpen}
        businessId={businessId}
        documentType={config.pdfType}
        documentId={documentId}
        documentNumber={documentNumber}
        defaults={emailDefaults}
      />
    )}
    </>
  );
}
