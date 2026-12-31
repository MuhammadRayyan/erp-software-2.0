import { supplierPaperTab } from "@/modules/attachments/supplier-paper-tab";
import { supplierPaperName } from "@/modules/documents/record-names";
import { DocumentFactLine } from "@/modules/documents/document-fact-line";
import { documentFacts } from "@/modules/documents/document-facts";
import { DetourLink } from "@/components/detour-link";
import { notFound } from "next/navigation";
import { PageHeader } from "@/components/page-header";
import { Breadcrumbs } from "@/components/breadcrumbs";
import { StatusBadge } from "@/components/status-badge";
import { requireModule } from "@/core/permissions/require-module";
import { formatDate, formatMoney } from "@/core/format";
import { getDocumentViewData } from "@/modules/document-templates/document-data-extractor";
import { DocumentViewLayout } from "@/modules/document-templates/components/document-view-layout";
import { proformaRequestLabel } from "@/modules/proformas/proforma-math";
import { getPurchaseProforma, purchaseProformaInvoicingBasis } from "@/modules/purchase-proformas/proforma-service";
import { PurchaseProformaViewActions } from "@/modules/purchase-proformas/proforma-view-actions";
import { proformaFlowSteps } from "@/modules/proformas/proforma-flow";
import { attachmentsTab } from "@/modules/attachments/attachments-tab";
import { DocumentDetails } from "@/components/documents/document-details";

export default async function PurchaseProformaViewPage({
  params,
}: {
  params: Promise<{ businessId: string; proformaId: string }>;
}) {
  const { businessId, proformaId } = await params;
  const { user, access } = await requireModule(businessId, "purchases");
  const record = getPurchaseProforma(businessId, user.id, proformaId);
  if (!record) notFound();
  const { proforma, supplier, links } = record;
  const currency = proforma.currencyCode;
  const b = `/b/${businessId}`;
  const viewBundle = getDocumentViewData(businessId, user.id, access.business.name, access.business.currency, "purchase-proforma", proformaId);
  const basis = purchaseProformaInvoicingBasis(businessId, user.id, record);
  const askedLabel = proformaRequestLabel({ mode: proforma.requestMode, value: proforma.requestValue });
  const name = supplierPaperName({ reference: proforma.reference, number: proforma.proformaNumber });
  const flowSteps = proformaFlowSteps({
    businessId,
    side: "purchases",
    proforma: { number: name },
    links,
  });
  const facts = documentFacts(businessId, user.id, "purchase-proforma", proformaId);

  return (
    <div className="page-container">
      <Breadcrumbs businessId={businessId} items={[{ label: "Supplier pro formas", href: `${b}/purchases/proformas` }, { label: name }]} />
      <PageHeader
        stacked
        title={name}
        titleClassName="tabular"
        badges={<StatusBadge status={proforma.documentStatus} label={proforma.documentStatus === "sent" ? "Recorded" : undefined} />}
        meta={<>
          <p className="mt-2 text-base font-medium">
            <DetourLink href={`${b}/suppliers/${supplier.id}`} className="hover:text-primary hover:underline transition-colors">{supplier.name}</DetourLink>
          </p>
          <DocumentFactLine businessId={businessId} userId={user.id} kind="purchase-proforma" id={proformaId} facts={facts}>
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
        <PurchaseProformaViewActions
          businessId={businessId}
          proformaId={proforma.id}
          proformaNumber={name}
          documentStatus={proforma.documentStatus}
          reopen={record.state.reopen}
          leftToInvoice={!basis.copied && basis.amounts.remaining.net > 0}
        />
      </PageHeader>

      <DocumentViewLayout
        data={viewBundle.data}
        settings={viewBundle.settings}
        variant={viewBundle.variant}
        pdfUrl={viewBundle.pdfUrl}
        templatePicker={viewBundle.templatePicker}
        documentNumber={name}
        leadTab={supplierPaperTab(businessId, user.id, "purchase_proforma", proformaId)}
        extraTabs={attachmentsTab(businessId, user.id, access, "purchase_proforma", proformaId)}
      >
        <DocumentDetails flow={flowSteps} madeBy={facts.madeBy} />
      </DocumentViewLayout>
    </div>
  );
}
