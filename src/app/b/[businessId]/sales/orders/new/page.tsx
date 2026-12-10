import { PageHeader } from "@/components/page-header";
import { requireModule } from "@/core/permissions/require-module";
import { getActiveTaxCodes } from "@/modules/accounting/services/tax-code-service";
import { taxCodeUsableFor } from "@/modules/tax/uae-vat-config";
import { listCustomers } from "@/modules/customers/customer-service";
import { listProjectOptions } from "@/modules/projects/project-service";
import { listInventoryItemOptions } from "@/modules/inventory/inventory-item-service";
import { getCurrencySettings } from "@/modules/currency/exchange-rate";
import { quantityMicrosToInput } from "@/modules/accounting/calculations/money";
import { minorToCurrencyInput } from "@/modules/currency/conversion";
import { getSalesQuote, listSalesQuotes } from "@/modules/sales-quotes/quote-service";
import { SalesOrderForm } from "@/modules/sales-orders/sales-order-form";
import { Breadcrumbs } from "@/components/breadcrumbs";
import { getFormDefaults } from "@/modules/form-defaults/form-defaults-service";
import { listCustomFieldDefinitions } from "@/modules/custom-fields/custom-field-service";
import { getBusinessTodayIso } from "@/core/format";
import { documentSectionsInputOf } from "@/modules/document-sections/sections";
import { defaultTermsSections } from "@/modules/document-sections/terms-options";
import { getTermsSectionOptions } from "@/modules/document-sections/terms-settings-service";
import { documentDiscountInputOf } from "@/modules/accounting/calculations/document-pricing";
import { getDocumentFormExtras } from "@/modules/documents/document-form-extras";

export default async function NewOrderPage({
  params,
  searchParams,
}: {
  params: Promise<{ businessId: string }>;
  searchParams: Promise<{ customerId?: string; projectId?: string; quoteId?: string }>;
}) {
  const { businessId } = await params;
  const query = await searchParams;
  const { user, access } = await requireModule(businessId, "sales");
  const termsOptions = getTermsSectionOptions(businessId, user.id);
  const formDefaults = getFormDefaults(businessId, user.id, "sales-order");

  const sourceQuote = query.quoteId ? getSalesQuote(businessId, user.id, query.quoteId) : null;
  const quotes = listSalesQuotes(businessId, user.id, { onlyLatest: true });
  const customers = listCustomers(businessId, user.id);
  const taxes = getActiveTaxCodes(businessId, user.id).filter(
    (tax) => taxCodeUsableFor(tax, "sales") && tax.vatCategory,
  );
  const projects = listProjectOptions(businessId, user.id);
  const items = listInventoryItemOptions(businessId, user.id);
  const currencySettings = getCurrencySettings(businessId, user.id);
  const lineCustomFields = listCustomFieldDefinitions(businessId, user.id, "sales_order_line").map(
    ({ id, name, fieldType, selectOptions, isRequired }) => ({ id, name, fieldType, selectOptions, isRequired }),
  );

  const today = getBusinessTodayIso();
  const defaultTax =
    (formDefaults.defaultTaxCodeId ? taxes.find((tax) => tax.id === formDefaults.defaultTaxCodeId)?.id : undefined) ??
    taxes.find((tax) => tax.rateBasisPoints === 500 && tax.vatCategory === "standard")?.id ??
    taxes[0]?.id ??
    "";
  const projectId = sourceQuote?.quote.projectId ?? (projects.some((project) => project.id === query.projectId) ? query.projectId! : "");
  const customerId = sourceQuote?.quote.customerId ?? (customers.some((customer) => customer.id === query.customerId) ? query.customerId! : "");
  const documentCurrency =
    sourceQuote?.quote.currencyCode ??
    customers.find((customer) => customer.id === customerId)?.defaultCurrencyCode ??
    access.business.currency;
  const documentMinorUnit =
    currencySettings.currencies.find((c) => c.code === documentCurrency)?.minor_unit ?? 2;

  const lines = sourceQuote?.lines.length
    ? sourceQuote.lines.map((line) => ({
        itemId: line.itemId ?? "",
        description: line.description,
        quantity: quantityMicrosToInput(line.quantityMicros),
        unitPrice: minorToCurrencyInput(line.unitPriceMinor, documentMinorUnit),
        discountType: line.discountType ?? "none",
        discountValue: line.discountValue ?? "0",
        taxCodeId: line.taxCodeId ?? defaultTax,
        projectId: line.projectId ?? "",
      }))
    : [
        {
          itemId: "",
          description: "",
          quantity: "1",
          unitPrice: "0.00",
          discountType: "none" as const,
          discountValue: "0",
          taxCodeId: defaultTax,
          projectId: "",
        },
      ];

  return (
    <div className="page-container">
      <Breadcrumbs
        businessId={businessId}
        items={[
          { label: "Sales orders", href: `/b/${businessId}/sales/orders` },
          { label: "New sales order" },
        ]}
      />
      <PageHeader title="New sales order" />
      <SalesOrderForm
        formExtras={getDocumentFormExtras(businessId, user.id, "sales-order", null)} termsOptions={termsOptions}
        businessId={businessId}
        isPrefilled={Boolean(query.quoteId || query.customerId || query.projectId)}
        customers={customers.map(({ id, name, defaultCurrencyCode }) => ({ id, name, defaultCurrencyCode }))}
        taxCodes={taxes.map(({ id, name, rateBasisPoints, vatCategory }) => ({ id, name, rateBasisPoints, vatCategory }))}
        projects={projects}
        items={items.map(({ id, sku, name, salesPriceMinor }) => ({
          id,
          sku,
          name,
          salesPriceMinor,
        }))}
        quotes={quotes.map((q) => ({ id: q.id, quoteNumber: q.quote_number, customerId: q.customer_id, date: q.date }))}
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
          exchangeRateToBase: sourceQuote?.quote.exchangeRateToBase ?? (documentCurrency === access.business.currency ? "1" : ""),
          exchangeRateDate: sourceQuote?.quote.exchangeRateDate ?? (documentCurrency === access.business.currency ? today : ""),
          exchangeRateSource: (sourceQuote?.quote.exchangeRateSource as any) ?? (documentCurrency === access.business.currency ? "Base" : ""),
          salesQuoteId: sourceQuote?.quote.id ?? "",
          customerId,
          projectId,
          date: today,
          expectedDate: sourceQuote?.quote.expiryDate ?? "",
          reference: sourceQuote?.quote.reference || sourceQuote?.quote.quoteNumber || "",
          amountsIncludeTax: sourceQuote ? Boolean(sourceQuote.quote.amountsIncludeTax) : Boolean(formDefaults.amountsIncludeTax),
          ...documentDiscountInputOf(sourceQuote?.quote),
          ...(sourceQuote ? documentSectionsInputOf(sourceQuote.quote) : { contentSections: [], termsSections: defaultTermsSections(termsOptions) }),
          lines,
        }}
      />
    </div>
  );
}
