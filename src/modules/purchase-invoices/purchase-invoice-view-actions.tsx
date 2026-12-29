"use client";

import { CANCEL_OR_CORRECT } from "@/lib/undo-words";
import { DetourLink } from "@/components/detour-link";
import { AddDeliveriesDialog } from "@/modules/inventory/delivery-links-ui";
import { AddDeliveriesMenuItem, StockDocumentMenuItem } from "@/modules/inventory/stock-document-menu-item";
import { useState } from "react";
import Link from "@/components/ui/link";
import { Ban, BookOpenText, CheckCircle2, CircleDollarSign } from "lucide-react";
import { useRouter } from "next/navigation";
import { toast } from "@/lib/toast";
import { Button } from "@/components/ui/button";
import { DropdownMenuItem } from "@/components/ui/dropdown-menu";
import { deletePurchaseInvoiceAction, duplicatePurchaseInvoiceAction, postPurchaseInvoiceAction } from "./actions";
import type { PurchaseInvoiceStatus } from "./purchase-invoice-service";
import { DocumentViewActions } from "@/components/document-view-actions";
import { broadcastLiveRefresh } from "@/components/use-live-refresh";
import { useActionPermission, useCanRecordPayment, useMayEditDocument, useSubmitsForApproval } from "@/components/permissions-provider";
import { CancelOrCorrectDialog } from "@/components/documents/cancel-or-correct-dialog";
import { RecordPaymentSheet } from "@/components/documents/record-payment-sheet";
import { actionErrorMessage, saveAnswer } from "@/lib/action-result";

export function PurchaseInvoiceViewActions({
  businessId, invoiceId, internalNumber, documentStatus, balanceMinor, journalEntryId, reversalJournalEntryId, cancelledState, canAddDeliveries, goodsToReceive
}: {
  businessId: string; invoiceId: string; internalNumber: string; documentStatus: PurchaseInvoiceStatus; balanceMinor: number; journalEntryId: string | null; reversalJournalEntryId?: string | null;
  /** Whether debit notes cancel it in full already, and whether it has its corrected copy. */
  cancelledState: "live" | "cancelled" | "corrected";
  /** Goods receipts can be put on it. */
  canAddDeliveries: boolean;
  /** Something on the bill has not been received yet. */
  goodsToReceive: boolean;
}) {
  const router = useRouter();
  const canPost = useActionPermission("post");
  const canCreate = useActionPermission("create");
  const canEditPerm = useActionPermission("edit");
  const canDelete = useActionPermission("delete");
  const canViewAccounting = useActionPermission("view", "accounting");
  const mustSubmitForApproval = useSubmitsForApproval(canPost);
  const [posting, setPosting] = useState(false);
  const [paymentOpen, setPaymentOpen] = useState(false);
  const [addDeliveriesOpen, setAddDeliveriesOpen] = useState(false);
  const [cancelOpen, setCancelOpen] = useState(false);

  // A paid bill can still be corrected (as a sales invoice can); the service refuses lowering it below what was paid.
  const canEdit = useMayEditDocument()(documentStatus) && cancelledState === "live" && documentStatus !== "void" && documentStatus !== "pending_approval";
  // Cancelled in full, all that is left to make is its corrected copy; the dialog says what this person may do.
  const showCancel = documentStatus === "posted" && (cancelledState === "live" ? canDelete || canPost : cancelledState === "cancelled" && canCreate);
  const showDebitNote = documentStatus === "posted" && canCreate && cancelledState === "live";
  const showPost = documentStatus === "draft" && (mustSubmitForApproval ? canEditPerm : canPost);
  const showRecordPayment = useCanRecordPayment() && documentStatus === "posted" && balanceMinor > 0;
  const hasExtraPrimary = showPost || showRecordPayment;
  const hasExtraActions = Boolean(goodsToReceive || canAddDeliveries || showDebitNote || showCancel || (canViewAccounting && (journalEntryId || reversalJournalEntryId)));

  const handlePost = async () => {
    setPosting(true);
    try {
      const result = await postPurchaseInvoiceAction(
        businessId,
        invoiceId,
        mustSubmitForApproval ? "submit_approval" : "post",
      );
      if (result.error) throw new Error(result.error);
      broadcastLiveRefresh();
      toast.success(
        result.documentStatus === "pending_approval"
          ? "Purchase invoice submitted for approval"
          : "Purchase invoice posted",
      );
      router.refresh();
    } catch (err) {
      toast.error(actionErrorMessage(err, "Could not post the purchase invoice. Try again."));
    } finally {
      setPosting(false);
    }
  };

  return (
    <>
    <DocumentViewActions
      documentNumber={internalNumber}
      editHref={canEdit ? `/b/${businessId}/purchases/invoices/${invoiceId}/edit` : undefined}
      pdfHref={`/api/businesses/${businessId}/documents/purchase-invoice/${invoiceId}/pdf`}
      onDuplicate={async () => {
        const result = await saveAnswer(duplicatePurchaseInvoiceAction(businessId, invoiceId));
        if (result?.error) throw new Error(result.error);
      }}
      onDelete={documentStatus === "draft" ? {
        label: "Delete draft",
        description: "This permanently removes the draft.",
        action: async () => {
          const result = await saveAnswer(deletePurchaseInvoiceAction(businessId, invoiceId));
          if (result.error) throw new Error(result.error);
          toast.success("Draft purchase invoice deleted");
          router.push(`/b/${businessId}/purchases/invoices`);
        }
      } : undefined}
      extraPrimaryActions={
        hasExtraPrimary ? (
          <>
            {showPost && (
              <Button permission={mustSubmitForApproval ? "edit" : "post"} onClick={handlePost} loading={posting} className="gap-1.5">
                <CheckCircle2 className="size-4" />
                {mustSubmitForApproval ? "Submit for approval" : "Post purchase invoice"}
              </Button>
            )}
            {showRecordPayment && (
              <Button press permission="create" variant="secondary" onClick={() => setPaymentOpen(true)}>
                <CircleDollarSign className="size-4" /> Record payment
              </Button>
            )}
          </>
        ) : undefined
      }
      extraActions={
        hasExtraActions ? (
          <>
            {goodsToReceive && <StockDocumentMenuItem kind="goods-receipt" businessId={businessId} source={{ invoiceId }} />}
            {canAddDeliveries && <AddDeliveriesMenuItem kind="goods-receipt" onSelect={() => setAddDeliveriesOpen(true)} />}
            {showDebitNote && (
              <DropdownMenuItem permission="create" asChild>
                <DetourLink back="cancel" href={`/b/${businessId}/purchases/debit-notes/new?invoiceId=${invoiceId}`}>
                  <BookOpenText className="size-4" /> New debit note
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
    {cancelOpen && <CancelOrCorrectDialog businessId={businessId} side="purchases" invoiceId={invoiceId} invoiceNumber={internalNumber} onClose={() => setCancelOpen(false)} />}
    {addDeliveriesOpen && <AddDeliveriesDialog businessId={businessId} kind="goods-receipt" invoiceId={invoiceId} onClose={() => setAddDeliveriesOpen(false)} />}
    {showRecordPayment ? (
      <RecordPaymentSheet businessId={businessId} kind="payment" documentId={invoiceId} open={paymentOpen} onOpenChange={setPaymentOpen} />
    ) : null}
    </>
  );
}
