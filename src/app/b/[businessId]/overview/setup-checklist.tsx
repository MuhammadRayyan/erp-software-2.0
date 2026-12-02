"use client";

import Link from "next/link";
import { useTransition } from "react";
import { CheckCircle2, ChevronRight, Circle, Rocket } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { useConfirmDialog } from "@/components/ui/confirm-dialog";
import { cn } from "@/lib/cn";
import { remindSetupLaterAction, skipSetupAction } from "@/modules/onboarding/actions";

type Step = { key: string; title: string; description: string; path: string; done: boolean; optional?: boolean };

/**
 * "Finish setting up" card for a new business. Never required: "Remind me
 * later" hides it for a week, "Skip setup" hides it for good (Help → Show
 * setup checklist brings it back).
 */
export function SetupChecklist({
  businessId,
  businessName,
  steps,
  doneCount,
  requiredCount,
}: {
  businessId: string;
  businessName: string;
  steps: Step[];
  doneCount: number;
  requiredCount: number;
}) {
  const [pending, startTransition] = useTransition();
  const { ask, dialog } = useConfirmDialog();
  const percent = Math.round((doneCount / Math.max(1, requiredCount)) * 100);

  return (
    <section aria-labelledby="setup-checklist-title" className="rounded-lg border border-border bg-surface-raised shadow-xs">
      <div className="flex flex-col gap-3 border-b border-border px-5 py-4 sm:flex-row sm:items-start sm:justify-between">
        <div className="flex items-start gap-3">
          <div className="flex size-9 shrink-0 items-center justify-center rounded-full bg-accent text-accent-foreground">
            <Rocket className="size-4.5" aria-hidden="true" />
          </div>
          <div>
            <h2 id="setup-checklist-title" className="text-base font-semibold text-foreground">
              Finish setting up {businessName}
            </h2>
            <p className="mt-0.5 text-sm text-muted-foreground">
              {doneCount} of {requiredCount} done. Each step ticks itself off when you complete it.
            </p>
            <div
              className="mt-2 h-1.5 w-56 max-w-full overflow-hidden rounded-full bg-surface-muted"
              role="progressbar"
              aria-label="Setup progress"
              aria-valuenow={percent}
              aria-valuemin={0}
              aria-valuemax={100}
            >
              <div className="h-full rounded-full bg-primary transition-all" style={{ width: `${percent}%` }} />
            </div>
          </div>
        </div>
        <div className="flex shrink-0 items-center gap-2">
          <Button
            variant="ghost"
            size="sm"
            disabled={pending}
            onClick={() =>
              startTransition(async () => {
                await remindSetupLaterAction(businessId);
                toast.success("We'll remind you in a week.");
              })
            }
          >
            Remind me later
          </Button>
          <Button
            variant="secondary"
            size="sm"
            disabled={pending}
            onClick={() =>
              ask({
                title: "Skip the setup checklist?",
                description: "It won't show again. You can bring it back any time from Help → Show setup checklist.",
                confirmLabel: "Skip setup",
                tone: "primary",
                onConfirm: async () => {
                  await skipSetupAction(businessId);
                },
              })
            }
          >
            Skip setup
          </Button>
        </div>
      </div>
      <ul className="grid divide-y divide-border sm:grid-cols-2 sm:divide-y-0">
        {steps.map((step) => (
          <li key={step.key} className="border-border sm:odd:border-r sm:[&:nth-child(n+3)]:border-t">
            <Link
              href={`/b/${businessId}${step.path}`}
              className={cn(
                "group flex items-start gap-3 px-5 py-3 transition-colors hover:bg-surface-muted/50",
                step.done && "opacity-70",
              )}
            >
              {step.done ? (
                <CheckCircle2 className="mt-0.5 size-4.5 shrink-0 text-success" aria-label="Done" />
              ) : (
                <Circle className="mt-0.5 size-4.5 shrink-0 text-muted-foreground" aria-label="Not done" />
              )}
              <span className="min-w-0 flex-1">
                <span className={cn("block text-sm font-medium text-foreground", step.done && "line-through decoration-muted-foreground/60")}>
                  {step.title}
                  {step.optional ? <span className="ml-1.5 text-xs font-normal text-muted-foreground">(optional)</span> : null}
                </span>
                <span className="block text-xs text-muted-foreground">{step.description}</span>
              </span>
              {!step.done ? (
                <ChevronRight className="mt-0.5 size-4 shrink-0 text-muted-foreground transition-transform group-hover:translate-x-0.5" aria-hidden="true" />
              ) : null}
            </Link>
          </li>
        ))}
      </ul>
      {dialog}
    </section>
  );
}
