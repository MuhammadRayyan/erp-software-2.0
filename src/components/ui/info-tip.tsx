"use client";

import * as React from "react";
import * as PopoverPrimitive from "@radix-ui/react-popover";
import { Info, TriangleAlert } from "lucide-react";
import { cn } from "@/lib/cn";

const OPEN_DELAY_MS = 150;
const CLOSE_DELAY_MS = 120;

/**
 * A small, muted info icon that reveals extra explanation for a field or
 * setting. Opens on hover, on keyboard focus, and on click/tap (so it works
 * on touch screens, where hover tooltips never appear).
 *
 * Keep always-visible text for things the user must know (format rules,
 * irreversible effects, tax/legal consequences); use InfoTip for background
 * that only some users need.
 *
 * Place it next to a `<Label>`, never inside it: e2e tests and screen readers
 * read the label's text as the field's name.
 */
export function InfoTip({
  children,
  label = "More information",
  side = "top",
  tone = "info",
  className,
}: {
  /** The explanation shown in the bubble. */
  children: React.ReactNode;
  /** Accessible name for the icon button, e.g. "About reply-to address". */
  label?: string;
  side?: "top" | "right" | "bottom" | "left";
  /** `warning`: something about this row to look at (a triangle), rather than an explanation. */
  tone?: "info" | "warning";
  className?: string;
}) {
  const [open, setOpen] = React.useState(false);
  const timer = React.useRef<number | null>(null);

  const clear = () => {
    if (timer.current !== null) {
      window.clearTimeout(timer.current);
      timer.current = null;
    }
  };
  const openSoon = () => {
    clear();
    timer.current = window.setTimeout(() => setOpen(true), OPEN_DELAY_MS);
  };
  const closeSoon = () => {
    clear();
    timer.current = window.setTimeout(() => setOpen(false), CLOSE_DELAY_MS);
  };
  React.useEffect(() => clear, []);

  return (
    <PopoverPrimitive.Root open={open} onOpenChange={setOpen}>
      <PopoverPrimitive.Trigger
        type="button"
        aria-label={label}
        onPointerEnter={(event) => {
          if (event.pointerType === "mouse") openSoon();
        }}
        onPointerLeave={(event) => {
          if (event.pointerType === "mouse") closeSoon();
        }}
        // Only for a keyboard: a window that opens puts the focus on its first control, which may be this one.
        onFocus={(event) => {
          if (event.currentTarget.matches(":focus-visible")) openSoon();
        }}
        onBlur={closeSoon}
        className={cn(
          "inline-flex size-4 shrink-0 cursor-help items-center justify-center rounded-full text-muted-foreground/70 transition-colors hover:text-foreground focus-visible:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
          className,
        )}
      >
        {tone === "warning" ? <TriangleAlert className="size-3.5 text-warning" aria-hidden="true" /> : <Info className="size-3.5" aria-hidden="true" />}
      </PopoverPrimitive.Trigger>
      {/* Rendered at the page root (not inside a dialog) so a scrolling or
          clipped dialog never cuts the bubble off; it flips sides to stay on screen. */}
      <PopoverPrimitive.Portal>
        <PopoverPrimitive.Content
          side={side}
          align="center"
          sideOffset={6}
          collisionPadding={12}
          avoidCollisions
          onOpenAutoFocus={(event) => event.preventDefault()}
          onEscapeKeyDown={() => setOpen(false)}
          onCloseAutoFocus={(event) => event.preventDefault()}
          onPointerEnter={clear}
          onPointerLeave={(event) => {
            if (event.pointerType === "mouse") closeSoon();
          }}
          className="erp-popover-animate z-[80] max-w-72 rounded-[8px] border border-border-strong bg-surface-raised px-3 py-2 text-xs leading-relaxed text-foreground shadow-[0_12px_32px_rgb(15_23_42/0.14)] outline-none dark:shadow-[0_14px_36px_rgb(0_0_0/0.45)]"
        >
          {children}
        </PopoverPrimitive.Content>
      </PopoverPrimitive.Portal>
    </PopoverPrimitive.Root>
  );
}
