import { Badge } from "@/components/ui/badge";
import { statusLabel } from "@/lib/status-label";

export { statusLabel };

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
  active: "info",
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
  accepted: "success",
  void: "danger",
  cancelled: "danger",
  rejected: "danger",
  expired: "warning",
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

/** Single source of truth for document/payment status badges. */
export function StatusBadge({ status, label }: { status: string; /** Wording for this document, e.g. "Recorded" for a supplier's pro forma; the tone still follows the status. */ label?: string }) {
  return <Badge tone={STATUS_TONES[status] ?? "neutral"}>{label ?? statusLabel(status)}</Badge>;
}

/** For what is switched on and off (accounts, items, locations), which no document status is. */
export function ActiveBadge({ active }: { active: boolean }) {
  return <Badge tone={active ? "success" : "neutral"}>{active ? "Active" : "Inactive"}</Badge>;
}
