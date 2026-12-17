"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { toast } from "@/lib/toast";
import { RefreshCw, Send } from "lucide-react";
import { Button } from "@/components/ui/button";
import { recheckAllNeedsDataAction, submitAllReadyAction } from "@/modules/einvoicing/actions";

export function RegisterBulkActions({ businessId, canSubmit, readyCount, needsDataCount }: { businessId: string; canSubmit: boolean; readyCount: number; needsDataCount: number }) {
  const router = useRouter();
  const [pending, setPending] = useState<string | null>(null);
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
      {needsDataCount > 0 && (
        <Button variant="secondary" disabled={pending !== null} onClick={() => run("recheck", () => recheckAllNeedsDataAction(businessId))}>
          <RefreshCw className="size-4" /> {pending === "recheck" ? "Checking…" : `Check ${needsDataCount} again`}
        </Button>
      )}
      {readyCount > 0 && (
        <Button disabled={pending !== null} onClick={() => run("submit", () => submitAllReadyAction(businessId))}>
          <Send className="size-4" /> {pending === "submit" ? "Queuing…" : `Send ${readyCount} ready`}
        </Button>
      )}
    </>
  );
}
