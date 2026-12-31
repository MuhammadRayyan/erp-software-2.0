import { supplierPaperTab } from "@/modules/attachments/supplier-paper-tab";
import { documentTitle, isDraftNumber } from "@/lib/document-name";
import { purchaseDocumentName } from "@/modules/documents/engine/purchase-document-name";
import { DOCUMENT_WORDS } from "@/modules/documents/document-words";
import { DocumentFactLine } from "@/modules/documents/document-fact-line";
import { documentFacts } from "@/modules/documents/document-facts";
import { HeldCheques } from "@/modules/banking/held-cheques";
import { listHeldCheques } from "@/modules/banking/invoice-cheques";
import { MissingTrnNotice } from "@/modules/tax/missing-trn-notice";
import { VatChargedNotice } from "@/modules/tax/vat-charged-notice";
import { DetourLink } from "@/components/detour-link";
import { PageHeader } from "@/components/page-header";
import { attachmentsTab } from "@/modules/attachments/attachments-tab";
import { LinkedProformas } from "@/modules/proformas/linked-proformas";
import { listPurchaseProformasFor } from "@/modules/purchase-proformas/proforma-service";
import Link from "@/components/ui/link";
import { notFound } from "next/navigation";
import { StatusBadge } from "@/components/status-badge";
import { requireModule } from "@/core/permissions/require-module";
import { hasActionPermission } from "@/core/permissions/permissions";
import { formatDate, formatMoney } from "@/core/format";
import { getPurchaseInvoice } from "@/modules/purchase-invoices/purchase-invoice-service";
import { goodsReceiptLinesFromSource } from "@/modules/inventory/goods-receipt-service";
import { getCorrectionLinks, moneyAfterCancelling } from "@/modules/documents/engine/cancel-or-correct";
import { deliveryLinkRights, listReceiptsLeftOff } from "@/modules/documents/engine/delivery-links";
import { ActionLink } from "@/components/action-link";
import { addDeliveriesToInvoiceAction } from "@/modules/inventory/delivery-link-actions";
import { AddDeliveriesButton, RemoveDeliveryButton } from "@/modules/inventory/delivery-links-ui";
import { PurchaseInvoiceViewActions } from "@/modules/purchase-invoices/purchase-invoice-view-actions";
import { getLatestApprovalForEntity } from "@/modules/approvals/approval-service";
import { DocumentApprovalBanner } from "@/components/approvals/document-approval-banner";
import type { FlowStep } from "@/components/documents/document-flow-stepper";
import { Callout } from "@/components/ui/callout";
import { listCashPurchaseWarnings } from "@/modules/tax/cash-purchase-service";
import { LessNotes } from "@/components/documents/less-notes";
import { DocumentDetails } from "@/components/documents/document-details";
import { RelatedDocuments } from "@/components/documents/related-documents";
import { InvoiceCorrectionNotice, VoidInvoiceTotal } from "@/components/documents/invoice-correction-notice";
import { goodsFlowStep, madeFromStep, paymentFlowStep, proformaFlowStep } from "@/components/documents/flow-steps";
import { DocumentJournalEntries } from "@/modules/accounting/components/document-journal-entries";
import { Breadcrumbs } from "@/components/breadcrumbs";
import { listPartyCredits } from "@/modules/settlement/party-credit-service";
import { PartyCreditBanner } from "@/modules/settlement/party-credit-banner";
import { notesOf, PaidWith } from "@/modules/settlement/paid-with";
import { getDocumentViewData } from "@/modules/document-templates/document-data-extractor";
import { DocumentHistory } from "@/modules/history/components/document-history";
import { DocumentViewLayout } from "@/modules/document-templates/components/document-view-layout";

export default async function PurchaseInvoiceViewPage({ params }: {
  params: Promise<{ businessId: string; invoiceId: string }>;
}) {
  const { businessId, invoiceId } = await params;
  const { user, access } = await requireModule(businessId, "purchases");
  const record = getPurchaseInvoice(businessId, user.id, invoiceId);
  const proformas = listPurchaseProformasFor(businessId, user.id, "invoice", invoiceId);
  if (!record) notFound();
  const { invoice, supplier } = record;
  const deliveryRights = deliveryLinkRights(businessId, user.id, "goods-receipt", { documentStatus: invoice.documentStatus, cancelled: record.cancelledBy.length > 0 });
  const leftOff = deliveryRights.add && invoice.purchaseOrderId ? listReceiptsLeftOff(businessId, user.id, invoiceId) : [];
  const corrections = getCorrectionLinks(businessId, user.id, "purchases", invoiceId);
  const currency = invoice.currencyCode;
  const cashWarning = listCashPurchaseWarnings(businessId, user.id).find((entry) => entry.sourceId === invoiceId)?.message;
  const canViewAccounting = hasActionPermission(businessId, user.id, "accounting", "view");

  const viewBundle = getDocumentViewData(
    businessId,
    user.id,
    access.business.name,
    access.business.currency,
    "purchase-invoice",
    invoiceId
  );

  const availableCredits = invoice.documentStatus === "posted" && record.balanceMinor > 0
    ? listPartyCredits(businessId, user.id, "supplier", supplier.id).filter((c) => c.currencyCode === currency)
    : [];

  const facts = documentFacts(businessId, user.id, "purchase-invoice", invoiceId);
  const name = purchaseDocumentName(invoice);
  const unnamed = !invoice.supplierInvoiceNumber.trim() && isDraftNumber(invoice.internalNumber);
  const title = unnamed ? documentTitle(invoice.internalNumber, "purchase invoice") : name;
  const flowSteps: (FlowStep | null)[] = [
    madeFromStep("quote", "Purchase quote", record.linkedQuote && { number: record.linkedQuote.quote_number, status: record.linkedQuote.document_status, href: `/b/${businessId}/purchases/quotes/${record.linkedQuote.id}` }),
    madeFromStep("order", "Purchase order", record.order && { number: record.order.orderNumber, status: record.order.status, href: `/b/${businessId}/purchases/orders/${record.order.id}` }),
    proformaFlowStep(proformas, "purchases", businessId, formatMoney),
    goodsFlowStep(record.goodsReceipts.map((note) => ({ ...note, href: `/b/${businessId}/purchases/goods-receipts/${note.id}` })), { kind: "receipt", complete: record.goodsReceived !== false }),
    { key: "invoice", label: "Purchase invoice", documentNumber: name, state: "current" },
    paymentFlowStep(record.payments.map((payment) => ({ id: payment.id, number: payment.paymentNumber, href: `/b/${businessId}/purchases/payments/${payment.id}` })), { label: "Payment", many: "payments", paymentStatus: record.paymentStatus }),
  ];

  return (
    <div className="page-container">
      <Breadcrumbs
        businessId={businessId}
        items={[
          { label: "Purchase invoices", href: `/b/${businessId}/purchases/invoices` },
          { label: title },
        ]}
      />
      <PageHeader
        stacked
        title={title}
        titleClassName="tabular"
        badges={unnamed && invoice.documentStatus === "draft" ? undefined : <StatusBadge status={record.paymentStatus ?? invoice.documentStatus} />}
        meta={<>
          <p className="mt-2 text-base font-medium">
            <DetourLink href={`/b/${businessId}/suppliers/${supplier.id}`} className="hover:text-primary hover:underline transition-colors">
              {supplier.name}
            </DetourLink>
          </p>
          <DocumentFactLine businessId={businessId} userId={user.id} kind="purchase-invoice" id={invoiceId} facts={facts} edits={record.edits}>
            {`Invoice date: ${formatDate(invoice.supplierInvoiceDate ?? invoice.invoiceDate)}${invoice.supplierInvoiceDate ? ` · Booked on ${formatDate(invoice.invoiceDate)}` : ""}`}
            {`Due: ${formatDate(invoice.dueDate)}`}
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
                <LessNotes kind="debit" notes={record.lessNotes} currency={currency} />
                {invoice.documentStatus === "posted" ? (
                  <span className="money text-sm text-muted-foreground">
                    {DOCUMENT_WORDS.balanceDue} <strong className="font-semibold text-foreground">{formatMoney(record.balanceMinor, currency)}</strong>
                  </span>
                ) : null}
              </>
            )}
          </div>
          <HeldCheques cheques={listHeldCheques(businessId, user.id, "purchase_invoice_id", invoiceId).get(invoiceId)} direction="payable" className="money mt-2 text-sm text-muted-foreground" />
          {record.sameAs && (
            <p className="mt-2 text-sm text-muted-foreground">
              Same supplier, date and amount as <Link href={`/b/${businessId}/purchases/invoices/${record.sameAs.id}`} className="tabular text-primary hover:underline">{record.sameAs.name === "Draft" ? "a draft" : record.sameAs.name}</Link>.
            </p>
          )}
          {record.stockDifferences.map(({ amountMinor, why }, index) => (
            <p key={index} className="money mt-2 text-sm text-muted-foreground">{formatMoney(Math.abs(amountMinor))} of the price {amountMinor > 0 ? "is a cost of sales" : "came off the cost of sales"}: {why}.</p>
          ))}
        </>}
      >
        <PurchaseInvoiceViewActions
          businessId={businessId}
          invoiceId={invoice.id}
          name={name}
          documentStatus={invoice.documentStatus}
          balanceMinor={record.balanceMinor}
          journalEntryId={record.journal?.id ?? null}
          reversalJournalEntryId={record.reversalJournal?.id ?? null}
          cancelledState={record.cancelledBy.length === 0 ? "live" : corrections.replacedBy ? "corrected" : "cancelled"}
          canAddDeliveries={deliveryRights.add}
          goodsToReceive={invoice.documentStatus === "posted" && record.cancelledBy.length === 0 && goodsReceiptLinesFromSource(businessId, user.id, { invoiceId }).length > 0}
        />
      </PageHeader>
      {invoice.documentStatus !== "void" && <VatChargedNotice businessId={businessId} userId={user.id} document="purchase invoice" date={invoice.taxDate} lines={record.lines} purchases />}
      {invoice.documentStatus !== "void" && record.cancelledBy.length === 0 && <MissingTrnNotice businessId={businessId} userId={user.id} supplier={supplier} date={invoice.taxDate} lines={record.lines} />}
      <div className="mb-5">
        <DocumentApprovalBanner
          businessId={businessId}
          currentUserId={user.id}
          isAdmin={access.membership.role === "administrator"}
          approval={getLatestApprovalForEntity(businessId, user.id, "purchase_invoice", invoice.id)}
        />
      </div>

      <InvoiceCorrectionNotice cancelledBy={record.cancelledBy} money={moneyAfterCancelling(businessId, user.id, "purchases", invoiceId, record.cancelledBy)} noteLabel="debit note" notesPath={`/b/${businessId}/purchases/debit-notes`} invoicesPath={`/b/${businessId}/purchases/invoices`} links={corrections} />
      {leftOff.length > 0 && (
        <Callout className="no-print mb-5">
          {leftOff.map(({ id, number }, index) => (
            <span key={id}>
              {index > 0 && (index === leftOff.length - 1 ? " and " : ", ")}
              <DetourLink href={`/b/${businessId}/purchases/goods-receipts/${id}`} className="font-medium text-primary hover:underline">{number}</DetourLink>
            </span>
          ))} of this order {leftOff.length > 1 ? "aren't" : "isn't"} on this invoice.{" "}
          <ActionLink action={addDeliveriesToInvoiceAction.bind(null, businessId, "goods-receipt", invoiceId, leftOff.map(({ id }) => id))} done={`${leftOff.length > 1 ? `${leftOff.length} goods receipts` : leftOff[0].number} added`}>Add {leftOff.length > 1 ? "them" : "it"}</ActionLink>
        </Callout>
      )}
      {cashWarning && <Callout tone="warning" className="mb-5">{cashWarning}</Callout>}
      {availableCredits.length > 0 && (
        <PartyCreditBanner businessId={businessId} side="supplier" documentId={invoiceId} partyName={supplier.name} currencyCode={currency} unusedMinor={availableCredits.reduce((sum, credit) => sum + credit.unallocatedMinor, 0)} />
      )}
      <DocumentViewLayout
        data={viewBundle.data}
        settings={viewBundle.settings}
        variant={viewBundle.variant}
        pdfUrl={viewBundle.pdfUrl}
        templatePicker={viewBundle.templatePicker}
        documentNumber={name}
        leadTab={supplierPaperTab(businessId, user.id, "purchase_invoice", invoiceId)}
        extraTabs={attachmentsTab(businessId, user.id, access, "purchase_invoice", invoiceId)}
      >
        <DocumentDetails flow={flowSteps} madeBy={facts.madeBy}>
          <PaidWith businessId={businessId} side="supplier" documentNumber={name} currency={currency} payments={record.payments.map((payment) => ({ ...payment, number: payment.paymentNumber }))} notes={record.debitNotes} />
          <RelatedDocuments
            title="Debit notes"
            numberLabel="Debit note"
            basePath={`/b/${businessId}/purchases/debit-notes`}
            rows={notesOf(record.debitNotes).map((note) => ({ ...note, amountMinor: note.totalMinor }))}
            columns={["status", "amount", "allocated"]}
            allocatedLabel="Taken off this invoice"
            currency={currency}
          />
          <RelatedDocuments
            title="Goods receipts"
            numberLabel="Goods receipt"
            basePath={`/b/${businessId}/purchases/goods-receipts`}
            rows={record.goodsReceipts.map(({ removable, ...receipt }) => ({ ...receipt, action: removable && deliveryRights.remove ? <RemoveDeliveryButton businessId={businessId} kind="goods-receipt" invoiceId={invoiceId} delivery={receipt} /> : undefined }))}
            columns={["status"]}
            actions={record.goodsReceipts.length > 0 && deliveryRights.add ? <AddDeliveriesButton businessId={businessId} kind="goods-receipt" invoiceId={invoiceId} /> : undefined}
          />
          <LinkedProformas businessId={businessId} side="purchases" rows={proformas} />
          <DocumentJournalEntries businessId={businessId} userId={user.id} sources={[{ type: "purchase_invoice", id: invoiceId }]} />
          <DocumentHistory businessId={businessId} userId={user.id} type="purchase_invoice" id={invoiceId} />
        </DocumentDetails>
      </DocumentViewLayout>
    </div>
  );
}
