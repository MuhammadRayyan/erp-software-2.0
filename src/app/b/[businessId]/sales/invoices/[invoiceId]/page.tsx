import { PageHeader } from "@/components/page-header";
import { SubtotalRows } from "@/components/documents/subtotal-rows";
import { documentDiscountSummary, lineDocumentDiscountGross } from "@/modules/accounting/calculations/document-pricing";
import Link from "@/components/ui/link";
import { StatusBadge } from "@/components/status-badge";
import { Tag } from "lucide-react";
import { notFound } from "next/navigation";
import { NoticeToast } from "@/components/notice-toast";
import { requireModule } from "@/core/permissions/require-module";
import { formatDate, formatMoney, getCurrencyMinorUnit } from "@/core/format";
import { quantityMicrosToInput, rateBasisPointsToPercent } from "@/modules/accounting/calculations/money";
import { getCustomFieldValuesForEntities, listCustomFieldDefinitions } from "@/modules/custom-fields/custom-field-service";
import { formatCustomFieldValue } from "@/modules/custom-fields/custom-field-display";
import { getInvoice } from "@/modules/sales-invoices/invoice-service";
import { getInvoiceReissueLinks, getReissuePlan } from "@/modules/sales-invoices/reissue-service";
import { DocumentStatusBadge, PaymentStatusBadge } from "@/modules/sales-invoices/invoice-status";
import { InvoiceViewActions } from "@/modules/sales-invoices/invoice-view-actions";
import { getLatestApprovalForEntity } from "@/modules/approvals/approval-service";
import { DocumentApprovalBanner } from "@/components/approvals/document-approval-banner";
import { ProjectLinks } from "@/modules/projects/project-links";
import { emirateLabels, type Emirate } from "@/modules/tax/uae-vat-config";
import { buildDocumentEmailContext, buildDocumentEmailDefaults } from "@/modules/email/email-defaults";
import { DocumentFlowStepper, type FlowStep } from "@/components/documents/document-flow-stepper";
import { settlementFlowStep } from "@/components/documents/flow-steps";
import { Breadcrumbs } from "@/components/breadcrumbs";
import { listPartyCredits } from "@/modules/settlement/party-credit-service";
import { PartyCreditBanner } from "@/modules/settlement/party-credit-banner";
import { getDocumentViewData } from "@/modules/document-templates/document-data-extractor";
import { DocumentViewLayout } from "@/modules/document-templates/components/document-view-layout";
import { EInvoiceAttentionNotice, EInvoiceHeaderBadge, eInvoiceViewTab } from "@/modules/einvoicing/ui/einvoice-tab";
import { eInvoiceSourceLock, getEInvoicePanel } from "@/modules/einvoicing/einvoice-service";
import { AmendedBadge, PostingHistory } from "@/components/documents/posting-history";
import { Callout } from "@/components/ui/callout";
import { getTaxSettings } from "@/modules/tax/tax-settings-service";

export default async function InvoiceViewPage({ params, searchParams }: { params: Promise<{ businessId: string; invoiceId: string }>; searchParams: Promise<{ notice?: string; composeEmail?: string }> }) {
  const { businessId, invoiceId } = await params;
  const { notice, composeEmail } = await searchParams;
  const { user, access } = await requireModule(businessId, "sales");
  const record = getInvoice(businessId, user.id, invoiceId);
  if (!record) notFound();
  const { invoice, customer, lines } = record;
  const taxSettings = getTaxSettings(businessId, user.id);
  const reissueLinks = getInvoiceReissueLinks(businessId, user.id, invoiceId);
  const currency = invoice.currencyCode;
  const linkedProjects = Array.from(new Map(lines.flatMap((line) => line.project ? [[line.project.id, line.project] as const] : [])).values());
  const showLineProjects = linkedProjects.length > 1;
  const customFieldDefinitions = listCustomFieldDefinitions(businessId, user.id, "sales_invoice");
  const customFieldValues = customFieldDefinitions.length
    ? getCustomFieldValuesForEntities(businessId, user.id, "sales_invoice", [invoiceId]).get(invoiceId) ?? {}
    : {};

  const viewBundle = getDocumentViewData(
    businessId,
    user.id,
    access.business.name,
    access.business.currency,
    "sales-invoice",
    invoiceId
  );

  const availableCredits = invoice.documentStatus === "posted" && record.balanceMinor > 0
    ? listPartyCredits(businessId, user.id, "customer", customer.id, { applicableToDocumentId: invoiceId }).filter((c) => c.currencyCode === currency)
    : [];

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
      documentNumber: record.linkedOrder?.order_number,
      href: record.linkedOrder ? `/b/${businessId}/sales/orders/${record.linkedOrder.id}` : undefined,
      statusLabel: record.linkedOrder?.document_status,
      state: record.linkedOrder ? "completed" : "skipped",
    },
    {
      key: "invoice",
      label: "Sales invoice",
      documentNumber: invoice.invoiceNumber,
      statusLabel: invoice.documentStatus,
      state: "current",
    },
    settlementFlowStep({
      key: "settlement",
      label: "Payment & delivery",
      documentStatus: invoice.documentStatus,
      paymentStatus: record.paymentStatus,
      totalMinor: invoice.totalMinor,
      balanceMinor: record.balanceMinor,
      goods: access.modules.includes("inventory") && lines.some((l) => l.itemId)
        ? { done: lines.every((l) => !l.itemId || l.remainingToDeliverMicros === 0), doneLabel: "Delivered" }
        : null,
      detail:
        invoice.documentStatus === "posted"
          ? record.balanceMinor === 0
            ? "Full settlement"
            : `Balance: ${formatMoney(record.balanceMinor, currency)}`
          : undefined,
    }),
  ];

  const emailContext = buildDocumentEmailContext(
    access.business.name,
    "Invoice",
    {
      currencyCode: invoice.currencyCode,
      documentNumber: invoice.invoiceNumber,
      documentDate: invoice.invoiceDate,
      dueDate: invoice.dueDate,
      partyName: customer.name,
      totalMinor: invoice.totalMinor,
      documentStatus: invoice.documentStatus,
      balanceMinor: record.balanceMinor,
    },
    record.customer.email ?? ""
  );
  const emailDefaults = buildDocumentEmailDefaults(emailContext, emailContext.to, { businessId, userId: user.id });
  const eInvoice = getEInvoicePanel(businessId, user.id, "sales_invoice", invoice.id);
  const eInvoiceTab = eInvoiceViewTab({ businessId, panel: eInvoice, sourceType: "sales_invoice", sourceId: invoice.id, editHref: `/b/${businessId}/sales/invoices/${invoice.id}/edit` });
  return (
    <div className="page-container">
      <NoticeToast message={notice} />
      <Breadcrumbs
        businessId={businessId}
        items={[
          { label: "Sales invoices", href: `/b/${businessId}/sales/invoices` },
          { label: invoice.invoiceNumber },
        ]}
      />
      <PageHeader
        stacked
        title={invoice.invoiceNumber}
        titleClassName="tabular"
        badges={<>
          <DocumentStatusBadge status={invoice.documentStatus} />
          {record.paymentStatus && <PaymentStatusBadge status={record.paymentStatus} />}
          <AmendedBadge journals={record.amendmentJournals} />
          <EInvoiceHeaderBadge panel={eInvoice} />
        </>}
        meta={<>
          <p className="mt-2 text-base font-medium">
            <Link href={`/b/${businessId}/customers/${customer.id}`} className="hover:text-primary hover:underline transition-colors">
              {customer.name}
            </Link>
          </p>
          <p className="mt-1 text-sm text-muted-foreground">Invoice date: {formatDate(invoice.invoiceDate)}{invoice.dueDate ? ` · Due: ${formatDate(invoice.dueDate)}` : ""}</p>
          <div className="mt-3 flex flex-wrap items-baseline gap-x-5 gap-y-1">
            {invoice.documentStatus === "void" ? (
              <>
                <span className="money text-xl font-semibold line-through text-muted-foreground">{formatMoney(invoice.totalMinor, currency)}</span>
                <span className="text-sm font-semibold text-danger">
                  Voided · 0.00 balance
                  {record.reversalJournal ? (
                    <> (Reversal: <Link href={`/b/${businessId}/accounting/journal/${record.reversalJournal.id}`} className="underline hover:text-danger/80">{record.reversalJournal.entryNumber}</Link>)</>
                  ) : (
                    " (GL reversal posted)"
                  )}
                </span>
              </>
            ) : (
              <>
                <span className="money text-xl font-semibold">{formatMoney(invoice.totalMinor, currency)}</span>
                {invoice.documentStatus === "posted" ? (
                  <span className="money text-sm text-muted-foreground">Balance <strong className="font-semibold text-foreground">{formatMoney(record.balanceMinor, currency)}</strong></span>
                ) : (
                  <span className="text-sm text-muted-foreground">No ledger impact</span>
                )}
              </>
            )}
          </div>
        </>}
      >
        <InvoiceViewActions businessId={businessId} invoiceId={invoice.id} invoiceNumber={invoice.invoiceNumber} documentStatus={invoice.documentStatus} balanceMinor={record.balanceMinor} totalMinor={invoice.totalMinor} hasDeliveryNotes={record.deliveryNotes.length > 0} journalEntryId={record.journal?.id ?? null} reversalJournalEntryId={record.reversalJournal?.id ?? null} inventoryEnabled={access.modules.includes("inventory")} hasDeliverableItems={lines.some((line) => Boolean(line.itemId) && line.remainingToDeliverMicros > 0)} emailDefaults={emailDefaults} autoOpenEmail={composeEmail === "1"} hasCredits={record.creditNotes.some((note) => note.documentStatus === "posted")} eInvoiceLock={eInvoiceSourceLock(businessId, user.id, "sales_invoice", invoice.id)} reissuePlan={invoice.documentStatus === "posted" ? getReissuePlan(businessId, user.id, invoice.id) : null} />
      </PageHeader>
      <div className="mb-5">
        <DocumentApprovalBanner
          businessId={businessId}
          currentUserId={user.id}
          isAdmin={access.membership.role === "administrator"}
          approval={getLatestApprovalForEntity(businessId, user.id, "sales_invoice", invoice.id)}
        />
      </div>
      {invoice.taxMinor > 0 && invoice.documentStatus !== "void" && (!taxSettings.vatRegistered || (taxSettings.vatRegistrationEffectiveDate && invoice.taxDate < taxSettings.vatRegistrationEffectiveDate)) && (
        <Callout tone="warning" className="mb-5">
          {taxSettings.vatRegistered
            ? `This invoice charges VAT but is dated before the VAT registration date (${formatDate(taxSettings.vatRegistrationEffectiveDate!)}).`
            : "This invoice charges VAT, but the business is not VAT-registered."}{" "}
          Check <Link href={`/b/${businessId}/settings/tax`} className="font-medium text-primary hover:underline">Settings → Tax</Link>, or use a no-VAT tax code.
        </Callout>
      )}
      {(reissueLinks.replacedBy || reissueLinks.replaces) && (
        <Callout className="mb-5">
          {reissueLinks.replacedBy ? (
            <>Re-issued as <Link href={`/b/${businessId}/sales/invoices/${reissueLinks.replacedBy.id}`} className="font-medium text-primary hover:underline">{reissueLinks.replacedBy.invoiceNumber}</Link>{reissueLinks.voidReason ? ` · ${reissueLinks.voidReason}` : ""}</>
          ) : reissueLinks.replaces ? (
            <>Replaces <Link href={`/b/${businessId}/sales/invoices/${reissueLinks.replaces.id}`} className="font-medium text-primary hover:underline">{reissueLinks.replaces.invoiceNumber}</Link>{reissueLinks.replaces.voidReason ? ` · ${reissueLinks.replaces.voidReason}` : ""}</>
          ) : null}
        </Callout>
      )}
      <EInvoiceAttentionNotice panel={eInvoice} />
      {availableCredits.length > 0 && (
        <PartyCreditBanner
          businessId={businessId}
          side="customer"
          documentId={invoiceId}
          documentNumber={invoice.invoiceNumber}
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
        documentNumber={invoice.invoiceNumber}
        extraTabs={eInvoiceTab ? [eInvoiceTab] : []}
      >
        <DocumentFlowStepper steps={flowSteps} />
        <PostingHistory businessId={businessId} journals={record.amendmentJournals} />
      {currency !== access.business.currency && <section aria-label="Currency snapshot" className="mb-5 rounded-lg border border-border bg-surface-raised p-4"><dl className="grid gap-4 text-sm sm:grid-cols-2 lg:grid-cols-4"><div><dt className="text-xs text-muted-foreground">Stored rate</dt><dd className="money mt-1">1 {currency} = {invoice.exchangeRateToBase} {access.business.currency}</dd></div><div><dt className="text-xs text-muted-foreground">Rate date</dt><dd className="mt-1">{formatDate(invoice.exchangeRateDate)}</dd></div><div><dt className="text-xs text-muted-foreground">Rate source</dt><dd className="mt-1">{invoice.exchangeRateSource}</dd></div><div><dt className="text-xs text-muted-foreground">Base equivalent</dt><dd className="money mt-1 font-semibold">{formatMoney(invoice.baseTotalMinor, access.business.currency)}</dd></div></dl><p className="mt-3 text-xs text-muted-foreground">Base VAT {formatMoney(invoice.baseTaxMinor, access.business.currency)} · Posted snapshots never follow later rate-table changes.</p></section>}
      <article className="rounded-xl border border-border bg-surface-raised shadow-sm p-5 sm:p-7 dark:shadow-none">
        <div className="grid gap-6 border-b border-border pb-6 sm:grid-cols-2 -mx-5 -mt-5 bg-surface-muted/30 p-5 sm:-mx-7 sm:-mt-7 sm:p-7 rounded-t-xl"><div><p className="text-xs font-semibold tracking-[0.08em] text-muted-foreground uppercase">Bill to</p><p className="mt-2 font-semibold"><Link href={`/b/${businessId}/customers/${customer.id}`} className="hover:text-primary hover:underline transition-colors">{customer.name}</Link></p>{customer.email && <p className="mt-1 text-sm text-muted-foreground">{customer.email}</p>}{customer.phone && <p className="text-sm text-muted-foreground">{customer.phone}</p>}</div><dl className="grid grid-cols-2 gap-x-5 gap-y-3 text-sm sm:justify-self-end"><dt className="text-muted-foreground">Invoice date</dt><dd className="text-right">{formatDate(invoice.invoiceDate)}</dd><dt className="text-muted-foreground">VAT tax date</dt><dd className="text-right">{formatDate(invoice.taxDate)}</dd><dt className="text-muted-foreground">Supply emirate</dt><dd className="text-right">{invoice.supplyEmirate ? emirateLabels[invoice.supplyEmirate as Emirate] : "Business default"}</dd>{invoice.dueDate && <><dt className="text-muted-foreground">Due date</dt><dd className="text-right">{formatDate(invoice.dueDate)}</dd></>}{record.linkedOrder && <><dt className="text-muted-foreground">Sales order</dt><dd className="text-right"><Link href={`/b/${businessId}/sales/orders/${record.linkedOrder.id}`} className="font-medium text-primary hover:underline">{record.linkedOrder.order_number}</Link></dd></>}{record.linkedQuote && <><dt className="text-muted-foreground">Sales quote</dt><dd className="text-right"><Link href={`/b/${businessId}/sales/quotes/${record.linkedQuote.id}`} className="font-medium text-primary hover:underline">{record.linkedQuote.quote_number}</Link></dd></>}<dt className="text-muted-foreground">Reference</dt><dd className="text-right">{invoice.reference || "—"}</dd>{invoice.subject && <><dt className="text-muted-foreground">Subject</dt><dd className="max-w-xs text-right">{invoice.subject}</dd></>}<dt className="text-muted-foreground">Project</dt><dd className="text-right"><ProjectLinks businessId={businessId} projects={linkedProjects} /></dd></dl></div>
        <div className="mt-6 overflow-x-auto"><table className={`data-table ${showLineProjects ? "min-w-table-2xl" : "min-w-table-xl"}`}><thead><tr><th>Item / description</th><th className="text-right!">Qty</th><th className="text-right!">Delivered</th><th className="text-right!">Remaining</th><th className="text-right!">Unit price</th><th>VAT</th>{showLineProjects && <th>Project</th>}<th className="text-right!">Amount</th></tr></thead><tbody>{lines.map((line) => <tr key={line.id}><td><span className="font-medium">{line.item ? `${line.item.sku ? `${line.item.sku} · ` : ""}${line.item.name}` : line.description}</span>{line.item && <span className="mt-0.5 block text-xs text-muted-foreground">{line.description}</span>}<span className="mt-0.5 block text-xs text-muted-foreground">{line.salesAccount ? line.salesAccount.name : "Sales account unavailable"}</span></td><td className="money text-right">{quantityMicrosToInput(line.quantityMicros)}</td><td className="money text-right">{line.item ? quantityMicrosToInput(line.deliveredMicros) : "—"}</td><td className="money text-right">{line.item ? quantityMicrosToInput(line.remainingToDeliverMicros) : "—"}</td><td className="money text-right">{formatMoney(line.unitPriceMinor, currency)}</td><td>{line.taxCode ? `${line.taxCode.name} (${rateBasisPointsToPercent(line.taxCode.rate_basis_points)}%)` : "—"}</td>{showLineProjects && <td><ProjectLinks businessId={businessId} projects={line.project ? [line.project] : []} empty="—" /></td>}<td className="money text-right">{formatMoney(line.grossAmountMinor + lineDocumentDiscountGross(line), currency)}</td></tr>)}</tbody></table></div>
        <dl className="mt-6 ml-auto w-full max-w-xs space-y-2 text-sm">
          <SubtotalRows subtotalMinor={invoice.subtotalMinor} discount={documentDiscountSummary(invoice, lines)} currency={currency} />
          <div className="flex justify-between">
            <dt className="text-muted-foreground">VAT</dt>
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
{customFieldDefinitions.length > 0 && (
  <section aria-label="Custom fields" className="mt-8 border-t border-border pt-5">
    <div className="flex items-center gap-2">
      <Tag className="size-4 text-muted-foreground" aria-hidden />
      <h2 className="text-sm font-semibold">Custom fields</h2>
    </div>
    <dl className="mt-3 grid gap-x-8 gap-y-3 rounded-md border border-border bg-surface-muted/40 p-4 text-sm sm:grid-cols-2 lg:grid-cols-3">
      {customFieldDefinitions.map((definition) => (
        <div key={definition.id} className="border-l-2 border-border-strong pl-3">
          <dt className="text-[11px] font-medium uppercase tracking-wide text-muted-foreground">
            {definition.name}
          </dt>
          <dd className="mt-0.5 font-medium text-foreground">
            {formatCustomFieldValue(definition.fieldType, customFieldValues[definition.id])}
          </dd>
        </div>
      ))}
    </dl>
  </section>
)}
        <section className="mt-8 border-t border-border pt-5"><h2 className="text-sm font-semibold">Related credit notes</h2>{record.creditNotes.length ? <div className="mt-3 overflow-x-auto rounded-md border border-border"><table className="data-table min-w-table-sm"><thead><tr><th>Credit note</th><th>Date</th><th>Status</th><th className="text-right!">Allocated</th></tr></thead><tbody>{record.creditNotes.map((note) => <tr key={note.id}><td><Link href={`/b/${businessId}/sales/credit-notes/${note.id}`} className="tabular font-medium text-primary hover:underline">{note.creditNoteNumber}</Link></td><td>{formatDate(note.date)}</td><td><StatusBadge status={note.documentStatus} /></td><td className="money text-right">{formatMoney(note.allocatedMinor, currency)}</td></tr>)}</tbody></table></div> : <p className="mt-2 text-sm text-muted-foreground">No credit notes linked.</p>}</section>
        <section className="mt-8 border-t border-border pt-5"><h2 className="text-sm font-semibold">Delivery notes</h2>{record.deliveryNotes.length ? <div className="mt-3 overflow-x-auto rounded-md border border-border"><table className="data-table min-w-table-sm"><thead><tr><th>Delivery</th><th>Date</th><th>Status</th></tr></thead><tbody>{record.deliveryNotes.map((delivery) => <tr key={delivery.id}><td><Link href={`/b/${businessId}/sales/delivery-notes/${delivery.id}`} className="tabular font-medium text-primary hover:underline">{delivery.delivery_number}</Link></td><td>{formatDate(delivery.date)}</td><td><StatusBadge status={delivery.document_status} /></td></tr>)}</tbody></table></div> : <p className="mt-2 text-sm text-muted-foreground">No delivery notes linked yet.</p>}</section>
        <section className="mt-8 border-t border-border pt-5"><h2 className="text-sm font-semibold">Receipts</h2>{record.receipts.length ? <div className="mt-3 overflow-x-auto rounded-md border border-border"><table className="data-table min-w-table-sm"><thead><tr><th>Receipt</th><th>Date</th><th>Reference</th><th className="text-right!">Allocated</th></tr></thead><tbody>{record.receipts.map((receipt) => <tr key={receipt.id}><td><Link href={`/b/${businessId}/sales/receipts/${receipt.id}`} className="tabular font-medium text-primary hover:underline">{receipt.receiptNumber}</Link></td><td>{formatDate(receipt.date)}</td><td className="text-muted-foreground">{receipt.reference || "—"}</td><td className="money text-right">{formatMoney(receipt.allocatedMinor, currency)}</td></tr>)}</tbody></table></div> : <p className="mt-2 text-sm text-muted-foreground">{invoice.documentStatus === "posted" ? "No receipts recorded." : "Receipts become available after posting."}</p>}</section>
      </article>
      </DocumentViewLayout>
    </div>
  );
}

