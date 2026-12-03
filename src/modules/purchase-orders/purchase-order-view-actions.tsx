"use client";

import Link from "@/components/ui/link";
import { PackagePlus, RefreshCw, GitBranch, ReceiptText, Send, History } from "lucide-react";
import { useRouter } from "next/navigation";
import { toast } from "@/lib/toast";
import { Button } from "@/components/ui/button";
import { cancelPurchaseOrderAction, closePurchaseOrderAction, deletePurchaseOrderAction, convertPurchaseOrderToInvoiceAction, makePurchaseOrderRevisionCurrentAction, createPurchaseOrderRevisionAction, duplicatePurchaseOrderAction, issuePurchaseOrderAction } from "./actions";
import type { PurchaseOrderStatus } from "./purchase-order-service";
import { DocumentViewActions } from "@/components/document-view-actions";
import { useState } from "react";
import { DocumentEmailDialog, type DocumentEmailDefaults } from "@/modules/email/email-compose-dialog";
import { broadcastLiveRefresh } from "@/components/use-live-refresh";
import { useActionPermission, useApprovalPolicy } from "@/components/permissions-provider";

export function PurchaseOrderViewActions({
  businessId, orderId, orderNumber, status, inventoryEnabled, hasReceivableItems, emailDefaults, linkedInvoice
}: {
  businessId: string; orderId: string; orderNumber: string; status: PurchaseOrderStatus; inventoryEnabled: boolean; hasReceivableItems: boolean; emailDefaults: DocumentEmailDefaults; linkedInvoice?: { id: string; invoice_number: string };
}) {
  const router = useRouter();
  const { requiresApproval } = useApprovalPolicy();
  const canApprove = useActionPermission("approve");
  const canEdit = useActionPermission("edit");
  const canCreate = useActionPermission("create");
  const canCreateInventory = useActionPermission("create", "inventory");
  const mustSubmitForApproval = requiresApproval || !canApprove;
  const editable = status === "draft" || status === "issued";
  const showIssue = status === "draft" && (mustSubmitForApproval ? canEdit : canApprove);
  // Only the current, issued revision can be revised, and only while nothing is made from it yet.
  const showRevise = (status === "issued" || status === "closed") && !linkedInvoice && canCreate;
  const showMakeCurrent = status === "superseded" && canEdit;
  const showReceive = status === "issued" && inventoryEnabled && hasReceivableItems && canCreateInventory;
  const showConvertOrLinked = Boolean(linkedInvoice || status === "closed") || (status === "issued" && canCreate);
  const hasExtraPrimary = showIssue || showRevise || showMakeCurrent || showReceive || showConvertOrLinked;
  const [issuing, setIssuing] = useState(false);
  const [converting, setConverting] = useState(false);
  const [revising, setRevising] = useState(false);
  const [emailOpen, setEmailOpen] = useState(false);

  const handleIssue = async () => {
    setIssuing(true);
    try {
      const result = await issuePurchaseOrderAction(
        businessId,
        orderId,
        mustSubmitForApproval ? "submit_approval" : "issue",
      );
      if (result.error) throw new Error(result.error);
      broadcastLiveRefresh();
      toast.success(
        result.status === "pending_approval"
          ? "Purchase order submitted for approval."
          : "Purchase order issued.",
      );
      router.refresh();
    } catch (err: any) {
      toast.error(err.message);
    } finally {
      setIssuing(false);
    }
  };

  const handleRevise = async () => {
    setRevising(true);
    try {
      const result = await createPurchaseOrderRevisionAction(businessId, orderId);
      if (result.error) throw new Error(result.error);
      toast.success("New order revision created.");
      router.push(`/b/${businessId}/purchases/orders/${result.orderId}`);
    } catch (err: any) {
      toast.error(err.message);
      setRevising(false);
    }
  };

  const handleConvert = async () => {
    setConverting(true);
    try {
      const result = await convertPurchaseOrderToInvoiceAction(businessId, orderId);
      if (result.error) throw new Error(result.error);
      toast.success("Purchase invoice created.");
      router.push(`/b/${businessId}/purchases/invoices/${result.invoiceId}`);
    } catch (err: any) {
      toast.error(err.message);
      setConverting(false);
    }
  };

  const [makingCurrent, setMakingCurrent] = useState(false);
  const handleMakeCurrent = async () => {
    setMakingCurrent(true);
    try {
      const result = await makePurchaseOrderRevisionCurrentAction(businessId, orderId);
      if (result.error) throw new Error(result.error);
      broadcastLiveRefresh();
      toast.success(`${orderNumber} is now the current revision.`);
      router.refresh();
    } catch (err: any) {
      toast.error(err.message);
    } finally {
      setMakingCurrent(false);
    }
  };

  return (
    <>
      <DocumentViewActions
        documentNumber={orderNumber}
        documentType="Purchase Order"
        editHref={editable ? `/b/${businessId}/purchases/orders/${orderId}/edit` : undefined}
        pdfHref={`/api/businesses/${businessId}/documents/purchase-order/${orderId}/pdf`}
        onEmail={() => setEmailOpen(true)}
        onDuplicate={async () => {
          const result = await duplicatePurchaseOrderAction(businessId, orderId);
          if (result?.error) throw new Error(result.error);
        }}
        onClose={status === "issued" ? {
          label: "Close order",
          description: "The order remains available for history.",
          action: async () => {
            const result = await closePurchaseOrderAction(businessId, orderId);
            if (result.error) throw new Error(result.error);
            toast.success("Purchase order closed.");
            router.refresh();
          }
        } : undefined}
        onVoid={editable ? {
          label: "Cancel order",
          description: "The order will be retained as cancelled.",
          action: async () => {
            const result = await cancelPurchaseOrderAction(businessId, orderId);
            if (result.error) throw new Error(result.error);
            toast.success("Purchase order cancelled.");
            router.refresh();
          }
        } : undefined}
        onDelete={status === "draft" ? {
          label: "Delete draft",
          description: "This permanently removes the draft purchase order.",
          action: async () => {
            const result = await deletePurchaseOrderAction(businessId, orderId);
            if (result.error) throw new Error(result.error);
            toast.success("Draft purchase order deleted.");
            router.push(`/b/${businessId}/purchases/orders`);
          }
        } : undefined}
        extraPrimaryActions={
          hasExtraPrimary ? (
            <>
              {status === "draft" && (
                <Button permission={mustSubmitForApproval ? "edit" : "approve"} onClick={handleIssue} disabled={issuing} className="gap-1.5">
                  <Send className={`size-4 ${issuing ? "animate-spin" : ""}`} /> 
                  {mustSubmitForApproval ? "Submit for Approval" : "Issue Order"}
                </Button>
              )}
              {showRevise && (
                <Button press permission="create" variant="secondary" onClick={handleRevise} disabled={revising}>
                  <GitBranch className={`size-4 ${revising ? "animate-spin" : ""}`} /> 
                  New Revision
                </Button>
              )}
              {showMakeCurrent && (
                <Button press permission="edit" variant="secondary" className="border-warning/40 bg-warning/10 text-warning hover:bg-warning/20 hover:text-warning" onClick={handleMakeCurrent} disabled={makingCurrent}>
                  <History className="size-4" />
                  Make current
                </Button>
              )}
              {status === "issued" && inventoryEnabled && hasReceivableItems && (
                <Button press permission="create" permissionModule="inventory" asChild variant="secondary">
                  <Link href={`/b/${businessId}/purchases/goods-receipts/new?orderId=${orderId}`}><PackagePlus className="size-4 mr-2" /> Receive Goods</Link>
                </Button>
              )}
              {linkedInvoice || status === "closed" ? (
                <Button asChild variant="secondary" className="gap-1.5 border-primary/30 text-primary hover:bg-primary/5">
                  <Link href={linkedInvoice ? `/b/${businessId}/purchases/invoices/${linkedInvoice.id}` : `/b/${businessId}/purchases/invoices`}>
                    <ReceiptText className="size-4 text-primary" />
                    {linkedInvoice ? `Bill: ${linkedInvoice.invoice_number}` : "View Linked Bill"}
                  </Link>
                </Button>
              ) : status === "issued" ? (
                <Button press permission="create" variant="secondary" onClick={handleConvert} disabled={converting}>
                  <RefreshCw className={`size-4 ${converting ? "animate-spin" : ""}`} /> 
                  Create Invoice
                </Button>
              ) : null}
            </>
          ) : undefined
        }
      />
      <DocumentEmailDialog
        open={emailOpen}
        onOpenChange={setEmailOpen}
        businessId={businessId}
        documentType="purchase-order"
        documentId={orderId}
        documentNumber={orderNumber}
        defaults={emailDefaults}
        pdfAvailable
      />
    </>
  );
}
