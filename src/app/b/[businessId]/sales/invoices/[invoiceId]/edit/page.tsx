import { getTermsSectionOptions } from "@/modules/document-sections/terms-settings-service";
import { listPaymentBankAccounts } from "@/modules/banking/bank-account-service";
import Link from "@/components/ui/link";
import { notFound } from "next/navigation";
import { Button } from "@/components/ui/button";
import { requireModule } from "@/core/permissions/require-module";
import { quantityMicrosToInput } from "@/modules/accounting/calculations/money";
import { getSalesAccountOptions } from "@/modules/accounting/services/account-service";
import { getActiveTaxCodes } from "@/modules/accounting/services/tax-code-service";
import { listCustomers } from "@/modules/customers/customer-service";
import { getCustomFieldValuesForEntities, listCustomFieldDefinitions } from "@/modules/custom-fields/custom-field-service";
import { listInventoryItemOptions } from "@/modules/inventory/inventory-item-service";
import { listProjectOptions } from "@/modules/projects/project-service";
import { InvoiceForm } from "@/modules/sales-invoices/invoice-form";
import { getInvoice } from "@/modules/sales-invoices/invoice-service";
import { listSalesQuotes } from "@/modules/sales-quotes/quote-service";
import { listSalesOrders } from "@/modules/sales-orders/sales-order-service";
import { minorToCurrencyInput } from "@/modules/currency/conversion";
import { getCurrencySettings } from "@/modules/currency/exchange-rate";
import { Breadcrumbs } from "@/components/breadcrumbs";
import { documentDiscountInputOf } from "@/modules/accounting/calculations/document-pricing";
import { documentSectionsInputOf } from "@/modules/document-sections/sections";

export default async function EditInvoicePage({ params }: { params: Promise<{ businessId: string; invoiceId: string }> }) {
  const { businessId, invoiceId } = await params;
  const { user, access } = await requireModule(businessId, "sales");
  const termsOptions = getTermsSectionOptions(businessId, user.id);
  const record = getInvoice(businessId, user.id, invoiceId);
  if (!record) notFound();
  if (record.invoice.documentStatus === "void") {
    return <div className="page-container"><h1 className="page-title">Void invoice</h1><p className="page-description">Void invoices are retained for history and cannot be edited.</p><Button asChild className="mt-5"><Link href={`/b/${businessId}/sales/invoices/${invoiceId}`}>Return to invoice</Link></Button></div>;
  }
  if (record.invoice.documentStatus === "pending_approval") {
    return <div className="page-container"><h1 className="page-title">Pending approval</h1><p className="page-description">This Sales Invoice is awaiting approval. Withdraw or reject it to draft before editing.</p><Button asChild className="mt-5"><Link href={`/b/${businessId}/sales/invoices/${invoiceId}`}>Return to invoice</Link></Button></div>;
  }
  if (record.deliveryNotes.length > 0) {
    return <div className="page-container"><h1 className="page-title">Locked invoice</h1><p className="page-description">A Sales Invoice cannot be edited after a Delivery Note has been created from it.</p><Button asChild className="mt-5"><Link href={`/b/${businessId}/sales/invoices/${invoiceId}`}>Return to invoice</Link></Button></div>;
  }
  const customers = listCustomers(businessId, user.id);
  const salesAccounts = getSalesAccountOptions(businessId, user.id);
  const taxCodes = getActiveTaxCodes(businessId, user.id).filter((code) => code.vatCategory && ["sales", "both"].includes(code.direction));
  const projects = listProjectOptions(businessId, user.id);
  const items = listInventoryItemOptions(businessId, user.id);
  const quotes = listSalesQuotes(businessId, user.id, { onlyLatest: true });
  const orders = listSalesOrders(businessId, user.id, { onlyLatest: true });
  const currencySettings = getCurrencySettings(businessId, user.id);
  const paymentBankAccounts = listPaymentBankAccounts(businessId, user.id);
  const documentMinorUnit = currencySettings.currencies.find((entry) => entry.code === record.invoice.currencyCode)?.minor_unit ?? 2;
  const customFields = listCustomFieldDefinitions(businessId, user.id, "sales_invoice").map(({ id, name, fieldType, selectOptions, isRequired }) => ({ id, name, fieldType, selectOptions, isRequired }));
  const lineCustomFields = listCustomFieldDefinitions(businessId, user.id, "sales_invoice_line").map(({ id, name, fieldType, selectOptions, isRequired }) => ({ id, name, fieldType, selectOptions, isRequired }));
  const customFieldValues = customFields.length
    ? getCustomFieldValuesForEntities(businessId, user.id, "sales_invoice", [invoiceId]).get(invoiceId) ?? {}
    : {};
  return <div className="page-container">
    <Breadcrumbs
      businessId={businessId}
      items={[
        { label: "Sales Invoices", href: `/b/${businessId}/sales/invoices` },
        { label: record.invoice.invoiceNumber, href: `/b/${businessId}/sales/invoices/${invoiceId}` },
        { label: "Edit" },
      ]}
    />
    <div className="mb-7"><h1 className="page-title">Edit Sales Invoice</h1></div>
    <InvoiceForm termsOptions={termsOptions}
      businessId={businessId}
      invoiceId={invoiceId}
      documentStatus={record.invoice.documentStatus}
      customFields={customFields}
      customFieldValues={customFieldValues}
      lineCustomFields={lineCustomFields}
      bankAccounts={paymentBankAccounts}
      customers={customers as any}
      salesAccounts={salesAccounts.map(({ id, name }) => ({ id, name }))}
      taxCodes={taxCodes.map(({ id, name, rateBasisPoints, vatCategory }) => ({ id, name, rateBasisPoints, vatCategory }))}
      projects={projects.map((project) => ({ id: project.id, code: project.code, name: project.name, customerId: project.customer_id }))}
      items={items.map(({ id, sku, name, salesPriceMinor, salesAccountId }) => ({ id, sku, name, salesPriceMinor, salesAccountId }))}
      orders={orders.map((o) => ({ id: o.id, orderNumber: o.order_number, customerId: o.customer_id, date: o.date }))}
      quotes={quotes.map((q) => ({ id: q.id, quoteNumber: q.quote_number, customerId: q.customer_id, date: q.date }))}
      currency={access.business.currency}
      currencies={currencySettings.currencies.filter((entry) => entry.is_active || entry.code === record.invoice.currencyCode).map((entry) => ({ code: entry.code, name: entry.name, minorUnit: entry.minor_unit }))}
      rates={currencySettings.rates.map((entry) => ({ id: entry.id, currencyCode: entry.currency_code, rateDate: entry.rate_date, rateToBase: entry.rate_to_base, source: entry.source, sourceReference: entry.source_reference }))}
      initial={{
        // Preview totals with the VAT method the posted document was calculated with (D3).
        ...({ calculationVersion: record.invoice.documentStatus === "posted" ? record.invoice.calculationVersion : 2 } as object),
        currencyCode: record.invoice.currencyCode,
        exchangeRateToBase: record.invoice.exchangeRateToBase,
        exchangeRateDate: record.invoice.exchangeRateDate,
        exchangeRateSource: record.invoice.exchangeRateSource as "Base" | "Manual" | "CBUAE",
        customerId: record.invoice.customerId,
        projectId: record.invoice.projectId ?? "",
        invoiceDate: record.invoice.invoiceDate,
        taxDate: record.invoice.taxDate,
        supplyEmirate: record.invoice.supplyEmirate ?? "",
        paymentMeansCode: (record.invoice.paymentMeansCode ?? "") as any,
        paymentBankAccountId: record.invoice.paymentBankAccountId ?? "",
        dueDate: record.invoice.dueDate,
        reference: record.invoice.reference ?? "",
        amountsIncludeTax: record.invoice.amountsIncludeTax,
        ...documentDiscountInputOf(record.invoice),
        ...documentSectionsInputOf(record.invoice),
        salesOrderId: record.invoice.salesOrderId ?? "",
        quoteId: (record.invoice as any).quoteId ?? "",
        lines: record.lines.map((line: any) => ({
          itemId: line.itemId ?? "",
          description: line.description,
          quantity: quantityMicrosToInput(line.quantityMicros),
          unitPrice: minorToCurrencyInput(line.unitPriceMinor, documentMinorUnit),
          discountType: line.discountType ?? "none",
          discountValue: line.discountValue ?? "0",
          salesAccountId: line.salesAccountId,
          taxCodeId: line.taxCodeId,
          projectId: line.projectId ?? "",
          customFields: line.customFields ?? {},
        })),
      }}
    />
  </div>;
}
