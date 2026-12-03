import { Breadcrumbs } from "@/components/breadcrumbs";
import { NoticeToast } from "@/components/notice-toast";
import { requireModule } from "@/core/permissions/require-module";
import { quantityMicrosToInput } from "@/modules/accounting/calculations/money";
import { getExpenseAccountOptions } from "@/modules/accounting/services/account-service";
import { getAccountingSettings } from "@/modules/accounting/services/accounting-settings-service";
import { getActiveTaxCodes } from "@/modules/accounting/services/tax-code-service";
import { listProjectOptions } from "@/modules/projects/project-service";
import { PurchaseInvoiceForm } from "@/modules/purchase-invoices/purchase-invoice-form";
import { getPurchaseOrder, listPurchaseOrders } from "@/modules/purchase-orders/purchase-order-service";
import { getPurchaseQuote } from "@/modules/purchase-quotes/purchase-quote-service";
import { listActiveSuppliers } from "@/modules/suppliers/supplier-service";
import { listInventoryItemOptions } from "@/modules/inventory/inventory-item-service";
import { minorToCurrencyInput } from "@/modules/currency/conversion";
import { getCurrencySettings } from "@/modules/currency/exchange-rate";
import { getAllSuppliersUnallocatedPrepayments } from "@/modules/supplier-payments/supplier-payment-service";
import { getFormDefaults } from "@/modules/form-defaults/form-defaults-service";
import { listCustomFieldDefinitions } from "@/modules/custom-fields/custom-field-service";
import { getBusinessTodayIso } from "@/core/format";

export default async function NewPurchaseInvoicePage({
  params,
  searchParams,
}: {
  params: Promise<{ businessId: string }>;
  searchParams: Promise<{ supplierId?: string; orderId?: string; quoteId?: string; projectId?: string; notice?: string; fresh?: string }>;
}) {
  const { businessId } = await params;
  const query = await searchParams;
  const { user, access } = await requireModule(businessId, "purchases");
  const formDefaults = getFormDefaults(businessId, user.id, "purchase-invoice");

  const suppliers = listActiveSuppliers(businessId, user.id);
  const accounts = getExpenseAccountOptions(businessId, user.id);
  const taxes = getActiveTaxCodes(businessId, user.id).filter(
    (code) => code.vatCategory && ["purchases", "both"].includes(code.direction),
  );
  const settings = getAccountingSettings(businessId, user.id);
  const orders = listPurchaseOrders(businessId, user.id).filter((order) => order.status !== "cancelled");
  const projects = listProjectOptions(businessId, user.id);
  const items = listInventoryItemOptions(businessId, user.id);
  const currencySettings = getCurrencySettings(businessId, user.id);
  const availableSupplierPrepayments = getAllSuppliersUnallocatedPrepayments(businessId, user.id);
  const lineCustomFields = listCustomFieldDefinitions(businessId, user.id, "purchase_invoice_line").map(({ id, name, fieldType, selectOptions, isRequired }) => ({ id, name, fieldType, selectOptions, isRequired }));

  const sourceOrder = query.orderId ? getPurchaseOrder(businessId, user.id, query.orderId) : null;
  const sourceQuote = query.quoteId ? getPurchaseQuote(businessId, user.id, query.quoteId) : null;

  const supplierId =
    sourceOrder?.order.supplierId ??
    sourceQuote?.quote.supplierId ??
    (suppliers.some((supplier) => supplier.id === query.supplierId) ? query.supplierId! : "");

  // The business's own (UAE) date, so a document started after 20:00 UTC is not dated yesterday.
  const today = new Date(`${getBusinessTodayIso()}T00:00:00Z`);
  const selectedSupplier = suppliers.find((supplier) => supplier.id === supplierId);
  const rawSuppTerms = selectedSupplier?.paymentTermsDays ?? (selectedSupplier as any)?.payment_terms_days;
  const rawDefTerms = formDefaults.defaultPaymentTermsDays;
  const termDays = (rawSuppTerms !== null && rawSuppTerms !== undefined)
    ? Number(rawSuppTerms)
    : (rawDefTerms !== null && rawDefTerms !== undefined)
      ? Number(rawDefTerms)
      : 30;
  const due = new Date(today);
  due.setUTCDate(due.getUTCDate() + termDays);
  const iso = (date: Date) => date.toISOString().slice(0, 10);
  const defaultTax =
    (formDefaults.defaultTaxCodeId ? taxes.find((t) => t.id === formDefaults.defaultTaxCodeId)?.id : undefined) ??
    taxes.find((tax) => tax.vatCategory === "standard" && tax.rateBasisPoints === 500)?.id ??
    taxes[0]?.id ??
    "";
  const defaultExpenseAccount =
    (formDefaults.defaultExpenseAccountId ? accounts.find((a) => a.id === formDefaults.defaultExpenseAccountId)?.id : undefined) ??
    settings.defaultPurchaseExpenseAccountId;

  const projectId =
    sourceOrder?.order.projectId ??
    sourceQuote?.quote.projectId ??
    (projects.some((project) => project.id === query.projectId) ? query.projectId! : "");

  const documentCurrency =
    sourceOrder?.order.currencyCode ??
    sourceQuote?.quote.currencyCode ??
    suppliers.find((supplier) => supplier.id === supplierId)?.defaultCurrencyCode ??
    access.business.currency;

  const documentMinorUnit =
    currencySettings.currencies.find((currency) => currency.code === documentCurrency)?.minor_unit ?? 2;

  const sourceLines = sourceOrder?.lines ?? sourceQuote?.lines ?? [];
  const lines = sourceLines.length
    ? sourceLines.map((line) => ({
        itemId: line.itemId ?? "",
        description: line.description,
        quantity: quantityMicrosToInput(line.quantityMicros),
        unitPrice: minorToCurrencyInput(line.unitPriceMinor, documentMinorUnit),
        expenseAccountId: settings.defaultPurchaseExpenseAccountId,
        taxCodeId: line.taxCodeId,
        projectId: line.projectId ?? "",
      }))
    : [
        {
          itemId: "",
          description: "",
          quantity: "1",
          unitPrice: "0.00",
          expenseAccountId: defaultExpenseAccount,
          taxCodeId: defaultTax,
          projectId: "",
        },
      ];

  return (
    <div className="page-container">
      <Breadcrumbs
        businessId={businessId}
        items={[
          { label: "Purchase Invoices", href: `/b/${businessId}/purchases/invoices` },
          ...(sourceOrder
            ? [{ label: sourceOrder.order.orderNumber, href: `/b/${businessId}/purchases/orders/${sourceOrder.order.id}` }]
            : sourceQuote
            ? [{ label: sourceQuote.quote.quoteNumber, href: `/b/${businessId}/purchases/quotes/${sourceQuote.quote.id}` }]
            : []),
          { label: "New Purchase Invoice" },
        ]}
      />
      <div className="mb-7">
        <NoticeToast key={query.fresh ?? query.notice} message={query.notice} />
        <h1 className="page-title">New Purchase Invoice</h1>
      </div>
      <PurchaseInvoiceForm
        key={query.fresh ?? "new"}
        businessId={businessId}
        isPrefilled={Boolean(query.quoteId || query.orderId || query.supplierId || query.projectId)}
        suppliers={suppliers.map(({ id, name, defaultCurrencyCode, paymentTermsDays }) => ({ id, name, defaultCurrencyCode, paymentTermsDays }))}
        expenseAccounts={accounts.map(({ id, name }) => ({ id, name }))}
        taxCodes={taxes.map(({ id, name, rateBasisPoints, vatCategory }) => ({
          id,
          name,
          rateBasisPoints,
          vatCategory: vatCategory!,
        }))}
        orders={orders.map((order) => ({ id: order.id, orderNumber: order.order_number, supplierId: order.supplier_id }))}
        projects={projects}
        items={items.map(({ id, sku, name, purchasePriceMinor, inventoryAssetAccountId }) => ({
          id,
          sku,
          name,
          purchasePriceMinor,
          inventoryAssetAccountId,
        }))}
        currency={access.business.currency}
        currencies={currencySettings.currencies
          .filter((currency) => currency.is_active)
          .map((currency) => ({ code: currency.code, name: currency.name, minorUnit: currency.minor_unit }))}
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
            sourceOrder?.order.exchangeRateToBase ??
            sourceQuote?.quote.exchangeRateToBase ??
            (documentCurrency === access.business.currency ? "1" : ""),
          exchangeRateDate:
            sourceOrder?.order.exchangeRateDate ??
            sourceQuote?.quote.exchangeRateDate ??
            (documentCurrency === access.business.currency ? iso(today) : ""),
          exchangeRateSource:
            ((sourceOrder?.order.exchangeRateSource ?? sourceQuote?.quote.exchangeRateSource) as any) ??
            (documentCurrency === access.business.currency ? "Base" : ""),
          supplierId,
          projectId,
          supplierInvoiceNumber: "",
          invoiceDate: iso(today),
          taxDate: iso(today),
          dueDate: iso(due),
          reference:
            sourceOrder?.order.orderNumber ??
            (sourceQuote?.quote.reference || sourceQuote?.quote.quoteNumber) ??
            "",
          purchaseOrderId: sourceOrder?.order.id ?? "",
          amountsIncludeTax: sourceOrder
            ? Boolean(sourceOrder.order.amountsIncludeTax)
            : sourceQuote
              ? Boolean(sourceQuote.quote.amountsIncludeTax)
              : Boolean(formDefaults.amountsIncludeTax),
          notes: sourceOrder?.order.notes ?? sourceQuote?.quote.notes ?? formDefaults.defaultNotes ?? "",
          terms: sourceOrder?.order.terms ?? sourceQuote?.quote.terms ?? formDefaults.defaultTerms ?? "",
          applyAvailablePrepayment: Boolean(
            supplierId && (availableSupplierPrepayments[supplierId]?.length ?? 0) > 0
          ),
          applyPrepaymentPaymentId: "",
          applyPrepaymentAmount: "",
          lines,
        }}
        availableSupplierPrepayments={availableSupplierPrepayments}
        lineCustomFields={lineCustomFields}
      />
    </div>
  );
}
