"use client";

import { useTransition } from "react";
import { useRouter } from "next/navigation";
import { toast } from "@/lib/toast";
import { broadcastLiveRefresh } from "@/components/use-live-refresh";
import type { BatchActionResult } from "@/modules/shared/batch";

export type BatchNoun = { one: string; many: string };

/**
 * Runs a bulk server action and reports the outcome in a single toast (failures
 * listed underneath when any), then refreshes.
 */
export function useBatchRunner() {
  const router = useRouter();
  const [pending, startTransition] = useTransition();

  function run(
    action: () => Promise<BatchActionResult>,
    { noun, done, verb, onSuccess }: { noun: BatchNoun; done: string; verb: string; onSuccess?: () => void },
  ) {
    startTransition(async () => {
      try {
        const result = await action();
        const label = (count: number) => `${count} ${count === 1 ? noun.one : noun.many}`;
        if (result.successCount > 0) {
          onSuccess?.();
          broadcastLiveRefresh();
          router.refresh();
        }
        if (result.failedCount > 0) {
          // One toast for the whole run: short title, the first few failures underneath.
          const lines = result.errors.map((error) => (error.number ? `${error.number}: ${error.error}` : error.error));
          const shown = lines.slice(0, 3).join("\n");
          const more = lines.length > 3 ? `\n…and ${lines.length - 3} more` : "";
          const title = result.successCount > 0
            ? `${done} ${label(result.successCount)}; could not ${verb} ${label(result.failedCount)}.`
            : `Could not ${verb} ${label(result.failedCount)}.`;
          toast.error(title, lines.length > 0 ? { description: shown + more } : undefined);
        } else if (result.successCount > 0) {
          toast.success(`${done} ${label(result.successCount)}.`);
        }
      } catch (error) {
        toast.error(error instanceof Error ? error.message : `Could not ${verb} the selected ${noun.many}.`);
      }
    });
  }

  return { pending, run };
}
