import "server-only";

import { getActiveTaxCodes } from "@/modules/accounting/services/tax-code-service";
import { taxCodeUsableFor } from "@/modules/tax/uae-vat-config";
import { listActiveSuppliers } from "@/modules/suppliers/supplier-service";
import { listProjectOptions } from "@/modules/projects/project-service";
import { listInventoryItemOptions } from "@/modules/inventory/inventory-item-service";
import { getCurrencySettings } from "@/modules/currency/exchange-rate";
import { listCustomFieldDefinitions } from "@/modules/custom-fields/custom-field-service";
import { getTermsSectionOptions } from "@/modules/document-sections/terms-settings-service";
import { getFormDefaults } from "@/modules/form-defaults/form-defaults-service";
import { listPurchaseOrders } from "@/modules/purchase-orders/purchase-order-service";
import { listPurchaseQuotes } from "@/modules/purchase-quotes/purchase-quote-service";

/** Choices the pro forma form offers (customers, orders, quotes, taxes…), shared by its new and edit pages. */
export function purchaseProformaFormOptions(businessId: string, userId: string, keep: { orderId?: string | null; quoteId?: string | null } = {}) {
  const formDefaults = getFormDefaults(businessId, userId, "purchase-invoice");
  const taxes = getActiveTaxCodes(businessId, userId).filter((tax) => taxCodeUsableFor(tax, "purchases") && tax.vatCategory);
  const currencySettings = getCurrencySettings(businessId, userId);
  const defaultTax =
    (formDefaults.defaultTaxCodeId ? taxes.find((tax) => tax.id === formDefaults.defaultTaxCodeId)?.id : undefined) ??
    taxes.find((tax) => tax.rateBasisPoints === 500 && tax.vatCategory === "standard")?.id ??
    taxes[0]?.id ??
    "";
  const orders = listPurchaseOrders(businessId, userId, { withInvoicing: false })
    .filter((order) => ["draft", "pending_approval", "issued", "closed"].includes(order.status) || order.id === keep.orderId)
    .map((order) => ({ id: order.id, number: order.order_number, partyId: order.supplier_id, date: order.date }));
  const quotes = listPurchaseQuotes(businessId, userId, { onlyLatest: true })
    .filter((quote) => quote.documentStatus === "sent" || quote.documentStatus === "accepted" || quote.id === keep.quoteId)
    .map((quote) => ({ id: quote.id, number: quote.quote_number, partyId: quote.supplier_id, date: quote.date }));
  return {
    formDefaults,
    defaultTax,
    currencySettings,
    form: {
      suppliers: listActiveSuppliers(businessId, userId).map(({ id, name, defaultCurrencyCode }) => ({ id, name, defaultCurrencyCode })),
      orders,
      quotes,
      taxCodes: taxes.map(({ id, name, rateBasisPoints, vatCategory }) => ({ id, name, rateBasisPoints, vatCategory })),
      projects: listProjectOptions(businessId, userId),
      items: listInventoryItemOptions(businessId, userId).map(({ id, sku, name, purchasePriceMinor }) => ({ id, sku, name, purchasePriceMinor })),
      lineCustomFields: listCustomFieldDefinitions(businessId, userId, "purchase_proforma_line").map(({ id, name, fieldType, selectOptions, isRequired }) => ({ id, name, fieldType, selectOptions, isRequired })),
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
