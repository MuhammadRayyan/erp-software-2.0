import { recordVersion } from "@/modules/shared/record-version";
import { formattedDescription } from "@/modules/documents/line-description";
import { PageHeader } from "@/components/page-header";
import { getTermsSectionOptions } from "@/modules/document-sections/terms-settings-service";
import Link from "@/components/ui/link";
import { notFound } from "next/navigation";
import { Button } from "@/components/ui/button";
import { requireModule } from "@/core/permissions/require-module";
import { quantityMicrosToInput } from "@/modules/accounting/calculations/money";
import { getActiveTaxCodes } from "@/modules/accounting/services/tax-code-service";
import { salesTaxCodesForEdit } from "@/modules/tax/uae-vat-config";
import { listCustomers } from "@/modules/customers/customer-service";
import { listInventoryItemOptions } from "@/modules/inventory/inventory-item-service";
import { listProjectOptions } from "@/modules/projects/project-service";
import { SalesOrderForm } from "@/modules/sales-orders/sales-order-form";
import { getSalesOrder } from "@/modules/sales-orders/sales-order-service";
import { listSalesQuotes } from "@/modules/sales-quotes/quote-service";
import { minorToCurrencyInput } from "@/modules/currency/conversion";
import { getCurrencySettings } from "@/modules/currency/exchange-rate";
import { quoteUses } from "@/modules/documents/engine/made-from-quote";
import { Breadcrumbs } from "@/components/breadcrumbs";
import { listCustomFieldDefinitions } from "@/modules/custom-fields/custom-field-service";
import { documentDiscountInputOf } from "@/modules/accounting/calculations/document-pricing";
import { documentSectionsInputOf } from "@/modules/document-sections/sections";
import { getDocumentFormExtras } from "@/modules/documents/document-form-extras";

export default async function EditOrderPage({ params }: { params: Promise<{ businessId: string; orderId: string }> }) {
  const { businessId, orderId } = await params;
  const { user, access } = await requireModule(businessId, "sales");
  const termsOptions = getTermsSectionOptions(businessId, user.id);
  const record = getSalesOrder(businessId, user.id, orderId);
  if (!record) notFound();
  // A completed order stays editable (extra work reopens it); only cancelled and superseded ones are fixed.
  if (["cancelled", "superseded"].includes(record.order.documentStatus)) {
    return (
      <div className="page-container">
        <PageHeader title={record.order.documentStatus === "superseded" ? "Replaced order" : "Cancelled order"} description={record.order.documentStatus === "superseded" ? "This order was replaced by a newer revision." : "Reopen this order to change it."} />
        <Button asChild><Link href={`/b/${businessId}/sales/orders/${orderId}`}>Return to order</Link></Button>
      </div>
    );
  }
  const customers = listCustomers(businessId, user.id, true);
  const taxCodes = salesTaxCodesForEdit(getActiveTaxCodes(businessId, user.id), record.lines.map((line) => line.taxCodeId));
  const projects = listProjectOptions(businessId, user.id, [record.order.projectId ?? null, ...record.lines.map((line) => line.projectId ?? null)]);
  const items = listInventoryItemOptions(businessId, user.id);
  const usesOf = quoteUses(businessId, user.id, "sales");
  const quotes = listSalesQuotes(businessId, user.id, { onlyLatest: true });
  const currencySettings = getCurrencySettings(businessId, user.id);
  const lineCustomFields = listCustomFieldDefinitions(businessId, user.id, "sales_order_line").map(
    ({ id, name, fieldType, selectOptions, isRequired }) => ({ id, name, fieldType, selectOptions, isRequired }),
  );
  const documentMinorUnit = currencySettings.currencies.find((entry) => entry.code === record.order.currencyCode)?.minor_unit ?? 2;

  return <div className="page-container">
    <Breadcrumbs
      businessId={businessId}
      items={[
        { label: "Sales orders", href: `/b/${businessId}/sales/orders` },
        { label: record.order.orderNumber, href: `/b/${businessId}/sales/orders/${orderId}` },
        { label: "Edit" },
      ]}
    />
    <PageHeader title="Edit sales order" />
    <SalesOrderForm
        formExtras={getDocumentFormExtras(businessId, user.id, "sales-order", orderId)} termsOptions={termsOptions}
      businessId={businessId}
      orderId={orderId}
      status={record.order.documentStatus}
      customers={customers.map(({ id, name, isActive, defaultCurrencyCode }) => ({ id, name, isActive, defaultCurrencyCode }))}
      taxCodes={taxCodes.map(({ id, name, rateBasisPoints, vatCategory }) => ({ id, name, rateBasisPoints, vatCategory }))}
      projects={projects.map((project) => ({ id: project.id, code: project.code, name: project.name, customerId: project.customer_id }))}
      items={items.map(({ id, sku, name, salesPriceMinor }) => ({ id, sku, name, salesPriceMinor }))}
      quotes={quotes.filter((q) => q.documentStatus === "sent" || q.documentStatus === "accepted" || q.id === record.order.salesQuoteId).map((q) => ({ id: q.id, quoteNumber: q.quote_number, customerId: q.customer_id, date: q.date, ...usesOf(q.id) }))}
      currency={access.business.currency}
      lineCustomFields={lineCustomFields}
      currencies={currencySettings.currencies.filter((entry) => entry.is_active || entry.code === record.order.currencyCode).map((entry) => ({ code: entry.code, name: entry.name, minorUnit: entry.minor_unit }))}
      rates={currencySettings.rates.map((entry) => ({ id: entry.id, currencyCode: entry.currency_code, rateDate: entry.rate_date, rateToBase: entry.rate_to_base, source: entry.source, sourceReference: entry.source_reference }))}
      initial={{
        version: recordVersion(businessId, user.id, "sales_orders", orderId),
        currencyCode: record.order.currencyCode,
        exchangeRateToBase: record.order.exchangeRateToBase,
        exchangeRateDate: record.order.exchangeRateDate,
        exchangeRateSource: record.order.exchangeRateSource as "Base" | "Manual" | "CBUAE",
        customerId: record.order.customerId,
        projectId: record.order.projectId ?? "",
        salesQuoteId: record.order.salesQuoteId ?? "",
        date: record.order.orderDate,
        expectedDate: record.order.deliveryDate ?? "",
        reference: record.order.reference ?? "",
        amountsIncludeTax: record.order.amountsIncludeTax,
        ...documentDiscountInputOf(record.order),
        ...documentSectionsInputOf(record.order),
        lines: record.lines.map((line: any) => ({
          itemId: line.itemId ?? "",
          description: line.description,
          ...formattedDescription(line),
          quantity: quantityMicrosToInput(line.quantityMicros),
          unitPrice: minorToCurrencyInput(line.unitPriceMinor, documentMinorUnit),
          discountType: line.discountType ?? "none",
          discountValue: line.discountValue ?? "0",
          taxCodeId: line.taxCodeId,
          projectId: line.projectId ?? "",
          customFields: line.customFields ?? {},
        })),
      }}
    />
  </div>;
}
