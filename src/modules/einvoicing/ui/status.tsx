import Link from "@/components/ui/link";
import { Badge } from "@/components/ui/badge";
import type { EInvoiceStatus } from "@/modules/einvoicing/outbox/document-service";

export type EInvoiceTone = "neutral" | "info" | "success" | "warning" | "danger";

export const EINVOICE_STATUS_TONE: Record<EInvoiceStatus, EInvoiceTone> = {
  NotApplicable: "neutral",
  NeedsData: "warning",
  Ready: "info",
  Queued: "info",
  Submitting: "info",
  Submitted: "info",
  Accepted: "success",
  Rejected: "danger",
  Failed: "danger",
  Held: "warning",
};

/** Short label for badges, lists and filters. */
export const EINVOICE_STATUS_LABEL: Record<EInvoiceStatus, string> = {
  NotApplicable: "Not applicable",
  NeedsData: "Needs data",
  Ready: "Ready",
  Queued: "Queued",
  Submitting: "Sending",
  Submitted: "Submitted",
  Accepted: "Accepted",
  Rejected: "Rejected",
  Failed: "Failed",
  Held: "Held",
};

/** Headline on the e-invoice tab: what the status means for the user, in plain words. */
export const EINVOICE_STATUS_HEADLINE: Record<EInvoiceStatus, string> = {
  NotApplicable: "No e-invoice needed",
  NeedsData: "Some information is missing",
  Ready: "Ready to send",
  Queued: "Waiting to be sent",
  Submitting: "Sending…",
  Submitted: "Sent, waiting for confirmation",
  Accepted: "Accepted",
  Rejected: "Rejected",
  Failed: "Could not reach the provider",
  Held: "On hold",
};

export const EINVOICE_STATUS_HELP: Record<EInvoiceStatus, string> = {
  NotApplicable: "No e-invoice is issued for this document.",
  NeedsData: "Complete the items below, then check again.",
  Ready: "The e-invoice is complete and passed the checks. Send it when you are ready.",
  Queued: "It will be sent in a moment. This page updates by itself.",
  Submitting: "It is being sent now. This page updates by itself.",
  Submitted: "The provider has received it and is delivering it. This page updates by itself.",
  Accepted: "Delivered to the customer and reported to the FTA. The document can no longer be edited; correct it with a credit note.",
  Rejected: "The e-invoice was refused.",
  Failed: "Sending will be retried automatically, or you can retry now.",
  Held: "This e-invoice was restored from a backup and will not be sent until an administrator releases it.",
};

export const DOCUMENT_TYPE_LABEL: Record<string, string> = {
  "380": "Tax invoice",
  "381": "Tax credit note",
  "480": "Out-of-scope invoice",
  "81": "Out-of-scope credit note",
};

/** Statuses the user has to act on (a failure still being retried automatically is not one of them). */
export function eInvoiceNeedsAttention(doc: { status: EInvoiceStatus; overdue?: boolean; nextAttemptAt?: string | null }) {
  if (doc.status === "Failed") return !doc.nextAttemptAt;
  return doc.status === "NeedsData" || doc.status === "Rejected" || doc.status === "Held"
    || (Boolean(doc.overdue) && doc.status !== "Accepted" && doc.status !== "NotApplicable");
}

/** "Due in 5 days", "Due today", "3 days overdue" for a reporting deadline. */
export function deadlinePhrase(dueIso: string, todayIso: string) {
  const days = Math.round((Date.parse(`${dueIso}T00:00:00Z`) - Date.parse(`${todayIso}T00:00:00Z`)) / 86_400_000);
  if (days > 1) return `in ${days} days`;
  if (days === 1) return "tomorrow";
  if (days === 0) return "today";
  return `${-days} day${days === -1 ? "" : "s"} overdue`;
}

export function EInvoiceStatusBadge({ status, className }: { status: EInvoiceStatus; className?: string }) {
  return <Badge tone={EINVOICE_STATUS_TONE[status]} className={className}>{EINVOICE_STATUS_LABEL[status]}</Badge>;
}

/** The e-invoice column on list pages: a badge that opens the document's e-invoice tab. */
export function EInvoiceListCell({ status, documentHref }: { status: EInvoiceStatus | undefined; documentHref: string }) {
  if (!status) return <span className="text-muted-foreground">—</span>;
  return (
    <Link href={`${documentHref}?tab=einvoice`} className="rounded-[5px] focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none" title="Open the e-invoice">
      <EInvoiceStatusBadge status={status} className="hover:brightness-95" />
    </Link>
  );
}

/**
 * Statuses that lock the source document (mirrors guard.ts; a rejection depends on its stage,
 * so it is left to the server). Lists get statuses only with e-invoicing access, so a queued
 * document is not locked here while the account's e-invoicing module is off (nor by guard.ts).
 */
export function eInvoiceLocksSource(status: EInvoiceStatus | undefined) {
  return status === "Queued" || status === "Submitting" || status === "Submitted" || status === "Accepted" || status === "Failed" || status === "Held";
}
