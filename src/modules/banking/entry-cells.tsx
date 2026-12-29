import { Badge } from "@/components/ui/badge";
import { journalSourceHref, journalSourceLabel } from "@/modules/accounting/journal-source";
import { EntryLink } from "./entry-link";
import { ENTRY_STATE, type EntryState } from "./words";

/** What kind of entry it is, as the link to it, with our own number small beneath. */
export function EntryType({ businessId, sourceType, sourceId, number }: { businessId: string; sourceType: string; sourceId: string; number: string | null }) {
  const href = journalSourceHref(businessId, sourceType, sourceId);
  const label = journalSourceLabel(sourceType);
  return (
    <>
      <EntryLink href={href} className="font-medium text-primary hover:underline">{label}</EntryLink>
      {number && <span className="tabular block text-xs text-muted-foreground">{number}</span>}
    </>
  );
}

/** Who it was with, or what for when nobody is named. A phone shows no type, so there an entry with neither says its type. */
export function EntryTitle({ sourceType, name, description }: { sourceType: string; name: string | null; description: string | null }) {
  return name ?? description ?? <span className="sm:hidden">{journalSourceLabel(sourceType)}</span>;
}

/** The cell with both, for a table made by hand. `href`: a phone shows no type, which is the link, so there the name is. */
export function EntryName({ href, sourceType, name, description, note }: { href?: string | null; sourceType: string; name: string | null; description: string | null; note?: string }) {
  const title = <EntryTitle sourceType={sourceType} name={name} description={description} />;
  return (
    <>
      <div className="line-clamp-2">{href ? <><span className="sm:hidden"><EntryLink href={href} className="text-primary">{title}</EntryLink></span><span className="max-sm:hidden">{title}</span></> : title}</div>
      {name && description && <span className="block truncate text-xs text-muted-foreground">{description}</span>}
      {note && <span className="block text-xs text-muted-foreground">{note}</span>}
    </>
  );
}

export function EntryStateBadge({ state }: { state: EntryState }) {
  if (!state) return null;
  // Usually the longest list and the longest words: quiet, on two lines.
  if (state === "open") return <span className="block w-24 whitespace-normal text-xs leading-tight text-muted-foreground max-sm:w-auto">{ENTRY_STATE.open}</span>;
  return <Badge tone={state === "reconciled" ? "success" : "info"}>{ENTRY_STATE[state]}</Badge>;
}

/** The columns of every CSV of bank entries; `decimal` writes an amount in the entry's currency. */
export const entryCsvColumns = <Row extends { source_type: string; number: string | null; name: string | null; description: string | null; reference: string | null; state: EntryState; money_in_minor: number; money_out_minor: number; balance_minor: number }>(decimal: (minor: number, row: Row) => string, options: { cash?: boolean } = {}) => [
  { header: "Date", accessorKey: "date" as const },
  { header: "Type", accessorFn: (row: Row) => journalSourceLabel(row.source_type) },
  { header: "Number", accessorFn: (row: Row) => row.number ?? "" },
  { header: "Name", accessorFn: (row: Row) => row.name ?? "" },
  { header: "Description", accessorFn: (row: Row) => row.description ?? "" },
  { header: "Reference", accessorFn: (row: Row) => row.reference ?? "" },
  { header: "Money In", accessorFn: (row: Row) => (row.money_in_minor ? decimal(row.money_in_minor, row) : "") },
  { header: "Money Out", accessorFn: (row: Row) => (row.money_out_minor ? decimal(row.money_out_minor, row) : "") },
  { header: "Balance", accessorFn: (row: Row) => decimal(row.balance_minor, row) },
  ...(options.cash ? [] : [{ header: "Bank statement", accessorFn: (row: Row) => (row.state ? ENTRY_STATE[row.state] : "") }]),
];
