import { startCurrency } from "@/modules/currency/rates";
import { pricesIncludeVatByDefault } from "@/modules/tax/tax-settings-service";
import { carryLineFields } from "@/modules/custom-fields/carry-custom-fields";
import { withMade } from "@/lib/way-back";
import { getBusinessDb } from "@/core/db/business";
import { VatQuestion } from "@/modules/tax/vat-question";
import { defaultTaxCodeId } from "@/modules/tax/default-tax-code";
import { PageHeader } from "@/components/page-header";
import { Breadcrumbs } from "@/components/breadcrumbs";
import { requireModule } from "@/core/permissions/require-module";
import { getBusinessTodayIso } from "@/core/format";
import { rateInputFrom } from "@/modules/documents/engine/document-input-helpers";
import { orderLinesFromQuote } from "@/modules/documents/engine/document-prefill";
import { documentSectionsInputOf } from "@/modules/document-sections/sections";
import { defaultTermsSections } from "@/modules/document-sections/terms-options";
import { documentDiscountInputOf } from "@/modules/accounting/calculations/document-pricing";
import { getDocumentFormExtras } from "@/modules/documents/document-form-extras";
import { getSalesOrder } from "@/modules/sales-orders/sales-order-service";
import { getSalesQuote } from "@/modules/sales-quotes/quote-service";
import { SalesProformaForm } from "@/modules/sales-proformas/proforma-form";
import { salesProformaFormOptions } from "@/modules/sales-proformas/proforma-page-data";

export default async function NewSalesProformaPage({
  params,
  searchParams,
}: {
  params: Promise<{ businessId: string }>;
  searchParams: Promise<{ made?: string; customerId?: string; projectId?: string; orderId?: string; quoteId?: string; fresh?: string }>;
}) {
  const { businessId } = await params;
  const query = withMade(await searchParams);
  const { user, access } = await requireModule(businessId, "sales");
  // Made from an order (its lines and customer PO no.) or a quote (its lines).
  const order = query.orderId ? getSalesOrder(businessId, user.id, query.orderId) : null;
  const quote = !order && query.quoteId ? getSalesQuote(businessId, user.id, query.quoteId) : null;
  const source = order ? order.order : quote ? quote.quote : null;
  const sourceLines = order?.lines ?? quote?.lines ?? [];
  const options = salesProformaFormOptions(businessId, user.id, { orderId: order?.order.id, quoteId: quote?.quote.id ?? order?.order.salesQuoteId, projectIds: [source?.projectId ?? null, ...sourceLines.map((line) => line.projectId ?? null)] });
  const { form, taxDefaults, formDefaults, currencySettings } = options;
  const today = getBusinessTodayIso();
  const customerId = source?.customerId ?? (form.customers.some((customer) => customer.isActive && customer.id === query.customerId) ? query.customerId! : "");
  const defaultTax = defaultTaxCodeId(taxDefaults, today);
  const projectId = source?.projectId ?? (form.projects.some((project) => project.id === query.projectId) ? query.projectId! : "");
  const currencyCode = source?.currencyCode ?? startCurrency(currencySettings.currencies, form.customers.find((customer) => customer.id === customerId)?.defaultCurrencyCode, access.business.currency);
  const minorUnit = currencySettings.currencies.find((currency) => currency.code === currencyCode)?.minor_unit ?? 2;

  return (
    <div className="page-container">
      <Breadcrumbs businessId={businessId} items={[{ label: "Pro forma invoices", href: `/b/${businessId}/sales/proformas` }, { label: "New pro forma invoice" }]} />
      <PageHeader title="New pro forma invoice" />
      <VatQuestion businessId={businessId} userId={user.id} />
      <SalesProformaForm
        key={[query.fresh, query.orderId, query.quoteId].join("|")}
        formExtras={getDocumentFormExtras(businessId, user.id, "sales-proforma", null, [order ? { documentType: "sales-order", documentId: order.order.id } : { documentType: "sales-quote", documentId: quote?.quote.id }])}
        businessId={businessId}
        {...form}
        taxDefaults={taxDefaults}
        currency={access.business.currency}
        initial={{
          ...rateInputFrom(getBusinessDb(businessId, user.id).sqlite, source, currencyCode, access.business.currency),
          customerId,
          projectId,
          salesOrderId: order?.order.id ?? "",
          salesQuoteId: quote?.quote.id ?? order?.order.salesQuoteId ?? "",
          date: today,
          expectedDate: "",
          // The customer's PO number comes with their order.
          // The customer's PO no. of the order; a quote's reference is their enquiry, not a PO.
          reference: order?.order.reference ?? "",
          requestMode: "full",
          requestValue: "",
          requestIncludesVat: false,
          showFullValue: true,
          amountsIncludeTax: source ? Boolean(source.amountsIncludeTax) : pricesIncludeVatByDefault(businessId, user.id, formDefaults),
          ...documentDiscountInputOf(source ?? undefined),
          ...(source ? documentSectionsInputOf(source) : { contentSections: [], termsSections: defaultTermsSections(form.termsOptions) }),
          lines: sourceLines.length
            ? carryLineFields(businessId, user.id, "sales_proforma_line", orderLinesFromQuote(sourceLines, currencyCode, minorUnit, defaultTax))
            : [{ itemId: "", description: "", quantity: "1", unitPrice: "0.00", discountType: "none", discountValue: "0", taxCodeId: defaultTax, projectId: "" }],
        }}
      />
    </div>
  );
}
