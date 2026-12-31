"use client";

import { useCallback, useTransition } from "react";
import { useRouter } from "next/navigation";
import { toast } from "@/lib/toast";
import { broadcastLiveRefresh } from "@/components/use-live-refresh";
import type { BatchActionResult } from "@/modules/shared/batch";

export type BatchNoun = { one: string; many: string };
type BatchWords = { noun: BatchNoun; done: string; verb: string; onSuccess?: () => void };

/**
 * Runs a bulk server action and reports the outcome in a single toast (failures
 * listed underneath when any), then refreshes.
 */
export function useBatchRunner() {
  const router = useRouter();
  const [pending, startTransition] = useTransition();

  const report = useCallback((result: BatchActionResult, { noun, done, verb, onSuccess }: BatchWords) => {
    const label = (count: number) => `${count} ${count === 1 ? noun.one : noun.many}`;
    if (result.successCount > 0) {
      onSuccess?.();
      broadcastLiveRefresh();
      router.refresh();
    }
    if (result.failedCount > 0) {
      // One toast for the whole run: short title, the first few failures underneath.
      const lines = result.errors.map((error) => (error.number && !error.error.startsWith(error.number) ? `${error.number}: ${error.error}` : error.error));
      const shown = lines.slice(0, 3).join("\n");
      const more = lines.length > 3 ? `\n…and ${lines.length - 3} more` : "";
      const title = result.successCount > 0
        ? `${done} ${label(result.successCount)}; could not ${verb} ${label(result.failedCount)}.`
        : `Could not ${verb} ${label(result.failedCount)}.`;
      toast.error(title, lines.length > 0 ? { description: shown + more, duration: 60_000 } : undefined);
    } else if (result.successCount > 0) {
      toast.success(`${done} ${label(result.successCount)}`);
    }
  }, [router]);

  function run(action: () => Promise<BatchActionResult>, words: BatchWords) {
    startTransition(async () => {
      try {
        report(await action(), words);
      } catch {
        toast.error(`Could not ${words.verb} the selected ${words.noun.many}. Try again.`);
      }
    });
  }

  return { pending, run, report };
}
