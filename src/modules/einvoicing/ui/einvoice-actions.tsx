"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { toast } from "@/lib/toast";
import { RefreshCw, Send } from "lucide-react";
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

export function EInvoiceActions({
  businessId, sourceType, sourceId, documentId, status, rebuildable, active, canSubmit, canConfigure, autoRefresh, checkAgainFirst = false,
}: {
  businessId: string;
  sourceType: "sales_invoice" | "sales_credit_note";
  sourceId: string;
  documentId: string | null;
  status: EInvoiceStatus | null;
  rebuildable: boolean;
  active: boolean;
  canSubmit: boolean;
  canConfigure: boolean;
  autoRefresh: boolean;
  /** Built before v79 with the registration number as the buyer identifier: Check again replaces Send. */
  checkAgainFirst?: boolean;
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
      else if (result.warning) toast.warning(result.warning);
      else if (result.message) toast.success(result.message);
      router.refresh();
    } finally {
      setPending(null);
    }
  }

  const busy = pending !== null;
  return (
    <div className="flex flex-wrap items-center gap-2">
      {canSubmit && active && documentId && !checkAgainFirst && (status === "Ready" || (status === "Rejected" && rebuildable)) && (
        <Button size="sm" disabled={busy} onClick={() => run("submit", () => submitEInvoiceAction(businessId, documentId))}>
          <Send className="size-3.5" /> {pending === "submit" ? "Sending…" : status === "Rejected" ? "Send again" : "Send e-invoice"}
        </Button>
      )}
      {canSubmit && active && documentId && status === "Failed" && (
        <Button size="sm" disabled={busy} onClick={() => run("retry", () => retryEInvoiceAction(businessId, documentId))}>
          <RefreshCw className="size-3.5" /> {pending === "retry" ? "Retrying…" : "Retry now"}
        </Button>
      )}
      {canSubmit && documentId && status === "Queued" && (
        <Button press size="sm" variant="secondary" disabled={busy} onClick={() => run("cancel", () => cancelQueuedEInvoiceAction(businessId, documentId))}>
          Cancel sending
        </Button>
      )}
      {canSubmit && documentId && status === "Submitted" && (
        <Button size="sm" variant="secondary" disabled={busy} onClick={() => run("status", () => checkEInvoiceStatusAction(businessId, documentId))}>
          Check status
        </Button>
      )}
      {canConfigure && active && documentId && status === "Held" && (
        <Button press size="sm" variant="secondary" disabled={busy} onClick={() => run("release", () => releaseHeldEInvoiceAction(businessId, documentId))}>
          Release
        </Button>
      )}
      {canSubmit && active && rebuildable && (
        <Button size="sm" variant={checkAgainFirst ? "primary" : "secondary"} disabled={busy} onClick={() => run("recheck", () => recheckEInvoiceAction(businessId, sourceType, sourceId))}>
          <RefreshCw className="size-3.5" /> {pending === "recheck" ? "Checking…" : documentId ? "Check again" : "Prepare e-invoice"}
        </Button>
      )}
    </div>
  );
}
