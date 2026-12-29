import { DocumentFactLine } from "@/modules/documents/document-fact-line";
import { documentFacts } from "@/modules/documents/document-facts";
import { VatChargedNotice } from "@/modules/tax/vat-charged-notice";
import { DetourLink } from "@/components/detour-link";
import { PageHeader } from "@/components/page-header";
import { attachmentsTab } from "@/modules/attachments/attachments-tab";
import { notFound } from "next/navigation";
import { requireModule } from "@/core/permissions/require-module";
import { formatDate, formatMoney } from "@/core/format";
import { quantityMicrosToInput } from "@/modules/accounting/calculations/money";
import { getSalesOrder, listSalesOrderRevisions } from "@/modules/sales-orders/sales-order-service";
import { StatusBadge } from "@/components/status-badge";
import { SalesOrderViewActions } from "@/modules/sales-orders/sales-order-view-actions";
import { DocumentRevisionSwitcher } from "@/components/documents/document-revision-switcher";
import { toRevisionItems } from "@/components/documents/revision-items";
import { buildDocumentEmailContext, buildDocumentEmailDefaults } from "@/modules/email/email-defaults";
import type { FlowStep } from "@/components/documents/document-flow-stepper";
import { DetailsSection, DetailsTable, DocumentDetails } from "@/components/documents/document-details";
import { deliveredLines, fulfillmentFlowStep, linkedDocumentsFlowStep, madeFromStep, proformaFlowStep } from "@/components/documents/flow-steps";
import { Breadcrumbs } from "@/components/breadcrumbs";
import { ALREADY_MADE, AlreadyMade } from "@/components/documents/already-made";
import { RevisionBanner } from "@/components/documents/revision-banner";
import { getDocumentViewData } from "@/modules/document-templates/document-data-extractor";
import { DocumentViewLayout } from "@/modules/document-templates/components/document-view-layout";
import { LinkedProformas } from "@/modules/proformas/linked-proformas";
import { listSalesProformasFor } from "@/modules/sales-proformas/proforma-service";
import { InvoicingOverview } from "@/components/documents/invoicing-overview";
import { RelatedSalesInvoices } from "@/components/documents/related-sales-invoices";

export default async function OrderViewPage({ params }: { params: Promise<{ businessId: string; orderId: string }> }) {
  const { businessId, orderId } = await params;
  const { user, access } = await requireModule(businessId, "sales");
  const record = getSalesOrder(businessId, user.id, orderId);
  const revisions = toRevisionItems(listSalesOrderRevisions(businessId, user.id, orderId));
  if (!record) notFound();
  const { order, customer, lines, invoicing } = record;
  // What the customer has paid on the posted invoices, what credit notes took off, and what is still due.
  const postedInvoices = record.relatedInvoices.filter((invoice) => invoice.document_status === "posted" && invoice.payment_status !== "credited" && invoice.currency_code === order.currencyCode);
  const payments = postedInvoices.length
    ? {
        receivedMinor: postedInvoices.reduce((sum, invoice) => sum + invoice.paid_minor, 0),
        creditedMinor: postedInvoices.reduce((sum, invoice) => sum + invoice.credited_minor, 0),
        dueMinor: postedInvoices.reduce((sum, invoice) => sum + (invoice.balance_minor ?? 0), 0),
      }
    : undefined;
  const currency = order.currencyCode;
  const goods = deliveredLines(lines);
  const proformas = listSalesProformasFor(businessId, user.id, "order", orderId);

  const viewBundle = getDocumentViewData(
    businessId,
    user.id,
    access.business.name,
    access.business.currency,
    "sales-order",
    orderId
  );

  const facts = documentFacts(businessId, user.id, "sales-order", orderId);
  const partlyInvoiced = invoicing.status === "partly_invoiced";
  const invoiceStep = linkedDocumentsFlowStep(
    record.relatedInvoices.map((invoice) => ({ id: invoice.id, number: invoice.invoice_number, href: `/b/${businessId}/sales/invoices/${invoice.id}`, status: invoice.payment_status ?? invoice.document_status, amount: formatMoney(invoice.total_minor, invoice.currency_code) })),
    { key: "invoice", label: "Sales invoice", many: "invoices" },
  );
  const flowSteps: (FlowStep | null)[] = [
    madeFromStep("quote", "Sales quote", record.linkedQuote && { number: record.linkedQuote.quote_number, status: record.linkedQuote.document_status, href: `/b/${businessId}/sales/quotes/${record.linkedQuote.id}` }),
    { key: "order", label: "Sales order", documentNumber: order.orderNumber, state: "current" },
    proformaFlowStep(proformas, "sales", businessId, formatMoney),
    fulfillmentFlowStep(lines, {
      kind: "delivery",
      surplusMicros: record.fulfilment.surplusMicros,
      documents: record.fulfilment.documents.map((note) => ({ id: note.id, number: note.number, href: `/b/${businessId}/sales/delivery-notes/${note.id}`, status: note.status })),
    }),
    // Partly invoiced until the invoices cover the order.
    invoiceStep && partlyInvoiced ? { ...invoiceStep, statusLabel: "partly_invoiced", state: "pending" } : invoiceStep,
  ];

  const emailContext = buildDocumentEmailContext(
    access.business.name,
    "Sales order",
    {
      currencyCode: order.currencyCode,
      documentNumber: order.orderNumber,
      documentDate: order.orderDate,
      dueDate: order.deliveryDate ?? "-",
      partyName: customer.name,
      totalMinor: order.totalMinor,
    },
    customer.email ?? ""
  );
  const emailDefaults = buildDocumentEmailDefaults(emailContext, customer.email ?? "", { businessId, userId: user.id });

  return (
    <div className="page-container">
      <Breadcrumbs
        businessId={businessId}
        items={[
          { label: "Sales orders", href: `/b/${businessId}/sales/orders` },
          { label: order.orderNumber },
        ]}
      />
      <RevisionBanner viewingId={order.id} revisions={revisions} baseHref={`/b/${businessId}/sales/orders`} />
      <PageHeader
        stacked
        title={order.orderNumber}
        titleClassName="tabular"
        badges={<><DocumentRevisionSwitcher currentId={order.id} baseHref={`/b/${businessId}/sales/orders`} revisions={revisions} /><StatusBadge status={partlyInvoiced && order.documentStatus === "active" ? "partly_invoiced" : order.documentStatus} /></>}
        meta={<><p className="mt-2 text-base font-medium"><DetourLink href={`/b/${businessId}/customers/${customer.id}`} className="hover:text-primary hover:underline transition-colors">{customer.name}</DetourLink></p>
          <DocumentFactLine businessId={businessId} userId={user.id} kind="sales-order" id={orderId} facts={facts}>
            {`Order date: ${formatDate(order.orderDate)}`}
            {order.deliveryDate && `Delivery: ${formatDate(order.deliveryDate)}`}
          </DocumentFactLine>
          <div className="mt-3 flex flex-wrap items-baseline gap-x-5 gap-y-1"><span className="money text-xl font-semibold">{formatMoney(order.totalMinor, currency)}</span></div></>}
      >
        <SalesOrderViewActions
          businessId={businessId}
          orderId={order.id}
          orderNumber={order.orderNumber}
          documentStatus={order.documentStatus}
          state={record.state}
          emailDefaults={emailDefaults}
          invoicing={{ currencyCode: currency, minorUnit: record.currencyMinorUnit, amountsIncludeTax: Boolean(order.amountsIncludeTax), amounts: invoicing.amounts, hasInvoices: record.relatedInvoices.some((invoice) => invoice.payment_status !== "credited") }}
        />
      </PageHeader>
      {!["cancelled", "superseded"].includes(order.documentStatus) && <VatChargedNotice businessId={businessId} userId={user.id} document="order" date={order.orderDate} lines={lines} />}

      <AlreadyMade documents={record.notOnOrder.map(({ number, path }) => ({ number, href: `/b/${businessId}${path}` }))} rest={ALREADY_MADE.notOnOrder} className="mb-5 text-sm text-warning" />
      <DocumentViewLayout
        data={viewBundle.data}
        settings={viewBundle.settings}
        variant={viewBundle.variant}
        pdfUrl={viewBundle.pdfUrl}
        templatePicker={viewBundle.templatePicker}
        documentNumber={order.orderNumber}
        extraTabs={attachmentsTab(businessId, user.id, access, "sales_order", orderId)}
      >
        <DocumentDetails flow={flowSteps} madeBy={facts.madeBy}>
          <DetailsSection title="Delivery" hidden={!goods.length}>
            <DetailsTable>
              <thead><tr><th>Item / description</th><th className="text-right!">Ordered</th><th className="text-right!">Delivered</th><th className="text-right!">To deliver</th></tr></thead>
              <tbody>
                {goods.map((line) => (
                  <tr key={line.id}>
                    <td>{line.item && <span className="font-medium">{line.item?.sku ? `${line.item.sku} — ` : ""}{line.item?.name}</span>}{line.description && line.description.trim() !== line.item?.name.trim() && <span className={line.item ? "mt-0.5 block whitespace-pre-line text-xs text-muted-foreground" : "whitespace-pre-line font-medium"}>{line.description}</span>}</td>
                    <td className="money text-right">{quantityMicrosToInput(line.quantityMicros)}</td>
                    <td className={line.overMicros > 0 ? "money text-right text-warning" : "money text-right"}>{quantityMicrosToInput(line.receivedMicros)}</td>
                    <td className="money text-right">{quantityMicrosToInput(line.remainingMicros)}</td>
                  </tr>
                ))}
              </tbody>
            </DetailsTable>
          </DetailsSection>
          <DetailsSection title="Invoicing" hidden={!(order.documentStatus === "active" || order.documentStatus === "completed" || invoicing.invoiceCount > 0)}>
            <div className="max-w-2xl"><InvoicingOverview currencyCode={currency} minorUnit={record.currencyMinorUnit} amounts={invoicing.amounts} payments={payments} /></div>
          </DetailsSection>
          <RelatedSalesInvoices businessId={businessId} rows={record.relatedInvoices} />
          <LinkedProformas businessId={businessId} side="sales" rows={proformas} />
        </DocumentDetails>
      </DocumentViewLayout>
    </div>
  );
}

