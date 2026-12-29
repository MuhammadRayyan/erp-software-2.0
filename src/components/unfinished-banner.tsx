"use client";

import { History } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Callout } from "@/components/ui/callout";
import { formatDate } from "@/core/format";
import type { Unfinished } from "@/hooks/use-unfinished";

/** Offers the text a form was left with (`useUnfinished`, `useSaveForm`), above the form. */
export function UnfinishedBanner({ unfinished }: { unfinished: Unfinished }) {
  if (unfinished.savedAt === null) return null;
  const time = formatDate(new Date(unfinished.savedAt).toISOString(), { timeStyle: "short" });
  return (
    <Callout tone="info" icon={History} role="status" className="no-print mb-4">
      <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2">
        <span className="text-foreground">You left this form unfinished at {time}.</span>
        <div className="flex items-center gap-2">
          <Button press type="button" size="sm" variant="secondary" onClick={unfinished.resume}>
            Continue
          </Button>
          <Button press type="button" size="sm" variant="ghost" onClick={unfinished.discard}>
            Discard
          </Button>
        </div>
      </div>
    </Callout>
  );
}
