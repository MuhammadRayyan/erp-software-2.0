"use client";

import { useRef } from "react";
import { useController, type Control, type FieldValues, type Path } from "react-hook-form";
import { Checkbox } from "@/components/ui/checkbox";
import { cn } from "@/lib/cn";

/** Compact select used by the pricing options (default tax, discount type). */
export const compactSelectClass =
  "h-7 cursor-pointer bg-surface-raised px-1.5 text-xs font-medium text-foreground outline-none hover:bg-surface-muted focus-visible:border-primary focus-visible:ring-1 focus-visible:ring-ring";

/**
 * "Discount on total": a discount on the whole document, before VAT, as a
 * percentage or an amount. Writes `documentDiscountType` / `documentDiscountValue`.
 */
export function DocumentDiscountField<TFieldValues extends FieldValues = FieldValues>({ control }: { control: Control<TFieldValues> }) {
  const { field: type } = useController({ control: control as unknown as Control<FieldValues>, name: "documentDiscountType" as Path<FieldValues> });
  const { field: value, fieldState } = useController({ control: control as unknown as Control<FieldValues>, name: "documentDiscountValue" as Path<FieldValues> });
  const inputRef = useRef<HTMLInputElement>(null);
  const enabled = type.value === "percentage" || type.value === "fixed";
  const overHundred = type.value === "percentage" && Number(value.value) > 100;
  const error = fieldState.error?.message ?? (overHundred ? "A percentage can't be more than 100." : "");

  function toggle(checked: boolean) {
    type.onChange(checked ? "percentage" : "none");
    value.onChange("");
    if (checked) requestAnimationFrame(() => inputRef.current?.focus());
  }

  return (
    <div className="space-y-1">
      <div className="flex min-h-7 flex-wrap items-center gap-x-3 gap-y-1.5">
        <label className="flex cursor-pointer select-none items-center gap-2 text-xs font-medium text-foreground">
          <Checkbox checked={enabled} onCheckedChange={(checked) => toggle(checked === true)} aria-label="Discount on total" />
          <span>Discount on total</span>
        </label>
        {enabled ? (
          <div
            className={cn(
              "flex h-7 w-44 items-center overflow-hidden rounded-[6px] border border-border-strong bg-surface-raised focus-within:border-primary focus-within:ring-1 focus-within:ring-ring",
              error && "border-danger focus-within:border-danger focus-within:ring-danger"
            )}
          >
            <select
              aria-label="Discount on total type"
              value={type.value as string}
              onChange={(event) => type.onChange(event.target.value)}
              className={cn(compactSelectClass, "h-full w-[5.5rem] shrink-0 border-r border-border-strong/60 bg-surface-muted/60")}
            >
              <option value="percentage">%</option>
              <option value="fixed">Amount</option>
            </select>
            <input
              ref={(node) => {
                inputRef.current = node;
                value.ref(node);
              }}
              aria-label="Discount on total value"
              aria-invalid={error ? true : undefined}
              inputMode="decimal"
              value={(value.value as string) ?? ""}
              onChange={(event) => value.onChange(event.target.value)}
              onBlur={value.onBlur}
              className="money h-full w-full min-w-0 bg-transparent px-2 text-right text-xs text-foreground outline-none"
            />
          </div>
        ) : null}
      </div>
      {enabled && error ? <p className="text-xs text-danger">{error}</p> : null}
    </div>
  );
}
