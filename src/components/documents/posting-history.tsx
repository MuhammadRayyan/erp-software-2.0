import Link from "@/components/ui/link";
import { History } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { formatDateTime } from "@/core/format";

/** A journal an amended document left behind: the superseded posting or its reversal. */
export type AmendmentJournal = { id: string; entryNumber: string; kind: "superseded" | "reversal"; postedAt: string | null };

/** "Amended 2×" next to the document status; opens the ledger tab, where the history is listed. */
export function AmendedBadge({ journals }: { journals: AmendmentJournal[] }) {
  const times = journals.filter((row) => row.kind === "superseded").length;
  if (!times) return null;
  return (
    <Link href="?tab=operations" scroll={false} title="Show the posting history" className="rounded-[5px] focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none">
      <Badge className="gap-1 hover:brightness-95"><History className="size-3" aria-hidden />Amended {times}×</Badge>
    </Link>
  );
}

/** Earlier postings of an amended document, on the Operational & Ledger tab. */
export function PostingHistory({ businessId, journals }: { businessId: string; journals: AmendmentJournal[] }) {
  if (!journals.length) return null;
  return (
    <section aria-label="Posting history" className="rounded-lg border border-border bg-surface-raised p-4">
      <h2 className="text-sm font-semibold">Posting history</h2>
      <p className="mt-0.5 text-xs text-muted-foreground">This document was amended after posting. Each amendment reversed the earlier journal and posted a new one.</p>
      <div className="mt-3 overflow-x-auto rounded-md border border-border">
        <table className="data-table min-w-table-sm">
          <thead><tr><th>Journal entry</th><th>What it was</th><th>Posted</th></tr></thead>
          <tbody>
            {journals.map((row) => (
              <tr key={row.id}>
                <td><Link href={`/b/${businessId}/accounting/journal/${row.id}`} className="tabular font-medium text-primary hover:underline">{row.entryNumber}</Link></td>
                <td>{row.kind === "superseded" ? "Earlier posting (replaced)" : "Reversal of an earlier posting"}</td>
                <td className="text-muted-foreground">{row.postedAt ? formatDateTime(row.postedAt) : "—"}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}
