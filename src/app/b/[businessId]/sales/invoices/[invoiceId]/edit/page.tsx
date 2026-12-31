import { shownNumber } from "@/lib/document-name";
import { EditLockNotice } from "@/components/documents/held-fields";
import { getPaymentTermRules } from "@/modules/payment-terms/payment-terms-service";
import { TOLD_NOTHING } from "@/modules/documents/engine/job-documents";
import { recordVersion } from "@/modules/shared/record-version";
import { formattedDescription } from "@/modules/documents/line-description";
import { PageHeader } from "@/components/page-header";
import { getTermsSectionOptions } from "@/modules/document-sections/terms-settings-service";

import Link from "@/components/ui/link";
import { notFound } from "next/navigation";
import { Button } from "@/components/ui/button";
import { getBusinessDb } from "@/core/db/business";
import { requireModule } from "@/core/permissions/require-module";
import { quantityMicrosToInput } from "@/modules/accounting/calculations/money";
import { defaultInvoiceLineAccountId } from "@/modules/documents/engine/document-action-helpers";
import { getFormDefaults } from "@/modules/form-defaults/form-defaults-service";
import { getSalesAccountOptions } from "@/modules/accounting/services/account-service";
import { getActiveTaxCodes } from "@/modules/accounting/services/tax-code-service";
import { differingSupplyEmirate } from "@/modules/tax/tax-entry-service";
import { salesTaxCodesForEdit } from "@/modules/tax/uae-vat-config";
import { listCustomers } from "@/modules/customers/customer-service";
import { getCustomFieldValuesForEntities, listCustomFieldDefinitions } from "@/modules/custom-fields/custom-field-service";
import { listInventoryItemOptions } from "@/modules/inventory/inventory-item-service";
import { listProjectOptions } from "@/modules/projects/project-service";
import { InvoiceForm } from "@/modules/sales-invoices/invoice-form";
import { eInvoiceHintsActive, eInvoiceSourceLock } from "@/modules/einvoicing/einvoice-service";
import { getInvoice } from "@/modules/sales-invoices/invoice-service";
import { listSalesQuotes } from "@/modules/sales-quotes/quote-service";
import { listSalesOrders } from "@/modules/sales-orders/sales-order-service";
import { minorToCurrencyInput } from "@/modules/currency/conversion";
import { getCurrencySettings } from "@/modules/currency/exchange-rate";
import { Breadcrumbs } from "@/components/breadcrumbs";
import { documentDiscountInputOf } from "@/modules/accounting/calculations/document-pricing";
import { documentSectionsInputOf } from "@/modules/document-sections/sections";
import { linePartInput } from "@/modules/documents/line-part";

export default async function EditInvoicePage({ params }: { params: Promise<{ businessId: string; invoiceId: string }> }) {
  const { businessId, invoiceId } = await params;
  const { user, access } = await requireModule(businessId, "sales");
  const termsOptions = getTermsSectionOptions(businessId, user.id);
  const record = getInvoice(businessId, user.id, invoiceId);
  if (!record) notFound();
  if (record.invoice.documentStatus === "void") {
    return <div className="page-container"><PageHeader title="Cancelled invoice" description="Cancelled invoices are retained for history and cannot be edited." /><Button asChild><Link href={`/b/${businessId}/sales/invoices/${invoiceId}`}>Return to invoice</Link></Button></div>;
  }
  if (record.invoice.documentStatus === "pending_approval") {
    return <div className="page-container"><PageHeader title="Pending approval" description="This sales invoice is awaiting approval. Withdraw or reject it to draft before editing." /><Button asChild><Link href={`/b/${businessId}/sales/invoices/${invoiceId}`}>Return to invoice</Link></Button></div>;
  }
  const eInvoiceLock = eInvoiceSourceLock(businessId, user.id, "sales_invoice", invoiceId);
  if (eInvoiceLock) {
    return <div className="page-container"><PageHeader title="Locked invoice" description={eInvoiceLock} /><Button asChild><Link href={`/b/${businessId}/sales/invoices/${invoiceId}`}>Return to invoice</Link></Button></div>;
  }
  // What it uses is shown by name, also when it was made inactive since.
  const customers = listCustomers(businessId, user.id, true);
  const salesAccounts = getSalesAccountOptions(businessId, user.id, record.lines.map((line) => line.salesAccountId));
  const taxCodeIds = record.lines.map((line) => line.taxCodeId);
  const taxCodes = salesTaxCodesForEdit(getActiveTaxCodes(businessId, user.id, taxCodeIds), taxCodeIds);
  const projects = listProjectOptions(businessId, user.id, [record.invoice.projectId, ...record.lines.map((line) => line.projectId)]);
  const items = listInventoryItemOptions(businessId, user.id, record.lines.map((line) => line.itemId));
  const quotes = listSalesQuotes(businessId, user.id, { onlyLatest: true });
  const orders = listSalesOrders(businessId, user.id, { onlyLatest: true, withInvoicing: false });
  const currencySettings = getCurrencySettings(businessId, user.id);
  const documentMinorUnit = currencySettings.currencies.find((entry) => entry.code === record.invoice.currencyCode)?.minor_unit ?? 2;
  const otherEmirate = differingSupplyEmirate(getBusinessDb(businessId, user.id).sqlite, "sales_invoice", record.invoice, record.lines.map((line) => taxCodes.find((code) => code.id === line.taxCodeId)));
  const customFields = listCustomFieldDefinitions(businessId, user.id, "sales_invoice").map(({ id, name, fieldType, selectOptions, isRequired }) => ({ id, name, fieldType, selectOptions, isRequired }));
  const lineCustomFields = listCustomFieldDefinitions(businessId, user.id, "sales_invoice_line").map(({ id, name, fieldType, selectOptions, isRequired }) => ({ id, name, fieldType, selectOptions, isRequired }));
  const customFieldValues = customFields.length
    ? getCustomFieldValuesForEntities(businessId, user.id, "sales_invoice", [invoiceId]).get(invoiceId) ?? {}
    : {};
  return <div className="page-container">
    <Breadcrumbs
      businessId={businessId}
      items={[
        { label: "Sales invoices", href: `/b/${businessId}/sales/invoices` },
        { label: shownNumber(record.invoice.invoiceNumber), href: `/b/${businessId}/sales/invoices/${invoiceId}` },
        { label: "Edit" },
      ]}
    />
    <PageHeader title="Edit sales invoice" />
    <EditLockNotice lock={record.editLock} />
    <InvoiceForm held={record.editLock?.held} termsOptions={termsOptions}
      eInvoicingActive={eInvoiceHintsActive(businessId, user.id)}
      businessId={businessId}
      invoiceId={invoiceId}
      documentStatus={record.invoice.documentStatus}
      showSupplyEmirate={Boolean(otherEmirate)}
      customFields={customFields}
      customFieldValues={customFieldValues}
      lineCustomFields={lineCustomFields}
      customers={customers as any}
      paymentTerms={getPaymentTermRules(businessId, user.id, "sales")}
      salesAccounts={salesAccounts.map(({ id, name }) => ({ id, name }))}
      defaultSalesAccountId={defaultInvoiceLineAccountId(getBusinessDb(businessId, user.id).sqlite, "sales", getFormDefaults(businessId, user.id, "sales-invoice").defaultSalesAccountId)}
      taxCodes={taxCodes.map(({ id, name, rateBasisPoints, vatCategory }) => ({ id, name, rateBasisPoints, vatCategory }))}
      projects={projects}
      items={items.map(({ id, sku, name, description, salesPriceMinor, salesAccountId }) => ({ id, sku, name, description, salesPriceMinor, salesAccountId }))}
      orders={orders
        .filter((o) => o.documentStatus === "active" || o.documentStatus === "completed" || o.id === record.invoice.salesOrderId)
        .map((o) => ({ id: o.id, orderNumber: o.order_number, customerId: o.customer_id, date: o.date, customerReference: o.reference ?? "", currencyCode: o.currency_code }))}
      quotes={quotes
        .filter((q) => !["cancelled", "rejected"].includes(q.documentStatus) || q.id === record.invoice.quoteId)
        .map((q) => ({ id: q.id, quoteNumber: q.quote_number, customerId: q.customer_id, date: q.date }))}
      currency={access.business.currency}
      currencies={currencySettings.currencies.filter((entry) => entry.is_active || entry.code === record.invoice.currencyCode).map((entry) => ({ code: entry.code, name: entry.name, minorUnit: entry.minor_unit }))}
      rates={currencySettings.rates.map((entry) => ({ id: entry.id, currencyCode: entry.currency_code, rateDate: entry.rate_date, rateToBase: entry.rate_to_base, source: entry.source, sourceReference: entry.source_reference }))}
      initial={{
        version: recordVersion(businessId, user.id, "sales_invoices", invoiceId), known: TOLD_NOTHING,
        // Preview totals with the VAT method the posted document was calculated with (D3).
        ...({ calculationVersion: record.invoice.documentStatus === "posted" ? record.invoice.calculationVersion : 2 } as object),
        currencyCode: record.invoice.currencyCode,
        exchangeRateToBase: record.invoice.exchangeRateToBase,
        exchangeRateDate: record.invoice.exchangeRateDate,
        exchangeRateSource: record.invoice.exchangeRateSource as "Base" | "Manual" | "CBUAE" | "Typed",
        customerId: record.invoice.customerId,
        projectId: record.invoice.projectId ?? "",
        invoiceDate: record.invoice.invoiceDate,
        // The VAT date follows the invoice date, unless the invoice was saved with its own.
        taxDate: record.invoice.taxDate && record.invoice.taxDate !== record.invoice.invoiceDate ? record.invoice.taxDate : "",
        supplyEmirate: otherEmirate ?? (record.invoice.supplyEmirate as typeof otherEmirate) ?? "",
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
          ...formattedDescription(line),
          ...linePartInput(line, documentMinorUnit),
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
