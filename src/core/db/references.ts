import type Database from "better-sqlite3";

/**
 * Whether any row still holds `value` in a column with one of these names, in
 * any table but `except`. Reads the tables from the database itself, so one
 * that is added later counts too. For one click on Delete, never for a list.
 */
export function isReferenced(sqlite: Database.Database, value: string, column: RegExp, except: string[]): boolean {
  const columns = sqlite.prepare(`
    SELECT m.name AS "table", p.name AS "column" FROM sqlite_master m JOIN pragma_table_info(m.name) p
    WHERE m.type = 'table' AND m.name NOT LIKE 'sqlite_%'
  `).all() as { table: string; column: string }[];
  return columns.some(({ table, column: name }) =>
    column.test(name) && !except.includes(table) && Boolean(sqlite.prepare(`SELECT 1 FROM "${table}" WHERE "${name}" = ? LIMIT 1`).get(value)));
}
