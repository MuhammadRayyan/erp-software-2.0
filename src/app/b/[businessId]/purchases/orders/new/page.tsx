import { PageHeader } from "@/components/page-header";
import { randomUUID } from "node:crypto";
import { plainTextToRichDoc } from "@/modules/document-sections/rich-text";
import { getTermsSectionOptions } from "@/modules/document-sections/terms-settings-service";
import { requireModule } from "@/core/permissions/require-module";
import { getActiveTaxCodes } from "@/modules/accounting/services/tax-code-service";
import { quantityMicrosToInput } from "@/modules/accounting/calculations/money";
import { itemPriceInput } from "@/modules/currency/conversion";
import { orderLinesFromQuote } from "@/modules/documents/engine/document-prefill";
import { getCurrencySettings } from "@/modules/currency/exchange-rate";
import { PurchaseOrderForm } from "@/modules/purchase-orders/purchase-order-form";
import { getPurchaseQuote, listPurchaseQuotes } from "@/modules/purchase-quotes/purchase-quote-service";
import { getSalesOrder } from "@/modules/sales-orders/sales-order-service";
import { listActiveSuppliers } from "@/modules/suppliers/supplier-service";
import { listProjectOptions } from "@/modules/projects/project-service";
import { listInventoryItemOptions } from "@/modules/inventory/inventory-item-service";
import { Breadcrumbs } from "@/components/breadcrumbs";
import { getFormDefaults } from "@/modules/form-defaults/form-defaults-service";
import { listCustomFieldDefinitions } from "@/modules/custom-fields/custom-field-service";
import { getBusinessTodayIso } from "@/core/format";
import { documentDiscountInputOf } from "@/modules/accounting/calculations/document-pricing";
import { documentSectionsInputOf } from "@/modules/document-sections/sections";
import { getDocumentFormExtras } from "@/modules/documents/document-form-extras";

export default async function NewPurchaseOrderPage({
  params,
  searchParams,
}: {
  params: Promise<{ businessId: string }>;
  searchParams: Promise<{ supplierId?: string; projectId?: string; quoteId?: string; salesOrderId?: string }>;
}) {
  const { businessId } = await params;
  const query = await searchParams;
  const { user, access } = await requireModule(businessId, "purchases");
  const termsOptions = getTermsSectionOptions(businessId, user.id);
  const formDefaults = getFormDefaults(businessId, user.id, "purchase-order");

  const sourceQuote = query.quoteId ? getPurchaseQuote(businessId, user.id, query.quoteId) : null;
  const sourceSalesOrder = query.salesOrderId ? getSalesOrder(businessId, user.id, query.salesOrderId) : null;
  // Quotes an order can be made from: sent or accepted ones (an accepted quote can take several orders).
  const quotes = listPurchaseQuotes(businessId, user.id, { onlyLatest: true }).filter((quote) => quote.documentStatus === "sent" || quote.documentStatus === "accepted" || quote.id === query.quoteId);

  const suppliers = listActiveSuppliers(businessId, user.id);
  const taxes = getActiveTaxCodes(businessId, user.id).filter(
    (tax) => ["purchases", "both"].includes(tax.direction) && tax.vatCategory,
  );
  const projects = listProjectOptions(businessId, user.id);
  const items = listInventoryItemOptions(businessId, user.id);
  const currencySettings = getCurrencySettings(businessId, user.id);
  const lineCustomFields = listCustomFieldDefinitions(businessId, user.id, "purchase_order_line").map(
    ({ id, name, fieldType, selectOptions, isRequired }) => ({ id, name, fieldType, selectOptions, isRequired }),
  );

  const today = getBusinessTodayIso();
  const defaultTax =
    (formDefaults.defaultTaxCodeId ? taxes.find((tax) => tax.id === formDefaults.defaultTaxCodeId)?.id : undefined) ??
    taxes.find((tax) => tax.rateBasisPoints === 500 && tax.vatCategory === "standard")?.id ??
    taxes[0]?.id ??
    "";

  const projectId =
    sourceQuote?.quote.projectId ??
    sourceSalesOrder?.order.projectId ??
    (projects.some((project) => project.id === query.projectId) ? query.projectId! : "");

  const supplierId =
    sourceQuote?.quote.supplierId ??
    (suppliers.some((supplier) => supplier.id === query.supplierId) ? query.supplierId! : "");

  const documentCurrency =
    sourceQuote?.quote.currencyCode ??
    suppliers.find((supplier) => supplier.id === supplierId)?.defaultCurrencyCode ??
    access.business.currency;

  const documentMinorUnit =
    currencySettings.currencies.find((c) => c.code === documentCurrency)?.minor_unit ?? 2;

  const lines = sourceQuote?.lines.length
    ? orderLinesFromQuote(sourceQuote.lines, documentCurrency, documentMinorUnit, defaultTax)
    : sourceSalesOrder?.lines.length
    ? sourceSalesOrder.lines.map((line) => {
        const matchingItem = items.find((i) => i.id === line.itemId);
        return {
          itemId: line.itemId ?? "",
          description: line.description,
          quantity: quantityMicrosToInput(line.quantityMicros),
          unitPrice: matchingItem ? itemPriceInput(matchingItem.purchasePriceMinor ?? 0, documentMinorUnit) : "0.00",
          taxCodeId: defaultTax,
          projectId: line.projectId ?? "",
        };
      })
    : [
        {
          itemId: "",
          description: "",
          quantity: "1",
          unitPrice: "0.00",
          taxCodeId: defaultTax,
          projectId: "",
        },
      ];

  // The supplier's reference: their quotation number from the quote. Our own numbers (the quote, a
  // back-to-back sales order) are links, never copied here.
  const reference = sourceQuote?.quote.reference || "";

  // A back-to-back order notes the sales order it was made for.
  const backToBackNote = sourceSalesOrder?.order.orderNumber
    ? { id: randomUUID(), sourceId: null, title: "Notes", body: plainTextToRichDoc(`Back-to-back purchase for Sales Order ${sourceSalesOrder.order.orderNumber}`) }
    : null;

  return (
    <div className="page-container">
      <Breadcrumbs
        businessId={businessId}
        items={[
          { label: "Purchase orders", href: `/b/${businessId}/purchases/orders` },
          { label: "New purchase order" },
        ]}
      />
      <PageHeader title="New purchase order" />
      <PurchaseOrderForm
        formExtras={getDocumentFormExtras(businessId, user.id, "purchase-order", null)} termsOptions={termsOptions}
        businessId={businessId}
        isPrefilled={Boolean(query.quoteId || query.salesOrderId || query.supplierId || query.projectId)}
        suppliers={suppliers.map(({ id, name, defaultCurrencyCode }) => ({ id, name, defaultCurrencyCode }))}
        taxCodes={taxes.map(({ id, name, rateBasisPoints, vatCategory }) => ({ id, name, rateBasisPoints, vatCategory }))}
        projects={projects}
        items={items.map(({ id, sku, name, purchasePriceMinor, inventoryAssetAccountId }) => ({
          id,
          sku,
          name,
          purchasePriceMinor,
          inventoryAssetAccountId,
        }))}
        quotes={quotes.map((q) => ({ id: q.id, quoteNumber: q.quote_number, supplierId: q.supplier_id, date: q.date }))}
        currency={access.business.currency}
        currencies={currencySettings.currencies
          .filter((currency) => currency.is_active)
          .map((currency) => ({ code: currency.code, name: currency.name, minorUnit: currency.minor_unit }))}
        lineCustomFields={lineCustomFields}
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
          exchangeRateToBase:
            sourceQuote?.quote.exchangeRateToBase ??
            (documentCurrency === access.business.currency ? "1" : ""),
          exchangeRateDate:
            sourceQuote?.quote.exchangeRateDate ??
            (documentCurrency === access.business.currency ? today : ""),
          exchangeRateSource:
            ((sourceQuote?.quote.exchangeRateSource) as any) ??
            (documentCurrency === access.business.currency ? "Base" : ""),
          purchaseQuoteId: sourceQuote?.quote.id ?? "",
          supplierId,
          projectId,
          date: today,
          expectedDate: sourceQuote?.quote.expiryDate ?? "",
          reference,
          amountsIncludeTax: sourceQuote ? Boolean(sourceQuote.quote.amountsIncludeTax) : Boolean(formDefaults.amountsIncludeTax),
          ...documentDiscountInputOf(sourceQuote?.quote),
          ...(sourceQuote ? documentSectionsInputOf(sourceQuote.quote) : { contentSections: [], termsSections: backToBackNote ? [backToBackNote] : [] }),
          lines,
        }}
      />
    </div>
  );
}
