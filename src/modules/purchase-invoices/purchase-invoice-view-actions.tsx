"use client";

import { AddDeliveriesDialog } from "@/modules/inventory/delivery-links-ui";
import { AddDeliveriesMenuItem, StockDocumentMenuItem } from "@/modules/inventory/stock-document-menu-item";
import { useState } from "react";
import { DetourLink } from "@/components/detour-link";
import Link from "@/components/ui/link";
import { Ban, BookOpenText, CircleDollarSign } from "lucide-react";
import { Button } from "@/components/ui/button";
import { DropdownMenuItem } from "@/components/ui/dropdown-menu";
import type { PurchaseInvoiceStatus } from "./purchase-invoice-service";
import { DocumentViewActions } from "@/components/document-view-actions";
import { useActionPermission } from "@/components/permissions-provider";
import { useDocumentSteps } from "@/components/documents/use-document-steps";
import type { StepName } from "@/modules/documents/document-steps";
import { CancelInvoiceDialog } from "@/components/documents/cancel-invoice-lazy";
import { RecordPaymentSheet } from "@/components/documents/record-payment-sheet";

export function PurchaseInvoiceViewActions({
  businessId, invoiceId, name, documentStatus, balanceMinor, journalEntryId, reversalJournalEntryId, cancelledState, canAddDeliveries, goodsToReceive
}: {
  businessId: string; invoiceId: string; /** What it is called: the supplier's number, or ours. */
  name: string; documentStatus: PurchaseInvoiceStatus; balanceMinor: number; journalEntryId: string | null; reversalJournalEntryId?: string | null;
  /** Whether debit notes cancel it in full already, and whether it has its corrected copy. */
  cancelledState: "live" | "cancelled" | "corrected";
  /** Goods receipts can be put on it. */
  canAddDeliveries: boolean;
  /** Something on the bill has not been received yet. */
  goodsToReceive: boolean;
}) {
  const { question, offered, stepOf, hintOf, run, page, listHref } = useDocumentSteps(businessId, "purchase-invoice");
  const canViewAccounting = useActionPermission("view", "accounting");
  const [posting, setPosting] = useState(false);
  const [paymentOpen, setPaymentOpen] = useState(false);
  const [addDeliveriesOpen, setAddDeliveriesOpen] = useState(false);
  const [cancelOpen, setCancelOpen] = useState(false);
  const has = (name: StepName) => offered(name, documentStatus);
  const live = cancelledState === "live";
  // Cancelled in full, all that is left to make is its corrected copy; the dialog says what this person may do.
  const ending: StepName | null = live && has("cancelInvoice") ? "cancelInvoice" : cancelledState === "cancelled" && has("correctedCopy") ? "correctedCopy" : null;
  const credit = live && has("credit") ? stepOf("credit") : null;
  const showRecordPayment = has("pay") && balanceMinor > 0;
  const issue = stepOf("issue");

  const handlePost = async () => {
    setPosting(true);
    await run("issue", invoiceId);
    setPosting(false);
  };

  return (
    <>
    {question}
    <DocumentViewActions
      documentNumber={name}
      // A paid bill can still be corrected (as a sales invoice can); the service refuses lowering it below what was paid.
      editHref={has("edit") && live ? `${page(invoiceId)}/edit` : undefined}
      pdfHref={`/api/businesses/${businessId}/documents/purchase-invoice/${invoiceId}/pdf`}
      onDuplicate={has("duplicate") ? async () => { await run("duplicate", invoiceId); } : undefined}
      onDelete={has("deleteDraft") ? {
        label: stepOf("deleteDraft").label,
        description: stepOf("deleteDraft").asks!.description,
        action: async () => run("deleteDraft", invoiceId, { quiet: true, after: listHref }),
      } : undefined}
      hint={hintOf(documentStatus)}
        extraPrimaryActions={
        has("issue") || showRecordPayment ? (
          <>
            {has("issue") && (
              <Button onClick={handlePost} loading={posting} className="gap-1.5">
                <issue.icon className="size-4" /> {issue.label}
              </Button>
            )}
            {showRecordPayment && (
              <Button onClick={() => setPaymentOpen(true)}>
                <CircleDollarSign className="size-4" /> {stepOf("pay").label}
              </Button>
            )}
          </>
        ) : undefined
      }
      extraActions={
        credit || goodsToReceive || canAddDeliveries || (canViewAccounting && (journalEntryId || reversalJournalEntryId)) ? (
          <>
            {credit && <DropdownMenuItem asChild><DetourLink back="cancel" href={`/b/${businessId}${credit.form!(invoiceId)}`}><credit.icon className="size-4" /> {credit.label}</DetourLink></DropdownMenuItem>}
            {goodsToReceive && <StockDocumentMenuItem kind="goods-receipt" businessId={businessId} source={{ invoiceId }} />}
            {canAddDeliveries && <AddDeliveriesMenuItem kind="goods-receipt" onSelect={() => setAddDeliveriesOpen(true)} />}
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
      moreEndings={ending ? <DropdownMenuItem onSelect={() => setCancelOpen(true)}><Ban className="size-4" /> {stepOf(ending).label}</DropdownMenuItem> : undefined}
    />
    {cancelOpen && <CancelInvoiceDialog businessId={businessId} side="purchases" invoiceId={invoiceId} invoiceNumber={name} onClose={() => setCancelOpen(false)} />}
    {addDeliveriesOpen && <AddDeliveriesDialog businessId={businessId} kind="goods-receipt" invoiceId={invoiceId} onClose={() => setAddDeliveriesOpen(false)} />}
    {showRecordPayment ? (
      <RecordPaymentSheet businessId={businessId} kind="payment" documentId={invoiceId} open={paymentOpen} onOpenChange={setPaymentOpen} />
    ) : null}
    </>
  );
}
