import { PageHeader } from "@/components/page-header";
import { SubtotalRows } from "@/components/documents/subtotal-rows";
import { documentDiscountSummary, lineDocumentDiscountGross, lineDocumentDiscountTax } from "@/modules/accounting/calculations/document-pricing";
import Link from "@/components/ui/link";
import { notFound } from "next/navigation";
import { NoticeToast } from "@/components/notice-toast";
import { requireModule } from "@/core/permissions/require-module";
import { formatDate, formatMoney } from "@/core/format";
import { quantityMicrosToInput } from "@/modules/accounting/calculations/money";
import { getPurchaseQuote, listPurchaseQuoteRevisions } from "@/modules/purchase-quotes/purchase-quote-service";
import { StatusBadge } from "@/components/status-badge";
import { PurchaseQuoteViewActions } from "@/modules/purchase-quotes/purchase-quote-view-actions";
import { DocumentRevisionSwitcher } from "@/components/documents/document-revision-switcher";
import { toRevisionItems } from "@/components/documents/revision-items";
import { ProjectLinks } from "@/modules/projects/project-links";
import { buildDocumentEmailContext, buildDocumentEmailDefaults } from "@/modules/email/email-defaults";
import { Breadcrumbs } from "@/components/breadcrumbs";
import { OlderRevisionBanner } from "@/components/documents/older-revision-banner";
import { DocumentFlowStepper, type FlowStep } from "@/components/documents/document-flow-stepper";
import { DONE_INVOICE_STATUSES, DONE_ORDER_STATUSES, linkedDocumentsFlowStep } from "@/components/documents/flow-steps";
import { getDocumentViewData } from "@/modules/document-templates/document-data-extractor";
import { DocumentViewLayout } from "@/modules/document-templates/components/document-view-layout";
import { LinkedProformas } from "@/modules/proformas/linked-proformas";
import { LinkedOrders } from "@/components/documents/linked-orders";
import { listPurchaseProformasFor } from "@/modules/purchase-proformas/proforma-service";

export default async function PurchaseQuoteViewPage({
  params,
  searchParams,
}: {
  params: Promise<{ businessId: string; quoteId: string }>;
  searchParams: Promise<{ notice?: string }>;
}) {
  const { businessId, quoteId } = await params;
  const { notice } = await searchParams;
  const { user, access } = await requireModule(businessId, "purchases");
  const record = getPurchaseQuote(businessId, user.id, quoteId);
  if (!record) notFound();
  const { quote, supplier, lines } = record;
  const currency = quote.currencyCode;
  const linkedProjects = Array.from(
    new Map(lines.flatMap((line) => (line.project ? [[line.project.id, line.project] as const] : []))).values(),
  );
  const showLineProjects = linkedProjects.length > 1;

  const viewBundle = getDocumentViewData(
    businessId,
    user.id,
    access.business.name,
    access.business.currency,
    "purchase-quote",
    quoteId
  );

  const revisions = listPurchaseQuoteRevisions(businessId, user.id, quoteId);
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

  // One order: a link to it; several: the flow strip lists them.
  const linkedOrder = record.linkedOrders.length === 1 ? record.linkedOrders[0] : undefined;
  const flowSteps: FlowStep[] = [
    {
      key: "quote",
      label: "Purchase quote",
      documentNumber: quote.quoteNumber,
      statusLabel: quote.documentStatus,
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
      record.linkedInvoices.map((invoice) => ({ id: invoice.id, number: invoice.internal_number, status: invoice.document_status, amount: formatMoney(invoice.total_minor, invoice.currency_code) })),
      { key: "invoice", label: "Purchase invoice", href: (id) => `/b/${businessId}/purchases/invoices/${id}`, listHref: `/b/${businessId}/purchases/invoices`, plural: "Invoices", doneStatuses: DONE_INVOICE_STATUSES, total: formatMoney(record.linkedInvoices.filter((invoice) => invoice.currency_code === quote.currencyCode).reduce((sum, invoice) => sum + invoice.total_minor, 0), quote.currencyCode) }
    ),
    {
      key: "receipt",
      label: "Goods receipt",
      state: "pending",
    },
  ];

  return (
    <div className="page-container">
      <NoticeToast message={notice} />
      <Breadcrumbs
        businessId={businessId}
        items={[
          { label: "Purchase quotes", href: `/b/${businessId}/purchases/quotes` },
          { label: quote.quoteNumber },
        ]}
      />

      <OlderRevisionBanner viewingId={quote.id} revisionNumber={quote.revisionNumber} status={quote.documentStatus} revisions={revisions} numberOf={(r) => r.quote_number} baseHref={`/b/${businessId}/purchases/quotes`} noun="quote" />

      <PageHeader
        stacked
        title={quote.quoteNumber}
        titleClassName="tabular"
        badges={<>
          <DocumentRevisionSwitcher currentId={quote.id} baseHref={`/b/${businessId}/purchases/quotes`} revisions={toRevisionItems(revisions)} />
          <StatusBadge status={quote.documentStatus} />
        </>}
        meta={<>
          <p className="mt-2 text-base font-medium">
            <Link href={`/b/${businessId}/suppliers/${supplier.id}`} className="hover:text-primary hover:underline transition-colors">
              {supplier.name}
            </Link>
          </p>
          <p className="mt-1 text-sm text-muted-foreground">
            Quote date: {formatDate(quote.quoteDate)}
            {quote.expiryDate ? ` · Valid until: ${formatDate(quote.expiryDate)}` : ""}
          </p>
          <div className="mt-3 flex flex-wrap items-baseline gap-x-5 gap-y-1">
            <span className="money text-xl font-semibold">{formatMoney(quote.totalMinor, currency)}</span>
          </div>
        </>}
      >
        <PurchaseQuoteViewActions
          businessId={businessId}
          quoteId={quote.id}
          quoteNumber={quote.quoteNumber}
          documentStatus={quote.documentStatus}
          emailDefaults={emailDefaults}
          linkedOrder={linkedOrder ? { id: linkedOrder.id, order_number: linkedOrder.order_number } : undefined}
          hasOrders={record.linkedOrders.length > 0}
        />
      </PageHeader>

      <DocumentViewLayout
        data={viewBundle.data}
        settings={viewBundle.settings}
        variant={viewBundle.variant}
        pdfUrl={viewBundle.pdfUrl}
        templatePicker={viewBundle.templatePicker}
        documentNumber={quote.quoteNumber}
      >
        <DocumentFlowStepper steps={flowSteps} />

      {currency !== access.business.currency && (
        <section aria-label="Currency snapshot" className="mb-5 rounded-lg border border-border bg-surface-raised p-4">
          <dl className="grid gap-4 text-sm sm:grid-cols-2 lg:grid-cols-4">
            <div>
              <dt className="text-xs text-muted-foreground">Exchange rate</dt>
              <dd className="money mt-1">
                1 {currency} = {quote.exchangeRateToBase} {access.business.currency}
              </dd>
            </div>
            <div>
              <dt className="text-xs text-muted-foreground">Rate date</dt>
              <dd className="mt-1">{formatDate(quote.exchangeRateDate)}</dd>
            </div>
            <div>
              <dt className="text-xs text-muted-foreground">Rate source</dt>
              <dd className="mt-1">{quote.exchangeRateSource}</dd>
            </div>
            <div>
              <dt className="text-xs text-muted-foreground">Total in {access.business.currency}</dt>
              <dd className="money mt-1 font-semibold">{formatMoney(quote.baseTotalMinor, access.business.currency)}</dd>
            </div>
          </dl>
          <p className="mt-3 text-xs text-muted-foreground">
            VAT {formatMoney(quote.baseTaxMinor, access.business.currency)}
          </p>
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
            <dt className="text-muted-foreground">Quote date</dt>
            <dd className="text-right">{formatDate(quote.quoteDate)}</dd>
            <dt className="text-muted-foreground">Valid until</dt>
            <dd className="text-right">{quote.expiryDate ? formatDate(quote.expiryDate) : "—"}</dd>
            <dt className="text-muted-foreground">Supplier quote no.</dt>
            <dd className="text-right">{quote.reference || "—"}</dd>
            {quote.subject && (
              <>
                <dt className="text-muted-foreground">Subject</dt>
                <dd className="max-w-xs text-right">{quote.subject}</dd>
              </>
            )}
            <dt className="text-muted-foreground">Project</dt>
            <dd className="text-right">
              <ProjectLinks businessId={businessId} projects={linkedProjects} />
            </dd>
          </dl>
        </div>

        <div className="mt-6 overflow-x-auto">
          <table className={`data-table ${showLineProjects ? "min-w-table-2xl" : "min-w-table-xl"}`}>
            <thead>
              <tr>
                <th>Item / description</th>
                <th className="text-right!">Qty</th>
                <th className="text-right!">Unit price</th>
                <th className="text-right!">Discount</th>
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
                    <span className="font-medium">
                      {line.item ? `${line.item.sku ? `${line.item.sku} · ` : ""}${line.item.name}` : line.description}
                    </span>
                    {line.item && <span className="mt-0.5 block whitespace-pre-line text-xs text-muted-foreground">{line.description}</span>}
                  </td>
                  <td className="money text-right">{quantityMicrosToInput(line.quantityMicros)}</td>
                  <td className="money text-right">{formatMoney(line.unitPriceMinor, currency)}</td>
                  <td className="money text-right">
                    {line.discountType === "percentage"
                      ? `${line.discountValue}%`
                      : line.discountType === "fixed"
                        ? formatMoney(Number(line.discountValue) * 100, currency)
                        : "—"}
                  </td>
                  <td>{line.taxCode ? line.taxCode.name : "—"}</td>
                  <td className="money text-right">{formatMoney(line.taxAmountMinor + lineDocumentDiscountTax(line), currency)}</td>
                  {showLineProjects && (
                    <td>
                      <ProjectLinks businessId={businessId} projects={line.project ? [line.project] : []} empty="—" />
                    </td>
                  )}
                  <td className="money text-right">{formatMoney(line.grossAmountMinor + lineDocumentDiscountGross(line), currency)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>

        <dl className="mt-6 ml-auto w-full max-w-xs space-y-2 text-sm">
          <SubtotalRows subtotalMinor={quote.subtotalMinor} discount={documentDiscountSummary(quote, lines)} currency={currency} />
          <div className="flex justify-between">
            <dt className="text-muted-foreground">VAT</dt>
            <dd className="money">{formatMoney(quote.taxMinor, currency)}</dd>
          </div>
          <div className="flex justify-between border-t border-border pt-2 text-base font-semibold">
            <dt>Total</dt>
            <dd className="money">{formatMoney(quote.totalMinor, currency)}</dd>
          </div>
        </dl>

        <LinkedOrders businessId={businessId} side="purchases" rows={record.linkedOrders} />
        <LinkedProformas businessId={businessId} side="purchases" rows={listPurchaseProformasFor(businessId, user.id, "quote", quoteId)} />
      </article>
      </DocumentViewLayout>
    </div>
  );
}

