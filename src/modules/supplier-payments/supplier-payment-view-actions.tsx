"use client";

import { useState } from "react";
import Link from "@/components/ui/link";
import { useRouter } from "next/navigation";
import { BookOpenText, CheckCircle2 } from "lucide-react";
import { toast } from "@/lib/toast";
import { Button } from "@/components/ui/button";
import { DropdownMenuItem } from "@/components/ui/dropdown-menu";
import { DocumentViewActions } from "@/components/document-view-actions";
import { useActionPermission, useApprovalPolicy } from "@/components/permissions-provider";
import { broadcastLiveRefresh } from "@/components/use-live-refresh";
import {
  deleteDraftSupplierPaymentAction,
  submitOrPostDraftSupplierPaymentAction,
  voidSupplierPaymentAction,
} from "./actions";

export function SupplierPaymentViewActions({
  businessId,
  paymentId,
  paymentNumber,
  status,
  journalEntryId,
  reopensInvoices = [],
}: {
  businessId: string;
  paymentId: string;
  paymentNumber: string;
  status: "draft" | "pending_approval" | "posted" | "void";
  journalEntryId?: string | null;
  /** Invoices this payment settles; voiding it opens them again. */
  reopensInvoices?: string[];
}) {
  const router = useRouter();
  const { requiresApproval } = useApprovalPolicy();
  const canPost = useActionPermission("post");
  const canEdit = useActionPermission("edit");
  const canViewAccounting = useActionPermission("view", "accounting");
  const mustSubmitForApproval = requiresApproval || !canPost;
  const hasExtraPrimary = status === "draft" && (mustSubmitForApproval ? canEdit : canPost);
  const [submitting, setSubmitting] = useState(false);

  const handleSubmitOrPost = async () => {
    setSubmitting(true);
    try {
      const result = await submitOrPostDraftSupplierPaymentAction(
        businessId,
        paymentId,
        mustSubmitForApproval ? "submit_approval" : "post",
      );
      if (result.error) throw new Error(result.error);
      broadcastLiveRefresh();
      toast.success(
        result.documentStatus === "pending_approval"
          ? "Payment submitted for approval."
          : "Supplier payment posted to ledger.",
      );
      router.refresh();
    } catch (err: unknown) {
      toast.error(err instanceof Error ? err.message : "Could not submit supplier payment.");
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <DocumentViewActions
      documentNumber={paymentNumber}
      documentType="Supplier Payment"
      pdfHref={`/api/businesses/${businessId}/documents/supplier-payment/${paymentId}/pdf`}
      extraPrimaryActions={
        hasExtraPrimary ? (
          <Button
            permission={mustSubmitForApproval ? "edit" : "post"}
            disabled={submitting}
            onClick={handleSubmitOrPost}
          >
            <CheckCircle2 className="size-4" />
            {submitting
              ? mustSubmitForApproval
                ? "Submitting..."
                : "Posting..."
              : mustSubmitForApproval
                ? "Submit for Approval"
                : "Post Payment"}
          </Button>
        ) : undefined
      }
      onDelete={
        status === "draft"
          ? {
              label: "Delete draft",
              description:
                "This draft supplier payment has no journal entries and will be permanently removed.",
              action: async () => {
                const res = await deleteDraftSupplierPaymentAction(businessId, paymentId);
                if (res.error) throw new Error(res.error);
                broadcastLiveRefresh();
                toast.success("Draft supplier payment deleted.");
                router.push(`/b/${businessId}/purchases/payments`);
              },
            }
          : undefined
      }
      extraActions={
        journalEntryId && canViewAccounting ? (
          <DropdownMenuItem permission="view" permissionModule="accounting" asChild>
            <Link href={`/b/${businessId}/accounting/journal/${journalEntryId}`}>
              <BookOpenText className="size-4" /> View Journal Entry
            </Link>
          </DropdownMenuItem>
        ) : undefined
      }
      onVoid={
        status === "posted"
          ? {
              label: "Reverse Payment",
              description: reopensInvoices.length
                ? `Posts a reversing journal today. These purchase invoices open again: ${reopensInvoices.join(", ")}.`
                : "Posts a reversing journal today.",
              action: async () => {
                const res = await voidSupplierPaymentAction(businessId, paymentId);
                if (res.error) throw new Error(res.error);
                toast.success("Supplier Payment reversed.");
                router.refresh();
              },
            }
          : undefined
      }
    />
  );
}
