import { PageHeader } from "@/components/page-header";
import { attachmentsTab } from "@/modules/attachments/attachments-tab";
import Link from "@/components/ui/link";
import { notFound } from "next/navigation";
import { NoticeToast } from "@/components/notice-toast";
import { StatusBadge } from "@/components/status-badge";
import { requireModule } from "@/core/permissions/require-module";
import { formatDate, formatMoney } from "@/core/format";
import { quantityMicrosToInput } from "@/modules/accounting/calculations/money";
import { buildDocumentEmailContext, buildDocumentEmailDefaults } from "@/modules/email/email-defaults";
import { getPurchaseOrder, listPurchaseOrderRevisions } from "@/modules/purchase-orders/purchase-order-service";
import { PurchaseOrderViewActions } from "@/modules/purchase-orders/purchase-order-view-actions";
import { getLatestApprovalForEntity } from "@/modules/approvals/approval-service";
import { DocumentApprovalBanner } from "@/components/approvals/document-approval-banner";
import { DocumentRevisionSwitcher } from "@/components/documents/document-revision-switcher";
import { toRevisionItems } from "@/components/documents/revision-items";
import type { FlowStep } from "@/components/documents/document-flow-stepper";
import { DetailsSection, DetailsTable, DocumentDetails } from "@/components/documents/document-details";
import { DONE_INVOICE_STATUSES, fulfillmentFlowStep, linkedDocumentsFlowStep, proformaFlowStep, withStepBefore } from "@/components/documents/flow-steps";
import { Breadcrumbs } from "@/components/breadcrumbs";
import { OlderRevisionBanner } from "@/components/documents/older-revision-banner";
import { getDocumentViewData } from "@/modules/document-templates/document-data-extractor";
import { DocumentViewLayout } from "@/modules/document-templates/components/document-view-layout";
import { LinkedProformas } from "@/modules/proformas/linked-proformas";
import { listPurchaseProformasFor } from "@/modules/purchase-proformas/proforma-service";
import { InvoicingOverview } from "@/components/documents/invoicing-overview";

export default async function PurchaseOrderViewPage({
  params,
  searchParams,
}: {
  params: Promise<{ businessId: string; orderId: string }>;
  searchParams: Promise<{ notice?: string }>;
}) {
  const { businessId, orderId } = await params;
  const { notice } = await searchParams;
  const { user, access } = await requireModule(businessId, "purchases");
  const record = getPurchaseOrder(businessId, user.id, orderId);
  const revisions = listPurchaseOrderRevisions(businessId, user.id, orderId);
  if (!record) notFound();
  const { order, supplier, lines, invoicing } = record;
  const currency = order.currencyCode;
  // What has been paid on the posted invoices, what debit notes took off, and what is still owed (cancelled ones left out).
  const postedInvoices = record.relatedInvoices.filter((invoice) => invoice.document_status === "posted" && invoice.payment_status !== "debited" && invoice.currency_code === currency);
  const payments = postedInvoices.length
    ? {
        receivedMinor: postedInvoices.reduce((sum, invoice) => sum + invoice.paid_minor, 0),
        creditedMinor: postedInvoices.reduce((sum, invoice) => sum + invoice.debited_minor, 0),
        dueMinor: postedInvoices.reduce((sum, invoice) => sum + (invoice.balance_minor ?? 0), 0),
      }
    : undefined;
  // Receiving is tracked for stock lines only; a services order has nothing to receive.
  const stockLines = lines.filter((line) => line.item);
  const proformas = listPurchaseProformasFor(businessId, user.id, "order", orderId);

  const viewBundle = getDocumentViewData(
    businessId,
    user.id,
    access.business.name,
    access.business.currency,
    "purchase-order",
    orderId
  );

  const flowSteps: FlowStep[] = [
    {
      key: "quote",
      label: "Purchase quote",
      documentNumber: record.linkedQuote?.quote_number,
      href: record.linkedQuote ? `/b/${businessId}/purchases/quotes/${record.linkedQuote.id}` : undefined,
      statusLabel: record.linkedQuote?.document_status,
      state: record.linkedQuote ? "completed" : "skipped",
    },
    {
      key: "order",
      label: "Purchase order",
      documentNumber: order.orderNumber,
      statusLabel: order.status,
      state: "current",
    },
    {
      ...linkedDocumentsFlowStep(
        record.relatedInvoices.map((invoice) => ({ id: invoice.id, number: invoice.internal_number, status: invoice.document_status, amount: formatMoney(invoice.total_minor, invoice.currency_code) })),
        { key: "invoice", label: "Purchase invoice", href: (id) => `/b/${businessId}/purchases/invoices/${id}`, listHref: `/b/${businessId}/purchases/invoices`, plural: "Invoices", doneStatuses: DONE_INVOICE_STATUSES, emptyStatus: "Not invoiced", total: formatMoney(record.relatedInvoices.filter((invoice) => invoice.currency_code === currency).reduce((sum, invoice) => sum + invoice.total_minor, 0), currency) }
      ),
      // Partly invoiced stays pending until the invoices cover the order.
      ...(invoicing.status === "partly_invoiced" ? { statusLabel: "partly_invoiced", state: "pending" as const } : {}),
    },
    fulfillmentFlowStep(lines, {
      key: "receipt",
      label: "Goods receipt",
      kind: "receipt",
      inventoryEnabled: access.modules.includes("inventory"),
      surplusMicros: record.fulfilment.surplusMicros,
      documents: record.fulfilment.documents.map((receipt) => ({ id: receipt.id, number: receipt.number, href: `/b/${businessId}/purchases/goods-receipts/${receipt.id}`, status: receipt.status })),
    }),
  ];

  const emailContext = buildDocumentEmailContext(
    access.business.name,
    "Purchase Order",
    {
      currencyCode: order.currencyCode,
      documentNumber: order.orderNumber,
      documentDate: order.date,
      dueDate: order.expectedDate ?? "-",
      partyName: supplier.name,
      totalMinor: order.totalMinor,
    },
    supplier.email ?? ""
  );
  const emailDefaults = buildDocumentEmailDefaults(emailContext, record.supplier.email ?? "", { businessId, userId: user.id });

  return (
    <div className="page-container">
      <NoticeToast message={notice} />
      <Breadcrumbs
        businessId={businessId}
        items={[
          { label: "Purchase orders", href: `/b/${businessId}/purchases/orders` },
          { label: order.orderNumber },
        ]}
      />
      <OlderRevisionBanner viewingId={order.id} revisionNumber={order.revisionNumber} status={order.status} revisions={revisions} numberOf={(r) => r.order_number} baseHref={`/b/${businessId}/purchases/orders`} noun="order" />
      <PageHeader
        stacked
        title={order.orderNumber}
        titleClassName="tabular"
        badges={<>
          <DocumentRevisionSwitcher currentId={order.id} baseHref={`/b/${businessId}/purchases/orders`} revisions={toRevisionItems(revisions)} />
          <StatusBadge status={order.status} />
          {invoicing.status === "partly_invoiced" && (order.status === "issued" || order.status === "closed") && <StatusBadge status="partly_invoiced" />}
        </>}
        meta={<>
          <p className="mt-2 text-base font-medium">
            <Link href={`/b/${businessId}/suppliers/${supplier.id}`} className="hover:text-primary hover:underline transition-colors">
              {supplier.name}
            </Link>
          </p>
          <p className="mt-1 text-sm text-muted-foreground">
            Order date: {formatDate(order.date)}{order.expectedDate ? ` · Expected: ${formatDate(order.expectedDate)}` : ""}
          </p>
          <div className="mt-3 flex flex-wrap items-baseline gap-4">
            <span className="money text-xl font-semibold">{formatMoney(order.totalMinor, currency)}</span>
            
          </div>
        </>}
      >
        <PurchaseOrderViewActions
          businessId={businessId}
          orderId={order.id}
          orderNumber={order.orderNumber}
          status={order.status}
          closedByHand={order.status === "closed" && !order.closedByInvoicing}
          inventoryEnabled={access.modules.includes("inventory")}
          hasReceivableItems={lines.some((line) => Boolean(line.itemId) && line.remainingMicros > 0)}
          emailDefaults={emailDefaults}
          linkedInvoice={record.relatedInvoices.length === 1 ? { id: record.relatedInvoices[0].id, invoice_number: record.relatedInvoices[0].internal_number } : undefined}
          invoicing={{ currencyCode: currency, minorUnit: record.currencyMinorUnit, amountsIncludeTax: Boolean(order.amountsIncludeTax), amounts: invoicing.amounts, hasInvoices: record.relatedInvoices.some((invoice) => invoice.payment_status !== "debited") }}
        />
      </PageHeader>
      <div className="mb-5">
        <DocumentApprovalBanner
          businessId={businessId}
          currentUserId={user.id}
          isAdmin={access.membership.role === "administrator"}
          approval={getLatestApprovalForEntity(businessId, user.id, "purchase_order", order.id)}
        />
      </div>

      <DocumentViewLayout
        data={viewBundle.data}
        settings={viewBundle.settings}
        variant={viewBundle.variant}
        pdfUrl={viewBundle.pdfUrl}
        templatePicker={viewBundle.templatePicker}
        documentNumber={order.orderNumber}
        extraTabs={attachmentsTab(businessId, user.id, access, "purchase_order", orderId)}
      >
        <DocumentDetails flow={withStepBefore(flowSteps, "invoice", proformaFlowStep(proformas, "purchases", businessId, formatMoney))}>
          <DetailsSection title="Receiving" hidden={!stockLines.length}>
            <DetailsTable>
              <thead><tr><th>Item / description</th><th className="text-right!">Ordered</th><th className="text-right!">Received</th><th className="text-right!">To receive</th></tr></thead>
              <tbody>
                {stockLines.map((line) => (
                  <tr key={line.id}>
                    <td>
                      <span className="font-medium">{line.item?.sku ? `${line.item.sku} · ` : ""}{line.item?.name}</span>
                      {line.description && <span className="mt-0.5 block whitespace-pre-line text-xs text-muted-foreground">{line.description}</span>}
                    </td>
                    <td className="money text-right">{quantityMicrosToInput(line.quantityMicros)}</td>
                    <td className="money text-right">{quantityMicrosToInput(line.receivedMicros)}</td>
                    <td className="money text-right">{quantityMicrosToInput(line.remainingMicros)}</td>
                  </tr>
                ))}
              </tbody>
            </DetailsTable>
          </DetailsSection>
          <DetailsSection title="Invoicing" hidden={!(order.status === "issued" || order.status === "closed" || invoicing.invoiceCount > 0)}>
            <div className="max-w-2xl">
              <InvoicingOverview currencyCode={currency} minorUnit={record.currencyMinorUnit} amounts={invoicing.amounts} payments={payments} paymentLabels={{ received: "Paid", credited: "Debited" }} />
            </div>
          </DetailsSection>
          <DetailsSection title="Related purchase invoices" hidden={!record.relatedInvoices.length}>
            <DetailsTable className="data-table min-w-table-lg">
              <thead><tr><th>Invoice</th><th>Supplier invoice no.</th><th>Date</th><th>Status</th><th>Payment</th><th className="text-right!">Excl. VAT</th><th className="text-right!">Total</th><th className="text-right!">Balance due</th></tr></thead>
              <tbody>
                {record.relatedInvoices.map((invoice) => (
                  <tr key={invoice.id}>
                    <td><Link href={`/b/${businessId}/purchases/invoices/${invoice.id}`} className="tabular font-medium text-primary hover:underline">{invoice.internal_number}</Link></td>
                    <td className="tabular">{invoice.supplier_invoice_number}</td>
                    <td>{formatDate(invoice.invoice_date)}</td>
                    <td><StatusBadge status={invoice.document_status} /></td>
                    <td>{invoice.payment_status ? <StatusBadge status={invoice.payment_status} /> : "—"}</td>
                    <td className="money text-right">{formatMoney(invoice.subtotal_minor, invoice.currency_code)}</td>
                    <td className="money text-right">{formatMoney(invoice.total_minor, invoice.currency_code)}</td>
                    <td className="money text-right">{invoice.balance_minor === null ? "—" : formatMoney(invoice.balance_minor, invoice.currency_code)}</td>
                  </tr>
                ))}
              </tbody>
            </DetailsTable>
          </DetailsSection>
          <LinkedProformas businessId={businessId} side="purchases" rows={proformas} />
        </DocumentDetails>
      </DocumentViewLayout>
    </div>
  );
}
