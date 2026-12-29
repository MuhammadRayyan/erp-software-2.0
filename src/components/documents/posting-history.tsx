import Link from "@/components/ui/link";
import { History } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { formatDateTime } from "@/core/format";
import { DetailsTable } from "./document-details";

/** A journal an amended document left behind: the superseded posting or its reversal. */
export type AmendmentJournal = { id: string; entryNumber: string; kind: "superseded" | "reversal"; postedAt: string | null };

const timesAmended = (journals: AmendmentJournal[]) => journals.filter((row) => row.kind === "superseded").length;

/** "Amended 2×" in the line under a document's name; opens Details, where the history is listed. */
export function AmendedNote({ journals }: { journals: AmendmentJournal[] }) {
  return <Link href="?tab=operations" scroll={false} className="hover:text-primary hover:underline">Amended {timesAmended(journals)}×</Link>;
}

/** The same beside the status, on pages without that line (payroll). */
export function AmendedBadge({ journals }: { journals: AmendmentJournal[] }) {
  const times = timesAmended(journals);
  if (!times) return null;
  return (
    <Link href="?tab=operations" scroll={false} title="Show the posting history" className="rounded-[5px] focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none">
      <Badge className="gap-1 hover:brightness-95"><History className="size-3" aria-hidden />Amended {times}×</Badge>
    </Link>
  );
}

/** Earlier postings of an amended document, folded, under its journal entry on the Details tab. */
export function PostingHistory({ businessId, journals, linkJournals = true }: { businessId: string; journals: AmendmentJournal[]; /** False without the accounting view right: numbers, no links. */ linkJournals?: boolean }) {
  if (!journals.length) return null;
  return (
    <details className="rounded-lg border border-border bg-surface-raised p-4">
      <summary className="cursor-pointer text-sm font-semibold">Posting history</summary>
      <div className="mt-3"><DetailsTable className="data-table min-w-table-sm">
          <thead><tr><th>Journal entry</th><th>What it was</th><th>Posted</th></tr></thead>
          <tbody>
            {journals.map((row) => (
              <tr key={row.id}>
                <td>{linkJournals ? <Link href={`/b/${businessId}/accounting/journal/${row.id}`} className="tabular font-medium text-primary hover:underline">{row.entryNumber}</Link> : <span className="tabular">{row.entryNumber}</span>}</td>
                <td>{row.kind === "superseded" ? "Earlier posting (replaced)" : "Reversal of an earlier posting"}</td>
                <td className="text-muted-foreground">{row.postedAt ? formatDateTime(row.postedAt) : "—"}</td>
              </tr>
            ))}
          </tbody>
      </DetailsTable></div>
    </details>
  );
}
