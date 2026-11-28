"use server";

import { revalidatePath } from "next/cache";
import { requirePermission } from "@/core/permissions/require-module";
import { createUnitOfMeasure, deleteUnitOfMeasure, setDefaultUnit, setUnitUneceCode, toggleUnitOfMeasure } from "./uom-service";

export async function createUnitOfMeasureAction(businessId: string, code: string, name: string, uneceCode: string) {
  try {
    const { user } = await requirePermission(businessId, "settings", "edit");
    createUnitOfMeasure(businessId, user.id, code, name, uneceCode);
    revalidatePath(`/b/${businessId}/settings/units-of-measure`);
    return {};
  } catch (error) {
    return { error: error instanceof Error ? error.message : "Unit of measure could not be created." };
  }
}

export async function deleteUnitOfMeasureAction(businessId: string, id: string) {
  try {
    const { user } = await requirePermission(businessId, "settings", "edit");
    deleteUnitOfMeasure(businessId, user.id, id);
    revalidatePath(`/b/${businessId}/settings/units-of-measure`);
    return {};
  } catch (error) {
    return { error: error instanceof Error ? error.message : "Unit of measure could not be deleted." };
  }
}

export async function toggleUnitOfMeasureAction(businessId: string, id: string, isActive: boolean) {
  try {
    const { user } = await requirePermission(businessId, "settings", "edit");
    toggleUnitOfMeasure(businessId, user.id, id, isActive);
    revalidatePath(`/b/${businessId}/settings/units-of-measure`);
    return {};
  } catch (error) {
    return { error: error instanceof Error ? error.message : "Unit status could not be changed." };
  }
}

export async function setUnitUneceCodeAction(businessId: string, id: string, uneceCode: string) {
  try {
    const { user } = await requirePermission(businessId, "settings", "edit");
    setUnitUneceCode(businessId, user.id, id, uneceCode);
    revalidatePath(`/b/${businessId}/settings/units-of-measure`);
    return {};
  } catch (error) {
    return { error: error instanceof Error ? error.message : "The unit code could not be saved." };
  }
}

export async function setDefaultUnitAction(businessId: string, id: string) {
  try {
    const { user } = await requirePermission(businessId, "settings", "edit");
    setDefaultUnit(businessId, user.id, id);
    revalidatePath(`/b/${businessId}/settings/units-of-measure`);
    return {};
  } catch (error) {
    return { error: error instanceof Error ? error.message : "The default unit could not be changed." };
  }
}
