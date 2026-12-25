"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { z } from "zod";
import { requirePermission, requireSavePermission } from "@/core/permissions/require-module";
import { actionErrorMessage, type ActionResult } from "@/lib/action-result";
import { manualJournalInputSchema, type ManualJournalIntent } from "./manual-journal-input";
import { deleteManualJournal, postManualJournal, saveManualJournal, voidManualJournal } from "./services/manual-journal-service";

function revalidateJournal(businessId: string, journalId?: string) {
  revalidatePath(`/b/${businessId}/accounting/journal`);
  if (journalId) revalidatePath(`/b/${businessId}/accounting/journal/${journalId}`);
  revalidatePath(`/b/${businessId}/reports`);
}

export async function saveManualJournalAction(
  businessId: string,
  journalId: string | null,
  input: unknown,
  intent: ManualJournalIntent,
): Promise<ActionResult> {
  let id: string;
  try {
    const { user } = await requireSavePermission(businessId, "accounting", journalId, intent);
    const parsed = manualJournalInputSchema.safeParse(input);
    if (!parsed.success) {
      return { error: "Check the journal entry fields.", fieldErrors: z.flattenError(parsed.error).fieldErrors };
    }
    id = saveManualJournal(businessId, user.id, parsed.data, intent, journalId ?? undefined);
  } catch (error) {
    return { error: actionErrorMessage(error, "The journal entry could not be saved.") };
  }
  revalidateJournal(businessId, id);
  redirect(`/b/${businessId}/accounting/journal/${id}?notice=${intent === "post" ? "Journal entry posted" : "Draft saved"}`);
}

export async function postManualJournalAction(businessId: string, journalId: string): Promise<ActionResult> {
  try {
    const { user } = await requirePermission(businessId, "accounting", "post");
    postManualJournal(businessId, user.id, journalId);
    revalidateJournal(businessId, journalId);
    return {};
  } catch (error) {
    return { error: actionErrorMessage(error, "The journal entry could not be posted.") };
  }
}

export async function voidManualJournalAction(businessId: string, journalId: string): Promise<ActionResult> {
  try {
    const { user } = await requirePermission(businessId, "accounting", "delete");
    voidManualJournal(businessId, user.id, journalId);
    revalidateJournal(businessId, journalId);
    return {};
  } catch (error) {
    return { error: actionErrorMessage(error, "The journal entry could not be voided.") };
  }
}

export async function deleteManualJournalAction(businessId: string, journalId: string): Promise<ActionResult> {
  try {
    const { user } = await requirePermission(businessId, "accounting", "delete");
    deleteManualJournal(businessId, user.id, journalId);
    revalidateJournal(businessId);
    return {};
  } catch (error) {
    return { error: actionErrorMessage(error, "The journal entry could not be deleted.") };
  }
}
