import { PageHeader } from "@/components/page-header";
import Link from "@/components/ui/link";
import { notFound } from "next/navigation";
import { DocumentJournalEntries } from "@/modules/accounting/components/document-journal-entries";
import { Breadcrumbs } from "@/components/breadcrumbs";
import { StatusBadge } from "@/components/status-badge";
import { formatDate, formatMoney, getBusinessDateIso } from "@/core/format";
import { requireModule } from "@/core/permissions/require-module";
import { getPdc } from "@/modules/banking/pdc-service";
import { CHEQUE_TYPE_LABELS } from "@/modules/banking/pdc-input";
import { ChequeActions } from "@/modules/banking/cheque-actions";
import { Callout } from "@/components/ui/callout";
import { getInvoice } from "@/modules/sales-invoices/invoice-service";
import { getPurchaseInvoice } from "@/modules/purchase-invoices/purchase-invoice-service";

export const metadata = { title: "Cheque" };

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div>
      <dt className="text-xs text-muted-foreground">{label}</dt>
      <dd className="mt-1">{children}</dd>
    </div>
  );
}

export default async function ChequePage({ params }: { params: Promise<{ businessId: string; pdcId: string }> }) {
  const { businessId, pdcId } = await params;
  const { user, access } = await requireModule(businessId, "banking");
  const pdc = getPdc(businessId, user.id, pdcId);
  if (!pdc) notFound();

  const isReceivable = pdc.direction === "receivable";
  const partyId = isReceivable ? pdc.customerId : pdc.supplierId;
  const partyName = isReceivable ? pdc.customerName : pdc.supplierName;
  const partyHref = partyId ? `/b/${businessId}/${isReceivable ? "customers" : "suppliers"}/${partyId}` : null;
  const invoiceId = isReceivable ? pdc.salesInvoiceId : pdc.purchaseInvoiceId;
  // Before clearing: what the linked invoice still owes (it may have been paid or credited meanwhile).
  const invoiceOpenMinor =
    invoiceId && (pdc.status === "held" || pdc.status === "deposited")
      ? Math.max(0, (isReceivable
          ? getInvoice(businessId, user.id, invoiceId)?.balanceMinor
          : getPurchaseInvoice(businessId, user.id, invoiceId)?.balanceMinor) ?? 0)
      : null;
  const invoiceHref = invoiceId ? `/b/${businessId}/${isReceivable ? "sales" : "purchases"}/invoices/${invoiceId}` : null;
  const settlementHref = pdc.settlementId
    ? `/b/${businessId}/${isReceivable ? "sales/receipts" : "purchases/payments"}/${pdc.settlementId}`
    : null;

  const timeline: { label: string; date: string; note?: string }[] = [
    { label: isReceivable ? "Received" : "Issued", date: pdc.issueDate },
    ...(pdc.depositedAt ? [{ label: "Deposited", date: pdc.depositedAt }] : []),
    ...(pdc.clearedAt ? [{ label: "Cleared", date: pdc.clearedAt }] : []),
    ...(pdc.bouncedAt ? [{ label: "Bounced", date: pdc.bouncedAt, note: pdc.bounceReason ?? undefined }] : []),
    ...(pdc.cancelledAt ? [{ label: "Cancelled", date: getBusinessDateIso(pdc.cancelledAt) }] : []),
  ];

  return (
    <div className="page-container">
      <Breadcrumbs businessId={businessId} items={[{ label: "Cheques", href: `/b/${businessId}/banking/pdcs` }, { label: pdc.pdcNumber }]} />
      <PageHeader
        stacked
        title={pdc.pdcNumber}
        titleClassName="tabular"
        badges={<>
          <StatusBadge status={pdc.status} />
        </>}
        meta={<>
          <p className="mt-2 text-sm text-muted-foreground">
            {CHEQUE_TYPE_LABELS[pdc.chequeType]} · {isReceivable ? "Received" : "Issued"}
          </p>
          <p className="money mt-3 text-xl font-semibold">{formatMoney(pdc.amountMinor, pdc.currencyCode)}</p>
        </>}
      >
        <ChequeActions businessId={businessId} pdc={pdc} variant="buttons" />
      </PageHeader>

      {invoiceOpenMinor !== null && invoiceOpenMinor < pdc.amountMinor && (
        <Callout tone="warning" className="mb-5">
          {pdc.invoiceNumber} now has {formatMoney(invoiceOpenMinor, pdc.currencyCode)} left to {isReceivable ? "receive" : "pay"}. On clearing, the rest of this cheque is kept as {isReceivable ? "customer" : "supplier"} credit.
        </Callout>
      )}
      <article className="rounded-lg border border-border bg-surface-raised p-5 sm:p-7">
        <dl className="grid gap-5 text-sm sm:grid-cols-2 lg:grid-cols-3">
          <Field label={isReceivable ? "Customer" : "Supplier"}>
            {partyHref ? <Link href={partyHref} className="font-medium text-primary hover:underline">{partyName}</Link> : "—"}
          </Field>
          <Field label="Cheque number">{pdc.chequeNumber}</Field>
          {(isReceivable || pdc.chequeBankName) && <Field label="Drawn on bank">{pdc.chequeBankName ?? "—"}</Field>}
          <Field label="Cheque date">{formatDate(pdc.maturityDate)}</Field>
          <Field label="Bank account">
            <Link href={`/b/${businessId}/banking/accounts/${pdc.bankAccountId}`} className="text-primary hover:underline">{pdc.bankAccountName}</Link>
          </Field>
          <Field label="Invoice">
            {invoiceHref ? <Link href={invoiceHref} className="text-primary hover:underline">{pdc.invoiceNumber}</Link> : "—"}
          </Field>
          <Field label={isReceivable ? "Receipt" : "Payment"}>
            {settlementHref ? <Link href={settlementHref} className="font-medium text-primary hover:underline">{pdc.settlementNumber ?? "Open"}</Link> : "—"}
          </Field>
          {pdc.notes && <Field label="Notes">{pdc.notes}</Field>}
        </dl>

        <section className="mt-6 border-t border-border pt-5">
          <h2 className="text-sm font-semibold">History</h2>
          <ol className="mt-3 space-y-2 text-sm">
            {timeline.map((step) => (
              <li key={step.label} className="flex flex-wrap gap-x-3">
                <span className="w-24 text-muted-foreground">{step.label}</span>
                <span className="tabular">{formatDate(step.date)}</span>
                {step.note && <span className="text-danger">{step.note}</span>}
              </li>
            ))}
          </ol>
        </section>
      </article>
      <div className="mt-5">
        <DocumentJournalEntries
          businessId={businessId}
          userId={user.id}
          currency={access.business.currency}
          sources={[{ type: "pdc", id: pdcId }, ...(pdc.settlementId ? [{ type: isReceivable ? "receipt" : "supplier_payment", id: pdc.settlementId }] : [])]}
        />
      </div>
    </div>
  );
}
