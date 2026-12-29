import { EmailedLine } from "@/modules/email/emailed-line";
import { DetourLink } from "@/components/detour-link";
import { PageHeader } from "@/components/page-header";
import { attachmentsTab } from "@/modules/attachments/attachments-tab";
import { notFound } from "next/navigation";
import { requireModule } from "@/core/permissions/require-module";
import { formatDate, formatMoney } from "@/core/format";
import { getPurchaseQuote, listPurchaseQuoteInvoices, listPurchaseQuoteRevisions } from "@/modules/purchase-quotes/purchase-quote-service";
import { StatusBadge } from "@/components/status-badge";
import { PurchaseQuoteViewActions } from "@/modules/purchase-quotes/purchase-quote-view-actions";
import { DocumentRevisionSwitcher } from "@/components/documents/document-revision-switcher";
import { toRevisionItems } from "@/components/documents/revision-items";
import { buildDocumentEmailContext, buildDocumentEmailDefaults } from "@/modules/email/email-defaults";
import { Breadcrumbs } from "@/components/breadcrumbs";
import { ALREADY_MADE, AlreadyMade } from "@/components/documents/already-made";
import { quoteStatus } from "@/modules/documents/quote-status";
import { RevisionBanner } from "@/components/documents/revision-banner";
import type { FlowStep } from "@/components/documents/document-flow-stepper";
import { DocumentDetails } from "@/components/documents/document-details";
import { DONE_INVOICE_STATUSES, DONE_ORDER_STATUSES, linkedDocumentsFlowStep } from "@/components/documents/flow-steps";
import { getDocumentViewData } from "@/modules/document-templates/document-data-extractor";
import { DocumentViewLayout } from "@/modules/document-templates/components/document-view-layout";
import { LinkedProformas } from "@/modules/proformas/linked-proformas";
import { RelatedPurchaseInvoices } from "@/components/documents/related-purchase-invoices";
import { LinkedOrders } from "@/components/documents/linked-orders";
import { listPurchaseProformasFor } from "@/modules/purchase-proformas/proforma-service";

export default async function PurchaseQuoteViewPage({ params }: {
  params: Promise<{ businessId: string; quoteId: string }>;
}) {
  const { businessId, quoteId } = await params;
  const { user, access } = await requireModule(businessId, "purchases");
  const record = getPurchaseQuote(businessId, user.id, quoteId);
  if (!record) notFound();
  const { quote, supplier } = record;
  const currency = quote.currencyCode;
  const proformas = listPurchaseProformasFor(businessId, user.id, "quote", quoteId);

  const viewBundle = getDocumentViewData(
    businessId,
    user.id,
    access.business.name,
    access.business.currency,
    "purchase-quote",
    quoteId
  );

  const revisions = toRevisionItems(listPurchaseQuoteRevisions(businessId, user.id, quoteId));
  const emailContext = buildDocumentEmailContext(
    access.business.name,
    "Purchase Quote",
    {
      currencyCode: quote.currencyCode,
      documentNumber: quote.quoteNumber,
      documentDate: quote.quoteDate,
      dueDate: quote.expiryDate ?? "-",
      partyName: supplier.name,
      totalMinor: quote.totalMinor,
    },
    supplier.email ?? ""
  );
  const emailDefaults = buildDocumentEmailDefaults(emailContext, record.supplier.email ?? "", { businessId, userId: user.id });

  // What carries on from here once it is more than a draft: changes are made there.
  const carriedOn = ["accepted", "sent"].includes(quote.documentStatus)
    ? record.linkedOrders.filter((order) => order.status !== "draft").map((order) => ({ number: order.order_number, href: `/b/${businessId}/purchases/orders/${order.id}` }))
    : [];
  // Cancelled by its notes: shown as such on the strip, and left out of the total.
  const invoiceRows = listPurchaseQuoteInvoices(businessId, user.id, quoteId);
  const cancelled = new Set(invoiceRows.filter((invoice) => invoice.payment_status === "debited").map((invoice) => invoice.id));
  const flowSteps: FlowStep[] = [
    {
      key: "quote",
      label: "Purchase quote",
      documentNumber: quote.quoteNumber,
      statusLabel: quoteStatus(quote.documentStatus, quote.expiryDate),
      state: "current",
    },
    // Invoiced straight from the quote: there is no order step to take.
    record.linkedOrders.length === 0 && record.linkedInvoices.length > 0
      ? { key: "order", label: "Purchase order", documentNumber: "Not required", state: "skipped" }
      : linkedDocumentsFlowStep(
          record.linkedOrders.map((order) => ({ id: order.id, number: order.order_number, status: order.status, amount: formatMoney(order.total_minor, order.currency_code) })),
          { key: "order", label: "Purchase order", href: (id) => `/b/${businessId}/purchases/orders/${id}`, listHref: `/b/${businessId}/purchases/orders`, plural: "Orders", doneStatuses: DONE_ORDER_STATUSES, emptyStatus: quote.documentStatus === "accepted" ? "Ready" : undefined, total: formatMoney(record.linkedOrders.filter((order) => order.currency_code === quote.currencyCode).reduce((sum, order) => sum + order.total_minor, 0), quote.currencyCode) }
        ),
    linkedDocumentsFlowStep(
      record.linkedInvoices.map((invoice) => ({ id: invoice.id, number: invoice.internal_number, status: cancelled.has(invoice.id) ? "debited" : invoice.document_status, amount: formatMoney(invoice.total_minor, invoice.currency_code) })),
      { key: "invoice", label: "Purchase invoice", href: (id) => `/b/${businessId}/purchases/invoices/${id}`, listHref: `/b/${businessId}/purchases/invoices`, plural: "Invoices", doneStatuses: DONE_INVOICE_STATUSES, total: formatMoney(record.linkedInvoices.filter((invoice) => invoice.currency_code === quote.currencyCode && !cancelled.has(invoice.id)).reduce((sum, invoice) => sum + invoice.total_minor, 0), quote.currencyCode) }
    ),
    {
      key: "receipt",
      label: "Goods receipt",
      state: "pending",
    },
  ];

  return (
    <div className="page-container">
      <Breadcrumbs
        businessId={businessId}
        items={[
          { label: "Purchase quotes", href: `/b/${businessId}/purchases/quotes` },
          { label: quote.quoteNumber },
        ]}
      />

      <RevisionBanner viewingId={quote.id} revisions={revisions} baseHref={`/b/${businessId}/purchases/quotes`} />

      <PageHeader
        stacked
        title={quote.quoteNumber}
        titleClassName="tabular"
        badges={<>
          <DocumentRevisionSwitcher currentId={quote.id} baseHref={`/b/${businessId}/purchases/quotes`} revisions={revisions} />
          <StatusBadge status={quoteStatus(quote.documentStatus, quote.expiryDate)} />
        </>}
        meta={<>
          <p className="mt-2 text-base font-medium">
            <DetourLink href={`/b/${businessId}/suppliers/${supplier.id}`} className="hover:text-primary hover:underline transition-colors">
              {supplier.name}
            </DetourLink>
          </p>
          <p className="mt-1 text-sm text-muted-foreground">
            Quote date: {formatDate(quote.quoteDate)}
            {quote.expiryDate ? ` · Valid until: ${formatDate(quote.expiryDate)}` : ""}
          </p>
          <EmailedLine businessId={businessId} userId={user.id} type="purchase-quote" id={quoteId} />
          <div className="mt-3 flex flex-wrap items-baseline gap-x-5 gap-y-1">
            <span className="money text-xl font-semibold">{formatMoney(quote.totalMinor, currency)}</span>
          </div>
          <AlreadyMade documents={carriedOn} rest={ALREADY_MADE.changesThere} className="mt-2 text-sm text-muted-foreground" />
        </>}
      >
        <PurchaseQuoteViewActions
          businessId={businessId}
          quoteId={quote.id}
          quoteNumber={quote.quoteNumber}
          documentStatus={quote.documentStatus}
          emailDefaults={emailDefaults}
          hasOrders={record.linkedOrders.length > 0}
          state={record.state}
        />
      </PageHeader>

      <DocumentViewLayout
        data={viewBundle.data}
        settings={viewBundle.settings}
        variant={viewBundle.variant}
        pdfUrl={viewBundle.pdfUrl}
        templatePicker={viewBundle.templatePicker}
        documentNumber={quote.quoteNumber}
        extraTabs={attachmentsTab(businessId, user.id, access, "purchase_quote", quoteId)}
      >
        <DocumentDetails flow={flowSteps}>
          <LinkedOrders businessId={businessId} side="purchases" rows={record.linkedOrders} />
          <RelatedPurchaseInvoices businessId={businessId} rows={invoiceRows} showOrder />
          <LinkedProformas businessId={businessId} side="purchases" rows={proformas} />
        </DocumentDetails>
      </DocumentViewLayout>
    </div>
  );
}

