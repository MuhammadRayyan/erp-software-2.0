import { startCurrency } from "@/modules/currency/rates";
import { pricesIncludeVatByDefault } from "@/modules/tax/tax-settings-service";
import { withMade } from "@/lib/way-back";
import { VatQuestion } from "@/modules/tax/vat-question";
import { defaultTaxCodeId } from "@/modules/tax/default-tax-code";
import { getTaxDefaults } from "@/modules/tax/tax-defaults-service";
import { PageHeader } from "@/components/page-header";
import { getTermsSectionOptions } from "@/modules/document-sections/terms-settings-service";
import { requireModule } from "@/core/permissions/require-module";
import { getActiveTaxCodes } from "@/modules/accounting/services/tax-code-service";
import { PurchaseQuoteForm } from "@/modules/purchase-quotes/purchase-quote-form";
import { listAllSuppliers } from "@/modules/suppliers/supplier-service";
import { listProjectOptions } from "@/modules/projects/project-service";
import { listInventoryItemOptions } from "@/modules/inventory/inventory-item-service";
import { getCurrencySettings } from "@/modules/currency/exchange-rate";
import { Breadcrumbs } from "@/components/breadcrumbs";
import { getFormDefaults } from "@/modules/form-defaults/form-defaults-service";
import { listCustomFieldDefinitions } from "@/modules/custom-fields/custom-field-service";
import { getBusinessTodayIso } from "@/core/format";
import { getDocumentFormExtras } from "@/modules/documents/document-form-extras";

export default async function NewPurchaseQuotePage({
  params,
  searchParams,
}: {
  params: Promise<{ businessId: string }>;
  searchParams: Promise<{ made?: string; supplierId?: string; projectId?: string; fresh?: string }>;
}) {
  const { businessId } = await params;
  const query = withMade(await searchParams);
  const { user, access } = await requireModule(businessId, "purchases");
  const termsOptions = getTermsSectionOptions(businessId, user.id);
  const formDefaults = getFormDefaults(businessId, user.id, "purchase-quote");

  const suppliers = listAllSuppliers(businessId, user.id);
  const taxes = getActiveTaxCodes(businessId, user.id).filter(
    (tax) => ["purchases", "both"].includes(tax.direction) && tax.vatCategory,
  );
  const projects = listProjectOptions(businessId, user.id);
  const items = listInventoryItemOptions(businessId, user.id);
  const currencySettings = getCurrencySettings(businessId, user.id);
  const lineCustomFields = listCustomFieldDefinitions(businessId, user.id, "purchase_quote_line").map(
    ({ id, name, fieldType, selectOptions, isRequired }) => ({ id, name, fieldType, selectOptions, isRequired }),
  );

  const today = getBusinessTodayIso();
  const taxDefaults = getTaxDefaults(businessId, user.id, "purchases", formDefaults.defaultTaxCodeId);
  const projectId = projects.some((project) => project.id === query.projectId) ? query.projectId! : "";
  const supplierId = suppliers.some((supplier) => supplier.isActive && supplier.id === query.supplierId) ? query.supplierId! : "";
  const defaultTax = defaultTaxCodeId(taxDefaults, today, suppliers.find((supplier) => supplier.id === supplierId));
  const documentCurrency =
    startCurrency(currencySettings.currencies, suppliers.find((supplier) => supplier.id === supplierId)?.defaultCurrencyCode, access.business.currency);

  return (
    <div className="page-container">
      <Breadcrumbs
        businessId={businessId}
        items={[
          { label: "Purchase quotes", href: `/b/${businessId}/purchases/quotes` },
          { label: "New purchase quote" },
        ]}
      />
      <PageHeader title="New purchase quote" />
      <VatQuestion businessId={businessId} userId={user.id} />
      <PurchaseQuoteForm
        formExtras={getDocumentFormExtras(businessId, user.id, "purchase-quote", null)} termsOptions={termsOptions}
        key={query.fresh ?? "new"}
        businessId={businessId}
        suppliers={suppliers.map(({ id, name, isActive, defaultCurrencyCode, countryCode, trn }) => ({ id, name, isActive, defaultCurrencyCode, countryCode, trn }))}
        taxDefaults={taxDefaults}
        taxCodes={taxes.map(({ id, name, rateBasisPoints, vatCategory }) => ({ id, name, rateBasisPoints, vatCategory }))}
        projects={projects}
        items={items.map(({ id, sku, name, description, purchasePriceMinor, purchaseAccountId }) => ({
          id,
          sku,
          name,
          description,
          purchasePriceMinor,
          purchaseAccountId,
        }))}
        currency={access.business.currency}
        lineCustomFields={lineCustomFields}
        currencies={currencySettings.currencies
          .filter((currency) => currency.is_active)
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
          currencyCode: documentCurrency,
          exchangeRateToBase: documentCurrency === access.business.currency ? "1" : "",
          exchangeRateDate: documentCurrency === access.business.currency ? today : "",
          exchangeRateSource: documentCurrency === access.business.currency ? "Base" : "",
          supplierId,
          projectId,
          date: today,
          expiryDate: "",
          reference: "",
          amountsIncludeTax: pricesIncludeVatByDefault(businessId, user.id, formDefaults),
          lines: [
            {
              itemId: "",
              description: "",
              quantity: "1",
              unitPrice: "0.00",
              discountType: "none",
              discountValue: "0",
              taxCodeId: defaultTax,
              projectId: "",
            },
          ],
        }}
      />
    </div>
  );
}
