import { shownNumber } from "@/lib/document-name";
import type { ReactNode } from "react";
import { ChevronRight } from "lucide-react";
import Link from "@/components/ui/link";
import { formatMoney } from "@/core/format";
import { cn } from "@/lib/cn";
import { DOCUMENT_WORDS } from "@/modules/documents/document-words";

/*
 * Pieces shared by the customer and supplier pages, so both read the same:
 * the figures strip, the details card, the document lists of the
 * Transactions tab and the pills that switch between them.
 */

export interface PartyFigure {
  label: string;
  value: ReactNode;
  /** Opens where the figure comes from (e.g. the Credit tab). */
  href?: string;
}

/**
 * What a customer or supplier owes, as one figure: what is open on invoices, or
 * the money of theirs that settles nothing yet; both only when there are both.
 * `balanceMinor` is the ledger's, the one less the other.
 */
export function owedFigures(label: string, { balanceMinor, unusedMinor, currency, owedHref, unusedHref }: { balanceMinor: number; unusedMinor: number; currency: string; owedHref: string; unusedHref: string }): PartyFigure[] {
  const owedMinor = balanceMinor + unusedMinor;
  return [
    ...(owedMinor !== 0 || unusedMinor === 0 ? [{ label, value: formatMoney(owedMinor, currency), href: owedMinor ? owedHref : undefined }] : []),
    ...(unusedMinor !== 0 ? [{ label: DOCUMENT_WORDS.unused, value: formatMoney(unusedMinor, currency), href: unusedHref }] : []),
  ];
}

/** The party's headline figures, one tile each; a tile with `href` opens its detail. */
export function PartyFigures({ label, figures }: { label: string; figures: PartyFigure[] }) {
  return (
    <section
      aria-label={label}
      className={cn(
        "mb-5 grid gap-px overflow-hidden rounded-lg border border-border bg-border sm:grid-cols-2",
        figures.length >= 5 ? "lg:grid-cols-5" : figures.length === 4 ? "lg:grid-cols-4" : "lg:grid-cols-3",
      )}
    >
      {figures.map((figure, index) => {
        // An odd count leaves the last tile alone on its row in two columns: let it fill the row.
        const tileClass = cn(figures.length % 2 === 1 && index === figures.length - 1 && "sm:col-span-2 lg:col-span-1");
        const body = (
          <>
            <p className="flex items-center justify-between gap-2 text-xs text-muted-foreground">
              {figure.label}
              {figure.href && <ChevronRight className="size-3.5 opacity-0 transition-opacity group-hover/figure:opacity-100" aria-hidden />}
            </p>
            <p className="money mt-1 text-base font-semibold">{figure.value}</p>
          </>
        );
        return figure.href ? (
          <Link key={figure.label} href={figure.href} scroll={false} className={cn("group/figure bg-surface-raised px-4 py-3 transition-colors hover:bg-surface-muted", tileClass)}>
            {body}
          </Link>
        ) : (
          <div key={figure.label} className={cn("bg-surface-raised px-4 py-3", tileClass)}>{body}</div>
        );
      })}
    </section>
  );
}

export interface PartyDetail {
  label: string;
  value: ReactNode;
  /** Spans both columns (addresses). */
  wide?: boolean;
}

/** Contact and trading details, two to a row; empty values show a dash. */
export function PartyDetailsCard({ title, details }: { title: string; details: PartyDetail[] }) {
  return (
    <section aria-label={title} className="rounded-lg border border-border bg-surface-raised p-5">
      <h2 className="text-base font-semibold">{title}</h2>
      <dl className="mt-4 grid gap-x-8 gap-y-4 sm:grid-cols-2">
        {details.map((detail) => (
          <div key={detail.label} className={cn("min-w-0", detail.wide && "sm:col-span-2")}>
            <dt className="text-xs text-muted-foreground">{detail.label}</dt>
            <dd className="mt-1 break-words whitespace-pre-wrap text-sm">{detail.value || <span className="text-muted-foreground">—</span>}</dd>
          </div>
        ))}
      </dl>
    </section>
  );
}

export interface PartySubNavItem {
  key: string;
  label: string;
  count: number;
  href: string;
}

/** Pills that switch between the document lists of one tab, each with its count. */
export function PartySubNav({ items, active, ariaLabel }: { items: PartySubNavItem[]; active: string; ariaLabel: string }) {
  return (
    <nav aria-label={ariaLabel} className="no-scrollbar mb-4 flex gap-1.5 overflow-x-auto">
      {items.map((item) => {
        const isActive = item.key === active;
        return (
          <Link
            key={item.key}
            href={item.href}
            scroll={false}
            aria-current={isActive ? "page" : undefined}
            className={cn(
              "inline-flex shrink-0 items-center gap-1.5 rounded-full border px-3 py-1 text-[13px] font-medium transition-colors",
              isActive
                ? "border-primary/30 bg-primary/10 text-primary"
                : "border-border bg-surface-raised text-muted-foreground hover:bg-surface-muted hover:text-foreground",
            )}
          >
            {item.label}
            <span className={cn("tabular text-[11px]", isActive ? "text-primary/80" : "text-muted-foreground/80")}>{item.count}</span>
          </Link>
        );
      })}
    </nav>
  );
}

export interface PartyDocumentColumn<T> {
  header: string;
  align?: "right";
  cell: (row: T) => ReactNode;
}

/** The newest rows shown in a document list before it points to the full list. */
export const PARTY_LIST_LIMIT = 25;

/**
 * One kind of document for this party, newest first. With `viewAllHref`,
 * only the newest `PARTY_LIST_LIMIT` show and the full, filterable list is
 * one click away.
 */
export function PartyDocumentList<T extends { id: string }>({
  label,
  rows,
  columns,
  viewAllHref,
  emptyText,
  minWidth = "min-w-table-md",
}: {
  label: string;
  rows: T[];
  columns: PartyDocumentColumn<T>[];
  viewAllHref?: string;
  emptyText: string;
  minWidth?: "min-w-table-md" | "min-w-table-lg";
}) {
  if (!rows.length) {
    return (
      <section aria-label={label} className="rounded-lg border border-dashed border-border-strong bg-surface py-10 text-center">
        <p className="text-sm text-muted-foreground">{emptyText}</p>
      </section>
    );
  }
  // Without a full list to point to, every row shows.
  const shown = viewAllHref ? rows.slice(0, PARTY_LIST_LIMIT) : rows;
  return (
    <section aria-label={label} className="data-panel">
      <div className="overflow-x-auto">
        <table className={cn("data-table", minWidth === "min-w-table-lg" ? "sm:min-w-table-lg" : minWidth)}>
          <thead>
            <tr>
              {columns.map((column) => (
                <th key={column.header} className={column.align === "right" ? "text-right!" : undefined}>{column.header}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {shown.map((row) => (
              <tr key={row.id}>
                {columns.map((column) => (
                  <td key={column.header} className={column.align === "right" ? "money text-right" : undefined}>{column.cell(row)}</td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {viewAllHref && (
        <div className="flex items-center justify-between border-t border-border px-4 py-2.5 text-xs text-muted-foreground">
          <span>{rows.length > shown.length ? `Newest ${shown.length} of ${rows.length}` : `${rows.length} in total`}</span>
          <Link href={viewAllHref} className="font-medium text-primary hover:underline">Open full list</Link>
        </div>
      )}
    </section>
  );
}

/** The number cell of a document list: the link that opens it. */
export function DocumentNumberLink({ href, children }: { href: string; children: ReactNode }) {
  return <Link href={href} className="tabular font-medium text-primary hover:underline">{typeof children === "string" ? shownNumber(children) : children}</Link>;
}
