"use client";

import Link from "@/components/ui/link";
import { useState } from "react";
import { useRouter } from "next/navigation";
import { toast } from "@/lib/toast";
import { GitBranch, RefreshCw, Send, ShoppingCart, ReceiptText, History } from "lucide-react";
import { Button } from "@/components/ui/button";
import { DropdownMenuItem } from "@/components/ui/dropdown-menu";
import { useActionPermission } from "@/components/permissions-provider";
import {
  cancelPurchaseQuoteAction,
  closePurchaseQuoteAction,
  deletePurchaseQuoteAction,
  convertPurchaseQuoteToOrderAction,
  makePurchaseQuoteRevisionCurrentAction, createPurchaseQuoteRevisionAction,
  duplicatePurchaseQuoteAction,
  issuePurchaseQuoteAction,
} from "./actions";
import type { PurchaseQuoteStatus } from "./purchase-quote-service";
import { DocumentViewActions } from "@/components/document-view-actions";
import { DocumentEmailDialog, type DocumentEmailDefaults } from "@/modules/email/email-compose-dialog";
import { broadcastLiveRefresh } from "@/components/use-live-refresh";

export function PurchaseQuoteViewActions({
  businessId,
  quoteId,
  quoteNumber,
  documentStatus,
  emailDefaults,
  linkedOrder,
}: {
  businessId: string;
  quoteId: string;
  quoteNumber: string;
  documentStatus: PurchaseQuoteStatus;
  emailDefaults: DocumentEmailDefaults;
  linkedOrder?: { id: string; order_number: string };
}) {
  const router = useRouter();
  const canCreate = useActionPermission("create");
  const canEdit = useActionPermission("edit");
  const canApprove = useActionPermission("approve");
  const editable = documentStatus === "draft" || documentStatus === "sent";
  const showIssue = documentStatus === "draft" && canApprove;
  // Only the current, issued revision can be revised, and only while nothing is made from it yet.
  const showRevise = (documentStatus === "sent" || documentStatus === "accepted" || documentStatus === "rejected") && !linkedOrder && canCreate;
  const showMakeCurrent = documentStatus === "superseded" && canEdit;
  const showConvertOrLinked = Boolean(linkedOrder || documentStatus === "accepted") || (documentStatus === "sent" && canCreate);
  const hasExtraPrimary = showIssue || showRevise || showMakeCurrent || showConvertOrLinked;
  const [issuing, setIssuing] = useState(false);
  const [converting, setConverting] = useState(false);
  const [revising, setRevising] = useState(false);
  const [emailOpen, setEmailOpen] = useState(false);

  const handleIssue = async () => {
    setIssuing(true);
    try {
      const result = await issuePurchaseQuoteAction(businessId, quoteId);
      if (result.error) throw new Error(result.error);
      broadcastLiveRefresh();
      toast.success("Purchase quote issued.");
      router.refresh();
    } catch (err: any) {
      toast.error(err.message);
    } finally {
      setIssuing(false);
    }
  };

  const handleConvert = async () => {
    setConverting(true);
    try {
      const result = await convertPurchaseQuoteToOrderAction(businessId, quoteId);
      if (result.error) throw new Error(result.error);
      broadcastLiveRefresh();
      toast.success("Purchase order created from quote.");
      router.push(`/b/${businessId}/purchases/orders/${result.orderId}`);
    } catch (err: any) {
      toast.error(err.message);
      setConverting(false);
    }
  };

  const handleRevise = async () => {
    setRevising(true);
    try {
      const result = await createPurchaseQuoteRevisionAction(businessId, quoteId);
      if (result.error) throw new Error(result.error);
      broadcastLiveRefresh();
      toast.success("New purchase quote revision created.");
      router.push(`/b/${businessId}/purchases/quotes/${result.quoteId}`);
    } catch (err: any) {
      toast.error(err.message);
      setRevising(false);
    }
  };

  const [makingCurrent, setMakingCurrent] = useState(false);
  const handleMakeCurrent = async () => {
    setMakingCurrent(true);
    try {
      const result = await makePurchaseQuoteRevisionCurrentAction(businessId, quoteId);
      if (result.error) throw new Error(result.error);
      broadcastLiveRefresh();
      toast.success(`${quoteNumber} is now the current revision.`);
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
        documentNumber={quoteNumber}
        documentType="Purchase Quote"
        editHref={editable ? `/b/${businessId}/purchases/quotes/${quoteId}/edit` : undefined}
        pdfHref={`/api/businesses/${businessId}/documents/purchase-quote/${quoteId}/pdf`}
        onEmail={() => setEmailOpen(true)}
        onDuplicate={async () => {
          const result = await duplicatePurchaseQuoteAction(businessId, quoteId);
          if (result?.error) throw new Error(result.error);
        }}
        extraActions={
          (documentStatus === "sent" || documentStatus === "accepted") && canCreate ? (
            <DropdownMenuItem permission="create" asChild>
              <Link href={`/b/${businessId}/purchases/invoices/new?quoteId=${quoteId}`}>
                <ReceiptText className="size-4" /> Create Purchase Invoice
              </Link>
            </DropdownMenuItem>
          ) : undefined
        }
        onClose={
          documentStatus === "sent"
            ? {
                label: "Accept quote",
                description: "The quote is marked as accepted.",
                tone: "primary",
                icon: "check",
                action: async () => {
                  const result = await closePurchaseQuoteAction(businessId, quoteId);
                  if (result.error) throw new Error(result.error);
                  broadcastLiveRefresh();
                  toast.success("Purchase quote accepted.");
                  router.refresh();
                },
              }
            : undefined
        }
        onVoid={
          editable
            ? {
                label: "Cancel quote",
                description: "The quote will be retained as cancelled.",
                action: async () => {
                  const result = await cancelPurchaseQuoteAction(businessId, quoteId);
                  if (result.error) throw new Error(result.error);
                  broadcastLiveRefresh();
                  toast.success("Purchase quote cancelled.");
                  router.refresh();
                },
              }
            : undefined
        }
        onDelete={
          documentStatus === "draft"
            ? {
                label: "Delete draft",
                description: "This permanently removes the draft purchase quote.",
                action: async () => {
                  const result = await deletePurchaseQuoteAction(businessId, quoteId);
                  if (result.error) throw new Error(result.error);
                  broadcastLiveRefresh();
                  toast.success("Draft purchase quote deleted.");
                  router.push(`/b/${businessId}/purchases/quotes`);
                  router.refresh();
                },
              }
            : undefined
        }
        extraPrimaryActions={
          hasExtraPrimary ? (
            <>
              {documentStatus === "draft" && (
                <Button permission={"approve"} onClick={handleIssue} disabled={issuing} className="gap-1.5">
                  <Send className={`size-4 ${issuing ? "animate-spin" : ""}`} />
                  Issue Quote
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
              {linkedOrder || documentStatus === "accepted" ? (
                <Button asChild variant="secondary" className="gap-1.5 border-primary/30 text-primary hover:bg-primary/5">
                  <Link href={linkedOrder ? `/b/${businessId}/purchases/orders/${linkedOrder.id}` : `/b/${businessId}/purchases/orders`}>
                    <ShoppingCart className="size-4 text-primary" />
                    {linkedOrder ? `Order: ${linkedOrder.order_number}` : "View Linked Order"}
                  </Link>
                </Button>
              ) : documentStatus === "sent" ? (
                <Button press permission="create" variant="secondary" onClick={handleConvert} disabled={converting}>
                  <RefreshCw className={`size-4 ${converting ? "animate-spin" : ""}`} />
                  Convert to Order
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
        documentType="purchase-quote"
        documentId={quoteId}
        documentNumber={quoteNumber}
        defaults={emailDefaults}
        pdfAvailable
      />
    </>
  );
}
