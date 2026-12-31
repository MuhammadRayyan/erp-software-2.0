import { isPriceRequest, purchaseQuoteStatusLabel } from "@/modules/purchase-quotes/price-request";
import { supplierPaperTab } from "@/modules/attachments/supplier-paper-tab";
import { purchaseDocumentName } from "@/modules/documents/engine/purchase-document-name";
import { supplierPaperName } from "@/modules/documents/record-names";
import { RelatedDocuments } from "@/components/documents/related-documents";
import { listQuoteDeliveries } from "@/modules/documents/quote-deliveries";
import { DocumentFactLine } from "@/modules/documents/document-fact-line";
import { documentFacts } from "@/modules/documents/document-facts";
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
import { goodsFlowStep, linkedDocumentsFlowStep, proformaFlowStep } from "@/components/documents/flow-steps";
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

  const facts = documentFacts(businessId, user.id, "purchase-quote", quoteId);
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
  const invoiceRows = listPurchaseQuoteInvoices(businessId, user.id, quoteId);
  const deliveries = listQuoteDeliveries(businessId, user.id, "purchases", quoteId);
  const request = isPriceRequest(quote);
  const shownStatus = quoteStatus(quote.documentStatus, quote.expiryDate);
  const name = supplierPaperName({ reference: quote.reference, number: quote.quoteNumber });
  const flowSteps: (FlowStep | null)[] = [
    {
      key: "quote",
      label: "Purchase quote",
      documentNumber: name,
      state: "current",
    },
    linkedDocumentsFlowStep(
      record.linkedOrders.map((order) => ({ id: order.id, number: order.order_number, href: `/b/${businessId}/purchases/orders/${order.id}`, status: order.status, amount: formatMoney(order.total_minor, order.currency_code) })),
      { key: "order", label: "Purchase order", many: "orders" },
    ),
    proformaFlowStep(proformas, "purchases", businessId, formatMoney),
    goodsFlowStep(deliveries.map((note) => ({ ...note, href: `/b/${businessId}/purchases/goods-receipts/${note.id}` })), { kind: "receipt", complete: null }),
    linkedDocumentsFlowStep(
      invoiceRows.map((invoice) => ({ id: invoice.id, number: purchaseDocumentName({ supplierInvoiceNumber: invoice.supplier_invoice_number, internalNumber: invoice.internal_number }), href: `/b/${businessId}/purchases/invoices/${invoice.id}`, status: invoice.payment_status ?? invoice.document_status, amount: formatMoney(invoice.total_minor, invoice.currency_code) })),
      { key: "invoice", label: "Purchase invoice", many: "invoices" },
    ),
  ];

  return (
    <div className="page-container">
      <Breadcrumbs
        businessId={businessId}
        items={[
          { label: "Purchase quotes", href: `/b/${businessId}/purchases/quotes` },
          { label: name },
        ]}
      />

      <RevisionBanner viewingId={quote.id} revisions={revisions} baseHref={`/b/${businessId}/purchases/quotes`} />

      <PageHeader
        stacked
        title={name}
        titleClassName="tabular"
        badges={<>
          <DocumentRevisionSwitcher currentId={quote.id} baseHref={`/b/${businessId}/purchases/quotes`} revisions={revisions} />
          <StatusBadge status={shownStatus} label={shownStatus === quote.documentStatus ? purchaseQuoteStatusLabel(quote.documentStatus, quote) : undefined} />
        </>}
        meta={<>
          <p className="mt-2 text-base font-medium">
            <DetourLink href={`/b/${businessId}/suppliers/${supplier.id}`} className="hover:text-primary hover:underline transition-colors">
              {supplier.name}
            </DetourLink>
          </p>
          <DocumentFactLine businessId={businessId} userId={user.id} kind="purchase-quote" id={quoteId} facts={facts}>
            {`Quote date: ${formatDate(quote.quoteDate)}`}
            {quote.expiryDate && `Valid until: ${formatDate(quote.expiryDate)}`}
          </DocumentFactLine>
          {request
            ? <p className="mt-3 text-sm font-medium">Request for prices</p>
            : <p className="money mt-3 text-xl font-semibold">{formatMoney(quote.totalMinor, currency)}</p>}
          <AlreadyMade documents={carriedOn} rest={ALREADY_MADE.changesThere} className="mt-2 text-sm text-muted-foreground" />
        </>}
      >
        <PurchaseQuoteViewActions
          businessId={businessId}
          quoteId={quote.id}
          quoteNumber={name}
          documentStatus={quote.documentStatus}
          request={request}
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
        documentNumber={name}
        leadTab={supplierPaperTab(businessId, user.id, "purchase_quote", quoteId)}
        extraTabs={attachmentsTab(businessId, user.id, access, "purchase_quote", quoteId)}
      >
        <DocumentDetails flow={flowSteps} madeBy={facts.madeBy}>
          <LinkedOrders businessId={businessId} side="purchases" rows={record.linkedOrders} />
          <RelatedPurchaseInvoices businessId={businessId} rows={invoiceRows} showOrder />
          <RelatedDocuments
            title="Goods receipts"
            numberLabel="Goods receipt"
            basePath={`/b/${businessId}/purchases/goods-receipts`}
            rows={deliveries}
            columns={["status"]}
          />
          <LinkedProformas businessId={businessId} side="purchases" rows={proformas} />
        </DocumentDetails>
      </DocumentViewLayout>
    </div>
  );
}

