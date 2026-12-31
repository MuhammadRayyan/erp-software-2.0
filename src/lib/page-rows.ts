import type { PaginationInfo } from "@/components/list-pagination";
import { sanitizePageSize } from "./list-query-params";
import { parsePageParam } from "./params";

/** Rows per page of a report table, unless the address says otherwise. */
export const REPORT_PAGE_SIZE = 100;

type Query = Record<string, string | string[] | undefined>;

/**
 * The page of a report's rows that the address asks for (`page`, `pageSize`),
 * with what `ListPagination` needs. Totals and running balances are worked out
 * over all the rows before this; only what is drawn is cut, since a page with
 * tens of thousands of table rows takes seconds to send and to open.
 */
export function pageRows<T>(rows: readonly T[], query: Query): { rows: T[]; info: PaginationInfo; searchParams: URLSearchParams } {
  // An empty first day stays: without it the next page would open on the usual period (report-start.ts).
  const single = Object.entries(query).filter((entry): entry is [string, string] => typeof entry[1] === "string" && (entry[1] !== "" || entry[0] === "dateFrom"));
  const searchParams = new URLSearchParams(single);
  const pageSize = sanitizePageSize(Number(searchParams.get("pageSize")), REPORT_PAGE_SIZE);
  const totalPages = Math.max(1, Math.ceil(rows.length / pageSize));
  const page = Math.min(parsePageParam(searchParams.get("page") ?? undefined) ?? 1, totalPages);
  return { rows: rows.slice((page - 1) * pageSize, page * pageSize), info: { page, pageSize, total: rows.length, totalPages }, searchParams };
}

/**
 * `pageRows` for a report in groups (the ledger by account, the ageing by
 * customer): the groups of the page, each with the part of its rows that falls
 * on it. A group without rows takes the place of one. `start`: how many of its
 * rows are on earlier pages; `last`: nothing of it follows.
 */
export function pageGroups<G, R>(groups: readonly G[], rowsOf: (group: G) => readonly R[], query: Query) {
  const places = groups.flatMap((group) => Array.from({ length: Math.max(1, rowsOf(group).length) }, (_, index) => ({ group, index })));
  const { rows, ...page } = pageRows(places, query);
  return {
    ...page,
    groups: [...Map.groupBy(rows, (place) => place.group)].map(([group, own]) => {
      const all = rowsOf(group);
      const start = own[0].index;
      return { group, rows: all.slice(start, start + own.length), start, last: start + own.length >= all.length };
    }),
  };
}
