import Link from "@/components/ui/link";
import { AlertCircle } from "lucide-react";
import { Callout } from "@/components/ui/callout";

type RevisionRow = { id: string; is_latest_revision: number | boolean };

/** Shown on an older revision: points to the revision that is current now (not always the newest). */
export function OlderRevisionBanner<T extends RevisionRow>({
  viewingId,
  revisionNumber,
  status,
  revisions,
  numberOf,
  baseHref,
  noun,
}: {
  viewingId: string;
  revisionNumber: number;
  status: string;
  revisions: T[];
  numberOf: (row: T) => string;
  baseHref: string;
  noun: string;
}) {
  const current = revisions.find((r) => Boolean(r.is_latest_revision));
  if (!current || current.id === viewingId) return null;
  return (
    <Callout tone="warning" icon={AlertCircle} className="mb-5">
      <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
        <span>
          You are viewing <strong>Revision {revisionNumber}</strong> ({status}).
        </span>
        <Link href={`${baseHref}/${current.id}`} className="font-semibold underline hover:text-foreground">
          Switch to current {noun} ({numberOf(current)}) →
        </Link>
      </div>
    </Callout>
  );
}
