"use client";

import * as React from "react";
import { LoaderCircle } from "lucide-react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/cn";

/**
 * The one save bar for settings forms: pinned to the bottom of the viewport,
 * "Save changes" is enabled only when something changed, and "Discard" puts
 * the form back. Pair it with `useUnsavedChanges(dirty)` so leaving the page
 * asks first.
 */
export function SaveBar({
  dirty,
  saving = false,
  onSave,
  onDiscard,
  saveLabel = "Save changes",
  className,
}: {
  dirty: boolean;
  saving?: boolean;
  onSave?: () => void;
  onDiscard?: () => void;
  saveLabel?: string;
  className?: string;
}) {
  return (
    <div
      className={cn(
        "sticky bottom-0 z-20 -mx-1 mt-6 flex items-center justify-end gap-3 border-t border-border bg-background/95 px-1 py-3 backdrop-blur supports-[backdrop-filter]:bg-background/80",
        className,
      )}
    >
      <span className="mr-auto text-xs text-muted-foreground" aria-live="polite">
        {dirty ? "You have unsaved changes." : ""}
      </span>
      {onDiscard ? (
        <Button press variant="ghost" onClick={onDiscard} disabled={!dirty || saving}>
          Discard
        </Button>
      ) : null}
      <Button type={onSave ? "button" : "submit"} onClick={onSave} disabled={!dirty || saving}>
        {saving ? <LoaderCircle className="size-4 animate-spin" /> : null}
        {saving ? "Saving…" : saveLabel}
      </Button>
    </div>
  );
}
