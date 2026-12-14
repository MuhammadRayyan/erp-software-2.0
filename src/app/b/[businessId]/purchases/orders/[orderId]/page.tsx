import { PageHeader } from "@/components/page-header";
import { SubtotalRows } from "@/components/documents/subtotal-rows";
import { documentDiscountSummary, lineDocumentDiscountGross, lineDocumentDiscountTax } from "@/modules/accounting/calculations/document-pricing";
import Link from "@/components/ui/link";
import { notFound } from "next/navigation";
import { NoticeToast } from "@/components/notice-toast";
import { StatusBadge } from "@/components/status-badge";
import { requireModule } from "@/core/permissions/require-module";
import { formatDate, formatMoney } from "@/core/format";
import { quantityMicrosToInput, rateBasisPointsToPercent } from "@/modules/accounting/calculations/money";
import { ProjectLinks } from "@/modules/projects/project-links";
import { buildDocumentEmailContext, buildDocumentEmailDefaults } from "@/modules/email/email-defaults";
import { getPurchaseOrder, listPurchaseOrderRevisions } from "@/modules/purchase-orders/purchase-order-service";
import { PurchaseOrderViewActions } from "@/modules/purchase-orders/purchase-order-view-actions";
import { getLatestApprovalForEntity } from "@/modules/approvals/approval-service";
import { DocumentApprovalBanner } from "@/components/approvals/document-approval-banner";
import { DocumentRevisionSwitcher } from "@/components/documents/document-revision-switcher";
import { toRevisionItems } from "@/components/documents/revision-items";
import { DocumentFlowStepper, type FlowStep } from "@/components/documents/document-flow-stepper";
import { DONE_INVOICE_STATUSES, fulfillmentFlowStep, linkedDocumentsFlowStep } from "@/components/documents/flow-steps";
import { Breadcrumbs } from "@/components/breadcrumbs";
import { OlderRevisionBanner } from "@/components/documents/older-revision-banner";
import { getDocumentViewData } from "@/modules/document-templates/document-data-extractor";
import { DocumentViewLayout } from "@/modules/document-templates/components/document-view-layout";
import { LinkedProformas } from "@/modules/proformas/linked-proformas";
import { listPurchaseProformasFor } from "@/modules/purchase-proformas/proforma-service";
import { InvoicingOverview } from "@/modules/sales-orders/invoicing-overview";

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
  // Receiving columns only for stock lines; a services order has nothing to receive.
  const showReceiving = lines.some((line) => line.item);
  const linkedProjects = Array.from(
    new Map(lines.flatMap((line) => (line.project ? [[line.project.id, line.project] as const] : []))).values()
  );
  const showLineProjects = linkedProjects.length > 1;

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
    fulfillmentFlowStep(lines, { key: "receipt", label: "Goods receipt", kind: "receipt", inventoryEnabled: access.modules.includes("inventory") }),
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
          inventoryEnabled={access.modules.includes("inventory")}
          hasReceivableItems={lines.some((line) => Boolean(line.itemId) && line.remainingMicros > 0)}
          emailDefaults={emailDefaults}
          linkedInvoice={record.relatedInvoices.length === 1 ? { id: record.relatedInvoices[0].id, invoice_number: record.relatedInvoices[0].internal_number } : undefined}
          invoicing={{ currencyCode: currency, minorUnit: record.currencyMinorUnit, amountsIncludeTax: Boolean(order.amountsIncludeTax), amounts: invoicing.amounts, hasInvoices: record.relatedInvoices.length > 0 }}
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
      >
        <DocumentFlowStepper steps={flowSteps} />

      {currency !== access.business.currency && (
        <section aria-label="Currency snapshot" className="mb-5 rounded-lg border border-border bg-surface-raised p-4">
          <dl className="grid gap-4 text-sm sm:grid-cols-2 lg:grid-cols-4">
            <div>
              <dt className="text-xs text-muted-foreground">Exchange rate</dt>
              <dd className="money mt-1">1 {currency} = {order.exchangeRateToBase} {access.business.currency}</dd>
            </div>
            <div>
              <dt className="text-xs text-muted-foreground">Rate date</dt>
              <dd className="mt-1">{formatDate(order.exchangeRateDate)}</dd>
            </div>
            <div>
              <dt className="text-xs text-muted-foreground">Rate source</dt>
              <dd className="mt-1">{order.exchangeRateSource}</dd>
            </div>
            <div>
              <dt className="text-xs text-muted-foreground">Total in {access.business.currency}</dt>
              <dd className="money mt-1 font-semibold">{formatMoney(order.baseTotalMinor, access.business.currency)}</dd>
            </div>
          </dl>
          <p className="mt-3 text-xs text-muted-foreground">The purchase invoice uses its own exchange rate.</p>
        </section>
      )}

      <article className="rounded-xl border border-border bg-surface-raised shadow-sm p-5 sm:p-7 dark:shadow-none">
        <div className="grid gap-6 border-b border-border pb-6 sm:grid-cols-2 -mx-5 -mt-5 bg-surface-muted/30 p-5 sm:-mx-7 sm:-mt-7 sm:p-7 rounded-t-xl">
          <div>
            <p className="text-xs font-semibold tracking-[0.08em] text-muted-foreground uppercase">Supplier</p>
            <p className="mt-2 font-semibold">
              <Link href={`/b/${businessId}/suppliers/${supplier.id}`} className="hover:text-primary hover:underline transition-colors">
                {supplier.name}
              </Link>
            </p>
            {supplier.email && <p className="mt-1 text-sm text-muted-foreground">{supplier.email}</p>}
            {supplier.phone && <p className="text-sm text-muted-foreground">{supplier.phone}</p>}
          </div>
          <dl className="grid grid-cols-2 gap-x-5 gap-y-3 text-sm sm:justify-self-end">
            <dt className="text-muted-foreground">Order date</dt>
            <dd className="text-right">{formatDate(order.date)}</dd>
            <dt className="text-muted-foreground">Expected</dt>
            <dd className="text-right">{order.expectedDate ? formatDate(order.expectedDate) : "—"}</dd>
            {record.linkedQuote && (
              <>
                <dt className="text-muted-foreground">Purchase quote</dt>
                <dd className="text-right">
                  <Link href={`/b/${businessId}/purchases/quotes/${record.linkedQuote.id}`} className="font-medium text-primary hover:underline">
                    {record.linkedQuote.quote_number}
                  </Link>
                </dd>
              </>
            )}
            <dt className="text-muted-foreground">Supplier reference</dt>
            <dd className="text-right">{order.reference || "—"}</dd>
            {order.subject && (
              <>
                <dt className="text-muted-foreground">Subject</dt>
                <dd className="max-w-xs text-right">{order.subject}</dd>
              </>
            )}
            <dt className="text-muted-foreground">Project</dt>
            <dd className="text-right"><ProjectLinks businessId={businessId} projects={linkedProjects} /></dd>
          </dl>
        </div>

        <div className="mt-6 overflow-x-auto">
          <table className="data-table min-w-table-2xl">
            <thead>
              <tr>
                <th>Item / description</th>
                <th className="text-right!">{showReceiving ? "Ordered" : "Qty"}</th>
                {showReceiving && <th className="text-right!">Received</th>}
                {showReceiving && <th className="text-right!">To receive</th>}
                <th className="text-right!">Unit price</th>
                <th>Tax code</th>
                <th className="text-right!">VAT</th>
                {showLineProjects && <th>Project</th>}
                <th className="text-right!">Amount</th>
              </tr>
            </thead>
            <tbody>
              {lines.map((line) => (
                <tr key={line.id}>
                  <td>
                    <span className="font-medium whitespace-pre-line">{line.item ? `${line.item.sku ? `${line.item.sku} · ` : ""}${line.item.name}` : line.description}</span>
                    {line.item && <span className="mt-0.5 block whitespace-pre-line text-xs text-muted-foreground">{line.description}</span>}
                  </td>
                  <td className="money text-right">{quantityMicrosToInput(line.quantityMicros)}</td>
                  {showReceiving && <td className="money text-right">{line.item ? quantityMicrosToInput(line.receivedMicros) : "—"}</td>}
                  {showReceiving && <td className="money text-right">{line.item ? quantityMicrosToInput(line.remainingMicros) : "—"}</td>}
                  <td className="money text-right">{formatMoney(line.unitPriceMinor, currency)}</td>
                  <td>{line.taxCode ? `${line.taxCode.name} (${rateBasisPointsToPercent(line.taxCode.rate_basis_points)}%)` : "—"}</td>
                  <td className="money text-right">{formatMoney(line.taxAmountMinor + lineDocumentDiscountTax(line), currency)}</td>
                  {showLineProjects && <td><ProjectLinks businessId={businessId} projects={line.project ? [line.project] : []} empty="—" /></td>}
                  <td className="money text-right">{formatMoney(line.grossAmountMinor + lineDocumentDiscountGross(line), currency)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>

        <dl className="mt-6 ml-auto w-full max-w-xs space-y-2 text-sm">
          <SubtotalRows subtotalMinor={order.subtotalMinor} discount={documentDiscountSummary(order, lines)} currency={currency} />
          <div className="flex justify-between">
            <dt className="text-muted-foreground">VAT</dt>
            <dd className="money">{formatMoney(order.taxMinor, currency)}</dd>
          </div>
          <div className="flex justify-between border-t border-border pt-2 text-base font-semibold">
            <dt>Total</dt>
            <dd className="money">{formatMoney(order.totalMinor, currency)}</dd>
          </div>
        </dl>

        {(order.status === "issued" || order.status === "closed" || invoicing.invoiceCount > 0) && (
          <section className="mt-8 border-t border-border pt-5">
            <h2 className="mb-3 text-sm font-semibold">Invoicing</h2>
            <div className="max-w-2xl">
              <InvoicingOverview currencyCode={currency} minorUnit={record.currencyMinorUnit} amounts={invoicing.amounts} payments={payments} paymentLabels={{ received: "Paid", credited: "Debited" }} />
            </div>
          </section>
        )}

        <section className="mt-8 border-t border-border pt-5">
          <h2 className="text-sm font-semibold">Related purchase invoices</h2>
          {record.relatedInvoices.length ? (
            <div className="mt-3 overflow-x-auto rounded-md border border-border">
              <table className="data-table min-w-table-lg">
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
              </table>
            </div>
          ) : (
            <p className="mt-2 text-sm text-muted-foreground">No purchase invoices linked yet.</p>
          )}
        </section>

        <section className="mt-8 border-t border-border pt-5">
          <h2 className="text-sm font-semibold">Goods receipts</h2>
          {record.goodsReceipts.length ? (
            <div className="mt-3 overflow-x-auto rounded-md border border-border">
              <table className="data-table min-w-table-sm">
                <thead><tr><th>Receipt</th><th>Date</th><th>Status</th></tr></thead>
                <tbody>
                  {record.goodsReceipts.map((receipt) => (
                    <tr key={receipt.id}>
                      <td><Link href={`/b/${businessId}/purchases/goods-receipts/${receipt.id}`} className="tabular font-medium text-primary hover:underline">{receipt.receipt_number}</Link></td>
                      <td>{formatDate(receipt.date)}</td>
                      <td><StatusBadge status={receipt.document_status} /></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            <p className="mt-2 text-sm text-muted-foreground">No goods receipts linked yet.</p>
          )}
        </section>
      </article>
      <LinkedProformas businessId={businessId} basePath="/purchases/proformas" rows={listPurchaseProformasFor(businessId, user.id, "order", orderId)} />
      </DocumentViewLayout>
    </div>
  );
}
