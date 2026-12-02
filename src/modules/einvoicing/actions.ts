"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { requirePermission } from "@/core/permissions/require-module";
import { kickBackgroundRunner } from "@/core/jobs/runner";
import {
  cancelQueuedEInvoice,
  checkEInvoiceStatus,
  customerEInvoiceReadiness,
  recheckAllNeedsData,
  recheckEInvoice,
  releaseHeldEInvoice,
  retryEInvoice,
  submitAllReadyEInvoices,
  submitEInvoice,
} from "./einvoice-service";
import { eInvoiceSettingsInputSchema, saveEInvoiceSettings } from "./settings-service";

/** `warning`: the action ran but the outcome still needs the user (e.g. data still missing). */
export type EInvoiceActionResult = { error?: string; fieldErrors?: Record<string, string[]>; message?: string; warning?: string };

function message(error: unknown, fallback: string) {
  return error instanceof Error ? error.message.replace(/^PERMISSION_DENIED:\s*/, "") : fallback;
}

function revalidate(businessId: string) {
  revalidatePath(`/b/${businessId}/einvoicing`);
  revalidatePath(`/b/${businessId}/sales/invoices`, "layout");
  revalidatePath(`/b/${businessId}/sales/credit-notes`, "layout");
}

export async function saveEInvoiceSettingsAction(businessId: string, input: unknown): Promise<EInvoiceActionResult> {
  try {
    const { user } = await requirePermission(businessId, "einvoicing", "configure");
    const parsed = eInvoiceSettingsInputSchema.safeParse(input);
    if (!parsed.success) return { error: "Check the e-invoicing settings.", fieldErrors: z.flattenError(parsed.error).fieldErrors };
    const result = saveEInvoiceSettings(businessId, user.id, input as never);
    revalidatePath(`/b/${businessId}/settings/tax`);
    revalidatePath(`/b/${businessId}/settings/einvoicing`);
    revalidate(businessId);
    return { message: result.reset ? `${result.reset} test e-invoice(s) were reset to Ready.` : undefined };
  } catch (error) {
    return { error: message(error, "E-invoicing settings could not be saved.") };
  }
}

const documentAction = (run: (businessId: string, userId: string, documentId: string) => unknown, permission: "submit" | "configure", done: string) =>
  async (businessId: string, documentId: string): Promise<EInvoiceActionResult> => {
    try {
      const { user } = await requirePermission(businessId, "einvoicing", permission);
      run(businessId, user.id, documentId);
      kickBackgroundRunner(businessId);
      revalidate(businessId);
      return { message: done };
    } catch (error) {
      return { error: message(error, "The e-invoice action failed.") };
    }
  };

export const submitEInvoiceAction = documentAction(submitEInvoice, "submit", "Queued for submission.");
export const retryEInvoiceAction = documentAction(retryEInvoice, "submit", "Retry queued.");
export const cancelQueuedEInvoiceAction = documentAction(cancelQueuedEInvoice, "submit", "Submission cancelled.");
export const checkEInvoiceStatusAction = documentAction(checkEInvoiceStatus, "submit", "Status check queued.");
export const releaseHeldEInvoiceAction = documentAction(releaseHeldEInvoice, "configure", "Released; the e-invoice is Ready.");

export async function recheckEInvoiceAction(businessId: string, sourceType: "sales_invoice" | "sales_credit_note", sourceId: string): Promise<EInvoiceActionResult> {
  try {
    const { user } = await requirePermission(businessId, "einvoicing", "submit");
    const result = recheckEInvoice(businessId, user.id, sourceType, sourceId);
    kickBackgroundRunner(businessId);
    revalidate(businessId);
    if (result.status === "NeedsData") return { warning: "Some information is still missing." };
    return { message: result.status === "NotApplicable" ? "This document does not need an e-invoice." : `E-invoice ${result.status === "Queued" ? "built and queued" : "ready to send"}.` };
  } catch (error) {
    return { error: message(error, "The e-invoice could not be re-checked.") };
  }
}

export async function submitAllReadyAction(businessId: string): Promise<EInvoiceActionResult> {
  try {
    const { user } = await requirePermission(businessId, "einvoicing", "submit");
    const count = submitAllReadyEInvoices(businessId, user.id);
    kickBackgroundRunner(businessId);
    revalidate(businessId);
    return { message: count ? `${count} e-invoice(s) queued.` : "No e-invoices are ready." };
  } catch (error) {
    return { error: message(error, "The e-invoices could not be queued.") };
  }
}

export async function recheckAllNeedsDataAction(businessId: string): Promise<EInvoiceActionResult> {
  try {
    const { user } = await requirePermission(businessId, "einvoicing", "submit");
    const result = recheckAllNeedsData(businessId, user.id);
    kickBackgroundRunner(businessId);
    revalidate(businessId);
    return { message: `${result.checked} re-checked, ${result.ready} now ready.` };
  } catch (error) {
    return { error: message(error, "The e-invoices could not be re-checked.") };
  }
}

/** Buyer readiness of a customer, for the warning on the invoice and credit note forms (null when e-invoicing is off). */
export async function getCustomerEInvoiceReadinessAction(businessId: string, customerId: string) {
  try {
    const { user } = await requirePermission(businessId, "sales", "view");
    return customerEInvoiceReadiness(businessId, user.id, customerId);
  } catch {
    return null;
  }
}
