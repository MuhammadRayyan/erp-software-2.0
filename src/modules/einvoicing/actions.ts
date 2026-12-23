"use server";

import { actionErrorMessage } from "@/lib/action-result";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { requirePermission } from "@/core/permissions/require-module";
import { kickBackgroundRunner } from "@/core/jobs/runner";
import {
  cancelQueuedEInvoice,
  checkEInvoiceStatus,
  recheckNeedsData,
  recheckEInvoice,
  releaseHeldEInvoice,
  retryEInvoice,
  submitReadyEInvoices,
  submitEInvoice,
} from "./einvoice-service";
import { eInvoiceSettingsInputSchema, saveEInvoiceSettings } from "./settings-service";

/** `warning`: the action ran but the outcome still needs the user (e.g. data still missing). */
export type EInvoiceActionResult = { error?: string; fieldErrors?: Record<string, string[]>; message?: string; warning?: string };

/** The e-invoices a bulk action covers (the register shows at most 500). */
const documentIdsSchema = z.array(z.string().max(64)).max(500);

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
    return { error: actionErrorMessage(error, "E-invoicing settings could not be saved.") };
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
      return { error: actionErrorMessage(error, "The e-invoice action failed.") };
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
    return { error: actionErrorMessage(error, "The e-invoice could not be re-checked.") };
  }
}

export async function submitReadyAction(businessId: string, documentIds: string[]): Promise<EInvoiceActionResult> {
  try {
    const { user } = await requirePermission(businessId, "einvoicing", "submit");
    const { queued, skipped } = submitReadyEInvoices(businessId, user.id, documentIdsSchema.parse(documentIds));
    kickBackgroundRunner(businessId);
    revalidate(businessId);
    if (skipped) return { warning: `${queued} e-invoice(s) queued · ${skipped} need${skipped === 1 ? "s" : ""} attention` };
    return { message: queued ? `${queued} e-invoice(s) queued.` : "No e-invoices are ready." };
  } catch (error) {
    return { error: actionErrorMessage(error, "The e-invoices could not be queued.") };
  }
}

export async function recheckNeedsDataAction(businessId: string, documentIds: string[]): Promise<EInvoiceActionResult> {
  try {
    const { user } = await requirePermission(businessId, "einvoicing", "submit");
    const result = recheckNeedsData(businessId, user.id, documentIdsSchema.parse(documentIds));
    kickBackgroundRunner(businessId);
    revalidate(businessId);
    return { message: `${result.checked} re-checked, ${result.ready} now ready.` };
  } catch (error) {
    return { error: actionErrorMessage(error, "The e-invoices could not be re-checked.") };
  }
}

