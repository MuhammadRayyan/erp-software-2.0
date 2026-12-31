"use client";

import { CANCEL_OR_CORRECT } from "@/lib/undo-words";
import { DetourLink } from "@/components/detour-link";
import { AddDeliveriesDialog } from "@/modules/inventory/delivery-links-ui";
import { AddDeliveriesMenuItem, StockDocumentMenuItem } from "@/modules/inventory/stock-document-menu-item";
import { useState } from "react";
import Link from "@/components/ui/link";
import { Ban, BookOpenText, CircleDollarSign } from "lucide-react";
import { Button } from "@/components/ui/button";
import { DropdownMenuItem } from "@/components/ui/dropdown-menu";
import type { PurchaseInvoiceStatus } from "./purchase-invoice-service";
import { DocumentViewActions } from "@/components/document-view-actions";
import { useActionPermission } from "@/components/permissions-provider";
import { useDocumentSteps } from "@/components/documents/use-document-steps";
import type { StepName } from "@/modules/documents/document-steps";
import { CancelOrCorrectDialog } from "@/components/documents/cancel-or-correct-dialog";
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
  const { offered, stepOf, hintOf, run, page, listHref, may } = useDocumentSteps(businessId, "purchase-invoice");
  const canCreate = may("create");
  const canViewAccounting = useActionPermission("view", "accounting");
  const [posting, setPosting] = useState(false);
  const [paymentOpen, setPaymentOpen] = useState(false);
  const [addDeliveriesOpen, setAddDeliveriesOpen] = useState(false);
  const [cancelOpen, setCancelOpen] = useState(false);
  const has = (name: StepName) => offered(name, documentStatus);
  const live = cancelledState === "live";
  // Cancelled in full, all that is left to make is its corrected copy; the dialog says what this person may do.
  const showCancel = documentStatus === "posted" && (live ? has("correct") : cancelledState === "cancelled" && canCreate);
  const showRecordPayment = has("pay") && balanceMinor > 0;
  const issue = stepOf("issue");
  const note = stepOf("note");

  const handlePost = async () => {
    setPosting(true);
    await run("issue", invoiceId);
    setPosting(false);
  };

  return (
    <>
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
        goodsToReceive || canAddDeliveries || (has("note") && live) || (canViewAccounting && (journalEntryId || reversalJournalEntryId)) ? (
          <>
            {goodsToReceive && <StockDocumentMenuItem kind="goods-receipt" businessId={businessId} source={{ invoiceId }} />}
            {canAddDeliveries && <AddDeliveriesMenuItem kind="goods-receipt" onSelect={() => setAddDeliveriesOpen(true)} />}
            {has("note") && live && (
              <DropdownMenuItem asChild>
                <DetourLink back="cancel" href={`/b/${businessId}${note.form!(invoiceId)}`}><note.icon className="size-4" /> {note.label}</DetourLink>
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
      moreEndings={showCancel ? <DropdownMenuItem onSelect={() => setCancelOpen(true)}><Ban className="size-4" /> {CANCEL_OR_CORRECT}</DropdownMenuItem> : undefined}
    />
    {cancelOpen && <CancelOrCorrectDialog businessId={businessId} side="purchases" invoiceId={invoiceId} invoiceNumber={name} onClose={() => setCancelOpen(false)} />}
    {addDeliveriesOpen && <AddDeliveriesDialog businessId={businessId} kind="goods-receipt" invoiceId={invoiceId} onClose={() => setAddDeliveriesOpen(false)} />}
    {showRecordPayment ? (
      <RecordPaymentSheet businessId={businessId} kind="payment" documentId={invoiceId} open={paymentOpen} onOpenChange={setPaymentOpen} />
    ) : null}
    </>
  );
}
