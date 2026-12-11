"use client";

import { cn } from "@/lib/cn";
import { useRef } from "react";
import { useController, type Control, type FieldValues, type Path } from "react-hook-form";
import { CheckboxField } from "@/components/ui/checkbox-field";
import { Select } from "@/components/ui/select";
import { Input } from "@/components/ui/input";

const DISCOUNT_TYPE_OPTIONS = [
  { value: "percentage", label: "%" },
  { value: "fixed", label: "Amount" },
];

/**
 * "Discount on total": a discount on the whole document, before VAT, as a
 * percentage or an amount. Writes `documentDiscountType` / `documentDiscountValue`.
 */
export function DocumentDiscountField<TFieldValues extends FieldValues = FieldValues>({ control }: { control: Control<TFieldValues> }) {
  const { field: type } = useController({ control: control as unknown as Control<FieldValues>, name: "documentDiscountType" as Path<FieldValues> });
  const { field: value, fieldState } = useController({ control: control as unknown as Control<FieldValues>, name: "documentDiscountValue" as Path<FieldValues> });
  const inputRef = useRef<HTMLInputElement>(null);
  // The type list widens smoothly when Amount is picked so the word fits; the value box keeps its size.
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
        <CheckboxField className="text-xs" checked={enabled} onCheckedChange={(checked) => toggle(checked === true)} label="Discount on total" />
        {enabled ? (
          <div className="flex items-center gap-1.5">
            <div className={cn("shrink-0 transition-[width] duration-150 ease-out", type.value === "fixed" ? "w-[7.25rem]" : "w-[5.5rem]")}>
              <Select size="sm" ariaLabel="Discount on total type" value={type.value as string} onValueChange={type.onChange} options={DISCOUNT_TYPE_OPTIONS} />
            </div>
            <Input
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
              className="money h-8 w-[5.25rem] min-w-0 px-2 text-right text-xs"
            />
          </div>
        ) : null}
      </div>
      {enabled && error ? <p className="text-xs text-danger">{error}</p> : null}
    </div>
  );
}
