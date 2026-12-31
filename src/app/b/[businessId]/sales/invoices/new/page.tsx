import { startCurrency } from "@/modules/currency/rates";
import { nameDraft } from "@/lib/document-name";
import { pricesIncludeVatByDefault } from "@/modules/tax/tax-settings-service";
import { SetupMissing } from "@/components/documents/setup-missing";


import { carriedHeaderFields } from "@/modules/custom-fields/carry-custom-fields";
import { VatQuestion } from "@/modules/tax/vat-question";
import { defaultTaxCodeId } from "@/modules/tax/default-tax-code";
import { getTaxDefaults } from "@/modules/tax/tax-defaults-service";
import { withMade } from "@/lib/way-back";
import { PageHeader } from "@/components/page-header";
import { getPaymentTermRules } from "@/modules/payment-terms/payment-terms-service";
import { dueDateFor } from "@/modules/payment-terms/terms";
import { requireModule } from "@/core/permissions/require-module";
import { getSalesAccountOptions } from "@/modules/accounting/services/account-service";
import { getActiveTaxCodes } from "@/modules/accounting/services/tax-code-service";
import { taxCodeUsableFor } from "@/modules/tax/uae-vat-config";
import { listCustomers } from "@/modules/customers/customer-service";
import { listCustomFieldDefinitions } from "@/modules/custom-fields/custom-field-service";
import { listProjectOptions } from "@/modules/projects/project-service";
import { rateInputFrom } from "@/modules/documents/engine/document-input-helpers";
import { listSalesQuotes } from "@/modules/sales-quotes/quote-service";
import { listSalesOrders } from "@/modules/sales-orders/sales-order-service";
import { advanceInvoiceStart } from "@/modules/sales-invoices/advance-invoice-start";
import { salesInvoiceStart } from "@/modules/sales-invoices/invoice-start";
import { deliveryNoteInvoiceStart } from "@/modules/sales-invoices/invoice-from-delivery-note";
import { ALREADY_MADE, AlreadyMade } from "@/components/documents/already-made";
import { InvoiceForm } from "@/modules/sales-invoices/invoice-form";
import { eInvoiceHintsActive } from "@/modules/einvoicing/einvoice-service";
import { listInventoryItemOptions } from "@/modules/inventory/inventory-item-service";
import { getCurrencySettings } from "@/modules/currency/exchange-rate";

import { Breadcrumbs } from "@/components/breadcrumbs";
import { getFormDefaults } from "@/modules/form-defaults/form-defaults-service";
import { getBusinessDb } from "@/core/db/business";
import { defaultInvoiceLineAccountId } from "@/modules/documents/engine/document-action-helpers";

import { getBusinessTodayIso } from "@/core/format";
import { defaultTermsSections } from "@/modules/document-sections/terms-options";
import { getTermsSectionOptions } from "@/modules/document-sections/terms-settings-service";
import { documentDiscountInputOf } from "@/modules/accounting/calculations/document-pricing";

export default async function NewInvoicePage({
  params,
  searchParams,
}: {
  params: Promise<{ businessId: string }>;
  searchParams: Promise<{ customerId?: string; made?: string; projectId?: string; quoteId?: string; orderId?: string; proformaId?: string; deliveryId?: string; /** Money that came before its invoice. */ receiptId?: string; fresh?: string }>;
}) {
  const { businessId } = await params;
  const query = withMade(await searchParams);
  const { user, access } = await requireModule(businessId, "sales");
  const termsOptions = getTermsSectionOptions(businessId, user.id);

  // From an order, a quote or a pro forma: filled in with what is left of it. A delivery note brings its own.
  const advance = query.receiptId ? advanceInvoiceStart(businessId, user.id, query.receiptId) : null;
  const { orderId, quoteId, proformaId } = advance?.ids ?? query;
  const start = advance ? advance.start : query.deliveryId ? null : salesInvoiceStart(businessId, user.id, { orderId, quoteId, proformaId });
  const quotes = listSalesQuotes(businessId, user.id, { onlyLatest: true });
  const orders = listSalesOrders(businessId, user.id, { onlyLatest: true, withInvoicing: false });

  const salesAccounts = getSalesAccountOptions(businessId, user.id);
  const taxCodes = getActiveTaxCodes(businessId, user.id).filter(
    (code) => code.vatCategory && taxCodeUsableFor(code, "sales"),
  );
  const items = listInventoryItemOptions(businessId, user.id);
  const customFields = listCustomFieldDefinitions(businessId, user.id, "sales_invoice").map(
    ({ id, name, fieldType, selectOptions, isRequired }) => ({
      id,
      name,
      fieldType,
      selectOptions,
      isRequired,
    }),
  );
  const lineCustomFields = listCustomFieldDefinitions(businessId, user.id, "sales_invoice_line").map(
    ({ id, name, fieldType, selectOptions, isRequired }) => ({
      id,
      name,
      fieldType,
      selectOptions,
      isRequired,
    }),
  );
  const currencySettings = getCurrencySettings(businessId, user.id);

  // The business's own (UAE) date, so a document started after 20:00 UTC is not dated yesterday.
  const today = getBusinessTodayIso();
  const formDefaults = getFormDefaults(businessId, user.id, "sales-invoice");
  // None when every sales tax code is inactive: the page then says so.
  const taxDefaults = getTaxDefaults(businessId, user.id, "sales", formDefaults.defaultTaxCodeId);
  const defaultTax = defaultTaxCodeId(taxDefaults, today);

  // From a delivery note: what was delivered, at its order's prices.
  let deliveryError = "";
  const fromDelivery = query.deliveryId
    ? (() => {
        try {
          return deliveryNoteInvoiceStart(businessId, user.id, query.deliveryId!);
        } catch (error) {
          deliveryError = error instanceof Error ? nameDraft(error.message).text : "The delivery note could not be invoiced.";
          return null;
        }
      })()
    : null;

  const customers = listCustomers(businessId, user.id, true);
  // Projects of the source document stay usable, also when cancelled since.
  const projects = listProjectOptions(businessId, user.id, [
    fromDelivery?.initial.projectId || start?.initial.projectId || null,
    ...(fromDelivery?.lines ?? start?.initial.lines ?? []).map((line) => line.projectId || null),
  ]);

  const selectedProject = projects.find((project) => project.id === (start ? start.initial.projectId : query.projectId));

  const selectedCustomerId =
    fromDelivery?.initial.customerId ??
    start?.initial.customerId ??
    advance?.customerId ??
    selectedProject?.customerId ??
    (customers.some((customer) => customer.isActive && customer.id === query.customerId) ? query.customerId! : "");

  // Money that came in dollars stays in dollars, also while other currencies are off.
  const documentCurrency = advance?.currencyCode ?? startCurrency(currencySettings.currencies, customers.find((customer) => customer.id === selectedCustomerId)?.defaultCurrencyCode, access.business.currency);
  const selectedCustomer = customers.find((customer) => customer.id === selectedCustomerId);
  const paymentTerms = getPaymentTermRules(businessId, user.id, "sales");
  const due = dueDateFor(today, selectedCustomer, paymentTerms);
  const defaultSalesAccount = defaultInvoiceLineAccountId(getBusinessDb(businessId, user.id).sqlite, "sales", formDefaults.defaultSalesAccountId);

  const blankLine = { itemId: "", description: "", quantity: "1", unitPrice: "0.00", discountType: "none" as const, discountValue: "0", salesAccountId: defaultSalesAccount, taxCodeId: defaultTax, projectId: "" };
  const customFieldValues = carriedHeaderFields(businessId, user.id, "sales-invoice", [
    query.deliveryId ? { documentType: "delivery-note", documentId: query.deliveryId } : start?.customFieldsFrom ?? { documentType: "sales-quote", documentId: undefined },
  ]);

  const ready = salesAccounts.length && taxCodes.length;

  return (
    <div className="page-container">
      <Breadcrumbs
        businessId={businessId}
        items={[
          { label: "Sales invoices", href: `/b/${businessId}/sales/invoices` },
          ...(fromDelivery ? [{ label: fromDelivery.number, href: `/b/${businessId}/sales/delivery-notes/${query.deliveryId}` }] : []),
          ...(start ? [{ label: start.crumb.label, href: `/b/${businessId}${start.crumb.path}` }] : []),
          { label: "New invoice" },
        ]}
      />
      <PageHeader title="New sales invoice" />
      <VatQuestion businessId={businessId} userId={user.id} />
      {start && <AlreadyMade documents={start.made} rest={start.madeFrom === "quote" ? ALREADY_MADE.fromQuote : ALREADY_MADE.fromProforma} className="mb-4 text-sm text-warning" />}
      {start?.notice && <p className="mb-4 text-sm text-warning">{start.notice}</p>}
      {(deliveryError || fromDelivery?.notice) && <p className="mb-4 text-sm text-warning">{deliveryError || fromDelivery?.notice}</p>}
      {ready ? (
        <InvoiceForm termsOptions={termsOptions}
          eInvoicingActive={eInvoiceHintsActive(businessId, user.id)}
          key={[query.fresh, orderId, quoteId, proformaId, query.deliveryId, query.receiptId].join("|")}
          partOf={start?.partOf}
          businessId={businessId}
          customers={customers as any}
          taxDefaults={taxDefaults}
          paymentTerms={paymentTerms}
          salesAccounts={salesAccounts.map(({ id, name }) => ({ id, name }))}
          defaultSalesAccountId={defaultSalesAccount}
          taxCodes={taxCodes.map(({ id, name, rateBasisPoints, vatCategory }) => ({ id, name, rateBasisPoints, vatCategory }))}
          projects={projects}
          items={items.map(({ id, sku, name, description, salesPriceMinor, salesAccountId }) => ({
            id,
            sku,
            name,
            description,
            salesPriceMinor,
            salesAccountId,
          }))}
          orders={orders
            .filter((o) => o.documentStatus === "active" || o.documentStatus === "completed" || o.id === start?.initial.salesOrderId)
            .map((o) => ({ id: o.id, orderNumber: o.order_number, customerId: o.customer_id, date: o.date, customerReference: o.reference ?? "", currencyCode: o.currency_code }))}
          quotes={quotes
            .filter((q) => !["cancelled", "rejected"].includes(q.documentStatus) || q.id === start?.initial.quoteId)
            .map((q) => ({ id: q.id, quoteNumber: q.quote_number, customerId: q.customer_id, date: q.date }))}
          customFields={customFields}
          customFieldValues={customFieldValues}
          lineCustomFields={lineCustomFields}
          currency={access.business.currency}
          currencies={currencySettings.currencies
            .filter((entry) => entry.is_active || entry.code === documentCurrency)
            .map((entry) => ({ code: entry.code, name: entry.name, minorUnit: entry.minor_unit }))}
          rates={currencySettings.rates.map((entry) => ({
            id: entry.id,
            currencyCode: entry.currency_code,
            rateDate: entry.rate_date,
            rateToBase: entry.rate_to_base,
            source: entry.source,
            sourceReference: entry.source_reference,
          }))}
          initial={{
            ...rateInputFrom(getBusinessDb(businessId, user.id).sqlite, null, documentCurrency, access.business.currency),
            salesOrderId: "",
            quoteId: "",
            customerId: selectedCustomerId,
            projectId: selectedProject?.id ?? "",
            invoiceDate: today,
            dueDate: due,
            reference: "",
            amountsIncludeTax: pricesIncludeVatByDefault(businessId, user.id, formDefaults),
            ...documentDiscountInputOf(undefined),
            contentSections: [],
            termsSections: defaultTermsSections(termsOptions),
            lines: [blankLine],
            ...(advance ? { amountsIncludeTax: true, lines: [{ ...blankLine, unitPrice: advance.amount }] } : {}),
            ...(start ? { ...start.initial, lines: start.initial.lines.length ? start.initial.lines : [blankLine] } : {}),
            ...(fromDelivery
              ? {
                  ...fromDelivery.initial,
                  lines: fromDelivery.lines.length ? fromDelivery.lines : [blankLine],
                }
              : {}),
          }}
        />
      ) : (
        <SetupMissing businessId={businessId} account={!salesAccounts.length && "sales account"} taxCode={!taxCodes.length && "tax code for sales"} />
      )}
    </div>
  );
}

