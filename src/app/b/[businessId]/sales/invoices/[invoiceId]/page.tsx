import { DOCUMENT_WORDS } from "@/modules/documents/document-words";
import { DocumentFactLine } from "@/modules/documents/document-fact-line";
import { documentFacts } from "@/modules/documents/document-facts";
import { HeldCheques } from "@/modules/banking/held-cheques";
import { listHeldCheques } from "@/modules/banking/invoice-cheques";
import { CustomerChangedNotice } from "@/components/documents/customer-changed-notice";
import { customerDetailsChanged } from "@/modules/documents/buyer-details-service";
import { VatChargedNotice } from "@/modules/tax/vat-charged-notice";
import { DetourLink } from "@/components/detour-link";
import { PageHeader } from "@/components/page-header";
import { attachmentsTab } from "@/modules/attachments/attachments-tab";
import { notFound } from "next/navigation";
import { requireModule } from "@/core/permissions/require-module";
import { hasActionPermission } from "@/core/permissions/permissions";
import { formatDate, formatMoney, getCurrencyMinorUnit } from "@/core/format";
import { getInvoice } from "@/modules/sales-invoices/invoice-service";
import { deliverableLines } from "@/modules/inventory/stock-document-form-data";
import { deliveryLinkRights } from "@/modules/documents/engine/delivery-links";
import { AddDeliveriesButton, RemoveDeliveryButton } from "@/modules/inventory/delivery-links-ui";
import { getCorrectionLinks, moneyAfterCancelling } from "@/modules/documents/engine/cancel-or-correct";
import { DocumentStatusBadge, PaymentStatusBadge } from "@/modules/sales-invoices/invoice-status";
import { InvoiceViewActions } from "@/modules/sales-invoices/invoice-view-actions";
import { getLatestApprovalForEntity } from "@/modules/approvals/approval-service";
import { DocumentApprovalBanner } from "@/components/approvals/document-approval-banner";
import { buildDocumentEmailContext, buildDocumentEmailDefaults } from "@/modules/email/email-defaults";
import type { FlowStep } from "@/components/documents/document-flow-stepper";
import { LessNotes } from "@/components/documents/less-notes";
import { DocumentDetails } from "@/components/documents/document-details";
import { RelatedDocuments } from "@/components/documents/related-documents";
import { InvoiceCorrectionNotice, VoidInvoiceTotal } from "@/components/documents/invoice-correction-notice";
import { goodsFlowStep, madeFromStep, paymentFlowStep, proformaFlowStep, waitsForDelivery } from "@/components/documents/flow-steps";
import { DocumentJournalEntries } from "@/modules/accounting/components/document-journal-entries";
import { Breadcrumbs } from "@/components/breadcrumbs";
import { listPartyCredits } from "@/modules/settlement/party-credit-service";
import { PartyCreditBanner } from "@/modules/settlement/party-credit-banner";
import { getDocumentViewData } from "@/modules/document-templates/document-data-extractor";
import { DocumentViewLayout } from "@/modules/document-templates/components/document-view-layout";
import { EInvoiceAttentionNotice, EInvoiceHeaderBadge, eInvoiceViewTab } from "@/modules/einvoicing/ui/einvoice-tab";
import { eInvoiceSourceLock, getEInvoicePanel, savedDraftMissing } from "@/modules/einvoicing/einvoice-service";
import { MissingDetailsLine } from "@/modules/einvoicing/ui/missing-details";
import { DocumentHistory } from "@/modules/history/components/document-history";
import { LinkedProformas } from "@/modules/proformas/linked-proformas";
import { listSalesProformasFor } from "@/modules/sales-proformas/proforma-service";

export default async function InvoiceViewPage({ params }: { params: Promise<{ businessId: string; invoiceId: string }> }) {
  const { businessId, invoiceId } = await params;
  const { user, access } = await requireModule(businessId, "sales");
  const record = getInvoice(businessId, user.id, invoiceId);
  if (!record) notFound();
  const { invoice, customer, lines } = record;
  const corrections = getCorrectionLinks(businessId, user.id, "sales", invoiceId);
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

  const facts = documentFacts(businessId, user.id, "sales-invoice", invoiceId);
  const flowSteps: (FlowStep | null)[] = [
    madeFromStep("quote", "Sales quote", record.linkedQuote && { number: record.linkedQuote.quote_number, status: record.linkedQuote.document_status, href: `/b/${businessId}/sales/quotes/${record.linkedQuote.id}` }),
    madeFromStep("order", "Sales order", record.linkedOrder && { number: record.linkedOrder.order_number, status: record.linkedOrder.document_status, href: `/b/${businessId}/sales/orders/${record.linkedOrder.id}` }),
    proformaFlowStep(proformas, "sales", businessId, formatMoney),
    goodsFlowStep(record.deliveryNotes.map((note) => ({ ...note, href: `/b/${businessId}/sales/delivery-notes/${note.id}` })), { kind: "delivery", complete: lines.every((line) => !waitsForDelivery(line) || line.remainingToDeliverMicros === 0) }),
    { key: "invoice", label: "Sales invoice", documentNumber: invoice.invoiceNumber, state: "current" },
    paymentFlowStep(record.receipts.map((receipt) => ({ id: receipt.id, number: receipt.receiptNumber, href: `/b/${businessId}/sales/receipts/${receipt.id}` })), { label: "Receipt", many: "receipts", paymentStatus: record.paymentStatus }),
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
  const eInvoiceLock = eInvoiceSourceLock(businessId, user.id, "sales_invoice", invoice.id);
  const eInvoiceTab = eInvoiceViewTab({ businessId, panel: eInvoice, sourceType: "sales_invoice", sourceId: invoice.id, number: invoice.invoiceNumber, editHref: `/b/${businessId}/sales/invoices/${invoice.id}/edit` });
  return (
    <div className="page-container">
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
          {record.paymentStatus ? <PaymentStatusBadge status={record.paymentStatus} /> : <DocumentStatusBadge status={invoice.documentStatus} />}
          <EInvoiceHeaderBadge panel={eInvoice} />
        </>}
        meta={<>
          <p className="mt-2 text-base font-medium">
            <DetourLink href={`/b/${businessId}/customers/${customer.id}`} className="hover:text-primary hover:underline transition-colors">
              {customer.name}
            </DetourLink>
          </p>
          <DocumentFactLine businessId={businessId} userId={user.id} kind="sales-invoice" id={invoiceId} facts={facts} edits={record.edits}>
            {`Invoice date: ${formatDate(invoice.invoiceDate)}`}
            {invoice.dueDate && `Due: ${formatDate(invoice.dueDate)}`}
          </DocumentFactLine>
          <div className="mt-3 flex flex-wrap items-baseline gap-x-5 gap-y-1">
            {invoice.documentStatus === "void" ? (
              <VoidInvoiceTotal
                total={formatMoney(invoice.totalMinor, currency)}
                reason={corrections.reason}
                reversal={record.reversalJournal && canViewAccounting ? { number: record.reversalJournal.entryNumber, href: `/b/${businessId}/accounting/journal/${record.reversalJournal.id}` } : null}
              />
            ) : (
              <>
                <span className="money text-xl font-semibold">{formatMoney(invoice.totalMinor, currency)}</span>
                <LessNotes kind="credit" notes={record.lessNotes} currency={currency} />
                {invoice.documentStatus === "posted" ? (
                  <span className="money text-sm text-muted-foreground">{DOCUMENT_WORDS.balanceDue} <strong className="font-semibold text-foreground">{formatMoney(record.balanceMinor, currency)}</strong></span>
                ) : null}
              </>
            )}
          </div>
          <HeldCheques cheques={listHeldCheques(businessId, user.id, "sales_invoice_id", invoiceId).get(invoiceId)} direction="receivable" className="money mt-2 text-sm text-muted-foreground" />
          {eInvoiceLock && invoice.documentStatus === "posted" && record.cancelledBy.length === 0 && <p className="mt-2 text-sm text-muted-foreground">{eInvoiceLock}</p>}
        </>}
      >
        <InvoiceViewActions businessId={businessId} invoiceId={invoice.id} invoiceNumber={invoice.invoiceNumber} documentStatus={invoice.documentStatus} balanceMinor={record.balanceMinor} canAddDeliveries={deliveryRights.add} goodsToDeliver={invoice.documentStatus === "posted" && record.cancelledBy.length === 0 && deliverableLines(businessId, user.id, { invoiceId }).length > 0} journalEntryId={record.journal?.id ?? null} reversalJournalEntryId={record.reversalJournal?.id ?? null} emailDefaults={emailDefaults} cancelledState={record.cancelledBy.length === 0 ? "live" : corrections.replacedBy ? "corrected" : "cancelled"} eInvoiceLock={eInvoiceLock} />
      </PageHeader>
      <div className="mb-5">
        <DocumentApprovalBanner
          businessId={businessId}
          currentUserId={user.id}
          isAdmin={access.membership.role === "administrator"}
          approval={getLatestApprovalForEntity(businessId, user.id, "sales_invoice", invoice.id)}
        />
      </div>
      {invoice.documentStatus !== "void" && <VatChargedNotice businessId={businessId} userId={user.id} document="invoice" date={invoice.taxDate} lines={record.lines} />}
      <InvoiceCorrectionNotice cancelledBy={record.cancelledBy} money={moneyAfterCancelling(businessId, user.id, "sales", invoiceId, record.cancelledBy)} noteLabel="credit note" notesPath={`/b/${businessId}/sales/credit-notes`} invoicesPath={`/b/${businessId}/sales/invoices`} links={corrections} />
      {record.cancelledBy.length === 0 && customerDetailsChanged(businessId, user.id, "sales_invoice", invoiceId) && <CustomerChangedNotice businessId={businessId} source="sales_invoice" documentId={invoiceId} />}
      <EInvoiceAttentionNotice panel={eInvoice} />
      <MissingDetailsLine businessId={businessId} missing={savedDraftMissing(businessId, user.id, "sales_invoice", invoiceId)} editHref={`/b/${businessId}/sales/invoices/${invoiceId}/edit`} className="no-print mb-4" />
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
        <DocumentDetails flow={flowSteps} madeBy={facts.madeBy}>
          <RelatedDocuments
            title="Receipts"
            numberLabel="Receipt"
            basePath={`/b/${businessId}/sales/receipts`}
            rows={record.receipts.map((receipt) => ({ id: receipt.id, number: receipt.receiptNumber, date: receipt.date, reference: receipt.reference, allocatedMinor: receipt.allocatedMinor }))}
            columns={["reference", "allocated"]}
            currency={currency}
          />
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
            actions={record.deliveryNotes.length > 0 && deliveryRights.add ? <AddDeliveriesButton businessId={businessId} kind="delivery-note" invoiceId={invoiceId} /> : undefined}
          />
          <LinkedProformas businessId={businessId} side="sales" rows={proformas} />
          <DocumentJournalEntries businessId={businessId} userId={user.id} sources={[{ type: "sales_invoice", id: invoiceId }]} />
          <DocumentHistory businessId={businessId} userId={user.id} type="sales_invoice" id={invoiceId} />
        </DocumentDetails>
      </DocumentViewLayout>
    </div>
  );
}

