import type { DocumentRevisionItem } from "./document-revision-switcher";

/** A revision row as the quote and order services list it. */
type RevisionRow = {
  id: string;
  revision_number: number;
  is_latest_revision: number;
  document_status: string;
  total_minor: number;
  currency_code: string;
} & ({ quote_number: string; quote_date: string } | { order_number: string; order_date: string });

/**
 * Revision rows of a sales/purchase quote or order → the shape
 * `DocumentRevisionSwitcher` takes. Server-safe (no "use client"), so detail
 * pages map once and pass plain data.
 */
export function toRevisionItems(rows: readonly RevisionRow[]): DocumentRevisionItem[] {
  return rows.map((row) => ({
    id: row.id,
    documentNumber: "quote_number" in row ? row.quote_number : row.order_number,
    revisionNumber: row.revision_number,
    isLatestRevision: Boolean(row.is_latest_revision),
    documentStatus: row.document_status,
    totalMinor: row.total_minor,
    currencyCode: row.currency_code,
    documentDate: "quote_date" in row ? row.quote_date : row.order_date,
  }));
}
