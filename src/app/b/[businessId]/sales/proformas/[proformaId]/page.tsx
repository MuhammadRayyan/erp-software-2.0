import { DocumentFactLine } from "@/modules/documents/document-fact-line";
import { documentFacts } from "@/modules/documents/document-facts";
import { VatChargedNotice } from "@/modules/tax/vat-charged-notice";
import { DetourLink } from "@/components/detour-link";
import { notFound } from "next/navigation";
import { PageHeader } from "@/components/page-header";
import { Breadcrumbs } from "@/components/breadcrumbs";
import { StatusBadge } from "@/components/status-badge";
import { requireModule } from "@/core/permissions/require-module";
import { formatDate, formatMoney } from "@/core/format";
import { buildDocumentEmailContext, buildDocumentEmailDefaults } from "@/modules/email/email-defaults";
import { getDocumentViewData } from "@/modules/document-templates/document-data-extractor";
import { DocumentViewLayout } from "@/modules/document-templates/components/document-view-layout";
import { proformaRequestLabel } from "@/modules/proformas/proforma-math";
import { getSalesProforma, salesProformaInvoicingBasis } from "@/modules/sales-proformas/proforma-service";
import { SalesProformaViewActions } from "@/modules/sales-proformas/proforma-view-actions";
import { proformaFlowSteps } from "@/modules/proformas/proforma-flow";
import { attachmentsTab } from "@/modules/attachments/attachments-tab";
import { DocumentDetails } from "@/components/documents/document-details";

export default async function SalesProformaViewPage({
  params,
}: {
  params: Promise<{ businessId: string; proformaId: string }>;
}) {
  const { businessId, proformaId } = await params;
  const { user, access } = await requireModule(businessId, "sales");
  const record = getSalesProforma(businessId, user.id, proformaId);
  if (!record) notFound();
  const { proforma, customer, links } = record;
  const currency = proforma.currencyCode;
  const b = `/b/${businessId}`;
  const viewBundle = getDocumentViewData(businessId, user.id, access.business.name, access.business.currency, "sales-proforma", proformaId);
  const basis = salesProformaInvoicingBasis(businessId, user.id, record);
  const askedLabel = proformaRequestLabel({ mode: proforma.requestMode, value: proforma.requestValue });
  const flowSteps = proformaFlowSteps({
    businessId,
    side: "sales",
    proforma: { number: proforma.proformaNumber },
    links,
  });
  const emailContext = buildDocumentEmailContext(
    access.business.name,
    "Pro forma invoice",
    { currencyCode: currency, documentNumber: proforma.proformaNumber, documentDate: proforma.proformaDate, dueDate: proforma.expiryDate ?? "-", partyName: customer.name, totalMinor: proforma.requestTotalMinor },
    customer.email ?? "",
  );
  const emailDefaults = buildDocumentEmailDefaults(emailContext, customer.email ?? "", { businessId, userId: user.id, templateType: "sales-proforma" });

  const facts = documentFacts(businessId, user.id, "sales-proforma", proformaId);

  return (
    <div className="page-container">
      <Breadcrumbs businessId={businessId} items={[{ label: "Pro forma invoices", href: `${b}/sales/proformas` }, { label: proforma.proformaNumber }]} />
      <PageHeader
        stacked
        title={proforma.proformaNumber}
        titleClassName="tabular"
        badges={<StatusBadge status={proforma.documentStatus} />}
        meta={<>
          <p className="mt-2 text-base font-medium">
            <DetourLink href={`${b}/customers/${customer.id}`} className="hover:text-primary hover:underline transition-colors">{customer.name}</DetourLink>
          </p>
          <DocumentFactLine businessId={businessId} userId={user.id} kind="sales-proforma" id={proformaId} facts={facts}>
            {`Date: ${formatDate(proforma.proformaDate)}`}
            {proforma.expiryDate && `Valid until: ${formatDate(proforma.expiryDate)}`}
            Not a tax invoice
          </DocumentFactLine>
          <p className="money mt-3 text-xl font-semibold">{formatMoney(proforma.requestTotalMinor, currency)}</p>
          {proforma.requestMode !== "full" && (
            <p className="mt-1 text-sm text-muted-foreground">{askedLabel} of <span className="money">{formatMoney(proforma.totalMinor, currency)}</span></p>
          )}
        </>}
      >
        <SalesProformaViewActions
          businessId={businessId}
          proformaId={proforma.id}
          proformaNumber={proforma.proformaNumber}
          documentStatus={proforma.documentStatus}
          emailDefaults={emailDefaults}
          reopen={record.state.reopen}
          invoicing={{
            noun: basis.noun,
            notice: basis.notice,
            invoices: basis.invoices.map((invoice) => ({ number: invoice.number, href: `${b}/sales/invoices/${invoice.id}` })),
            copied: basis.copied,
            currencyCode: currency,
            minorUnit: record.currencyMinorUnit,
            amountsIncludeTax: basis.amountsIncludeTax,
            amounts: basis.amounts,
            initial: { mode: basis.start.mode, value: basis.start.value ?? "", amountIncludesVat: Boolean(basis.start.amountIncludesVat) },
          }}
        />
      </PageHeader>
      {proforma.documentStatus !== "cancelled" && <VatChargedNotice businessId={businessId} userId={user.id} document="pro forma" date={proforma.proformaDate} lines={record.lines} />}

      <DocumentViewLayout
        data={viewBundle.data}
        settings={viewBundle.settings}
        variant={viewBundle.variant}
        pdfUrl={viewBundle.pdfUrl}
        templatePicker={viewBundle.templatePicker}
        documentNumber={proforma.proformaNumber}
        extraTabs={attachmentsTab(businessId, user.id, access, "sales_proforma", proformaId)}
      >
        <DocumentDetails flow={flowSteps} madeBy={facts.madeBy} />
      </DocumentViewLayout>
    </div>
  );
}
