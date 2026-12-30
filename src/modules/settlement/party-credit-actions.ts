"use server";

import { actionErrorMessage } from "@/lib/action-result";
import { revalidatePath } from "next/cache";
import { requirePermission } from "@/core/permissions/require-module";
import { formatZodFieldErrors } from "@/lib/zod-errors";
import { applyPartyCreditInputSchema, creditSourceKindSchema, usedCreditSchema } from "./party-credit-input";
import {
  applyAllCredit,
  applyPartyCredit,
  removeCreditAllocation,
  undoAppliedCredit,
  type PartySide,
} from "./party-credit-service";

export type PartyCreditActionResult = { error?: string; fieldErrors?: Record<string, string[]> };

const moduleOf = (side: PartySide) => (side === "customer" ? "sales" : "purchases");

/** Credit touches the party, its documents and their payments: refresh all of them. */
function revalidateCredit(businessId: string, side: PartySide) {
  if (side === "customer") {
    revalidatePath(`/b/${businessId}/sales`, "layout");
    revalidatePath(`/b/${businessId}/customers`, "layout");
  } else {
    revalidatePath(`/b/${businessId}/purchases`, "layout");
    revalidatePath(`/b/${businessId}/suppliers`, "layout");
  }
}

function failure(error: unknown, fallback: string): PartyCreditActionResult {
  return { error: actionErrorMessage(error, fallback) };
}

function sideOf(value: unknown): PartySide {
  if (value !== "customer" && value !== "supplier") throw new Error("Unknown party side.");
  return value;
}

export async function applyPartyCreditAction(businessId: string, sideInput: PartySide, input: unknown): Promise<PartyCreditActionResult> {
  const side = sideOf(sideInput);
  try {
    const { user } = await requirePermission(businessId, moduleOf(side), "post");
    const parsed = applyPartyCreditInputSchema.safeParse(input);
    if (!parsed.success) return { error: "Check the amount and document.", fieldErrors: formatZodFieldErrors(parsed.error) };
    applyPartyCredit(businessId, user.id, side, parsed.data);
  } catch (error) {
    return failure(error, "The money could not be used.");
  }
  revalidateCredit(businessId, side);
  return {};
}

/** All unused money of the customer or supplier on this invoice, oldest first; the answer is what Undo needs. */
export async function applyAllCreditAction(businessId: string, sideInput: PartySide, documentId: string): Promise<PartyCreditActionResult & { applied?: ReturnType<typeof applyAllCredit> }> {
  const side = sideOf(sideInput);
  let applied;
  try {
    const { user } = await requirePermission(businessId, moduleOf(side), "post");
    applied = applyAllCredit(businessId, user.id, side, String(documentId));
  } catch (error) {
    return failure(error, "The money could not be used.");
  }
  revalidateCredit(businessId, side);
  return { applied };
}

export async function undoAppliedCreditAction(businessId: string, sideInput: PartySide, documentId: string, usedInput: unknown): Promise<PartyCreditActionResult> {
  const side = sideOf(sideInput);
  const used = usedCreditSchema.safeParse(usedInput);
  if (!used.success) return { error: "It could not be undone." };
  try {
    const { user } = await requirePermission(businessId, moduleOf(side), "post");
    undoAppliedCredit(businessId, user.id, side, String(documentId), used.data);
  } catch (error) {
    return failure(error, "It could not be undone.");
  }
  revalidateCredit(businessId, side);
  return {};
}

export async function removeCreditAllocationAction(
  businessId: string,
  sideInput: PartySide,
  kindInput: unknown,
  allocationId: string,
): Promise<PartyCreditActionResult> {
  const side = sideOf(sideInput);
  const kind = creditSourceKindSchema.safeParse(kindInput);
  if (!kind.success) return { error: "Unknown document." };
  try {
    const { user } = await requirePermission(businessId, moduleOf(side), "post");
    removeCreditAllocation(businessId, user.id, side, kind.data, allocationId);
  } catch (error) {
    return failure(error, "It could not be taken off.");
  }
  revalidateCredit(businessId, side);
  return {};
}
