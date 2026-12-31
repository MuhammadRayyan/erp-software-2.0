const LABELS: Record<string, string> = {
  draft: "Draft",
  pending_approval: "Pending approval",
  held: "Held",
  deposited: "Deposited",
  cleared: "Cleared",
  bounced: "Bounced",
  returned: "Returned",
  posted: "Posted",
  sent: "Issued",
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
  active: "Issued",
  accepted: "Accepted",
  void: "Cancelled",
  cancelled: "Cancelled",
  rejected: "Declined",
  expired: "Expired",
  reversed: "Reversed",
  delivered: "Delivered",
  failed: "Failed",
  queued: "Queued",
  superseded: "Replaced",
  overdue: "Overdue",
  inactive: "Inactive",
};

/**
 * Human-readable label for a status slug: the one place statuses get their
 * words (badges, filters, the document flow, messages). An unknown slug reads as a
 * sentence ("on_hold" → "On hold"); text that is already a label is kept.
 */
export function statusLabel(status: string): string {
  if (LABELS[status]) return LABELS[status];
  if (!/^[a-z][a-z0-9_]*$/.test(status)) return status;
  const words = status.replace(/_/g, " ");
  return words.charAt(0).toUpperCase() + words.slice(1);
}
