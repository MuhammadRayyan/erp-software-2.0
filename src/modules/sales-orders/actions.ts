"use server";

import { openSaved } from "@/lib/open-saved";
import { COPIED_NOTICE, documentNotice } from "@/lib/saved-notice";
import { actionFieldErrors } from "@/lib/action-result";

import { redirect } from "next/navigation";
import { copyDocumentTemplate } from "@/modules/document-templates/template-service";
import { copyHeaderCustomFields } from "@/modules/documents/document-extras";
import { requireSavePermission, requirePermission, requireDeleteDraftPermission } from "@/core/permissions/require-module";
import { salesOrderInputSchema } from "./sales-order-input";
import { createInvoiceFromSalesOrder, previewInvoiceFromSalesOrder, cancelSalesOrder, closeSalesOrder, reopenSalesOrder, makeSalesOrderRevisionCurrent, createSalesOrderRevision, deleteSalesOrder, saveSalesOrder, getSalesOrder, issueSalesOrder, salesOrderStatus, type SalesOrderIntent } from "./sales-order-service";
import { getBusinessDb } from "@/core/db/business";
import { getBusinessTodayIso } from "@/core/format";
import { formatZodFieldErrors } from "@/lib/zod-errors";
import {
  actionErrorMessage,
  documentCurrencyMinorUnit,
  exchangeRateToInput,
  pricedLinesToInput,
  revalidateDocumentPaths,
  sourceAlreadyUsed,
} from "@/modules/documents/engine/document-action-helpers";
import { documentDiscountInputOf } from "@/modules/accounting/calculations/document-pricing";
import type { OrderInvoiceChoice } from "./order-invoicing";
import { OrderInvoicingError } from "@/modules/documents/engine/order-invoicing-math";
import { documentSectionsInputOf } from "@/modules/document-sections/sections";

export type SalesOrderActionResult = { error?: string; fieldErrors?: Record<string, string[]>; orders?: { id: string; number: string; href: string }[] };

const ordersPath = (businessId: string) => `/b/${businessId}/sales/orders`;

export async function saveSalesOrderAction(businessId: string, orderId: string | null, input: unknown, intent: SalesOrderIntent, ordersKnown?: string[]): Promise<SalesOrderActionResult> {
  let id: string;
  let before: string | undefined;
  try {
    const { user } = await requireSavePermission(businessId, "sales", orderId, intent);
    const parsed = salesOrderInputSchema.safeParse(input);
    if (!parsed.success) return { error: "Check the sales order fields and lines.", fieldErrors: formatZodFieldErrors(parsed.error) };
    before = orderId ? salesOrderStatus(businessId, user.id, orderId) : undefined;
    id = saveSalesOrder(businessId, user.id, parsed.data, intent, orderId ?? undefined, { ordersKnown });
  } catch (error) { return sourceAlreadyUsed(businessId, error) ?? { error: actionErrorMessage(error, "The sales order could not be saved."), fieldErrors: actionFieldErrors(error) }; }
  revalidateDocumentPaths(ordersPath(businessId), orderId, id);
  const notice = documentNotice("Sales order", before, intent === "issue" ? "issued" : "draft", "issued");
  return openSaved(businessId, { path: `${ordersPath(businessId)}/${id}`, notice, created: !orderId });
}

async function runStatusAction(businessId: string, orderId: string, action: "close" | "reopen" | "cancel" | "delete") {
  let currentId: string | undefined;
  try {
    const { user } = action === "delete" ? await requireDeleteDraftPermission(businessId, "sales", orderId) : await requirePermission(businessId, "sales", action === "close" || action === "reopen" ? "edit" : "delete");
    if (action === "close") closeSalesOrder(businessId, user.id, orderId);
    else if (action === "reopen") reopenSalesOrder(businessId, user.id, orderId);
    else if (action === "cancel") cancelSalesOrder(businessId, user.id, orderId);
    // Of a draft revision: the version that is in force.
    else currentId = deleteSalesOrder(businessId, user.id, orderId);
    revalidateDocumentPaths(ordersPath(businessId), orderId);
    return { currentId };
  } catch (error) { return { error: actionErrorMessage(error, "The sales order could not be updated."), fieldErrors: actionFieldErrors(error) }; }
}

export async function issueSalesOrderAction(businessId: string, orderId: string) {
  try {
    const { user } = await requirePermission(businessId, "sales", "approve");
    issueSalesOrder(businessId, user.id, orderId);
    revalidateDocumentPaths(ordersPath(businessId), orderId);
    return {};
  } catch (error) {
    return { error: actionErrorMessage(error, "The sales order could not be issued.") };
  }
}

export async function closeSalesOrderAction(businessId: string, orderId: string) {
  return runStatusAction(businessId, orderId, "close");
}

export async function reopenSalesOrderAction(businessId: string, orderId: string) {
  return runStatusAction(businessId, orderId, "reopen");
}

export async function cancelSalesOrderAction(businessId: string, orderId: string) {
  return runStatusAction(businessId, orderId, "cancel");
}

export async function deleteSalesOrderAction(businessId: string, orderId: string) {
  return runStatusAction(businessId, orderId, "delete");
}


/**
 * Creates a draft invoice for all that is left of an order, a percentage of
 * it, or an amount (net of VAT). The order stays open until its invoices
 * cover it in full.
 */
export async function convertSalesOrderToInvoiceAction(businessId: string, orderId: string, choice: OrderInvoiceChoice = { mode: "remaining" }) {
  try {
    const { user } = await requirePermission(businessId, "sales", "create");
    if (!["remaining", "percentage", "amount"].includes(choice?.mode)) return { error: "Choose how much to invoice." };

    const invoiceId = createInvoiceFromSalesOrder(businessId, user.id, orderId, choice);
    revalidateDocumentPaths(ordersPath(businessId), orderId);
    revalidateDocumentPaths(`/b/${businessId}/sales/invoices`, invoiceId);
    return { invoiceId };
  } catch (error) {
    if (error instanceof OrderInvoicingError) return { error: error.message };
    return { error: actionErrorMessage(error, "Failed to convert order to invoice.") };
  }
}

/** What the convert dialog's choice comes to (net, VAT, total); an error message the person can act on otherwise. */
export async function previewSalesOrderInvoiceAction(businessId: string, orderId: string, choice: OrderInvoiceChoice) {
  try {
    const { user } = await requirePermission(businessId, "sales", "view");
    if (!["remaining", "percentage", "amount"].includes(choice?.mode)) return { error: "Choose how much to invoice." };
    return { preview: previewInvoiceFromSalesOrder(businessId, user.id, orderId, choice) };
  } catch (error) {
    if (error instanceof OrderInvoicingError) return { error: error.message };
    return { error: actionErrorMessage(error, "The amount could not be worked out.") };
  }
}

export async function createSalesOrderRevisionAction(businessId: string, orderId: string) {
  try {
    const { user } = await requirePermission(businessId, "sales", "create");
    const newOrderId = createSalesOrderRevision(businessId, user.id, orderId);
    revalidateDocumentPaths(ordersPath(businessId), orderId);
    return { orderId: newOrderId };
  } catch (error) {
    return { error: actionErrorMessage(error, "Failed to create order revision.") };
  }
}

export async function duplicateSalesOrderAction(businessId: string, orderId: string) {
  let userId: string;
  let newOrderId: string;
  try {
    const { user } = await requirePermission(businessId, "sales", "create");
    userId = user.id;
    const orderData = getSalesOrder(businessId, user.id, orderId);
    if (!orderData) return { error: "Sales order not found." };
    const { order } = orderData;
    const minorUnit = documentCurrencyMinorUnit(getBusinessDb(businessId, user.id).sqlite, order.currencyCode);
    newOrderId = saveSalesOrder(businessId, user.id, {
      customerId: order.customerId,
      projectId: order.projectId || "",
      amountsIncludeTax: Boolean(order.amountsIncludeTax),
      ...documentDiscountInputOf(order),
      ...documentSectionsInputOf(order),
      date: getBusinessTodayIso(),
      expectedDate: "",
      // A new order comes with its own customer PO.
      reference: "",
      salesQuoteId: "",
      notes: order.notes || "",
      terms: order.terms || "",
      ...exchangeRateToInput(getBusinessDb(businessId, user.id).sqlite, order, "Base"),
      lines: pricedLinesToInput(orderData.lines, order.currencyCode, { minorUnit, customFields: true }),
    }, "draft");
  } catch (error) {
    return { error: actionErrorMessage(error, "The sales order could not be duplicated.") };
  }
  revalidateDocumentPaths(ordersPath(businessId), newOrderId);
  copyDocumentTemplate(businessId, userId, "sales-order", orderId, newOrderId);
  copyHeaderCustomFields(businessId, userId, "sales-order", orderId, newOrderId);
  redirect(`${ordersPath(businessId)}/${newOrderId}/edit?notice=${COPIED_NOTICE}`);
}

export async function makeSalesOrderRevisionCurrentAction(businessId: string, revisionId: string) {
  try {
    const { user } = await requirePermission(businessId, "sales", "edit");
    makeSalesOrderRevisionCurrent(businessId, user.id, revisionId);
    revalidateDocumentPaths(ordersPath(businessId), revisionId);
    return {};
  } catch (error) {
    return { error: actionErrorMessage(error, "The revision could not be made current.") };
  }
}
