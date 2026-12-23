"use server";

import { requirePermission } from "@/core/permissions/require-module";
import { actionErrorMessage } from "@/lib/action-result";
import { documentListParsers, type DocumentListQuery } from "@/lib/list-query-params";
import { DOCUMENT_LISTS, listDocuments, type DocumentListKind } from "./document-list-sources";

/** Every row a list's filters match, in its order: for its CSV and "Select all" (the page itself holds one page). */
export async function exportDocumentListAction(businessId: string, kind: DocumentListKind, state: unknown): Promise<{ rows?: { id: string }[]; error?: string }> {
  try {
    if (!Object.hasOwn(DOCUMENT_LISTS, kind)) return { error: "This list can't be exported." };
    const { user } = await requirePermission(businessId, DOCUMENT_LISTS[kind].scope, "export");
    const query = Object.fromEntries(Object.entries((state ?? {}) as object).filter(([key, value]) => Object.hasOwn(documentListParsers, key) && typeof value === "string"));
    return { rows: listDocuments(kind, businessId, user.id, query as DocumentListQuery, { all: true }).rows };
  } catch (error) {
    return { error: actionErrorMessage(error, "The list couldn't be exported. Try again.") };
  }
}
