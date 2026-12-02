"use server";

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
    const { user, access } = await requirePermission(businessId, "settings", "edit");
    if (access.membership.role !== "administrator") {
      return { error: "Administrator access is required." };
    }
    saveTemplateSettings(businessId, user.id, documentType, settings);
    revalidatePath(`/b/${businessId}/settings/document-templates`);
    return {};
  } catch (error) {
    return { error: error instanceof Error ? error.message : "Could not save template settings" };
  }
}

async function requireTemplateAdmin(businessId: string) {
  const { user, access } = await requirePermission(businessId, "settings", "edit");
  if (access.membership.role !== "administrator") throw new Error("Administrator access is required.");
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
    return { error: error instanceof Error ? error.message : "Could not change the design." };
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
    return { error: error instanceof Error ? error.message : "Could not apply the design." };
  }
}
