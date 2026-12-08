"use client";

import * as React from "react";
import { cn } from "@/lib/cn";

/**
 * An on/off switch for settings that take effect as a whole (enable a
 * feature, show a column). Use `Checkbox` for choices inside a list or form
 * that is saved separately.
 */
export const Switch = React.forwardRef<
  HTMLButtonElement,
  Omit<React.ComponentPropsWithoutRef<"button">, "onChange" | "role"> & {
    checked: boolean;
    onCheckedChange: (checked: boolean) => void;
  }
>(({ checked, onCheckedChange, disabled, className, ...props }, ref) => (
  <button
    ref={ref}
    type="button"
    role="switch"
    aria-checked={checked}
    disabled={disabled}
    data-state={checked ? "checked" : "unchecked"}
    onClick={() => onCheckedChange(!checked)}
    className={cn(
      "relative inline-flex h-5 w-9 shrink-0 cursor-pointer items-center rounded-full bg-border-strong transition-colors outline-none",
      "focus-visible:ring-2 focus-visible:ring-ring/60 focus-visible:ring-offset-1 focus-visible:ring-offset-background",
      "data-[state=checked]:bg-primary disabled:cursor-not-allowed disabled:opacity-50",
      className,
    )}
    {...props}
  >
    <span
      aria-hidden="true"
      className={cn(
        "inline-block size-4 rounded-full bg-surface-raised shadow-xs transition-transform motion-reduce:transition-none",
        checked ? "translate-x-[18px]" : "translate-x-0.5",
      )}
    />
  </button>
));
Switch.displayName = "Switch";
