import { purchaseDocumentName } from "@/modules/documents/engine/purchase-document-name";
import { EditLockNotice } from "@/components/documents/held-fields";
import { getPaymentTermRules } from "@/modules/payment-terms/payment-terms-service";
import { TOLD_NOTHING } from "@/modules/documents/engine/job-documents";
import { recordVersion } from "@/modules/shared/record-version";
import { formattedDescription } from "@/modules/documents/line-description";
import { PageHeader } from "@/components/page-header";
import { getTermsSectionOptions } from "@/modules/document-sections/terms-settings-service";
import { notFound } from "next/navigation";
import { requireModule } from "@/core/permissions/require-module";
import { quantityMicrosToInput } from "@/modules/accounting/calculations/money";
import { getPurchaseAccountOptions } from "@/modules/accounting/services/account-service";
import { getActiveTaxCodes } from "@/modules/accounting/services/tax-code-service";
import { listProjectOptions } from "@/modules/projects/project-service";
import { PurchaseInvoiceForm } from "@/modules/purchase-invoices/purchase-invoice-form";
import { getPurchaseInvoice } from "@/modules/purchase-invoices/purchase-invoice-service";
import { listPurchaseOrders } from "@/modules/purchase-orders/purchase-order-service";
import { listAllSuppliers } from "@/modules/suppliers/supplier-service";
import { listInventoryItemOptions } from "@/modules/inventory/inventory-item-service";
import { minorToCurrencyInput } from "@/modules/currency/conversion";
import { getCurrencySettings } from "@/modules/currency/exchange-rate";
import Link from "@/components/ui/link";
import { Button } from "@/components/ui/button";
import { Breadcrumbs } from "@/components/breadcrumbs";
import { listCustomFieldDefinitions } from "@/modules/custom-fields/custom-field-service";
import { documentDiscountInputOf } from "@/modules/accounting/calculations/document-pricing";
import { documentSectionsInputOf } from "@/modules/document-sections/sections";
import { linePartInput } from "@/modules/documents/line-part";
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
        <Button asChild><Link href={`/b/${businessId}/purchases/invoices/${invoiceId}`}>Return to purchase invoice</Link></Button>
      </div>
    );
  }
  // What it uses is shown by name, also when it was made inactive since.
  const suppliers = listAllSuppliers(businessId, user.id);
  const accounts = getPurchaseAccountOptions(businessId, user.id, record.lines.map((line) => line.expenseAccountId));
  const taxes = getActiveTaxCodes(businessId, user.id, record.lines.map((line) => line.taxCodeId)).filter((code) => code.vatCategory && ["purchases", "both"].includes(code.direction));
  // Orders it can be linked to: issued or closed ones, and the one it is already linked to.
  const orders = listPurchaseOrders(businessId, user.id, { withInvoicing: false }).filter((order) => order.status === "issued" || order.status === "closed" || order.id === record.invoice.purchaseOrderId);
  const projects = listProjectOptions(businessId, user.id, [record.invoice.projectId, ...record.lines.map((line) => line.projectId)]);
  const items = listInventoryItemOptions(businessId, user.id, record.lines.map((line) => line.itemId));
  const currencySettings = getCurrencySettings(businessId, user.id);
  const minorUnit = currencySettings.currencies.find((currency) => currency.code === record.invoice.currencyCode)?.minor_unit ?? 2;
  const lineCustomFields = listCustomFieldDefinitions(businessId, user.id, "purchase_invoice_line").map(({ id, name, fieldType, selectOptions, isRequired }) => ({ id, name, fieldType, selectOptions, isRequired }));
  return (
    <div className="page-container">
      <Breadcrumbs
        businessId={businessId}
        items={[
          { label: "Purchase invoices", href: `/b/${businessId}/purchases/invoices` },
          { label: purchaseDocumentName(record.invoice), href: `/b/${businessId}/purchases/invoices/${invoiceId}` },
          { label: "Edit" },
        ]}
      />
      <PageHeader title="Edit purchase invoice" />
      <EditLockNotice lock={record.editLock} />
      <PurchaseInvoiceForm held={record.editLock?.held}
        formExtras={getDocumentFormExtras(businessId, user.id, "purchase-invoice", invoiceId)} termsOptions={termsOptions}
        businessId={businessId}
        invoiceId={invoiceId}
        documentStatus={record.invoice.documentStatus}
        lineCustomFields={lineCustomFields}
        suppliers={suppliers.map(({ id, name, isActive, defaultCurrencyCode, paymentTermsDays, paymentTermsId }) => ({ id, name, isActive, defaultCurrencyCode, paymentTermsDays, paymentTermsId }))}
        paymentTerms={getPaymentTermRules(businessId, user.id, "purchases")}
        expenseAccounts={accounts}
        taxCodes={taxes.map(({ id, name, rateBasisPoints, vatCategory }) => ({ id, name, rateBasisPoints, vatCategory: vatCategory! }))}
        orders={orders.map((order) => ({ id: order.id, orderNumber: order.order_number, supplierId: order.supplier_id }))}
        projects={projects}
        items={items.map(({ id, sku, name, description, purchasePriceMinor, purchaseAccountId }) => ({ id, sku, name, description, purchasePriceMinor, purchaseAccountId }))}
        currency={access.business.currency}
        currencies={currencySettings.currencies.filter((currency) => currency.is_active || currency.code === record.invoice.currencyCode).map((currency) => ({ code: currency.code, name: currency.name, minorUnit: currency.minor_unit }))}
        rates={currencySettings.rates.map((rate) => ({ id: rate.id, currencyCode: rate.currency_code, rateDate: rate.rate_date, rateToBase: rate.rate_to_base, source: rate.source, sourceReference: rate.source_reference }))}
        initial={{
          version: recordVersion(businessId, user.id, "purchase_invoices", invoiceId), known: TOLD_NOTHING,
          // Preview totals with the VAT method the posted document was calculated with (D3).
          ...({ calculationVersion: record.invoice.documentStatus === "posted" ? record.invoice.calculationVersion : 2 } as object),
          currencyCode: record.invoice.currencyCode,
          exchangeRateToBase: record.invoice.exchangeRateToBase,
          exchangeRateDate: record.invoice.exchangeRateDate,
          exchangeRateSource: record.invoice.exchangeRateSource as "Base" | "Manual" | "CBUAE" | "Typed",
          supplierId: record.invoice.supplierId,
          projectId: record.invoice.projectId ?? "",
          supplierInvoiceNumber: record.invoice.supplierInvoiceNumber,
          invoiceDate: record.invoice.supplierInvoiceDate ?? record.invoice.invoiceDate,
          // The VAT date follows the invoice date (as on sales invoices); a bill
          // saved earlier with its own VAT date keeps it.
          taxDate: !record.invoice.supplierInvoiceDate && record.invoice.taxDate && record.invoice.taxDate !== record.invoice.invoiceDate ? record.invoice.taxDate : "",
          dueDate: record.invoice.dueDate,
          reference: record.invoice.reference ?? "",
          amountsIncludeTax: record.invoice.amountsIncludeTax,
          ...documentDiscountInputOf(record.invoice),
          ...documentSectionsInputOf(record.invoice),
          purchaseOrderId: record.invoice.purchaseOrderId ?? "",
          lines: record.lines.map((line: any) => ({
            itemId: line.itemId ?? "",
            description: line.description,
            ...formattedDescription(line),
            ...linePartInput(line, minorUnit),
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
