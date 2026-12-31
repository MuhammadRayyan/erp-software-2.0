import { isDraftNumber } from "@/lib/document-name";
import type Database from "better-sqlite3";
import { effectiveProjectId } from "@/modules/projects/project-validation";

/**
 * Small SQL building blocks shared by the document engines. Table and column
 * names always come from engine configuration constants, never from user
 * input; values are always bound parameters.
 */

type Sqlite = Database.Database;

/** A raw SQL expression for an UPDATE assignment, e.g. `COALESCE(issued_at, ?)`. */
export type SqlExpression = { sql: string; params: unknown[] };
export type ColumnValues = Record<string, unknown>;

function isExpression(value: unknown): value is SqlExpression {
  return typeof value === "object" && value !== null && "sql" in value && "params" in value;
}

export function insertRow(sqlite: Sqlite, table: string, values: ColumnValues) {
  const columns = Object.keys(values);
  sqlite
    .prepare(`INSERT INTO ${table} (${columns.join(", ")}) VALUES (${columns.map(() => "?").join(", ")})`)
    .run(...columns.map((column) => values[column]));
}

export function updateRow(sqlite: Sqlite, table: string, id: string, values: ColumnValues) {
  const assignments: string[] = [];
  const params: unknown[] = [];
  for (const [column, value] of Object.entries(values)) {
    if (isExpression(value)) {
      assignments.push(`${column} = ${value.sql}`);
      params.push(...value.params);
    } else {
      assignments.push(`${column} = ?`);
      params.push(value);
    }
  }
  sqlite.prepare(`UPDATE ${table} SET ${assignments.join(", ")} WHERE id = ?`).run(...params, id);
}

/** Inserts document lines with one prepared statement; `columns` maps each column to its value. */
export function insertLineRows<Line>(
  sqlite: Sqlite,
  table: string,
  lines: readonly Line[],
  columns: Record<string, (line: Line) => unknown>,
) {
  if (lines.length === 0) return;
  const names = Object.keys(columns);
  const statement = sqlite.prepare(`INSERT INTO ${table} (${names.join(", ")}) VALUES (${names.map(() => "?").join(", ")})`);
  for (const line of lines) statement.run(...names.map((name) => columns[name](line)));
}

export type DocumentListFilters = { partyId?: string; from?: string; to?: string; onlyLatest?: boolean };

/** WHERE clause for the standard document list filters (party, date range, latest revision). */
export function buildDocumentListWhere(
  alias: string,
  filters: DocumentListFilters | undefined,
  columns: { party: string; date: string },
) {
  const where: string[] = [];
  const params: string[] = [];
  if (filters?.onlyLatest) where.push(`${alias}.is_latest_revision = 1`);
  if (filters?.partyId) {
    where.push(`${alias}.${columns.party} = ?`);
    params.push(filters.partyId);
  }
  if (filters?.from) {
    where.push(`${alias}.${columns.date} >= ?`);
    params.push(filters.from);
  }
  if (filters?.to) {
    where.push(`${alias}.${columns.date} <= ?`);
    params.push(filters.to);
  }
  return { whereClause: where.length ? `WHERE ${where.join(" AND ")}` : "", params };
}

/** Adds `projectIds` / `projectNames` from a `project_ids` GROUP_CONCAT column. */
export function withProjectNames<Row extends { project_ids: string | null }>(sqlite: Sqlite, rows: Row[]) {
  const projects = sqlite.prepare("SELECT id, name FROM projects").all() as { id: string; name: string }[];
  const projectById = new Map(projects.map((project) => [project.id, project.name]));
  return rows.map((row) => {
    const projectIds = row.project_ids?.split(",").filter(Boolean) ?? [];
    return { ...row, projectIds, projectNames: projectIds.map((id) => projectById.get(id) ?? id) };
  });
}

type NamedRef = { id: string; name: string };
type TaxRef = { id: string; name: string; rate_basis_points: number };
type ProjectRef = { id: string; code: string; name: string };
type ItemRef = { id: string; sku: string | null; name: string; unit_name: string; itemType: string };

/** Reference data used to decorate priced document lines for display. */
export function loadLineLookups(sqlite: Sqlite) {
  const accounts = sqlite.prepare("SELECT id, name FROM accounts").all() as NamedRef[];
  const taxes = sqlite.prepare("SELECT id, name, rate_basis_points FROM tax_codes").all() as TaxRef[];
  return {
    accountById: new Map(accounts.map((row) => [row.id, row])),
    taxById: new Map(taxes.map((row) => [row.id, row])),
    projectById: new Map((sqlite.prepare("SELECT id, code, name FROM projects").all() as ProjectRef[]).map((project) => [project.id, project])),
    itemById: new Map((sqlite.prepare("SELECT id, sku, name, (SELECT u.code FROM units_of_measure u WHERE u.id = inventory_items.unit_id) AS unit_name, item_type AS itemType FROM inventory_items").all() as ItemRef[]).map((item) => [item.id, item])),
  };
}
export type LineLookups = ReturnType<typeof loadLineLookups>;

type PricedLine = { id: string; itemId: string | null; taxCodeId: string; projectId: string | null };

/**
 * Decorates a priced line with its item, ledger account, tax code, effective
 * project and custom field values. `extra` fields sit between the item and
 * the account, matching the historical object shape.
 */
export function decoratePricedLine<Line extends PricedLine, AccountKey extends string = never, Extra extends object = object>(
  line: Line,
  lookups: LineLookups,
  options: {
    headerProjectId: string | null;
    customFields: Map<string, Record<string, string>>;
    /** Omitted for quotes and orders, whose lines carry no ledger account. */
    accountKey?: AccountKey;
    accountId?: string | null;
    extra?: Extra;
  },
) {
  const projectId = effectiveProjectId(line.projectId, options.headerProjectId);
  return {
    ...line,
    item: line.itemId ? lookups.itemById.get(line.itemId) ?? null : null,
    ...options.extra,
    ...(options.accountKey ? { [options.accountKey]: options.accountId ? lookups.accountById.get(options.accountId) ?? null : null } : {}),
    taxCode: lookups.taxById.get(line.taxCodeId) ?? null,
    project: projectId ? lookups.projectById.get(projectId) ?? null : null,
    customFields: options.customFields.get(line.id) ?? {},
  } as Line & { item: ItemRef | null } & Extra & { [K in AccountKey]: NamedRef | null } & {
    taxCode: TaxRef | null;
    project: ProjectRef | null;
    customFields: Record<string, string>;
  };
}

/**
 * A new link to a quote (from an order or an invoice): the party's own
 * quote, its current revision, not cancelled or rejected. Returns its status.
 */
export function assertQuoteLinkable(
  sqlite: Database.Database,
  quote: { table: "sales_quotes" | "purchase_quotes"; id: string; partyColumn: "customer_id" | "supplier_id"; partyId: string },
) {
  const row = sqlite
    .prepare(`SELECT quote_number, document_status, ${quote.partyColumn} AS party_id, is_latest_revision FROM ${quote.table} WHERE id = ?`)
    .get(quote.id) as { quote_number: string; document_status: string; party_id: string; is_latest_revision: number | null } | undefined;
  if (!row) throw new Error("Quote not found.");
  if (row.party_id !== quote.partyId) throw new Error(`Quote ${row.quote_number} is for another ${quote.partyColumn === "customer_id" ? "customer" : "supplier"}.`);
  if (row.document_status === "draft" && row.is_latest_revision !== null && !Number(row.is_latest_revision)) throw new Error(`Quote ${row.quote_number} is a draft. Issue it first.`);
  if (row.document_status === "superseded" || (row.is_latest_revision !== null && Number(row.is_latest_revision) !== 1)) {
    throw new Error(`Quote ${row.quote_number} has been replaced by a newer revision.`);
  }
  if (row.document_status === "cancelled" || row.document_status === "rejected") throw new Error(`Quote ${row.quote_number} is ${row.document_status === "rejected" ? "declined" : "cancelled"}.`);
  return row.document_status;
}

/**
 * A quote or order that counts (SQL): not cancelled, not replaced, and not a
 * draft revision that waits beside the one in force. `row`: its table or alias.
 */
export const inForceSql = (row: string, statusColumn: string) => `(COALESCE(${row}.is_latest_revision, 1) = 1 AND ${row}.${statusColumn} NOT IN ('cancelled', 'superseded'))`;

/** Every revision of the quote bound to `parameter`. */
export const quoteFamilySql = (table: string, parameter = "?") => `SELECT id FROM ${table} WHERE COALESCE(root_quote_id, id) = (SELECT COALESCE(root_quote_id, id) FROM ${table} WHERE id = ${parameter})`;

/** A table whose rows point at a document: "<label> <number>" names the first one. */
export type DocumentReference = { table: string; column: string; numberColumn: string; label: string };

/** The first row of these tables pointing at a document, e.g. "invoice INV-0004", or null. */
export function firstReference(sqlite: Database.Database, documentId: string, references: readonly DocumentReference[]): string | null {
  for (const reference of references) {
    const row = sqlite.prepare(`SELECT ${reference.numberColumn} AS number FROM ${reference.table} WHERE ${reference.column} = ? LIMIT 1`).get(documentId) as { number: string } | undefined;
    if (row) return `${reference.label} ${row.number}`;
  }
  return null;
}

/** True when the text starts with one of the business's draft prefixes (e.g. "DRAFT-SQ-"). */
function isDraftReference(sqlite: Sqlite, reference: string): boolean {
  const settings = sqlite.prepare("SELECT * FROM business_accounting_settings LIMIT 1").get() as Record<string, unknown> | undefined;
  const text = reference.trim().toUpperCase();
  return isDraftNumber(text) || Object.entries(settings ?? {}).some(
    ([column, prefix]) => column.endsWith("_draft_prefix") && typeof prefix === "string" && prefix.trim() !== "" && text.startsWith(prefix.trim().toUpperCase()),
  );
}

/**
 * Finds a quote or order from a typed reference: its number, the draft
 * reference it was issued from, or a code inside the text ("Ref SQ-0007
 * please"). A draft reference is never read as the number inside it
 * ("SQ-0003" in "DRAFT-SQ-0003"). With `rootColumn`, a number from a
 * revision family (SO-0003, SO-0003-R1, …) resolves to the family's current
 * revision. `excludeStatuses` skips, e.g., drafts and cancelled documents.
 */
export function findDocumentByReference(
  sqlite: Sqlite,
  reference: string | null | undefined,
  target: {
    table: string;
    numberColumn: string;
    partyColumn: string;
    partyId?: string | null;
    excludeStatuses?: { column: string; values: string[] };
    rootColumn?: string;
  },
): string | null {
  const trimmed = (reference ?? "").trim();
  if (!trimmed) return null;
  const excluded = target.excludeStatuses?.values ?? [];
  const exclude = excluded.length ? `AND ${target.excludeStatuses!.column} NOT IN (${excluded.map(() => "?").join(", ")})` : "";
  const party = target.partyId ?? null;
  let find: (code: string) => string | null;
  if (target.rootColumn) {
    const root = target.rootColumn;
    const match = sqlite.prepare(
      `SELECT COALESCE(${root}, id) AS root FROM ${target.table} WHERE (${target.numberColumn} = ? OR draft_number = ?) AND (? IS NULL OR ${target.partyColumn} = ?) LIMIT 1`,
    );
    const current = sqlite.prepare(
      `SELECT id FROM ${target.table} WHERE (${root} = ? OR id = ?) ${exclude} ORDER BY COALESCE(is_latest_revision, 1) DESC, COALESCE(revision_number, 0) DESC LIMIT 1`,
    );
    find = (code) => {
      const family = match.get(code, code, party, party) as { root: string } | undefined;
      return family ? ((current.get(family.root, family.root, ...excluded) as { id: string } | undefined)?.id ?? null) : null;
    };
  } else {
    const lookup = sqlite.prepare(
      `SELECT id FROM ${target.table} WHERE (${target.numberColumn} = ? OR draft_number = ?) ${exclude} AND (? IS NULL OR ${target.partyColumn} = ?) LIMIT 1`,
    );
    find = (code) => (lookup.get(code, code, ...excluded, party, party) as { id: string } | undefined)?.id ?? null;
  }
  const direct = find(trimmed);
  if (direct || isDraftReference(sqlite, trimmed)) return direct;
  for (const code of trimmed.match(/\b[A-Za-z]{1,5}-\d+\b/g) ?? []) {
    const found = find(code);
    if (found) return found;
  }
  return null;
}

/** Statuses a typed reference never links to: unfinished, replaced or dead documents. */
export const UNLINKABLE_ORDER_STATUSES = ["draft", "pending_approval", "cancelled", "superseded"];
export const UNLINKABLE_QUOTE_STATUSES = ["draft", "pending_approval", "cancelled", "superseded", "rejected"];
