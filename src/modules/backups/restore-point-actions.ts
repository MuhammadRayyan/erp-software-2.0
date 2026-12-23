"use server";

import { revalidatePath } from "next/cache";
import { getCurrentSession } from "@/core/auth/session";
import { createRestorePoint, deleteRestorePoint, restoreBusinessToPoint } from "@/core/businesses/restore-point-service";
import { actionErrorMessage, type ActionResult } from "@/lib/action-result";

// Who may do this is checked by the service (administrators, the "Back up and
// restore" permission, the platform admin).

async function run<T extends object>(businessId: string, fallback: string, work: (userId: string) => Promise<T> | T): Promise<ActionResult<T>> {
  const session = await getCurrentSession();
  if (!session) return { error: "Unauthorized" };
  try {
    const result = await work(session.user.id);
    revalidatePath(`/b/${businessId}`, "layout");
    revalidatePath(`/admin/businesses`, "layout");
    return result;
  } catch (error) {
    return { error: actionErrorMessage(error, fallback) };
  }
}

export async function createRestorePointAction(businessId: string) {
  return run(businessId, "The backup could not be made.", async (userId) => ({ id: await createRestorePoint(businessId, userId) }));
}

export async function deleteRestorePointAction(businessId: string, pointId: string) {
  return run(businessId, "The backup could not be deleted.", (userId) => {
    deleteRestorePoint(businessId, userId, pointId);
    return {};
  });
}

export async function restoreBusinessAction(businessId: string, pointId: string) {
  return run(businessId, "The business could not be restored. Nothing was changed.", (userId) => restoreBusinessToPoint(businessId, userId, pointId));
}
