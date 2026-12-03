import Link from "@/components/ui/link";
import { AlertCircle } from "lucide-react";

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
    <div className="mb-5 flex flex-wrap items-center justify-between gap-3 rounded-lg border border-warning/30 bg-warning/10 p-3.5 text-sm text-warning">
      <div className="flex items-center gap-2">
        <AlertCircle className="size-4 shrink-0 text-warning" />
        <span>
          You are viewing <strong>Revision {revisionNumber}</strong> ({status}).
        </span>
      </div>
      <Link href={`${baseHref}/${current.id}`} className="font-semibold underline hover:text-foreground">
        Switch to current {noun} ({numberOf(current)}) →
      </Link>
    </div>
  );
}
