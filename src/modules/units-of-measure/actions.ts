"use server";

import { actionErrorMessage, type ActionResult } from "@/lib/action-result";
import { zodActionError } from "@/lib/zod-errors";
import { revalidatePath } from "next/cache";
import { requirePermission } from "@/core/permissions/require-module";
import { createUnitOfMeasure, deleteUnitOfMeasure, setDefaultUnit, setUnitUneceCode, toggleUnitOfMeasure } from "./uom-service";
import { createUnitInputSchema, unitActiveInputSchema, unitIdSchema, unitUneceInputSchema } from "./uom-input";

export async function createUnitOfMeasureAction(businessId: string, code: string, name: string, uneceCode: string): Promise<ActionResult> {
  try {
    const { user } = await requirePermission(businessId, "settings", "edit");
    const parsed = createUnitInputSchema.safeParse({ code, name, uneceCode });
    if (!parsed.success) return zodActionError(parsed.error);
    createUnitOfMeasure(businessId, user.id, parsed.data.code, parsed.data.name, parsed.data.uneceCode);
    revalidatePath(`/b/${businessId}/settings/units-of-measure`);
    return {};
  } catch (error) {
    return { error: actionErrorMessage(error, "Unit of measure could not be created.") };
  }
}

export async function deleteUnitOfMeasureAction(businessId: string, id: string): Promise<ActionResult> {
  try {
    const { user } = await requirePermission(businessId, "settings", "edit");
    const unitId = unitIdSchema.safeParse(id);
    if (!unitId.success) return zodActionError(unitId.error);
    deleteUnitOfMeasure(businessId, user.id, unitId.data);
    revalidatePath(`/b/${businessId}/settings/units-of-measure`);
    return {};
  } catch (error) {
    return { error: actionErrorMessage(error, "Unit of measure could not be deleted.") };
  }
}

export async function toggleUnitOfMeasureAction(businessId: string, id: string, isActive: boolean): Promise<ActionResult> {
  try {
    const { user } = await requirePermission(businessId, "settings", "edit");
    const parsed = unitActiveInputSchema.safeParse({ id, isActive });
    if (!parsed.success) return zodActionError(parsed.error);
    toggleUnitOfMeasure(businessId, user.id, parsed.data.id, parsed.data.isActive);
    revalidatePath(`/b/${businessId}/settings/units-of-measure`);
    return {};
  } catch (error) {
    return { error: actionErrorMessage(error, "Unit status could not be changed.") };
  }
}

export async function setUnitUneceCodeAction(businessId: string, id: string, uneceCode: string): Promise<ActionResult> {
  try {
    const { user } = await requirePermission(businessId, "settings", "edit");
    const parsed = unitUneceInputSchema.safeParse({ id, uneceCode });
    if (!parsed.success) return zodActionError(parsed.error);
    setUnitUneceCode(businessId, user.id, parsed.data.id, parsed.data.uneceCode);
    revalidatePath(`/b/${businessId}/settings/units-of-measure`);
    return {};
  } catch (error) {
    return { error: actionErrorMessage(error, "The unit code could not be saved.") };
  }
}

export async function setDefaultUnitAction(businessId: string, id: string): Promise<ActionResult> {
  try {
    const { user } = await requirePermission(businessId, "settings", "edit");
    const unitId = unitIdSchema.safeParse(id);
    if (!unitId.success) return zodActionError(unitId.error);
    setDefaultUnit(businessId, user.id, unitId.data);
    revalidatePath(`/b/${businessId}/settings/units-of-measure`);
    return {};
  } catch (error) {
    return { error: actionErrorMessage(error, "The default unit could not be changed.") };
  }
}
