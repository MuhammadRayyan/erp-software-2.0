"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { Download, RefreshCw, Send } from "lucide-react";
import { Button } from "@/components/ui/button";
import type { EInvoiceStatus } from "@/modules/einvoicing/outbox/document-service";
import {
  cancelQueuedEInvoiceAction,
  checkEInvoiceStatusAction,
  recheckEInvoiceAction,
  releaseHeldEInvoiceAction,
  retryEInvoiceAction,
  submitEInvoiceAction,
  type EInvoiceActionResult,
} from "@/modules/einvoicing/actions";

export function EInvoicePanelActions({
  businessId, sourceType, sourceId, documentId, status, rebuildable, hasXml, active, canSubmit, canConfigure, autoRefresh,
}: {
  businessId: string;
  sourceType: "sales_invoice" | "sales_credit_note";
  sourceId: string;
  documentId: string | null;
  status: EInvoiceStatus | null;
  rebuildable: boolean;
  hasXml: boolean;
  active: boolean;
  canSubmit: boolean;
  canConfigure: boolean;
  autoRefresh: boolean;
}) {
  const router = useRouter();
  const [pending, setPending] = useState<string | null>(null);

  // Statuses change in the background queue; refresh while something is in flight.
  useEffect(() => {
    if (!autoRefresh) return;
    const timer = setInterval(() => router.refresh(), 5_000);
    return () => clearInterval(timer);
  }, [autoRefresh, router]);

  async function run(key: string, action: () => Promise<EInvoiceActionResult>) {
    setPending(key);
    try {
      const result = await action();
      if (result.error) toast.error(result.error);
      else if (result.message) toast.success(result.message);
      router.refresh();
    } finally {
      setPending(null);
    }
  }

  const busy = pending !== null;
  return (
    <div className="flex flex-wrap items-center gap-2">
      {canSubmit && active && documentId && (status === "Ready" || status === "Rejected") && (
        <Button size="sm" disabled={busy} onClick={() => run("submit", () => submitEInvoiceAction(businessId, documentId))}>
          <Send className="size-3.5" /> {pending === "submit" ? "Queuing…" : status === "Rejected" ? "Submit again" : "Submit e-invoice"}
        </Button>
      )}
      {canSubmit && active && documentId && status === "Failed" && (
        <Button size="sm" disabled={busy} onClick={() => run("retry", () => retryEInvoiceAction(businessId, documentId))}>
          <RefreshCw className="size-3.5" /> {pending === "retry" ? "Retrying…" : "Retry now"}
        </Button>
      )}
      {canSubmit && documentId && status === "Queued" && (
        <Button size="sm" variant="secondary" disabled={busy} onClick={() => run("cancel", () => cancelQueuedEInvoiceAction(businessId, documentId))}>
          Cancel submission
        </Button>
      )}
      {canSubmit && documentId && status === "Submitted" && (
        <Button size="sm" variant="secondary" disabled={busy} onClick={() => run("status", () => checkEInvoiceStatusAction(businessId, documentId))}>
          Check status
        </Button>
      )}
      {canConfigure && active && documentId && status === "Held" && (
        <Button size="sm" variant="secondary" disabled={busy} onClick={() => run("release", () => releaseHeldEInvoiceAction(businessId, documentId))}>
          Release
        </Button>
      )}
      {canSubmit && active && rebuildable && (
        <Button size="sm" variant="secondary" disabled={busy} onClick={() => run("recheck", () => recheckEInvoiceAction(businessId, sourceType, sourceId))}>
          <RefreshCw className="size-3.5" /> {pending === "recheck" ? "Checking…" : documentId ? "Re-check" : "Prepare e-invoice"}
        </Button>
      )}
      {hasXml && documentId && (
        <a
          href={`/api/businesses/${businessId}/einvoicing/${documentId}/xml`}
          className="inline-flex h-8 items-center gap-1.5 rounded-md border border-border bg-surface px-3 text-xs font-medium hover:bg-surface-muted"
        >
          <Download className="size-3.5" /> XML
        </a>
      )}
    </div>
  );
}
