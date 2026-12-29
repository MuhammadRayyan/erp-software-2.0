import { CANCEL_OR_CORRECT } from "@/lib/undo-words";
import type { EInvoiceDisplayStatus, EInvoiceStatus } from "./status";

/**
 * The words for each e-invoice status, in one place (flow finding F4): badges,
 * headlines, toasts, refusals, lock messages and the activity log all read
 * them here. Vocabulary: Send, Sent, Delivered, Needs details.
 */
type StatusWords = {
  /** Badges, lists and filters. */
  label: string;
  /** Headline on the e-invoice tab. */
  headline: string;
  /** One sentence under the headline. */
  help: string;
  /** Activity log, after "E-invoice for invoice INV-1: ". */
  log: string;
};

export const EINVOICE_STATUS_WORDS: Record<EInvoiceDisplayStatus, StatusWords> = {
  NotApplicable: { label: "Not needed", headline: "No e-invoice needed", help: "No e-invoice is issued for this document.", log: "not needed" },
  Unsupported: { label: "Can't be made here", headline: "Can't be made here", help: "This document needs an e-invoice that this app can't make yet.", log: "can't be made here" },
  NeedsData: { label: "Needs details", headline: "Some details are missing", help: "Complete the items below, then check again.", log: "needs details" },
  Ready: { label: "Ready to send", headline: "Ready to send", help: "The e-invoice is complete and passed the checks. Send it when you are ready.", log: "ready to send" },
  Queued: { label: "Sending", headline: "Waiting to be sent", help: "It will be sent in a moment. This page updates by itself.", log: "sending" },
  Submitting: { label: "Sending", headline: "Sending…", help: "It is being sent now. This page updates by itself.", log: "sending" },
  Submitted: { label: "Sent", headline: "Sent, waiting for confirmation", help: "The provider has received it and is delivering it. This page updates by itself.", log: "sent" },
  Accepted: { label: "Delivered", headline: "Delivered", help: "Delivered to the customer and reported to the FTA. The document can no longer be edited; correct it with a credit note.", log: "delivered" },
  Rejected: { label: "Rejected", headline: "Rejected", help: "The e-invoice was refused.", log: "rejected" },
  Failed: { label: "Not sent yet", headline: "Could not reach the provider", help: "Sending will be retried automatically, or you can retry now.", log: "not sent yet" },
  Held: { label: "On hold", headline: "On hold", help: "This e-invoice is on hold and will not be sent until an administrator releases it.", log: "on hold" },
};

export const statusLabel = (status: EInvoiceDisplayStatus) => EINVOICE_STATUS_WORDS[status].label;

/** Toasts after a user action. */
export const EINVOICE_ACTION_DONE = {
  send: "Sending.",
  retry: "Trying again.",
  cancel: "Sending cancelled.",
  check: "Checking the status.",
  release: "Released. Ready to send.",
  stillMissing: "Some details are still missing.",
  notNeeded: "This document does not need an e-invoice.",
  unsupported: "This e-invoice can't be made here.",
  ready: "Ready to send.",
} as const;

/** Why an action is refused for a document in `status`. */
export function refusal(action: "send" | "rebuild", status: EInvoiceDisplayStatus) {
  const label = statusLabel(status);
  return action === "send"
    ? `This e-invoice can't be sent: it is "${label}".`
    : `This e-invoice can't be checked again: it is "${label}".`;
}

const SOURCE_LABEL = { sales_invoice: "invoice", sales_credit_note: "credit note" } as const;

/**
 * Why the source document cannot be changed while its e-invoice is in
 * `status` (guard.ts decides when; a rejection passes its stage).
 */
export function lockMessage(sourceType: keyof typeof SOURCE_LABEL, status: EInvoiceStatus, rejectionStage?: string | null) {
  const label = SOURCE_LABEL[sourceType];
  const correction = sourceType === "sales_invoice"
    ? `Use ${CANCEL_OR_CORRECT} on the invoice.`
    : "Correct it with a new invoice or credit note.";
  switch (status) {
    case "Queued": return `This ${label}'s e-invoice is being sent. Cancel sending first, then edit it.`;
    case "Submitting":
    case "Submitted": return `This ${label} has been sent as an e-invoice and can no longer be changed. ${correction}`;
    case "Accepted": return `This ${label} was delivered as an e-invoice and can no longer be changed. ${correction}`;
    case "Failed": return `Sending this ${label}'s e-invoice did not work yet and is tried again. The provider may have it already, so the ${label} cannot be changed. ${correction}`;
    case "Held": return `This ${label}'s e-invoice is on hold. Release or review it in E-invoicing before changing the document.`;
    case "Rejected": return `This ${label}'s e-invoice was rejected after it was sent (${rejectionStage ?? "unknown"} stage). ${correction}`;
    default: return null;
  }
}
