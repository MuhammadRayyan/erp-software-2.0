"use client";

import { CircleCheck, CircleSlash } from "lucide-react";
import { DropdownMenuItem } from "@/components/ui/dropdown-menu";
import type { BatchActionResult } from "@/modules/shared/batch";
import { useBatchRunner, type BatchNoun } from "./use-batch-runner";

/**
 * Row menu item that flips a record between active and inactive: shows
 * "Deactivate" for an active record and "Activate" for an inactive one.
 */
export function RowActiveMenuItem({
  id,
  active,
  noun,
  setActive,
  onDeactivate,
}: {
  id: string;
  active: boolean;
  noun: BatchNoun;
  setActive: (ids: string[], active: boolean) => Promise<BatchActionResult>;
  /** Asks something first instead of deactivating at once. */
  onDeactivate?: () => void;
}) {
  const { pending, run } = useBatchRunner();
  return (
    <DropdownMenuItem
      permission="edit"
      disabled={pending}
      onSelect={() => (active && onDeactivate ? onDeactivate() : run(
        () => setActive([id], !active),
        active
          ? { noun, done: "Deactivated", verb: "deactivate" }
          : { noun, done: "Activated", verb: "activate" },
      ))}
    >
      {active
        ? <><CircleSlash className="size-4 text-muted-foreground" /> Deactivate</>
        : <><CircleCheck className="size-4 text-muted-foreground" /> Activate</>}
    </DropdownMenuItem>
  );
}
RowActiveMenuItem.rights = () => ({ permission: "edit" as const });
