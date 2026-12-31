"use server";

import { laterDateRefusal } from "@/modules/documents/engine/later-date";
import { openSaved } from "@/lib/open-saved";
import { COPIED_NOTICE, documentNotice } from "@/lib/saved-notice";
import { actionFieldErrors } from "@/lib/action-result";

import { redirect } from "next/navigation";
import { copyDocumentTemplate } from "@/modules/document-templates/template-service";
import { copyHeaderCustomFields } from "@/modules/documents/document-extras";
import { requirePermission, requireSavePermission, requireDeleteDraftPermission } from "@/core/permissions/require-module";
import { salesQuoteInputSchema } from "./quote-input";
import { cancelSalesQuote, closeSalesQuote, declineSalesQuote, reopenSalesQuote, makeSalesQuoteRevisionCurrent, createSalesQuoteRevision, deleteSalesQuote, getSalesQuote, issueSalesQuote, saveSalesQuote, type SalesQuoteIntent } from "./quote-service";
import { getBusinessDb } from "@/core/db/business";
import { getBusinessTodayIso } from "@/core/format";
import { documentSectionsInputOf } from "@/modules/document-sections/sections";
import { formatZodFieldErrors } from "@/lib/zod-errors";
import {
  actionErrorMessage,
  documentCurrencyMinorUnit,
  exchangeRateToInput,
  pricedLinesToInput,
  sameValidity,
  revalidateDocumentPaths,
} from "@/modules/documents/engine/document-action-helpers";
import { documentDiscountInputOf } from "@/modules/accounting/calculations/document-pricing";

export type SalesQuoteActionResult = { error?: string; fieldErrors?: Record<string, string[]> };

const quotesPath = (businessId: string) => `/b/${businessId}/sales/quotes`;

export async function saveSalesQuoteAction(
  businessId: string,
  quoteId: string | null,
  input: unknown,
  intent: SalesQuoteIntent,
  afterSave: "view" | "new" | "email" = "view",
): Promise<SalesQuoteActionResult> {
  let id: string;
  let before: string | undefined;
  try {
    const { user } = await requireSavePermission(businessId, "sales", quoteId, intent);
    const parsed = salesQuoteInputSchema.safeParse(input);
    if (!parsed.success) return { error: "Check the sales quote fields and lines.", fieldErrors: formatZodFieldErrors(parsed.error) };
    const dates = laterDateRefusal(businessId, user.id, "sales_quotes", quoteId, parsed.data);
    if (dates) return dates;
    before = quoteId ? getSalesQuote(businessId, user.id, quoteId)?.quote.documentStatus : undefined;
    id = saveSalesQuote(businessId, user.id, parsed.data, intent, quoteId ?? undefined);
  } catch (error) { return { error: actionErrorMessage(error, "The sales quote could not be saved."), fieldErrors: actionFieldErrors(error) }; }
  const notice = documentNotice("Sales quote", before, intent === "issue" ? "issued" : "draft", "issued");
  revalidateDocumentPaths(quotesPath(businessId), quoteId, id);
  if (!quoteId && afterSave === "new") {
    redirect(`${quotesPath(businessId)}/new?notice=${encodeURIComponent(notice)}&fresh=${Date.now()}`);
  }
  return openSaved(businessId, { path: `${quotesPath(businessId)}/${id}`, notice, created: !quoteId, params: afterSave === "email" ? { composeEmail: 1 } : undefined });
}

async function runStatusAction(businessId: string, quoteId: string, action: "close" | "decline" | "reopen" | "cancel" | "delete") {
  let currentId: string | undefined;
  try {
    const { user } = action === "delete" ? await requireDeleteDraftPermission(businessId, "sales", quoteId) : await requirePermission(businessId, "sales", action === "cancel" ? "delete" : "edit");
    if (action === "close") closeSalesQuote(businessId, user.id, quoteId);
    else if (action === "decline") declineSalesQuote(businessId, user.id, quoteId);
    else if (action === "reopen") reopenSalesQuote(businessId, user.id, quoteId);
    else if (action === "cancel") cancelSalesQuote(businessId, user.id, quoteId);
    // Of a draft revision: the version that is in force.
    else currentId = deleteSalesQuote(businessId, user.id, quoteId);
    revalidateDocumentPaths(quotesPath(businessId), quoteId);
    return { currentId };
  } catch (error) { return { error: actionErrorMessage(error, "The sales quote could not be updated."), fieldErrors: actionFieldErrors(error) }; }
}

export async function issueSalesQuoteAction(businessId: string, quoteId: string) {
  try {
    const { user } = await requirePermission(businessId, "sales", "approve");
    issueSalesQuote(businessId, user.id, quoteId);
    revalidateDocumentPaths(quotesPath(businessId), quoteId);
    return {};
  } catch (error) {
    return { error: actionErrorMessage(error, "The sales quote could not be issued.") };
  }
}

export async function closeSalesQuoteAction(businessId: string, quoteId: string) {
  return runStatusAction(businessId, quoteId, "close");
}

export async function declineSalesQuoteAction(businessId: string, quoteId: string) {
  return runStatusAction(businessId, quoteId, "decline");
}

export async function reopenSalesQuoteAction(businessId: string, quoteId: string) {
  return runStatusAction(businessId, quoteId, "reopen");
}

export async function cancelSalesQuoteAction(businessId: string, quoteId: string) {
  return runStatusAction(businessId, quoteId, "cancel");
}

export async function deleteSalesQuoteAction(businessId: string, quoteId: string) {
  return runStatusAction(businessId, quoteId, "delete");
}

export async function createSalesQuoteRevisionAction(businessId: string, quoteId: string) {
  try {
    const { user } = await requirePermission(businessId, "sales", "create");
    const newQuoteId = createSalesQuoteRevision(businessId, user.id, quoteId);
    revalidateDocumentPaths(quotesPath(businessId), quoteId, newQuoteId);
    return { quoteId: newQuoteId };
  } catch (error) {
    return { error: actionErrorMessage(error, "Failed to create quote revision.") };
  }
}

export async function duplicateSalesQuoteAction(businessId: string, quoteId: string) {
  let userId: string;
  let newQuoteId: string;
  try {
    const { user } = await requirePermission(businessId, "sales", "create");
    userId = user.id;
    const quoteData = getSalesQuote(businessId, user.id, quoteId);
    if (!quoteData) return { error: "Sales quote not found." };
    const { quote } = quoteData;
    const minorUnit = documentCurrencyMinorUnit(getBusinessDb(businessId, user.id).sqlite, quote.currencyCode);
    newQuoteId = saveSalesQuote(businessId, user.id, {
      customerId: quote.customerId,
      projectId: quote.projectId || "",
      amountsIncludeTax: Boolean(quote.amountsIncludeTax),
      ...documentDiscountInputOf(quote),
      ...documentSectionsInputOf(quote),
      date: getBusinessTodayIso(),
      expectedDate: sameValidity(quote.quoteDate, quote.expiryDate),
      reference: quote.reference || "",
      notes: quote.notes || "",
      terms: quote.terms || "",
      ...exchangeRateToInput(getBusinessDb(businessId, user.id).sqlite, quote, "Base"),
      lines: pricedLinesToInput(quoteData.lines, quote.currencyCode, { minorUnit, customFields: true }),
    }, "draft", undefined, { copiedCurrency: quote.currencyCode });
  } catch (error) {
    return { error: actionErrorMessage(error, "The sales quote could not be duplicated.") };
  }
  revalidateDocumentPaths(quotesPath(businessId), newQuoteId);
  copyDocumentTemplate(businessId, userId, "sales-quote", quoteId, newQuoteId);
  copyHeaderCustomFields(businessId, userId, "sales-quote", quoteId, newQuoteId);
  redirect(`${quotesPath(businessId)}/${newQuoteId}/edit?notice=${COPIED_NOTICE}`);
}

export async function makeSalesQuoteRevisionCurrentAction(businessId: string, revisionId: string) {
  try {
    const { user } = await requirePermission(businessId, "sales", "edit");
    makeSalesQuoteRevisionCurrent(businessId, user.id, revisionId);
    revalidateDocumentPaths(quotesPath(businessId), revisionId);
    return {};
  } catch (error) {
    return { error: actionErrorMessage(error, "The revision could not be made current.") };
  }
}
