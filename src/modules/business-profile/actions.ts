"use server";

import { revalidatePath } from "next/cache";
import { requireUser } from "@/core/auth/session";
import { assertBusinessAdministrator } from "@/core/permissions/mutation-permissions";
import { actionErrorMessage, type ActionResult } from "@/lib/action-result";
import {
  businessProfileInputSchema,
  localizationInputSchema,
  type BusinessProfileInput,
  type LocalizationInput,
} from "./business-profile-input";
import { getTaxSettings } from "@/modules/tax/tax-settings-service";
import { emirateLabels, type Emirate } from "@/modules/tax/uae-vat-config";
import { updateBusinessProfile, updateLocalization } from "./business-profile-service";

export async function updateBusinessProfileAction(
  businessId: string,
  input: BusinessProfileInput,
): Promise<ActionResult<{ profile: ReturnType<typeof updateBusinessProfile>; /** The VAT emirate, when it changed along with the address. */ vatEmirate?: string }>> {
  const user = await requireUser();
  try {
    assertBusinessAdministrator(businessId, user.id);
  } catch (error) {
    return { error: actionErrorMessage(error, "Administrator access is required to update organization settings.") };
  }

  const parsed = businessProfileInputSchema.safeParse(input);
  if (!parsed.success) {
    return {
      error: "Please check the form for errors.",
      fieldErrors: parsed.error.flatten().fieldErrors,
    };
  }

  try {
    const vatEmirateBefore = getTaxSettings(businessId, user.id).defaultSupplyEmirate;
    const profile = updateBusinessProfile(businessId, user.id, parsed.data);
    const vatEmirate = getTaxSettings(businessId, user.id).defaultSupplyEmirate;
    revalidatePath(`/b/${businessId}/settings`, "layout");
    revalidatePath(`/b/${businessId}/settings/business-profile`);
    revalidatePath(`/b/${businessId}/settings/tax`);
    revalidatePath(`/b/${businessId}/tax/vat`);
    revalidatePath(`/b/${businessId}/overview`);
    return { profile, ...(vatEmirate && vatEmirate !== vatEmirateBefore ? { vatEmirate: emirateLabels[vatEmirate as Emirate] } : {}) };
  } catch (error) {
    return { error: actionErrorMessage(error, "The business details could not be saved.") };
  }
}

export async function updateLocalizationAction(
  businessId: string,
  input: LocalizationInput,
): Promise<ActionResult<{ profile: ReturnType<typeof updateLocalization> }>> {
  const user = await requireUser();
  try {
    assertBusinessAdministrator(businessId, user.id);
  } catch (error) {
    return { error: actionErrorMessage(error, "Administrator access is required to update localization settings.") };
  }

  const parsed = localizationInputSchema.safeParse(input);
  if (!parsed.success) {
    return {
      error: "Please check the form for errors.",
      fieldErrors: parsed.error.flatten().fieldErrors,
    };
  }

  try {
    const profile = updateLocalization(businessId, user.id, parsed.data);
    revalidatePath(`/b/${businessId}/settings`, "layout");
    revalidatePath(`/b/${businessId}/settings/business-profile`);
    revalidatePath(`/b/${businessId}/overview`);
    return { profile };
  } catch (error) {
    return { error: actionErrorMessage(error, "Failed to update localization settings.") };
  }
}
