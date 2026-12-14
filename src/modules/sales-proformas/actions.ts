"use server";

import { redirect } from "next/navigation";
import { actionFieldErrors } from "@/lib/action-result";
import { formatZodFieldErrors } from "@/lib/zod-errors";
import { requirePermission, requireSavePermission } from "@/core/permissions/require-module";
import { getBusinessDb } from "@/core/db/business";
import { getBusinessTodayIso } from "@/core/format";
import { copyDocumentTemplate } from "@/modules/document-templates/template-service";
import { copyHeaderCustomFields } from "@/modules/documents/document-extras";
import { documentSectionsInputOf } from "@/modules/document-sections/sections";
import { documentDiscountInputOf } from "@/modules/accounting/calculations/document-pricing";
import { actionErrorMessage, documentCurrencyMinorUnit, exchangeRateToInput, pricedLinesToInput, revalidateDocumentPaths } from "@/modules/documents/engine/document-action-helpers";
import type { OrderInvoiceChoice } from "@/modules/documents/engine/order-invoicing";
import { salesProformaInputSchema } from "./proforma-input";
import {
  cancelSalesProforma,
  createInvoiceFromSalesProforma,
  deleteSalesProforma,
  getSalesProforma,
  issueSalesProforma,
  markSalesProformaInvoiced,
  previewInvoiceFromSalesProforma,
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
  let wasIssued = false;
  try {
    const { user } = await requireSavePermission(businessId, "sales", proformaId, intent);
    const parsed = salesProformaInputSchema.safeParse(input);
    if (!parsed.success) return { error: "Check the pro forma invoice fields and lines.", fieldErrors: formatZodFieldErrors(parsed.error) };
    wasIssued = Boolean(proformaId && getSalesProforma(businessId, user.id, proformaId)?.proforma.documentStatus !== "draft");
    id = saveSalesProforma(businessId, user.id, parsed.data, intent, proformaId ?? undefined);
  } catch (error) {
    return { error: actionErrorMessage(error, "The pro forma invoice could not be saved."), fieldErrors: actionFieldErrors(error) };
  }
  const notice = wasIssued ? "Changes saved" : intent === "issue" ? "Pro forma invoice issued" : "Draft saved";
  revalidateDocumentPaths(proformasPath(businessId), proformaId, id);
  if (!proformaId && afterSave === "new") redirect(`${proformasPath(businessId)}/new?notice=${encodeURIComponent(notice)}&fresh=${Date.now()}`);
  if (afterSave === "email") redirect(`${proformasPath(businessId)}/${id}?composeEmail=1&notice=${encodeURIComponent(notice)}`);
  redirect(`${proformasPath(businessId)}/${id}?notice=${encodeURIComponent(notice)}`);
}

async function runStatusAction(businessId: string, proformaId: string, action: "invoiced" | "reopen" | "cancel" | "delete") {
  try {
    const { user } = await requirePermission(businessId, "sales", action === "invoiced" || action === "reopen" ? "edit" : "delete");
    if (action === "invoiced") markSalesProformaInvoiced(businessId, user.id, proformaId);
    else if (action === "reopen") reopenSalesProforma(businessId, user.id, proformaId);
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

export async function markSalesProformaInvoicedAction(businessId: string, proformaId: string) {
  return runStatusAction(businessId, proformaId, "invoiced");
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

/** What the invoice copied from the pro forma would come to (the dialog's figures). */
export async function previewSalesProformaInvoiceAction(businessId: string, proformaId: string, choice: OrderInvoiceChoice) {
  try {
    const { user } = await requirePermission(businessId, "sales", "create");
    return { preview: previewInvoiceFromSalesProforma(businessId, user.id, proformaId, choice) };
  } catch (error) {
    return { error: actionErrorMessage(error, "The invoice could not be worked out.") };
  }
}

export async function copySalesProformaToInvoiceAction(businessId: string, proformaId: string, choice: OrderInvoiceChoice) {
  try {
    const { user } = await requirePermission(businessId, "sales", "create");
    const invoiceId = createInvoiceFromSalesProforma(businessId, user.id, proformaId, choice);
    revalidateDocumentPaths(proformasPath(businessId), proformaId);
    revalidateDocumentPaths(`/b/${businessId}/sales/invoices`, invoiceId);
    return { invoiceId };
  } catch (error) {
    return { error: actionErrorMessage(error, "The invoice could not be created.") };
  }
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
      expectedDate: "",
      reference: proforma.reference || "",

      notes: proforma.notes || "",
      terms: proforma.terms || "",
      ...exchangeRateToInput(proforma, "Base"),
      lines: pricedLinesToInput(record.lines, proforma.currencyCode, { minorUnit, customFields: true }),
    }, "draft");
  } catch (error) {
    return { error: actionErrorMessage(error, "The pro forma invoice could not be duplicated.") };
  }
  revalidateDocumentPaths(proformasPath(businessId), newId);
  copyDocumentTemplate(businessId, userId, "sales-proforma", proformaId, newId);
  copyHeaderCustomFields(businessId, userId, "sales-proforma", proformaId, newId);
  redirect(`${proformasPath(businessId)}/${newId}?notice=Pro forma invoice duplicated as draft`);
}
