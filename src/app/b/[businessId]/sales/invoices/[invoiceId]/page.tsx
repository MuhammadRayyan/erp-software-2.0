import { PageHeader } from "@/components/page-header";
import { attachmentsTab } from "@/modules/attachments/attachments-tab";
import Link from "@/components/ui/link";
import { notFound } from "next/navigation";
import { NoticeToast } from "@/components/notice-toast";
import { requireModule } from "@/core/permissions/require-module";
import { hasActionPermission } from "@/core/permissions/permissions";
import { formatDate, formatMoney, getCurrencyMinorUnit } from "@/core/format";
import { getInvoice } from "@/modules/sales-invoices/invoice-service";
import { deliverableLines } from "@/modules/inventory/stock-document-form-data";
import { deliveryLinkRights } from "@/modules/documents/engine/delivery-links";
import { AddDeliveriesButton, RemoveDeliveryButton } from "@/modules/inventory/delivery-links-ui";
import { canVoidInvoice, getInvoiceReissueLinks, getReissuePlan } from "@/modules/sales-invoices/reissue-service";
import { DocumentStatusBadge, PaymentStatusBadge } from "@/modules/sales-invoices/invoice-status";
import { InvoiceViewActions } from "@/modules/sales-invoices/invoice-view-actions";
import { getLatestApprovalForEntity } from "@/modules/approvals/approval-service";
import { DocumentApprovalBanner } from "@/components/approvals/document-approval-banner";
import { buildDocumentEmailContext, buildDocumentEmailDefaults } from "@/modules/email/email-defaults";
import type { FlowStep } from "@/components/documents/document-flow-stepper";
import { DocumentDetails } from "@/components/documents/document-details";
import { RelatedDocuments } from "@/components/documents/related-documents";
import { CancelledWithNotes } from "@/components/documents/cancelled-with-notes";
import { proformaFlowStep, settlementFlowStep, withStepBefore } from "@/components/documents/flow-steps";
import { DocumentJournalEntries } from "@/modules/accounting/components/document-journal-entries";
import { Breadcrumbs } from "@/components/breadcrumbs";
import { listPartyCredits } from "@/modules/settlement/party-credit-service";
import { PartyCreditBanner } from "@/modules/settlement/party-credit-banner";
import { getDocumentViewData } from "@/modules/document-templates/document-data-extractor";
import { DocumentViewLayout } from "@/modules/document-templates/components/document-view-layout";
import { EInvoiceAttentionNotice, EInvoiceHeaderBadge, eInvoiceViewTab } from "@/modules/einvoicing/ui/einvoice-tab";
import { eInvoiceSourceLock, getEInvoicePanel } from "@/modules/einvoicing/einvoice-service";
import { AmendedBadge, PostingHistory } from "@/components/documents/posting-history";
import { Callout } from "@/components/ui/callout";
import { getTaxSettings } from "@/modules/tax/tax-settings-service";
import { LinkedProformas } from "@/modules/proformas/linked-proformas";
import { listSalesProformasFor } from "@/modules/sales-proformas/proforma-service";

export default async function InvoiceViewPage({ params, searchParams }: { params: Promise<{ businessId: string; invoiceId: string }>; searchParams: Promise<{ notice?: string; composeEmail?: string }> }) {
  const { businessId, invoiceId } = await params;
  const { notice, composeEmail } = await searchParams;
  const { user, access } = await requireModule(businessId, "sales");
  const record = getInvoice(businessId, user.id, invoiceId);
  if (!record) notFound();
  const { invoice, customer, lines } = record;
  const taxSettings = getTaxSettings(businessId, user.id);
  const reissueLinks = getInvoiceReissueLinks(businessId, user.id, invoiceId);
  const deliveryRights = deliveryLinkRights(businessId, user.id, "delivery-note", { documentStatus: invoice.documentStatus, cancelled: record.cancelledBy.length > 0 });
  const currency = invoice.currencyCode;
  const canViewAccounting = hasActionPermission(businessId, user.id, "accounting", "view");
  const proformas = listSalesProformasFor(businessId, user.id, "invoice", invoiceId);

  const viewBundle = getDocumentViewData(
    businessId,
    user.id,
    access.business.name,
    access.business.currency,
    "sales-invoice",
    invoiceId
  );

  const availableCredits = invoice.documentStatus === "posted" && record.balanceMinor > 0
    ? listPartyCredits(businessId, user.id, "customer", customer.id, { applicableToDocumentId: invoiceId }).filter((c) => c.currencyCode === currency)
    : [];

  const flowSteps: FlowStep[] = [
    {
      key: "quote",
      label: "Sales quote",
      documentNumber: record.linkedQuote?.quote_number,
      href: record.linkedQuote ? `/b/${businessId}/sales/quotes/${record.linkedQuote.id}` : undefined,
      statusLabel: record.linkedQuote?.document_status,
      state: record.linkedQuote ? "completed" : "skipped",
    },
    {
      key: "order",
      label: "Sales order",
      documentNumber: record.linkedOrder?.order_number,
      href: record.linkedOrder ? `/b/${businessId}/sales/orders/${record.linkedOrder.id}` : undefined,
      statusLabel: record.linkedOrder?.document_status,
      state: record.linkedOrder ? "completed" : "skipped",
    },
    {
      key: "invoice",
      label: "Sales invoice",
      documentNumber: invoice.invoiceNumber,
      statusLabel: invoice.documentStatus,
      state: "current",
    },
    settlementFlowStep({
      key: "settlement",
      label: "Payment & delivery",
      documentStatus: invoice.documentStatus,
      paymentStatus: record.paymentStatus,
      totalMinor: invoice.totalMinor,
      balanceMinor: record.balanceMinor,
      goods: access.modules.includes("inventory") && lines.some((l) => l.itemId)
        ? { done: lines.every((l) => !l.itemId || l.remainingToDeliverMicros === 0), doneLabel: "Delivered" }
        : null,
      detail:
        invoice.documentStatus === "posted"
          ? record.balanceMinor === 0
            ? "Full settlement"
            : `Balance: ${formatMoney(record.balanceMinor, currency)}`
          : undefined,
    }),
  ];

  const emailContext = buildDocumentEmailContext(
    access.business.name,
    "Invoice",
    {
      currencyCode: invoice.currencyCode,
      documentNumber: invoice.invoiceNumber,
      documentDate: invoice.invoiceDate,
      dueDate: invoice.dueDate,
      partyName: customer.name,
      totalMinor: invoice.totalMinor,
      documentStatus: invoice.documentStatus,
      balanceMinor: record.balanceMinor,
    },
    record.customer.email ?? ""
  );
  const emailDefaults = buildDocumentEmailDefaults(emailContext, emailContext.to, { businessId, userId: user.id });
  const eInvoice = getEInvoicePanel(businessId, user.id, "sales_invoice", invoice.id);
  const eInvoiceTab = eInvoiceViewTab({ businessId, panel: eInvoice, sourceType: "sales_invoice", sourceId: invoice.id, editHref: `/b/${businessId}/sales/invoices/${invoice.id}/edit` });
  return (
    <div className="page-container">
      <NoticeToast message={notice} />
      <Breadcrumbs
        businessId={businessId}
        items={[
          { label: "Sales invoices", href: `/b/${businessId}/sales/invoices` },
          { label: invoice.invoiceNumber },
        ]}
      />
      <PageHeader
        stacked
        title={invoice.invoiceNumber}
        titleClassName="tabular"
        badges={<>
          <DocumentStatusBadge status={invoice.documentStatus} />
          {record.paymentStatus && <PaymentStatusBadge status={record.paymentStatus} />}
          <AmendedBadge journals={record.amendmentJournals} />
          <EInvoiceHeaderBadge panel={eInvoice} />
        </>}
        meta={<>
          <p className="mt-2 text-base font-medium">
            <Link href={`/b/${businessId}/customers/${customer.id}`} className="hover:text-primary hover:underline transition-colors">
              {customer.name}
            </Link>
          </p>
          <p className="mt-1 text-sm text-muted-foreground">Invoice date: {formatDate(invoice.invoiceDate)}{invoice.dueDate ? ` · Due: ${formatDate(invoice.dueDate)}` : ""}</p>
          <div className="mt-3 flex flex-wrap items-baseline gap-x-5 gap-y-1">
            {invoice.documentStatus === "void" ? (
              <>
                <span className="money text-xl font-semibold line-through text-muted-foreground">{formatMoney(invoice.totalMinor, currency)}</span>
                <span className="text-sm font-semibold text-danger">
                  Voided · 0.00 balance
                  {record.reversalJournal && canViewAccounting ? (
                    <> (Reversal: <Link href={`/b/${businessId}/accounting/journal/${record.reversalJournal.id}`} className="underline hover:text-danger/80">{record.reversalJournal.entryNumber}</Link>)</>
                  ) : (
                    " (reversed)"
                  )}
                </span>
              </>
            ) : (
              <>
                <span className="money text-xl font-semibold">{formatMoney(invoice.totalMinor, currency)}</span>
                {invoice.documentStatus === "posted" ? (
                  <span className="money text-sm text-muted-foreground">Balance <strong className="font-semibold text-foreground">{formatMoney(record.balanceMinor, currency)}</strong></span>
                ) : null}
              </>
            )}
          </div>
        </>}
      >
        <InvoiceViewActions businessId={businessId} invoiceId={invoice.id} invoiceNumber={invoice.invoiceNumber} documentStatus={invoice.documentStatus} balanceMinor={record.balanceMinor} deliveryLocked={record.deliveryLock !== null} canAddDeliveries={deliveryRights.add} goodsToDeliver={invoice.documentStatus === "posted" && deliverableLines(businessId, user.id, { invoiceId }).length > 0} journalEntryId={record.journal?.id ?? null} reversalJournalEntryId={record.reversalJournal?.id ?? null} emailDefaults={emailDefaults} autoOpenEmail={composeEmail === "1"} hasCredits={record.creditNotes.some((note) => note.issued && note.status === "posted")} eInvoiceLock={eInvoiceSourceLock(businessId, user.id, "sales_invoice", invoice.id)} reissuePlan={invoice.documentStatus === "posted" ? getReissuePlan(businessId, user.id, invoice.id) : null} voidable={invoice.documentStatus === "posted" && canVoidInvoice(businessId, user.id, invoice.id)} />
      </PageHeader>
      <div className="mb-5">
        <DocumentApprovalBanner
          businessId={businessId}
          currentUserId={user.id}
          isAdmin={access.membership.role === "administrator"}
          approval={getLatestApprovalForEntity(businessId, user.id, "sales_invoice", invoice.id)}
        />
      </div>
      {invoice.taxMinor > 0 && invoice.documentStatus !== "void" && (!taxSettings.vatRegistered || (taxSettings.vatRegistrationEffectiveDate && invoice.taxDate < taxSettings.vatRegistrationEffectiveDate)) && (
        <Callout tone="warning" className="mb-5">
          {taxSettings.vatRegistered
            ? `This invoice charges VAT but is dated before the VAT registration date (${formatDate(taxSettings.vatRegistrationEffectiveDate!)}).`
            : "This invoice charges VAT, but the business is not VAT-registered."}{" "}
          Check <Link href={`/b/${businessId}/settings/tax`} className="font-medium text-primary hover:underline">Settings → Tax</Link>, or use a no-VAT tax code.
        </Callout>
      )}
      {(record.cancelledBy.length > 0 || reissueLinks.replacedBy || reissueLinks.replaces) && (
        <Callout className="mb-5">
          {record.cancelledBy.length > 0 && <CancelledWithNotes notes={record.cancelledBy} noteLabel="credit note" basePath={`/b/${businessId}/sales/credit-notes`} />}
          {reissueLinks.replacedBy ? (
            <>Re-issued as <Link href={`/b/${businessId}/sales/invoices/${reissueLinks.replacedBy.id}`} className="font-medium text-primary hover:underline">{reissueLinks.replacedBy.invoiceNumber}</Link>{reissueLinks.voidReason ? ` · ${reissueLinks.voidReason}` : ""}</>
          ) : reissueLinks.replaces ? (
            <>Replaces <Link href={`/b/${businessId}/sales/invoices/${reissueLinks.replaces.id}`} className="font-medium text-primary hover:underline">{reissueLinks.replaces.invoiceNumber}</Link>{reissueLinks.replaces.voidReason ? ` · ${reissueLinks.replaces.voidReason}` : ""}</>
          ) : null}
        </Callout>
      )}
      <EInvoiceAttentionNotice panel={eInvoice} />
      {availableCredits.length > 0 && (
        <PartyCreditBanner
          businessId={businessId}
          side="customer"
          documentId={invoiceId}
          documentNumber={invoice.invoiceNumber}
          balanceMinor={record.balanceMinor}
          currencyCode={currency}
          minorUnit={getCurrencyMinorUnit(currency)}
          credits={availableCredits.map((c) => ({ kind: c.kind, sourceId: c.sourceId, number: c.number, date: c.date, currencyCode: c.currencyCode, unallocatedMinor: c.unallocatedMinor }))}
        />
      )}
      <DocumentViewLayout
        data={viewBundle.data}
        settings={viewBundle.settings}
        variant={viewBundle.variant}
        pdfUrl={viewBundle.pdfUrl}
        templatePicker={viewBundle.templatePicker}
        documentNumber={invoice.invoiceNumber}
        extraTabs={[...(eInvoiceTab ? [eInvoiceTab] : []), ...attachmentsTab(businessId, user.id, access, "sales_invoice", invoiceId)]}
      >
        <DocumentDetails flow={withStepBefore(flowSteps, "invoice", proformaFlowStep(proformas, "sales", businessId, formatMoney))}>
          <PostingHistory businessId={businessId} journals={record.amendmentJournals} linkJournals={canViewAccounting} />
          <RelatedDocuments
            title="Credit notes"
            numberLabel="Credit note"
            basePath={`/b/${businessId}/sales/credit-notes`}
            rows={record.creditNotes.map((note) => ({ ...note, amountMinor: note.totalMinor }))}
            columns={["status", "amount", "allocated"]}
            currency={currency}
          />
          <RelatedDocuments
            title="Delivery notes"
            numberLabel="Delivery note"
            basePath={`/b/${businessId}/sales/delivery-notes`}
            rows={record.deliveryNotes.map(({ removable, ...delivery }) => ({ ...delivery, action: removable && deliveryRights.remove ? <RemoveDeliveryButton businessId={businessId} kind="delivery-note" invoiceId={invoiceId} delivery={delivery} /> : undefined }))}
            columns={["status"]}
            actions={deliveryRights.add ? <AddDeliveriesButton businessId={businessId} kind="delivery-note" invoiceId={invoiceId} /> : undefined}
          />
          <RelatedDocuments
            title="Receipts"
            numberLabel="Receipt"
            basePath={`/b/${businessId}/sales/receipts`}
            rows={record.receipts.map((receipt) => ({ id: receipt.id, number: receipt.receiptNumber, date: receipt.date, reference: receipt.reference, allocatedMinor: receipt.allocatedMinor }))}
            columns={["reference", "allocated"]}
            currency={currency}
          />
          <LinkedProformas businessId={businessId} side="sales" rows={proformas} />
          <DocumentJournalEntries businessId={businessId} userId={user.id} sources={[{ type: "sales_invoice", id: invoiceId }]} />
        </DocumentDetails>
      </DocumentViewLayout>
    </div>
  );
}

