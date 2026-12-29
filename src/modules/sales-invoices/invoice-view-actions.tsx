"use client";

import { CANCEL_OR_CORRECT } from "@/lib/undo-words";
import { DetourLink } from "@/components/detour-link";
import { AddDeliveriesDialog } from "@/modules/inventory/delivery-links-ui";
import { AddDeliveriesMenuItem, StockDocumentMenuItem } from "@/modules/inventory/stock-document-menu-item";
import { useState } from "react";
import Link from "@/components/ui/link";
import { Ban, BookOpenText, CheckCircle2, CircleDollarSign, FileMinus2 } from "lucide-react";
import { useRouter } from "next/navigation";
import { toast } from "@/lib/toast";
import { Button } from "@/components/ui/button";
import { DropdownMenuItem } from "@/components/ui/dropdown-menu";
import { deleteInvoiceAction, duplicateInvoiceAction, postInvoiceAction } from "./actions";
import type { DocumentStatus } from "./invoice-service";
import { DocumentViewActions } from "@/components/document-view-actions";
import { DocumentEmailDialog, type DocumentEmailDefaults } from "@/modules/email/email-compose-dialog";
import { broadcastLiveRefresh } from "@/components/use-live-refresh";
import { useActionPermission, useCanRecordPayment, useMayEditDocument, useSubmitsForApproval } from "@/components/permissions-provider";
import { CancelOrCorrectDialog } from "@/components/documents/cancel-or-correct-dialog";
import { RecordPaymentSheet } from "@/components/documents/record-payment-sheet";
import { actionErrorMessage, saveAnswer } from "@/lib/action-result";

export function InvoiceViewActions({
  businessId,
  invoiceId,
  invoiceNumber,
  documentStatus,
  balanceMinor,
  canAddDeliveries,
  goodsToDeliver,
  journalEntryId,
  reversalJournalEntryId,
  emailDefaults,
  autoOpenEmail,
  cancelledState,
  eInvoiceLock = null,
}: {
  businessId: string;
  invoiceId: string;
  invoiceNumber: string;
  documentStatus: DocumentStatus;
  balanceMinor: number;
  /** Delivery notes can be put on it. */
  canAddDeliveries: boolean;
  /** Something on the invoice has not been delivered yet. */
  goodsToDeliver: boolean;
  journalEntryId: string | null;
  reversalJournalEntryId?: string | null;
  emailDefaults: DocumentEmailDefaults;
  autoOpenEmail?: boolean;
  /** Whether credit notes cancel it in full already, and whether it has its corrected copy. */
  cancelledState: "live" | "cancelled" | "corrected";
  /** Set when the e-invoice is queued (module on), sent or accepted: editing and voiding are blocked. */
  eInvoiceLock?: string | null;
}) {
  const router = useRouter();
  const canPost = useActionPermission("post");
  const canCreate = useActionPermission("create");
  const canEditPerm = useActionPermission("edit");
  const canViewAccounting = useActionPermission("view", "accounting");
  const mustSubmitForApproval = useSubmitsForApproval(canPost);
  const [emailOpen, setEmailOpen] = useState(false);
  const [posting, setPosting] = useState(false);
  const [paymentOpen, setPaymentOpen] = useState(false);
  const [addDeliveriesOpen, setAddDeliveriesOpen] = useState(false);
  const [cancelOpen, setCancelOpen] = useState(false);
  const canReceive = documentStatus === "posted" && balanceMinor > 0;
  const canEdit = useMayEditDocument()(documentStatus) && cancelledState === "live" && documentStatus !== "void" && documentStatus !== "pending_approval" && !eInvoiceLock;
  const canDelete = useActionPermission("delete");
  const showCreditNote = documentStatus === "posted" && canCreate && cancelledState === "live";
  // Cancelled in full, all that is left to make is its corrected copy; the dialog says what this person may do.
  const showCancel = documentStatus === "posted" && (cancelledState === "live" ? canDelete || canPost : cancelledState === "cancelled" && canCreate);
  const showPost = documentStatus === "draft" && (mustSubmitForApproval ? canEditPerm : canPost);
  const showReceive = useCanRecordPayment() && canReceive;
  const hasExtraPrimary = showPost || showReceive;
  const hasExtraActions = Boolean(goodsToDeliver || canAddDeliveries || showCreditNote || showCancel || (canViewAccounting && (journalEntryId || reversalJournalEntryId)));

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
        editHref={canEdit ? `/b/${businessId}/sales/invoices/${invoiceId}/edit` : undefined}
        pdfHref={`/api/businesses/${businessId}/documents/sales-invoice/${invoiceId}/pdf`}
        onEmail={documentStatus === "void" || cancelledState !== "live" ? undefined : () => setEmailOpen(true)}
        autoOpenEmail={autoOpenEmail}
        onDuplicate={async () => {
          const result = await saveAnswer(duplicateInvoiceAction(businessId, invoiceId));
          if (result?.error) throw new Error(result.error);
        }}
        onDelete={documentStatus === "draft" ? {
          label: "Delete draft",
          description: "This permanently removes the draft.",
          action: async () => {
            const result = await saveAnswer(deleteInvoiceAction(businessId, invoiceId));
            if (result.error) throw new Error(result.error);
            toast.success("Draft invoice deleted");
            router.push(`/b/${businessId}/sales/invoices`);
          }
        } : undefined}
        extraPrimaryActions={
          hasExtraPrimary ? (
            <>
              {showPost && (
                <Button permission={mustSubmitForApproval ? "edit" : "post"} onClick={handlePost} loading={posting} className="gap-1.5">
                  <CheckCircle2 className="size-4" />
                  {mustSubmitForApproval ? "Submit for approval" : "Post invoice"}
                </Button>
              )}
              {showReceive && (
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
              {goodsToDeliver && <StockDocumentMenuItem kind="delivery-note" businessId={businessId} source={{ invoiceId }} />}
              {canAddDeliveries && <AddDeliveriesMenuItem kind="delivery-note" onSelect={() => setAddDeliveriesOpen(true)} />}
              {showCreditNote && (
                <DropdownMenuItem permission="create" asChild>
                  <DetourLink back="cancel" href={`/b/${businessId}/sales/credit-notes/new?invoiceId=${invoiceId}`}>
                    <FileMinus2 className="size-4" /> New credit note
                  </DetourLink>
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
              {showCancel && <DropdownMenuItem onSelect={() => setCancelOpen(true)}><Ban className="size-4" /> {CANCEL_OR_CORRECT}</DropdownMenuItem>}
            </>
          ) : undefined
        }
      />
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
      {cancelOpen && <CancelOrCorrectDialog businessId={businessId} side="sales" invoiceId={invoiceId} invoiceNumber={invoiceNumber} onClose={() => setCancelOpen(false)} />}
      {addDeliveriesOpen && <AddDeliveriesDialog businessId={businessId} kind="delivery-note" invoiceId={invoiceId} onClose={() => setAddDeliveriesOpen(false)} />}
      {showReceive ? (
        <RecordPaymentSheet businessId={businessId} kind="receipt" documentId={invoiceId} open={paymentOpen} onOpenChange={setPaymentOpen} />
      ) : null}
    </>
  );
}
