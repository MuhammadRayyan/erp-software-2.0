import "server-only";

import type Database from "better-sqlite3";
import { MIGRATION_TABLE, createHistoryTable, runMigrations, type SqliteMigration } from "./migrations/runner";
import { BUSINESS_BASELINE_HISTORY, BUSINESS_BASELINE_SQL, BUSINESS_BASELINE_VERSION } from "./business-baseline.generated";

/**
 * Business database migrations.
 *
 * Versions 0–65 were squashed on 2026-12-09 into one baseline
 * (business-baseline.generated.ts, made by scripts/generate-business-baseline.ts):
 * a new database is created from it in one step. Those versions stay in the
 * registry by name so existing databases at v65 validate as before; a database
 * or backup older than the baseline cannot be upgraded by this release.
 *
 * To change the schema: append a migration below with the next version, then
 * regenerate the baseline (so new databases start at the latest version) and
 * run `npm run check:schema`.
 */
/** The last version folded into the squash; later migrations below are real steps. */
const SQUASHED_THROUGH = 65;

function olderThanBaseline(version: number) {
  return () => {
    throw new Error(
      `This business database is at schema version ${version - 1}, older than the v${SQUASHED_THROUGH} baseline this release starts from. ` +
        "Restore a backup made by a newer release.",
    );
  };
}

const CURRENCY_TRIGGER_TABLES = [
  ["posted_debit_note_currency_immutable", "debit_notes"],
  ["posted_receipt_currency_immutable", "receipts"],
  ["posted_supplier_payment_currency_immutable", "supplier_payments"],
] as const;

export const businessMigrations = [
  ...BUSINESS_BASELINE_HISTORY.filter(([version]) => version <= SQUASHED_THROUGH).map(([version, name]) => ({ version, name, up: olderThanBaseline(version) })),
  {
    version: 66,
    name: "restore_settlement_currency_triggers",
    // Databases that went through an earlier table rebuild lost these three
    // guards (production did); new databases already have them.
    up: (sqlite: Database.Database) => {
      for (const [name, table] of CURRENCY_TRIGGER_TABLES) {
        const exists = sqlite.prepare("SELECT 1 FROM sqlite_master WHERE type = 'trigger' AND name = ?").get(name);
        if (exists) continue;
        sqlite.exec(`CREATE TRIGGER ${name}
    BEFORE UPDATE OF currency_code, exchange_rate_to_base, exchange_rate_date, exchange_rate_source
    ON ${table} WHEN OLD.document_status = 'posted' AND (
      NEW.currency_code <> OLD.currency_code OR NEW.exchange_rate_to_base <> OLD.exchange_rate_to_base
      OR NEW.exchange_rate_date <> OLD.exchange_rate_date OR NEW.exchange_rate_source <> OLD.exchange_rate_source)
    BEGIN SELECT RAISE(ABORT, 'Posted document currency and exchange rate are immutable'); END`);
      }
    },
  },
  // New migrations go here.
] satisfies readonly SqliteMigration[];

function hasUserTables(sqlite: Database.Database) {
  return Boolean(sqlite.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' LIMIT 1").get());
}

/** An empty database file becomes the baseline schema with its seed rows and history. */
function createFromBaseline(sqlite: Database.Database, label: string) {
  if (hasUserTables(sqlite)) return;
  sqlite.pragma("foreign_keys = OFF");
  try {
    let created = false;
    sqlite.transaction(() => {
      // Another process may have created it since the check above; the
      // immediate transaction holds the write lock, so this check is final.
      if (hasUserTables(sqlite)) return;
      sqlite.exec(BUSINESS_BASELINE_SQL);
      createHistoryTable(sqlite);
      const insert = sqlite.prepare(`INSERT INTO "${MIGRATION_TABLE}" (version, name, applied_at) VALUES (?, ?, ?)`);
      const now = new Date().toISOString();
      for (const [version, name] of BUSINESS_BASELINE_HISTORY) insert.run(version, name, now);
      const violations = sqlite.pragma("foreign_key_check") as unknown[];
      if (violations.length > 0) throw new Error(`Baseline foreign_key_check found ${violations.length} violation(s).`);
      created = true;
    }).immediate();
    if (created) console.info(`[db:migrate] ${label}: created from the v${BUSINESS_BASELINE_VERSION} baseline.`);
  } finally {
    sqlite.pragma("foreign_keys = ON");
  }
}

export function migrateBusinessDatabase(sqlite: Database.Database, label = "business database") {
  sqlite.pragma("journal_mode = WAL");
  sqlite.pragma("foreign_keys = ON");
  createFromBaseline(sqlite, label);
  runMigrations(sqlite, {
    label,
    migrations: businessMigrations,
    legacyHistoryTable: "business_schema_migrations",
  });
}
