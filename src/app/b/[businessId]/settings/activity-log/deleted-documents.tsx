"use client";

import { useState } from "react";
import { ListToolbar, SearchInput } from "@/components/list-toolbar";
import Link from "@/components/ui/link";
import { formatDate, formatDateTime, formatMoney } from "@/core/format";
import type { DeletedDocument } from "@/modules/history/delete-cancelled-service";

/** What was deleted after it was posted. Each opens the copy its history keeps; nobody can take one off this list. */
export function DeletedDocuments({ businessId, rows, more }: { businessId: string; rows: DeletedDocument[]; more: boolean }) {
  const [query, setQuery] = useState("");
  const words = query.trim().toLowerCase();
  const shown = words ? rows.filter((row) => `${row.label} ${row.number} ${row.party} ${row.userName}`.toLowerCase().includes(words)) : rows;
  return (
    <>
      <ListToolbar><SearchInput value={query} onChange={setQuery} placeholder="Search number, name or type…" ariaLabel="Search deleted documents" /></ListToolbar>
      <div className="data-panel overflow-x-auto">
        <table className="data-table min-w-table-lg">
          <thead><tr><th>Number</th><th>Type</th><th>Customer or supplier</th><th>Date</th><th className="text-right!">Amount</th><th>Deleted</th><th>By</th></tr></thead>
          <tbody>
            {shown.map((row) => (
              <tr key={`${row.type}-${row.id}`}>
                <td><Link href={`/b/${businessId}/history/${row.type}/${row.id}`} className="tabular font-medium text-primary hover:underline">{row.number || "—"}</Link></td>
                <td>{row.label}</td>
                <td>{row.party || "—"}</td>
                <td className="whitespace-nowrap">{row.date ? formatDate(row.date) : "—"}</td>
                <td className="money text-right">{row.totalMinor === null ? "—" : row.currencyCode ? formatMoney(row.totalMinor, row.currencyCode) : formatMoney(row.totalMinor)}</td>
                <td className="whitespace-nowrap text-muted-foreground">{formatDateTime(row.deletedAt)}</td>
                <td>{row.userName}</td>
              </tr>
            ))}
            {!shown.length && <tr><td colSpan={7} className="py-10 text-center text-sm text-muted-foreground">{rows.length ? "Nothing matches" : "No posted document was deleted"}</td></tr>}
          </tbody>
        </table>
      </div>
      {more && <p className="mt-3 text-sm text-muted-foreground">These are the newest {rows.length}. Older ones are in the log, under Action: Deleted.</p>}
    </>
  );
}
