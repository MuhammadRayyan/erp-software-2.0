"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { toast } from "@/lib/toast";
import { RefreshCw, Send } from "lucide-react";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { recheckNeedsDataAction, submitReadyAction } from "@/modules/einvoicing/actions";

export function RegisterBulkActions({ businessId, canSubmit, readyIds, needsDataIds }: { businessId: string; canSubmit: boolean; readyIds: string[]; needsDataIds: string[] }) {
  const router = useRouter();
  const [pending, setPending] = useState<string | null>(null);
  const [confirming, setConfirming] = useState(false);
  if (!canSubmit) return null;
  async function run(key: string, action: () => Promise<{ error?: string; message?: string; warning?: string }>) {
    setPending(key);
    const result = await action();
    setPending(null);
    if (result.error) toast.error(result.error);
    else if (result.warning) toast.warning(result.warning);
    else toast.success(result.message ?? "Done");
    router.refresh();
  }
  return (
    <>
      {needsDataIds.length > 0 && (
        <Button variant="secondary" disabled={pending !== null} onClick={() => run("recheck", () => recheckNeedsDataAction(businessId, needsDataIds))}>
          <RefreshCw className="size-4" /> {pending === "recheck" ? "Checking…" : `Check ${needsDataIds.length} again`}
        </Button>
      )}
      {readyIds.length > 0 && (
        <Button disabled={pending !== null} onClick={() => setConfirming(true)}>
          <Send className="size-4" /> {pending === "submit" ? "Queuing…" : `Send ${readyIds.length} ready`}
        </Button>
      )}
      <ConfirmDialog
        open={confirming}
        onOpenChange={setConfirming}
        title={`Send ${readyIds.length} e-invoice${readyIds.length === 1 ? "" : "s"}?`}
        description="Only the ones shown in this list are sent. A sent invoice can no longer be edited."
        confirmLabel="Send"
        tone="primary"
        onConfirm={() => { setConfirming(false); void run("submit", () => submitReadyAction(businessId, readyIds)); }}
      />
    </>
  );
}
