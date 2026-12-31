"use server";

import { actionErrorMessage } from "@/lib/action-result";
import { revalidatePath } from "next/cache";
import { requirePermission } from "@/core/permissions/require-module";
import { creditSourceKindSchema, refundUnusedSchema, unusedMoneyOfSchema, usedCreditSchema, moneyToUseSchema } from "./party-credit-input";
import {
  applyAllCredit,
  getUnusedMoneyOptions,
  refundUnusedMoney,
  removeCreditAllocation,
  undoAppliedCredit,
  type PartySide,
  type UnusedMoneyOptions,
} from "./party-credit-service";

export type PartyCreditActionResult = { error?: string };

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

/** A refund is in the list of money the other way and in its account as well. */
function revalidateRefund(businessId: string, side: PartySide) {
  revalidateCredit(businessId, side);
  revalidatePath(`/b/${businessId}/${side === "customer" ? "purchases/payments" : "sales/receipts"}`);
  revalidatePath(`/b/${businessId}/banking`, "layout");
  revalidatePath(`/b/${businessId}/approvals`);
  revalidatePath(`/b/${businessId}/overview`);
}

function failure(error: unknown, fallback: string): PartyCreditActionResult {
  return { error: actionErrorMessage(error, fallback) };
}

function sideOf(value: unknown): PartySide {
  if (value !== "customer" && value !== "supplier") throw new Error("Unknown party side.");
  return value;
}

/** What the windows of a line of unused money choose from. */
export async function getUnusedMoneyOptionsAction(businessId: string, sideInput: PartySide, ofInput: unknown): Promise<{ options?: UnusedMoneyOptions; error?: string }> {
  const side = sideOf(sideInput);
  try {
    const { user } = await requirePermission(businessId, moduleOf(side), "view");
    return { options: getUnusedMoneyOptions(businessId, user.id, side, unusedMoneyOfSchema.parse(ofInput)) };
  } catch (error) {
    return failure(error, "This could not be loaded. Try again.");
  }
}

/** Unused money of the customer or supplier on this invoice, oldest first; the answer is what Undo needs. */
export async function applyAllCreditAction(businessId: string, sideInput: PartySide, documentId: string, optionsInput: unknown = {}): Promise<PartyCreditActionResult & { applied?: ReturnType<typeof applyAllCredit> }> {
  const side = sideOf(sideInput);
  const options = moneyToUseSchema.safeParse(optionsInput);
  if (!options.success) return { error: "Enter an amount." };
  let applied;
  try {
    const { user } = await requirePermission(businessId, moduleOf(side), "post");
    applied = applyAllCredit(businessId, user.id, side, String(documentId), options.data);
  } catch (error) {
    return failure(error, "The money could not be used.");
  }
  revalidateCredit(businessId, side);
  return { applied };
}

export async function refundUnusedMoneyAction(businessId: string, sideInput: PartySide, ofInput: unknown, input: unknown): Promise<PartyCreditActionResult & { documentStatus?: string }> {
  const side = sideOf(sideInput);
  const parsed = refundUnusedSchema.safeParse(input);
  if (!parsed.success) return { error: parsed.error.issues[0]?.message ?? "Check the fields and try again." };
  try {
    const { user } = await requirePermission(businessId, moduleOf(side), "create");
    const { documentStatus } = refundUnusedMoney(businessId, user.id, side, unusedMoneyOfSchema.parse(ofInput), parsed.data);
    revalidateRefund(businessId, side);
    return { documentStatus };
  } catch (error) {
    return failure(error, "The refund could not be saved.");
  }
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
