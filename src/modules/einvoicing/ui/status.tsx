import { Badge } from "@/components/ui/badge";
import type { EInvoiceStatus } from "@/modules/einvoicing/outbox/document-service";

const TONE: Record<EInvoiceStatus, "neutral" | "info" | "success" | "warning" | "danger"> = {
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

export const EINVOICE_STATUS_HELP: Record<EInvoiceStatus, string> = {
  NotApplicable: "No e-invoice is issued for this document.",
  NeedsData: "Some data the e-invoice needs is missing or invalid. Fix it, then re-check.",
  Ready: "The e-invoice is built and can be submitted.",
  Queued: "Waiting to be sent by the background queue.",
  Submitting: "Being sent to the service provider.",
  Submitted: "The provider has it; waiting for the final status.",
  Accepted: "Delivered and reported. The document can no longer be changed.",
  Rejected: "The provider or the network refused it.",
  Failed: "The provider could not be reached; the queue retries automatically.",
  Held: "Restored from a backup: not sent until a configure user releases it.",
};

export const DOCUMENT_TYPE_LABEL: Record<string, string> = {
  "380": "Tax invoice (380)",
  "381": "Tax credit note (381)",
  "480": "Out-of-scope invoice (480)",
  "81": "Out-of-scope credit note (81)",
};

export function EInvoiceStatusBadge({ status }: { status: EInvoiceStatus }) {
  return <Badge tone={TONE[status]}>{EINVOICE_STATUS_LABEL[status]}</Badge>;
}
