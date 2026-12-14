"use client";

import { useCallback } from "react";
import { Banknote, ReceiptText, RotateCcw, Send } from "lucide-react";
import Link from "@/components/ui/link";
import { DropdownMenuItem } from "@/components/ui/dropdown-menu";
import { useActionPermission } from "@/components/permissions-provider";
import { TradeDocumentViewActions } from "@/components/documents/trade-document-view-actions";
import type { DocumentEmailDefaults } from "@/modules/email/email-compose-dialog";
import { ConvertOrderDialog } from "@/components/documents/convert-order-dialog";
import type { AmountBreakdown, OrderInvoiceMode } from "@/modules/documents/engine/order-invoicing-math";
import { broadcastLiveRefresh } from "@/components/use-live-refresh";
import { toast } from "@/lib/toast";
import { useRouter } from "next/navigation";
import {
  cancelPurchaseProformaAction,
  copyPurchaseProformaToInvoiceAction,
  deletePurchaseProformaAction,
  duplicatePurchaseProformaAction,
  issuePurchaseProformaAction,
  markPurchaseProformaInvoicedAction,
  previewPurchaseProformaInvoiceAction,
  reopenPurchaseProformaAction,
} from "./actions";
import type { PurchaseProformaStatus } from "./proforma-service";

export function PurchaseProformaViewActions({
  businessId, proformaId, proformaNumber, documentStatus, emailDefaults, autoOpenEmail, linkedInvoice, invoiceLive, advanceHref, invoicing,
}: {
  businessId: string;
  proformaId: string;
  proformaNumber: string;
  documentStatus: PurchaseProformaStatus;
  emailDefaults: DocumentEmailDefaults;
  autoOpenEmail?: boolean;
  linkedInvoice?: { id: string; number: string };
  /** The invoice it was copied to is still live (not void): it can't be reopened. */
  invoiceLive: boolean;
  /** Record payment, filled in with what is still to be paid. */
  advanceHref: string;
  invoicing: {
    noun: string;
    currencyCode: string;
    minorUnit: number;
    amountsIncludeTax: boolean;
    amounts: { ordered: AmountBreakdown; invoiced: AmountBreakdown; inDraft: AmountBreakdown; remaining: AmountBreakdown };
    initial: { mode: OrderInvoiceMode; value: string; amountIncludesVat: boolean };
  };
}) {
  const router = useRouter();
  const canCreate = useActionPermission("create");
  const canEdit = useActionPermission("edit");
  const canApprove = useActionPermission("approve");
  const status = documentStatus;
  const b = `/b/${businessId}`;
  const preview = useCallback(
    (choice: Parameters<typeof previewPurchaseProformaInvoiceAction>[2]) => previewPurchaseProformaInvoiceAction(businessId, proformaId, choice),
    [businessId, proformaId],
  );
  const create = useCallback(async (choice: Parameters<typeof copyPurchaseProformaToInvoiceAction>[2]) => {
    const result = await copyPurchaseProformaToInvoiceAction(businessId, proformaId, choice);
    return { error: result.error, href: result.href };
  }, [businessId, proformaId]);

  async function reopen() {
    const result = await reopenPurchaseProformaAction(businessId, proformaId);
    if (result.error) return toast.error(result.error);
    broadcastLiveRefresh();
    toast.success("Supplier pro forma reopened");
    router.refresh();
  }

  return (
    <TradeDocumentViewActions
      businessId={businessId}
      documentId={proformaId}
      documentNumber={proformaNumber}
      kind="purchase-proforma"
      documentType="Supplier pro forma"
      basePath="/purchases/proformas"
      editable={status === "draft" || status === "sent"}
      emailDefaults={emailDefaults}
      autoOpenEmail={autoOpenEmail}
      duplicate={() => duplicatePurchaseProformaAction(businessId, proformaId)}
      menuItems={
        <>
          {(status === "sent" || status === "invoiced") && canCreate && (
            <DropdownMenuItem permission="create" asChild>
              <Link href={advanceHref}>
                <Banknote className="size-4" /> Record payment
              </Link>
            </DropdownMenuItem>
          )}
          {status === "invoiced" && !invoiceLive && canEdit && (
            <DropdownMenuItem permission="edit" onSelect={() => void reopen()}>
              <RotateCcw className="size-4" /> Reopen
            </DropdownMenuItem>
          )}
        </>
      }
      close={status === "sent" ? {
        label: "Mark as invoiced",
        description: "Use this when the supplier's tax invoice was recorded another way. The pro forma stays for reference.",
        icon: "check",
        run: () => markPurchaseProformaInvoicedAction(businessId, proformaId),
        success: "Supplier pro forma marked as invoiced",
      } : undefined}
      cancel={status === "draft" || status === "sent" ? {
        label: "Cancel pro forma",
        description: "The supplier pro forma will be kept as cancelled. Payments made against it are not changed.",
        run: () => cancelPurchaseProformaAction(businessId, proformaId),
        success: "Supplier pro forma cancelled",
      } : undefined}
      deleteDraft={status === "draft" ? {
        description: "This permanently removes the draft supplier pro forma.",
        run: () => deletePurchaseProformaAction(businessId, proformaId),
        success: "Draft supplier pro forma deleted",
      } : undefined}
      issue={status === "draft" && canApprove ? {
        label: "Record pro forma",
        icon: Send,
        permission: "approve",
        run: () => issuePurchaseProformaAction(businessId, proformaId),
        success: () => "Supplier pro forma recorded",
      } : undefined}
      extraButtons={status === "sent" && canCreate ? (
        <ConvertOrderDialog
          currencyCode={invoicing.currencyCode}
          minorUnit={invoicing.minorUnit}
          amountsIncludeTax={invoicing.amountsIncludeTax}
          amounts={invoicing.amounts}
          preview={preview}
          create={create}
          initial={invoicing.initial}
          noun={invoicing.noun}
          triggerLabel="Copy to purchase invoice"
          submitLabel="Continue"
        />
      ) : undefined}
      linked={linkedInvoice ? { href: `${b}/purchases/invoices/${linkedInvoice.id}`, label: `Invoice: ${linkedInvoice.number}`, icon: ReceiptText } : undefined}
    />
  );
}
