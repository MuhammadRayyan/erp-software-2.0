import "server-only";

import Database from "better-sqlite3";
import { migrateBusinessDatabase } from "@/core/db/business-migrations";

/**
 * Table, column and index layout of a business database, compared with a
 * freshly migrated one before an uploaded backup becomes a live business.
 * (Triggers and views are checked by `enforceReferenceSchemaObjects`.)
 */
type Column = { name: string; type: string; notnull: number; pk: number };
type Layout = { tables: Map<string, Map<string, Column>>; indexes: Map<string, string> };

let reference: Layout | undefined;

function readLayout(sqlite: Database.Database): Layout {
  const tables = new Map<string, Map<string, Column>>();
  const tableRows = sqlite
    .prepare(`SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite\\_%' ESCAPE '\\' ORDER BY name`)
    .all() as { name: string }[];
  for (const { name } of tableRows) {
    const columns = sqlite.prepare(`SELECT name, type, "notnull", pk FROM pragma_table_info(?)`).all(name) as Column[];
    tables.set(name, new Map(columns.map((column) => [column.name, column])));
  }
  const indexes = new Map(
    (sqlite
      .prepare(`SELECT name, tbl_name AS tableName FROM sqlite_master WHERE type = 'index' AND name NOT LIKE 'sqlite\\_%' ESCAPE '\\'`)
      .all() as { name: string; tableName: string }[]).map((row) => [row.name, row.tableName]),
  );
  return { tables, indexes };
}

function referenceLayout(): Layout {
  if (!reference) {
    const sqlite = new Database(":memory:");
    try {
      sqlite.pragma("foreign_keys = ON");
      migrateBusinessDatabase(sqlite, "reference business schema");
      reference = readLayout(sqlite);
    } finally {
      sqlite.close();
    }
  }
  return reference;
}

/** Differences from the application's business schema (empty when identical). */
export function findBusinessTableDrift(sqlite: Database.Database): string[] {
  const expected = referenceLayout();
  const actual = readLayout(sqlite);
  const issues: string[] = [];
  for (const [table, columns] of expected.tables) {
    const found = actual.tables.get(table);
    if (!found) {
      issues.push(`missing table ${table}`);
      continue;
    }
    for (const [name, column] of columns) {
      const other = found.get(name);
      if (!other) issues.push(`missing column ${table}.${name}`);
      else if (other.type.toUpperCase() !== column.type.toUpperCase() || other.notnull !== column.notnull || other.pk !== column.pk) {
        issues.push(`column ${table}.${name} differs`);
      }
    }
    for (const name of found.keys()) if (!columns.has(name)) issues.push(`unexpected column ${table}.${name}`);
  }
  for (const table of actual.tables.keys()) if (!expected.tables.has(table)) issues.push(`unexpected table ${table}`);
  for (const [name, table] of actual.indexes) {
    if (expected.indexes.get(name) !== table) issues.push(`unexpected index ${name}`);
  }
  for (const name of expected.indexes.keys()) if (!actual.indexes.has(name)) issues.push(`missing index ${name}`);
  return issues;
}
