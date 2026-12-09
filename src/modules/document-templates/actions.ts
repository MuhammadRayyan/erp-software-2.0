"use server";

import { assertBusinessAdministrator } from "@/core/permissions/mutation-permissions";
import { actionErrorMessage } from "@/lib/action-result";
import { revalidatePath } from "next/cache";
import { requirePermission } from "@/core/permissions/require-module";
import { applyInvoiceDesignToAll, saveTemplateSettings, revertToSharedTemplate } from "./template-service";

export type SettingsResult = { error?: string };

export async function saveTemplateSettingsAction(
  businessId: string,
  documentType: string,
  settings: unknown,
): Promise<SettingsResult> {
  try {
    const { user } = await requirePermission(businessId, "settings", "edit");
    assertBusinessAdministrator(businessId, user.id);
    saveTemplateSettings(businessId, user.id, documentType, settings);
    revalidatePath(`/b/${businessId}/settings/document-templates`);
    return {};
  } catch (error) {
    return { error: actionErrorMessage(error, "Could not save template settings") };
  }
}

async function requireTemplateAdmin(businessId: string) {
  const { user } = await requirePermission(businessId, "settings", "edit");
  assertBusinessAdministrator(businessId, user.id);
  return user;
}

/** This document type stops using its own design and follows the Sales invoice design. */
export async function revertToSharedTemplateAction(businessId: string, documentType: string): Promise<SettingsResult> {
  try {
    const user = await requireTemplateAdmin(businessId);
    revertToSharedTemplate(businessId, user.id, documentType);
    revalidatePath(`/b/${businessId}/settings/document-templates`);
    return {};
  } catch (error) {
    return { error: actionErrorMessage(error, "Could not change the design.") };
  }
}

/** All other document types follow the Sales invoice design. */
export async function applyInvoiceDesignToAllAction(businessId: string): Promise<SettingsResult & { reset?: number }> {
  try {
    const user = await requireTemplateAdmin(businessId);
    const reset = applyInvoiceDesignToAll(businessId, user.id);
    revalidatePath(`/b/${businessId}/settings/document-templates`);
    return { reset };
  } catch (error) {
    return { error: actionErrorMessage(error, "Could not apply the design.") };
  }
}
