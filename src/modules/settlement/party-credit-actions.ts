"use server";

import { actionErrorMessage } from "@/lib/action-result";
import { revalidatePath } from "next/cache";
import { requirePermission } from "@/core/permissions/require-module";
import { formatZodFieldErrors } from "@/lib/zod-errors";
import { applyPartyCreditInputSchema, creditSourceKindSchema, partyRefundInputSchema } from "./party-credit-input";
import {
  applyPartyCredit,
  createCustomerRefund,
  createSupplierRefund,
  removeCreditAllocation,
  voidCustomerRefund,
  voidSupplierRefund,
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
    return failure(error, "The credit could not be applied.");
  }
  revalidateCredit(businessId, side);
  return {};
}

export async function createPartyRefundAction(businessId: string, sideInput: PartySide, input: unknown): Promise<PartyCreditActionResult> {
  const side = sideOf(sideInput);
  try {
    const { user } = await requirePermission(businessId, moduleOf(side), "post");
    const parsed = partyRefundInputSchema.safeParse(input);
    if (!parsed.success) return { error: "Check the refund fields.", fieldErrors: formatZodFieldErrors(parsed.error) };
    if (side === "customer") createCustomerRefund(businessId, user.id, parsed.data);
    else createSupplierRefund(businessId, user.id, parsed.data);
  } catch (error) {
    return failure(error, "The refund could not be posted.");
  }
  revalidateCredit(businessId, side);
  revalidatePath(`/b/${businessId}/banking`, "layout");
  return {};
}

export async function voidPartyRefundAction(businessId: string, sideInput: PartySide, refundId: string): Promise<PartyCreditActionResult> {
  const side = sideOf(sideInput);
  try {
    const { user } = await requirePermission(businessId, moduleOf(side), "delete");
    if (side === "customer") voidCustomerRefund(businessId, user.id, refundId);
    else voidSupplierRefund(businessId, user.id, refundId);
  } catch (error) {
    return failure(error, "The refund could not be voided.");
  }
  revalidateCredit(businessId, side);
  revalidatePath(`/b/${businessId}/banking`, "layout");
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
  if (!kind.success) return { error: "Unknown credit source." };
  try {
    const { user } = await requirePermission(businessId, moduleOf(side), "post");
    removeCreditAllocation(businessId, user.id, side, kind.data, allocationId);
  } catch (error) {
    return failure(error, "The allocation could not be removed.");
  }
  revalidateCredit(businessId, side);
  return {};
}
