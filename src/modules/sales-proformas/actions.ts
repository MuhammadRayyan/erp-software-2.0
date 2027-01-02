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
import { salesProformaInputSchema } from "./proforma-input";
import {
  cancelSalesProforma,
  deleteSalesProforma,
  getSalesProforma,
  issueSalesProforma,
  reopenSalesProforma,
  saveSalesProforma,
  type SalesProformaIntent,
} from "./proforma-service";

export type SalesProformaActionResult = { error?: string; fieldErrors?: Record<string, string[]> };

const proformasPath = (businessId: string) => `/b/${businessId}/sales/proformas`;

export async function saveSalesProformaAction(
  businessId: string,
  proformaId: string | null,
  input: unknown,
  intent: SalesProformaIntent,
  afterSave: "view" | "new" | "email" = "view",
): Promise<SalesProformaActionResult> {
  let id: string;
  let before: string | undefined;
  try {
    const { user } = await requireSavePermission(businessId, "sales", proformaId, intent);
    const parsed = salesProformaInputSchema.safeParse(input);
    if (!parsed.success) return { error: "Check the pro forma invoice fields and lines.", fieldErrors: formatZodFieldErrors(parsed.error) };
    const dates = laterDateRefusal(businessId, user.id, "sales_proformas", proformaId, parsed.data);
    if (dates) return dates;
    before = proformaId ? getSalesProforma(businessId, user.id, proformaId)?.proforma.documentStatus : undefined;
    id = saveSalesProforma(businessId, user.id, parsed.data, intent, proformaId ?? undefined);
  } catch (error) {
    return { error: actionErrorMessage(error, "The pro forma invoice could not be saved."), fieldErrors: actionFieldErrors(error) };
  }
  const notice = documentNotice("Pro forma invoice", before, intent === "issue" ? "issued" : "draft", "issued");
  revalidateDocumentPaths(proformasPath(businessId), proformaId, id);
  if (!proformaId && afterSave === "new") redirect(`${proformasPath(businessId)}/new?notice=${encodeURIComponent(notice)}&fresh=${Date.now()}`);
  return openSaved(businessId, { path: `${proformasPath(businessId)}/${id}`, notice, created: !proformaId, params: afterSave === "email" ? { composeEmail: 1 } : undefined });
}

async function runStatusAction(businessId: string, proformaId: string, action: "reopen" | "cancel" | "delete") {
  try {
    const { user } = action === "delete" ? await requireDeleteDraftPermission(businessId, "sales", proformaId) : await requirePermission(businessId, "sales", action === "reopen" ? "edit" : "delete");
    if (action === "reopen") reopenSalesProforma(businessId, user.id, proformaId);
    else if (action === "cancel") cancelSalesProforma(businessId, user.id, proformaId);
    else deleteSalesProforma(businessId, user.id, proformaId);
    revalidateDocumentPaths(proformasPath(businessId), proformaId);
    return {};
  } catch (error) {
    return { error: actionErrorMessage(error, "The pro forma invoice could not be updated.") };
  }
}

export async function issueSalesProformaAction(businessId: string, proformaId: string) {
  try {
    const { user } = await requirePermission(businessId, "sales", "approve");
    issueSalesProforma(businessId, user.id, proformaId);
    revalidateDocumentPaths(proformasPath(businessId), proformaId);
    return {};
  } catch (error) {
    return { error: actionErrorMessage(error, "The pro forma invoice could not be issued.") };
  }
}

export async function reopenSalesProformaAction(businessId: string, proformaId: string) {
  return runStatusAction(businessId, proformaId, "reopen");
}

export async function cancelSalesProformaAction(businessId: string, proformaId: string) {
  return runStatusAction(businessId, proformaId, "cancel");
}

export async function deleteSalesProformaAction(businessId: string, proformaId: string) {
  return runStatusAction(businessId, proformaId, "delete");
}

export async function duplicateSalesProformaAction(businessId: string, proformaId: string) {
  let userId: string;
  let newId: string;
  try {
    const { user } = await requirePermission(businessId, "sales", "create");
    userId = user.id;
    const record = getSalesProforma(businessId, user.id, proformaId);
    if (!record) return { error: "Pro forma invoice not found." };
    const { proforma } = record;
    const minorUnit = documentCurrencyMinorUnit(getBusinessDb(businessId, user.id).sqlite, proforma.currencyCode);
    newId = saveSalesProforma(businessId, user.id, {
      customerId: proforma.customerId,
      projectId: proforma.projectId || "",
      // A copy is a new request: the order and quote stay, the invoice does not.
      salesOrderId: proforma.salesOrderId ?? "",
      salesQuoteId: proforma.salesQuoteId ?? "",
      amountsIncludeTax: Boolean(proforma.amountsIncludeTax),
      ...documentDiscountInputOf(proforma),
      ...documentSectionsInputOf(proforma),
      requestMode: proforma.requestMode,
      requestValue: proforma.requestValue,
      requestIncludesVat: proforma.requestIncludesVat,
      showFullValue: proforma.showFullValue,
      date: getBusinessTodayIso(),
      expectedDate: sameValidity(proforma.proformaDate, proforma.expiryDate),
      // A PO number is given for one job; the copy waits for its own.
      reference: "",

      notes: proforma.notes || "",
      terms: proforma.terms || "",
      ...exchangeRateToInput(getBusinessDb(businessId, user.id).sqlite, proforma, "Base"),
      lines: pricedLinesToInput(record.lines, proforma.currencyCode, { minorUnit, customFields: true }),
    }, "draft", undefined, { copiedCurrency: proforma.currencyCode });
  } catch (error) {
    return { error: actionErrorMessage(error, "The pro forma invoice could not be duplicated.") };
  }
  revalidateDocumentPaths(proformasPath(businessId), newId);
  copyDocumentTemplate(businessId, userId, "sales-proforma", proformaId, newId);
  copyHeaderCustomFields(businessId, userId, "sales-proforma", proformaId, newId);
  redirect(`${proformasPath(businessId)}/${newId}/edit?notice=${COPIED_NOTICE}`);
}
