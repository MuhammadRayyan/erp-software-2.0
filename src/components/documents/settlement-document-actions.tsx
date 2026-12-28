"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { BookOpenText, CheckCircle2, ContactRound, MoreHorizontal, Truck } from "lucide-react";
import Link from "@/components/ui/link";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { DocumentViewActions } from "@/components/document-view-actions";
import { DocumentEmailDialog, type DocumentEmailDefaults } from "@/modules/email/email-compose-dialog";
import { useActionPermission, useApprovalPolicy } from "@/components/permissions-provider";
import { broadcastLiveRefresh } from "@/components/use-live-refresh";
import { toast } from "@/lib/toast";
import type { SettlementDocumentConfig, SettlementViewConfig } from "./settlement-document-config";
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
  emailDefaults,
  submitOrPost,
  deleteDraft,
  reverse,
}: {
  config: SettlementViewConfig;
  businessId: string;
  documentId: string;
  documentNumber: string;
  status: "draft" | "pending_approval" | "posted" | "void";
  journalEntryId?: string | null;
  /** Where a deleted draft leads back to. */
  listHref?: string;
  /** Documents this one settles or pays back; voiding it opens them again. */
  reopensDocuments?: string[];
  /** Without defaults (not posted) there is no email action. */
  emailDefaults?: DocumentEmailDefaults;
  submitOrPost: (intent: "submit_approval" | "post") => Promise<{ error?: string; documentStatus?: string }>;
  deleteDraft: () => Promise<{ error?: string }>;
  reverse: () => Promise<{ error?: string }>;
}) {
  const router = useRouter();
  const { requiresApproval } = useApprovalPolicy();
  const canPost = useActionPermission("post");
  const canEdit = useActionPermission("edit");
  const canViewAccounting = useActionPermission("view", "accounting");
  const mustSubmitForApproval = requiresApproval || !canPost;
  const showSubmitOrPost = status === "draft" && (mustSubmitForApproval ? canEdit : canPost);
  const [submitting, setSubmitting] = useState(false);
  const [emailOpen, setEmailOpen] = useState(false);

  const handleSubmitOrPost = async () => {
    setSubmitting(true);
    try {
      const result = await submitOrPost(mustSubmitForApproval ? "submit_approval" : "post");
      if (result.error) throw new Error(result.error);
      broadcastLiveRefresh();
      toast.success(result.documentStatus === "pending_approval" ? `${config.shortNoun} submitted for approval` : config.postedMessage);
      router.refresh();
    } catch (err: unknown) {
      toast.error(actionErrorMessage(err, `Could not submit the ${config.longNoun}. Try again.`));
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <>
    <DocumentViewActions
      documentNumber={documentNumber}
      documentType={config.documentType}
      editHref={status === "draft" || (status === "posted" && canPost) ? `/b/${businessId}${config.basePath}/${documentId}/edit` : undefined}
      pdfHref={`/api/businesses/${businessId}/documents/${config.pdfType}/${documentId}/pdf`}
      onEmail={emailDefaults ? () => { setEmailOpen(true); } : undefined}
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
              description: `This draft ${config.longNoun} will be permanently removed.`,
              action: async () => {
                const res = await deleteDraft();
                if (res.error) throw new Error(res.error);
                broadcastLiveRefresh();
                toast.success(`Draft ${config.longNoun} deleted`);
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
      onVoid={
        status === "posted"
          ? {
              label: "Void",
              description: reopensDocuments.length
                ? `Records an opposite entry dated today. ${config.voidEffect}: ${reopensDocuments.join(", ")}.`
                : "Records an opposite entry dated today.",
              action: async () => {
                const res = await reverse();
                if (res.error) throw new Error(res.error);
                broadcastLiveRefresh();
                toast.success(`${cap(config.longNoun)} voided`);
                router.refresh();
              },
            }
          : undefined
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

/** Row menu of a receipt or supplier payment: the party's profile and statement. */
export function SettlementRowActions({
  config,
  businessId,
  documentNumber,
  partyId,
}: {
  config: SettlementDocumentConfig;
  businessId: string;
  documentNumber: string;
  partyId: string;
}) {
  const PartyIcon = config.party === "customer" ? ContactRound : Truck;
  const Party = cap(config.party);
  const partyHref = `/b/${businessId}${config.partyPath}/${partyId}`;
  return (
    <div className="flex items-center justify-end gap-1">
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button variant="ghost" size="icon" className="size-7 text-muted-foreground hover:text-foreground" aria-label={`Actions for ${documentNumber}`}>
            <MoreHorizontal className="size-4" />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="w-48">
          <DropdownMenuItem asChild>
            <Link href={partyHref}>
              <PartyIcon className="size-4 text-muted-foreground" /> {Party} profile
            </Link>
          </DropdownMenuItem>
          <DropdownMenuItem asChild>
            <Link href={`${partyHref}?tab=statement`}>
              <BookOpenText className="size-4 text-muted-foreground" /> {Party} statement
            </Link>
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  );
}
