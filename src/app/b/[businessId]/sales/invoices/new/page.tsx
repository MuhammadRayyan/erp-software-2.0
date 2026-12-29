

import { carriedHeaderFields, carryLineFields } from "@/modules/custom-fields/carry-custom-fields";
import { VatQuestion } from "@/modules/tax/vat-question";
import { defaultTaxCodeId } from "@/modules/tax/default-tax-code";
import { getTaxDefaults } from "@/modules/tax/tax-defaults-service";
import { madeOf } from "@/lib/way-back";
import { DetourLink } from "@/components/detour-link";
import { PageHeader } from "@/components/page-header";
import { getPaymentTermRules } from "@/modules/payment-terms/payment-terms-service";
import { dueDateFor } from "@/modules/payment-terms/terms";
import { ContactRound } from "lucide-react";
import { Button } from "@/components/ui/button";
import { requireModule } from "@/core/permissions/require-module";
import { getSalesAccountOptions } from "@/modules/accounting/services/account-service";
import { getActiveTaxCodes } from "@/modules/accounting/services/tax-code-service";
import { taxCodeUsableFor } from "@/modules/tax/uae-vat-config";
import { listCustomers } from "@/modules/customers/customer-service";
import { listCustomFieldDefinitions } from "@/modules/custom-fields/custom-field-service";
import { listProjectOptions } from "@/modules/projects/project-service";
import { newRateInput } from "@/modules/documents/engine/document-input-helpers";
import { invoiceLinesFromOrder, type PricedLineInput } from "@/modules/documents/engine/document-prefill";
import { liveOrderOfQuote, SALES_ORDER_SIDE } from "@/modules/documents/engine/order-invoicing";
import { getSalesQuote, listSalesQuotes } from "@/modules/sales-quotes/quote-service";
import { getSalesOrder, listSalesOrders } from "@/modules/sales-orders/sales-order-service";
import { deliveryNoteInvoiceInput } from "@/modules/sales-invoices/invoice-from-delivery-note";
import { ALREADY_MADE, AlreadyMade } from "@/components/documents/already-made";
import { quoteInvoicePart } from "@/modules/sales-quotes/quote-invoicing";
import { InvoiceForm } from "@/modules/sales-invoices/invoice-form";
import { eInvoiceHintsActive } from "@/modules/einvoicing/einvoice-service";
import { listInventoryItemOptions } from "@/modules/inventory/inventory-item-service";
import { getCurrencySettings } from "@/modules/currency/exchange-rate";

import { Breadcrumbs } from "@/components/breadcrumbs";
import { getFormDefaults } from "@/modules/form-defaults/form-defaults-service";
import { getBusinessDb } from "@/core/db/business";
import { defaultInvoiceLineAccountId, withLineAccount } from "@/modules/documents/engine/document-action-helpers";

import { getBusinessTodayIso } from "@/core/format";
import { documentSectionsInputOf } from "@/modules/document-sections/sections";
import { defaultTermsSections } from "@/modules/document-sections/terms-options";
import { getTermsSectionOptions } from "@/modules/document-sections/terms-settings-service";
import { documentDiscountInputOf } from "@/modules/accounting/calculations/document-pricing";
import { orderInvoiceLinesInput } from "@/modules/sales-orders/order-invoicing";

export default async function NewInvoicePage({
  params,
  searchParams,
}: {
  params: Promise<{ businessId: string }>;
  searchParams: Promise<{ customerId?: string; made?: string; projectId?: string; quoteId?: string; orderId?: string; deliveryId?: string; fresh?: string }>;
}) {
  const { businessId } = await params;
  const asked = await searchParams;
  const query = { ...asked, customerId: asked.customerId ?? madeOf(asked.made, "customer") };
  const { user, access } = await requireModule(businessId, "sales");
  const termsOptions = getTermsSectionOptions(businessId, user.id);

  const sourceQuote = query.quoteId ? getSalesQuote(businessId, user.id, query.quoteId) : null;
  // A quote that is ordered is invoiced through its order.
  const ofQuote = sourceQuote && !query.orderId ? liveOrderOfQuote(getBusinessDb(businessId, user.id).sqlite, SALES_ORDER_SIDE, sourceQuote.quote.id, sourceQuote.quote.customerId) : null;
  const sourceOrderId = query.orderId || ofQuote?.orderId;
  const sourceOrder = sourceOrderId ? getSalesOrder(businessId, user.id, sourceOrderId) : null;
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
  // None when every sales tax code is inactive: the page then says that the setup needs attention.
  const taxDefaults = getTaxDefaults(businessId, user.id, "sales", formDefaults.defaultTaxCodeId);
  const defaultTax = defaultTaxCodeId(taxDefaults, today);
  const defaultTaxCode = taxCodes.find((code) => code.id === defaultTax);

  // From a delivery note: what was delivered, at its order's prices.
  let deliveryError = "";
  const fromDelivery = query.deliveryId
    ? (() => {
        try {
          return deliveryNoteInvoiceInput(businessId, user.id, query.deliveryId!, defaultTaxCode);
        } catch (error) {
          deliveryError = error instanceof Error ? error.message : "The delivery note could not be invoiced.";
          return null;
        }
      })()
    : null;

  const customers = listCustomers(businessId, user.id, true);
  // Projects of the source document stay usable, also when cancelled since.
  const projects = listProjectOptions(businessId, user.id, [
    fromDelivery?.initial.projectId || sourceOrder?.order.projectId || sourceQuote?.quote.projectId || null,
    ...(fromDelivery?.lines ?? sourceOrder?.lines ?? sourceQuote?.lines ?? []).map((line) => line.projectId || null),
  ]);

  const selectedProject =
    (sourceOrder?.order.projectId ? projects.find((p) => p.id === sourceOrder.order.projectId) : null) ??
    (sourceQuote?.quote.projectId ? projects.find((p) => p.id === sourceQuote.quote.projectId) : null) ??
    projects.find((project) => project.id === query.projectId);

  const selectedCustomerId =
    fromDelivery?.initial.customerId ??
    sourceOrder?.order.customerId ??
    sourceQuote?.quote.customerId ??
    selectedProject?.customer_id ??
    (customers.some((customer) => customer.isActive && customer.id === query.customerId) ? query.customerId! : "");

  const documentCurrency =
    sourceOrder?.order.currencyCode ??
    sourceQuote?.quote.currencyCode ??
    customers.find((customer) => customer.id === selectedCustomerId)?.defaultCurrencyCode ??
    access.business.currency;

  const documentMinorUnit =
    currencySettings.currencies.find((c) => c.code === documentCurrency)?.minor_unit ?? 2;

  const selectedCustomer = customers.find((customer) => customer.id === selectedCustomerId);
  const paymentTerms = getPaymentTermRules(businessId, user.id, "sales");
  const due = dueDateFor(today, selectedCustomer, paymentTerms);
  const defaultSalesAccount = defaultInvoiceLineAccountId(getBusinessDb(businessId, user.id).sqlite, "sales", formDefaults.defaultSalesAccountId);

  // From an order: what is left of each line, linked to it (the whole order when nothing is invoiced yet).
  const orderInvoiceable = sourceOrder && (sourceOrder.order.documentStatus === "active" || sourceOrder.order.documentStatus === "completed");
  const orderPart = orderInvoiceable
    ? (() => {
        try {
          return orderInvoiceLinesInput(getBusinessDb(businessId, user.id).sqlite, sourceOrder, { mode: "remaining" });
        } catch {
          return null;
        }
      })()
    : null;
  // Straight from a quote: what its own invoices leave of it, and which they are.
  const quoteMade = sourceQuote && !sourceOrder ? sourceQuote.invoicing.invoices.map(({ id, number }) => ({ number, href: `/b/${businessId}/sales/invoices/${id}` })) : [];
  const quotePart = quoteMade.length
    ? (() => {
        try {
          return quoteInvoicePart(businessId, user.id, sourceQuote!.quote.id, { mode: "remaining" }).part;
        } catch {
          return null;
        }
      })()
    : null;
  const nothingLeft = orderInvoiceable ? !orderPart : quoteMade.length > 0 && !quotePart;
  const part = orderPart ?? quotePart;
  const blankLine = { itemId: "", description: "", quantity: "1", unitPrice: "0.00", discountType: "none" as const, discountValue: "0", salesAccountId: defaultSalesAccount, taxCodeId: defaultTax, projectId: "" };
  const sourceLines = sourceOrder?.lines ?? sourceQuote?.lines ?? [];
  // Once nothing is left on the order (quote), the invoice starts with an empty line for work above it, not the whole order again.
  const lines = carryLineFields<PricedLineInput & { salesAccountId: string }>(businessId, user.id, "sales_invoice_line", part
    ? withLineAccount(part.lines, "salesAccountId", defaultSalesAccount)
    : nothingLeft
    ? [blankLine]
    : sourceLines.length
    ? invoiceLinesFromOrder(sourceLines, documentCurrency, documentMinorUnit, { field: "salesAccountId", id: defaultSalesAccount }, defaultTax)
    : [blankLine]);
  const customFieldValues = carriedHeaderFields(businessId, user.id, "sales-invoice", [
    query.deliveryId ? { documentType: "delivery-note", documentId: query.deliveryId } : sourceOrder ? { documentType: "sales-order", documentId: sourceOrder.order.id } : { documentType: "sales-quote", documentId: sourceQuote?.quote.id },
  ]);

  const ready = customers.length && salesAccounts.length && taxCodes.length;

  return (
    <div className="page-container">
      <Breadcrumbs
        businessId={businessId}
        items={[
          { label: "Sales invoices", href: `/b/${businessId}/sales/invoices` },
          ...(fromDelivery ? [{ label: fromDelivery.number, href: `/b/${businessId}/sales/delivery-notes/${query.deliveryId}` }] : []),
          { label: "New invoice" },
        ]}
      />
      <PageHeader title="New sales invoice" />
      <VatQuestion businessId={businessId} userId={user.id} />
      {orderInvoiceable && !orderPart && <p className="mb-4 text-sm text-warning">{sourceOrder.order.orderNumber}: fully invoiced, so this invoice is above the order.</p>}
      {!fromDelivery && <AlreadyMade documents={quoteMade} rest={ALREADY_MADE.fromQuote} className="mb-4 text-sm text-warning" />}
      {ofQuote?.notice && <p className="mb-4 text-sm text-warning">{ofQuote.notice}</p>}
      {(deliveryError || fromDelivery?.notice) && <p className="mb-4 text-sm text-warning">{deliveryError || fromDelivery?.notice}</p>}
      {ready ? (
        <InvoiceForm termsOptions={termsOptions}
          eInvoicingActive={eInvoiceHintsActive(businessId, user.id)}
          key={query.fresh ?? "new"}
          businessId={businessId}
          customers={customers as any}
          taxDefaults={taxDefaults}
          paymentTerms={paymentTerms}
          salesAccounts={salesAccounts.map(({ id, name }) => ({ id, name }))}
          taxCodes={taxCodes.map(({ id, name, rateBasisPoints, vatCategory }) => ({ id, name, rateBasisPoints, vatCategory }))}
          projects={projects.map((project) => ({
            id: project.id,
            code: project.code,
            name: project.name,
            customerId: project.customer_id,
          }))}
          items={items.map(({ id, sku, name, salesPriceMinor, salesAccountId }) => ({
            id,
            sku,
            name,
            salesPriceMinor,
            salesAccountId,
          }))}
          orders={orders
            .filter((o) => o.documentStatus === "active" || o.documentStatus === "completed" || o.id === sourceOrder?.order.id)
            .map((o) => ({ id: o.id, orderNumber: o.order_number, customerId: o.customer_id, date: o.date, customerReference: o.reference ?? "", currencyCode: o.currency_code }))}
          quotes={quotes
            .filter((q) => !["cancelled", "rejected"].includes(q.documentStatus) || q.id === sourceQuote?.quote.id)
            .map((q) => ({ id: q.id, quoteNumber: q.quote_number, customerId: q.customer_id, date: q.date }))}
          customFields={customFields}
          customFieldValues={customFieldValues}
          lineCustomFields={lineCustomFields}
          currency={access.business.currency}
          currencies={currencySettings.currencies
            .filter((entry) => entry.is_active)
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
            // Never the order's or quote's rate: a VAT invoice needs the rate of its own date.
            ...newRateInput(documentCurrency, access.business.currency),
            salesOrderId: sourceOrder?.order.id ?? "",
            quoteId: sourceOrder?.order.salesQuoteId ?? sourceQuote?.quote.id ?? "",
            customerId: selectedCustomerId,
            projectId: selectedProject?.id ?? "",
            invoiceDate: today,
            dueDate: due,
            // The customer's PO number, from the order.
            reference: sourceOrder?.order.reference ?? "",
            amountsIncludeTax: sourceOrder
              ? Boolean(sourceOrder.order.amountsIncludeTax)
              : sourceQuote
              ? Boolean(sourceQuote.quote.amountsIncludeTax)
              : Boolean(formDefaults.amountsIncludeTax),
            ...(part
              ? { documentDiscountType: part.documentDiscountType, documentDiscountValue: part.documentDiscountValue }
              : documentDiscountInputOf(nothingLeft ? undefined : sourceOrder?.order ?? sourceQuote?.quote)),
            ...(sourceOrder || sourceQuote ? documentSectionsInputOf(sourceOrder?.order ?? sourceQuote?.quote) : { contentSections: [], termsSections: defaultTermsSections(termsOptions) }),
            lines,
            ...(fromDelivery
              ? {
                  ...fromDelivery.initial,
                  lines: fromDelivery.lines.length
                    ? withLineAccount(fromDelivery.lines, "salesAccountId", defaultSalesAccount).map((line) => ({ ...line, taxCodeId: line.taxCodeId || defaultTax }))
                    : [blankLine],
                }
              : {}),
          }}
        />
      ) : (
        <div className="max-w-xl rounded-lg border border-border bg-surface-raised p-6">
          <ContactRound className="size-6 text-primary" />
          <h2 className="mt-4 text-base font-semibold">Invoice setup needs attention</h2>
          <p className="mt-1.5 text-sm text-muted-foreground">
            Add a customer and ensure at least one active sales account and tax code exist.
          </p>
          <Button permission="create" asChild className="mt-5">
            <DetourLink back="resume" href={`/b/${businessId}/customers/new`}>New customer</DetourLink>
          </Button>
        </div>
      )}
    </div>
  );
}

