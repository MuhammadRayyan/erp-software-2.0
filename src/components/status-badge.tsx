import { Badge } from "@/components/ui/badge";

type StatusTone = "neutral" | "info" | "success" | "warning" | "danger";

/** Shared tone map for document and payment statuses across the app. */
const STATUS_TONES: Record<string, StatusTone> = {
  draft: "neutral",
  pending_approval: "warning",
  held: "warning",
  deposited: "info",
  cleared: "success",
  bounced: "danger",
  returned: "danger",
  posted: "info",
  sent: "info",
  open: "info",
  issued: "info",
  unpaid: "warning",
  partially_paid: "warning",
  partial: "warning",
  paid: "success",
  credited: "neutral",
  debited: "neutral",
  settled: "success",
  completed: "success",
  closed: "success",
  active: "success",
  accepted: "success",
  void: "danger",
  cancelled: "danger",
  rejected: "danger",
  overdue: "danger",
  reversed: "danger",
  delivered: "success",
  failed: "danger",
  queued: "info",
  superseded: "neutral",
  inactive: "neutral",
  not_invoiced: "neutral",
  not_made: "neutral",
  no_salary: "warning",
  partly_invoiced: "warning",
  invoiced: "success",
};

const LABELS: Record<string, string> = {
  draft: "Draft",
  pending_approval: "Pending approval",
  held: "Held",
  deposited: "Deposited",
  cleared: "Cleared",
  bounced: "Bounced",
  returned: "Returned",
  posted: "Posted",
  sent: "Sent",
  open: "Open",
  issued: "Issued",
  unpaid: "Unpaid",
  partially_paid: "Partially paid",
  partial: "Partial",
  paid: "Paid",
  credited: "Credited",
  debited: "Debited",
  settled: "Settled",
  completed: "Completed",
  closed: "Completed",
  active: "Active",
  accepted: "Accepted",
  void: "Void",
  cancelled: "Cancelled",
  rejected: "Rejected",
  reversed: "Reversed",
  delivered: "Delivered",
  failed: "Failed",
  queued: "Queued",
  superseded: "Superseded",
  overdue: "Overdue",
  inactive: "Inactive",
};

/**
 * Human-readable label for a status slug: the one place statuses get their
 * words (badges, filter chips, the document flow). An unknown slug reads as a
 * sentence ("on_hold" → "On hold"); text that is already a label is kept.
 */
export function statusLabel(status: string): string {
  if (LABELS[status]) return LABELS[status];
  if (!/^[a-z][a-z0-9_]*$/.test(status)) return status;
  const words = status.replace(/_/g, " ");
  return words.charAt(0).toUpperCase() + words.slice(1);
}

/** Single source of truth for document/payment status badges. */
export function StatusBadge({ status, label }: { status: string; /** Wording for this document, e.g. "Recorded" for a supplier's pro forma; the tone still follows the status. */ label?: string }) {
  return <Badge tone={STATUS_TONES[status] ?? "neutral"}>{label ?? statusLabel(status)}</Badge>;
}
