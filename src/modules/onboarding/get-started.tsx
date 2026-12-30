"use client";

import { useTransition } from "react";
import { Check } from "lucide-react";
import { DetourLink } from "@/components/detour-link";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/cn";
import { hideGetStartedAction } from "./actions";
import type { SetupChecklist } from "./setup-checklist-service";

/** The first steps of a new business, on its Overview until they are done. */
export function GetStarted({ businessId, list }: { businessId: string; list: SetupChecklist }) {
  const [pending, startTransition] = useTransition();
  const next = list.steps.find((step) => !step.done)?.key;
  return (
    <section aria-labelledby="get-started" className="mb-5 max-w-2xl rounded-lg border border-border bg-surface-raised">
      <div className="flex items-center justify-between gap-3 border-b border-border px-4 py-3">
        <h2 id="get-started" className="text-base font-semibold">Get started</h2>
        <span className="text-xs tabular-nums text-muted-foreground">{list.doneCount} of {list.steps.length}</span>
      </div>
      <ol className="divide-y divide-border">
        {list.steps.map((step, index) => (
          <li key={step.key} className="flex min-h-12 items-center gap-3 px-4 py-2 text-sm">
            <span className={cn("flex size-6 shrink-0 items-center justify-center rounded-full border text-xs tabular-nums", step.done ? "border-success text-success" : "border-border-strong text-muted-foreground")}>
              {step.done ? <Check className="size-3.5" aria-label="Done" /> : index + 1}
            </span>
            <span className={cn("min-w-0 flex-1", step.done ? "text-muted-foreground" : "font-medium text-foreground")}>{step.title}</span>
            {!step.done && (
              <Button asChild size="sm" variant={step.key === next ? "primary" : "secondary"}>
                {/* The invoice stays open once it is saved; the rest comes back here. */}
                <DetourLink back={step.key === "invoice" ? "cancel" : "save"} href={`/b/${businessId}${step.path}`} aria-label={`${step.key === next ? "Start" : "Open"}: ${step.title}`}>{step.key === next ? "Start" : "Open"}</DetourLink>
              </Button>
            )}
          </li>
        ))}
      </ol>
      <div className="border-t border-border px-4 py-2 text-right">
        <Button press variant="ghost" size="sm" disabled={pending} onClick={() => startTransition(() => hideGetStartedAction(businessId))}>Hide this list</Button>
      </div>
    </section>
  );
}
