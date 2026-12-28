"use client";

import { AddDeliveriesDialog } from "@/modules/inventory/delivery-links-ui";
import { AddDeliveriesMenuItem, StockDocumentMenuItem } from "@/modules/inventory/stock-document-menu-item";
import { useState } from "react";
import Link from "@/components/ui/link";
import { BookOpenText, CheckCircle2, CircleDollarSign } from "lucide-react";
import { useRouter } from "next/navigation";
import { toast } from "@/lib/toast";
import { Button } from "@/components/ui/button";
import { DropdownMenuItem } from "@/components/ui/dropdown-menu";
import { deletePurchaseInvoiceAction, duplicatePurchaseInvoiceAction, postPurchaseInvoiceAction, voidPurchaseInvoiceAction } from "./actions";
import type { PurchaseInvoiceStatus } from "./purchase-invoice-service";
import { DocumentViewActions } from "@/components/document-view-actions";
import { broadcastLiveRefresh } from "@/components/use-live-refresh";
import { useActionPermission, useApprovalPolicy } from "@/components/permissions-provider";
import { RecordPaymentSheet } from "@/components/documents/record-payment-sheet";
import { actionErrorMessage } from "@/lib/action-result";

export function PurchaseInvoiceViewActions({
  businessId, invoiceId, internalNumber, documentStatus, balanceMinor, totalMinor, journalEntryId, reversalJournalEntryId, deliveryLocked = false, hasDebitNotes, canAddDeliveries, goodsToReceive
}: {
  businessId: string; invoiceId: string; internalNumber: string; documentStatus: PurchaseInvoiceStatus; balanceMinor: number; totalMinor?: number; journalEntryId: string | null; reversalJournalEntryId?: string | null; deliveryLocked?: boolean;
  /** A debit note (draft or posted) is issued against the bill: it cannot be voided. */
  hasDebitNotes: boolean;
  /** Goods receipts can be put on it. */
  canAddDeliveries: boolean;
  /** Something on the bill has not been received yet. */
  goodsToReceive: boolean;
}) {
  const router = useRouter();
  const { requiresApproval } = useApprovalPolicy();
  const canPost = useActionPermission("post");
  const canCreate = useActionPermission("create");
  const canEditPerm = useActionPermission("edit");
  const canViewAccounting = useActionPermission("view", "accounting");
  const mustSubmitForApproval = requiresApproval || !canPost;
  const [posting, setPosting] = useState(false);
  const [paymentOpen, setPaymentOpen] = useState(false);
  const [addDeliveriesOpen, setAddDeliveriesOpen] = useState(false);

  // A paid bill can still be corrected (as a sales invoice can); the service refuses lowering it below what was paid.
  const canEdit = documentStatus !== "void" && documentStatus !== "pending_approval" && !deliveryLocked;
  const canVoid = documentStatus === "posted" && !hasDebitNotes && (totalMinor === undefined || balanceMinor === totalMinor);
  const showDebitNote = documentStatus === "posted" && canCreate;
  const showPost = documentStatus === "draft" && (mustSubmitForApproval ? canEditPerm : canPost);
  const showRecordPayment = documentStatus === "posted" && balanceMinor > 0 && canCreate;
  const hasExtraPrimary = showPost || showRecordPayment;
  const hasExtraActions = Boolean(goodsToReceive || canAddDeliveries || showDebitNote || (canViewAccounting && (journalEntryId || reversalJournalEntryId)));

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
      toast.error(actionErrorMessage(err, "Could not post the purchase bill. Try again."));
    } finally {
      setPosting(false);
    }
  };

  return (
    <>
    <DocumentViewActions
      documentNumber={internalNumber}
      documentType="Bill"
      editHref={canEdit ? `/b/${businessId}/purchases/invoices/${invoiceId}/edit` : undefined}
      pdfHref={`/api/businesses/${businessId}/documents/purchase-invoice/${invoiceId}/pdf`}
      onDuplicate={async () => {
        const result = await duplicatePurchaseInvoiceAction(businessId, invoiceId);
        if (result?.error) throw new Error(result.error);
      }}
      onVoid={canVoid ? {
        label: "Void",
        description: "The purchase invoice is kept and its amounts are reversed. A purchase invoice with payments against it cannot be voided.",
        action: async () => {
          const result = await voidPurchaseInvoiceAction(businessId, invoiceId);
          if (result.error) throw new Error(result.error);
          toast.success("Purchase invoice voided");
          router.refresh();
        }
      } : undefined}
      onDelete={documentStatus === "draft" ? {
        label: "Delete draft",
        description: "This permanently removes the draft.",
        action: async () => {
          const result = await deletePurchaseInvoiceAction(businessId, invoiceId);
          if (result.error) throw new Error(result.error);
          toast.success("Draft purchase invoice deleted");
          router.push(`/b/${businessId}/purchases/invoices`);
        }
      } : undefined}
      extraPrimaryActions={
        hasExtraPrimary ? (
          <>
            {documentStatus === "draft" && (
              <Button permission={mustSubmitForApproval ? "edit" : "post"} onClick={handlePost} loading={posting} className="gap-1.5">
                <CheckCircle2 className="size-4" />
                {mustSubmitForApproval ? "Submit for approval" : "Post bill"}
              </Button>
            )}
            {documentStatus === "posted" && balanceMinor > 0 && (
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
                <Link href={`/b/${businessId}/purchases/debit-notes/new?invoiceId=${invoiceId}`}>
                  <BookOpenText className="size-4" /> New debit note
                </Link>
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
    {addDeliveriesOpen && <AddDeliveriesDialog businessId={businessId} kind="goods-receipt" invoiceId={invoiceId} onClose={() => setAddDeliveriesOpen(false)} />}
    {documentStatus === "posted" && balanceMinor > 0 ? (
      <RecordPaymentSheet businessId={businessId} kind="payment" documentId={invoiceId} open={paymentOpen} onOpenChange={setPaymentOpen} />
    ) : null}
    </>
  );
}
