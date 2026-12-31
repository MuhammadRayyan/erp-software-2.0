"use server";

import { actionErrorMessage, actionFieldErrors } from "@/lib/action-result";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { requireUser } from "@/core/auth/session";
import { requirePermission } from "@/core/permissions/require-module";
import { taxSettingsInputSchema } from "./tax-settings-input";
import { answerNotVatRegistered, updateTaxSettings } from "./tax-settings-service";
import {
  filedExternallyInputSchema,
  reopenPeriodInputSchema,
  vatAdjustmentInputSchema,
  vatPeriodInputSchema,
} from "./vat-period-input";
import {
  addVatAdjustment,
  assertMayPrepareVat,
  createVatPeriod,
  deleteVatPeriod,
  finalizeVatPeriod,
  markVatPeriodFiledExternally,
  markVatPeriodPrepared,
  removeVatAdjustment,
  reopenVatPeriod,
  updateVatPeriod,
} from "./vat-period-service";

export type TaxActionResult = { error?: string; fieldErrors?: Record<string, string[]>; id?: string };


async function requireTaxAdmin(businessId: string) {
  const context = await requirePermission(businessId, "settings", "edit");
  if (context.access.membership.role !== "administrator") throw new Error("Only a business Administrator can perform this VAT action.");
  return context;
}

async function requireVatPreparer(businessId: string) {
  const user = await requireUser();
  assertMayPrepareVat(businessId, user.id);
  return { user };
}

export async function saveTaxSettingsAction(businessId: string, input: unknown): Promise<TaxActionResult> {
  try {
    const { user } = await requireTaxAdmin(businessId);
    const parsed = taxSettingsInputSchema.safeParse(input);
    if (!parsed.success) return { error: "Check the marked fields.", fieldErrors: z.flattenError(parsed.error).fieldErrors };
    updateTaxSettings(businessId, user.id, parsed.data);
    revalidatePath(`/b/${businessId}/settings`);
    revalidatePath(`/b/${businessId}/settings/business-profile`);
    revalidatePath(`/b/${businessId}/settings/tax`);
    revalidatePath(`/b/${businessId}/tax/vat`);
    return {};
  } catch (error) { return { error: actionErrorMessage(error, "VAT settings could not be saved.") }; }
}

export async function answerNotVatRegisteredAction(businessId: string): Promise<TaxActionResult> {
  try {
    const { user } = await requireTaxAdmin(businessId);
    answerNotVatRegistered(businessId, user.id);
    revalidatePath(`/b/${businessId}`, "layout");
    return {};
  } catch (error) { return { error: actionErrorMessage(error, "The answer could not be saved.") }; }
}

export async function createVatPeriodAction(businessId: string, input: unknown): Promise<TaxActionResult> {
  try {
    const { user } = await requireVatPreparer(businessId);
    const parsed = vatPeriodInputSchema.safeParse(input);
    if (!parsed.success) return { error: "Check the marked fields.", fieldErrors: z.flattenError(parsed.error).fieldErrors };
    const id = createVatPeriod(businessId, user.id, parsed.data);
    revalidatePath(`/b/${businessId}/tax/vat`);
    return { id };
  } catch (error) { return { error: actionErrorMessage(error, "The VAT period could not be created."), fieldErrors: actionFieldErrors(error) }; }
}

export async function updateVatPeriodAction(businessId: string, periodId: string, input: unknown): Promise<TaxActionResult> {
  try {
    const { user } = await requireVatPreparer(businessId);
    const parsed = vatPeriodInputSchema.safeParse(input);
    if (!parsed.success) return { error: "Check the marked fields.", fieldErrors: z.flattenError(parsed.error).fieldErrors };
    updateVatPeriod(businessId, user.id, periodId, parsed.data);
    revalidatePath(`/b/${businessId}/tax/vat`, "layout");
    return { id: periodId };
  } catch (error) { return { error: actionErrorMessage(error, "The VAT period could not be saved."), fieldErrors: actionFieldErrors(error) }; }
}

export async function deleteVatPeriodAction(businessId: string, periodId: string): Promise<TaxActionResult> {
  try {
    const { user } = await requireVatPreparer(businessId);
    deleteVatPeriod(businessId, user.id, periodId);
    revalidatePath(`/b/${businessId}/tax/vat`);
    return {};
  } catch (error) { return { error: actionErrorMessage(error, "The VAT period could not be deleted.") }; }
}

export async function removeVatAdjustmentAction(businessId: string, periodId: string, adjustmentId: string): Promise<TaxActionResult> {
  try {
    const { user } = await requireVatPreparer(businessId);
    removeVatAdjustment(businessId, user.id, periodId, adjustmentId);
    revalidatePath(`/b/${businessId}/tax/vat/periods/${periodId}`);
    return {};
  } catch (error) { return { error: actionErrorMessage(error, "The adjustment could not be taken back.") }; }
}

export async function prepareVatPeriodAction(businessId: string, periodId: string): Promise<TaxActionResult> {
  try {
    const { user } = await requireVatPreparer(businessId);
    markVatPeriodPrepared(businessId, user.id, periodId);
    revalidatePath(`/b/${businessId}/tax/vat/periods/${periodId}`);
    return {};
  }
  catch (error) { return { error: actionErrorMessage(error, "The VAT period could not be prepared.") }; }
}

export async function addVatAdjustmentAction(businessId: string, periodId: string, input: unknown): Promise<TaxActionResult> {
  try {
    const { user } = await requireVatPreparer(businessId);
    const parsed = vatAdjustmentInputSchema.safeParse(input);
    if (!parsed.success) return { error: "Check the marked fields.", fieldErrors: z.flattenError(parsed.error).fieldErrors };
    addVatAdjustment(businessId, user.id, periodId, parsed.data);
    revalidatePath(`/b/${businessId}/tax/vat/periods/${periodId}`);
    return {};
  } catch (error) { return { error: actionErrorMessage(error, "The VAT adjustment could not be added.") }; }
}

export async function finalizeVatPeriodAction(businessId: string, periodId: string): Promise<TaxActionResult> {
  try { const { user } = await requireVatPreparer(businessId); finalizeVatPeriod(businessId, user.id, periodId); revalidatePath(`/b/${businessId}/tax/vat`); return {}; }
  catch (error) { return { error: actionErrorMessage(error, "The VAT period could not be finalized.") }; }
}

export async function reopenVatPeriodAction(businessId: string, periodId: string, input: unknown): Promise<TaxActionResult> {
  try {
    const { user } = await requireTaxAdmin(businessId);
    const parsed = reopenPeriodInputSchema.safeParse(input);
    if (!parsed.success) return { error: "Enter a reopening reason.", fieldErrors: z.flattenError(parsed.error).fieldErrors };
    reopenVatPeriod(businessId, user.id, periodId, parsed.data);
    revalidatePath(`/b/${businessId}/tax/vat`);
    return {};
  } catch (error) { return { error: actionErrorMessage(error, "The VAT period could not be reopened.") }; }
}

export async function fileVatPeriodExternallyAction(businessId: string, periodId: string, input: unknown): Promise<TaxActionResult> {
  try {
    const { user } = await requireTaxAdmin(businessId);
    const parsed = filedExternallyInputSchema.safeParse(input);
    if (!parsed.success) return { error: "Check the marked fields.", fieldErrors: z.flattenError(parsed.error).fieldErrors };
    markVatPeriodFiledExternally(businessId, user.id, periodId, parsed.data);
    revalidatePath(`/b/${businessId}/tax/vat`);
    return {};
  } catch (error) { return { error: actionErrorMessage(error, "The external filing record could not be saved.") }; }
}

