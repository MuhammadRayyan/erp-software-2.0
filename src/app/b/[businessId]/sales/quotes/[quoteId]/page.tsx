import { EmailedLine } from "@/modules/email/emailed-line";
import { VatChargedNotice } from "@/modules/tax/vat-charged-notice";
import { DetourLink } from "@/components/detour-link";
import { PageHeader } from "@/components/page-header";
import { attachmentsTab } from "@/modules/attachments/attachments-tab";
import { notFound } from "next/navigation";
import { requireModule } from "@/core/permissions/require-module";
import { formatDate, formatMoney } from "@/core/format";
import { getSalesQuote, listSalesQuoteInvoices, listSalesQuoteRevisions } from "@/modules/sales-quotes/quote-service";
import { StatusBadge } from "@/components/status-badge";
import { SalesQuoteViewActions } from "@/modules/sales-quotes/quote-view-actions";
import { DocumentRevisionSwitcher } from "@/components/documents/document-revision-switcher";
import { toRevisionItems } from "@/components/documents/revision-items";
import { buildDocumentEmailContext, buildDocumentEmailDefaults } from "@/modules/email/email-defaults";
import type { FlowStep } from "@/components/documents/document-flow-stepper";
import { DetailsSection, DocumentDetails } from "@/components/documents/document-details";
import { DONE_INVOICE_STATUSES, DONE_ORDER_STATUSES, linkedDocumentsFlowStep } from "@/components/documents/flow-steps";
import { Breadcrumbs } from "@/components/breadcrumbs";
import { ALREADY_MADE, AlreadyMade } from "@/components/documents/already-made";
import { InvoicingOverview } from "@/components/documents/invoicing-overview";
import { quoteStatus } from "@/modules/documents/quote-status";
import { RevisionBanner } from "@/components/documents/revision-banner";
import { getDocumentViewData } from "@/modules/document-templates/document-data-extractor";
import { DocumentViewLayout } from "@/modules/document-templates/components/document-view-layout";
import { LinkedProformas } from "@/modules/proformas/linked-proformas";
import { LinkedOrders } from "@/components/documents/linked-orders";
import { RelatedSalesInvoices } from "@/components/documents/related-sales-invoices";
import { listSalesProformasFor } from "@/modules/sales-proformas/proforma-service";

export default async function QuoteViewPage({ params, searchParams }: { params: Promise<{ businessId: string; quoteId: string }>; searchParams: Promise<{ composeEmail?: string }> }) {
  const { businessId, quoteId } = await params;
  const { composeEmail } = await searchParams;
  const { user, access } = await requireModule(businessId, "sales");
  const record = getSalesQuote(businessId, user.id, quoteId);
  if (!record) notFound();
  const { quote, customer } = record;
  const currency = quote.currencyCode;
  const proformas = listSalesProformasFor(businessId, user.id, "quote", quoteId);

  const viewBundle = getDocumentViewData(
    businessId,
    user.id,
    access.business.name,
    access.business.currency,
    "sales-quote",
    quoteId
  );

  const revisions = toRevisionItems(listSalesQuoteRevisions(businessId, user.id, quoteId));

  // Cancelled by its notes: shown as such on the strip, and left out of the total.
  const invoiceRows = listSalesQuoteInvoices(businessId, user.id, quoteId);
  const cancelled = new Set(invoiceRows.filter((invoice) => invoice.payment_status === "credited").map((invoice) => invoice.id));
  const flowSteps: FlowStep[] = [
    {
      key: "quote",
      label: "Sales quote",
      documentNumber: quote.quoteNumber,
      statusLabel: quoteStatus(quote.documentStatus, quote.expiryDate),
      state: "current",
    },
    // Invoiced in full straight from the quote: there is no order step to take.
    record.linkedOrders.length === 0 && record.linkedInvoices.length > 0 && record.invoicing.invoicing.remainingMinor <= 0
      ? { key: "order", label: "Sales order", documentNumber: "Not required", state: "skipped" }
      : linkedDocumentsFlowStep(
          record.linkedOrders.map((order) => ({ id: order.id, number: order.order_number, status: order.document_status, amount: formatMoney(order.total_minor, order.currency_code) })),
          { key: "order", label: "Sales order", href: (id) => `/b/${businessId}/sales/orders/${id}`, listHref: `/b/${businessId}/sales/orders`, plural: "Orders", doneStatuses: DONE_ORDER_STATUSES, emptyStatus: quote.documentStatus === "accepted" ? "Ready" : undefined, total: formatMoney(record.linkedOrders.filter((order) => order.currency_code === quote.currencyCode).reduce((sum, order) => sum + order.total_minor, 0), quote.currencyCode) }
        ),
    linkedDocumentsFlowStep(
      record.linkedInvoices.map((invoice) => ({ id: invoice.id, number: invoice.invoice_number, status: cancelled.has(invoice.id) ? "credited" : invoice.document_status, amount: formatMoney(invoice.total_minor, invoice.currency_code) })),
      { key: "invoice", label: "Sales invoice", href: (id) => `/b/${businessId}/sales/invoices/${id}`, listHref: `/b/${businessId}/sales/invoices`, plural: "Invoices", doneStatuses: DONE_INVOICE_STATUSES, total: formatMoney(record.linkedInvoices.filter((invoice) => invoice.currency_code === quote.currencyCode && !cancelled.has(invoice.id)).reduce((sum, invoice) => sum + invoice.total_minor, 0), quote.currencyCode) }
    ),
    {
      key: "settlement",
      label: "Fulfillment & settlement",
      state: "pending",
    },
  ];
  const emailContext = buildDocumentEmailContext(
    access.business.name,
    "Sales Quote",
    {
      currencyCode: quote.currencyCode,
      documentNumber: quote.quoteNumber,
      documentDate: quote.quoteDate,
      dueDate: quote.expiryDate ?? "-",
      partyName: customer.name,
      totalMinor: quote.totalMinor,
    },
    record.customer.email ?? ""
  );
  const emailDefaults = buildDocumentEmailDefaults(emailContext, record.customer.email ?? "", { businessId, userId: user.id });
  
  const { invoicing, invoices } = record.invoicing;
  const b = `/b/${businessId}`;
  const hasOrders = record.linkedOrders.length > 0;
  // What carries on from here once it is more than a draft: changes are made there.
  const carriedOn = ["accepted", "sent"].includes(quote.documentStatus)
    ? hasOrders
      ? record.linkedOrders.filter((order) => order.document_status !== "draft").map((order) => ({ number: order.order_number, href: `${b}/sales/orders/${order.id}` }))
      : record.directInvoices.filter((invoice) => invoice.document_status !== "draft" && invoice.payment_status !== "credited").map((invoice) => ({ number: invoice.invoice_number, href: `${b}/sales/invoices/${invoice.id}` }))
    : [];
  const partlyInvoiced = !hasOrders && invoicing.invoiceCount > 0 && invoicing.remainingMinor > 0;
  return (
    <div className="page-container">
      <Breadcrumbs
        businessId={businessId}
        items={[
          { label: "Sales quotes", href: `/b/${businessId}/sales/quotes` },
          { label: quote.quoteNumber },
        ]}
      />
      
      <RevisionBanner viewingId={quote.id} revisions={revisions} baseHref={`/b/${businessId}/sales/quotes`} />

      <PageHeader
        stacked
        title={quote.quoteNumber}
        titleClassName="tabular"
        badges={<>
          <DocumentRevisionSwitcher currentId={quote.id} baseHref={`/b/${businessId}/sales/quotes`} revisions={revisions} />
          <StatusBadge status={quoteStatus(quote.documentStatus, quote.expiryDate)} />
          {partlyInvoiced && invoicing.status === "partly_invoiced" && <StatusBadge status="partly_invoiced" />}
        </>}
        meta={<>
          <p className="mt-2 text-base font-medium">
            <DetourLink href={`/b/${businessId}/customers/${customer.id}`} className="hover:text-primary hover:underline transition-colors">
              {customer.name}
            </DetourLink>
          </p>
          <p className="mt-1 text-sm text-muted-foreground">Quote date: {formatDate(quote.quoteDate)}{quote.expiryDate ? ` · Valid until: ${formatDate(quote.expiryDate)}` : ""}</p>
          <EmailedLine businessId={businessId} userId={user.id} type="sales-quote" id={quoteId} />
          <div className="mt-3 flex flex-wrap items-baseline gap-x-5 gap-y-1">
            <span className="money text-xl font-semibold">{formatMoney(quote.totalMinor, currency)}</span>
            {partlyInvoiced && <span className="money text-sm text-muted-foreground">Left to invoice <strong className="font-semibold text-foreground">{formatMoney(invoicing.amounts.remaining.total, currency)}</strong></span>}
          </div>
          <AlreadyMade documents={carriedOn} rest={ALREADY_MADE.changesThere} className="mt-2 text-sm text-muted-foreground" />
        </>}
      >
        <SalesQuoteViewActions
          businessId={businessId}
          quoteId={quote.id}
          quoteNumber={quote.quoteNumber}
          documentStatus={quote.documentStatus}
          emailDefaults={emailDefaults}
          autoOpenEmail={composeEmail === "1"}
          hasOrders={hasOrders}
          state={record.state}
          invoicing={{ currencyCode: currency, minorUnit: record.currencyMinorUnit, amountsIncludeTax: quote.amountsIncludeTax, amounts: invoicing.amounts, invoices: invoices.map((invoice) => ({ number: invoice.number, href: `${b}/sales/invoices/${invoice.id}` })) }}
        />
      </PageHeader>
      {!["cancelled", "superseded", "rejected"].includes(quote.documentStatus) && <VatChargedNotice businessId={businessId} userId={user.id} document="quote" date={quote.quoteDate} lines={record.lines} />}

      <DocumentViewLayout
        data={viewBundle.data}
        settings={viewBundle.settings}
        variant={viewBundle.variant}
        pdfUrl={viewBundle.pdfUrl}
        templatePicker={viewBundle.templatePicker}
        documentNumber={quote.quoteNumber}
        extraTabs={attachmentsTab(businessId, user.id, access, "sales_quote", quoteId)}
      >
        <DocumentDetails flow={flowSteps}>
          <LinkedOrders businessId={businessId} side="sales" rows={record.linkedOrders.map((order) => ({ ...order, status: order.document_status }))} />
          <RelatedSalesInvoices businessId={businessId} rows={invoiceRows} showOrder />
          <DetailsSection title="Invoicing" hidden={hasOrders || !invoicing.invoiceCount}>
            <div className="max-w-2xl"><InvoicingOverview currencyCode={currency} minorUnit={record.currencyMinorUnit} amounts={invoicing.amounts} noun="quote" /></div>
          </DetailsSection>
          <LinkedProformas businessId={businessId} side="sales" rows={proformas} />
        </DocumentDetails>
      </DocumentViewLayout>
    </div>
  );
}

