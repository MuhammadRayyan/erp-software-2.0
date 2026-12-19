"use client";

import * as React from "react";
import { cn } from "@/lib/cn";

/**
 * A whole number picked by dragging (spacing, sizes): a native range input
 * with its value beside it ("24 pt"). `onValueChange` follows the thumb (a
 * live preview); `onValueCommit` fires once when it is let go (pointer up,
 * key up, leaving it) with the final value, when it changed. A new `value`
 * from outside replaces what is shown.
 */
export function Slider({
  value,
  min = 0,
  max,
  step = 1,
  unit,
  onValueChange,
  onValueCommit,
  disabled,
  id,
  className,
  "aria-label": ariaLabel,
}: {
  value: number;
  min?: number;
  max: number;
  step?: number;
  /** Shown after the value ("pt", "px"). */
  unit?: string;
  onValueChange?: (value: number) => void;
  onValueCommit?: (value: number) => void;
  disabled?: boolean;
  id?: string;
  className?: string;
  "aria-label"?: string;
}) {
  const [draft, setDraft] = React.useState(value);
  const [seen, setSeen] = React.useState(value);
  if (seen !== value) {
    setSeen(value);
    setDraft(value);
  }
  // The value last let go of (or given): a release that changes nothing commits nothing.
  const committed = React.useRef(value);
  React.useEffect(() => {
    committed.current = value;
  }, [value]);
  const commit = () => {
    if (draft === committed.current) return;
    committed.current = draft;
    onValueCommit?.(draft);
  };
  const text = unit ? `${draft} ${unit}` : String(draft);
  return (
    <div className={cn("flex items-center gap-3", className)}>
      <input
        id={id}
        type="range"
        min={min}
        max={max}
        step={step}
        value={draft}
        disabled={disabled}
        aria-label={ariaLabel}
        aria-valuetext={text}
        onChange={(event) => {
          const next = Number(event.target.value);
          setDraft(next);
          onValueChange?.(next);
        }}
        onPointerUp={commit}
        onKeyUp={commit}
        onBlur={commit}
        className="h-5 min-w-0 flex-1 cursor-pointer rounded-full accent-primary outline-none focus-visible:ring-2 focus-visible:ring-ring/60 disabled:cursor-not-allowed disabled:opacity-50"
      />
      <span className="w-12 shrink-0 text-right text-xs text-muted-foreground tabular-nums" aria-hidden>
        {text}
      </span>
    </div>
  );
}
