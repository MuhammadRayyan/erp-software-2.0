import type Database from "better-sqlite3";

/** Switched off without a leaving date, as an import or an earlier version left people. */
export const switchOff = (sqlite: Database.Database, ids: readonly string[]) => sqlite.prepare("UPDATE employees SET is_active = 0 WHERE id IN (SELECT value FROM json_each(?))").run(JSON.stringify(ids));
