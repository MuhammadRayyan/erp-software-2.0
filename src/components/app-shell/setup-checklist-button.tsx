"use client";

import Link from "@/components/ui/link";
import { useCallback, useEffect, useRef, useState, useTransition } from "react";
import { usePathname } from "next/navigation";
import { CheckCircle2, ChevronRight, Circle, Rocket, X } from "lucide-react";
import { toast } from "@/lib/toast";
import { Button } from "@/components/ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { cn } from "@/lib/cn";
import { remindSetupLaterAction, skipSetupAction } from "@/modules/onboarding/actions";
import type { SetupStatus } from "@/modules/onboarding/setup-status";

/** Fired by Help → "Show setup checklist" to bring the panel back and open it. */
export const OPEN_SETUP_CHECKLIST_EVENT = "erp:open-setup-checklist";

function ProgressRing({ value }: { value: number }) {
  const radius = 7;
  const circumference = 2 * Math.PI * radius;
  return (
    <svg viewBox="0 0 18 18" className="size-[18px] -rotate-90" aria-hidden="true">
      <circle cx="9" cy="9" r={radius} fill="none" strokeWidth="2.5" className="stroke-border-strong" />
      <circle
        cx="9"
        cy="9"
        r={radius}
        fill="none"
        strokeWidth="2.5"
        strokeLinecap="round"
        className="stroke-primary transition-all"
        strokeDasharray={circumference}
        strokeDashoffset={circumference * (1 - value)}
      />
    </svg>
  );
}

/**
 * "Setup 4/6" in the top bar for administrators of a business that isn't set
 * up yet. Opens a floating checklist; never required ("Remind me later" hides
 * it for a week, "Skip setup" for good). Steps tick themselves off, so the
 * status is re-read on every page change while there is something to show.
 */
export function SetupChecklistButton({ businessId }: { businessId: string }) {
  const pathname = usePathname();
  const [status, setStatus] = useState<SetupStatus>({ show: false });
  const [open, setOpen] = useState(false);
  const [confirmSkip, setConfirmSkip] = useState(false);
  const [pending, startTransition] = useTransition();

  /** The business whose setup is finished or put away: nothing to ask on its other pages. */
  const settledFor = useRef<string | null>(null);

  const refresh = useCallback(async () => {
    try {
      const response = await fetch(`/api/businesses/${businessId}/setup-status`, { cache: "no-store" });
      const next = response.ok ? ((await response.json()) as SetupStatus) : null;
      settledFor.current = next && !next.show ? businessId : null;
      setStatus(next ?? { show: false });
    } catch {
      setStatus({ show: false });
    }
  }, [businessId]);

  useEffect(() => {
    if (settledFor.current !== businessId) void refresh();
  }, [refresh, businessId, pathname]);

  useEffect(() => {
    const reopen = () => {
      void refresh().then(() => setOpen(true));
    };
    window.addEventListener(OPEN_SETUP_CHECKLIST_EVENT, reopen);
    return () => window.removeEventListener(OPEN_SETUP_CHECKLIST_EVENT, reopen);
  }, [refresh]);

  if (!status.show) return null;
  const { doneCount, requiredCount, steps } = status;

  const hide = (action: (id: string) => Promise<void>, message: string) =>
    startTransition(async () => {
      await action(businessId);
      setOpen(false);
      setConfirmSkip(false);
      setStatus({ show: false });
      toast.success(message);
    });

  return (
    <Popover
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        if (!next) setConfirmSkip(false);
      }}
    >
      <PopoverTrigger asChild>
        <Button variant="ghost" size="sm" className="gap-1.5 px-2" aria-label={`Setup: ${doneCount} of ${requiredCount} done`}>
          <ProgressRing value={doneCount / Math.max(1, requiredCount)} />
          <span className="hidden text-xs font-medium sm:inline">Setup</span>
          <span className="text-xs tabular-nums text-muted-foreground">
            {doneCount}/{requiredCount}
          </span>
        </Button>
      </PopoverTrigger>
      <PopoverContent align="end" sideOffset={8} className="w-[360px] max-w-[calc(100vw-1.5rem)] p-0">
        <div className="flex items-start gap-3 border-b border-border px-4 py-3">
          <div className="flex size-8 shrink-0 items-center justify-center rounded-full bg-accent text-accent-foreground">
            <Rocket className="size-4" aria-hidden="true" />
          </div>
          <div className="min-w-0 flex-1">
            <h2 className="text-sm font-semibold text-foreground">Finish setting up</h2>
            <p className="text-xs text-muted-foreground">
              {doneCount} of {requiredCount} done · steps tick off by themselves
            </p>
          </div>
          <button
            type="button"
            onClick={() => setOpen(false)}
            aria-label="Close"
            className="rounded p-1 text-muted-foreground hover:bg-surface-muted hover:text-foreground"
          >
            <X className="size-4" />
          </button>
        </div>

        <ul className="max-h-[min(420px,60vh)] divide-y divide-border overflow-y-auto">
          {steps.map((step) => (
            <li key={step.key}>
              <Link
                href={`/b/${businessId}${step.path}`}
                onClick={() => setOpen(false)}
                className="group flex items-start gap-3 px-4 py-2.5 transition-colors hover:bg-surface-muted/60"
              >
                {step.done ? (
                  <CheckCircle2 className="mt-0.5 size-4 shrink-0 text-success" aria-label="Done" />
                ) : (
                  <Circle className="mt-0.5 size-4 shrink-0 text-muted-foreground" aria-label="Not done" />
                )}
                <span className="min-w-0 flex-1">
                  <span
                    className={cn(
                      "block text-[13px] font-medium text-foreground",
                      step.done && "text-muted-foreground line-through decoration-muted-foreground/60",
                    )}
                  >
                    {step.title}
                    {step.optional ? <span className="ml-1.5 text-xs font-normal text-muted-foreground">(optional)</span> : null}
                  </span>
                  {!step.done ? <span className="block text-xs text-muted-foreground">{step.description}</span> : null}
                </span>
                {!step.done ? (
                  <ChevronRight className="mt-0.5 size-4 shrink-0 text-muted-foreground transition-transform group-hover:translate-x-0.5" aria-hidden="true" />
                ) : null}
              </Link>
            </li>
          ))}
        </ul>

        <div className="border-t border-border px-4 py-3">
          {confirmSkip ? (
            <div className="space-y-2">
              <p className="text-xs text-muted-foreground">
                Hide the checklist for good? You can bring it back from Help → Show setup checklist.
              </p>
              <div className="flex justify-end gap-2">
                <Button press variant="ghost" size="sm" disabled={pending} onClick={() => setConfirmSkip(false)}>
                  Cancel
                </Button>
                <Button size="sm" disabled={pending} onClick={() => hide(skipSetupAction, "Setup checklist hidden.")}>
                  Skip setup
                </Button>
              </div>
            </div>
          ) : (
            <div className="flex justify-end gap-2">
              <Button
                variant="ghost"
                size="sm"
                disabled={pending}
                onClick={() => hide(remindSetupLaterAction, "We'll remind you in a week.")}
              >
                Remind me later
              </Button>
              <Button variant="secondary" size="sm" disabled={pending} onClick={() => setConfirmSkip(true)}>
                Skip setup
              </Button>
            </div>
          )}
        </div>
      </PopoverContent>
    </Popover>
  );
}
