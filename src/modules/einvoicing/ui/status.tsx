import Link from "@/components/ui/link";
import { Badge } from "@/components/ui/badge";
import { displayStatus, locksSource, needsAttention, type EInvoiceDisplayStatus } from "@/modules/einvoicing/domain/status";
import { EINVOICE_STATUS_WORDS } from "@/modules/einvoicing/domain/status-words";

export type EInvoiceTone = "neutral" | "info" | "success" | "warning" | "danger";

export const EINVOICE_STATUS_TONE: Record<EInvoiceDisplayStatus, EInvoiceTone> = {
  NotApplicable: "neutral",
  Unsupported: "warning",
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

const words = <K extends "label" | "headline" | "help">(key: K) =>
  Object.fromEntries(Object.entries(EINVOICE_STATUS_WORDS).map(([status, entry]) => [status, entry[key]])) as Record<EInvoiceDisplayStatus, string>;

/** Short label for badges, lists and filters (the words live in domain/status-words.ts). */
export const EINVOICE_STATUS_LABEL = words("label");
/** Headline on the e-invoice tab: what the status means for the user, in plain words. */
export const EINVOICE_STATUS_HEADLINE = words("headline");
export const EINVOICE_STATUS_HELP = words("help");

export const DOCUMENT_TYPE_LABEL: Record<string, string> = {
  "380": "Tax invoice",
  "381": "Tax credit note",
  "480": "Out-of-scope invoice",
  "81": "Out-of-scope credit note",
};

/** Statuses the user has to act on (domain/status.ts; a failure still being retried automatically is not one of them). */
export const eInvoiceNeedsAttention = needsAttention;

/** "Due in 5 days", "Due today", "3 days overdue" for a reporting deadline. */
export function deadlinePhrase(dueIso: string, todayIso: string) {
  const days = Math.round((Date.parse(`${dueIso}T00:00:00Z`) - Date.parse(`${todayIso}T00:00:00Z`)) / 86_400_000);
  if (days > 1) return `in ${days} days`;
  if (days === 1) return "tomorrow";
  if (days === 0) return "today";
  return `${-days} day${days === -1 ? "" : "s"} overdue`;
}

export function EInvoiceStatusBadge({ status, className }: { status: EInvoiceDisplayStatus; className?: string }) {
  return <Badge tone={EINVOICE_STATUS_TONE[status]} className={className}>{EINVOICE_STATUS_LABEL[status]}</Badge>;
}

/**
 * The e-invoice column on list pages: a badge that opens the document's e-invoice tab.
 * `notApplicableCode` (the register's rows carry it) turns an unsupported document into "Can't be made here".
 */
export function EInvoiceListCell({ status, notApplicableCode, documentHref }: { status: EInvoiceDisplayStatus | undefined; notApplicableCode?: string | null; documentHref: string }) {
  if (!status) return <span className="text-muted-foreground">—</span>;
  const shown = displayStatus(status, notApplicableCode);
  return (
    <Link href={`${documentHref}?tab=einvoice`} className="rounded-[5px] focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none" title="Open the e-invoice">
      <EInvoiceStatusBadge status={shown} className="hover:brightness-95" />
    </Link>
  );
}

/**
 * Statuses that lock the source document (the rule is locksSource() in domain/status.ts, which guard.ts
 * uses too; a rejection depends on its stage, so it is left to the server). Lists get statuses only with
 * e-invoicing access, so a queued document is not locked here while the account's e-invoicing module is
 * off (nor by guard.ts).
 */
export function eInvoiceLocksSource(status: EInvoiceDisplayStatus | undefined) {
  return Boolean(status) && locksSource({ status: status! });
}
