import "server-only";

import { getBusinessDb } from "@/core/db/business";
import { getBusinessTodayIso } from "@/core/format";
import type { CarriedFrom } from "@/modules/custom-fields/carry-custom-fields";
import { getFormDefaults } from "@/modules/form-defaults/form-defaults-service";
import { liveOrderOfQuote, SALES_ORDER_SIDE, type OrderInvoiceChoice } from "@/modules/documents/engine/order-invoicing";
import { OrderInvoicingError, type OrderInvoicing } from "@/modules/documents/engine/order-invoicing-math";
import { documentCurrencyMinorUnit } from "@/modules/documents/engine/document-input-helpers";
import { fillFromStart, invoiceJob, knownOf, madeMeanwhile, NothingToFillFrom, orderSince, salesInvoiceLinks } from "@/modules/documents/engine/job-documents";
import { SALES_FULFILMENT } from "@/modules/documents/engine/order-fulfilment";
import { cleanPartChoice, type InvoicePart, type InvoicePartChoice, type InvoicePartOf, type InvoiceSourceIds, type InvoiceStart } from "@/modules/documents/invoice-part";
import type { SavedInvoiceInput } from "./invoice-input";
import { deliveryNoteInvoiceStart } from "./invoice-from-delivery-note";
import { getSalesOrder, invoiceInputFromPart } from "@/modules/sales-orders/sales-order-service";
import { orderInvoiceLinesInput } from "@/modules/sales-orders/order-invoicing";
import { getSalesProforma, invoiceLinesFromProforma, invoiceLinks, invoiceSource, salesProformaInvoicingBasis } from "@/modules/sales-proformas/proforma-service";
import { getSalesQuote } from "@/modules/sales-quotes/quote-service";
import { quoteInvoicePart } from "@/modules/sales-quotes/quote-invoicing";
import { defaultTaxCodeId } from "@/modules/tax/default-tax-code";
import { getTaxDefaults } from "@/modules/tax/tax-defaults-service";

/**
 * A new sales invoice from an order, a quote or a pro forma, however it is
 * reached: "Convert to invoice", or choosing the order or quote in an empty
 * form. The form opens filled in with what is left; nothing is stored before it
 * is saved. `salesInvoicePart` fills in another part of it.
 */

type Part = Pick<ReturnType<typeof orderInvoiceLinesInput>, "lines" | "documentDiscountType" | "documentDiscountValue" | "preview">;
type Basis = {
  header: Parameters<typeof invoiceInputFromPart>[2];
  links: Parameters<typeof invoiceInputFromPart>[4] & { salesProformaId?: string };
  noun: string;
  number: string;
  amounts: OrderInvoicing["amounts"];
  amountsIncludeTax: boolean;
  start: OrderInvoiceChoice;
  notice: string;
  made: { id: string; number: string }[];
  madeFrom: "quote" | "pro forma";
  customFieldsFrom: CarriedFrom;
  crumb: { label: string; path: string };
  /** No part of it can be invoiced here; `notice` says why. */
  closed?: boolean;
  partOf: (choice: OrderInvoiceChoice) => Part;
};
const NO_PART = { lines: [], documentDiscountType: "none" as const, documentDiscountValue: "" };

function orderBasis(businessId: string, userId: string, orderId: string): Basis | null {
  const record = getSalesOrder(businessId, userId, orderId);
  if (!record) return null;
  const { order, invoicing } = record;
  const open = order.documentStatus === "active" || order.documentStatus === "completed";
  return {
    header: order, links: { salesOrderId: open ? orderId : "", quoteId: order.salesQuoteId ?? "" },
    noun: "order", number: order.orderNumber, amounts: invoicing.amounts, amountsIncludeTax: Boolean(order.amountsIncludeTax), start: { mode: "remaining" },
    notice: open ? "" : `Issue ${order.orderNumber} before you invoice it.`, closed: !open, made: [], madeFrom: "quote",
    customFieldsFrom: { documentType: "sales-order", documentId: orderId }, crumb: { label: order.orderNumber, path: `/sales/orders/${orderId}` },
    partOf: (choice) => orderInvoiceLinesInput(getBusinessDb(businessId, userId).sqlite, record, choice),
  };
}

function basisOf(businessId: string, userId: string, ids: InvoiceSourceIds): Basis | null {
  const { sqlite } = getBusinessDb(businessId, userId);
  if (ids.proformaId) {
    const record = getSalesProforma(businessId, userId, ids.proformaId);
    if (!record) return null;
    const { proforma } = record;
    const issued = proforma.documentStatus === "sent";
    const basis = salesProformaInvoicingBasis(businessId, userId, record);
    const { order } = basis;
    return {
      header: invoiceSource(proforma, order), links: invoiceLinks(proforma, order),
      noun: basis.noun, number: order?.orderNumber ?? proforma.proformaNumber, amounts: basis.amounts, amountsIncludeTax: Boolean(basis.amountsIncludeTax), start: basis.start,
      notice: issued ? basis.notice : `Issue ${proforma.proformaNumber} before you invoice it.`, closed: !issued,
      made: basis.invoices, madeFrom: basis.copied && (basis.invoices.length === 1 || !proforma.salesQuoteId) ? "pro forma" : "quote",
      customFieldsFrom: { documentType: "sales-proforma", documentId: proforma.id }, crumb: { label: proforma.proformaNumber, path: `/sales/proformas/${proforma.id}` },
      partOf: (choice) => invoiceLinesFromProforma(businessId, userId, record, choice).part,
    };
  }
  if (ids.orderId) return orderBasis(businessId, userId, ids.orderId);
  const record = ids.quoteId ? getSalesQuote(businessId, userId, ids.quoteId) : null;
  if (!record) return null;
  const { quote, invoicing } = record;
  // A quote that is ordered is invoiced through its order.
  const ofQuote = liveOrderOfQuote(sqlite, SALES_ORDER_SIDE, quote.id, quote.customerId);
  if (ofQuote.orderId) return orderBasis(businessId, userId, ofQuote.orderId);
  const made = invoicing.invoices.map(({ id, number }) => ({ id, number }));
  return {
    // On a quote the reference is the customer's enquiry number, not their PO.
    header: { ...quote, reference: "" }, links: { salesOrderId: "", quoteId: quote.id },
    noun: "quote", number: quote.quoteNumber, amounts: invoicing.invoicing.amounts, amountsIncludeTax: Boolean(quote.amountsIncludeTax), start: { mode: "remaining" },
    notice: ofQuote.notice, closed: Boolean(ofQuote.notice), made, madeFrom: "quote",
    customFieldsFrom: { documentType: "sales-quote", documentId: quote.id }, crumb: { label: quote.quoteNumber, path: `/sales/quotes/${quote.id}` },
    partOf: (choice) => quoteInvoicePart(businessId, userId, quote.id, choice).part,
  };
}

/** What is left of a document without an amount (work for free) is all of it, until it is invoiced. */
const planned = (basis: Basis, choice: OrderInvoiceChoice) =>
  basis.partOf(choice.mode === "remaining" && basis.amounts.ordered.net === 0 && !basis.made.length ? { mode: "percentage", value: "100" } : choice);

/** The form's lines; one without a tax code takes the default. */
function inputOf(businessId: string, userId: string, basis: Basis, part: Pick<Part, "lines" | "documentDiscountType" | "documentDiscountValue">) {
  const { salesProformaId = "", ...links } = basis.links;
  const input = invoiceInputFromPart(businessId, userId, basis.header, part, links);
  const defaultTax = defaultTaxCodeId(getTaxDefaults(businessId, userId, "sales", getFormDefaults(businessId, userId, "sales-invoice").defaultTaxCodeId), getBusinessTodayIso());
  const { sqlite } = getBusinessDb(businessId, userId);
  return { ...input, salesProformaId, known: knownOf(invoiceJob(sqlite, SALES_FULFILMENT, salesInvoiceLinks({ ...links, salesProformaId }))), lines: input.lines.map((line) => ({ ...line, taxCodeId: line.taxCodeId || defaultTax })) };
}

export type SalesInvoiceStart = InvoiceStart<ReturnType<typeof inputOf>>;

/** `choice`: another part of it than the one it would start with. */
export function salesInvoiceStart(businessId: string, userId: string, ids: InvoiceSourceIds, choice?: OrderInvoiceChoice): SalesInvoiceStart | null {
  const found = basisOf(businessId, userId, ids);
  const basis = found && choice ? { ...found, start: choice } : found;
  if (!basis) return null;
  let part: Part | null = null;
  let { notice } = basis;
  if (!basis.closed) {
    try {
      part = planned(basis, basis.start);
    } catch (error) {
      if (error instanceof OrderInvoicingError) notice ||= `${basis.number}: fully invoiced, so this invoice is above the ${basis.noun}.`;
      else notice = error instanceof Error ? error.message : "This could not be filled in.";
    }
  }
  const { sqlite } = getBusinessDb(businessId, userId);
  return {
    initial: inputOf(businessId, userId, basis, part ?? NO_PART),
    partOf: basis.closed || (!part && basis.amounts.ordered.net === 0) ? null : {
      source: ids, noun: basis.noun, number: basis.number, remaining: basis.amounts.remaining, amountsIncludeTax: basis.amountsIncludeTax,
      currencyCode: basis.header.currencyCode, minorUnit: documentCurrencyMinorUnit(sqlite, basis.header.currencyCode), start: cleanPartChoice(basis.start as InvoicePartChoice),
    },
    notice,
    made: basis.made.map(({ id, number }) => ({ number, href: `/b/${businessId}/sales/invoices/${id}` })),
    madeFrom: basis.madeFrom,
    customFieldsFrom: basis.customFieldsFrom,
    crumb: basis.crumb,
  };
}

/** Another part of it, for the open form. */
export function salesInvoicePart(businessId: string, userId: string, ids: InvoiceSourceIds, choice: InvoicePartChoice): InvoicePart<ReturnType<typeof inputOf>["lines"][number]> {
  const basis = basisOf(businessId, userId, ids);
  if (!basis || basis.closed) throw new Error(basis?.notice || "This document is no longer there.");
  const part = planned(basis, choice);
  return { lines: inputOf(businessId, userId, basis, part).lines, documentDiscountType: part.documentDiscountType, documentDiscountValue: part.documentDiscountValue, preview: part.preview };
}

/** The way on after a save that was stopped because something was made meanwhile (`madeMeanwhile`). */
export function salesInvoiceMeanwhile(businessId: string, userId: string, data: SavedInvoiceInput, error: unknown) {
  type Line = SalesInvoiceStart["initial"]["lines"][number];
  return madeMeanwhile<Line, InvoicePartOf>(error, "Nothing is left to invoice.", () => {
    const delivery = data.deliveryNoteId ? deliveryNoteInvoiceStart(businessId, userId, data.deliveryNoteId) : null;
    const ids = { proformaId: data.salesProformaId, orderId: data.salesOrderId, quoteId: data.quoteId };
    const start = delivery ? null : salesInvoiceStart(businessId, userId, ids);
    const initial = delivery?.initial ?? start?.initial;
    if (!initial || initial.currencyCode !== data.currencyCode) throw new NothingToFillFrom();
    const order = orderSince(getBusinessDb(businessId, userId).sqlite, SALES_FULFILMENT, initial.salesOrderId, data.salesOrderId);
    if (delivery) return { order, fill: { lines: delivery.lines as Line[], documentDiscountType: delivery.initial.documentDiscountType, documentDiscountValue: delivery.initial.documentDiscountValue, amountsIncludeTax: delivery.initial.amountsIncludeTax } };
    return { order, ...fillFromStart<Line, InvoicePartOf>(start, () => salesInvoicePart(businessId, userId, ids, cleanPartChoice({ mode: "remaining" }))) };
  });
}
