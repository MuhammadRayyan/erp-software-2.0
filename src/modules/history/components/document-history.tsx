import "server-only";

import { DetailsSection } from "@/components/documents/document-details";
import Link from "@/components/ui/link";
import { formatDateTime } from "@/core/format";
import { getDocumentHistory, type HistoryStep } from "../history-view";
import type { HistoryType } from "../history-service";

const ACTION_WORDS = { edited: "Changed", voided: "Cancelled", deleted: "Deleted" } as const;

/** Who did what and when, and what it changed. */
export function HistorySteps({ steps }: { steps: HistoryStep[] }) {
  return (
    <ol className="space-y-4">
      {steps.map((step) => (
        <li key={step.id} className="text-sm">
          <p><span className="font-medium">{ACTION_WORDS[step.action]}</span> <span className="text-muted-foreground">{formatDateTime(step.at)} · {step.userName}{step.reason ? ` · ${step.reason}` : ""}</span></p>
          {step.changes.length > 0 && (
            <ul className="mt-1 space-y-0.5">
              {step.changes.map((change, index) => (
                <li key={index} className="break-words">{change.what}: <span className="text-muted-foreground line-through decoration-muted-foreground/50">{change.from}</span> → {change.to}</li>
              ))}
            </ul>
          )}
        </li>
      ))}
    </ol>
  );
}

/** The History card on the Details tab of a posted document. Renders nothing while nothing was changed. */
export function DocumentHistory({ businessId, userId, type, id }: { businessId: string; userId: string; type: HistoryType; id: string }) {
  const steps = getDocumentHistory(businessId, userId, type, id);
  if (!steps.length) return null;
  return (
    <DetailsSection title="History" actions={<Link href={`/b/${businessId}/history/${type}/${id}`} className="text-sm text-primary hover:underline">Earlier versions</Link>}>
      <HistorySteps steps={steps.slice(0, 10)} />
    </DetailsSection>
  );
}
