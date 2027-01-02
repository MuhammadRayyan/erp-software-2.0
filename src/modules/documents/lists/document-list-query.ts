import "server-only";

import type Database from "better-sqlite3";
import { validIsoDate } from "@/core/dates";
import { getBusinessDb } from "@/core/db/business";
import { assertMutationPermission } from "@/core/permissions/mutation-permissions";
import type { ModuleKey, PermissionScope } from "@/core/permissions/module-access";
import { hasActionPermission } from "@/core/permissions/permissions";
import { DOCUMENT_LIST_FILTERS, type DocumentListQuery } from "@/lib/list-query-params";
import type { CustomFieldEntityType } from "@/modules/custom-fields/custom-field-input";
import type { CustomFieldColumn } from "@/modules/custom-fields/custom-field-display";
import { customFieldValuesForEntitiesInDb, listedCustomFields } from "@/modules/custom-fields/custom-field-service";
import { amountSearch, buildLikePattern, resolvePage, versionSearch, resolveSortSql } from "@/modules/shared/list-query-helpers";

/**
 * One page of a document list, filtered, sorted, totalled and paged by the
 * database. A {@link DocumentListSource} says where a list's rows are; the
 * SQL in it is constant, and everything a person sends is a bound parameter
 * or looked up in the source's own keys.
 */

type Sqlite = Database.Database;
type FilterKey = (typeof DOCUMENT_LIST_FILTERS)[number];

/** Whether the person may view (for the CSV: export) what belongs to a module. */
type May = (module: ModuleKey) => boolean;

export type DocumentListSource<Row extends { id: string }> = {
  /** Whose view right opens the list (and export right its CSV). */
  scope: PermissionScope;
  /** The rows, as `d`: a table or a subquery. A function where the person sees only what their own modules (`may`) allow. */
  table: string | ((may: May, userId: string) => string);
  joins?: string;
  /** Figures worked out in code, joined as tables of a WITH clause. */
  lookup?: (sqlite: Sqlite, may: May) => { sql: string; params: unknown[] };
  /** Row field → SQL. */
  columns: Record<string, string>;
  /** Turns a database row into the table's row. */
  toRow?: (row: Record<string, unknown>) => Row;
  /** Adds what is worked out for the rows of the page only (not for the CSV), all at once. */
  complete?: (sqlite: Sqlite, rows: Record<string, unknown>[]) => Record<string, unknown>[];
  /** What the search box matches, joined with spaces. */
  search: readonly string[];
  /** Amounts the search box finds by a typed figure. */
  searchAmounts?: readonly string[];
  /** Has versions ("SQ-0004-R1"): its number column. */
  versions?: string;
  /** URL filter → SQL condition with one parameter. */
  filters: Partial<Record<FilterKey, string>>;
  /** Left out unless a status is asked for. */
  hidden?: string;
  /** Column id → SQL. */
  sort: Record<string, string>;
  orderBy: string;
  currency?: { code: string; minorUnit: string };
  /** Totals bar: amounts per currency over the rows matching `counted`, and counts of matching rows. */
  totals?: { counted: (status: string) => string; amounts?: Record<string, string>; counts?: Record<string, string> };
  /** Toolbar choices (`value`, `label`): only what the list's documents use. */
  options: Record<string, string>;
  customFieldEntity?: CustomFieldEntityType;
};

type ListOption = { value: string; label: string };
export type DocumentListCurrency = { currencyCode: string; currencyMinorUnit: number; amounts: Record<string, number> };
export type DocumentListPage<Row> = {
  rows: (Row & { customValues?: Record<string, string> })[];
  /** Rows matching the filters, over all pages. */
  total: number;
  page: number;
  pageSize: number;
  totalPages: number;
  /** Rows without any filter. */
  unfilteredTotal: number;
  currencies: DocumentListCurrency[];
  counts: Record<string, number>;
  options: Record<string, ListOption[]>;
  customFields: CustomFieldColumn[];
};

const as = (columns: Record<string, string>) => Object.entries(columns).map(([name, sql]) => `${sql} AS "${name}"`).join(", ");

function whereOf(source: DocumentListSource<never>, query: DocumentListQuery) {
  const conditions: string[] = [];
  const params: unknown[] = [];
  for (const key of DOCUMENT_LIST_FILTERS) {
    const value = key === "from" || key === "to" ? validIsoDate(query[key]) : query[key];
    const sql = source.filters[key];
    if (!value || !sql) continue;
    conditions.push(sql);
    params.push(value);
  }
  if (source.hidden && !query.status) conditions.push(source.hidden);
  const pattern = buildLikePattern(query.q);
  if (pattern) {
    const more = [
      source.searchAmounts && source.currency ? amountSearch(query.q, source.searchAmounts, source.currency.minorUnit) : null,
      source.versions ? versionSearch(query.q, source.versions) : null,
    ].filter((entry) => entry !== null);
    conditions.push(`(${[`lower(CONCAT_WS(' ', ${source.search.join(", ")})) LIKE ? ESCAPE '\\'`, ...more.map((entry) => entry.sql)].join(" OR ")})`);
    params.push(pattern, ...more.flatMap((entry) => entry.values as unknown[]));
  }
  return { where: conditions.length ? `WHERE ${conditions.join(" AND ")}` : "", params };
}

/** `all`: every matching row in the list's order, on one page (CSV and "Select all"). */
export function queryDocumentList<Row extends { id: string }>(
  source: DocumentListSource<Row>,
  businessId: string,
  userId: string,
  query: DocumentListQuery = {},
  options: { all?: boolean } = {},
): DocumentListPage<Row> {
  const action = options.all ? "export" : "view";
  assertMutationPermission(businessId, userId, source.scope, action);
  const { sqlite } = getBusinessDb(businessId, userId);
  const may: May = (module) => hasActionPermission(businessId, userId, module, action);
  const lookup = source.lookup?.(sqlite, may) ?? { sql: "", params: [] };
  const table = typeof source.table === "string" ? source.table : source.table(may, userId);
  const from = `FROM ${table} d ${source.joins ?? ""}`;
  const { where, params } = whereOf(source as DocumentListSource<never>, query);

  const { counted, amounts = {}, counts = {} } = source.totals ?? { counted: () => "1" };
  const countedSql = counted(query.status ?? "");
  const groups = sqlite.prepare(`${lookup.sql}
    SELECT ${source.currency?.code ?? "''"} AS code, ${source.currency?.minorUnit ?? "2"} AS minorUnit, COUNT(*) AS n,
      COALESCE(SUM(${countedSql}), 0) AS counted
      ${Object.entries(amounts).map(([name, sql]) => `, COALESCE(SUM(CASE WHEN ${countedSql} THEN ${sql} ELSE 0 END), 0) AS "a:${name}"`).join("")}
      ${Object.entries(counts).map(([name, sql]) => `, COALESCE(SUM(${sql}), 0) AS "c:${name}"`).join("")}
    ${from} ${where} GROUP BY 1, 2 ORDER BY 1`).all(...lookup.params, ...params) as (Record<string, number> & { code: string })[];
  const total = groups.reduce((sum, group) => sum + group.n, 0);
  const { offset, ...info } = resolvePage(total, query);

  const read = sqlite.prepare(`${lookup.sql} SELECT ${as(source.columns)} ${from} ${where}
    ORDER BY ${resolveSortSql(query.sort, query.dir, source.sort, source.orderBy)} ${options.all ? "" : "LIMIT ? OFFSET ?"}`)
    .all(...lookup.params, ...params, ...(options.all ? [] : [info.pageSize, offset])) as Record<string, unknown>[];
  const raw = source.complete && !options.all ? source.complete(sqlite, read) : read;
  const rows = source.toRow ? raw.map(source.toRow) : (raw as unknown as Row[]);

  // The list of one employee counts theirs alone.
  const unfilteredTotal = () => {
    const own = query.employeeId ? source.filters.employeeId : undefined;
    return (sqlite.prepare(`SELECT COUNT(*) AS n FROM ${table} d ${own ? `${source.joins ?? ""} WHERE ${own}` : ""}`).get(...(own ? [query.employeeId] : [])) as { n: number }).n;
  };

  const customFields = source.customFieldEntity ? listedCustomFields(businessId, userId, source.customFieldEntity) : [];
  const customValues = customFields.length && !options.all
    ? customFieldValuesForEntitiesInDb(sqlite, source.customFieldEntity!, rows.map((row) => row.id))
    : null;

  return {
    rows: customValues ? rows.map((row) => ({ ...row, customValues: customValues.get(row.id) })) : rows,
    ...info,
    unfilteredTotal: where ? unfilteredTotal() : total,
    currencies: groups
      .filter((group) => group.counted > 0)
      .map((group) => ({
        currencyCode: group.code,
        currencyMinorUnit: group.minorUnit,
        amounts: Object.fromEntries(Object.keys(amounts).map((name) => [name, group[`a:${name}`]])),
      })),
    counts: Object.fromEntries(Object.keys(counts).map((name) => [name, groups.reduce((sum, group) => sum + group[`c:${name}`], 0)])),
    options: options.all
      ? {}
      : Object.fromEntries(Object.entries(source.options).map(([name, sql]) => [name, sqlite.prepare(`${lookup.sql} ${sql}`).all(...lookup.params) as ListOption[]])),
    customFields,
  };
}
