import { PageHeader } from "@/components/page-header";
import { SubtotalRows } from "@/components/documents/subtotal-rows";
import { documentDiscountSummary, lineDocumentDiscountGross, lineDocumentDiscountTax } from "@/modules/accounting/calculations/document-pricing";
import Link from "@/components/ui/link";
import { notFound } from "next/navigation";
import { NoticeToast } from "@/components/notice-toast";
import { requireModule } from "@/core/permissions/require-module";
import { formatDate, formatMoney } from "@/core/format";
import { quantityMicrosToInput, rateBasisPointsToPercent } from "@/modules/accounting/calculations/money";
import { getSalesOrder, listSalesOrderRevisions } from "@/modules/sales-orders/sales-order-service";
import { StatusBadge } from "@/components/status-badge";
import { SalesOrderViewActions } from "@/modules/sales-orders/sales-order-view-actions";
import { DocumentRevisionSwitcher } from "@/components/documents/document-revision-switcher";
import { toRevisionItems } from "@/components/documents/revision-items";
import { ProjectLinks } from "@/modules/projects/project-links";
import { buildDocumentEmailContext, buildDocumentEmailDefaults } from "@/modules/email/email-defaults";
import { DocumentFlowStepper, type FlowStep } from "@/components/documents/document-flow-stepper";
import { DONE_INVOICE_STATUSES, fulfillmentFlowStep, linkedDocumentsFlowStep } from "@/components/documents/flow-steps";
import { Breadcrumbs } from "@/components/breadcrumbs";
import { OlderRevisionBanner } from "@/components/documents/older-revision-banner";
import { getDocumentViewData } from "@/modules/document-templates/document-data-extractor";
import { DocumentViewLayout } from "@/modules/document-templates/components/document-view-layout";
import { LinkedProformas } from "@/modules/proformas/linked-proformas";
import { listSalesProformasFor } from "@/modules/sales-proformas/proforma-service";
import { InvoicingOverview } from "@/modules/sales-orders/invoicing-overview";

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
  const linkedProjects = Array.from(new Map(lines.flatMap((line) => line.project ? [[line.project.id, line.project] as const] : [])).values());
  const showLineProjects = linkedProjects.length > 1;
  // Delivery columns only for stock lines; a services order has nothing to deliver.
  const showDelivery = lines.some((line) => line.item);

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
      ...linkedDocumentsFlowStep(
        record.relatedInvoices.map((invoice) => ({ id: invoice.id, number: invoice.invoice_number, status: invoice.document_status, amount: formatMoney(invoice.total_minor, invoice.currency_code) })),
        { key: "invoice", label: "Sales invoice", href: (id) => `/b/${businessId}/sales/invoices/${id}`, listHref: `/b/${businessId}/sales/invoices`, plural: "Invoices", doneStatuses: DONE_INVOICE_STATUSES, emptyStatus: "Not invoiced", total: formatMoney(record.relatedInvoices.filter((invoice) => invoice.currency_code === currency).reduce((sum, invoice) => sum + invoice.total_minor, 0), currency) }
      ),
      // Partly invoiced stays pending until the invoices cover the order.
      ...(invoicing.status === "partly_invoiced" ? { statusLabel: "partly_invoiced", state: "pending" as const } : {}),
    },
    fulfillmentFlowStep(lines, { key: "fulfillment", label: "Fulfillment", kind: "delivery", inventoryEnabled: access.modules.includes("inventory") }),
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
          inventoryEnabled={access.modules.includes("inventory")}
          hasDeliverableItems={lines.some((line) => Boolean(line.itemId) && line.remainingMicros > 0)}
          emailDefaults={emailDefaults}
          linkedInvoice={record.relatedInvoices.length === 1 ? { id: record.relatedInvoices[0].id, invoice_number: record.relatedInvoices[0].invoice_number } : undefined}
          invoicing={{ currencyCode: currency, minorUnit: record.currencyMinorUnit, amountsIncludeTax: Boolean(order.amountsIncludeTax), amounts: invoicing.amounts, hasInvoices: record.relatedInvoices.length > 0 }}
        />
      </PageHeader>

      <DocumentViewLayout
        data={viewBundle.data}
        settings={viewBundle.settings}
        variant={viewBundle.variant}
        pdfUrl={viewBundle.pdfUrl}
        templatePicker={viewBundle.templatePicker}
        documentNumber={order.orderNumber}
      >
        <DocumentFlowStepper steps={flowSteps} />
        {currency !== access.business.currency && <section aria-label="Currency snapshot" className="mb-5 rounded-lg border border-border bg-surface-raised p-4"><dl className="grid gap-4 text-sm sm:grid-cols-2 lg:grid-cols-4"><div><dt className="text-xs text-muted-foreground">Exchange rate</dt><dd className="money mt-1">1 {currency} = {order.exchangeRateToBase} {access.business.currency}</dd></div><div><dt className="text-xs text-muted-foreground">Rate date</dt><dd className="mt-1">{formatDate(order.exchangeRateDate)}</dd></div><div><dt className="text-xs text-muted-foreground">Rate source</dt><dd className="mt-1">{order.exchangeRateSource}</dd></div><div><dt className="text-xs text-muted-foreground">Total in {access.business.currency}</dt><dd className="money mt-1 font-semibold">{formatMoney(order.baseTotalMinor, access.business.currency)}</dd></div></dl><p className="mt-3 text-xs text-muted-foreground">VAT {formatMoney(order.baseTaxMinor, access.business.currency)}</p></section>}
        <article className="rounded-xl border border-border bg-surface-raised shadow-sm p-5 sm:p-7 dark:shadow-none">
          <div className="grid gap-6 border-b border-border pb-6 sm:grid-cols-2 -mx-5 -mt-5 bg-surface-muted/30 p-5 sm:-mx-7 sm:-mt-7 sm:p-7 rounded-t-xl"><div><p className="text-xs font-semibold tracking-[0.08em] text-muted-foreground uppercase">Bill to</p><p className="mt-2 font-semibold"><Link href={`/b/${businessId}/customers/${customer.id}`} className="hover:text-primary hover:underline transition-colors">{customer.name}</Link></p>{customer.email && <p className="mt-1 text-sm text-muted-foreground">{customer.email}</p>}{customer.phone && <p className="text-sm text-muted-foreground">{customer.phone}</p>}</div><dl className="grid grid-cols-2 gap-x-5 gap-y-3 text-sm sm:justify-self-end"><dt className="text-muted-foreground">Order date</dt><dd className="text-right">{formatDate(order.orderDate)}</dd>{order.deliveryDate && <><dt className="text-muted-foreground">Delivery date</dt><dd className="text-right">{formatDate(order.deliveryDate)}</dd></>}{record.linkedQuote && <><dt className="text-muted-foreground">Sales quote</dt><dd className="text-right"><Link href={`/b/${businessId}/sales/quotes/${record.linkedQuote.id}`} className="font-medium text-primary hover:underline">{record.linkedQuote.quote_number}</Link></dd></>}<dt className="text-muted-foreground">Customer PO no.</dt><dd className="text-right">{order.reference || "—"}</dd>{order.subject && <><dt className="text-muted-foreground">Subject</dt><dd className="max-w-xs text-right">{order.subject}</dd></>}<dt className="text-muted-foreground">Project</dt><dd className="text-right"><ProjectLinks businessId={businessId} projects={linkedProjects} /></dd></dl></div>
          <div className="mt-6 overflow-x-auto"><table className={`data-table ${showLineProjects ? "min-w-table-2xl" : "min-w-table-xl"}`}><thead><tr><th>Item / description</th><th className="text-right!">Qty</th>{showDelivery && <><th className="text-right!">Delivered</th><th className="text-right!">To deliver</th></>}<th className="text-right!">Unit price</th><th>Tax code</th><th className="text-right!">VAT</th>{showLineProjects && <th>Project</th>}<th className="text-right!">Amount</th></tr></thead><tbody>{lines.map((line) => <tr key={line.id}><td><span className="font-medium whitespace-pre-line">{line.item ? `${line.item.sku ? `${line.item.sku} — ` : ""}${line.item.name}` : line.description}</span>{line.item && <span className="mt-0.5 block whitespace-pre-line text-xs text-muted-foreground">{line.description}</span>}</td><td className="money text-right">{quantityMicrosToInput(line.quantityMicros)}</td>{showDelivery && <><td className="money text-right">{line.item ? quantityMicrosToInput(line.receivedMicros) : "—"}</td><td className="money text-right">{line.item ? quantityMicrosToInput(line.remainingMicros) : "—"}</td></>}<td className="money text-right">{formatMoney(line.unitPriceMinor, currency)}</td><td>{line.taxCode ? `${line.taxCode.name} (${rateBasisPointsToPercent(line.taxCode.rate_basis_points)}%)` : "—"}</td><td className="money text-right">{formatMoney(line.taxAmountMinor + lineDocumentDiscountTax(line), currency)}</td>{showLineProjects && <td><ProjectLinks businessId={businessId} projects={line.project ? [line.project] : []} empty="—" /></td>}<td className="money text-right">{formatMoney(line.grossAmountMinor + lineDocumentDiscountGross(line), currency)}</td></tr>)}</tbody></table></div>
          <dl className="mt-6 ml-auto w-full max-w-xs space-y-2 text-sm"><SubtotalRows subtotalMinor={order.subtotalMinor} discount={documentDiscountSummary(order, lines)} currency={currency} /><div className="flex justify-between"><dt className="text-muted-foreground">VAT</dt><dd className="money">{formatMoney(order.taxMinor, currency)}</dd></div><div className="flex justify-between border-t border-border pt-2 text-base font-semibold"><dt>Total</dt><dd className="money">{formatMoney(order.totalMinor, currency)}</dd></div></dl>
          {(order.documentStatus === "active" || order.documentStatus === "completed" || invoicing.invoiceCount > 0) && <section className="mt-8 border-t border-border pt-5"><h2 className="mb-3 text-sm font-semibold">Invoicing</h2><div className="max-w-2xl"><InvoicingOverview currencyCode={currency} minorUnit={record.currencyMinorUnit} amounts={invoicing.amounts} payments={payments} /></div></section>}<section className="mt-8 border-t border-border pt-5"><h2 className="text-sm font-semibold">Related invoices</h2>{record.relatedInvoices?.length ? <div className="mt-3 overflow-x-auto rounded-md border border-border"><table className="data-table min-w-table-lg"><thead><tr><th>Invoice</th><th>Date</th><th>Status</th><th>Payment</th><th className="text-right!">Excl. VAT</th><th className="text-right!">Total</th><th className="text-right!">Balance due</th></tr></thead><tbody>{record.relatedInvoices.map((invoice) => <tr key={invoice.id}><td><Link href={`/b/${businessId}/sales/invoices/${invoice.id}`} className="tabular font-medium text-primary hover:underline">{invoice.invoice_number}</Link></td><td>{formatDate(invoice.invoice_date)}</td><td><StatusBadge status={invoice.document_status} /></td><td>{invoice.payment_status ? <StatusBadge status={invoice.payment_status} /> : "—"}</td><td className="money text-right">{formatMoney(invoice.subtotal_minor, invoice.currency_code)}</td><td className="money text-right">{formatMoney(invoice.total_minor, invoice.currency_code)}</td><td className="money text-right">{invoice.balance_minor === null ? "—" : formatMoney(invoice.balance_minor, invoice.currency_code)}</td></tr>)}</tbody></table></div> : <p className="mt-2 text-sm text-muted-foreground">No invoices linked yet.</p>}</section><LinkedProformas businessId={businessId} basePath="/sales/proformas" rows={listSalesProformasFor(businessId, user.id, "order", orderId)} />
        </article>
      </DocumentViewLayout>
    </div>
  );
}

