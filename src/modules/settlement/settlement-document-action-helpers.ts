import { redirect } from "next/navigation";
import { z } from "zod";
import { requirePermission } from "@/core/permissions/require-module";
import { runBatch, type BatchActionResult } from "@/modules/shared/batch";
import { getBusinessDb } from "@/core/db/business";
import { matchRecordedLine } from "@/modules/banking/matching-service";
import type { MatchSourceType } from "@/modules/banking/matching-types";
import { isRedirectError, type ActionResult } from "@/lib/action-result";
import {
  APPROVALS_AND_OVERVIEW,
  actionErrorMessage,
  businessPath,
  documentUrl,
  revalidateBusinessDocument,
  type RelatedDocumentPath,
} from "@/modules/documents/engine/document-action-helpers";

/**
 * Server-action bodies shared by receipts, supplier payments and refunds. The modules'
 * `actions.ts` ("use server") keep their exported actions and pass a
 * {@link SettlementActionTarget} plus the service command to run; permission
 * checks, messages and revalidated pages are those each action had before.
 */

export type SettlementActionTarget = {
  /** Permission module: "sales" for a customer's documents, "purchases" for a supplier's. */
  module: "sales" | "purchases";
  /** List section, e.g. `sales/receipts`. */
  section: string;
  /** The invoice list that shows what each settlement settled, e.g. `sales/invoices`. */
  invoices: string;
  /** Other pages each change shows on: a refund's credits, party and bank account. */
  related?: readonly RelatedDocumentPath[];
  schema: z.ZodType;
  /** What a bank statement line calls it. */
  source: MatchSourceType;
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

/** A refused permission (or a read-only account) is an answer to the form or dialog, not a crash. */
async function permitted(businessId: string, module: SettlementActionTarget["module"], action: "create" | "edit" | "delete" | "post") {
  try {
    return { ...(await requirePermission(businessId, module, action)), error: undefined };
  } catch (error) {
    if (isRedirectError(error)) throw error;
    return { error: actionErrorMessage(error, "You don't have access to do this.") };
  }
}

type CreatedSettlement = { id: string; paymentNumber: string; documentStatus: string };

export async function createSettlementDocumentAction<Data>(
  target: SettlementActionTarget & { schema: z.ZodType<Data> },
  businessId: string,
  input: unknown,
  afterSave: "view" | "stay",
  create: (userId: string, data: Data) => CreatedSettlement,
): Promise<SettlementActionResult> {
  const permission = await permitted(businessId, target.module, "create");
  if (permission.error !== undefined) return { error: permission.error };
  const { user } = permission;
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
  const fromStatement = matchRecordedLine(businessId, user.id, input, target.source, [result.id]);
  // "stay" (the Record Payment sheet on an invoice) also refreshes every invoice page.
  revalidateBusinessDocument(businessId, target.section, [], [
    target.invoices,
    ...APPROVALS_AND_OVERVIEW,
    ...(afterSave === "stay" ? [{ layout: target.invoices }] : []),
    ...(fromStatement ? [{ layout: "banking" }] : []),
    ...(target.related ?? []),
  ]);
  const notice = result.documentStatus === "pending_approval" ? target.messages.submittedNotice : target.messages.postedNotice;
  if (afterSave === "stay") {
    return { saved: { id: result.id, number: result.paymentNumber, documentStatus: result.documentStatus } };
  }
  redirect(documentUrl(`${businessPath(businessId, target.section)}/${result.id}`, { notice }));
}

export async function updateSettlementDocumentAction<Data>(
  target: SettlementActionTarget & { schema: z.ZodType<Data> },
  businessId: string,
  documentId: string,
  input: unknown,
  update: (userId: string, data: Data) => void,
): Promise<SettlementActionResult> {
  const permission = await permitted(businessId, target.module, "edit");
  if (permission.error !== undefined) return { error: permission.error };
  const { user } = permission;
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
  revalidateBusinessDocument(businessId, target.section, [documentId], [{ layout: target.invoices }, { layout: "banking" }, ...APPROVALS_AND_OVERVIEW, ...(target.related ?? [])]);
  redirect(documentUrl(`${businessPath(businessId, target.section)}/${documentId}`, { notice: target.messages.updatedNotice }));
}

export async function voidSettlementDocumentAction(
  target: SettlementActionTarget,
  businessId: string,
  documentId: string,
  run: (userId: string) => void,
): Promise<ActionResult> {
  const permission = await permitted(businessId, target.module, "delete");
  if (permission.error !== undefined) return { error: permission.error };
  const { user } = permission;
  try {
    run(user.id);
    // The invoices it settled open again, and so does a cheque cleared into it.
    revalidateBusinessDocument(businessId, target.section, [documentId], [{ layout: target.invoices }, { layout: "banking/pdcs" }, ...(target.related ?? [])]);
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
  const permission = await permitted(businessId, target.module, "edit");
  if (permission.error !== undefined) return { error: permission.error };
  const { user, access } = permission;
  if (intent !== "submit_approval" && !access.requiresApproval) {
    const post = await permitted(businessId, target.module, "post");
    if (post.error !== undefined) return { error: post.error };
  }
  try {
    const result = run(user.id);
    revalidateBusinessDocument(businessId, target.section, [documentId], [target.invoices, ...APPROVALS_AND_OVERVIEW, ...(target.related ?? [])]);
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
  const permission = await permitted(businessId, target.module, "delete");
  if (permission.error !== undefined) return { error: permission.error };
  const { user } = permission;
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
  revalidateBusinessDocument(businessId, target.section, [], [...related, ...(target.related ?? [])]);
  return result;
}
