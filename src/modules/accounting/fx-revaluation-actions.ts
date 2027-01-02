"use server";

import { z } from "zod";
import { actionErrorMessage, type ActionResult } from "@/lib/action-result";
import { zodActionError } from "@/lib/zod-errors";
import { revalidatePath } from "next/cache";
import { requirePermission } from "@/core/permissions/require-module";
import {
  postFxRevaluation,
  previewFxRevaluation,
  redoFxRevaluation,
  voidFxRevaluation,
  fxRevaluationInputSchema,
  type FxRevaluationInput,
  type FxRevaluationPreview,
} from "./services/fx-revaluation-service";

function revalidate(businessId: string) {
  revalidatePath(`/b/${businessId}/accounting/fx-revaluation`);
  revalidatePath(`/b/${businessId}/accounting/journal`);
  revalidatePath(`/b/${businessId}/reports`);
}

export async function previewFxRevaluationAction(
  businessId: string,
  input: FxRevaluationInput,
): Promise<ActionResult<{ preview: FxRevaluationPreview }>> {
  try {
    const { user } = await requirePermission(businessId, "accounting", "view");
    const parsed = fxRevaluationInputSchema.safeParse(input);
    if (!parsed.success) return zodActionError(parsed.error);
    return { preview: previewFxRevaluation(businessId, user.id, parsed.data) };
  } catch (error) {
    return { error: actionErrorMessage(error, "The revaluation could not be previewed.") };
  }
}

export async function postFxRevaluationAction(
  businessId: string,
  input: FxRevaluationInput,
): Promise<ActionResult<{ id: string; revaluationNumber: string }>> {
  try {
    const { user } = await requirePermission(businessId, "accounting", "post");
    const parsed = fxRevaluationInputSchema.safeParse(input);
    if (!parsed.success) return zodActionError(parsed.error);
    const result = postFxRevaluation(businessId, user.id, parsed.data);
    revalidate(businessId);
    return { id: result.id, revaluationNumber: result.revaluationNumber };
  } catch (error) {
    return { error: actionErrorMessage(error, "The revaluation could not be posted.") };
  }
}

export async function voidFxRevaluationAction(
  businessId: string,
  revaluationId: string,
): Promise<ActionResult> {
  try {
    const { user } = await requirePermission(businessId, "accounting", "delete");
    const id = z.string().trim().min(1, "Choose a revaluation.").safeParse(revaluationId);
    if (!id.success) return zodActionError(id.error);
    voidFxRevaluation(businessId, user.id, id.data);
    revalidate(businessId);
    return {};
  } catch (error) {
    return { error: actionErrorMessage(error, "The revaluation could not be cancelled.") };
  }
}

/** Do it again: the old run is voided and a new one posted at the same rates. */
export async function redoFxRevaluationAction(
  businessId: string,
  revaluationId: string,
): Promise<ActionResult<{ id: string; revaluationNumber: string | null }>> {
  try {
    await requirePermission(businessId, "accounting", "post");
    const { user } = await requirePermission(businessId, "accounting", "delete");
    const id = z.string().trim().min(1, "Choose a revaluation.").safeParse(revaluationId);
    if (!id.success) return zodActionError(id.error);
    const result = redoFxRevaluation(businessId, user.id, id.data);
    revalidate(businessId);
    return { id: result.id, revaluationNumber: result.revaluationNumber };
  } catch (error) {
    return { error: actionErrorMessage(error, "The revaluation could not be done again.") };
  }
}
