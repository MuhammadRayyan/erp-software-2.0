"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { z } from "zod";
import { requireUser } from "@/core/auth/session";
import { newBusinessInputSchema } from "./new/new-business-input";
import { updateBusinessProfile } from "@/modules/business-profile/business-profile-service";
import { updateTaxSettings } from "@/modules/tax/tax-settings-service";
import {
  archiveBusiness,
  createBusiness,
  deleteBusiness,
  getUnsentEInvoiceCount,
  moveBusinessInList,
  renameBusiness,
  unarchiveBusiness,
} from "@/core/businesses/business-service";

import { actionErrorMessage, type ActionResult } from "@/lib/action-result";

export async function createBusinessAction(input: unknown): Promise<ActionResult> {
  const user = await requireUser();
  const parsed = newBusinessInputSchema.safeParse(input);
  if (!parsed.success) return { error: "Check the highlighted fields.", fieldErrors: z.flattenError(parsed.error).fieldErrors };
  const { addressLine1, city, emirate, vatStatus, trn, vatEffectiveDate, ...basics } = parsed.data;
  try {
    const business = createBusiness(basics, user.id);
    // Optional details from the form: saved straight away so the setup checklist starts ahead.
    // The business exists either way; a failure here only means filling these in Settings later.
    try {
      if (addressLine1 || city || emirate) {
        updateBusinessProfile(business.id, user.id, {
          legalName: basics.name,
          tradingName: basics.name,
          addressLine1,
          city,
          ...(emirate ? { stateOrEmirate: emirate } : {}),
        });
      }
      if (vatStatus !== "later") {
        updateTaxSettings(business.id, user.id, {
          vatRegistered: vatStatus === "yes",
          trn: vatStatus === "yes" ? trn : "",
          vatRegistrationEffectiveDate: vatStatus === "yes" ? vatEffectiveDate : "",
          defaultSupplyEmirate: emirate,
        });
      }
    } catch (detailsError) {
      console.error("[createBusiness] optional details not saved:", detailsError);
    }
    redirect(`/b/${business.id}/overview?notice=Business created`);
  } catch (err) {
    if (err instanceof Error && (err.message.includes("NEXT_REDIRECT") || (err as any).digest?.startsWith("NEXT_REDIRECT"))) {
      throw err;
    }
    return { error: actionErrorMessage(err, "Failed to create business.") };
  }
}

export async function renameBusinessAction(businessId: string, name: string): Promise<ActionResult> {
  const user = await requireUser();
  try {
    renameBusiness(businessId, user.id, name);
    revalidatePath("/businesses");
    return {};
  } catch (error) {
    return { error: actionErrorMessage(error, "Could not rename business") };
  }
}

export async function archiveBusinessAction(businessId: string): Promise<ActionResult> {
  const user = await requireUser();
  try {
    archiveBusiness(businessId, user.id);
    revalidatePath("/businesses");
    return {};
  } catch (error) {
    return { error: actionErrorMessage(error, "Could not archive business") };
  }
}

export async function unarchiveBusinessAction(businessId: string): Promise<ActionResult> {
  const user = await requireUser();
  try {
    unarchiveBusiness(businessId, user.id);
    revalidatePath("/businesses");
    return {};
  } catch (error) {
    return { error: actionErrorMessage(error, "Could not unarchive business") };
  }
}

/** Moves a business one place up or down in the caller's own list. */
export async function moveBusinessAction(businessId: string, to: number): Promise<ActionResult> {
  const user = await requireUser();
  try {
    moveBusinessInList(businessId, user.id, to);
    revalidatePath("/businesses");
    return {};
  } catch (error) {
    return { error: actionErrorMessage(error, "Could not move the business") };
  }
}

/** For the warning before deleting a business: its e-invoices not sent yet. */
export async function unsentEInvoiceCountAction(businessId: string): Promise<ActionResult<{ count: number }>> {
  const user = await requireUser();
  try {
    return { count: getUnsentEInvoiceCount(businessId, user.id) };
  } catch (error) {
    return { error: actionErrorMessage(error, "Could not check the business") };
  }
}

/** Deleted for the owner and their team; the platform admin can still restore it. */
export async function deleteBusinessAction(businessId: string): Promise<ActionResult> {
  const user = await requireUser();
  try {
    deleteBusiness(businessId, user.id);
    revalidatePath("/businesses");
    return {};
  } catch (error) {
    return { error: actionErrorMessage(error, "Could not delete business") };
  }
}
