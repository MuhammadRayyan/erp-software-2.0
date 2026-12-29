import * as React from "react";
import { cn } from "@/lib/cn";
import { textControl } from "./control-styles";

/**
 * `type="number"` is a text box for a number: the browser's own number box
 * changes the figure when the mouse wheel turns over it and refuses
 * "8,665.25". NumberFieldAssist gives it (and every `inputMode="decimal"`
 * field) its behaviour; with `inputMode="numeric"` it takes digits only, and
 * `"text"` is for figures below zero (the decimal keypad of an iPhone has no minus).
 */
export function Input({ className, type, inputMode, min, max, step, ...props }: React.ComponentProps<"input">) {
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
      inputMode={inputMode ?? (isNumber ? "decimal" : undefined)}
      {...(isNumber ? { autoComplete: "off", "data-number": inputMode === "numeric" ? "whole" : "" } : { min, max, step })}
      {...props}
    />
  );
}
