"use client";

import * as React from "react";
import { ArrowLeft, Check, LoaderCircle } from "lucide-react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/cn";

export interface WizardStep {
  key: string;
  label: string;
}

/**
 * Step indicator for a multi-step flow shown inside a page (not a pop-up).
 * Completed steps show a check; the current step is highlighted.
 */
function WizardProgress({
  steps,
  current,
  ariaLabel = "Setup progress",
}: {
  steps: WizardStep[];
  current: number;
  ariaLabel?: string;
}) {
  return (
    <ol aria-label={ariaLabel} className="flex flex-wrap items-center gap-x-2 gap-y-2">
      {steps.map((step, index) => {
        const done = index < current;
        const active = index === current;
        return (
          <li
            key={step.key}
            aria-current={active ? "step" : undefined}
            className="flex items-center gap-2 text-[13px]"
          >
            <span
              className={cn(
                "flex size-6 shrink-0 items-center justify-center rounded-full border text-xs font-semibold tabular",
                done && "border-primary bg-primary text-primary-foreground",
                active && "border-primary bg-accent text-accent-foreground",
                !done && !active && "border-border-strong bg-surface text-muted-foreground",
              )}
            >
              {done ? <Check className="size-3.5" aria-hidden="true" /> : index + 1}
            </span>
            <span className={cn("font-medium", active ? "text-foreground" : "text-muted-foreground")}>
              {step.label}
            </span>
            {index < steps.length - 1 ? (
              <span aria-hidden="true" className="mx-1 hidden h-px w-6 bg-border-strong sm:block" />
            ) : null}
          </li>
        );
      })}
    </ol>
  );
}

/**
 * A wizard card: progress, a step title, the step body and a Back / Next
 * footer. The parent owns the step index and decides when Next is allowed.
 */
export function Wizard({
  steps,
  current,
  progressLabel,
  title,
  description,
  children,
  onBack,
  onNext,
  nextLabel = "Continue",
  nextDisabled = false,
  pending = false,
  secondaryAction,
  onCancel,
  cancelLabel = "Cancel",
  className,
}: {
  steps: WizardStep[];
  current: number;
  /** Names the steps for screen readers ("Setup progress" when left out). */
  progressLabel?: string;
  title: React.ReactNode;
  description?: React.ReactNode;
  children: React.ReactNode;
  onBack?: () => void;
  onNext?: () => void;
  nextLabel?: React.ReactNode;
  nextDisabled?: boolean;
  pending?: boolean;
  /** Extra action shown at the left of the footer, e.g. "Save without testing". */
  secondaryAction?: React.ReactNode;
  onCancel?: () => void;
  cancelLabel?: string;
  className?: string;
}) {
  const headingRef = React.useRef<HTMLHeadingElement>(null);
  const firstRender = React.useRef(true);
  // Move focus to the new step's heading so keyboard and screen-reader users
  // follow the step change.
  React.useEffect(() => {
    if (firstRender.current) {
      firstRender.current = false;
      return;
    }
    headingRef.current?.focus();
  }, [current]);

  return (
    <section className={cn("rounded-lg border border-border bg-surface-raised shadow-xs", className)}>
      <div className="border-b border-border px-5 py-4 sm:px-6">
        <WizardProgress steps={steps} current={current} ariaLabel={progressLabel} />
      </div>
      <div className="px-5 py-6 sm:px-6">
        <h2 ref={headingRef} tabIndex={-1} className="text-base font-semibold text-foreground outline-none">
          {title}
        </h2>
        {description ? <p className="mt-1 text-sm text-muted-foreground">{description}</p> : null}
        <div className="mt-5">{children}</div>
      </div>
      <div className="flex flex-col-reverse gap-3 border-t border-border px-5 py-4 sm:flex-row sm:items-center sm:justify-between sm:px-6">
        <div className="flex items-center gap-2">
          {onCancel ? (
            <Button press variant="ghost" onClick={onCancel} disabled={pending}>
              {cancelLabel}
            </Button>
          ) : null}
          {secondaryAction}
        </div>
        <div className="flex items-center justify-end gap-2">
          {onBack && current > 0 ? (
            <Button press variant="secondary" onClick={onBack} disabled={pending}>
              <ArrowLeft className="size-4" />
              Back
            </Button>
          ) : null}
          {onNext ? (
            <Button onClick={onNext} disabled={nextDisabled || pending}>
              {pending ? <LoaderCircle className="size-4 animate-spin" /> : null}
              {nextLabel}
            </Button>
          ) : null}
        </div>
      </div>
    </section>
  );
}
