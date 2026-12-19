import { notFound } from "next/navigation";
import Link from "@/components/ui/link";
import { PageHeader } from "@/components/page-header";
import { Breadcrumbs } from "@/components/breadcrumbs";
import { NoticeToast } from "@/components/notice-toast";
import { StatusBadge } from "@/components/status-badge";
import { requireModule } from "@/core/permissions/require-module";
import { formatDate, formatMoney } from "@/core/format";
import { buildDocumentEmailContext, buildDocumentEmailDefaults } from "@/modules/email/email-defaults";
import { getDocumentViewData } from "@/modules/document-templates/document-data-extractor";
import { DocumentViewLayout } from "@/modules/document-templates/components/document-view-layout";
import { proformaRequestLabel } from "@/modules/proformas/proforma-math";
import { getPurchaseProforma, purchaseProformaInvoicingBasis } from "@/modules/purchase-proformas/proforma-service";
import { PurchaseProformaViewActions } from "@/modules/purchase-proformas/proforma-view-actions";
import { proformaFlowSteps } from "@/modules/proformas/proforma-flow";
import { attachmentsTab } from "@/modules/attachments/attachments-tab";
import { DetailsSection, DocumentDetails } from "@/components/documents/document-details";

export default async function PurchaseProformaViewPage({
  params,
  searchParams,
}: {
  params: Promise<{ businessId: string; proformaId: string }>;
  searchParams: Promise<{ notice?: string; composeEmail?: string }>;
}) {
  const { businessId, proformaId } = await params;
  const { notice, composeEmail } = await searchParams;
  const { user, access } = await requireModule(businessId, "purchases");
  const record = getPurchaseProforma(businessId, user.id, proformaId);
  if (!record) notFound();
  const { proforma, supplier, links } = record;
  const currency = proforma.currencyCode;
  const b = `/b/${businessId}`;
  const viewBundle = getDocumentViewData(businessId, user.id, access.business.name, access.business.currency, "purchase-proforma", proformaId);
  const basis = purchaseProformaInvoicingBasis(businessId, user.id, record);
  const choice = proforma.requestMode === "percentage" ? { mode: "percentage" as const, value: proforma.requestValue, amountIncludesVat: false }
    : proforma.requestMode === "amount" ? { mode: "amount" as const, value: proforma.requestValue, amountIncludesVat: proforma.requestIncludesVat }
    : { mode: "remaining" as const, value: "", amountIncludesVat: false };
  const askedLabel = proformaRequestLabel({ mode: proforma.requestMode, value: proforma.requestValue });
  const flowSteps = proformaFlowSteps({
    businessId,
    side: "purchases",
    proforma: { number: proforma.proformaNumber, status: proforma.documentStatus },
    links,
  });
  const emailContext = buildDocumentEmailContext(
    access.business.name,
    "Supplier pro forma",
    { currencyCode: currency, documentNumber: proforma.proformaNumber, documentDate: proforma.proformaDate, dueDate: proforma.expiryDate ?? "-", partyName: supplier.name, totalMinor: proforma.requestTotalMinor },
    supplier.email ?? "",
  );
  const emailDefaults = buildDocumentEmailDefaults(emailContext, supplier.email ?? "", { businessId, userId: user.id, templateType: "purchase-proforma" });

  return (
    <div className="page-container">
      <NoticeToast message={notice} />
      <Breadcrumbs businessId={businessId} items={[{ label: "Supplier pro formas", href: `${b}/purchases/proformas` }, { label: proforma.proformaNumber }]} />
      <PageHeader
        stacked
        title={proforma.proformaNumber}
        titleClassName="tabular"
        badges={<StatusBadge status={proforma.documentStatus} label={proforma.documentStatus === "sent" ? "Recorded" : undefined} />}
        meta={<>
          <p className="mt-2 text-base font-medium">
            <Link href={`${b}/suppliers/${supplier.id}`} className="hover:text-primary hover:underline transition-colors">{supplier.name}</Link>
          </p>
          <p className="mt-1 text-sm text-muted-foreground">
            Date: {formatDate(proforma.proformaDate)}{proforma.expiryDate ? ` · Valid until: ${formatDate(proforma.expiryDate)}` : ""} · Not a tax invoice
          </p>
          <p className="money mt-3 text-xl font-semibold">{formatMoney(proforma.requestTotalMinor, currency)}</p>
          {proforma.requestMode !== "full" && (
            <p className="mt-1 text-sm text-muted-foreground">{askedLabel} of <span className="money">{formatMoney(proforma.totalMinor, currency)}</span></p>
          )}
        </>}
      >
        <PurchaseProformaViewActions
          businessId={businessId}
          proformaId={proforma.id}
          proformaNumber={proforma.proformaNumber}
          documentStatus={proforma.documentStatus}
          emailDefaults={emailDefaults}
          autoOpenEmail={composeEmail === "1"}
          linkedInvoice={links.invoice ? { id: links.invoice.id, number: links.invoice.number } : undefined}
          invoicing={{
            noun: basis.noun,
            currencyCode: currency,
            minorUnit: record.currencyMinorUnit,
            amountsIncludeTax: basis.amountsIncludeTax,
            amounts: basis.amounts,
            initial: choice,
          }}
        />
      </PageHeader>

      <DocumentViewLayout
        data={viewBundle.data}
        settings={viewBundle.settings}
        variant={viewBundle.variant}
        pdfUrl={viewBundle.pdfUrl}
        templatePicker={viewBundle.templatePicker}
        documentNumber={proforma.proformaNumber}
        extraTabs={attachmentsTab(businessId, user.id, access, "purchase_proforma", proformaId)}
      >
        <DocumentDetails flow={flowSteps}>
          <DetailsSection title="Amounts">
            <dl className="grid gap-4 text-sm sm:grid-cols-2">
              <div><dt className="text-xs text-muted-foreground">Full value</dt><dd className="money mt-1">{formatMoney(proforma.totalMinor, currency)}</dd></div>
              <div><dt className="text-xs text-muted-foreground">Amount asked for{proforma.requestMode !== "full" ? ` (${askedLabel})` : ""}</dt><dd className="money mt-1 font-semibold">{formatMoney(proforma.requestTotalMinor, currency)}</dd><dd className="text-xs text-muted-foreground">VAT <span className="money">{formatMoney(proforma.requestTaxMinor, currency)}</span></dd></div>
            </dl>
          </DetailsSection>
        </DocumentDetails>
      </DocumentViewLayout>
    </div>
  );
}
