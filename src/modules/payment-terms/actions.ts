"use server";

import { actionErrorMessage, type ActionResult } from "@/lib/action-result";
import { zodActionError } from "@/lib/zod-errors";
import { revalidatePath } from "next/cache";
import { requirePermission } from "@/core/permissions/require-module";
import {
  createPaymentTerm,
  updatePaymentTerm,
  deletePaymentTerm,
  setDefaultPaymentTerm,
  type PaymentTerm,
} from "./payment-terms-service";
import { paymentTermIdSchema, paymentTermInputSchema, type PaymentTermInput } from "./payment-term-input";

export async function createPaymentTermAction(
  businessId: string,
  input: PaymentTermInput,
): Promise<ActionResult<{ data: PaymentTerm }>> {
  try {
    const { user } = await requirePermission(businessId, "settings", "edit");
    const parsed = paymentTermInputSchema.safeParse(input);
    if (!parsed.success) return zodActionError(parsed.error);
    const term = createPaymentTerm(businessId, user.id, parsed.data);
    revalidatePath(`/b/${businessId}/settings/form-defaults`);
    return { data: term };
  } catch (error) {
    return { error: actionErrorMessage(error, "Payment term could not be created.") };
  }
}

export async function updatePaymentTermAction(
  businessId: string,
  id: string,
  input: PaymentTermInput,
): Promise<ActionResult<{ data: PaymentTerm }>> {
  try {
    const { user } = await requirePermission(businessId, "settings", "edit");
    const termId = paymentTermIdSchema.safeParse(id);
    if (!termId.success) return zodActionError(termId.error);
    const parsed = paymentTermInputSchema.safeParse(input);
    if (!parsed.success) return zodActionError(parsed.error);
    const term = updatePaymentTerm(businessId, user.id, termId.data, parsed.data);
    revalidatePath(`/b/${businessId}/settings/form-defaults`);
    return { data: term };
  } catch (error) {
    return { error: actionErrorMessage(error, "Payment term could not be updated.") };
  }
}

export async function deletePaymentTermAction(businessId: string, id: string): Promise<ActionResult> {
  try {
    const { user } = await requirePermission(businessId, "settings", "edit");
    const termId = paymentTermIdSchema.safeParse(id);
    if (!termId.success) return zodActionError(termId.error);
    deletePaymentTerm(businessId, user.id, termId.data);
    revalidatePath(`/b/${businessId}/settings/form-defaults`);
    return {};
  } catch (error) {
    return { error: actionErrorMessage(error, "Payment term could not be deleted.") };
  }
}

export async function setDefaultPaymentTermAction(businessId: string, id: string): Promise<ActionResult> {
  try {
    const { user } = await requirePermission(businessId, "settings", "edit");
    const termId = paymentTermIdSchema.safeParse(id);
    if (!termId.success) return zodActionError(termId.error);
    setDefaultPaymentTerm(businessId, user.id, termId.data);
    revalidatePath(`/b/${businessId}/settings/form-defaults`);
    return {};
  } catch (error) {
    return { error: actionErrorMessage(error, "Could not set default payment term.") };
  }
}
