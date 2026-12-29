import { VatChargedNotice } from "@/modules/tax/vat-charged-notice";
import { PageHeader } from "@/components/page-header";
import { attachmentsTab } from "@/modules/attachments/attachments-tab";
import Link from "@/components/ui/link";
import { notFound } from "next/navigation";
import { NoticeToast } from "@/components/notice-toast";
import { requireModule } from "@/core/permissions/require-module";
import { formatDate, formatMoney } from "@/core/format";
import { quantityMicrosToInput } from "@/modules/accounting/calculations/money";
import { getSalesOrder, isSalesOrderRevisable, listSalesOrderRevisions } from "@/modules/sales-orders/sales-order-service";
import { StatusBadge } from "@/components/status-badge";
import { SalesOrderViewActions } from "@/modules/sales-orders/sales-order-view-actions";
import { DocumentRevisionSwitcher } from "@/components/documents/document-revision-switcher";
import { toRevisionItems } from "@/components/documents/revision-items";
import { buildDocumentEmailContext, buildDocumentEmailDefaults } from "@/modules/email/email-defaults";
import type { FlowStep } from "@/components/documents/document-flow-stepper";
import { DetailsSection, DetailsTable, DocumentDetails } from "@/components/documents/document-details";
import { DONE_INVOICE_STATUSES, fulfillmentFlowStep, linkedDocumentsFlowStep } from "@/components/documents/flow-steps";
import { Breadcrumbs } from "@/components/breadcrumbs";
import { OlderRevisionBanner } from "@/components/documents/older-revision-banner";
import { getDocumentViewData } from "@/modules/document-templates/document-data-extractor";
import { DocumentViewLayout } from "@/modules/document-templates/components/document-view-layout";
import { LinkedProformas } from "@/modules/proformas/linked-proformas";
import { listSalesProformasFor } from "@/modules/sales-proformas/proforma-service";
import { InvoicingOverview } from "@/components/documents/invoicing-overview";
import { RelatedSalesInvoices } from "@/components/documents/related-sales-invoices";

export default async function OrderViewPage({ params, searchParams }: { params: Promise<{ businessId: string; orderId: string }>; searchParams: Promise<{ notice?: string }> }) {
  const { businessId, orderId } = await params;
  const { notice } = await searchParams;
  const { user, access } = await requireModule(businessId, "sales");
  const record = getSalesOrder(businessId, user.id, orderId);
  const revisions = listSalesOrderRevisions(businessId, user.id, orderId);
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
  // Delivery is tracked for stock lines only; a services order has nothing to deliver.
  const stockLines = lines.filter((line) => line.item);
  const proformas = listSalesProformasFor(businessId, user.id, "order", orderId);

  const viewBundle = getDocumentViewData(
    businessId,
    user.id,
    access.business.name,
    access.business.currency,
    "sales-order",
    orderId
  );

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
      documentNumber: order.orderNumber,
      statusLabel: order.documentStatus,
      state: "current",
    },
    {
      // One cancelled by its notes is shown as such and left out of the total: a corrected copy stands for it.
      ...linkedDocumentsFlowStep(
        record.relatedInvoices.map((invoice) => ({ id: invoice.id, number: invoice.invoice_number, status: invoice.payment_status === "credited" ? "credited" : invoice.document_status, amount: formatMoney(invoice.total_minor, invoice.currency_code) })),
        { key: "invoice", label: "Sales invoice", href: (id) => `/b/${businessId}/sales/invoices/${id}`, listHref: `/b/${businessId}/sales/invoices`, plural: "Invoices", doneStatuses: DONE_INVOICE_STATUSES, emptyStatus: "Not invoiced", total: formatMoney(record.relatedInvoices.filter((invoice) => invoice.currency_code === currency && invoice.payment_status !== "credited").reduce((sum, invoice) => sum + invoice.total_minor, 0), currency) }
      ),
      // Partly invoiced stays pending until the invoices cover the order.
      ...(invoicing.status === "partly_invoiced" ? { statusLabel: "partly_invoiced", state: "pending" as const } : {}),
    },
    fulfillmentFlowStep(lines, {
      key: "fulfillment",
      label: "Fulfillment",
      kind: "delivery",
      surplusMicros: record.fulfilment.surplusMicros,
      documents: record.fulfilment.documents.map((note) => ({ id: note.id, number: note.number, href: `/b/${businessId}/sales/delivery-notes/${note.id}`, status: note.status })),
    }),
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
      <NoticeToast message={notice} />
      <Breadcrumbs
        businessId={businessId}
        items={[
          { label: "Sales orders", href: `/b/${businessId}/sales/orders` },
          { label: order.orderNumber },
        ]}
      />
      <OlderRevisionBanner viewingId={order.id} revisionNumber={order.revisionNumber} status={order.documentStatus} revisions={revisions} numberOf={(r) => r.order_number} baseHref={`/b/${businessId}/sales/orders`} noun="order" />
      <PageHeader
        stacked
        title={order.orderNumber}
        titleClassName="tabular"
        badges={<><DocumentRevisionSwitcher currentId={order.id} baseHref={`/b/${businessId}/sales/orders`} revisions={toRevisionItems(revisions)} /><StatusBadge status={order.documentStatus} />{invoicing.status === "partly_invoiced" && (order.documentStatus === "active" || order.documentStatus === "completed") && <StatusBadge status="partly_invoiced" />}</>}
        meta={<><p className="mt-2 text-base font-medium"><Link href={`/b/${businessId}/customers/${customer.id}`} className="hover:text-primary hover:underline transition-colors">{customer.name}</Link></p><p className="mt-1 text-sm text-muted-foreground">Order date: {formatDate(order.orderDate)}{order.deliveryDate ? ` — Delivery: ${formatDate(order.deliveryDate)}` : ""}</p><div className="mt-3 flex flex-wrap items-baseline gap-x-5 gap-y-1"><span className="money text-xl font-semibold">{formatMoney(order.totalMinor, currency)}</span></div></>}
      >
        <SalesOrderViewActions
          businessId={businessId}
          orderId={order.id}
          orderNumber={order.orderNumber}
          documentStatus={order.documentStatus}
          closedByHand={order.documentStatus === "completed" && !order.completedByInvoicing}
          emailDefaults={emailDefaults}
          invoicing={{ currencyCode: currency, minorUnit: record.currencyMinorUnit, amountsIncludeTax: Boolean(order.amountsIncludeTax), amounts: invoicing.amounts, hasInvoices: record.relatedInvoices.some((invoice) => invoice.payment_status !== "credited"), revisable: isSalesOrderRevisable(businessId, user.id, orderId) }}
        />
      </PageHeader>
      {!["cancelled", "superseded"].includes(order.documentStatus) && <VatChargedNotice businessId={businessId} userId={user.id} document="order" date={order.orderDate} lines={lines} />}

      <DocumentViewLayout
        data={viewBundle.data}
        settings={viewBundle.settings}
        variant={viewBundle.variant}
        pdfUrl={viewBundle.pdfUrl}
        templatePicker={viewBundle.templatePicker}
        documentNumber={order.orderNumber}
        extraTabs={attachmentsTab(businessId, user.id, access, "sales_order", orderId)}
      >
        <DocumentDetails flow={flowSteps}>
          <DetailsSection title="Delivery" hidden={!stockLines.length}>
            <DetailsTable>
              <thead><tr><th>Item / description</th><th className="text-right!">Ordered</th><th className="text-right!">Delivered</th><th className="text-right!">To deliver</th></tr></thead>
              <tbody>
                {stockLines.map((line) => (
                  <tr key={line.id}>
                    <td><span className="font-medium">{line.item?.sku ? `${line.item.sku} — ` : ""}{line.item?.name}</span>{line.description && <span className="mt-0.5 block whitespace-pre-line text-xs text-muted-foreground">{line.description}</span>}</td>
                    <td className="money text-right">{quantityMicrosToInput(line.quantityMicros)}</td>
                    <td className="money text-right">{quantityMicrosToInput(line.receivedMicros)}</td>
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

