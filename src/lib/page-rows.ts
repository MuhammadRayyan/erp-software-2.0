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
  const single = Object.entries(query).filter((entry): entry is [string, string] => typeof entry[1] === "string" && entry[1] !== "");
  const searchParams = new URLSearchParams(single);
  const pageSize = sanitizePageSize(Number(searchParams.get("pageSize")), REPORT_PAGE_SIZE);
  const totalPages = Math.max(1, Math.ceil(rows.length / pageSize));
  const page = Math.min(parsePageParam(searchParams.get("page") ?? undefined) ?? 1, totalPages);
  return { rows: rows.slice((page - 1) * pageSize, page * pageSize), info: { page, pageSize, total: rows.length, totalPages }, searchParams };
}
