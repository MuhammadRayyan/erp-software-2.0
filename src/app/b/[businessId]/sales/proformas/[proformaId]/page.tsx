import { notFound } from "next/navigation";
import Link from "@/components/ui/link";
import { PageHeader } from "@/components/page-header";
import { Breadcrumbs } from "@/components/breadcrumbs";
import { NoticeToast } from "@/components/notice-toast";
import { StatusBadge } from "@/components/status-badge";
import { requireModule } from "@/core/permissions/require-module";
import { formatDate, formatMoney } from "@/core/format";
import { minorToCurrencyInput } from "@/modules/currency/conversion";
import { buildDocumentEmailContext, buildDocumentEmailDefaults } from "@/modules/email/email-defaults";
import { getDocumentViewData } from "@/modules/document-templates/document-data-extractor";
import { DocumentViewLayout } from "@/modules/document-templates/components/document-view-layout";
import { proformaRequestLabel } from "@/modules/proformas/proforma-math";
import { getSalesProforma, proformaInvoiceChoice, salesProformaInvoicingBasis } from "@/modules/sales-proformas/proforma-service";
import { SalesProformaViewActions } from "@/modules/sales-proformas/proforma-view-actions";

export default async function SalesProformaViewPage({
  params,
  searchParams,
}: {
  params: Promise<{ businessId: string; proformaId: string }>;
  searchParams: Promise<{ notice?: string; composeEmail?: string }>;
}) {
  const { businessId, proformaId } = await params;
  const { notice, composeEmail } = await searchParams;
  const { user, access } = await requireModule(businessId, "sales");
  const record = getSalesProforma(businessId, user.id, proformaId);
  if (!record) notFound();
  const { proforma, customer, links } = record;
  const currency = proforma.currencyCode;
  const b = `/b/${businessId}`;
  const viewBundle = getDocumentViewData(businessId, user.id, access.business.name, access.business.currency, "sales-proforma", proformaId);
  const basis = salesProformaInvoicingBasis(businessId, user.id, record);
  const choice = proformaInvoiceChoice(proforma);
  const askedLabel = proformaRequestLabel({ mode: proforma.requestMode, value: proforma.requestValue });
  const stillToReceive = Math.max(0, proforma.requestTotalMinor - links.paidMinor);
  const advanceHref = `${b}/sales/receipts/new?customerId=${customer.id}&proformaId=${proforma.id}${stillToReceive > 0 ? `&amount=${minorToCurrencyInput(stillToReceive, record.currencyMinorUnit)}` : ""}`;
  const emailContext = buildDocumentEmailContext(
    access.business.name,
    "Pro forma invoice",
    { currencyCode: currency, documentNumber: proforma.proformaNumber, documentDate: proforma.proformaDate, dueDate: proforma.expiryDate ?? "-", partyName: customer.name, totalMinor: proforma.requestTotalMinor },
    customer.email ?? "",
  );
  const emailDefaults = buildDocumentEmailDefaults(emailContext, customer.email ?? "", { businessId, userId: user.id, templateType: "sales-proforma" });

  return (
    <div className="page-container">
      <NoticeToast message={notice} />
      <Breadcrumbs businessId={businessId} items={[{ label: "Pro forma invoices", href: `${b}/sales/proformas` }, { label: proforma.proformaNumber }]} />
      <PageHeader
        stacked
        title={proforma.proformaNumber}
        titleClassName="tabular"
        badges={<StatusBadge status={proforma.documentStatus} />}
        meta={<>
          <p className="mt-2 text-base font-medium">
            <Link href={`${b}/customers/${customer.id}`} className="hover:text-primary hover:underline transition-colors">{customer.name}</Link>
          </p>
          <p className="mt-1 text-sm text-muted-foreground">
            Date: {formatDate(proforma.proformaDate)}{proforma.expiryDate ? ` · Valid until: ${formatDate(proforma.expiryDate)}` : ""} · Not a tax invoice
          </p>
          <p className="money mt-3 text-xl font-semibold">{formatMoney(proforma.requestTotalMinor, currency)}</p>
          {(proforma.requestMode !== "full" || links.paidMinor > 0) && (
            <p className="mt-1 text-sm text-muted-foreground">
              {proforma.requestMode !== "full" && <>{askedLabel} of <span className="money">{formatMoney(proforma.totalMinor, currency)}</span></>}
              {proforma.requestMode !== "full" && links.paidMinor > 0 && " · "}
              {links.paidMinor > 0 && <>Received <span className="money">{formatMoney(links.paidMinor, currency)}</span></>}
            </p>
          )}
        </>}
      >
        <SalesProformaViewActions
          businessId={businessId}
          proformaId={proforma.id}
          proformaNumber={proforma.proformaNumber}
          documentStatus={proforma.documentStatus}
          emailDefaults={emailDefaults}
          autoOpenEmail={composeEmail === "1"}
          linkedInvoice={links.invoice ? { id: links.invoice.id, number: links.invoice.number } : undefined}
          invoiceLive={Boolean(links.invoice && links.invoice.status !== "void")}
          advanceHref={advanceHref}
          invoicing={{
            noun: basis.noun,
            currencyCode: currency,
            minorUnit: record.currencyMinorUnit,
            amountsIncludeTax: basis.amountsIncludeTax,
            amounts: basis.amounts,
            initial: { mode: choice.mode, value: choice.value ?? "", amountIncludesVat: Boolean(choice.amountIncludesVat) },
          }}
        />
      </PageHeader>

      <DocumentViewLayout data={viewBundle.data} settings={viewBundle.settings} variant={viewBundle.variant} pdfUrl={viewBundle.pdfUrl} templatePicker={viewBundle.templatePicker} documentNumber={proforma.proformaNumber}>
        <section aria-label="Links" className="mb-5 rounded-lg border border-border bg-surface-raised p-4">
          <dl className="grid gap-4 text-sm sm:grid-cols-2 lg:grid-cols-4">
            <div><dt className="text-xs text-muted-foreground">Sales order</dt><dd className="mt-1">{links.order ? <Link href={`${b}/sales/orders/${links.order.id}`} className="tabular text-primary hover:underline">{links.order.number}</Link> : "—"}</dd></div>
            <div><dt className="text-xs text-muted-foreground">Sales quote</dt><dd className="mt-1">{links.quote ? <Link href={`${b}/sales/quotes/${links.quote.id}`} className="tabular text-primary hover:underline">{links.quote.number}</Link> : "—"}</dd></div>
            <div><dt className="text-xs text-muted-foreground">Invoice</dt><dd className="mt-1">{links.invoice ? <Link href={`${b}/sales/invoices/${links.invoice.id}`} className="tabular text-primary hover:underline">{links.invoice.number}</Link> : "—"}</dd></div>
            <div><dt className="text-xs text-muted-foreground">Customer PO no.</dt><dd className="mt-1">{proforma.reference || "—"}</dd></div>
          </dl>
        </section>
        <section aria-label="Amounts" className="mb-5 rounded-lg border border-border bg-surface-raised p-4">
          <dl className="grid gap-4 text-sm sm:grid-cols-2 lg:grid-cols-4">
            <div><dt className="text-xs text-muted-foreground">Full value</dt><dd className="money mt-1">{formatMoney(proforma.totalMinor, currency)}</dd></div>
            <div><dt className="text-xs text-muted-foreground">Amount asked for{proforma.requestMode !== "full" ? ` (${askedLabel})` : ""}</dt><dd className="money mt-1 font-semibold">{formatMoney(proforma.requestTotalMinor, currency)}</dd><dd className="text-xs text-muted-foreground">VAT <span className="money">{formatMoney(proforma.requestTaxMinor, currency)}</span></dd></div>
            <div><dt className="text-xs text-muted-foreground">Received</dt><dd className="money mt-1">{formatMoney(links.paidMinor, currency)}</dd></div>
            <div><dt className="text-xs text-muted-foreground">Still to receive</dt><dd className="money mt-1">{formatMoney(stillToReceive, currency)}</dd></div>
          </dl>
        </section>
        <section aria-label="Receipts" className="mb-5 rounded-lg border border-border bg-surface-raised">
          <h2 className="border-b border-border px-4 py-3 text-sm font-semibold">Receipts</h2>
          {links.payments.length ? (
            <div className="overflow-x-auto">
              <table className="data-table">
                <thead><tr><th>Receipt</th><th>Date</th><th>Status</th><th className="text-right!">Amount</th></tr></thead>
                <tbody>
                  {links.payments.map((payment) => (
                    <tr key={payment.id}>
                      <td><Link href={`${b}/sales/receipts/${payment.id}`} className="tabular text-primary hover:underline">{payment.number}</Link></td>
                      <td>{formatDate(payment.date)}</td>
                      <td><StatusBadge status={payment.status} /></td>
                      <td className="money text-right">{formatMoney(payment.amountMinor, payment.currencyCode)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            <p className="px-4 py-3 text-sm text-muted-foreground">No receipts recorded against this pro forma.</p>
          )}
        </section>
      </DocumentViewLayout>
    </div>
  );
}
