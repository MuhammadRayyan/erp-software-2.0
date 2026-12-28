import { cancelOrCorrectInvoice, getCancelPlan } from "../../src/modules/documents/engine/cancel-or-correct";

/**
 * "Cancel it and make a corrected copy" for a sales invoice the customer never
 * received, in one call: voided while that is open, else a full credit note.
 */
export type ReissuePlan = { method: "void" } | { method: "credit_note" | "blocked" | "copy_only"; why: string };

function outcomeFor(businessId: string, userId: string, invoiceId: string) {
  const outcomes = getCancelPlan(businessId, userId, "sales", invoiceId).outcomes;
  return outcomes.find((entry) => entry.choice === "copy" && entry.way === "void") ?? outcomes.find((entry) => entry.choice === "copy") ?? outcomes[0];
}

export function getReissuePlan(businessId: string, userId: string, invoiceId: string): ReissuePlan {
  const outcome = outcomeFor(businessId, userId, invoiceId);
  if (outcome.blocked) return { method: "blocked", why: outcome.blocked };
  return outcome.way === "void" ? { method: "void" } : { method: outcome.way === "note" ? "credit_note" : "copy_only", why: outcome.lines[0] };
}

export function reissueInvoice(businessId: string, userId: string, invoiceId: string, reason: string) {
  const { way } = outcomeFor(businessId, userId, invoiceId);
  const { copyId, noteId } = cancelOrCorrectInvoice(businessId, userId, "sales", invoiceId, { choice: "copy", way, reason });
  return { newInvoiceId: copyId!, creditNoteId: noteId, method: way === "note" ? "credit_note" : way };
}

/** The dialog offers a void. */
export const canVoidInvoice = (businessId: string, userId: string, invoiceId: string) =>
  getCancelPlan(businessId, userId, "sales", invoiceId).outcomes.some((entry) => entry.way === "void" && !entry.blocked);
