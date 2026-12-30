"use server";

import { actionErrorMessage } from "@/lib/action-result";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { countLabel } from "@/core/format";
import { requireModule, requirePermission } from "@/core/permissions/require-module";
import { kickBackgroundRunner } from "@/core/jobs/runner";
import {
  cancelQueuedEInvoice,
  checkEInvoiceStatus,
  completeCustomer,
  customerIsPrivate,
  draftEInvoiceIssues,
  recheckNeedsData,
  recheckEInvoice,
  releaseHeldEInvoice,
  retryEInvoice,
  submitReadyEInvoices,
  submitEInvoice,
} from "./einvoice-service";
import { eInvoiceSettingsInputSchema, saveEInvoiceSettings } from "./settings-service";
import { EINVOICE_ACTION_DONE } from "./domain/status-words";
import { customerDetailsSchema } from "@/modules/customers/customer-input";
import { whatIsMissing, type MissingFrom } from "./readiness/missing";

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
    saveEInvoiceSettings(businessId, user.id, input as never);
    revalidatePath(`/b/${businessId}/settings/tax`);
    revalidatePath(`/b/${businessId}/settings/einvoicing`);
    revalidate(businessId);
    return {};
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

const sourceSchema = z.object({ type: z.enum(["sales_invoice", "sales_credit_note"]), id: z.string().max(64) }).nullable();

/** "Private person" beside a missing TRN: on the invoice form, the draft, the E-invoice tab and in the register. */
export async function privatePersonAction(businessId: string, customerId: string, source: unknown): Promise<EInvoiceActionResult> {
  try {
    const { user } = await requirePermission(businessId, "sales", "edit");
    customerIsPrivate(businessId, user.id, customerId, sourceSchema.parse(source));
    revalidatePath(`/b/${businessId}/customers/${customerId}`);
    revalidate(businessId);
    return { message: "Private person: no e-invoices" };
  } catch (error) {
    return { error: actionErrorMessage(error, "The customer could not be updated.") };
  }
}

/** The customer's missing details, typed on the E-invoice tab. */
export async function completeCustomerAction(businessId: string, customerId: string, details: unknown, source: unknown): Promise<EInvoiceActionResult> {
  try {
    const { user } = await requirePermission(businessId, "sales", "edit");
    completeCustomer(businessId, user.id, customerId, customerDetailsSchema.parse(details), sourceSchema.unwrap().parse(source));
    revalidatePath(`/b/${businessId}/customers/${customerId}`);
    revalidate(businessId);
    return { message: "Customer saved" };
  } catch (error) {
    return { error: actionErrorMessage(error, "The customer could not be updated.") };
  }
}

const draftHintSchema = z.object({
  kind: z.enum(["invoice", "credit_note"]).optional(),
  customerId: z.string().max(64),
  invoiceDate: z.string().max(10).optional(),
  currencyCode: z.string().max(3).optional(),
  paymentMeansCode: z.string().max(8).optional(),
  lines: z.array(z.object({ itemId: z.string().max(64).nullish(), taxCodeId: z.string().max(64).nullish(), description: z.string().max(200).nullish() })).max(500),
});

/** The quiet "E-invoice: details missing" line of the invoice form. Never an error: no hint is shown when it cannot be worked out. */
export async function draftEInvoiceIssuesAction(businessId: string, input: unknown): Promise<MissingFrom[]> {
  try {
    const { user } = await requireModule(businessId, "sales");
    const parsed = draftHintSchema.safeParse(input);
    if (!parsed.success) return [];
    return whatIsMissing(draftEInvoiceIssues(businessId, user.id, parsed.data));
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
    if (skipped) return { warning: `Sending ${countLabel(queued, "e-invoice")} · ${skipped} need${skipped === 1 ? "s" : ""} attention` };
    return { message: queued ? `Sending ${countLabel(queued, "e-invoice")}.` : "No e-invoices are ready to send." };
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

