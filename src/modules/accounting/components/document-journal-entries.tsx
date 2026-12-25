import "server-only";

import Link from "@/components/ui/link";
import { DetailsSection } from "@/components/documents/document-details";
import { formatDate } from "@/core/format";
import { journalSourceLabel } from "../journal-source";
import { listDocumentJournals, type JournalSource } from "../services/journal-query-service";

/**
 * The "Journal entry" card of a document that posts to the ledger: a link to
 * each entry (the reversal of a void document too), whose page shows its
 * lines. Goes in the Details tab, or under the document on pages without
 * tabs. Renders nothing before posting and for people who can't view
 * accounting.
 *
 * `sources` is usually the document itself, by its journal source type:
 * `sources={[{ type: "sales_invoice", id: invoiceId }]}`.
 */
export function DocumentJournalEntries({ businessId, userId, sources }: { businessId: string; userId: string; sources: JournalSource[] }) {
  const entries = listDocumentJournals(businessId, userId, sources);
  return (
    <DetailsSection title={entries.length > 1 ? "Journal entries" : "Journal entry"} hidden={!entries.length}>
      <ul className="space-y-1.5 text-sm">
        {entries.map((entry) => (
          <li key={entry.id} className="flex flex-wrap items-center gap-x-2">
            <Link href={`/b/${businessId}/accounting/journal/${entry.id}`} className="font-medium text-primary hover:underline">{entry.entry_number}</Link>
            <span className="text-muted-foreground">{formatDate(entry.date)} · {journalSourceLabel(entry.source_type)}</span>
          </li>
        ))}
      </ul>
    </DetailsSection>
  );
}
