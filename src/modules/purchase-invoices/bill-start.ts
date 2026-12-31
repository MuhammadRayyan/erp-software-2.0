import "server-only";

import { nameDraft } from "@/lib/document-name";
import { getBusinessDb } from "@/core/db/business";
import { getBusinessTodayIso } from "@/core/format";
import { getBaseCurrency } from "@/modules/currency/currency";
import { carryLineFields, type CarriedFrom } from "@/modules/custom-fields/carry-custom-fields";
import { documentSectionsInputOf } from "@/modules/document-sections/sections";
import { defaultInvoiceLineAccountId, withLineAccount } from "@/modules/documents/engine/document-action-helpers";
import { documentCurrencyMinorUnit, rateInputFrom } from "@/modules/documents/engine/document-input-helpers";
import { fillFromStart, invoiceJob, knownOf, madeMeanwhile, NothingToFillFrom, orderSince, purchaseInvoiceLinks } from "@/modules/documents/engine/job-documents";
import { PURCHASE_FULFILMENT } from "@/modules/documents/engine/order-fulfilment";
import type { OrderInvoiceChoice } from "@/modules/documents/engine/order-invoicing";
import { OrderInvoicingError, type OrderInvoicing } from "@/modules/documents/engine/order-invoicing-math";
import { cleanPartChoice, type InvoicePart, type InvoicePartChoice, type InvoicePartOf, type InvoiceSourceIds, type InvoiceStart } from "@/modules/documents/invoice-part";
import { getFormDefaults } from "@/modules/form-defaults/form-defaults-service";
import { getPaymentTermRules } from "@/modules/payment-terms/payment-terms-service";
import { dueDateFor, type AgreedTerms } from "@/modules/payment-terms/terms";
import { goodsReceiptBillStart } from "./bill-from-receipt";
import type { SavedPurchaseInvoiceInput } from "./purchase-invoice-input";
import { getPurchaseOrder, purchaseOrderBillInput } from "@/modules/purchase-orders/purchase-order-service";
import { getPurchaseProforma, purchaseProformaBillInput, purchaseProformaInvoicingBasis } from "@/modules/purchase-proformas/proforma-service";
import { defaultTaxCodeId } from "@/modules/tax/default-tax-code";
import { getTaxDefaults } from "@/modules/tax/tax-defaults-service";

/**
 * A new purchase invoice from a purchase order or a supplier's pro forma: the
 * mirror of `sales-invoices/invoice-start.ts`. The supplier's invoice number is
 * typed in the form.
 */

type Part = Pick<ReturnType<typeof purchaseOrderBillInput>, "lines" | "documentDiscountType" | "documentDiscountValue" | "preview">;
type Header = Parameters<typeof rateInputFrom>[1] & { supplierId: string; projectId: string | null; currencyCode: string; subject?: string | null; contentSections?: unknown; termsSections?: unknown };
type Basis = {
  header: Header;
  links: { purchaseOrderId: string; purchaseProformaId: string };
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
  closed: boolean;
  partOf: (choice: OrderInvoiceChoice) => Part;
};
const NO_PART = { lines: [], documentDiscountType: "none" as const, documentDiscountValue: "" };

function basisOf(businessId: string, userId: string, ids: InvoiceSourceIds): Basis | null {
  if (ids.proformaId) {
    const record = getPurchaseProforma(businessId, userId, ids.proformaId);
    if (!record) return null;
    const { proforma } = record;
    const recorded = proforma.documentStatus === "sent";
    const basis = purchaseProformaInvoicingBasis(businessId, userId, record);
    return {
      header: proforma, links: { purchaseOrderId: basis.order?.id ?? "", purchaseProformaId: proforma.id },
      noun: basis.noun, number: basis.order?.orderNumber ?? proforma.proformaNumber, amounts: basis.amounts, amountsIncludeTax: Boolean(basis.amountsIncludeTax), start: basis.start,
      notice: recorded ? basis.notice : `Record ${proforma.proformaNumber} before you invoice it.`, closed: !recorded,
      made: basis.invoices, madeFrom: basis.copied && (basis.invoices.length === 1 || !proforma.purchaseQuoteId) ? "pro forma" : "quote",
      customFieldsFrom: { documentType: "purchase-proforma", documentId: proforma.id }, crumb: { label: proforma.proformaNumber, path: `/purchases/proformas/${proforma.id}` },
      partOf: (choice) => purchaseProformaBillInput(businessId, userId, proforma.id, choice).part,
    };
  }
  const record = ids.orderId ? getPurchaseOrder(businessId, userId, ids.orderId) : null;
  if (!record) return null;
  const { order, invoicing } = record;
  const open = order.status === "issued" || order.status === "closed";
  return {
    header: order, links: { purchaseOrderId: open ? order.id : "", purchaseProformaId: "" },
    noun: "order", number: order.orderNumber, amounts: invoicing.amounts, amountsIncludeTax: Boolean(order.amountsIncludeTax), start: { mode: "remaining" },
    notice: open ? "" : `Issue ${order.orderNumber} before you invoice it.`, closed: !open, made: [], madeFrom: "quote",
    customFieldsFrom: { documentType: "purchase-order", documentId: order.id }, crumb: { label: order.orderNumber, path: `/purchases/orders/${order.id}` },
    partOf: (choice) => purchaseOrderBillInput(businessId, userId, order.id, choice),
  };
}

/** What is left of a document without an amount is all of it, until it is invoiced. */
const planned = (basis: Basis, choice: OrderInvoiceChoice) =>
  basis.partOf(choice.mode === "remaining" && basis.amounts.ordered.net === 0 && !basis.made.length ? { mode: "percentage", value: "100" } : choice);

function linesOf(businessId: string, userId: string, basis: Basis, lines: Part["lines"]) {
  const { sqlite } = getBusinessDb(businessId, userId);
  const formDefaults = getFormDefaults(businessId, userId, "purchase-invoice");
  const accountId = defaultInvoiceLineAccountId(sqlite, "purchases", formDefaults.defaultExpenseAccountId);
  const supplier = sqlite.prepare("SELECT country_code AS countryCode, trn FROM suppliers WHERE id = ?").get(basis.header.supplierId) as { countryCode: string | null; trn: string | null } | undefined;
  const defaultTax = defaultTaxCodeId(getTaxDefaults(businessId, userId, "purchases", formDefaults.defaultTaxCodeId), getBusinessTodayIso(), supplier);
  return carryLineFields(businessId, userId, "purchase_invoice_line", withLineAccount(lines, "expenseAccountId", accountId)).map((line) => ({ ...line, taxCodeId: line.taxCodeId || defaultTax }));
}

function inputOf(businessId: string, userId: string, basis: Basis, part: Pick<Part, "lines" | "documentDiscountType" | "documentDiscountValue">) {
  const { sqlite } = getBusinessDb(businessId, userId);
  const { header } = basis;
  const agreed = sqlite.prepare("SELECT payment_terms_id AS paymentTermsId, payment_terms_days AS paymentTermsDays FROM suppliers WHERE id = ?").get(header.supplierId) as AgreedTerms;
  const today = getBusinessTodayIso();
  return {
    supplierId: header.supplierId,
    projectId: header.projectId ?? "",
    ...rateInputFrom(sqlite, header, header.currencyCode, getBaseCurrency(sqlite).code),
    invoiceDate: today,
    dueDate: dueDateFor(today, agreed, getPaymentTermRules(businessId, userId, "purchases")),
    // The order is the link; its number is not copied into the reference.
    reference: "",
    ...basis.links,
    known: knownOf(invoiceJob(sqlite, PURCHASE_FULFILMENT, purchaseInvoiceLinks(basis.links))),
    amountsIncludeTax: basis.amountsIncludeTax,
    documentDiscountType: part.documentDiscountType,
    documentDiscountValue: part.documentDiscountValue,
    ...documentSectionsInputOf(header),
    lines: linesOf(businessId, userId, basis, part.lines),
  };
}

export type PurchaseInvoiceStart = InvoiceStart<ReturnType<typeof inputOf>>;

export function purchaseInvoiceStart(businessId: string, userId: string, ids: InvoiceSourceIds): PurchaseInvoiceStart | null {
  const basis = basisOf(businessId, userId, ids);
  if (!basis) return null;
  let part: Part | null = null;
  let { notice } = basis;
  if (!basis.closed) {
    try {
      part = planned(basis, basis.start);
    } catch (error) {
      if (error instanceof OrderInvoicingError) notice ||= `${basis.number}: fully invoiced, so this invoice is above the ${basis.noun}.`;
      else notice = error instanceof Error ? nameDraft(error.message).text : "This could not be filled in.";
    }
  }
  return {
    initial: inputOf(businessId, userId, basis, part ?? NO_PART),
    partOf: basis.closed || (!part && basis.amounts.ordered.net === 0) ? null : {
      source: ids, noun: basis.noun, number: basis.number, remaining: basis.amounts.remaining, amountsIncludeTax: basis.amountsIncludeTax,
      currencyCode: basis.header.currencyCode, minorUnit: documentCurrencyMinorUnit(getBusinessDb(businessId, userId).sqlite, basis.header.currencyCode), start: cleanPartChoice(basis.start as InvoicePartChoice),
    },
    notice,
    made: basis.made.map(({ id, number }) => ({ number, href: `/b/${businessId}/purchases/invoices/${id}` })),
    madeFrom: basis.madeFrom,
    customFieldsFrom: basis.customFieldsFrom,
    crumb: basis.crumb,
  };
}

/** Another part of it, for the open form. */
export function purchaseInvoicePart(businessId: string, userId: string, ids: InvoiceSourceIds, choice: InvoicePartChoice): InvoicePart<ReturnType<typeof linesOf>[number]> {
  const basis = basisOf(businessId, userId, ids);
  if (!basis || basis.closed) throw new Error(basis?.notice || "This document is no longer there.");
  const part = planned(basis, choice);
  return { lines: linesOf(businessId, userId, basis, part.lines), documentDiscountType: part.documentDiscountType, documentDiscountValue: part.documentDiscountValue, preview: part.preview };
}

/** The way on after a save that was stopped because something was made meanwhile (`madeMeanwhile`). */
export function purchaseInvoiceMeanwhile(businessId: string, userId: string, data: SavedPurchaseInvoiceInput, error: unknown) {
  type Line = PurchaseInvoiceStart["initial"]["lines"][number];
  return madeMeanwhile<Line, InvoicePartOf>(error, "Nothing is left to invoice.", () => {
    const receipt = data.goodsReceiptId ? goodsReceiptBillStart(businessId, userId, data.goodsReceiptId) : null;
    const ids = { proformaId: data.purchaseProformaId, orderId: data.purchaseOrderId };
    const start = receipt ? null : purchaseInvoiceStart(businessId, userId, ids);
    const initial = receipt?.initial ?? start?.initial;
    if (!initial || initial.currencyCode !== data.currencyCode) throw new NothingToFillFrom();
    const order = orderSince(getBusinessDb(businessId, userId).sqlite, PURCHASE_FULFILMENT, initial.purchaseOrderId, data.purchaseOrderId);
    if (receipt) return { order, fill: { lines: receipt.lines as Line[], documentDiscountType: receipt.initial.documentDiscountType, documentDiscountValue: receipt.initial.documentDiscountValue, amountsIncludeTax: receipt.initial.amountsIncludeTax } };
    return { order, ...fillFromStart<Line, InvoicePartOf>(start, () => purchaseInvoicePart(businessId, userId, ids, cleanPartChoice({ mode: "remaining" }))) };
  });
}
