"use server";

import { laterDateRefusal } from "@/modules/documents/engine/later-date";
import { openSaved } from "@/lib/open-saved";
import { COPIED_NOTICE, documentNotice } from "@/lib/saved-notice";
import { redirect } from "next/navigation";
import { actionFieldErrors } from "@/lib/action-result";
import { formatZodFieldErrors } from "@/lib/zod-errors";
import { requirePermission, requireSavePermission, requireDeleteDraftPermission } from "@/core/permissions/require-module";
import { getBusinessDb } from "@/core/db/business";
import { getBusinessTodayIso } from "@/core/format";
import { copyDocumentTemplate } from "@/modules/document-templates/template-service";
import { copyHeaderCustomFields } from "@/modules/documents/document-extras";
import { documentSectionsInputOf } from "@/modules/document-sections/sections";
import { documentDiscountInputOf } from "@/modules/accounting/calculations/document-pricing";
import { actionErrorMessage, documentCurrencyMinorUnit, exchangeRateToInput, pricedLinesToInput, sameValidity, revalidateDocumentPaths } from "@/modules/documents/engine/document-action-helpers";
import type { OrderInvoiceChoice } from "@/modules/documents/engine/order-invoicing";
import { purchaseProformaInputSchema } from "./proforma-input";
import {
  cancelPurchaseProforma,
  deletePurchaseProforma,
  getPurchaseProforma,
  issuePurchaseProforma,
  reopenPurchaseProforma,
  previewBillFromPurchaseProforma,
  purchaseProformaBillInput,
  savePurchaseProforma,
  type PurchaseProformaIntent,
} from "./proforma-service";

export type PurchaseProformaActionResult = { error?: string; fieldErrors?: Record<string, string[]> };

const proformasPath = (businessId: string) => `/b/${businessId}/purchases/proformas`;

export async function savePurchaseProformaAction(
  businessId: string,
  proformaId: string | null,
  input: unknown,
  intent: PurchaseProformaIntent,
  afterSave: "view" | "new" | "email" = "view",
): Promise<PurchaseProformaActionResult> {
  let id: string;
  let before: string | undefined;
  try {
    const { user } = await requireSavePermission(businessId, "purchases", proformaId, intent);
    const parsed = purchaseProformaInputSchema.safeParse(input);
    if (!parsed.success) return { error: "Check the supplier pro forma fields and lines.", fieldErrors: formatZodFieldErrors(parsed.error) };
    const dates = laterDateRefusal(businessId, user.id, "purchase_proformas", proformaId, parsed.data);
    if (dates) return dates;
    before = proformaId ? getPurchaseProforma(businessId, user.id, proformaId)?.proforma.documentStatus : undefined;
    id = savePurchaseProforma(businessId, user.id, parsed.data, intent, proformaId ?? undefined);
  } catch (error) {
    return { error: actionErrorMessage(error, "The supplier pro forma could not be saved."), fieldErrors: actionFieldErrors(error) };
  }
  const notice = documentNotice("Supplier pro forma", before, intent === "issue" ? "issued" : "draft", "issued");
  revalidateDocumentPaths(proformasPath(businessId), proformaId, id);
  if (!proformaId && afterSave === "new") redirect(`${proformasPath(businessId)}/new?notice=${encodeURIComponent(notice)}&fresh=${Date.now()}`);
  return openSaved(businessId, { path: `${proformasPath(businessId)}/${id}`, notice, created: !proformaId, params: afterSave === "email" ? { composeEmail: 1 } : undefined });
}

async function runStatusAction(businessId: string, proformaId: string, action: "reopen" | "cancel" | "delete") {
  try {
    const { user } = action === "delete" ? await requireDeleteDraftPermission(businessId, "purchases", proformaId) : await requirePermission(businessId, "purchases", action === "reopen" ? "edit" : "delete");
    if (action === "reopen") reopenPurchaseProforma(businessId, user.id, proformaId);
    else if (action === "cancel") cancelPurchaseProforma(businessId, user.id, proformaId);
    else deletePurchaseProforma(businessId, user.id, proformaId);
    revalidateDocumentPaths(proformasPath(businessId), proformaId);
    return {};
  } catch (error) {
    return { error: actionErrorMessage(error, "The supplier pro forma could not be updated.") };
  }
}

export async function issuePurchaseProformaAction(businessId: string, proformaId: string) {
  try {
    const { user } = await requirePermission(businessId, "purchases", "approve");
    issuePurchaseProforma(businessId, user.id, proformaId);
    revalidateDocumentPaths(proformasPath(businessId), proformaId);
    return {};
  } catch (error) {
    return { error: actionErrorMessage(error, "The supplier pro forma could not be issued.") };
  }
}

export async function reopenPurchaseProformaAction(businessId: string, proformaId: string) {
  return runStatusAction(businessId, proformaId, "reopen");
}

export async function cancelPurchaseProformaAction(businessId: string, proformaId: string) {
  return runStatusAction(businessId, proformaId, "cancel");
}

export async function deletePurchaseProformaAction(businessId: string, proformaId: string) {
  return runStatusAction(businessId, proformaId, "delete");
}

/** What the purchase invoice copied from the supplier pro forma would come to (the dialog's figures). */
export async function previewPurchaseProformaInvoiceAction(businessId: string, proformaId: string, choice: OrderInvoiceChoice) {
  try {
    const { user } = await requirePermission(businessId, "purchases", "create");
    return { preview: previewBillFromPurchaseProforma(businessId, user.id, proformaId, choice) };
  } catch (error) {
    return { error: actionErrorMessage(error, "The purchase invoice could not be worked out.") };
  }
}

/**
 * Opens the purchase invoice form filled in from the supplier pro forma (the
 * supplier's invoice number is entered there before saving; the pro forma then
 * shows it as "copied to"). Checks the choice first.
 */
export async function copyPurchaseProformaToInvoiceAction(businessId: string, proformaId: string, choice: OrderInvoiceChoice) {
  try {
    const { user } = await requirePermission(businessId, "purchases", "create");
    purchaseProformaBillInput(businessId, user.id, proformaId, choice);
    const query = new URLSearchParams({ proformaId, part: choice.mode, value: choice.value ?? "", withVat: choice.amountIncludesVat ? "1" : "0" });
    return { href: `/b/${businessId}/purchases/invoices/new?${query.toString()}` };
  } catch (error) {
    return { error: actionErrorMessage(error, "The purchase invoice could not be prepared.") };
  }
}

export async function duplicatePurchaseProformaAction(businessId: string, proformaId: string) {
  let userId: string;
  let newId: string;
  try {
    const { user } = await requirePermission(businessId, "purchases", "create");
    userId = user.id;
    const record = getPurchaseProforma(businessId, user.id, proformaId);
    if (!record) return { error: "Supplier pro forma not found." };
    const { proforma } = record;
    const minorUnit = documentCurrencyMinorUnit(getBusinessDb(businessId, user.id).sqlite, proforma.currencyCode);
    newId = savePurchaseProforma(businessId, user.id, {
      supplierId: proforma.supplierId,
      projectId: proforma.projectId || "",
      // A copy is a new request: the order and quote stay, the invoice does not.
      purchaseOrderId: proforma.purchaseOrderId ?? "",
      purchaseQuoteId: proforma.purchaseQuoteId ?? "",
      amountsIncludeTax: Boolean(proforma.amountsIncludeTax),
      ...documentDiscountInputOf(proforma),
      ...documentSectionsInputOf(proforma),
      requestMode: proforma.requestMode,
      requestValue: proforma.requestValue,
      requestIncludesVat: proforma.requestIncludesVat,
      showFullValue: proforma.showFullValue,
      date: getBusinessTodayIso(),
      expectedDate: sameValidity(proforma.proformaDate, proforma.expiryDate),
      // The supplier's number belongs to one paper of his, not to its copy.
      reference: "",

      notes: proforma.notes || "",
      terms: proforma.terms || "",
      ...exchangeRateToInput(getBusinessDb(businessId, user.id).sqlite, proforma, "Base"),
      lines: pricedLinesToInput(record.lines, proforma.currencyCode, { minorUnit, customFields: true }),
    }, "draft");
  } catch (error) {
    return { error: actionErrorMessage(error, "The supplier pro forma could not be duplicated.") };
  }
  revalidateDocumentPaths(proformasPath(businessId), newId);
  copyDocumentTemplate(businessId, userId, "purchase-proforma", proformaId, newId);
  copyHeaderCustomFields(businessId, userId, "purchase-proforma", proformaId, newId);
  redirect(`${proformasPath(businessId)}/${newId}/edit?notice=${COPIED_NOTICE}`);
}
