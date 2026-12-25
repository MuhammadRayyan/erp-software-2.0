"use server";

import { revalidatePath } from "next/cache";
import { requirePermission } from "@/core/permissions/require-module";
import type { BatchActionResult } from "./batch";
import { DELETABLE_RECORDS, type DeletableKind } from "./deletable-records";
import { deleteUnusedRecords } from "./delete-unused-service";

export async function deleteRecordsAction(businessId: string, kind: DeletableKind, ids: string[]): Promise<BatchActionResult> {
  if (!Object.hasOwn(DELETABLE_RECORDS, kind)) throw new Error("This can't be deleted.");
  const { user } = await requirePermission(businessId, DELETABLE_RECORDS[kind].module, "delete");
  const result = deleteUnusedRecords(businessId, user.id, kind, ids);
  if (result.successCount) revalidatePath(`/b/${businessId}`, "layout");
  return result;
}
