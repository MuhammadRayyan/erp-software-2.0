import { PageHeader } from "@/components/page-header";
import { getBillScanForPurchaseInvoice } from "@/modules/bill-scans/bill-scan-service";
import { ATTACHMENT_ACCEPT, ATTACHMENT_LIMITS, listPurchaseInvoiceAttachments } from "@/modules/attachments/document-attachment-service";
import { AttachmentsPanel } from "@/modules/attachments/attachments-panel";
import { Paperclip } from "lucide-react";
import { SubtotalRows } from "@/components/documents/subtotal-rows";
import { documentDiscountSummary, lineDocumentDiscountGross } from "@/modules/accounting/calculations/document-pricing";
import Link from "@/components/ui/link";
import { notFound } from "next/navigation";
import { NoticeToast } from "@/components/notice-toast";
import { StatusBadge } from "@/components/status-badge";
import { requireModule } from "@/core/permissions/require-module";
import { formatDate, formatMoney, getCurrencyMinorUnit } from "@/core/format";
import { quantityMicrosToInput, rateBasisPointsToPercent } from "@/modules/accounting/calculations/money";
import { ProjectLinks } from "@/modules/projects/project-links";
import { getPurchaseInvoice } from "@/modules/purchase-invoices/purchase-invoice-service";
import { PurchaseInvoiceViewActions } from "@/modules/purchase-invoices/purchase-invoice-view-actions";
import { getLatestApprovalForEntity } from "@/modules/approvals/approval-service";
import { DocumentApprovalBanner } from "@/components/approvals/document-approval-banner";
import { DocumentFlowStepper, type FlowStep } from "@/components/documents/document-flow-stepper";
import { settlementFlowStep } from "@/components/documents/flow-steps";
import { Breadcrumbs } from "@/components/breadcrumbs";
import { listPartyCredits } from "@/modules/settlement/party-credit-service";
import { PartyCreditBanner } from "@/modules/settlement/party-credit-banner";
import { getDocumentViewData } from "@/modules/document-templates/document-data-extractor";
import { AmendedBadge, PostingHistory } from "@/components/documents/posting-history";
import { DocumentViewLayout } from "@/modules/document-templates/components/document-view-layout";

export default async function PurchaseInvoiceViewPage({
  params,
  searchParams,
}: {
  params: Promise<{ businessId: string; invoiceId: string }>;
  searchParams: Promise<{ notice?: string }>;
}) {
  const { businessId, invoiceId } = await params;
  const { notice } = await searchParams;
  const { user, access } = await requireModule(businessId, "purchases");
  const record = getPurchaseInvoice(businessId, user.id, invoiceId);
  const sourceBill = record ? getBillScanForPurchaseInvoice(businessId, user.id, invoiceId) : null;
  const attachments = record ? listPurchaseInvoiceAttachments(businessId, user.id, invoiceId) : [];
  if (!record) notFound();
  const { invoice, supplier, lines } = record;
  const currency = invoice.currencyCode;
  const linkedProjects = Array.from(
    new Map(lines.flatMap((line) => (line.project ? [[line.project.id, line.project] as const] : []))).values()
  );
  const showLineProjects = linkedProjects.length > 1;

  const viewBundle = getDocumentViewData(
    businessId,
    user.id,
    access.business.name,
    access.business.currency,
    "purchase-invoice",
    invoiceId
  );

  const availableCredits = invoice.documentStatus === "posted" && record.balanceMinor > 0
    ? listPartyCredits(businessId, user.id, "supplier", supplier.id, { applicableToDocumentId: invoiceId }).filter((c) => c.currencyCode === currency)
    : [];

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
      documentNumber: record.order?.orderNumber,
      href: record.order ? `/b/${businessId}/purchases/orders/${record.order.id}` : undefined,
      statusLabel: record.order?.status,
      state: record.order ? "completed" : "skipped",
    },
    {
      key: "invoice",
      label: "Purchase invoice",
      documentNumber: invoice.internalNumber,
      statusLabel: invoice.documentStatus,
      state: "current",
    },
    settlementFlowStep({
      key: "settlement",
      label: "Payment & goods receipt",
      documentStatus: invoice.documentStatus,
      paymentStatus: record.paymentStatus,
      totalMinor: invoice.totalMinor,
      balanceMinor: record.balanceMinor,
      goods: access.modules.includes("inventory") && record.goodsReceived !== null ? { done: record.goodsReceived, doneLabel: "Received" } : null,
      detail:
        invoice.documentStatus === "posted"
          ? record.balanceMinor === 0
            ? "Full settlement"
            : `Balance: ${formatMoney(record.balanceMinor, currency)}`
          : undefined,
    }),
  ];

  return (
    <div className="page-container">
      <NoticeToast message={notice} />
      <Breadcrumbs
        businessId={businessId}
        items={[
          { label: "Purchase invoices", href: `/b/${businessId}/purchases/invoices` },
          { label: invoice.internalNumber },
        ]}
      />
      <PageHeader
        stacked
        title={invoice.internalNumber}
        titleClassName="tabular"
        badges={<>
          <StatusBadge status={invoice.documentStatus} />
          {record.paymentStatus && <StatusBadge status={record.paymentStatus} />}
          <AmendedBadge journals={record.amendmentJournals} />
        </>}
        meta={<>
          <p className="mt-2 text-base font-medium">
            <Link href={`/b/${businessId}/suppliers/${supplier.id}`} className="hover:text-primary hover:underline transition-colors">
              {supplier.name}
            </Link>
          </p>
          <p className="mt-1 text-sm text-muted-foreground">
            Supplier invoice no.: {invoice.supplierInvoiceNumber} · Invoice date: {formatDate(invoice.invoiceDate)} · Due: {formatDate(invoice.dueDate)}
            {sourceBill && (
              <> · <Link href={`/b/${businessId}/purchases/invoices/${invoiceId}?tab=attachments`} className="text-primary hover:underline">Uploaded bill</Link></>
            )}
          </p>
          <div className="mt-3 flex flex-wrap items-baseline gap-x-5 gap-y-1">
            {invoice.documentStatus === "void" ? (
              <>
                <span className="money text-xl font-semibold line-through text-muted-foreground">{formatMoney(invoice.totalMinor, currency)}</span>
                <span className="text-sm font-semibold text-danger">
                  Voided · 0.00 balance
                  {record.reversalJournal ? (
                    <> (Reversal: <Link href={`/b/${businessId}/accounting/journal/${record.reversalJournal.id}`} className="underline hover:text-danger/80">{record.reversalJournal.entryNumber}</Link>)</>
                  ) : (
                    " (reversed)"
                  )}
                </span>
              </>
            ) : (
              <>
                <span className="money text-xl font-semibold">{formatMoney(invoice.totalMinor, currency)}</span>
                {invoice.documentStatus === "posted" ? (
                  <span className="money text-sm text-muted-foreground">
                    Balance <strong className="font-semibold text-foreground">{formatMoney(record.balanceMinor, currency)}</strong>
                  </span>
                ) : null}
              </>
            )}
          </div>
        </>}
      >
        <PurchaseInvoiceViewActions
          businessId={businessId}
          invoiceId={invoice.id}
          internalNumber={invoice.internalNumber}
          documentStatus={invoice.documentStatus}
          balanceMinor={record.balanceMinor}
          totalMinor={invoice.totalMinor}
          journalEntryId={record.journal?.id ?? null}
          reversalJournalEntryId={record.reversalJournal?.id ?? null}
          inventoryEnabled={access.modules.includes("inventory")}
          hasInventoryLines={lines.some((line) => Boolean(line.itemId))}
          hasGoodsReceipts={record.goodsReceipts.length > 0}
        />
      </PageHeader>
      <div className="mb-5">
        <DocumentApprovalBanner
          businessId={businessId}
          currentUserId={user.id}
          isAdmin={access.membership.role === "administrator"}
          approval={getLatestApprovalForEntity(businessId, user.id, "purchase_invoice", invoice.id)}
        />
      </div>

      {availableCredits.length > 0 && (
        <PartyCreditBanner
          businessId={businessId}
          side="supplier"
          documentId={invoiceId}
          documentNumber={invoice.internalNumber}
          balanceMinor={record.balanceMinor}
          currencyCode={currency}
          minorUnit={getCurrencyMinorUnit(currency)}
          credits={availableCredits.map((c) => ({ kind: c.kind, sourceId: c.sourceId, number: c.number, date: c.date, currencyCode: c.currencyCode, unallocatedMinor: c.unallocatedMinor }))}
        />
      )}
      <DocumentViewLayout
        data={viewBundle.data}
        settings={viewBundle.settings}
        variant={viewBundle.variant}
        pdfUrl={viewBundle.pdfUrl}
        templatePicker={viewBundle.templatePicker}
        documentNumber={invoice.internalNumber}
        extraTabs={[{
          value: "attachments",
          label: attachments.length ? `Attachments (${attachments.length})` : "Attachments",
          icon: <Paperclip className="size-3.5" />,
          content: <AttachmentsPanel businessId={businessId} invoiceId={invoiceId} attachments={attachments} accept={ATTACHMENT_ACCEPT} limit={ATTACHMENT_LIMITS.perDocument} />,
        }]}
      >
        <DocumentFlowStepper steps={flowSteps} />
        <PostingHistory businessId={businessId} journals={record.amendmentJournals} />


      {currency !== access.business.currency && (
        <section aria-label="Currency snapshot" className="mb-5 rounded-lg border border-border bg-surface-raised p-4">
          <dl className="grid gap-4 text-sm sm:grid-cols-2 lg:grid-cols-4">
            <div>
              <dt className="text-xs text-muted-foreground">Exchange rate</dt>
              <dd className="money mt-1">1 {currency} = {invoice.exchangeRateToBase} {access.business.currency}</dd>
            </div>
            <div>
              <dt className="text-xs text-muted-foreground">Rate date</dt>
              <dd className="mt-1">{formatDate(invoice.exchangeRateDate)}</dd>
            </div>
            <div>
              <dt className="text-xs text-muted-foreground">Rate source</dt>
              <dd className="mt-1">{invoice.exchangeRateSource}</dd>
            </div>
            <div>
              <dt className="text-xs text-muted-foreground">Total in {access.business.currency}</dt>
              <dd className="money mt-1 font-semibold">{formatMoney(invoice.baseTotalMinor, access.business.currency)}</dd>
            </div>
          </dl>
          <p className="mt-3 text-xs text-muted-foreground">VAT {formatMoney(invoice.baseTaxMinor, access.business.currency)}</p>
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
            <dt className="text-muted-foreground">Supplier invoice no.</dt>
            <dd className="text-right tabular">{invoice.supplierInvoiceNumber}</dd>
            <dt className="text-muted-foreground">Invoice date</dt>
            <dd className="text-right">{formatDate(invoice.invoiceDate)}</dd>
            <dt className="text-muted-foreground">Tax date</dt>
            <dd className="text-right">{formatDate(invoice.taxDate)}</dd>
            <dt className="text-muted-foreground">Due date</dt>
            <dd className="text-right">{formatDate(invoice.dueDate)}</dd>
            {record.order && (
              <>
                <dt className="text-muted-foreground">Purchase order</dt>
                <dd className="text-right">
                  <Link href={`/b/${businessId}/purchases/orders/${record.order.id}`} className="font-medium text-primary hover:underline">
                    {record.order.orderNumber}
                  </Link>
                </dd>
              </>
            )}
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
            <dt className="text-muted-foreground">Reference</dt>
            <dd className="text-right">{invoice.reference || "—"}</dd>
            {invoice.subject && (
              <>
                <dt className="text-muted-foreground">Subject</dt>
                <dd className="max-w-xs text-right">{invoice.subject}</dd>
              </>
            )}
            <dt className="text-muted-foreground">Project</dt>
            <dd className="text-right"><ProjectLinks businessId={businessId} projects={linkedProjects} /></dd>
          </dl>
        </div>

        <div className="mt-6 overflow-x-auto">
          <table className={`data-table ${showLineProjects ? "min-w-table-xl" : "min-w-table-lg"}`}>
            <thead>
              <tr>
                <th>Item / description</th>
                <th className="text-right!">Qty</th>
                <th className="text-right!">Unit price</th>
                <th>VAT</th>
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
                    <span className="mt-0.5 block text-xs text-muted-foreground">{line.expenseAccount ? line.expenseAccount.name : line.item ? "Inventory asset from item" : "Expense account unavailable"}</span>
                  </td>
                  <td className="money text-right">{quantityMicrosToInput(line.quantityMicros)}</td>
                  <td className="money text-right">{formatMoney(line.unitPriceMinor, currency)}</td>
                  <td>{line.taxCode ? `${line.taxCode.name} (${rateBasisPointsToPercent(line.taxCode.rate_basis_points)}%)` : "—"}</td>
                  {showLineProjects && <td><ProjectLinks businessId={businessId} projects={line.project ? [line.project] : []} empty="—" /></td>}
                  <td className="money text-right">{formatMoney(line.grossAmountMinor + lineDocumentDiscountGross(line), currency)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>

        <dl className="mt-6 ml-auto w-full max-w-xs space-y-2 text-sm">
          <SubtotalRows subtotalMinor={invoice.subtotalMinor} discount={documentDiscountSummary(invoice, lines)} currency={currency} />
          <div className="flex justify-between">
            <dt className="text-muted-foreground">Input VAT</dt>
            <dd className="money">{formatMoney(invoice.taxMinor, currency)}</dd>
          </div>
          <div className="flex justify-between border-t border-border pt-2 text-base font-semibold">
            <dt>Total</dt>
            <dd className={`money ${invoice.documentStatus === "void" ? "line-through text-muted-foreground" : ""}`}>
              {formatMoney(invoice.totalMinor, currency)}
            </dd>
          </div>
          {invoice.documentStatus === "posted" && (
            <div className="flex justify-between border-t border-border pt-2">
              <dt className="text-muted-foreground">Balance due</dt>
              <dd className="money font-semibold">{formatMoney(record.balanceMinor, currency)}</dd>
            </div>
          )}
          {invoice.documentStatus === "void" && (
            <div className="flex justify-between border-t border-border pt-2 text-sm font-semibold text-danger">
              <dt>Voided balance</dt>
              <dd className="money">0.00 {currency}</dd>
            </div>
          )}
        </dl>

        <section className="mt-8 border-t border-border pt-5">
          <h2 className="text-sm font-semibold">Related</h2>
          <dl className="mt-3 grid gap-3 text-sm sm:grid-cols-3">
            <div>
              <dt className="text-xs text-muted-foreground">Purchase order</dt>
              <dd className="mt-1">{record.order ? <Link href={`/b/${businessId}/purchases/orders/${record.order.id}`} className="tabular font-medium text-primary hover:underline">{record.order.orderNumber}</Link> : "Not linked"}</dd>
            </div>
            <div>
              <dt className="text-xs text-muted-foreground">Project</dt>
              <dd className="mt-1"><ProjectLinks businessId={businessId} projects={linkedProjects} /></dd>
            </div>
            <div>
              <dt className="text-xs text-muted-foreground">Journal entry</dt>
              <dd className="mt-1">{record.journal ? <Link href={`/b/${businessId}/accounting/journal/${record.journal.id}`} className="tabular font-medium text-primary hover:underline">{record.journal.entryNumber}</Link> : "Not posted"}</dd>
            </div>
          </dl>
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

        <section className="mt-8 border-t border-border pt-5">
          <h2 className="text-sm font-semibold">Payments</h2>
          {record.payments.length ? (
            <div className="mt-3 overflow-x-auto rounded-md border border-border">
              <table className="data-table min-w-table-sm">
                <thead><tr><th>Payment</th><th>Date</th><th>Reference</th><th className="text-right!">Allocated</th></tr></thead>
                <tbody>
                  {record.payments.map((payment) => (
                    <tr key={payment.id}>
                      <td><Link href={`/b/${businessId}/purchases/payments/${payment.id}`} className="tabular font-medium text-primary hover:underline">{payment.paymentNumber}</Link></td>
                      <td>{formatDate(payment.date)}</td>
                      <td className="text-muted-foreground">{payment.reference || "—"}</td>
                      <td className="money text-right">{formatMoney(payment.allocatedMinor, currency)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            <p className="mt-2 text-sm text-muted-foreground">
              {invoice.documentStatus === "posted" ? "No supplier payments recorded." : "Payments become available after posting."}
            </p>
          )}
        </section>
      </article>
      </DocumentViewLayout>
    </div>
  );
}
