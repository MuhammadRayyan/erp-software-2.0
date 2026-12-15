import Link from "@/components/ui/link";
import { Check, ChevronRight, CircleDot, X } from "lucide-react";
import { statusLabel } from "@/components/status-badge";
import { FlowStepDocumentsMenu, type FlowStepDocument } from "./flow-step-documents-menu";

export type FlowStep = {
  key: string;
  label: string;
  documentNumber?: string;
  href?: string;
  statusLabel?: string;
  detail?: string;
  /** Several documents in this step ("3 Invoices"): the number opens a list of them. */
  documents?: FlowStepDocument[];
  /** Their total, shown beside the list ("3 Invoices ▾ AED 52,500.00"). */
  documentsTotal?: string;
  /** "error": the step ended badly (e.g. a rejected e-invoice). */
  state: "completed" | "current" | "pending" | "skipped" | "error";
};

export function DocumentFlowStepper({
  steps,
  className = "",
  ariaLabel = "Document lifecycle flow",
}: {
  steps: FlowStep[];
  className?: string;
  ariaLabel?: string;
}) {
  return (
    <nav
      aria-label={ariaLabel}
      className={`mb-5 rounded-xl border border-border/80 bg-surface-raised/70 backdrop-blur-xs p-2.5 sm:p-3 shadow-2xs ${className}`}
    >
      <div className="flex items-center gap-1.5 sm:gap-2 overflow-x-auto py-0.5 text-sm no-scrollbar">
        {steps.map((step, idx) => {
          const isLast = idx === steps.length - 1;
          const isCurrent = step.state === "current";
          const isCompleted = step.state === "completed";
          const isSkipped = step.state === "skipped";
          const isError = step.state === "error";

          return (
            <div key={step.key} className="flex items-center gap-1.5 sm:gap-2 shrink-0">
              <div
                className={`flex items-center gap-2 rounded-lg px-2.5 py-1.5 transition-colors ${
                  isError
                    ? "bg-danger/10 border border-danger/25 text-danger font-medium shadow-2xs"
                    : isCurrent
                    ? "bg-primary/10 border border-primary/25 text-primary font-medium shadow-2xs"
                    : isCompleted
                    ? "text-foreground hover:bg-surface-muted/50"
                    : isSkipped
                    ? "text-muted-foreground/60 opacity-70"
                    : "text-muted-foreground"
                }`}
              >
                {/* Step indicator circle */}
                <span
                  className={`flex size-5 items-center justify-center rounded-full text-[11px] font-semibold shrink-0 ${
                    isError
                      ? "bg-danger text-danger-foreground shadow-2xs"
                      : isCurrent
                      ? "bg-primary text-primary-foreground shadow-2xs"
                      : isCompleted
                      ? "bg-success/15 text-success font-bold"
                      : isSkipped
                      ? "bg-surface-muted text-muted-foreground/50 line-through"
                      : "border border-dashed border-border text-muted-foreground"
                  }`}
                >
                  {isError ? (
                    <X className="size-3 stroke-[3]" />
                  ) : isCompleted ? (
                    <Check className="size-3 stroke-[3]" />
                  ) : isCurrent ? (
                    <CircleDot className="size-3" />
                  ) : (
                    <span>{idx + 1}</span>
                  )}
                </span>

                {/* Content */}
                <div className="flex flex-col leading-tight">
                  <span className="text-[11px] text-muted-foreground font-normal">
                    {step.label}
                  </span>
                  <div className="flex items-center gap-1.5">
                    {step.documents && step.documents.length > 1 ? (
                      <FlowStepDocumentsMenu label={step.documentNumber || `${step.documents.length}`} documents={step.documents} total={step.documentsTotal} />
                    ) : step.href && !isCurrent ? (
                      <Link
                        href={step.href}
                        className="tabular font-medium text-primary hover:underline hover:text-primary/90"
                      >
                        {step.documentNumber || "View"}
                      </Link>
                    ) : (
                      <span className={`tabular font-medium ${isError ? "text-danger" : isCurrent ? "text-primary" : ""}`}>
                        {step.documentNumber || (isSkipped ? "None" : isCurrent ? "Active" : "Pending")}
                      </span>
                    )}
                    {step.statusLabel && (
                      <span
                        className={`text-[10px] px-1.5 py-0.5 rounded font-medium ${
                          isCompleted
                            ? "bg-success/12 text-success"
                            : isCurrent
                            ? "bg-primary/15 text-primary"
                            : "bg-surface-muted text-muted-foreground"
                        }`}
                      >
                        {statusLabel(step.statusLabel)}
                      </span>
                    )}
                  </div>
                  {step.detail && (
                    <span className="text-[10px] text-muted-foreground/80 mt-0.5">
                      {step.detail}
                    </span>
                  )}
                </div>
              </div>

              {!isLast && (
                <ChevronRight className="size-3.5 shrink-0 text-muted-foreground/40" />
              )}
            </div>
          );
        })}
      </div>
    </nav>
  );
}
