"use client";

import { useState } from "react";
import { Check, CircleDashed, LoaderCircle, X } from "lucide-react";
import { cn } from "@/lib/cn";
import { SMTP_TEST_STAGES, type SmtpTestStage } from "@/modules/email/smtp-errors";

export type EmailTestResult =
  | { status: "idle" }
  | { status: "running" }
  | { status: "passed"; message: string }
  | { status: "failed"; stage: SmtpTestStage; message: string; detail?: string };

type StageState = "waiting" | "running" | "passed" | "failed" | "skipped";

function stageStates(result: EmailTestResult): StageState[] {
  return SMTP_TEST_STAGES.map(({ stage }, index) => {
    if (result.status === "idle") return "waiting";
    if (result.status === "running") return "running";
    if (result.status === "passed") return "passed";
    const failedAt = SMTP_TEST_STAGES.findIndex((s) => s.stage === result.stage);
    if (index < failedAt) return "passed";
    if (stage === result.stage) return "failed";
    return "skipped";
  });
}

/** The four connection checks with their outcome, plus a plain-language explanation on failure. */
export function EmailTestChecklist({ result }: { result: EmailTestResult }) {
  const [showDetail, setShowDetail] = useState(false);
  const states = stageStates(result);

  return (
    <div className="space-y-3" aria-live="polite">
      <ul className="divide-y divide-border rounded-md border border-border bg-surface">
        {SMTP_TEST_STAGES.map(({ stage, label }, index) => {
          const state = states[index];
          return (
            <li key={stage} className="flex items-center gap-3 px-3.5 py-2.5 text-sm">
              <span
                className={cn(
                  "flex size-5 shrink-0 items-center justify-center rounded-full",
                  state === "passed" && "bg-success/15 text-success",
                  state === "failed" && "bg-danger/15 text-danger",
                  (state === "waiting" || state === "skipped") && "text-muted-foreground",
                  state === "running" && "text-primary",
                )}
                aria-hidden="true"
              >
                {state === "passed" && <Check className="size-3.5" />}
                {state === "failed" && <X className="size-3.5" />}
                {state === "running" && <LoaderCircle className="size-4 animate-spin" />}
                {(state === "waiting" || state === "skipped") && <CircleDashed className="size-4" />}
              </span>
              <span className={cn(state === "skipped" || state === "waiting" ? "text-muted-foreground" : "text-foreground")}>
                {label}
              </span>
              <span className="ml-auto text-xs text-muted-foreground">
                {state === "passed" && "Done"}
                {state === "failed" && "Failed"}
                {state === "running" && "Checking…"}
                {state === "skipped" && "Not reached"}
              </span>
            </li>
          );
        })}
      </ul>

      {result.status === "passed" ? (
        <p role="status" className="text-sm text-success">
          {result.message}
        </p>
      ) : null}

      {result.status === "failed" ? (
        <div role="alert" className="rounded-md border border-danger/25 bg-danger/8 px-3.5 py-3 text-sm">
          <p className="text-foreground">{result.message}</p>
          {result.detail ? (
            <div className="mt-2">
              <button
                type="button"
                onClick={() => setShowDetail((value) => !value)}
                className="text-xs font-medium text-muted-foreground underline-offset-2 hover:text-foreground hover:underline"
                aria-expanded={showDetail}
              >
                {showDetail ? "Hide details" : "Show details"}
              </button>
              {showDetail ? (
                <pre className="mt-2 max-h-40 overflow-auto whitespace-pre-wrap break-words rounded bg-surface-muted px-2.5 py-2 font-mono text-[11.5px] text-muted-foreground">
                  {result.detail}
                </pre>
              ) : null}
            </div>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
