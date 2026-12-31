import { startCurrency } from "@/modules/currency/rates";
import { pricesIncludeVatByDefault } from "@/modules/tax/tax-settings-service";
import { withMade } from "@/lib/way-back";
import { VatQuestion } from "@/modules/tax/vat-question";
import { defaultTaxCodeId } from "@/modules/tax/default-tax-code";
import { getTaxDefaults } from "@/modules/tax/tax-defaults-service";
import { PageHeader } from "@/components/page-header";
import { requireModule } from "@/core/permissions/require-module";
import { getActiveTaxCodes } from "@/modules/accounting/services/tax-code-service";
import { taxCodeUsableFor } from "@/modules/tax/uae-vat-config";
import { listCustomers } from "@/modules/customers/customer-service";
import { listProjectOptions } from "@/modules/projects/project-service";
import { listInventoryItemOptions } from "@/modules/inventory/inventory-item-service";
import { getCurrencySettings } from "@/modules/currency/exchange-rate";
import { SalesQuoteForm } from "@/modules/sales-quotes/quote-form";
import { Breadcrumbs } from "@/components/breadcrumbs";
import { getFormDefaults } from "@/modules/form-defaults/form-defaults-service";
import { listCustomFieldDefinitions } from "@/modules/custom-fields/custom-field-service";
import { getBusinessTodayIso } from "@/core/format";
import { getTermsSectionOptions } from "@/modules/document-sections/terms-settings-service";
import { defaultTermsSections } from "@/modules/document-sections/terms-options";
import { getDocumentFormExtras } from "@/modules/documents/document-form-extras";

export default async function NewQuotePage({
  params,
  searchParams,
}: {
  params: Promise<{ businessId: string }>;
  searchParams: Promise<{ made?: string; customerId?: string; projectId?: string; fresh?: string }>;
}) {
  const { businessId } = await params;
  const query = withMade(await searchParams);
  const { user, access } = await requireModule(businessId, "sales");
  const formDefaults = getFormDefaults(businessId, user.id, "sales-quote");

  const customers = listCustomers(businessId, user.id, true);
  const taxes = getActiveTaxCodes(businessId, user.id).filter(
    (tax) => taxCodeUsableFor(tax, "sales") && tax.vatCategory,
  );
  const projects = listProjectOptions(businessId, user.id);
  const items = listInventoryItemOptions(businessId, user.id);
  const currencySettings = getCurrencySettings(businessId, user.id);
  const lineCustomFields = listCustomFieldDefinitions(businessId, user.id, "sales_quote_line").map(
    ({ id, name, fieldType, selectOptions, isRequired }) => ({ id, name, fieldType, selectOptions, isRequired }),
  );

  const termsOptions = getTermsSectionOptions(businessId, user.id);
  const today = getBusinessTodayIso();
  const taxDefaults = getTaxDefaults(businessId, user.id, "sales", formDefaults.defaultTaxCodeId);
  const defaultTax = defaultTaxCodeId(taxDefaults, today);
  const projectId = projects.some((project) => project.id === query.projectId) ? query.projectId! : "";
  const customerId = customers.some((customer) => customer.isActive && customer.id === query.customerId) ? query.customerId! : "";
  const documentCurrency =
    startCurrency(currencySettings.currencies, customers.find((customer) => customer.id === customerId)?.defaultCurrencyCode, access.business.currency);

  return (
    <div className="page-container">
      <Breadcrumbs
        businessId={businessId}
        items={[
          { label: "Sales quotes", href: `/b/${businessId}/sales/quotes` },
          { label: "New sales quote" },
        ]}
      />
      <PageHeader title="New sales quote" />
      <VatQuestion businessId={businessId} userId={user.id} />
      <SalesQuoteForm
        formExtras={getDocumentFormExtras(businessId, user.id, "sales-quote", null)}
        key={query.fresh ?? "new"}
        businessId={businessId}
        taxDefaults={taxDefaults}
        customers={customers.map(({ id, name, isActive, defaultCurrencyCode, creditLimitMinor }) => ({ id, name, isActive, defaultCurrencyCode, creditLimitMinor }))}
        taxCodes={taxes.map(({ id, name, rateBasisPoints, vatCategory }) => ({ id, name, rateBasisPoints, vatCategory }))}
        projects={projects}
        items={items.map(({ id, sku, name, description, salesPriceMinor }) => ({
          id,
          sku,
          name,
          description,
          salesPriceMinor,
        }))}
        currency={access.business.currency}
        lineCustomFields={lineCustomFields}
        termsOptions={termsOptions}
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
          customerId,
          projectId,
          date: today,
          expectedDate: "",
          reference: "",
          contentSections: [],
          termsSections: defaultTermsSections(termsOptions),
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
