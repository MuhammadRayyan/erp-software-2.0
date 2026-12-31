import { supplierPaperName } from "@/modules/documents/record-names";
import { recordVersion } from "@/modules/shared/record-version";
import { formattedDescription } from "@/modules/documents/line-description";
import { PageHeader } from "@/components/page-header";
import { getTermsSectionOptions } from "@/modules/document-sections/terms-settings-service";
import { notFound } from "next/navigation";
import { requireModule } from "@/core/permissions/require-module";
import { quantityMicrosToInput } from "@/modules/accounting/calculations/money";
import { getActiveTaxCodes } from "@/modules/accounting/services/tax-code-service";
import { PurchaseOrderForm } from "@/modules/purchase-orders/purchase-order-form";
import { getPurchaseOrder } from "@/modules/purchase-orders/purchase-order-service";
import { listPurchaseQuotes } from "@/modules/purchase-quotes/purchase-quote-service";
import { listAllSuppliers } from "@/modules/suppliers/supplier-service";
import { listProjectOptions } from "@/modules/projects/project-service";
import { listInventoryItemOptions } from "@/modules/inventory/inventory-item-service";
import { minorToCurrencyInput } from "@/modules/currency/conversion";
import { getCurrencySettings } from "@/modules/currency/exchange-rate";
import Link from "@/components/ui/link";
import { Button } from "@/components/ui/button";
import { quoteUses } from "@/modules/documents/engine/made-from-quote";
import { Breadcrumbs } from "@/components/breadcrumbs";
import { listCustomFieldDefinitions } from "@/modules/custom-fields/custom-field-service";
import { documentDiscountInputOf } from "@/modules/accounting/calculations/document-pricing";
import { documentSectionsInputOf } from "@/modules/document-sections/sections";
import { getDocumentFormExtras } from "@/modules/documents/document-form-extras";

export default async function EditPurchaseOrderPage({ params }: { params: Promise<{ businessId: string; orderId: string }> }) {
  const { businessId, orderId } = await params;
  const { user, access } = await requireModule(businessId, "purchases");
  const termsOptions = getTermsSectionOptions(businessId, user.id);
  const record = getPurchaseOrder(businessId, user.id, orderId);
  if (!record) notFound();
  if (record.order.status === "pending_approval") {
    return (
      <div className="page-container">
        <PageHeader title="Pending approval" description="This purchase order is awaiting approval. Withdraw or reject it to draft before editing." />
        <Button asChild><Link href={`/b/${businessId}/purchases/orders/${orderId}`}>Return to order</Link></Button>
      </div>
    );
  }
  // A closed order stays editable (more items reopen it); only cancelled and superseded ones are fixed.
  if (["cancelled", "superseded"].includes(record.order.status)) {
    return (
      <div className="page-container">
        <PageHeader title={record.order.status === "superseded" ? "Replaced order" : "Cancelled order"} description={record.order.status === "superseded" ? "This order was replaced by a newer revision." : "Reopen this order to change it."} />
        <Button asChild><Link href={`/b/${businessId}/purchases/orders/${orderId}`}>Return to order</Link></Button>
      </div>
    );
  }
  const suppliers = listAllSuppliers(businessId, user.id);
  const taxes = getActiveTaxCodes(businessId, user.id).filter((tax) => ["purchases", "both"].includes(tax.direction) && tax.vatCategory);
  const projects = listProjectOptions(businessId, user.id, [record.order.projectId ?? null, ...record.lines.map((line) => line.projectId ?? null)]);
  const items = listInventoryItemOptions(businessId, user.id);
  // Quotes it can be linked to: sent or accepted ones, and the one it is already linked to.
  const usesOf = quoteUses(businessId, user.id, "purchases");
  const quotes = listPurchaseQuotes(businessId, user.id, { onlyLatest: true }).filter((quote) => quote.documentStatus === "sent" || quote.documentStatus === "accepted" || quote.id === record.order.purchaseQuoteId);
  const currencySettings = getCurrencySettings(businessId, user.id);
  const lineCustomFields = listCustomFieldDefinitions(businessId, user.id, "purchase_order_line").map(
    ({ id, name, fieldType, selectOptions, isRequired }) => ({ id, name, fieldType, selectOptions, isRequired }),
  );
  const minorUnit = currencySettings.currencies.find((currency) => currency.code === record.order.currencyCode)?.minor_unit ?? 2;
  return (
    <div className="page-container">
      <Breadcrumbs
        businessId={businessId}
        items={[
          { label: "Purchase orders", href: `/b/${businessId}/purchases/orders` },
          { label: record.order.orderNumber, href: `/b/${businessId}/purchases/orders/${orderId}` },
          { label: "Edit" },
        ]}
      />
      <PageHeader title="Edit purchase order" />
      <PurchaseOrderForm
        formExtras={getDocumentFormExtras(businessId, user.id, "purchase-order", orderId)} termsOptions={termsOptions}
        businessId={businessId}
        orderId={orderId}
        status={record.order.status}
        state={record.state}
        suppliers={suppliers.map(({ id, name, isActive, defaultCurrencyCode }) => ({ id, name, isActive, defaultCurrencyCode }))}
        taxCodes={taxes.map(({ id, name, rateBasisPoints, vatCategory }) => ({ id, name, rateBasisPoints, vatCategory }))}
        projects={projects}
        items={items.map(({ id, sku, name, description, purchasePriceMinor, purchaseAccountId }) => ({ id, sku, name, description, purchasePriceMinor, purchaseAccountId }))}
        quotes={quotes.map((q) => ({ id: q.id, quoteNumber: supplierPaperName({ reference: q.reference, number: q.quote_number }), supplierId: q.supplier_id, date: q.date, ...usesOf(q.id) }))}
        currency={access.business.currency}
        lineCustomFields={lineCustomFields}
        currencies={currencySettings.currencies.filter((currency) => currency.is_active || currency.code === record.order.currencyCode).map((currency) => ({ code: currency.code, name: currency.name, minorUnit: currency.minor_unit }))}
        rates={currencySettings.rates.map((rate) => ({ id: rate.id, currencyCode: rate.currency_code, rateDate: rate.rate_date, rateToBase: rate.rate_to_base, source: rate.source, sourceReference: rate.source_reference }))}
        initial={{
          version: recordVersion(businessId, user.id, "purchase_orders", orderId),
          currencyCode: record.order.currencyCode,
          exchangeRateToBase: record.order.exchangeRateToBase,
          exchangeRateDate: record.order.exchangeRateDate,
          exchangeRateSource: record.order.exchangeRateSource as "Base" | "Manual" | "CBUAE" | "Typed",
          supplierId: record.order.supplierId,
          projectId: record.order.projectId ?? "",
          purchaseQuoteId: record.order.purchaseQuoteId ?? "",
          date: record.order.date,
          expectedDate: record.order.expectedDate ?? "",
          reference: record.order.reference ?? "",
          amountsIncludeTax: record.order.amountsIncludeTax,
          ...documentDiscountInputOf(record.order),
          ...documentSectionsInputOf(record.order),
          lines: record.lines.map((line: any) => ({
            itemId: line.itemId ?? "",
            description: line.description,
            ...formattedDescription(line),
            quantity: quantityMicrosToInput(line.quantityMicros),
            unitPrice: minorToCurrencyInput(line.unitPriceMinor, minorUnit),
            discountType: line.discountType ?? "none",
            discountValue: line.discountValue ?? "0",
            taxCodeId: line.taxCodeId,
            projectId: line.projectId ?? "",
            customFields: line.customFields ?? {},
          })),
        }}
      />
    </div>
  );
}
