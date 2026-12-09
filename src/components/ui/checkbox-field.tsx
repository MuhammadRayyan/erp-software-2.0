"use client";

import * as React from "react";
import { Checkbox } from "@/components/ui/checkbox";
import { cn } from "@/lib/cn";

type CheckboxProps = Omit<React.ComponentPropsWithoutRef<typeof Checkbox>, "children">;

export type CheckboxFieldProps = CheckboxProps & {
  /** Text beside the box. Clicking it toggles the box; it is the checkbox's accessible name unless `aria-label` is given. */
  label: React.ReactNode;
  /** Optional muted line under the label, linked with `aria-describedby`. */
  description?: React.ReactNode;
  /** Classes for the row (spacing, width, a smaller text size in compact toolbars). */
  className?: string;
};

/**
 * The one "checkbox with text" row: a `Checkbox`, a normal-weight label and an
 * optional muted description. Takes every `Checkbox` prop (`checked` incl.
 * `"indeterminate"`, `onCheckedChange`, `defaultChecked`, `id`, `name`,
 * `value`, `disabled`, `aria-*`) so it drops into react-hook-form `Controller`s.
 */
export const CheckboxField = React.forwardRef<React.ComponentRef<typeof Checkbox>, CheckboxFieldProps>(
  ({ label, description, className, id, disabled, "aria-describedby": describedBy, ...props }, ref) => {
    const autoId = React.useId();
    const checkboxId = id ?? `checkbox-${autoId}`;
    const descriptionId = description ? `${checkboxId}-description` : undefined;
    return (
      <div className={cn("flex items-start gap-2 text-sm text-foreground", disabled && "opacity-60", className)}>
        <span className="flex h-[1lh] shrink-0 items-center">
          <Checkbox
            ref={ref}
            id={checkboxId}
            disabled={disabled}
            aria-describedby={cn(describedBy, descriptionId) || undefined}
            className="disabled:opacity-100"
            {...props}
          />
        </span>
        <span className="min-w-0">
          <label htmlFor={checkboxId} className={cn("select-none", disabled ? "cursor-not-allowed" : "cursor-pointer")}>
            {label}
          </label>
          {description ? (
            <span id={descriptionId} className="block text-xs text-muted-foreground">
              {description}
            </span>
          ) : null}
        </span>
      </div>
    );
  },
);
CheckboxField.displayName = "CheckboxField";
