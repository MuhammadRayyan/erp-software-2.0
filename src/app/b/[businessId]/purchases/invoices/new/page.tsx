import { carryLineFields } from "@/modules/custom-fields/carry-custom-fields";
import { ATTACHMENT_ACCEPT } from "@/modules/attachments/document-attachment-service";
import { withMade } from "@/lib/way-back";
import { VatQuestion } from "@/modules/tax/vat-question";
import { defaultTaxCodeId } from "@/modules/tax/default-tax-code";
import { getTaxDefaults } from "@/modules/tax/tax-defaults-service";
import { PageHeader } from "@/components/page-header";
import { getTermsSectionOptions } from "@/modules/document-sections/terms-settings-service";
import { getPaymentTermRules } from "@/modules/payment-terms/payment-terms-service";
import { dueDateFor } from "@/modules/payment-terms/terms";
import { Breadcrumbs } from "@/components/breadcrumbs";
import { requireModule } from "@/core/permissions/require-module";
import { getPurchaseAccountOptions } from "@/modules/accounting/services/account-service";
import { getActiveTaxCodes } from "@/modules/accounting/services/tax-code-service";
import { listProjectOptions } from "@/modules/projects/project-service";
import { goodsReceiptBillInput } from "@/modules/purchase-invoices/bill-from-receipt";
import { PurchaseInvoiceForm } from "@/modules/purchase-invoices/purchase-invoice-form";
import { getPurchaseOrder, listPurchaseOrders, purchaseOrderBillInput } from "@/modules/purchase-orders/purchase-order-service";
import { purchaseProformaBillInput } from "@/modules/purchase-proformas/proforma-service";
import { OrderInvoicingError } from "@/modules/documents/engine/order-invoicing-math";
import type { OrderInvoiceChoice } from "@/modules/documents/engine/order-invoicing";
import { rateInputFrom, withLineAccount } from "@/modules/documents/engine/document-input-helpers";
import { listAllSuppliers } from "@/modules/suppliers/supplier-service";
import { listInventoryItemOptions } from "@/modules/inventory/inventory-item-service";
import { invoiceLinesFromOrder } from "@/modules/documents/engine/document-prefill";
import { getCurrencySettings } from "@/modules/currency/exchange-rate";

import { getFormDefaults } from "@/modules/form-defaults/form-defaults-service";
import { getBusinessDb } from "@/core/db/business";
import { defaultInvoiceLineAccountId } from "@/modules/documents/engine/document-action-helpers";
import { listCustomFieldDefinitions } from "@/modules/custom-fields/custom-field-service";
import { getBusinessTodayIso } from "@/core/format";
import { documentDiscountInputOf } from "@/modules/accounting/calculations/document-pricing";
import { documentSectionsInputOf } from "@/modules/document-sections/sections";
import { getDocumentFormExtras } from "@/modules/documents/document-form-extras";
import { getBillScan } from "@/modules/bill-scans/bill-scan-service";
import { buildBillPrefill } from "@/modules/bill-scans/bill-prefill";
import { BillScanPanel } from "@/modules/bill-scans/bill-scan-panel";
import { listUnitsOfMeasure } from "@/modules/units-of-measure/uom-service";

export default async function NewPurchaseInvoicePage({
  params,
  searchParams,
}: {
  params: Promise<{ businessId: string }>;
  searchParams: Promise<{ made?: string; supplierId?: string; orderId?: string; proformaId?: string; receiptId?: string; part?: string; value?: string; withVat?: string; projectId?: string; scanId?: string; fresh?: string }>;
}) {
  const { businessId } = await params;
  const query = withMade(await searchParams);
  const { user, access } = await requireModule(businessId, "purchases");
  const termsOptions = getTermsSectionOptions(businessId, user.id);
  const formDefaults = getFormDefaults(businessId, user.id, "purchase-invoice");

  const accounts = getPurchaseAccountOptions(businessId, user.id);
  const taxes = getActiveTaxCodes(businessId, user.id).filter(
    (code) => code.vatCategory && ["purchases", "both"].includes(code.direction),
  );
  // Orders a bill can be linked to: issued, or closed (billed above the order).
  const orders = listPurchaseOrders(businessId, user.id, { withInvoicing: false }).filter((order) => order.status === "issued" || order.status === "closed");
  const items = listInventoryItemOptions(businessId, user.id);
  const currencySettings = getCurrencySettings(businessId, user.id);
  const lineCustomFields = listCustomFieldDefinitions(businessId, user.id, "purchase_invoice_line").map(({ id, name, fieldType, selectOptions, isRequired }) => ({ id, name, fieldType, selectOptions, isRequired }));

  const sourceOrder = query.orderId ? getPurchaseOrder(businessId, user.id, query.orderId) : null;

  // From a goods receipt: what was received, at its order's prices.
  let receiptError = "";
  const fromReceipt = query.receiptId
    ? (() => {
        try {
          return goodsReceiptBillInput(businessId, user.id, query.receiptId!);
        } catch (error) {
          receiptError = error instanceof Error ? error.message : "The goods receipt could not be invoiced.";
          return null;
        }
      })()
    : null;

  // The part chosen in the order's or pro forma's dialog (what is left by default).
  const billChoice: OrderInvoiceChoice = {
    mode: query.part === "percentage" || query.part === "amount" ? query.part : "remaining",
    value: query.value ?? "",
    amountIncludesVat: query.withVat === "1",
  };
  // From a supplier pro forma ("Copy to purchase invoice"): the part chosen in its dialog, through its order when it has a live one.
  let proformaError = "";
  const fromProforma = query.proformaId
    ? (() => {
        try {
          return purchaseProformaBillInput(businessId, user.id, query.proformaId!, billChoice);
        } catch (error) {
          proformaError = error instanceof Error ? error.message : "The supplier pro forma could not be copied.";
          return null;
        }
      })()
    : null;

  const sourcePartyId = fromReceipt?.initial.supplierId ?? sourceOrder?.order.supplierId ?? fromProforma?.record.proforma.supplierId;
  const suppliers = listAllSuppliers(businessId, user.id);
  // Projects of the source document stay usable, also when cancelled since.
  const projects = listProjectOptions(businessId, user.id, [
    fromReceipt?.initial.projectId || sourceOrder?.order.projectId || fromProforma?.record.proforma.projectId || null,
    ...(fromReceipt?.lines ?? sourceOrder?.lines ?? fromProforma?.part.lines ?? []).map((line) => line.projectId || null),
  ]);
  const supplierId =
    sourcePartyId ??
    (suppliers.some((supplier) => supplier.isActive && supplier.id === query.supplierId) ? query.supplierId! : "");

  // The business's own (UAE) date, so a document started after 20:00 UTC is not dated yesterday.
  const today = getBusinessTodayIso();
  const selectedSupplier = suppliers.find((supplier) => supplier.id === supplierId);
  const paymentTerms = getPaymentTermRules(businessId, user.id, "purchases");
  const due = dueDateFor(today, selectedSupplier, paymentTerms);
  const taxDefaults = getTaxDefaults(businessId, user.id, "purchases", formDefaults.defaultTaxCodeId);
  const defaultTax = defaultTaxCodeId(taxDefaults, today, selectedSupplier);
  const defaultExpenseAccount = defaultInvoiceLineAccountId(getBusinessDb(businessId, user.id).sqlite, "purchases", formDefaults.defaultExpenseAccountId);

  // Upload bill: the uploaded bill fills the form and is shown beside it.
  const scan = query.scanId && /^[0-9a-f-]{36}$/i.test(query.scanId) ? getBillScan(businessId, user.id, query.scanId) : null;
  const scanUsable = Boolean(scan && !scan.purchaseInvoiceId && scan.extraction);
  const bill = scan && scanUsable
    ? buildBillPrefill(businessId, user.id, scan.extraction!, {
        today,
        baseCurrency: access.business.currency,
        activeCurrencies: currencySettings.currencies.filter((entry) => entry.is_active).map((entry) => ({ code: entry.code, minorUnit: entry.minor_unit })),
        suppliers: suppliers.filter((supplier) => supplier.isActive),
        taxes,
        items,
        units: listUnitsOfMeasure(businessId, user.id).filter((unit) => unit.isActive),
        defaultExpenseAccountId: defaultExpenseAccount,
        taxDefaults,
        paymentTerms,
      })
    : null;
  const billIsBase = bill?.currencyCode === access.business.currency;

  const projectId =
    sourceOrder?.order.projectId ??
    (projects.some((project) => project.id === query.projectId) ? query.projectId! : "");

  const documentCurrency =
    sourceOrder?.order.currencyCode ??
    suppliers.find((supplier) => supplier.id === supplierId)?.defaultCurrencyCode ??
    access.business.currency;

  const documentMinorUnit =
    currencySettings.currencies.find((currency) => currency.code === documentCurrency)?.minor_unit ?? 2;

  // From an order: the part chosen in its dialog (what is left by default). Once nothing is
  // left, the bill starts with an empty line for work above the order, not the whole order again.
  const orderBillable = sourceOrder && (sourceOrder.order.status === "issued" || sourceOrder.order.status === "closed");
  let orderPartError = "";
  const orderPart = orderBillable
    ? (() => {
        try {
          return purchaseOrderBillInput(businessId, user.id, sourceOrder.order.id, billChoice);
        } catch (error) {
          if (error instanceof OrderInvoicingError) orderPartError = error.message;
          return null;
        }
      })()
    : null;
  // In "remaining" mode the only refusal is that nothing is left on the order.
  const orderFullyBilled = Boolean(orderPartError) && billChoice.mode === "remaining";
  const blankLine = { itemId: "", description: "", quantity: "1", unitPrice: "0.00", expenseAccountId: defaultExpenseAccount, taxCodeId: defaultTax, projectId: "" };
  const sourceLines = sourceOrder?.lines ?? [];
  const lines = carryLineFields(businessId, user.id, "purchase_invoice_line", orderPart
    ? withLineAccount(orderPart.lines, "expenseAccountId", defaultExpenseAccount)
    : orderBillable
    ? [blankLine]
    : sourceLines.length
    ? invoiceLinesFromOrder(sourceLines, documentCurrency, documentMinorUnit, { field: "expenseAccountId", id: defaultExpenseAccount }, defaultTax)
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
      ]);

  return (
    <div className="page-container">
      <Breadcrumbs
        businessId={businessId}
        items={[
          { label: "Purchase invoices", href: `/b/${businessId}/purchases/invoices` },
          ...(sourceOrder
            ? [{ label: sourceOrder.order.orderNumber, href: `/b/${businessId}/purchases/orders/${sourceOrder.order.id}` }]
            : []),
          ...(fromReceipt ? [{ label: fromReceipt.number, href: `/b/${businessId}/purchases/goods-receipts/${query.receiptId}` }] : []),
          { label: "New purchase invoice" },
        ]}
      />
      <PageHeader title="New purchase invoice" />
      <VatQuestion businessId={businessId} userId={user.id} />
      {(proformaError || fromProforma?.notice) && <p className="mb-4 text-sm text-warning">{proformaError || fromProforma?.notice}</p>}
      {(receiptError || fromReceipt?.notice) && <p className="mb-4 text-sm text-warning">{receiptError || fromReceipt?.notice}</p>}
      {orderPartError && <p className="mb-4 text-sm text-warning">{sourceOrder?.order.orderNumber}: {orderFullyBilled ? "fully invoiced, so this invoice is above the order." : orderPartError}</p>}
      {scan && !scanUsable && (
        <p className="mb-5 text-sm text-muted-foreground">
          {scan.purchaseInvoiceId ? "This uploaded bill is already saved as a purchase invoice." : "This uploaded bill couldn't be read."}
        </p>
      )}
      {(() => {
        const form = (
      <PurchaseInvoiceForm
        formExtras={getDocumentFormExtras(businessId, user.id, "purchase-invoice", null, [
          fromReceipt ? { documentType: "goods-receipt", documentId: query.receiptId } : sourceOrder ? { documentType: "purchase-order", documentId: sourceOrder.order.id } : { documentType: "purchase-proforma", documentId: fromProforma?.record.proforma.id },
        ])} termsOptions={termsOptions}
        key={query.fresh ?? (scan ? scan.id : "new")}
        businessId={businessId}
        suppliers={suppliers.map(({ id, name, isActive, defaultCurrencyCode, paymentTermsDays, paymentTermsId, countryCode, trn }) => ({ id, name, isActive, defaultCurrencyCode, paymentTermsDays, paymentTermsId, countryCode, trn }))}
        taxDefaults={taxDefaults}
        paymentTerms={paymentTerms}
        expenseAccounts={accounts}
        taxCodes={taxes.map(({ id, name, rateBasisPoints, vatCategory }) => ({
          id,
          name,
          rateBasisPoints,
          vatCategory: vatCategory!,
        }))}
        orders={orders.map((order) => ({ id: order.id, orderNumber: order.order_number, supplierId: order.supplier_id }))}
        projects={projects}
        items={items.map(({ id, sku, name, description, purchasePriceMinor, purchaseAccountId }) => ({
          id,
          sku,
          name,
          description,
          purchasePriceMinor,
          purchaseAccountId,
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
          ...rateInputFrom(getBusinessDb(businessId, user.id).sqlite, sourceOrder?.order, documentCurrency, access.business.currency),
          supplierId,
          projectId,
          supplierInvoiceNumber: "",
          invoiceDate: today,
          taxDate: "",
          dueDate: due,
          // The order is the link (its number is not copied into the reference).
          reference: "",
          purchaseOrderId: sourceOrder?.order.id ?? "",
          amountsIncludeTax: sourceOrder ? Boolean(sourceOrder.order.amountsIncludeTax) : Boolean(formDefaults.amountsIncludeTax),
          ...(orderPart
            ? { documentDiscountType: orderPart.documentDiscountType, documentDiscountValue: orderPart.documentDiscountValue }
            : documentDiscountInputOf(orderBillable ? undefined : sourceOrder?.order)),
          ...documentSectionsInputOf(sourceOrder?.order),
          lines,
          ...(fromProforma
            ? {
                supplierId: fromProforma.record.proforma.supplierId,
                projectId: fromProforma.record.proforma.projectId ?? "",
                ...rateInputFrom(getBusinessDb(businessId, user.id).sqlite, fromProforma.record.proforma, fromProforma.record.proforma.currencyCode, access.business.currency),
                reference: "",
                purchaseOrderId: fromProforma.orderId ?? "",
                amountsIncludeTax: fromProforma.amountsIncludeTax,
                documentDiscountType: fromProforma.part.documentDiscountType,
                documentDiscountValue: fromProforma.part.documentDiscountValue,
                ...documentSectionsInputOf(fromProforma.record.proforma),
                lines: carryLineFields(businessId, user.id, "purchase_invoice_line", withLineAccount(fromProforma.part.lines, "expenseAccountId", defaultExpenseAccount)),
                purchaseProformaId: fromProforma.record.proforma.id,
              }
            : {}),
          ...(fromReceipt
            ? {
                ...fromReceipt.initial,
                lines: fromReceipt.lines.length
                  ? withLineAccount(fromReceipt.lines, "expenseAccountId", defaultExpenseAccount).map((line) => ({ ...line, taxCodeId: line.taxCodeId || defaultTax }))
                  : [blankLine],
              }
            : {}),
          ...(bill && scan
            ? {
                supplierId: bill.supplierId,
                supplierInvoiceNumber: bill.supplierInvoiceNumber,
                invoiceDate: bill.invoiceDate,
                taxDate: "",
                dueDate: bill.dueDate,
                currencyCode: bill.currencyCode,
                exchangeRateToBase: billIsBase ? "1" : "",
                exchangeRateDate: billIsBase ? bill.invoiceDate : "",
                exchangeRateSource: (billIsBase ? "Base" : "") as never,
                reference: bill.reference,
                purchaseOrderId: bill.purchaseOrderId,
                amountsIncludeTax: bill.amountsIncludeTax,
                documentDiscountType: bill.documentDiscountType,
                documentDiscountValue: bill.documentDiscountValue,
                lines: bill.lines,
                ...(bill.termsSections.length ? { termsSections: bill.termsSections, terms: "" } : {}),
                billScanId: scan.id,
              }
            : {}),
        }}
        lineCustomFields={lineCustomFields}
        attachAccept={access.features["purchases.attachments"] ? ATTACHMENT_ACCEPT : undefined}
      />
        );
        return bill && scan ? (
          <>
            <BillScanPanel
          businessId={businessId}
          scanId={scan.id}
          fileName={scan.originalName}
          mimeType={scan.mimeType}
          warnings={bill.warnings}
          dueDatePrinted={bill.dueDatePrinted}
          printed={bill.printed}
          calculated={bill.calculated}
          supplierToCreate={bill.supplierToCreate}
          paymentTerms={paymentTerms}
          otherFields={scan.extraction!.otherFields}
          supplierCustomFields={listCustomFieldDefinitions(businessId, user.id, "supplier").map(({ id, name, fieldType, selectOptions, isRequired }) => ({ id, name, fieldType, selectOptions, isRequired }))}
        />
            {form}
          </>
        ) : form;
      })()}
    </div>
  );
}
