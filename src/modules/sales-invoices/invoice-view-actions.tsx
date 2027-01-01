"use client";

import { AddDeliveriesDialog } from "@/modules/inventory/delivery-links-ui";
import { AddDeliveriesMenuItem, StockDocumentMenuItem } from "@/modules/inventory/stock-document-menu-item";
import { useCallback, useState } from "react";
import { DetourLink } from "@/components/detour-link";
import Link from "@/components/ui/link";
import { Ban, BookOpenText, CircleDollarSign } from "lucide-react";
import { Button } from "@/components/ui/button";
import { DropdownMenuItem } from "@/components/ui/dropdown-menu";
import type { DocumentStatus } from "./invoice-service";
import { DocumentViewActions } from "@/components/document-view-actions";
import { DocumentEmailDialog } from "@/modules/email/email-compose-lazy";
import type { DocumentEmailDefaults } from "@/modules/email/email-compose-dialog";
import { useActionPermission } from "@/components/permissions-provider";
import { useDocumentSteps } from "@/components/documents/use-document-steps";
import type { StepName } from "@/modules/documents/document-steps";
import { CancelInvoiceDialog } from "@/components/documents/cancel-invoice-lazy";
import { RecordPaymentSheet } from "@/components/documents/record-payment-sheet";
import { useOpenedBy } from "@/hooks/use-opened-by";
import { COMPOSE_EMAIL } from "@/lib/open-window";
import { toast } from "@/lib/toast";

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
  /** Whether credit notes cancel it in full already, and whether it has its corrected copy. */
  cancelledState: "live" | "cancelled" | "corrected";
  /** Set when the e-invoice is queued (module on), sent or accepted: editing and voiding are blocked. */
  eInvoiceLock?: string | null;
}) {
  const { offered, stepOf, hintOf, run, page, listHref } = useDocumentSteps(businessId, "sales-invoice");
  const canViewAccounting = useActionPermission("view", "accounting");
  const [emailOpen, setEmailOpen] = useState(false);
  const [posting, setPosting] = useState(false);
  const [paymentOpen, setPaymentOpen] = useState(false);
  const [addDeliveriesOpen, setAddDeliveriesOpen] = useState(false);
  const [cancelOpen, setCancelOpen] = useState(false);
  const has = (name: StepName) => offered(name, documentStatus);
  const live = cancelledState === "live";
  // A list or link from before the credit note still asks for the email window.
  const notToEmail = useCallback(() => void toast.error(`${invoiceNumber} is cancelled with a credit note. Email the credit note instead.`), [invoiceNumber]);
  useOpenedBy(COMPOSE_EMAIL, live ? undefined : notToEmail);
  // Cancelled in full, all that is left to make is its corrected copy; the dialog says what this person may do.
  const ending: StepName | null = live && has("cancelInvoice") ? "cancelInvoice" : cancelledState === "cancelled" && has("correctedCopy") ? "correctedCopy" : null;
  const credit = live && has("credit") ? stepOf("credit") : null;
  const showReceive = has("pay") && balanceMinor > 0;
  const issue = stepOf("issue");

  const handlePost = async () => {
    setPosting(true);
    await run("issue", invoiceId);
    setPosting(false);
  };

  return (
    <>
      <DocumentViewActions
        documentNumber={invoiceNumber}
        editHref={has("edit") && live && !eInvoiceLock ? `${page(invoiceId)}/edit` : undefined}
        pdfHref={`/api/businesses/${businessId}/documents/sales-invoice/${invoiceId}/pdf`}
        onEmail={has("email") && live ? () => setEmailOpen(true) : undefined}
        onDuplicate={has("duplicate") ? async () => { await run("duplicate", invoiceId); } : undefined}
        onDelete={has("deleteDraft") ? {
          label: stepOf("deleteDraft").label,
          description: stepOf("deleteDraft").asks!.description,
          action: async () => run("deleteDraft", invoiceId, { quiet: true, after: listHref }),
        } : undefined}
        hint={hintOf(documentStatus)}
        extraPrimaryActions={
          has("issue") || showReceive ? (
            <>
              {has("issue") && (
                <Button onClick={handlePost} loading={posting} className="gap-1.5">
                  <issue.icon className="size-4" /> {issue.label}
                </Button>
              )}
              {showReceive && (
                <Button onClick={() => setPaymentOpen(true)}>
                  <CircleDollarSign className="size-4" /> {stepOf("pay").label}
                </Button>
              )}
            </>
          ) : undefined
        }
        extraActions={
          credit || goodsToDeliver || canAddDeliveries || (canViewAccounting && (journalEntryId || reversalJournalEntryId)) ? (
            <>
              {credit && <DropdownMenuItem asChild><DetourLink back="cancel" href={`/b/${businessId}${credit.form!(invoiceId)}`}><credit.icon className="size-4" /> {credit.label}</DetourLink></DropdownMenuItem>}
              {goodsToDeliver && <StockDocumentMenuItem kind="delivery-note" businessId={businessId} source={{ invoiceId }} />}
              {canAddDeliveries && <AddDeliveriesMenuItem kind="delivery-note" onSelect={() => setAddDeliveriesOpen(true)} />}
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
      {cancelOpen && <CancelInvoiceDialog businessId={businessId} side="sales" invoiceId={invoiceId} invoiceNumber={invoiceNumber} onClose={() => setCancelOpen(false)} />}
      {addDeliveriesOpen && <AddDeliveriesDialog businessId={businessId} kind="delivery-note" invoiceId={invoiceId} onClose={() => setAddDeliveriesOpen(false)} />}
      {showReceive ? (
        <RecordPaymentSheet businessId={businessId} kind="receipt" documentId={invoiceId} open={paymentOpen} onOpenChange={setPaymentOpen} />
      ) : null}
    </>
  );
}
