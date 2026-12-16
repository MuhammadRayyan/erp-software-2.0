"use client";

import { useState } from "react";
import Link from "@/components/ui/link";
import { BookOpenText, CheckCircle2, CircleDollarSign, FileMinus2, FileX2, PackageCheck, RotateCcw } from "lucide-react";
import { useRouter } from "next/navigation";
import { toast } from "@/lib/toast";
import { Button } from "@/components/ui/button";
import { DropdownMenuItem } from "@/components/ui/dropdown-menu";
import { cancelInvoiceWithCreditNoteAction, deleteInvoiceAction, duplicateInvoiceAction, postInvoiceAction, reissueInvoiceAction, voidInvoiceAction } from "./actions";
import type { ReissuePlan } from "./reissue-service";
import { Label } from "@/components/ui/label";
import { Input } from "@/components/ui/input";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import type { DocumentStatus } from "./invoice-service";
import { DocumentViewActions } from "@/components/document-view-actions";
import { DocumentEmailDialog, type DocumentEmailDefaults } from "@/modules/email/email-compose-dialog";
import { broadcastLiveRefresh } from "@/components/use-live-refresh";
import { useActionPermission, useApprovalPolicy } from "@/components/permissions-provider";
import { RecordPaymentSheet } from "@/components/documents/record-payment-sheet";
import { actionErrorMessage } from "@/lib/action-result";

export function InvoiceViewActions({
  businessId,
  invoiceId,
  invoiceNumber,
  documentStatus,
  balanceMinor,
  hasDeliveryNotes,
  journalEntryId,
  reversalJournalEntryId,
  inventoryEnabled,
  hasDeliverableItems,
  emailDefaults,
  autoOpenEmail,
  hasCredits = false,
  eInvoiceLock = null,
  reissuePlan = null,
  voidable = false,
}: {
  businessId: string;
  invoiceId: string;
  invoiceNumber: string;
  documentStatus: DocumentStatus;
  balanceMinor: number;
  hasDeliveryNotes?: boolean;
  journalEntryId: string | null;
  reversalJournalEntryId?: string | null;
  inventoryEnabled: boolean;
  hasDeliverableItems: boolean;
  emailDefaults: DocumentEmailDefaults;
  autoOpenEmail?: boolean;
  /** True when a posted credit note already references this invoice. */
  hasCredits?: boolean;
  /** Set when the e-invoice is queued (module on), sent or accepted: editing and voiding are blocked. */
  eInvoiceLock?: string | null;
  /** How Re-issue would cancel this posted invoice; null or blocked hides it. */
  reissuePlan?: ReissuePlan | null;
  /** The server would accept a void (nothing paid or credited, no delivery notes, e-invoice, period or VAT lock). */
  voidable?: boolean;
}) {
  const router = useRouter();
  const { requiresApproval } = useApprovalPolicy();
  const canPost = useActionPermission("post");
  const canCreate = useActionPermission("create");
  const canEditPerm = useActionPermission("edit");
  const canCreateInventory = useActionPermission("create", "inventory");
  const canViewAccounting = useActionPermission("view", "accounting");
  const mustSubmitForApproval = requiresApproval || !canPost;
  const [emailOpen, setEmailOpen] = useState(false);
  const [posting, setPosting] = useState(false);
  const [paymentOpen, setPaymentOpen] = useState(false);
  const [cancelOpen, setCancelOpen] = useState(false);
  const [cancelPending, setCancelPending] = useState(false);
  const [cancelError, setCancelError] = useState("");
  const [reissueOpen, setReissueOpen] = useState(false);
  const [reissuePending, setReissuePending] = useState(false);
  const [reissueError, setReissueError] = useState("");
  const [reissueReason, setReissueReason] = useState("");
  const canReceive = documentStatus === "posted" && balanceMinor > 0;
  const canEdit = documentStatus !== "void" && documentStatus !== "pending_approval" && !hasDeliveryNotes && !eInvoiceLock;
  const canDelete = useActionPermission("delete");
  const canVoid = documentStatus === "posted" && voidable && canDelete;
  const showCreditNote = documentStatus === "posted" && canCreate;
  // A full credit note (reason DL8.61.1.A) is the correction for an issued invoice;
  // offered only while nothing has been credited yet.
  // One way to cancel at a time: Void while it is still allowed (an invoice the customer never
  // received), otherwise a full credit note.
  const showCancel = documentStatus === "posted" && canPost && !hasCredits && !canVoid;
  // Re-issue: rare (e.g. rejected on the customer's portal), so it lives in More.
  const showReissue = documentStatus === "posted" && canCreate && reissuePlan !== null && reissuePlan.method !== "blocked";
  const showPost = documentStatus === "draft" && (mustSubmitForApproval ? canEditPerm : canPost);
  const showDelivery = inventoryEnabled && hasDeliverableItems && documentStatus === "posted" && canCreateInventory;
  const showReceive = canReceive && canCreate;
  const hasExtraPrimary = showPost || showDelivery || showReceive;
  const hasExtraActions = Boolean(showCreditNote || showCancel || showReissue || (canViewAccounting && (journalEntryId || reversalJournalEntryId)));

  const handlePost = async () => {
    setPosting(true);
    try {
      const result = await postInvoiceAction(
        businessId,
        invoiceId,
        mustSubmitForApproval ? "submit_approval" : "post",
      );
      if (result.error) throw new Error(result.error);
      broadcastLiveRefresh();
      toast.success(
        result.documentStatus === "pending_approval"
          ? "Invoice submitted for approval"
          : "Invoice posted",
      );
      router.refresh();
    } catch (err) {
      toast.error(actionErrorMessage(err, "Could not post the invoice. Try again."));
    } finally {
      setPosting(false);
    }
  };

  return (
    <>
      <DocumentViewActions
        documentNumber={invoiceNumber}
        documentType="Invoice"
        editHref={canEdit ? `/b/${businessId}/sales/invoices/${invoiceId}/edit` : undefined}
        pdfHref={`/api/businesses/${businessId}/documents/sales-invoice/${invoiceId}/pdf`}
        onEmail={() => { setEmailOpen(true); }}
        autoOpenEmail={autoOpenEmail}
        onDuplicate={async () => {
          const result = await duplicateInvoiceAction(businessId, invoiceId);
          if (result?.error) throw new Error(result.error);
        }}
        onVoid={canVoid ? {
          label: "Void",
          description: "Only for an invoice the customer never received; otherwise create a credit note. The invoice is kept and its amounts are reversed.",
          action: async () => {
            const result = await voidInvoiceAction(businessId, invoiceId);
            if (result.error) throw new Error(result.error);
            toast.success("Invoice voided");
            router.refresh();
          }
        } : undefined}
        onDelete={documentStatus === "draft" ? {
          label: "Delete draft",
          description: "This permanently removes the draft.",
          action: async () => {
            const result = await deleteInvoiceAction(businessId, invoiceId);
            if (result.error) throw new Error(result.error);
            toast.success("Draft invoice deleted");
            router.push(`/b/${businessId}/sales/invoices`);
          }
        } : undefined}
        extraPrimaryActions={
          hasExtraPrimary ? (
            <>
              {documentStatus === "draft" && (
                <Button permission={mustSubmitForApproval ? "edit" : "post"} onClick={handlePost} loading={posting} className="gap-1.5">
                  <CheckCircle2 className="size-4" />
                  {mustSubmitForApproval ? "Submit for approval" : "Post invoice"}
                </Button>
              )}
              {inventoryEnabled && hasDeliverableItems && documentStatus === "posted" && (
                <Button press permission="create" permissionModule="inventory" asChild variant="secondary">
                  <Link href={`/b/${businessId}/sales/delivery-notes/new?invoiceId=${invoiceId}`}><PackageCheck className="mr-1.5 size-3.5" /> Create delivery note</Link>
                </Button>
              )}
              {canReceive && (
                <Button press permission="create" variant="secondary" onClick={() => setPaymentOpen(true)}>
                  <CircleDollarSign className="mr-1.5 size-3.5" /> Record receipt
                </Button>
              )}
            </>
          ) : undefined
        }
        extraActions={
          hasExtraActions ? (
            <>
              {showCreditNote && (
                <DropdownMenuItem permission="create" asChild>
                  <Link href={`/b/${businessId}/sales/credit-notes/new?invoiceId=${invoiceId}`}>
                    <FileMinus2 className="size-4" /> Create credit note
                  </Link>
                </DropdownMenuItem>
              )}
              {showCancel && (
                <DropdownMenuItem permission="post" onSelect={() => { setCancelError(""); setCancelOpen(true); }}>
                  <FileX2 className="size-4" /> Cancel with credit note
                </DropdownMenuItem>
              )}
              {showReissue && (
                <DropdownMenuItem permission="create" onSelect={() => { setReissueError(""); setReissueOpen(true); }}>
                  <RotateCcw className="size-4" /> Re-issue
                </DropdownMenuItem>
              )}
              {canViewAccounting && journalEntryId && (
                <DropdownMenuItem permission="view" permissionModule="accounting" asChild>
                  <Link href={`/b/${businessId}/accounting/journal/${journalEntryId}`}><BookOpenText className="size-4" /> View journal entry</Link>
                </DropdownMenuItem>
              )}
              {canViewAccounting && reversalJournalEntryId && (
                <DropdownMenuItem permission="view" permissionModule="accounting" asChild>
                  <Link href={`/b/${businessId}/accounting/journal/${reversalJournalEntryId}`}><BookOpenText className="size-4 text-danger" /> View reversal journal</Link>
                </DropdownMenuItem>
              )}
            </>
          ) : undefined
        }
      />
      <ConfirmDialog
        open={cancelOpen}
        onOpenChange={setCancelOpen}
        title={`Cancel invoice ${invoiceNumber}?`}
        description="A credit note for the full invoice is issued and posted today with the reason “supply cancelled” (DL8.61.1.A). The invoice stays on record; any payment received becomes customer credit."
        confirmLabel="Issue credit note"
        tone="warning"
        pending={cancelPending}
        error={cancelError}
        onConfirm={async () => {
          setCancelPending(true);
          const result = await cancelInvoiceWithCreditNoteAction(businessId, invoiceId);
          setCancelPending(false);
          if (result.error) { setCancelError(result.error); return; }
          setCancelOpen(false);
          toast.success("Credit note issued for the full invoice");
          broadcastLiveRefresh();
          router.push(`/b/${businessId}/sales/credit-notes/${result.creditNoteId}`);
        }}
      />
      <ConfirmDialog
        open={reissueOpen}
        onOpenChange={setReissueOpen}
        title={`Re-issue invoice ${invoiceNumber}?`}
        description={reissuePlan?.method === "credit_note"
          ? `${reissuePlan.why} So it is cancelled with a full credit note, and a draft copy with a new number is created.`
          : "The invoice is voided and a draft copy with a new number is created. Both show the link to each other."}
        confirmLabel="Re-issue"
        tone="warning"
        pending={reissuePending}
        error={reissueError}
        onConfirm={async () => {
          if (!reissueReason.trim()) { setReissueError("Enter a reason."); return; }
          setReissuePending(true);
          // A successful re-issue redirects to the new draft.
          const result = await reissueInvoiceAction(businessId, invoiceId, reissueReason);
          if (result?.error) { setReissueError(result.error); setReissuePending(false); return; }
          broadcastLiveRefresh();
        }}
      >
        <Label htmlFor="reissue-reason" required>Reason</Label>
        <Input id="reissue-reason" className="mt-1.5" maxLength={300} value={reissueReason} onChange={(e) => setReissueReason(e.target.value)} autoFocus />
      </ConfirmDialog>
      <DocumentEmailDialog
        open={emailOpen}
        onOpenChange={setEmailOpen}
        businessId={businessId}
        documentId={invoiceId}
        documentType="sales-invoice"
        documentNumber={invoiceNumber}
        defaults={emailDefaults}
        pdfAvailable
      />
      {showReceive ? (
        <RecordPaymentSheet businessId={businessId} kind="receipt" documentId={invoiceId} open={paymentOpen} onOpenChange={setPaymentOpen} />
      ) : null}
    </>
  );
}
