"use client";

import { History } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Callout } from "@/components/ui/callout";

export function DraftRecoveryBanner({
  hasDraft,
  savedAt,
  onRestore,
  onDiscard,
}: {
  hasDraft: boolean;
  savedAt: number | null;
  onRestore: () => void;
  onDiscard: () => void;
}) {
  if (!hasDraft) return null;

  const formattedTime = savedAt
    ? new Date(savedAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })
    : "earlier";

  return (
    <Callout tone="info" icon={History} role="status" className="no-print mb-4">
      <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2">
        <span className="text-foreground">Unsaved draft recovered from {formattedTime}.</span>
        <div className="flex items-center gap-2">
          <Button press type="button" size="sm" variant="secondary" onClick={onRestore}>
            Restore draft
          </Button>
          <Button press type="button" size="sm" variant="ghost" onClick={onDiscard}>
            Discard
          </Button>
        </div>
      </div>
    </Callout>
  );
}
