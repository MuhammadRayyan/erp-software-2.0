import * as React from "react";
import { cn } from "@/lib/cn";
import { textControl } from "./control-styles";
import { DateInput } from "./date-input";

/**
 * `type="number"` is a text box for a number: the browser's own number box
 * changes the figure when the mouse wheel turns over it and refuses
 * "8,665.25". NumberFieldAssist gives it (and every `inputMode="decimal"`
 * field) its behaviour; `inputMode="numeric"` is for whole numbers, and
 * `"text"` is for figures below zero (the decimal keypad of an iPhone has no minus).
 * `type="date"` is our own date field (`DateInput`), its value 2026-12-29 as before.
 */
export function Input({ className, type, inputMode, min, max, step, ...props }: React.ComponentProps<"input">) {
  if (type === "date") return <DateInput className={className} min={min} max={max} {...props} />;
  const isNumber = type === "number";
  return (
    <input
      className={cn(
        // block: a box narrower than the row still starts on its own line, under its label.
        "block h-9 w-full px-3 text-sm",
        textControl,
        className,
      )}
      type={isNumber ? "text" : type}
      // Arabic is typed from the right.
      dir={type === undefined || type === "text" ? "auto" : undefined}
      inputMode={inputMode ?? (isNumber ? "decimal" : undefined)}
      {...(isNumber ? { autoComplete: "off", "data-number": inputMode === "numeric" ? "whole" : "" } : { min, max, step })}
      {...props}
    />
  );
}
