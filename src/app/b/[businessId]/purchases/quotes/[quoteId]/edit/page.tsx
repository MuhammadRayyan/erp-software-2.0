import { recordVersion } from "@/modules/shared/record-version";
import { formattedDescription } from "@/modules/documents/line-description";
import { PageHeader } from "@/components/page-header";
import { getTermsSectionOptions } from "@/modules/document-sections/terms-settings-service";
import { notFound } from "next/navigation";
import { requireModule } from "@/core/permissions/require-module";
import { getActiveTaxCodes } from "@/modules/accounting/services/tax-code-service";
import { getPurchaseQuote } from "@/modules/purchase-quotes/purchase-quote-service";
import { PurchaseQuoteForm } from "@/modules/purchase-quotes/purchase-quote-form";
import { listAllSuppliers } from "@/modules/suppliers/supplier-service";
import { listProjectOptions } from "@/modules/projects/project-service";
import { listInventoryItemOptions } from "@/modules/inventory/inventory-item-service";
import { getCurrencySettings } from "@/modules/currency/exchange-rate";
import { quantityMicrosToInput } from "@/modules/accounting/calculations/money";
import { minorToCurrencyInput } from "@/modules/currency/conversion";
import { Breadcrumbs } from "@/components/breadcrumbs";
import { listCustomFieldDefinitions } from "@/modules/custom-fields/custom-field-service";
import { documentDiscountInputOf } from "@/modules/accounting/calculations/document-pricing";
import { documentSectionsInputOf } from "@/modules/document-sections/sections";
import { getDocumentFormExtras } from "@/modules/documents/document-form-extras";

export default async function EditPurchaseQuotePage({
  params,
}: {
  params: Promise<{ businessId: string; quoteId: string }>;
}) {
  const { businessId, quoteId } = await params;
  const { user, access } = await requireModule(businessId, "purchases");
  const termsOptions = getTermsSectionOptions(businessId, user.id);
  const record = getPurchaseQuote(businessId, user.id, quoteId);
  if (!record) notFound();
  if (["accepted", "cancelled", "superseded"].includes(record.quote.documentStatus)) notFound();

  const suppliers = listAllSuppliers(businessId, user.id);
  const taxes = getActiveTaxCodes(businessId, user.id).filter(
    (tax) => ["purchases", "both"].includes(tax.direction) && tax.vatCategory,
  );
  const projects = listProjectOptions(businessId, user.id, [record.quote.projectId ?? null, ...record.lines.map((line) => line.projectId ?? null)]);
  const items = listInventoryItemOptions(businessId, user.id);
  const currencySettings = getCurrencySettings(businessId, user.id);
  const lineCustomFields = listCustomFieldDefinitions(businessId, user.id, "purchase_quote_line").map(
    ({ id, name, fieldType, selectOptions, isRequired }) => ({ id, name, fieldType, selectOptions, isRequired }),
  );
  const minorUnit =
    currencySettings.currencies.find((c) => c.code === record.quote.currencyCode)?.minor_unit ?? 2;

  return (
    <div className="page-container">
      <Breadcrumbs
        businessId={businessId}
        items={[
          { label: "Purchase quotes", href: `/b/${businessId}/purchases/quotes` },
          { label: record.quote.quoteNumber, href: `/b/${businessId}/purchases/quotes/${quoteId}` },
          { label: "Edit" },
        ]}
      />
      <PageHeader title="Edit purchase quote" />
      <PurchaseQuoteForm
        formExtras={getDocumentFormExtras(businessId, user.id, "purchase-quote", quoteId)} termsOptions={termsOptions}
        businessId={businessId}
        quoteId={quoteId}
        status={record.quote.documentStatus}
        suppliers={suppliers.map(({ id, name, isActive, defaultCurrencyCode }) => ({ id, name, isActive, defaultCurrencyCode }))}
        taxCodes={taxes.map(({ id, name, rateBasisPoints, vatCategory }) => ({ id, name, rateBasisPoints, vatCategory }))}
        projects={projects}
        items={items.map(({ id, sku, name, purchasePriceMinor, inventoryAssetAccountId }) => ({
          id,
          sku,
          name,
          purchasePriceMinor,
          inventoryAssetAccountId,
        }))}
        currency={access.business.currency}
        lineCustomFields={lineCustomFields}
        currencies={currencySettings.currencies
          .filter((currency) => currency.is_active || currency.code === record.quote.currencyCode)
          .map((currency) => ({ code: currency.code, name: currency.name, minorUnit: currency.minor_unit }))}
        rates={currencySettings.rates.map((rate) => ({
          id: rate.id,
          currencyCode: rate.currency_code,
          rateDate: rate.rate_date,
          rateToBase: rate.rate_to_base,
          source: rate.source,
          sourceReference: rate.source_reference,
        }))}
        initial={{
          version: recordVersion(businessId, user.id, "purchase_quotes", quoteId),
          currencyCode: record.quote.currencyCode,
          exchangeRateToBase: record.quote.exchangeRateToBase,
          exchangeRateDate: record.quote.exchangeRateDate,
          exchangeRateSource: record.quote.exchangeRateSource as any,
          supplierId: record.quote.supplierId,
          projectId: record.quote.projectId ?? "",
          date: record.quote.quoteDate,
          expiryDate: record.quote.expiryDate ?? "",
          reference: record.quote.reference ?? "",
          amountsIncludeTax: record.quote.amountsIncludeTax,
          ...documentDiscountInputOf(record.quote),
          ...documentSectionsInputOf(record.quote),
          lines: record.lines.map((line: any) => ({
            itemId: line.itemId ?? "",
            description: line.description,
            ...formattedDescription(line),
            quantity: quantityMicrosToInput(line.quantityMicros),
            unitPrice: minorToCurrencyInput(line.unitPriceMinor, minorUnit),
            discountType: (line.discountType as any) ?? "none",
            discountValue: line.discountValue ?? "0",
            taxCodeId: line.taxCodeId,
            projectId: line.projectId ?? "",
            customFields: line.customFields ?? {},
          })),
        }}
      />
    </div>
  );
}
