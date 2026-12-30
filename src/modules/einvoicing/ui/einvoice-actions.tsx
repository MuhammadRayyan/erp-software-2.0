"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { toast } from "@/lib/toast";
import { Ban, RefreshCw, Send } from "lucide-react";
import { CancelOrCorrectDialog } from "@/components/documents/cancel-or-correct-dialog";
import { Button } from "@/components/ui/button";
import { CANCEL_OR_CORRECT } from "@/lib/undo-words";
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

/** Runs one action at a time, says how it went and reads the page again. */
function useRun() {
  const router = useRouter();
  const [pending, setPending] = useState(false);
  async function run(action: () => Promise<EInvoiceActionResult>) {
    setPending(true);
    try {
      const result = await action();
      if (result.error) toast.error(result.error);
      else if (result.warning) toast.warning(result.warning);
      else if (result.message) toast.success(result.message);
      router.refresh();
    } finally {
      setPending(false);
    }
  }
  return { pending, run };
}

/** Builds the e-invoice (again) from the document, the customer and the settings as they are now. */
export function CheckAgainButton({ businessId, sourceType, sourceId, label = "Check again" }: { businessId: string; sourceType: "sales_invoice" | "sales_credit_note"; sourceId: string; label?: string }) {
  const { pending, run } = useRun();
  return (
    <Button size="sm" variant="secondary" loading={pending} onClick={() => run(() => recheckEInvoiceAction(businessId, sourceType, sourceId))}>
      <RefreshCw className="size-3.5" /> {label}
    </Button>
  );
}

/** The one thing to do with an e-invoice in its state. */
export function EInvoiceActions({
  businessId, sourceType, sourceId, number, documentId, status, rebuildable, active, canSubmit, canConfigure, refreshEvery, checkAgainFirst = false,
}: {
  businessId: string;
  sourceType: "sales_invoice" | "sales_credit_note";
  sourceId: string;
  number: string;
  documentId: string;
  status: EInvoiceStatus;
  rebuildable: boolean;
  active: boolean;
  canSubmit: boolean;
  canConfigure: boolean;
  /** Something changes in the background: how often the page is read again (ms), or null. */
  refreshEvery: number | null;
  /** Built before v79 with the registration number as the buyer identifier: Check again replaces Send. */
  checkAgainFirst?: boolean;
}) {
  const router = useRouter();
  const { pending, run } = useRun();
  const [correcting, setCorrecting] = useState(false);

  useEffect(() => {
    if (!refreshEvery) return;
    const timer = setInterval(() => router.refresh(), refreshEvery);
    return () => clearInterval(timer);
  }, [refreshEvery, router]);

  if (status === "Rejected" && !rebuildable && sourceType === "sales_invoice") {
    return (
      <>
        <Button size="sm" permission="create" permissionModule="sales" onClick={() => setCorrecting(true)}><Ban className="size-3.5" /> {CANCEL_OR_CORRECT}</Button>
        {correcting && <CancelOrCorrectDialog businessId={businessId} side="sales" invoiceId={sourceId} invoiceNumber={number} start="copy" onClose={() => setCorrecting(false)} />}
      </>
    );
  }
  if (status === "Queued" && canSubmit) {
    return <Button press size="sm" variant="secondary" loading={pending} onClick={() => run(() => cancelQueuedEInvoiceAction(businessId, documentId))}>Cancel sending</Button>;
  }
  if (status === "Submitted" && canSubmit) {
    return <Button size="sm" variant="secondary" loading={pending} onClick={() => run(() => checkEInvoiceStatusAction(businessId, documentId))}>Check status</Button>;
  }
  if (!active) return null;
  if (status === "Held" && canConfigure) {
    return <Button press size="sm" variant="secondary" loading={pending} onClick={() => run(() => releaseHeldEInvoiceAction(businessId, documentId))}>Release</Button>;
  }
  if (!canSubmit) return null;
  if (status === "Ready") {
    return checkAgainFirst
      ? <CheckAgainButton businessId={businessId} sourceType={sourceType} sourceId={sourceId} />
      : <Button size="sm" loading={pending} onClick={() => run(() => submitEInvoiceAction(businessId, documentId))}><Send className="size-3.5" /> Send e-invoice</Button>;
  }
  if (status === "Failed") {
    return <Button size="sm" loading={pending} onClick={() => run(() => retryEInvoiceAction(businessId, documentId))}><RefreshCw className="size-3.5" /> Retry now</Button>;
  }
  return null;
}
