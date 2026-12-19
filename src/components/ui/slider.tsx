"use client";

import * as React from "react";
import { ChevronDown, ChevronUp } from "lucide-react";
import { cn } from "@/lib/cn";

/** Arrow clicks close together are saved once, when they stop. */
const STEP_COMMIT_DELAY_MS = 400;

/**
 * A whole number picked by dragging (spacing, sizes): a native range input
 * with up/down arrows (one step each) and its value beside it ("24 pt").
 * `onValueChange` follows the thumb and the arrows (a live preview);
 * `onValueCommit` fires once when the thumb is let go (pointer up, key up,
 * leaving it) or shortly after the last arrow click, with the final value,
 * when it changed. A new `value` from outside replaces what is shown.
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
  const commitValue = (next: number) => {
    if (next === committed.current) return;
    committed.current = next;
    onValueCommit?.(next);
  };
  const commit = () => commitValue(draft);
  const stepTimer = React.useRef<ReturnType<typeof setTimeout> | null>(null);
  React.useEffect(() => () => {
    if (stepTimer.current) clearTimeout(stepTimer.current);
  }, []);
  const stepBy = (direction: 1 | -1) => {
    const next = Math.min(max, Math.max(min, draft + direction * step));
    if (next === draft) return;
    setDraft(next);
    onValueChange?.(next);
    if (stepTimer.current) clearTimeout(stepTimer.current);
    stepTimer.current = setTimeout(() => commitValue(next), STEP_COMMIT_DELAY_MS);
  };
  const text = unit ? `${draft} ${unit}` : String(draft);
  const label = ariaLabel ?? "Value";
  return (
    <div className={cn("flex items-center gap-2", className)}>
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
      <div className="flex shrink-0 flex-col overflow-hidden rounded-sm border border-border">
        <button
          type="button"
          disabled={disabled || draft >= max}
          onClick={() => stepBy(1)}
          aria-label={`Increase ${label}`}
          className="flex h-3.5 w-5 items-center justify-center text-muted-foreground hover:bg-muted hover:text-foreground disabled:pointer-events-none disabled:opacity-40"
        >
          <ChevronUp className="size-3" aria-hidden />
        </button>
        <button
          type="button"
          disabled={disabled || draft <= min}
          onClick={() => stepBy(-1)}
          aria-label={`Decrease ${label}`}
          className="flex h-3.5 w-5 items-center justify-center border-t border-border text-muted-foreground hover:bg-muted hover:text-foreground disabled:pointer-events-none disabled:opacity-40"
        >
          <ChevronDown className="size-3" aria-hidden />
        </button>
      </div>
      <span className="w-12 shrink-0 text-right text-xs text-muted-foreground tabular-nums" aria-hidden>
        {text}
      </span>
    </div>
  );
}
