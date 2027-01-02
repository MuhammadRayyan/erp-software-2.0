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
import { documentDiscountInputOf } from "@/modules/accounting/calculations/document-pricing";
import { getDocumentFormExtras } from "@/modules/documents/document-form-extras";
import { getPurchaseOrder } from "@/modules/purchase-orders/purchase-order-service";
import { getPurchaseQuote } from "@/modules/purchase-quotes/purchase-quote-service";
import { PurchaseProformaForm } from "@/modules/purchase-proformas/proforma-form";
import { purchaseProformaFormOptions } from "@/modules/purchase-proformas/proforma-page-data";

export default async function NewPurchaseProformaPage({
  params,
  searchParams,
}: {
  params: Promise<{ businessId: string }>;
  searchParams: Promise<{ made?: string; supplierId?: string; projectId?: string; orderId?: string; quoteId?: string; fresh?: string }>;
}) {
  const { businessId } = await params;
  const query = withMade(await searchParams);
  const { user, access } = await requireModule(businessId, "purchases");
  // Made from an order (its lines and customer PO no.) or a quote (its lines).
  const order = query.orderId ? getPurchaseOrder(businessId, user.id, query.orderId) : null;
  const quote = !order && query.quoteId ? getPurchaseQuote(businessId, user.id, query.quoteId) : null;
  const source = order ? order.order : quote ? quote.quote : null;
  const sourceLines = order?.lines ?? quote?.lines ?? [];
  const options = purchaseProformaFormOptions(businessId, user.id, { orderId: order?.order.id, quoteId: quote?.quote.id ?? order?.order.purchaseQuoteId, projectIds: [source?.projectId ?? null, ...sourceLines.map((line) => line.projectId ?? null)] });
  const { form, taxDefaults, formDefaults, currencySettings } = options;
  const today = getBusinessTodayIso();
  const supplierId = source?.supplierId ?? (form.suppliers.some((supplier) => supplier.isActive && supplier.id === query.supplierId) ? query.supplierId! : "");
  const defaultTax = defaultTaxCodeId(taxDefaults, today, form.suppliers.find((supplier) => supplier.id === supplierId));
  const projectId = source?.projectId ?? (form.projects.some((project) => project.id === query.projectId) ? query.projectId! : "");
  const currencyCode = source?.currencyCode ?? startCurrency(currencySettings.currencies, form.suppliers.find((supplier) => supplier.id === supplierId)?.defaultCurrencyCode, access.business.currency);
  const minorUnit = currencySettings.currencies.find((currency) => currency.code === currencyCode)?.minor_unit ?? 2;

  return (
    <div className="page-container">
      <Breadcrumbs businessId={businessId} items={[{ label: "Supplier pro formas", href: `/b/${businessId}/purchases/proformas` }, { label: "New supplier pro forma" }]} />
      <PageHeader title="New supplier pro forma" />
      <VatQuestion businessId={businessId} userId={user.id} />
      <PurchaseProformaForm
        key={[query.fresh, query.orderId, query.quoteId].join("|")}
        formExtras={getDocumentFormExtras(businessId, user.id, "purchase-proforma", null, [order ? { documentType: "purchase-order", documentId: order.order.id } : { documentType: "purchase-quote", documentId: quote?.quote.id }])}
        businessId={businessId}
        {...form}
        taxDefaults={taxDefaults}
        currency={access.business.currency}
        initial={{
          ...rateInputFrom(getBusinessDb(businessId, user.id).sqlite, source, currencyCode, access.business.currency),
          supplierId,
          projectId,
          purchaseOrderId: order?.order.id ?? "",
          purchaseQuoteId: quote?.quote.id ?? order?.order.purchaseQuoteId ?? "",
          date: today,
          expectedDate: "",
          // The supplier's pro forma number is typed in from their document.
          reference: "",
          requestMode: "full",
          requestValue: "",
          requestIncludesVat: false,
          showFullValue: true,
          amountsIncludeTax: source ? Boolean(source.amountsIncludeTax) : pricesIncludeVatByDefault(businessId, user.id, formDefaults),
          ...documentDiscountInputOf(source ?? undefined),
          ...(source ? documentSectionsInputOf(source) : { contentSections: [], termsSections: [] }),
          lines: sourceLines.length
            ? carryLineFields(businessId, user.id, "purchase_proforma_line", orderLinesFromQuote(sourceLines, currencyCode, minorUnit, defaultTax))
            : [{ itemId: "", description: "", quantity: "1", unitPrice: "0.00", discountType: "none", discountValue: "0", taxCodeId: defaultTax, projectId: "" }],
        }}
      />
    </div>
  );
}
