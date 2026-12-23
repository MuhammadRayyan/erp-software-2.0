import { statSync } from "node:fs";
import Database from "better-sqlite3";

/** Why a business is closed to everyone (`businesses.maintenance_reason`): its database file is damaged or missing. */
export const DAMAGED = "This business's data file is damaged. Your platform administrator can restore it from a backup.";

export function isDamagedDatabaseError(error: unknown): boolean {
  const code = String((error as { code?: unknown } | null)?.code ?? "");
  return code.startsWith("SQLITE_CORRUPT") || code.startsWith("SQLITE_NOTADB");
}

/**
 * Whether a business database file is missing, empty, or physically damaged.
 * An index that no longer matches its table is rebuilt from the table: no
 * data is lost, so the business stays open.
 */
export function isDamagedDatabase(file: string): boolean {
  // SQLite takes an empty file for a new database.
  if (!statSync(file, { throwIfNoEntry: false })?.size) return true;
  let sqlite: Database.Database | null = null;
  try {
    sqlite = new Database(file, { fileMustExist: true, timeout: 5000 });
    if (!sqlite.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'schema_migrations'").get()) return true;
    const intact = () => sqlite!.pragma("integrity_check(1)", { simple: true }) === "ok";
    if (intact()) return false;
    sqlite.exec("REINDEX");
    return !intact();
  } catch (error) {
    if (isDamagedDatabaseError(error)) return true;
    throw error;
  } finally {
    sqlite?.close();
  }
}
