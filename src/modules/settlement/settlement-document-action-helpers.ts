import { redirect } from "next/navigation";
import { z } from "zod";
import { requirePermission } from "@/core/permissions/require-module";
import { runBatch, type BatchActionResult } from "@/modules/shared/batch";
import { getBusinessDb } from "@/core/db/business";
import type { ActionResult } from "@/lib/action-result";
import {
  APPROVALS_AND_OVERVIEW,
  actionErrorMessage,
  businessPath,
  documentUrl,
  revalidateBusinessDocument,
} from "@/modules/documents/engine/document-action-helpers";

/**
 * Server-action bodies shared by receipts and supplier payments. The modules'
 * `actions.ts` ("use server") keep their exported actions and pass a
 * {@link SettlementActionTarget} plus the service command to run; permission
 * checks, messages and revalidated pages are those each action had before.
 */

export type SettlementActionTarget = {
  /** Permission module: "sales" for receipts, "purchases" for supplier payments. */
  module: "sales" | "purchases";
  /** List section, e.g. `sales/receipts`. */
  section: string;
  /** The invoice list that shows what each settlement settled, e.g. `sales/invoices`. */
  invoices: string;
  schema: z.ZodType;
  /** Table and number column, for the document numbers in batch results. */
  table: string;
  numberColumn: string;
  messages: {
    invalidInput: string;
    submittedNotice: string;
    postedNotice: string;
    updatedNotice: string;
    createFailed: string;
    updateFailed: string;
    voidFailed: string;
    submitFailed: string;
    deleteFailed: string;
  };
};

export type SettlementActionResult = {
  error?: string;
  fieldErrors?: Record<string, string[]>;
  /** Set when afterSave is "stay" (e.g. the Record Payment side sheet). */
  saved?: { id: string; number: string; documentStatus: string };
};

type CreatedSettlement = { id: string; paymentNumber: string; documentStatus: string };

export async function createSettlementDocumentAction<Data>(
  target: SettlementActionTarget & { schema: z.ZodType<Data> },
  businessId: string,
  input: unknown,
  afterSave: "view" | "new" | "stay",
  create: (userId: string, data: Data) => CreatedSettlement,
): Promise<SettlementActionResult> {
  const { user } = await requirePermission(businessId, target.module, "create");
  const parsed = target.schema.safeParse(input);
  if (!parsed.success) {
    return { error: target.messages.invalidInput, fieldErrors: z.flattenError(parsed.error).fieldErrors as Record<string, string[]> };
  }
  let result: CreatedSettlement;
  try {
    result = create(user.id, parsed.data);
  } catch (error) {
    return { error: actionErrorMessage(error, target.messages.createFailed) };
  }
  // "stay" (the Record Payment sheet on an invoice) also refreshes every invoice page.
  revalidateBusinessDocument(businessId, target.section, [], [
    target.invoices,
    ...APPROVALS_AND_OVERVIEW,
    ...(afterSave === "stay" ? [{ layout: target.invoices }] : []),
  ]);
  const notice = result.documentStatus === "pending_approval" ? target.messages.submittedNotice : target.messages.postedNotice;
  if (afterSave === "stay") {
    return { saved: { id: result.id, number: result.paymentNumber, documentStatus: result.documentStatus } };
  }
  const basePath = businessPath(businessId, target.section);
  if (afterSave === "new") {
    redirect(documentUrl(`${basePath}/new`, { notice, fresh: Date.now() }));
  }
  redirect(documentUrl(`${basePath}/${result.id}`, { notice }));
}

export async function updateSettlementDocumentAction<Data>(
  target: SettlementActionTarget & { schema: z.ZodType<Data> },
  businessId: string,
  documentId: string,
  input: unknown,
  update: (userId: string, data: Data) => void,
): Promise<SettlementActionResult> {
  const { user } = await requirePermission(businessId, target.module, "edit");
  const parsed = target.schema.safeParse(input);
  if (!parsed.success) {
    return { error: target.messages.invalidInput, fieldErrors: z.flattenError(parsed.error).fieldErrors as Record<string, string[]> };
  }
  try {
    update(user.id, parsed.data);
  } catch (error) {
    return { error: actionErrorMessage(error, target.messages.updateFailed) };
  }
  // The invoices it settled before and settles now, and the statement line it may have been matched to.
  revalidateBusinessDocument(businessId, target.section, [documentId], [{ layout: target.invoices }, { layout: "banking" }, ...APPROVALS_AND_OVERVIEW]);
  redirect(documentUrl(`${businessPath(businessId, target.section)}/${documentId}`, { notice: target.messages.updatedNotice }));
}

export async function voidSettlementDocumentAction(
  target: SettlementActionTarget,
  businessId: string,
  documentId: string,
  run: (userId: string) => void,
): Promise<ActionResult> {
  const { user } = await requirePermission(businessId, target.module, "delete");
  try {
    run(user.id);
    // A cheque cleared into the settlement reopens.
    revalidateBusinessDocument(businessId, target.section, [documentId], [{ layout: "banking/pdcs" }]);
    return {};
  } catch (error) {
    return { error: actionErrorMessage(error, target.messages.voidFailed) };
  }
}

export async function submitOrPostDraftSettlementDocumentAction(
  target: SettlementActionTarget,
  businessId: string,
  documentId: string,
  intent: "post" | "submit_approval",
  run: (userId: string) => { documentStatus: string },
): Promise<ActionResult<{ documentStatus: string }>> {
  const { user, access } = await requirePermission(businessId, target.module, "edit");
  if (intent !== "submit_approval" && !access.requiresApproval) {
    await requirePermission(businessId, target.module, "post");
  }
  try {
    const result = run(user.id);
    revalidateBusinessDocument(businessId, target.section, [documentId], [target.invoices, ...APPROVALS_AND_OVERVIEW]);
    return { documentStatus: result.documentStatus };
  } catch (error) {
    return { error: actionErrorMessage(error, target.messages.submitFailed) };
  }
}

export async function deleteDraftSettlementDocumentAction(
  target: SettlementActionTarget,
  businessId: string,
  run: (userId: string) => void,
): Promise<ActionResult> {
  const { user } = await requirePermission(businessId, target.module, "delete");
  try {
    run(user.id);
    revalidateBusinessDocument(businessId, target.section, [], APPROVALS_AND_OVERVIEW);
    return {};
  } catch (error) {
    return { error: actionErrorMessage(error, target.messages.deleteFailed) };
  }
}

function documentNumber(target: SettlementActionTarget, businessId: string, userId: string) {
  const { sqlite } = getBusinessDb(businessId, userId);
  const query = sqlite.prepare(`SELECT ${target.numberColumn} AS n FROM ${target.table} WHERE id = ?`);
  return (id: string) => (query.get(id) as { n: string } | undefined)?.n;
}

/** Batch void or draft delete: runs each id, then revalidates the list and `related`. */
export async function batchSettlementDocumentAction(
  target: SettlementActionTarget,
  businessId: string,
  ids: string[],
  related: string[],
  run: (userId: string, id: string) => void,
): Promise<BatchActionResult> {
  const { user } = await requirePermission(businessId, target.module, "delete");
  const result = runBatch(ids, (id) => run(user.id, id), documentNumber(target, businessId, user.id));
  revalidateBusinessDocument(businessId, target.section, [], related);
  return result;
}
