import "server-only";

import Link from "@/components/ui/link";
import { DetailsSection } from "@/components/documents/document-details";
import { formatDate } from "@/core/format";
import { journalSourceLabel } from "../journal-source";
import { listDocumentJournals, type JournalSource } from "../services/journal-query-service";
import { JournalLinesTable } from "./journal-lines-table";

/**
 * The "Journal entry" card of a document that posts to the ledger: each entry's
 * number, date and lines, with the reversal of a void document. Goes in the
 * Details tab, or under the document on pages without tabs. Renders nothing
 * before posting and for people who can't view accounting.
 *
 * `sources` is usually the document itself, by its journal source type:
 * `sources={[{ type: "sales_invoice", id: invoiceId }]}`.
 */
export function DocumentJournalEntries({ businessId, userId, currency, sources }: { businessId: string; userId: string; /** Base currency. */ currency: string; sources: JournalSource[] }) {
  const entries = listDocumentJournals(businessId, userId, sources);
  return (
    <DetailsSection title={entries.length > 1 ? "Journal entries" : "Journal entry"} hidden={!entries.length}>
      <div className="space-y-5">
        {entries.map((entry) => (
          <div key={entry.id}>
            <p className="mb-2 flex flex-wrap items-center gap-x-2 text-sm">
              <Link href={`/b/${businessId}/accounting/journal/${entry.id}`} className="tabular font-medium text-primary hover:underline">{entry.entry_number}</Link>
              <span className="text-muted-foreground">{formatDate(entry.date)} · {journalSourceLabel(entry.source_type)}</span>
            </p>
            <div className="overflow-x-auto rounded-md border border-border">
              <JournalLinesTable businessId={businessId} currency={currency} lines={entry.lines} />
            </div>
          </div>
        ))}
      </div>
    </DetailsSection>
  );
}
