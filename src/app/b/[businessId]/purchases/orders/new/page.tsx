import { startCurrency } from "@/modules/currency/rates";
import { supplierPaperName } from "@/modules/documents/record-names";
import { pricesIncludeVatByDefault } from "@/modules/tax/tax-settings-service";
import { carryLineFields } from "@/modules/custom-fields/carry-custom-fields";
import { withMade } from "@/lib/way-back";
import { getBusinessDb } from "@/core/db/business";
import { VatQuestion } from "@/modules/tax/vat-question";
import { defaultTaxCodeId } from "@/modules/tax/default-tax-code";
import { getTaxDefaults } from "@/modules/tax/tax-defaults-service";
import { PageHeader } from "@/components/page-header";
import { getTermsSectionOptions } from "@/modules/document-sections/terms-settings-service";
import { requireModule } from "@/core/permissions/require-module";
import { getActiveTaxCodes } from "@/modules/accounting/services/tax-code-service";
import { rateInputFrom } from "@/modules/documents/engine/document-input-helpers";
import { orderLinesFromQuote } from "@/modules/documents/engine/document-prefill";
import { getCurrencySettings } from "@/modules/currency/exchange-rate";
import { PurchaseOrderForm } from "@/modules/purchase-orders/purchase-order-form";
import { getPurchaseQuote, listPurchaseQuotes } from "@/modules/purchase-quotes/purchase-quote-service";
import { listAllSuppliers } from "@/modules/suppliers/supplier-service";
import { listProjectOptions } from "@/modules/projects/project-service";
import { listInventoryItemOptions } from "@/modules/inventory/inventory-item-service";
import { quoteUses } from "@/modules/documents/engine/made-from-quote";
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
  searchParams: Promise<{ made?: string; supplierId?: string; projectId?: string; quoteId?: string }>;
}) {
  const { businessId } = await params;
  const query = withMade(await searchParams);
  const { user, access } = await requireModule(businessId, "purchases");
  const termsOptions = getTermsSectionOptions(businessId, user.id);
  const formDefaults = getFormDefaults(businessId, user.id, "purchase-order");

  const sourceQuote = query.quoteId ? getPurchaseQuote(businessId, user.id, query.quoteId) : null;
  // Quotes an order can be made from: sent or accepted ones (an accepted quote can take several orders).
  const usesOf = quoteUses(businessId, user.id, "purchases");
  const quotes = listPurchaseQuotes(businessId, user.id, { onlyLatest: true }).filter((quote) => quote.documentStatus === "sent" || quote.documentStatus === "accepted" || quote.id === query.quoteId);

  const suppliers = listAllSuppliers(businessId, user.id);
  const taxes = getActiveTaxCodes(businessId, user.id).filter(
    (tax) => ["purchases", "both"].includes(tax.direction) && tax.vatCategory,
  );
  // Projects of the source document stay usable, also when cancelled since.
  const projects = listProjectOptions(businessId, user.id, [sourceQuote?.quote.projectId ?? null, ...(sourceQuote?.lines ?? []).map((line) => line.projectId ?? null)]);
  const items = listInventoryItemOptions(businessId, user.id);
  const currencySettings = getCurrencySettings(businessId, user.id);
  const lineCustomFields = listCustomFieldDefinitions(businessId, user.id, "purchase_order_line").map(
    ({ id, name, fieldType, selectOptions, isRequired }) => ({ id, name, fieldType, selectOptions, isRequired }),
  );

  const today = getBusinessTodayIso();
  const taxDefaults = getTaxDefaults(businessId, user.id, "purchases", formDefaults.defaultTaxCodeId);

  const projectId =
    sourceQuote?.quote.projectId ??
    (projects.some((project) => project.id === query.projectId) ? query.projectId! : "");

  const supplierId =
    sourceQuote?.quote.supplierId ??
    (suppliers.some((supplier) => supplier.isActive && supplier.id === query.supplierId) ? query.supplierId! : "");
  const defaultTax = defaultTaxCodeId(taxDefaults, today, suppliers.find((supplier) => supplier.id === supplierId));

  const documentCurrency =
    sourceQuote?.quote.currencyCode ??
    startCurrency(currencySettings.currencies, suppliers.find((supplier) => supplier.id === supplierId)?.defaultCurrencyCode, access.business.currency);

  const documentMinorUnit =
    currencySettings.currencies.find((c) => c.code === documentCurrency)?.minor_unit ?? 2;

  const lines = sourceQuote?.lines.length
    ? carryLineFields(businessId, user.id, "purchase_order_line", orderLinesFromQuote(sourceQuote.lines, documentCurrency, documentMinorUnit, defaultTax))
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

  // The supplier's reference: their quotation number from the quote. Our own quote number is a link, never copied here.
  const reference = sourceQuote?.quote.reference || "";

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
      <VatQuestion businessId={businessId} userId={user.id} />
      <PurchaseOrderForm
        key={query.quoteId ?? "new"}
        formExtras={getDocumentFormExtras(businessId, user.id, "purchase-order", null, [{ documentType: "purchase-quote", documentId: sourceQuote?.quote.id }])} termsOptions={termsOptions}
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
        quotes={quotes.map((q) => ({ id: q.id, quoteNumber: supplierPaperName({ reference: q.reference, number: q.quote_number }), supplierId: q.supplier_id, date: q.date, ...usesOf(q.id) }))}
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
          ...rateInputFrom(getBusinessDb(businessId, user.id).sqlite, sourceQuote?.quote, documentCurrency, access.business.currency),
          purchaseQuoteId: sourceQuote?.quote.id ?? "",
          supplierId,
          projectId,
          date: today,
          expectedDate: "",
          reference,
          // Notes from before there were sections still print.
          notes: sourceQuote?.quote.notes ?? "",
          terms: sourceQuote?.quote.terms ?? "",
          amountsIncludeTax: sourceQuote ? Boolean(sourceQuote.quote.amountsIncludeTax) : pricesIncludeVatByDefault(businessId, user.id, formDefaults),
          ...documentDiscountInputOf(sourceQuote?.quote),
          ...(sourceQuote ? documentSectionsInputOf(sourceQuote.quote) : { contentSections: [], termsSections: [] }),
          lines,
        }}
      />
    </div>
  );
}
