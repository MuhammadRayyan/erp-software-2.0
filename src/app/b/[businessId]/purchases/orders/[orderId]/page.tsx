import { DocumentFactLine } from "@/modules/documents/document-fact-line";
import { documentFacts } from "@/modules/documents/document-facts";
import { VatChargedNotice } from "@/modules/tax/vat-charged-notice";
import { DetourLink } from "@/components/detour-link";
import { PageHeader } from "@/components/page-header";
import { attachmentsTab } from "@/modules/attachments/attachments-tab";
import { notFound } from "next/navigation";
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
import { deliveredLines, fulfillmentFlowStep, linkedDocumentsFlowStep, madeFromStep, proformaFlowStep } from "@/components/documents/flow-steps";
import { Breadcrumbs } from "@/components/breadcrumbs";
import { ALREADY_MADE, AlreadyMade } from "@/components/documents/already-made";
import { RevisionBanner } from "@/components/documents/revision-banner";
import { getDocumentViewData } from "@/modules/document-templates/document-data-extractor";
import { DocumentViewLayout } from "@/modules/document-templates/components/document-view-layout";
import { LinkedProformas } from "@/modules/proformas/linked-proformas";
import { RelatedPurchaseInvoices } from "@/components/documents/related-purchase-invoices";
import { listPurchaseProformasFor } from "@/modules/purchase-proformas/proforma-service";
import { InvoicingOverview } from "@/components/documents/invoicing-overview";

export default async function PurchaseOrderViewPage({ params }: {
  params: Promise<{ businessId: string; orderId: string }>;
}) {
  const { businessId, orderId } = await params;
  const { user, access } = await requireModule(businessId, "purchases");
  const record = getPurchaseOrder(businessId, user.id, orderId);
  const revisions = toRevisionItems(listPurchaseOrderRevisions(businessId, user.id, orderId));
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
  const goods = deliveredLines(lines);
  const proformas = listPurchaseProformasFor(businessId, user.id, "order", orderId);

  const viewBundle = getDocumentViewData(
    businessId,
    user.id,
    access.business.name,
    access.business.currency,
    "purchase-order",
    orderId
  );

  const facts = documentFacts(businessId, user.id, "purchase-order", orderId);
  const partlyInvoiced = invoicing.status === "partly_invoiced";
  const invoiceStep = linkedDocumentsFlowStep(
    record.relatedInvoices.map((invoice) => ({ id: invoice.id, number: invoice.internal_number, href: `/b/${businessId}/purchases/invoices/${invoice.id}`, status: invoice.payment_status ?? invoice.document_status, amount: formatMoney(invoice.total_minor, invoice.currency_code) })),
    { key: "invoice", label: "Purchase invoice", many: "invoices" },
  );
  const flowSteps: (FlowStep | null)[] = [
    madeFromStep("quote", "Purchase quote", record.linkedQuote && { number: record.linkedQuote.quote_number, status: record.linkedQuote.document_status, href: `/b/${businessId}/purchases/quotes/${record.linkedQuote.id}` }),
    { key: "order", label: "Purchase order", documentNumber: order.orderNumber, state: "current" },
    proformaFlowStep(proformas, "purchases", businessId, formatMoney),
    fulfillmentFlowStep(lines, {
      kind: "receipt",
      surplusMicros: record.fulfilment.surplusMicros,
      documents: record.fulfilment.documents.map((note) => ({ id: note.id, number: note.number, href: `/b/${businessId}/purchases/goods-receipts/${note.id}`, status: note.status })),
    }),
    // Partly invoiced until the invoices cover the order.
    invoiceStep && partlyInvoiced ? { ...invoiceStep, statusLabel: "partly_invoiced", state: "pending" } : invoiceStep,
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
      <Breadcrumbs
        businessId={businessId}
        items={[
          { label: "Purchase orders", href: `/b/${businessId}/purchases/orders` },
          { label: order.orderNumber },
        ]}
      />
      <RevisionBanner viewingId={order.id} revisions={revisions} baseHref={`/b/${businessId}/purchases/orders`} />
      <PageHeader
        stacked
        title={order.orderNumber}
        titleClassName="tabular"
        badges={<>
          <DocumentRevisionSwitcher currentId={order.id} baseHref={`/b/${businessId}/purchases/orders`} revisions={revisions} />
          <StatusBadge status={partlyInvoiced && order.status === "issued" ? "partly_invoiced" : order.status} />
        </>}
        meta={<>
          <p className="mt-2 text-base font-medium">
            <DetourLink href={`/b/${businessId}/suppliers/${supplier.id}`} className="hover:text-primary hover:underline transition-colors">
              {supplier.name}
            </DetourLink>
          </p>
          <DocumentFactLine businessId={businessId} userId={user.id} kind="purchase-order" id={orderId} facts={facts}>
            {`Order date: ${formatDate(order.date)}`}
            {order.expectedDate && `Expected: ${formatDate(order.expectedDate)}`}
          </DocumentFactLine>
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
          state={record.state}
          emailDefaults={emailDefaults}
          invoicing={{ currencyCode: currency, minorUnit: record.currencyMinorUnit, amountsIncludeTax: Boolean(order.amountsIncludeTax), amounts: invoicing.amounts, hasInvoices: record.relatedInvoices.some((invoice) => invoice.payment_status !== "debited") }}
        />
      </PageHeader>
      {!["cancelled", "superseded"].includes(order.status) && <VatChargedNotice businessId={businessId} userId={user.id} document="purchase order" date={order.date} lines={lines} purchases />}
      <div className="mb-5">
        <DocumentApprovalBanner
          businessId={businessId}
          currentUserId={user.id}
          isAdmin={access.membership.role === "administrator"}
          approval={getLatestApprovalForEntity(businessId, user.id, "purchase_order", order.id)}
        />
      </div>

      <AlreadyMade documents={record.notOnOrder.map(({ number, path }) => ({ number, href: `/b/${businessId}${path}` }))} rest={ALREADY_MADE.notOnOrder} className="mb-5 text-sm text-warning" />
      <DocumentViewLayout
        data={viewBundle.data}
        settings={viewBundle.settings}
        variant={viewBundle.variant}
        pdfUrl={viewBundle.pdfUrl}
        templatePicker={viewBundle.templatePicker}
        documentNumber={order.orderNumber}
        extraTabs={attachmentsTab(businessId, user.id, access, "purchase_order", orderId)}
      >
        <DocumentDetails flow={flowSteps} madeBy={facts.madeBy}>
          <DetailsSection title="Receiving" hidden={!goods.length}>
            <DetailsTable>
              <thead><tr><th>Item / description</th><th className="text-right!">Ordered</th><th className="text-right!">Received</th><th className="text-right!">To receive</th></tr></thead>
              <tbody>
                {goods.map((line) => (
                  <tr key={line.id}>
                    <td>
                      {line.item && <span className="font-medium">{line.item?.sku ? `${line.item.sku} · ` : ""}{line.item?.name}</span>}{line.description && line.description.trim() !== line.item?.name.trim() && <span className={line.item ? "mt-0.5 block whitespace-pre-line text-xs text-muted-foreground" : "whitespace-pre-line font-medium"}>{line.description}</span>}
                    </td>
                    <td className="money text-right">{quantityMicrosToInput(line.quantityMicros)}</td>
                    <td className={line.overMicros > 0 ? "money text-right text-warning" : "money text-right"}>{quantityMicrosToInput(line.receivedMicros)}</td>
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
          <RelatedPurchaseInvoices businessId={businessId} rows={record.relatedInvoices} />
          <LinkedProformas businessId={businessId} side="purchases" rows={proformas} />
        </DocumentDetails>
      </DocumentViewLayout>
    </div>
  );
}
