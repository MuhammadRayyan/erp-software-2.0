"use server";

import { revalidatePath } from "next/cache";
import { requireUser } from "@/core/auth/session";
import { actionErrorMessage, type ActionResult } from "@/lib/action-result";
import { saveApprovalRules } from "./approval-policy";
import {
  approveDocumentRequest,
  rejectDocumentRequest,
  withdrawApprovalRequest,
} from "./approval-service";

export async function approveDocumentRequestAction(
  businessId: string,
  requestId: string,
  note?: string,
): Promise<ActionResult<{ request: ReturnType<typeof approveDocumentRequest> }>> {
  try {
    const user = await requireUser();
    const updated = approveDocumentRequest(businessId, user.id, requestId, note);
    revalidatePath(`/b/${businessId}/approvals`);
    revalidatePath(`/b/${businessId}/overview`);
    revalidatePath(updated.entityUrl);
    return { request: updated };
  } catch (error) {
    return { error: actionErrorMessage(error, "Failed to approve request.") };
  }
}

export async function rejectDocumentRequestAction(
  businessId: string,
  requestId: string,
  note: string,
): Promise<ActionResult<{ request: ReturnType<typeof rejectDocumentRequest> }>> {
  try {
    const user = await requireUser();
    const updated = rejectDocumentRequest(businessId, user.id, requestId, note);
    revalidatePath(`/b/${businessId}/approvals`);
    revalidatePath(`/b/${businessId}/overview`);
    revalidatePath(updated.entityUrl);
    return { request: updated };
  } catch (error) {
    return { error: actionErrorMessage(error, "Failed to reject request.") };
  }
}

export async function withdrawApprovalRequestAction(
  businessId: string,
  requestId: string,
  entityUrl?: string,
): Promise<ActionResult> {
  try {
    const user = await requireUser();
    withdrawApprovalRequest(businessId, user.id, requestId);
    revalidatePath(`/b/${businessId}/approvals`);
    revalidatePath(`/b/${businessId}/overview`);
    if (entityUrl) revalidatePath(entityUrl);
    return {};
  } catch (error) {
    return { error: actionErrorMessage(error, "Failed to withdraw request.") };
  }
}

export async function saveApprovalRulesAction(
  businessId: string,
  rules: Array<{
    entityType: string;
    isEnabled: boolean;
    thresholdMinor: number;
    requireCheckerSeparation: boolean;
  }>,
): Promise<ActionResult<{ rules: ReturnType<typeof saveApprovalRules> }>> {
  try {
    const user = await requireUser();
    const updated = saveApprovalRules(businessId, user.id, rules);
    revalidatePath(`/b/${businessId}/settings/users`);
    revalidatePath(`/b/${businessId}/approvals`);
    return { rules: updated };
  } catch (error) {
    return { error: actionErrorMessage(error, "Failed to save approval settings.") };
  }
}
