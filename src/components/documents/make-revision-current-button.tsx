"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { History } from "lucide-react";
import { Button } from "@/components/ui/button";
import { broadcastLiveRefresh } from "@/components/use-live-refresh";
import { toast } from "@/lib/toast";

/** "Make current" on an earlier, superseded revision of a quote or order. */
export function MakeRevisionCurrentButton({ documentNumber, action }: { documentNumber: string; action: () => Promise<{ error?: string }> }) {
  const router = useRouter();
  const [pending, setPending] = useState(false);
  async function makeCurrent() {
    setPending(true);
    try {
      const result = await action();
      if (result.error) {
        toast.error(result.error);
        return;
      }
      broadcastLiveRefresh();
      toast.success(`${documentNumber} is now the current revision.`);
      router.refresh();
    } finally {
      setPending(false);
    }
  }
  return (
    <Button
      press
      permission={["edit", "approve"]}
      variant="secondary"
      className="border-warning/40 bg-warning/10 text-warning hover:bg-warning/20 hover:text-warning"
      onClick={makeCurrent}
      disabled={pending}
    >
      <History className="size-4" />
      Make current
    </Button>
  );
}
