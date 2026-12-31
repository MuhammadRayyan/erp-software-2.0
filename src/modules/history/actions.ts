"use server";

import { revalidatePath } from "next/cache";
import { getBusinessDb } from "@/core/db/business";
import { requirePermission } from "@/core/permissions/require-module";
import { actionErrorMessage, isRedirectError, type ActionResult } from "@/lib/action-result";
import { errorLinks, type DocumentLink } from "@/lib/document-links";
import { runBatch, type BatchActionResult } from "@/modules/shared/batch";
import { DELETABLE_TYPES, type DeletableType } from "./deletable";
import { deletePostedDocument } from "./delete-posted-service";
import { HISTORY_DOCUMENTS } from "./history-service";

function known(type: DeletableType) {
  if (!DELETABLE_TYPES.includes(type)) throw new Error("Unknown document.");
  return HISTORY_DOCUMENTS[type];
}

export async function deletePostedDocumentAction(businessId: string, type: DeletableType, id: string): Promise<ActionResult & { links?: DocumentLink[] }> {
  try {
    const { user } = await requirePermission(businessId, type === "bank_transaction" ? "expenses" : known(type).module, "delete");
    deletePostedDocument(businessId, user.id, type, id);
    // What it settled is open again, and the books have less: every page of the business may show it.
    revalidatePath(`/b/${businessId}`, "layout");
    return {};
  } catch (error) {
    if (isRedirectError(error)) throw error;
    return { error: actionErrorMessage(error, "It could not be deleted."), links: errorLinks(error) };
  }
}

export async function batchDeletePostedAction(businessId: string, type: DeletableType, ids: string[]): Promise<BatchActionResult> {
  const { module, table, number } = known(type);
  const { user } = await requirePermission(businessId, module, "delete");
  const numberOf = getBusinessDb(businessId, user.id).sqlite.prepare(`SELECT ${number} FROM ${table} WHERE id = ?`).pluck();
  // Read first: a deleted one has no number any more.
  const numbers = new Map(ids.map((id) => [id, numberOf.get(id) as string | undefined]));
  const result = runBatch(ids, (id) => deletePostedDocument(businessId, user.id, type, id), (id) => numbers.get(id));
  revalidatePath(`/b/${businessId}`, "layout");
  return result;
}
