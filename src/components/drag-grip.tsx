import type { HTMLAttributes } from "react";
import { GripVertical } from "lucide-react";
import { cn } from "@/lib/cn";

/** The handle a row is dragged by: spread `gripProps(id)` of useDragReorder on it. */
export function DragGrip({ className, ...props }: HTMLAttributes<HTMLSpanElement>) {
  return (
    <span
      title="Drag to move"
      {...props}
      className={cn("inline-flex h-6 w-5 shrink-0 cursor-grab touch-none items-center justify-center text-muted-foreground/60 hover:text-muted-foreground", className)}
    >
      <GripVertical className="size-3.5" />
    </span>
  );
}
