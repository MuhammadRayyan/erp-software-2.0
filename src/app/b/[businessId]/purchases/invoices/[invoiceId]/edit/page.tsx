import { PageHeader } from "@/components/page-header";
import { getTermsSectionOptions } from "@/modules/document-sections/terms-settings-service";
import { notFound } from "next/navigation";
import { requireModule } from "@/core/permissions/require-module";
import { quantityMicrosToInput } from "@/modules/accounting/calculations/money";
import { getExpenseAccountOptions } from "@/modules/accounting/services/account-service";
import { getActiveTaxCodes } from "@/modules/accounting/services/tax-code-service";
import { listProjectOptions } from "@/modules/projects/project-service";
import { PurchaseInvoiceForm } from "@/modules/purchase-invoices/purchase-invoice-form";
import { getPurchaseInvoice } from "@/modules/purchase-invoices/purchase-invoice-service";
import { listPurchaseOrders } from "@/modules/purchase-orders/purchase-order-service";
import { listActiveSuppliers } from "@/modules/suppliers/supplier-service";
import { listInventoryItemOptions } from "@/modules/inventory/inventory-item-service";
import { minorToCurrencyInput } from "@/modules/currency/conversion";
import { getCurrencySettings } from "@/modules/currency/exchange-rate";
import Link from "@/components/ui/link";
import { Button } from "@/components/ui/button";
import { Breadcrumbs } from "@/components/breadcrumbs";
import { listCustomFieldDefinitions } from "@/modules/custom-fields/custom-field-service";
import { documentDiscountInputOf } from "@/modules/accounting/calculations/document-pricing";
import { documentSectionsInputOf } from "@/modules/document-sections/sections";
import { getDocumentFormExtras } from "@/modules/documents/document-form-extras";

export default async function EditPurchaseInvoicePage({ params }: { params: Promise<{ businessId: string; invoiceId: string }> }) {
  const { businessId, invoiceId } = await params;
  const { user, access } = await requireModule(businessId, "purchases");
  const termsOptions = getTermsSectionOptions(businessId, user.id);
  const record = getPurchaseInvoice(businessId, user.id, invoiceId);
  if (!record || record.invoice.documentStatus === "void") notFound();
  if (record.invoice.documentStatus === "pending_approval") {
    return (
      <div className="page-container">
        <PageHeader title="Pending approval" description="This purchase invoice is awaiting approval. Withdraw or reject it to draft before editing." />
        <Button asChild><Link href={`/b/${businessId}/purchases/invoices/${invoiceId}`}>Return to bill</Link></Button>
      </div>
    );
  }
  if (record.goodsReceipts && record.goodsReceipts.length > 0) {
    return (
      <div className="page-container">
        <PageHeader title="Locked bill" description="A purchase invoice cannot be edited after a goods receipt has been created from it." />
        <Button asChild><Link href={`/b/${businessId}/purchases/invoices/${invoiceId}`}>Return to bill</Link></Button>
      </div>
    );
  }
  if (record.invoice.documentStatus === "posted" && record.balanceMinor !== record.invoice.totalMinor) {
    return (
      <div className="page-container">
        <PageHeader title="Locked bill" description="A purchase invoice cannot be edited after payments have been allocated to it." />
        <Button asChild><Link href={`/b/${businessId}/purchases/invoices/${invoiceId}`}>Return to bill</Link></Button>
      </div>
    );
  }
  const suppliers = listActiveSuppliers(businessId, user.id);
  const accounts = getExpenseAccountOptions(businessId, user.id);
  const taxes = getActiveTaxCodes(businessId, user.id).filter((code) => code.vatCategory && ["purchases", "both"].includes(code.direction));
  const orders = listPurchaseOrders(businessId, user.id).filter((order) => order.status !== "cancelled");
  const projects = listProjectOptions(businessId, user.id);
  const items = listInventoryItemOptions(businessId, user.id);
  const currencySettings = getCurrencySettings(businessId, user.id);
  const minorUnit = currencySettings.currencies.find((currency) => currency.code === record.invoice.currencyCode)?.minor_unit ?? 2;
  const lineCustomFields = listCustomFieldDefinitions(businessId, user.id, "purchase_invoice_line").map(({ id, name, fieldType, selectOptions, isRequired }) => ({ id, name, fieldType, selectOptions, isRequired }));
  return (
    <div className="page-container">
      <Breadcrumbs
        businessId={businessId}
        items={[
          { label: "Purchase invoices", href: `/b/${businessId}/purchases/invoices` },
          { label: record.invoice.internalNumber, href: `/b/${businessId}/purchases/invoices/${invoiceId}` },
          { label: "Edit" },
        ]}
      />
      <PageHeader title="Edit purchase invoice" />
      <PurchaseInvoiceForm
        formExtras={getDocumentFormExtras(businessId, user.id, "purchase-invoice", invoiceId)} termsOptions={termsOptions}
        businessId={businessId}
        invoiceId={invoiceId}
        documentStatus={record.invoice.documentStatus}
        lineCustomFields={lineCustomFields}
        suppliers={suppliers.map(({ id, name, defaultCurrencyCode, paymentTermsDays }) => ({ id, name, defaultCurrencyCode, paymentTermsDays }))}
        expenseAccounts={accounts.map(({ id, name }) => ({ id, name }))}
        taxCodes={taxes.map(({ id, name, rateBasisPoints, vatCategory }) => ({ id, name, rateBasisPoints, vatCategory: vatCategory! }))}
        orders={orders.map((order) => ({ id: order.id, orderNumber: order.order_number, supplierId: order.supplier_id }))}
        projects={projects}
        items={items.map(({ id, sku, name, purchasePriceMinor, inventoryAssetAccountId }) => ({ id, sku, name, purchasePriceMinor, inventoryAssetAccountId }))}
        currency={access.business.currency}
        currencies={currencySettings.currencies.filter((currency) => currency.is_active || currency.code === record.invoice.currencyCode).map((currency) => ({ code: currency.code, name: currency.name, minorUnit: currency.minor_unit }))}
        rates={currencySettings.rates.map((rate) => ({ id: rate.id, currencyCode: rate.currency_code, rateDate: rate.rate_date, rateToBase: rate.rate_to_base, source: rate.source, sourceReference: rate.source_reference }))}
        initial={{
          // Preview totals with the VAT method the posted document was calculated with (D3).
          ...({ calculationVersion: record.invoice.documentStatus === "posted" ? record.invoice.calculationVersion : 2 } as object),
          currencyCode: record.invoice.currencyCode,
          exchangeRateToBase: record.invoice.exchangeRateToBase,
          exchangeRateDate: record.invoice.exchangeRateDate,
          exchangeRateSource: record.invoice.exchangeRateSource as "Base" | "Manual" | "CBUAE",
          supplierId: record.invoice.supplierId,
          projectId: record.invoice.projectId ?? "",
          supplierInvoiceNumber: record.invoice.supplierInvoiceNumber,
          invoiceDate: record.invoice.invoiceDate,
          // The VAT date follows the invoice date (as on sales invoices); a bill
          // saved earlier with its own VAT date keeps it.
          taxDate: record.invoice.taxDate && record.invoice.taxDate !== record.invoice.invoiceDate ? record.invoice.taxDate : "",
          dueDate: record.invoice.dueDate,
          reference: record.invoice.reference ?? "",
          amountsIncludeTax: record.invoice.amountsIncludeTax,
          ...documentDiscountInputOf(record.invoice),
          ...documentSectionsInputOf(record.invoice),
          purchaseOrderId: record.invoice.purchaseOrderId ?? "",
          lines: record.lines.map((line: any) => ({
            itemId: line.itemId ?? "",
            description: line.description,
            quantity: quantityMicrosToInput(line.quantityMicros),
            unitPrice: minorToCurrencyInput(line.unitPriceMinor, minorUnit),
            discountType: line.discountType ?? "none",
            discountValue: line.discountValue ?? "0",
            expenseAccountId: line.expenseAccountId,
            taxCodeId: line.taxCodeId,
            projectId: line.projectId ?? "",
            customFields: line.customFields ?? {},
            unitId: line.unitId ?? "",
          })),
        }}
      />
    </div>
  );
}
