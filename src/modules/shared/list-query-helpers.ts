import { normalizeInvoiceStatusToken, type ListSortDir } from "@/lib/list-query-params";
import { addDaysIso, businessDayStart, validIsoDate } from "@/core/dates";

type CurrencyBucketTotal = {
  currencyCode: string;
  currencyMinorUnit: number;
  totalMinor: number;
  balanceMinor: number;
  hasPosted?: boolean;
};

export type InvoiceListSummary = {
  unfilteredTotal: number;
  filteredTotal: number;
  overdueCount: number;
  currencyTotals: CurrencyBucketTotal[];
  /** The list is filtered to drafts, those awaiting approval or void ones: the total is theirs, else that of the posted ones. */
  unposted: boolean;
};

export const DEFAULT_LIST_PAGE_SIZE = 50;
export const MAX_LIST_PAGE_SIZE = 200;

export function clampPositiveInt(value: number | undefined, fallback: number, max: number): number {
  if (value === undefined || !Number.isInteger(value) || value < 1) return fallback;
  return Math.min(value, max);
}

/**
 * Escape `%`, `_`, and `\` so SQLite `LIKE ... ESCAPE '\'` searches treat user
 * input as a literal substring match.
 */
function escapeSqlLike(term: string): string {
  return term.replace(/[\\%_]/g, "\\$&");
}

export function buildLikePattern(rawQuery?: string): string | undefined {
  const trimmed = rawQuery?.trim();
  if (!trimmed) return undefined;
  return `%${escapeSqlLike(trimmed.toLowerCase())}%`;
}

/**
 * A search for an amount: "15,540", "AED 7647.48". Without decimals it means
 * the whole amount ("7647" finds 7,647.48), with them exactly that. Null when
 * the text is no figure.
 */
export function amountSearch(rawQuery: string | undefined, columns: readonly string[], minorUnit: string): { sql: string; values: number[] } | null {
  const typed = /^(?:[a-z]{3}\s*)?(\d{1,3}(?:,\d{3})+|\d{1,12})(\.\d{1,3})?$/i.exec(rawQuery?.trim() ?? "");
  if (!typed) return null;
  const amount = Number(`${typed[1].replaceAll(",", "")}${typed[2] ?? ""}`);
  const minor = `CAST(ROUND(? * CASE ${minorUnit} WHEN 0 THEN 1 WHEN 3 THEN 1000 ELSE 100 END) AS INTEGER)`;
  const [to, less] = typed[2] ? [amount, 0] : [amount + 1, 1];
  return { sql: columns.map((column) => `${column} BETWEEN ${minor} AND ${minor} - ?`).join(" OR "), values: columns.flatMap(() => [amount, to, less]) };
}

/** Searching an earlier version's number ("SQ-0004-R1") means the document: whatever version is in the list. */
export function versionSearch(rawQuery: string | undefined, numberColumn: string): { sql: string; values: string[] } | null {
  const base = /^(\S*\d\S*)-r\d+$/i.exec(rawQuery?.trim() ?? "")?.[1].toLowerCase();
  return base ? { sql: `lower(${numberColumn}) = ? OR lower(${numberColumn}) LIKE ? ESCAPE '\\'`, values: [base, `${escapeSqlLike(base)}-r%`] } : null;
}

/** Which page of `total` rows to read; a page past the end becomes the last one. */
export function resolvePage(total: number, query: { page?: number; pageSize?: number }) {
  const pageSize = clampPositiveInt(query.pageSize, DEFAULT_LIST_PAGE_SIZE, MAX_LIST_PAGE_SIZE);
  const totalPages = Math.max(1, Math.ceil(total / pageSize));
  const page = Math.min(clampPositiveInt(query.page, 1, Number.MAX_SAFE_INTEGER), totalPages);
  return { total, page, pageSize, totalPages, offset: (page - 1) * pageSize };
}

/** Limits a timestamp column to whole business days (Dubai), both ends included. */
export function pushDayRangeConditions(column: string, range: { from?: string; to?: string }, conditions: string[], values: unknown[]) {
  const from = validIsoDate(range.from);
  const to = validIsoDate(range.to);
  if (from) {
    conditions.push(`${column} >= ?`);
    values.push(businessDayStart(from));
  }
  if (to) {
    conditions.push(`${column} < ?`);
    values.push(businessDayStart(addDaysIso(to, 1)));
  }
}

/**
 * Build SQL WHERE clauses and parameter bindings for unified document & payment
 * status filters across both Sales Invoices and Purchase Invoices.
 */
export function pushInvoiceStatusConditions(
  rawStatus: string | undefined,
  options: {
    tableAlias: string;
    allocatedExpr: string;
    /** Paid, by money or credit from elsewhere: decides "partially paid" (`paymentStatusOf`). Defaults to allocatedExpr. */
    paymentsExpr?: string;
    businessToday: string;
    conditions: string[];
    values: Array<string | number>;
  },
): { normalizedStatus: string; /** The list is filtered to drafts, those awaiting approval or void ones: its total is then theirs. */ unposted: boolean } {
  const normalizedStatus = normalizeInvoiceStatusToken(rawStatus);
  if (!normalizedStatus) {
    return { normalizedStatus: "", unposted: false };
  }

  const { tableAlias, allocatedExpr, businessToday, conditions, values } = options;
  const paymentsExpr = options.paymentsExpr ?? allocatedExpr;
  switch (normalizedStatus) {
    case "document:draft":
      conditions.push(`${tableAlias}.document_status = 'draft'`);
      return { normalizedStatus, unposted: true };
    case "document:pending_approval":
      conditions.push(`${tableAlias}.document_status = 'pending_approval'`);
      return { normalizedStatus, unposted: true };
    case "document:posted":
      conditions.push(`${tableAlias}.document_status = 'posted'`);
      return { normalizedStatus, unposted: false };
    case "document:void":
      conditions.push(`${tableAlias}.document_status = 'void'`);
      return { normalizedStatus, unposted: true };
    case "payment:paid":
      conditions.push(`${tableAlias}.document_status = 'posted'`);
      conditions.push(`${tableAlias}.total_minor <= (${allocatedExpr})`);
      return { normalizedStatus, unposted: false };
    case "payment:open":
      conditions.push(`${tableAlias}.document_status = 'posted'`);
      conditions.push(`${tableAlias}.total_minor > (${allocatedExpr})`);
      return { normalizedStatus, unposted: false };
    case "payment:unpaid":
      conditions.push(`${tableAlias}.document_status = 'posted'`);
      conditions.push(`${tableAlias}.total_minor > (${allocatedExpr})`);
      conditions.push(`(${paymentsExpr}) = 0`);
      conditions.push(`${tableAlias}.due_date >= ?`);
      values.push(businessToday);
      return { normalizedStatus, unposted: false };
    case "payment:partially_paid":
      conditions.push(`${tableAlias}.document_status = 'posted'`);
      conditions.push(`(${paymentsExpr}) > 0`);
      conditions.push(`${tableAlias}.total_minor > (${allocatedExpr})`);
      conditions.push(`${tableAlias}.due_date >= ?`);
      values.push(businessToday);
      return { normalizedStatus, unposted: false };
    case "payment:overdue":
      conditions.push(`${tableAlias}.document_status = 'posted'`);
      conditions.push(`${tableAlias}.total_minor > (${allocatedExpr})`);
      conditions.push(`${tableAlias}.due_date < ?`);
      values.push(businessToday);
      return { normalizedStatus, unposted: false };
    default:
      return { normalizedStatus: "", unposted: false };
  }
}

/**
 * Resolve a client sort key through an explicit column whitelist so user query
 * parameters can never inject raw SQL identifiers.
 */
export function resolveSortSql(
  sortKey: string | undefined,
  dir: ListSortDir | undefined,
  columnMap: Record<string, string>,
  defaultOrderBy: string,
): string {
  const direction = dir === "asc" ? "ASC" : "DESC";
  if (sortKey && Object.hasOwn(columnMap, sortKey)) {
    const expr = columnMap[sortKey];
    return `${expr} ${direction}, ${defaultOrderBy}`;
  }
  return defaultOrderBy;
}

/**
 * Shared SQLite CTE aggregating posted receipt and credit-note settlements
 * per sales invoice in both document currency and base carrying amount.
 */
export const SALES_ALLOCATED_CTE = `
  receipt_alloc AS (
    SELECT ra.sales_invoice_id AS invoice_id,
      SUM(ra.amount_minor) AS foreign_minor,
      SUM(ra.base_carrying_amount_released) AS base_minor
    FROM receipt_allocations ra
    INNER JOIN receipts r ON r.id = ra.receipt_id AND r.document_status = 'posted'
    GROUP BY ra.sales_invoice_id
  ),
  credit_alloc AS (
    SELECT scna.sales_invoice_id AS invoice_id,
      SUM(scna.amount_minor) AS foreign_minor,
      SUM(CASE WHEN scn.source_invoice_id = scna.sales_invoice_id THEN scna.amount_minor ELSE 0 END) AS own_minor,
      SUM(scna.base_carrying_amount_released) AS base_minor
    FROM sales_credit_note_allocations scna
    INNER JOIN sales_credit_notes scn ON scn.id = scna.credit_note_id AND scn.document_status = 'posted'
    GROUP BY scna.sales_invoice_id
  )
`;

export const SALES_ALLOCATED_FOREIGN_EXPR = "COALESCE(ra.foreign_minor, 0) + COALESCE(ca.foreign_minor, 0)";
/** Receipts and credit from elsewhere; credit notes on the invoice itself lower the balance but pay nothing (`paymentStatusOf`). */
export const SALES_PAID_FOREIGN_EXPR = "COALESCE(ra.foreign_minor, 0) + COALESCE(ca.foreign_minor, 0) - COALESCE(ca.own_minor, 0)";
export const SALES_ALLOCATED_BASE_EXPR = "COALESCE(ra.base_minor, 0) + COALESCE(ca.base_minor, 0)";
