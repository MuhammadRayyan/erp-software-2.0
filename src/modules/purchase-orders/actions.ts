"use server";

import { openSaved } from "@/lib/open-saved";
import { COPIED_NOTICE, documentNotice } from "@/lib/saved-notice";
import { actionFieldErrors } from "@/lib/action-result";

import { revalidatePath } from "next/cache";
import { copyDocumentTemplate } from "@/modules/document-templates/template-service";
import { copyHeaderCustomFields } from "@/modules/documents/document-extras";
import { redirect } from "next/navigation";
import { requireSavePermission, requirePermission, requirePostDraftPermission, requireDeleteDraftPermission } from "@/core/permissions/require-module";
import { purchaseOrderInputSchema } from "./purchase-order-input";
import { cancelPurchaseOrder, closePurchaseOrder, reopenPurchaseOrder, makePurchaseOrderRevisionCurrent, createPurchaseOrderRevision, deletePurchaseOrder, getPurchaseOrder, issuePurchaseOrder, purchaseOrderStatus, previewBillFromPurchaseOrder, savePurchaseOrder, type PurchaseOrderIntent } from "./purchase-order-service";
import type { OrderInvoiceChoice } from "@/modules/documents/engine/order-invoicing";
import { OrderInvoicingError } from "@/modules/documents/engine/order-invoicing-math";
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
import { documentSectionsInputOf } from "@/modules/document-sections/sections";

export type PurchaseOrderActionResult = { error?: string; fieldErrors?: Record<string, string[]>; orders?: { id: string; number: string; href: string }[] };

const ordersPath = (businessId: string) => `/b/${businessId}/purchases/orders`;

export async function savePurchaseOrderAction(businessId: string, orderId: string | null, input: unknown, intent: PurchaseOrderIntent, ordersKnown?: string[]): Promise<PurchaseOrderActionResult> {
  let userId: string;
  let id: string;
  let before: string | undefined;
  try {
    const { user } = await requireSavePermission(businessId, "purchases", orderId, intent);
    userId = user.id;
    const parsed = purchaseOrderInputSchema.safeParse(input);
    if (!parsed.success) return { error: "Check the purchase order fields and lines.", fieldErrors: formatZodFieldErrors(parsed.error) };
    before = orderId ? purchaseOrderStatus(businessId, user.id, orderId) : undefined;
    id = savePurchaseOrder(businessId, user.id, parsed.data, intent, orderId ?? undefined, { ordersKnown });
  } catch (error) { return sourceAlreadyUsed(businessId, error) ?? { error: actionErrorMessage(error, "The purchase order could not be saved."), fieldErrors: actionFieldErrors(error) }; }
  const status = purchaseOrderStatus(businessId, userId, id);
  const notice = documentNotice("Purchase order", before, status, "issued");
  revalidateDocumentPaths(ordersPath(businessId), orderId, id);
  revalidatePath(`/b/${businessId}/approvals`);
  revalidatePath(`/b/${businessId}/overview`);
  return openSaved(businessId, { path: `${ordersPath(businessId)}/${id}`, notice, created: !orderId });
}

async function runStatusAction(businessId: string, orderId: string, action: "close" | "reopen" | "cancel" | "delete") {
  let currentId: string | undefined;
  try {
    const { user } = action === "delete" ? await requireDeleteDraftPermission(businessId, "purchases", orderId) : await requirePermission(businessId, "purchases", action === "close" || action === "reopen" ? "edit" : "delete");
    if (action === "close") closePurchaseOrder(businessId, user.id, orderId);
    else if (action === "reopen") reopenPurchaseOrder(businessId, user.id, orderId);
    else if (action === "cancel") cancelPurchaseOrder(businessId, user.id, orderId);
    // Of a draft revision: the version that is in force.
    else currentId = deletePurchaseOrder(businessId, user.id, orderId);
    revalidateDocumentPaths(ordersPath(businessId), orderId);
    return { currentId };
  } catch (error) { return { error: actionErrorMessage(error, "The purchase order could not be updated."), fieldErrors: actionFieldErrors(error) }; }
}

export async function issuePurchaseOrderAction(
  businessId: string,
  orderId: string,
  intent: "issue" | "submit_approval" = "issue",
): Promise<{ error?: string; status?: "draft" | "pending_approval" | "issued" | "closed" | "cancelled" | "superseded" }> {
  try {
    const { user } = await requirePostDraftPermission(businessId, "purchases", intent);
    const status = issuePurchaseOrder(businessId, user.id, orderId, intent);
    revalidateDocumentPaths(ordersPath(businessId), orderId);
    revalidatePath(`/b/${businessId}/approvals`);
    revalidatePath(`/b/${businessId}/overview`);
    return { status };
  } catch (error) {
    return { error: actionErrorMessage(error, "The purchase order could not be issued.") };
  }
}

export async function closePurchaseOrderAction(businessId: string, orderId: string) {
  return runStatusAction(businessId, orderId, "close");
}

export async function reopenPurchaseOrderAction(businessId: string, orderId: string) {
  return runStatusAction(businessId, orderId, "reopen");
}

export async function cancelPurchaseOrderAction(businessId: string, orderId: string) {
  return runStatusAction(businessId, orderId, "cancel");
}

export async function deletePurchaseOrderAction(businessId: string, orderId: string) {
  return runStatusAction(businessId, orderId, "delete");
}

export async function createPurchaseOrderRevisionAction(businessId: string, orderId: string) {
  try {
    const { user } = await requirePermission(businessId, "purchases", "create");
    const newOrderId = createPurchaseOrderRevision(businessId, user.id, orderId);
    revalidateDocumentPaths(ordersPath(businessId), orderId);
    return { orderId: newOrderId };
  } catch (error) {
    return { error: actionErrorMessage(error, "Failed to create order revision.") };
  }
}

export async function duplicatePurchaseOrderAction(businessId: string, orderId: string) {
  let userId: string;
  let newOrderId: string;
  try {
    const { user } = await requirePermission(businessId, "purchases", "create");
    userId = user.id;
    const orderData = getPurchaseOrder(businessId, user.id, orderId);
    if (!orderData) return { error: "Purchase order not found." };
    const { order } = orderData;
    const minorUnit = documentCurrencyMinorUnit(getBusinessDb(businessId, user.id).sqlite, order.currencyCode);
    newOrderId = savePurchaseOrder(businessId, user.id, {
      supplierId: order.supplierId,
      projectId: order.projectId || "",
      amountsIncludeTax: Boolean(order.amountsIncludeTax),
      ...documentDiscountInputOf(order),
      ...documentSectionsInputOf(order),
      date: getBusinessTodayIso(),
      expectedDate: "",
      // The supplier's number belongs to one paper of his, not to its copy.
      reference: "",
      purchaseQuoteId: "",
      notes: order.notes || "",
      terms: order.terms || "",
      ...exchangeRateToInput(getBusinessDb(businessId, user.id).sqlite, order, "Base"),
      lines: pricedLinesToInput(orderData.lines, order.currencyCode, { minorUnit, customFields: true }),
    }, "draft");
  } catch (error) {
    return { error: actionErrorMessage(error, "The purchase order could not be duplicated.") };
  }
  revalidateDocumentPaths(ordersPath(businessId), newOrderId);
  copyDocumentTemplate(businessId, userId, "purchase-order", orderId, newOrderId);
  copyHeaderCustomFields(businessId, userId, "purchase-order", orderId, newOrderId);
  redirect(`${ordersPath(businessId)}/${newOrderId}/edit?notice=${COPIED_NOTICE}`);
}

export async function makePurchaseOrderRevisionCurrentAction(businessId: string, revisionId: string) {
  try {
    const { user } = await requirePermission(businessId, "purchases", "edit");
    makePurchaseOrderRevisionCurrent(businessId, user.id, revisionId);
    revalidateDocumentPaths(ordersPath(businessId), revisionId);
    return {};
  } catch (error) {
    return { error: actionErrorMessage(error, "The revision could not be made current.") };
  }
}

/** What the bill dialog's choice comes to (net, VAT, total); an error message the person can act on otherwise. */
export async function previewPurchaseOrderBillAction(businessId: string, orderId: string, choice: OrderInvoiceChoice) {
  try {
    const { user } = await requirePermission(businessId, "purchases", "view");
    if (!["remaining", "percentage", "amount"].includes(choice?.mode)) return { error: "Choose how much to invoice." };
    return { preview: previewBillFromPurchaseOrder(businessId, user.id, orderId, choice) };
  } catch (error) {
    if (error instanceof OrderInvoicingError) return { error: error.message };
    return { error: actionErrorMessage(error, "The amount could not be worked out.") };
  }
}
