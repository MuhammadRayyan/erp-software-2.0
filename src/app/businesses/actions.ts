"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { z } from "zod";
import { requireUser } from "@/core/auth/session";
import { businessInputSchema } from "@/core/businesses/business-input";
import { logger } from "@/core/logger";
import { setUpNewBusiness } from "@/modules/onboarding/new-business-starter";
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
  const parsed = businessInputSchema.safeParse(input);
  if (!parsed.success) return { error: "Check the highlighted fields.", fieldErrors: z.flattenError(parsed.error).fieldErrors };
  try {
    const business = createBusiness(parsed.data, user.id);
    try {
      setUpNewBusiness(business.id, user.id);
    } catch (setupError) {
      // It works without: it only starts with the longer menu and fewer accounts.
      logger.error("A new business could not be given its starting setup", setupError instanceof Error ? setupError : new Error(String(setupError)), { businessId: business.id });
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
