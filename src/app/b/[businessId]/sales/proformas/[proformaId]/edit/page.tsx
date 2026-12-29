import { recordVersion } from "@/modules/shared/record-version";
import { formattedDescription } from "@/modules/documents/line-description";
import { notFound } from "next/navigation";
import Link from "@/components/ui/link";
import { PageHeader } from "@/components/page-header";
import { Breadcrumbs } from "@/components/breadcrumbs";
import { Button } from "@/components/ui/button";
import { requireModule } from "@/core/permissions/require-module";
import { getActiveTaxCodes } from "@/modules/accounting/services/tax-code-service";
import { salesTaxCodesForEdit } from "@/modules/tax/uae-vat-config";
import { quantityMicrosToInput } from "@/modules/accounting/calculations/money";
import { minorToCurrencyInput } from "@/modules/currency/conversion";
import { documentSectionsInputOf } from "@/modules/document-sections/sections";
import { documentDiscountInputOf } from "@/modules/accounting/calculations/document-pricing";
import { getDocumentFormExtras } from "@/modules/documents/document-form-extras";
import { SalesProformaForm } from "@/modules/sales-proformas/proforma-form";
import { getSalesProforma } from "@/modules/sales-proformas/proforma-service";
import { salesProformaFormOptions } from "@/modules/sales-proformas/proforma-page-data";

export default async function EditSalesProformaPage({ params }: { params: Promise<{ businessId: string; proformaId: string }> }) {
  const { businessId, proformaId } = await params;
  const { user, access } = await requireModule(businessId, "sales");
  const record = getSalesProforma(businessId, user.id, proformaId);
  if (!record) notFound();
  const { proforma } = record;
  const href = `/b/${businessId}/sales/proformas/${proformaId}`;
  if (proforma.documentStatus === "cancelled") {
    return (
      <div className="page-container">
        <PageHeader title="Cancelled pro forma" description="It is kept for reference and cannot be edited." />
        <Button asChild><Link href={href}>Return to pro forma</Link></Button>
      </div>
    );
  }
  const { form, currencySettings } = salesProformaFormOptions(businessId, user.id, { orderId: proforma.salesOrderId, quoteId: proforma.salesQuoteId, projectIds: [proforma.projectId, ...record.lines.map((line) => line.projectId ?? null)] });
  const taxCodes = salesTaxCodesForEdit(getActiveTaxCodes(businessId, user.id), record.lines.map((line) => line.taxCodeId));
  const minorUnit = currencySettings.currencies.find((entry) => entry.code === proforma.currencyCode)?.minor_unit ?? 2;
  return (
    <div className="page-container">
      <Breadcrumbs businessId={businessId} items={[{ label: "Pro forma invoices", href: `/b/${businessId}/sales/proformas` }, { label: proforma.proformaNumber, href }, { label: "Edit" }]} />
      <PageHeader title="Edit pro forma invoice" />
      <SalesProformaForm
        formExtras={getDocumentFormExtras(businessId, user.id, "sales-proforma", proformaId)}
        businessId={businessId}
        proformaId={proformaId}
        status={proforma.documentStatus}
        {...form}
        taxCodes={taxCodes.map(({ id, name, rateBasisPoints, vatCategory }) => ({ id, name, rateBasisPoints, vatCategory }))}
        currencies={currencySettings.currencies.filter((entry) => entry.is_active || entry.code === proforma.currencyCode).map((entry) => ({ code: entry.code, name: entry.name, minorUnit: entry.minor_unit }))}
        currency={access.business.currency}
        initial={{
          version: recordVersion(businessId, user.id, "sales_proformas", proformaId),
          currencyCode: proforma.currencyCode,
          exchangeRateToBase: proforma.exchangeRateToBase,
          exchangeRateDate: proforma.exchangeRateDate,
          exchangeRateSource: proforma.exchangeRateSource as "Base" | "Manual" | "CBUAE" | "Typed",
          customerId: proforma.customerId,
          projectId: proforma.projectId ?? "",
          salesOrderId: proforma.salesOrderId ?? "",
          salesQuoteId: proforma.salesQuoteId ?? "",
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
