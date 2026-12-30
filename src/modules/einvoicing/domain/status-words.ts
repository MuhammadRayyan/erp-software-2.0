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
  /** One sentence under the headline, where the headline and the button don't say it all. */
  help?: string;
  /** Activity log, after "E-invoice for invoice INV-1: ". */
  log: string;
};

export const EINVOICE_STATUS_WORDS: Record<EInvoiceDisplayStatus, StatusWords> = {
  NotApplicable: { label: "Not needed", headline: "No e-invoice needed", log: "not needed" },
  Unsupported: { label: "Can't be made here", headline: "Can't be made here", log: "can't be made here" },
  NeedsData: { label: "Needs details", headline: "Details are missing", log: "needs details" },
  Ready: { label: "Ready to send", headline: "Ready to send", log: "ready to send" },
  Queued: { label: "Sending", headline: "Sending…", log: "sending" },
  Submitting: { label: "Sending", headline: "Sending…", log: "sending" },
  Submitted: { label: "Sent", headline: "Sent, waiting for confirmation", log: "sent" },
  Accepted: { label: "Delivered", headline: "Delivered", log: "delivered" },
  Rejected: { label: "Rejected", headline: "Rejected", log: "rejected" },
  Cancelled: { label: "Cancelled", headline: "Cancelled", log: "cancelled" },
  Failed: { label: "Not sent yet", headline: "Could not reach the provider", log: "not sent yet" },
  Held: { label: "On hold", headline: "On hold", help: "An administrator has to release it before it is sent.", log: "on hold" },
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
 * `status` (guard.ts decides when).
 */
export function lockMessage(sourceType: keyof typeof SOURCE_LABEL, status: EInvoiceStatus) {
  const label = SOURCE_LABEL[sourceType];
  const change = sourceType === "sales_invoice" ? ` To change it: ${CANCEL_OR_CORRECT}.` : " It can't be changed any more.";
  switch (status) {
    case "Queued": return `This ${label}'s e-invoice is being sent. Cancel sending first, then edit it.`;
    case "Submitting":
    case "Submitted": return `Sent as an e-invoice.${change}`;
    case "Accepted": return `Delivered as an e-invoice.${change}`;
    case "Failed": return `The provider may have this e-invoice already.${change}`;
    case "Held": return `This ${label}'s e-invoice is on hold. Release it in E-invoicing first.`;
    case "Rejected": return `Its e-invoice was rejected after it was sent.${change}`;
    default: return null;
  }
}
