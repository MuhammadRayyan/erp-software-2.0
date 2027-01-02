import { supplierPaperName } from "@/modules/documents/record-names";
import { recordVersion } from "@/modules/shared/record-version";
import { formattedDescription } from "@/modules/documents/line-description";
import { notFound } from "next/navigation";
import Link from "@/components/ui/link";
import { PageHeader } from "@/components/page-header";
import { Breadcrumbs } from "@/components/breadcrumbs";
import { Button } from "@/components/ui/button";
import { requireModule } from "@/core/permissions/require-module";
import { getActiveTaxCodes } from "@/modules/accounting/services/tax-code-service";
import { quantityMicrosToInput } from "@/modules/accounting/calculations/money";
import { minorToCurrencyInput } from "@/modules/currency/conversion";
import { documentSectionsInputOf } from "@/modules/document-sections/sections";
import { documentDiscountInputOf } from "@/modules/accounting/calculations/document-pricing";
import { getDocumentFormExtras } from "@/modules/documents/document-form-extras";
import { PurchaseProformaForm } from "@/modules/purchase-proformas/proforma-form";
import { getPurchaseProforma } from "@/modules/purchase-proformas/proforma-service";
import { purchaseProformaFormOptions } from "@/modules/purchase-proformas/proforma-page-data";

export default async function EditPurchaseProformaPage({ params }: { params: Promise<{ businessId: string; proformaId: string }> }) {
  const { businessId, proformaId } = await params;
  const { user, access } = await requireModule(businessId, "purchases");
  const record = getPurchaseProforma(businessId, user.id, proformaId);
  if (!record) notFound();
  const { proforma } = record;
  const href = `/b/${businessId}/purchases/proformas/${proformaId}`;
  if (proforma.documentStatus === "cancelled") {
    return (
      <div className="page-container">
        <PageHeader title="Cancelled supplier pro forma" description="It is kept for reference and cannot be edited." />
        <Button asChild><Link href={href}>Return to pro forma</Link></Button>
      </div>
    );
  }
  const { form, currencySettings } = purchaseProformaFormOptions(businessId, user.id, { orderId: proforma.purchaseOrderId, quoteId: proforma.purchaseQuoteId, projectIds: [proforma.projectId, ...record.lines.map((line) => line.projectId ?? null)] });
  const lineTaxIds = new Set(record.lines.map((line) => line.taxCodeId));
  const taxCodes = getActiveTaxCodes(businessId, user.id).filter((tax) => (["purchases", "both"].includes(tax.direction) && tax.vatCategory) || lineTaxIds.has(tax.id));
  const minorUnit = currencySettings.currencies.find((entry) => entry.code === proforma.currencyCode)?.minor_unit ?? 2;
  return (
    <div className="page-container">
      <Breadcrumbs businessId={businessId} items={[{ label: "Supplier pro formas", href: `/b/${businessId}/purchases/proformas` }, { label: supplierPaperName({ reference: proforma.reference, number: proforma.proformaNumber }), href }, { label: "Edit" }]} />
      <PageHeader title="Edit supplier pro forma" />
      <PurchaseProformaForm
        formExtras={getDocumentFormExtras(businessId, user.id, "purchase-proforma", proformaId)}
        businessId={businessId}
        proformaId={proformaId}
        status={proforma.documentStatus}
        {...form}
        taxCodes={taxCodes.map(({ id, name, rateBasisPoints, vatCategory }) => ({ id, name, rateBasisPoints, vatCategory }))}
        currencies={currencySettings.currencies.filter((entry) => entry.is_active || entry.code === proforma.currencyCode).map((entry) => ({ code: entry.code, name: entry.name, minorUnit: entry.minor_unit }))}
        currency={access.business.currency}
        initial={{
          version: recordVersion(businessId, user.id, "purchase_proformas", proformaId),
          currencyCode: proforma.currencyCode,
          exchangeRateToBase: proforma.exchangeRateToBase,
          exchangeRateDate: proforma.exchangeRateDate,
          exchangeRateSource: proforma.exchangeRateSource as "Base" | "Manual" | "CBUAE" | "Typed",
          supplierId: proforma.supplierId,
          projectId: proforma.projectId ?? "",
          purchaseOrderId: proforma.purchaseOrderId ?? "",
          purchaseQuoteId: proforma.purchaseQuoteId ?? "",
          date: proforma.proformaDate,
          expectedDate: proforma.expiryDate ?? "",
          reference: proforma.reference ?? "",
          requestMode: proforma.requestMode,
          requestValue: proforma.requestValue,
          requestIncludesVat: proforma.requestIncludesVat,
          showFullValue: proforma.showFullValue,
          amountsIncludeTax: proforma.amountsIncludeTax,
          ...documentDiscountInputOf(proforma),
          ...documentSectionsInputOf(proforma),
          lines: record.lines.map((line) => ({
            itemId: line.itemId ?? "",
            description: line.description,
            ...formattedDescription(line),
            quantity: quantityMicrosToInput(line.quantityMicros),
            unitPrice: minorToCurrencyInput(line.unitPriceMinor, minorUnit),
            discountType: (line.discountType ?? "none") as "none",
            discountValue: line.discountValue ?? "0",
            taxCodeId: line.taxCodeId,
            projectId: line.projectId ?? "",
            customFields: (line as { customFields?: Record<string, string> }).customFields ?? {},
          })),
        }}
      />
    </div>
  );
}
