import type { ReactNode } from "react";
import { DocumentFlowStepper, type FlowStep } from "./document-flow-stepper";

/**
 * The Details tab of a document: where it sits in its flow, the documents
 * linked to it, and what is known of it beside the paper (`about`). Everything about the document itself (party,
 * dates, lines, totals, custom fields) is on the Document tab, the PDF view.
 * `flow`: a step without a document is null and left out; one alone says nothing.
 */
export function DocumentDetails({ flow = [], about, children }: { flow?: (FlowStep | null)[]; about?: ReactNode; children?: ReactNode }) {
  const steps = flow.filter((step) => step !== null);
  return (
    <div className="space-y-5">
      {steps.length > 1 && <DocumentFlowStepper steps={steps} />}
      {about && <section aria-label="About this document" className="rounded-lg border border-border bg-surface-raised p-4">{about}</section>}
      {children}
    </div>
  );
}

/** One card on the Details tab. Renders nothing when `hidden` (an empty section is left out, not explained). */
export function DetailsSection({
  title,
  actions,
  hidden = false,
  children,
}: {
  title: string;
  actions?: ReactNode;
  hidden?: boolean;
  children?: ReactNode;
}) {
  if (hidden) return null;
  return (
    <section aria-label={title} className="rounded-lg border border-border bg-surface-raised p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-sm font-semibold">{title}</h2>
        {actions}
      </div>
      {children && <div className="mt-3">{children}</div>}
    </section>
  );
}

/** The bordered, scrollable frame of a table inside a DetailsSection. */
export function DetailsTable({ className = "data-table", children }: { className?: string; children: ReactNode }) {
  return (
    <div className="overflow-x-auto rounded-md border border-border">
      <table className={className}>{children}</table>
    </div>
  );
}
