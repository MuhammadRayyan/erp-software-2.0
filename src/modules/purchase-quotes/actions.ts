"use server";

import { laterDateRefusal } from "@/modules/documents/engine/later-date";
import { openSaved } from "@/lib/open-saved";
import { COPIED_NOTICE, documentNotice } from "@/lib/saved-notice";
import { actionFieldErrors } from "@/lib/action-result";

import { redirect } from "next/navigation";
import { copyDocumentTemplate } from "@/modules/document-templates/template-service";
import { copyHeaderCustomFields } from "@/modules/documents/document-extras";
import { requireSavePermission, requirePermission, requireDeleteDraftPermission } from "@/core/permissions/require-module";
import { purchaseQuoteInputSchema } from "./purchase-quote-input";
import {
  cancelPurchaseQuote,
  closePurchaseQuote,
  declinePurchaseQuote,
  reopenPurchaseQuote,
  makePurchaseQuoteRevisionCurrent, createPurchaseQuoteRevision,
  deletePurchaseQuote,
  getPurchaseQuote,
  issuePurchaseQuote,
  savePurchaseQuote,
  type PurchaseQuoteIntent,
} from "./purchase-quote-service";
import { getBusinessTodayIso } from "@/core/format";
import { getBusinessDb } from "@/core/db/business";
import { formatZodFieldErrors } from "@/lib/zod-errors";
import {
  actionErrorMessage,
  documentCurrencyMinorUnit,
  exchangeRateToInput,
  pricedLinesToInput,
  sameValidity,
  recordStatus,
  revalidateDocumentPaths,
} from "@/modules/documents/engine/document-action-helpers";
import { documentDiscountInputOf } from "@/modules/accounting/calculations/document-pricing";
import { documentSectionsInputOf } from "@/modules/document-sections/sections";

export type PurchaseQuoteActionResult = { error?: string; fieldErrors?: Record<string, string[]> };

const quotesPath = (businessId: string) => `/b/${businessId}/purchases/quotes`;

export async function savePurchaseQuoteAction(
  businessId: string,
  quoteId: string | null,
  input: unknown,
  intent: PurchaseQuoteIntent,
  afterSave: "view" | "new" = "view",
): Promise<PurchaseQuoteActionResult> {
  let id: string;
  let before: string | undefined;
  try {
    const { user } = await requireSavePermission(businessId, "purchases", quoteId, intent);
    const parsed = purchaseQuoteInputSchema.safeParse(input);
    if (!parsed.success) {
      return { error: "Check the purchase quote fields and lines.", fieldErrors: formatZodFieldErrors(parsed.error) };
    }
    const dates = laterDateRefusal(businessId, user.id, "purchase_quotes", quoteId, parsed.data);
    if (dates) return dates;
    before = recordStatus(businessId, user.id, "purchase_quotes", quoteId);
    id = savePurchaseQuote(businessId, user.id, parsed.data, intent, quoteId ?? undefined);
  } catch (error) {
    return { error: actionErrorMessage(error, "The purchase quote could not be saved."), fieldErrors: actionFieldErrors(error) };
  }
  const notice = documentNotice("Purchase quote", before, intent === "issue" ? "issued" : "draft", "issued");
  revalidateDocumentPaths(quotesPath(businessId), quoteId, id);
  if (!quoteId && afterSave === "new") {
    redirect(`${quotesPath(businessId)}/new?notice=${encodeURIComponent(notice)}&fresh=${Date.now()}`);
  }
  return openSaved(businessId, { path: `${quotesPath(businessId)}/${id}`, notice, created: !quoteId });
}

async function runStatusAction(businessId: string, quoteId: string, action: "close" | "decline" | "reopen" | "cancel" | "delete") {
  let currentId: string | undefined;
  try {
    const { user } = action === "delete" ? await requireDeleteDraftPermission(businessId, "purchases", quoteId) : await requirePermission(businessId, "purchases", action === "cancel" ? "delete" : "edit");
    if (action === "close") closePurchaseQuote(businessId, user.id, quoteId);
    else if (action === "decline") declinePurchaseQuote(businessId, user.id, quoteId);
    else if (action === "reopen") reopenPurchaseQuote(businessId, user.id, quoteId);
    else if (action === "cancel") cancelPurchaseQuote(businessId, user.id, quoteId);
    // Of a draft revision: the version that is in force.
    else currentId = deletePurchaseQuote(businessId, user.id, quoteId);
    revalidateDocumentPaths(quotesPath(businessId), quoteId);
    return { currentId };
  } catch (error) {
    return { error: actionErrorMessage(error, "The purchase quote could not be updated."), fieldErrors: actionFieldErrors(error) };
  }
}

export async function issuePurchaseQuoteAction(businessId: string, quoteId: string) {
  try {
    const { user } = await requirePermission(businessId, "purchases", "approve");
    issuePurchaseQuote(businessId, user.id, quoteId);
    revalidateDocumentPaths(quotesPath(businessId), quoteId);
    return {};
  } catch (error) {
    return { error: actionErrorMessage(error, "The purchase quote could not be issued.") };
  }
}

export async function closePurchaseQuoteAction(businessId: string, quoteId: string) {
  return runStatusAction(businessId, quoteId, "close");
}

export async function declinePurchaseQuoteAction(businessId: string, quoteId: string) {
  return runStatusAction(businessId, quoteId, "decline");
}

export async function reopenPurchaseQuoteAction(businessId: string, quoteId: string) {
  return runStatusAction(businessId, quoteId, "reopen");
}

export async function cancelPurchaseQuoteAction(businessId: string, quoteId: string) {
  return runStatusAction(businessId, quoteId, "cancel");
}

export async function deletePurchaseQuoteAction(businessId: string, quoteId: string) {
  return runStatusAction(businessId, quoteId, "delete");
}

export async function createPurchaseQuoteRevisionAction(businessId: string, quoteId: string) {
  try {
    const { user } = await requirePermission(businessId, "purchases", "create");
    const newQuoteId = createPurchaseQuoteRevision(businessId, user.id, quoteId);
    revalidateDocumentPaths(quotesPath(businessId), quoteId, newQuoteId);
    return { quoteId: newQuoteId };
  } catch (error) {
    return { error: actionErrorMessage(error, "Failed to create quote revision.") };
  }
}

export async function duplicatePurchaseQuoteAction(businessId: string, quoteId: string) {
  let userId: string;
  let newQuoteId: string;
  try {
    const { user } = await requirePermission(businessId, "purchases", "create");
    userId = user.id;
    const quoteData = getPurchaseQuote(businessId, user.id, quoteId);
    if (!quoteData) return { error: "Purchase quote not found." };
    const { quote } = quoteData;
    const minorUnit = documentCurrencyMinorUnit(getBusinessDb(businessId, user.id).sqlite, quote.currencyCode);
    newQuoteId = savePurchaseQuote(businessId, user.id, {
      supplierId: quote.supplierId,
      projectId: quote.projectId || "",
      amountsIncludeTax: Boolean(quote.amountsIncludeTax),
      ...documentDiscountInputOf(quote),
      ...documentSectionsInputOf(quote),
      date: getBusinessTodayIso(),
      expiryDate: sameValidity(quote.quoteDate, quote.expiryDate),
      // The supplier's number belongs to one paper of his, not to its copy.
      reference: "",
      notes: quote.notes || "",
      terms: quote.terms || "",
      ...exchangeRateToInput(getBusinessDb(businessId, user.id).sqlite, quote, "Base"),
      lines: pricedLinesToInput(quoteData.lines, quote.currencyCode, { minorUnit, customFields: true }),
    }, "draft", undefined, { copiedCurrency: quote.currencyCode });
  } catch (error) {
    return { error: actionErrorMessage(error, "The purchase quote could not be duplicated.") };
  }
  revalidateDocumentPaths(quotesPath(businessId), newQuoteId);
  copyDocumentTemplate(businessId, userId, "purchase-quote", quoteId, newQuoteId);
  copyHeaderCustomFields(businessId, userId, "purchase-quote", quoteId, newQuoteId);
  redirect(`${quotesPath(businessId)}/${newQuoteId}/edit?notice=${COPIED_NOTICE}`);
}

export async function makePurchaseQuoteRevisionCurrentAction(businessId: string, revisionId: string) {
  try {
    const { user } = await requirePermission(businessId, "purchases", "edit");
    makePurchaseQuoteRevisionCurrent(businessId, user.id, revisionId);
    revalidateDocumentPaths(quotesPath(businessId), revisionId);
    return {};
  } catch (error) {
    return { error: actionErrorMessage(error, "The revision could not be made current.") };
  }
}
