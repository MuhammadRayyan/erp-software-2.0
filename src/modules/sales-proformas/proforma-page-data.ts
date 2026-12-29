import "server-only";

import { getActiveTaxCodes } from "@/modules/accounting/services/tax-code-service";
import { getTaxDefaults } from "@/modules/tax/tax-defaults-service";
import { taxCodeUsableFor } from "@/modules/tax/uae-vat-config";
import { listCustomers } from "@/modules/customers/customer-service";
import { listProjectOptions } from "@/modules/projects/project-service";
import { listInventoryItemOptions } from "@/modules/inventory/inventory-item-service";
import { getCurrencySettings } from "@/modules/currency/exchange-rate";
import { listCustomFieldDefinitions } from "@/modules/custom-fields/custom-field-service";
import { getTermsSectionOptions } from "@/modules/document-sections/terms-settings-service";
import { getFormDefaults } from "@/modules/form-defaults/form-defaults-service";
import { listSalesOrders } from "@/modules/sales-orders/sales-order-service";
import { listSalesQuotes } from "@/modules/sales-quotes/quote-service";

/** Choices the pro forma form offers (customers, orders, quotes, taxes…), shared by its new and edit pages. */
export function salesProformaFormOptions(businessId: string, userId: string, keep: { orderId?: string | null; quoteId?: string | null; /** Shown by name, also when made inactive since. */ partyId?: string; projectIds?: (string | null)[] } = {}) {
  const formDefaults = getFormDefaults(businessId, userId, "sales-invoice");
  const taxes = getActiveTaxCodes(businessId, userId).filter((tax) => taxCodeUsableFor(tax, "sales") && tax.vatCategory);
  const currencySettings = getCurrencySettings(businessId, userId);
  const taxDefaults = getTaxDefaults(businessId, userId, "sales", formDefaults.defaultTaxCodeId);
  const orders = listSalesOrders(businessId, userId, { onlyLatest: true, withInvoicing: false })
    .filter((order) => order.documentStatus === "active" || order.documentStatus === "completed" || order.documentStatus === "draft" || order.id === keep.orderId)
    .map((order) => ({ id: order.id, number: order.order_number, partyId: order.customer_id, date: order.date }));
  const quotes = listSalesQuotes(businessId, userId, { onlyLatest: true })
    .filter((quote) => quote.documentStatus === "sent" || quote.documentStatus === "accepted" || quote.id === keep.quoteId)
    .map((quote) => ({ id: quote.id, number: quote.quote_number, partyId: quote.customer_id, date: quote.date }));
  return {
    formDefaults,
    taxDefaults,
    currencySettings,
    form: {
      customers: listCustomers(businessId, userId, true).map(({ id, name, isActive, defaultCurrencyCode }) => ({ id, name, isActive, defaultCurrencyCode })),
      orders,
      quotes,
      taxCodes: taxes.map(({ id, name, rateBasisPoints, vatCategory }) => ({ id, name, rateBasisPoints, vatCategory })),
      projects: listProjectOptions(businessId, userId, keep.projectIds),
      items: listInventoryItemOptions(businessId, userId).map(({ id, sku, name, salesPriceMinor }) => ({ id, sku, name, salesPriceMinor })),
      lineCustomFields: listCustomFieldDefinitions(businessId, userId, "sales_proforma_line").map(({ id, name, fieldType, selectOptions, isRequired }) => ({ id, name, fieldType, selectOptions, isRequired })),
      termsOptions: getTermsSectionOptions(businessId, userId),
      currencies: currencySettings.currencies.filter((currency) => currency.is_active).map((currency) => ({ code: currency.code, name: currency.name, minorUnit: currency.minor_unit })),
      rates: currencySettings.rates.map((rate) => ({
        id: rate.id,
        currencyCode: rate.currency_code,
        rateDate: rate.rate_date,
        rateToBase: rate.rate_to_base,
        source: rate.source,
        sourceReference: rate.source_reference,
      })),
    },
  };
}
