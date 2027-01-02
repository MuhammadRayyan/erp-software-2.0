"use server";

import type { PermissionScope } from "@/core/permissions/module-access";
import { revalidatePath } from "next/cache";
import { getBusinessDb } from "@/core/db/business";
import { requirePermission } from "@/core/permissions/require-module";
import { actionErrorMessage, isRedirectError, type ActionResult } from "@/lib/action-result";
import { errorLinks, type DocumentLink } from "@/lib/document-links";
import { runBatch, type BatchActionResult } from "@/modules/shared/batch";
import { CANCELLED_TYPES, DELETABLE_TYPES, type CancelledType, type DeletableType } from "./deletable";
import { deleteCancelledDocument } from "./delete-cancelled-service";
import { deletePostedDocument } from "./delete-posted-service";
import { HISTORY_DOCUMENTS } from "./history-service";
import { getVoidDay } from "./void-day";
import type { VoidDayType, VoidDayView } from "./void-day-types";
import { formatDate } from "@/core/format";

function known(type: DeletableType) {
  if (!DELETABLE_TYPES.includes(type)) throw new Error("Unknown document.");
  return HISTORY_DOCUMENTS[type];
}

/** `day`: when it leaves the books; `cameBack`: the bank took the money back then. */
export async function deletePostedDocumentAction(businessId: string, type: DeletableType, id: string, options: { day?: string; cameBack?: boolean } = {}): Promise<ActionResult & { links?: DocumentLink[]; /** It stays as void: said instead of "deleted". */ done?: string }> {
  try {
    const { user } = await requirePermission(businessId, type === "bank_transaction" ? "expenses" : known(type).module, "delete");
    const day = deletePostedDocument(businessId, user.id, type, id, { day: options.day, cameBack: options.cameBack === true });
    // What it settled is open again, and the books have less: every page of the business may show it.
    revalidatePath(`/b/${businessId}`, "layout");
    return day ? { done: options.cameBack ? `It came back on ${formatDate(day)}` : `Taken out on ${formatDate(day)}` } : {};
  } catch (error) {
    if (isRedirectError(error)) throw error;
    return { error: actionErrorMessage(error, options.cameBack ? "It could not be saved." : "It could not be deleted."), links: errorLinks(error) };
  }
}

/** A cancelled invoice, note, delivery note, goods receipt or stock adjustment goes for good. */
export async function deleteCancelledDocumentAction(businessId: string, type: CancelledType, id: string): Promise<ActionResult & { links?: DocumentLink[] }> {
  try {
    if (!CANCELLED_TYPES.includes(type)) throw new Error("Unknown document.");
    const { user } = await requirePermission(businessId, VOID_SCOPES[type] ?? HISTORY_DOCUMENTS[type].module, "delete");
    deleteCancelledDocument(businessId, user.id, type, id);
    revalidatePath(`/b/${businessId}`, "layout");
    return {};
  } catch (error) {
    if (isRedirectError(error)) throw error;
    return { error: actionErrorMessage(error, "It could not be deleted."), links: errorLinks(error) };
  }
}

/** Where another module than the document's own has to allow it. */
const VOID_SCOPES: Partial<Record<VoidDayType, PermissionScope>> = { bank_transaction: "expenses", delivery_note: "delivery-notes", goods_receipt: "goods-receipts" };

/** The day a posted document leaves the books, for the window that voids or deletes it. */
export async function getVoidDayAction(businessId: string, type: VoidDayType, id: string, cameBack = false): Promise<{ day?: VoidDayView | null; error?: string }> {
  try {
    if (!Object.hasOwn(HISTORY_DOCUMENTS, type)) throw new Error("Unknown document.");
    const { user } = await requirePermission(businessId, VOID_SCOPES[type] ?? HISTORY_DOCUMENTS[type].module, "delete");
    return { day: getVoidDay(businessId, user.id, type, id, cameBack) };
  } catch (error) {
    if (isRedirectError(error)) throw error;
    return { error: actionErrorMessage(error, "This could not be checked. Try again.") };
  }
}

export async function batchDeletePostedAction(businessId: string, type: DeletableType, ids: string[]): Promise<BatchActionResult> {
  const { module, table, number } = known(type);
  const { user } = await requirePermission(businessId, module, "delete");
  const numberOf = getBusinessDb(businessId, user.id).sqlite.prepare(`SELECT ${number} FROM ${table} WHERE id = ?`).pluck();
  // Read first: a deleted one has no number any more.
  const numbers = new Map(ids.map((id) => [id, numberOf.get(id) as string | undefined]));
  const result = runBatch(ids, (id) => deletePostedDocument(businessId, user.id, type, id, { onlyOwnDay: true }), (id) => numbers.get(id));
  revalidatePath(`/b/${businessId}`, "layout");
  return result;
}
