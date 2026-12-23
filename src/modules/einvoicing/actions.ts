"use server";

import { actionErrorMessage } from "@/lib/action-result";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { requireModule, requirePermission } from "@/core/permissions/require-module";
import { kickBackgroundRunner } from "@/core/jobs/runner";
import {
  cancelQueuedEInvoice,
  checkEInvoiceStatus,
  draftEInvoiceIssues,
  recheckNeedsData,
  recheckEInvoice,
  releaseHeldEInvoice,
  retryEInvoice,
  submitReadyEInvoices,
  submitEInvoice,
} from "./einvoice-service";
import { eInvoiceSettingsInputSchema, saveEInvoiceSettings } from "./settings-service";
import { EINVOICE_ACTION_DONE, statusLabel } from "./domain/status-words";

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
    return { message: result.reset ? `${result.reset} practice e-invoice(s) are "${statusLabel("Ready")}" again.` : undefined };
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

export const submitEInvoiceAction = documentAction(submitEInvoice, "submit", EINVOICE_ACTION_DONE.send);
export const retryEInvoiceAction = documentAction(retryEInvoice, "submit", EINVOICE_ACTION_DONE.retry);
export const cancelQueuedEInvoiceAction = documentAction(cancelQueuedEInvoice, "submit", EINVOICE_ACTION_DONE.cancel);
export const checkEInvoiceStatusAction = documentAction(checkEInvoiceStatus, "submit", EINVOICE_ACTION_DONE.check);
export const releaseHeldEInvoiceAction = documentAction(releaseHeldEInvoice, "configure", EINVOICE_ACTION_DONE.release);

export async function recheckEInvoiceAction(businessId: string, sourceType: "sales_invoice" | "sales_credit_note", sourceId: string): Promise<EInvoiceActionResult> {
  try {
    const { user } = await requirePermission(businessId, "einvoicing", "submit");
    const result = recheckEInvoice(businessId, user.id, sourceType, sourceId);
    kickBackgroundRunner(businessId);
    revalidate(businessId);
    if (result.status === "NeedsData") return { warning: EINVOICE_ACTION_DONE.stillMissing };
    if (result.status === "NotApplicable") return result.unsupported ? { warning: EINVOICE_ACTION_DONE.unsupported } : { message: EINVOICE_ACTION_DONE.notNeeded };
    return { message: result.status === "Queued" ? EINVOICE_ACTION_DONE.send : EINVOICE_ACTION_DONE.ready };
  } catch (error) {
    return { error: actionErrorMessage(error, "The e-invoice could not be re-checked.") };
  }
}

const draftHintSchema = z.object({
  customerId: z.string().max(64),
  invoiceDate: z.string().max(10).optional(),
  currencyCode: z.string().max(3).optional(),
  paymentMeansCode: z.string().max(8).optional(),
  lines: z.array(z.object({ itemId: z.string().max(64).nullish(), taxCodeId: z.string().max(64).nullish(), description: z.string().max(200).nullish() })).max(500),
});

/** The quiet "E-invoice: details missing" line of the invoice form. Never an error: no hint is shown when it cannot be worked out. */
export async function draftEInvoiceIssuesAction(businessId: string, input: unknown): Promise<{ ruleId: string; message: string; fix: { target: string; id?: string | null } }[]> {
  try {
    const { user } = await requireModule(businessId, "sales");
    const parsed = draftHintSchema.safeParse(input);
    if (!parsed.success) return [];
    return draftEInvoiceIssues(businessId, user.id, parsed.data).map(({ ruleId, message, fix }) => ({ ruleId, message, fix }));
  } catch {
    return [];
  }
}

export async function submitReadyAction(businessId: string, documentIds: string[]): Promise<EInvoiceActionResult> {
  try {
    const { user } = await requirePermission(businessId, "einvoicing", "submit");
    const { queued, skipped } = submitReadyEInvoices(businessId, user.id, documentIdsSchema.parse(documentIds));
    kickBackgroundRunner(businessId);
    revalidate(businessId);
    if (skipped) return { warning: `Sending ${queued} e-invoice(s) · ${skipped} need${skipped === 1 ? "s" : ""} attention` };
    return { message: queued ? `Sending ${queued} e-invoice(s).` : "No e-invoices are ready to send." };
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
    return { message: `${result.checked} checked again, ${result.ready} now ready to send.` };
  } catch (error) {
    return { error: actionErrorMessage(error, "The e-invoices could not be re-checked.") };
  }
}

