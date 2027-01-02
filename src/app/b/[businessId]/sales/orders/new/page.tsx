import { startCurrency } from "@/modules/currency/rates";
import { pricesIncludeVatByDefault } from "@/modules/tax/tax-settings-service";
import { carryLineFields } from "@/modules/custom-fields/carry-custom-fields";
import { withMade } from "@/lib/way-back";
import { getBusinessDb } from "@/core/db/business";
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
import { rateInputFrom } from "@/modules/documents/engine/document-input-helpers";
import { orderLinesFromQuote } from "@/modules/documents/engine/document-prefill";
import { getSalesQuote, listSalesQuotes } from "@/modules/sales-quotes/quote-service";
import { SalesOrderForm } from "@/modules/sales-orders/sales-order-form";
import { quoteUses } from "@/modules/documents/engine/made-from-quote";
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
  searchParams: Promise<{ made?: string; customerId?: string; projectId?: string; quoteId?: string }>;
}) {
  const { businessId } = await params;
  const query = withMade(await searchParams);
  const { user, access } = await requireModule(businessId, "sales");
  const termsOptions = getTermsSectionOptions(businessId, user.id);
  const formDefaults = getFormDefaults(businessId, user.id, "sales-order");

  const sourceQuote = query.quoteId ? getSalesQuote(businessId, user.id, query.quoteId) : null;
  const usesOf = quoteUses(businessId, user.id, "sales");
  const quotes = listSalesQuotes(businessId, user.id, { onlyLatest: true });
  const customers = listCustomers(businessId, user.id, true);
  const taxes = getActiveTaxCodes(businessId, user.id).filter(
    (tax) => taxCodeUsableFor(tax, "sales") && tax.vatCategory,
  );
  // Projects of the source document stay usable, also when cancelled since.
  const projects = listProjectOptions(businessId, user.id, [sourceQuote?.quote.projectId ?? null, ...(sourceQuote?.lines ?? []).map((line) => line.projectId ?? null)]);
  const items = listInventoryItemOptions(businessId, user.id);
  const currencySettings = getCurrencySettings(businessId, user.id);
  const lineCustomFields = listCustomFieldDefinitions(businessId, user.id, "sales_order_line").map(
    ({ id, name, fieldType, selectOptions, isRequired }) => ({ id, name, fieldType, selectOptions, isRequired }),
  );

  const today = getBusinessTodayIso();
  const taxDefaults = getTaxDefaults(businessId, user.id, "sales", formDefaults.defaultTaxCodeId);
  const defaultTax = defaultTaxCodeId(taxDefaults, today);
  const projectId = sourceQuote?.quote.projectId ?? (projects.some((project) => project.id === query.projectId) ? query.projectId! : "");
  const customerId = sourceQuote?.quote.customerId ?? (customers.some((customer) => customer.isActive && customer.id === query.customerId) ? query.customerId! : "");
  const documentCurrency =
    sourceQuote?.quote.currencyCode ??
    startCurrency(currencySettings.currencies, customers.find((customer) => customer.id === customerId)?.defaultCurrencyCode, access.business.currency);
  const documentMinorUnit =
    currencySettings.currencies.find((c) => c.code === documentCurrency)?.minor_unit ?? 2;

  const lines = sourceQuote?.lines.length
    ? carryLineFields(businessId, user.id, "sales_order_line", orderLinesFromQuote(sourceQuote.lines, documentCurrency, documentMinorUnit, defaultTax))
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
      <VatQuestion businessId={businessId} userId={user.id} />
      <SalesOrderForm
        key={query.quoteId ?? "new"}
        formExtras={getDocumentFormExtras(businessId, user.id, "sales-order", null, [{ documentType: "sales-quote", documentId: sourceQuote?.quote.id }])} termsOptions={termsOptions}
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
        quotes={quotes.filter((q) => q.documentStatus === "sent" || q.documentStatus === "accepted" || q.id === query.quoteId).map((q) => ({ id: q.id, quoteNumber: q.quote_number, customerId: q.customer_id, date: q.date, ...usesOf(q.id) }))}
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
          ...rateInputFrom(getBusinessDb(businessId, user.id).sqlite, sourceQuote?.quote, documentCurrency, access.business.currency),
          salesQuoteId: sourceQuote?.quote.id ?? "",
          customerId,
          projectId,
          date: today,
          // How long the quote was valid says nothing about the delivery.
          expectedDate: "",
          // The customer's PO number comes with their order (as when a quote is converted); the quote is linked as the order's quote.
          reference: "",
          // Notes from before there were sections still print.
          notes: sourceQuote?.quote.notes ?? "",
          terms: sourceQuote?.quote.terms ?? "",
          amountsIncludeTax: sourceQuote ? Boolean(sourceQuote.quote.amountsIncludeTax) : pricesIncludeVatByDefault(businessId, user.id, formDefaults),
          ...documentDiscountInputOf(sourceQuote?.quote),
          ...(sourceQuote ? documentSectionsInputOf(sourceQuote.quote) : { contentSections: [], termsSections: defaultTermsSections(termsOptions) }),
          lines,
        }}
      />
    </div>
  );
}
