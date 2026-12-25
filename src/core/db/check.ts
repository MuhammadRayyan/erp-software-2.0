import "server-only";

import { existsSync } from "node:fs";
import Database from "better-sqlite3";
import { businessMigrations } from "./business-migrations";
import { getBusinessPaths, SYSTEM_DB_PATH } from "./paths";
import { readMigrationState } from "./migrations/runner";
import { systemMigrations } from "./migrations/system";
import { reconcileBusinessDatabase } from "./reconciliation";
import { findSchemaObjectDrift, findSystemSchemaObjectDrift } from "./schema-objects";

type RegistryBusiness = {
  id: string;
  directory_key: string;
};

function checkForeignKeys(sqlite: Database.Database, label: string) {
  const violations = sqlite.pragma("foreign_key_check") as unknown[];
  if (violations.length > 0) {
    throw new Error(`${label} has ${violations.length} foreign-key violation(s).`);
  }
}

function discoverBusinessDatabases(registry: readonly RegistryBusiness[]) {
  const discovered = new Map<string, { id: string; database: string }>();
  for (const business of registry) {
    const database = getBusinessPaths(business.directory_key).database;
    if (!existsSync(database)) {
      throw new Error(`Registered business ${business.id} is missing ${database}.`);
    }
    discovered.set(business.directory_key, { id: business.id, database });
  }
  return discovered;
}

export function checkDatabases(options: { deep?: boolean } = { deep: true }) {
  if (!existsSync(SYSTEM_DB_PATH)) {
    throw new Error(`System database is missing at ${SYSTEM_DB_PATH}; run npm run db:migrate.`);
  }

  const systemSqlite = new Database(SYSTEM_DB_PATH, { readonly: true, fileMustExist: true });
  let registry: RegistryBusiness[] = [];
  let systemVersion = -1;
  try {
    const state = readMigrationState(systemSqlite, systemMigrations, "system database");
    if (!state.current) {
      throw new Error(
        `System database is at schema ${state.currentVersion}; expected ${state.latestVersion}.`,
      );
    }
    systemVersion = state.currentVersion;
    if (options.deep) {
      checkForeignKeys(systemSqlite, "system database");
      if (systemSqlite.pragma("integrity_check", { simple: true }) !== "ok") throw new Error("System integrity check failed.");
      const drift = findSystemSchemaObjectDrift(systemSqlite);
      if (drift.length > 0) {
        throw new Error(`system database: database triggers differ from the application schema (${drift.slice(0, 5).join("; ")}${drift.length > 5 ? `; and ${drift.length - 5} more` : ""}).`);
      }
    }
    // A closed business (damaged file, being restored) must not take the others down.
    registry = systemSqlite
      .prepare("SELECT id, directory_key FROM businesses WHERE (status IS NULL OR status != 'trash') AND maintenance_reason IS NULL ORDER BY id")
      .all() as RegistryBusiness[];
  } finally {
    systemSqlite.close();
  }

  const businesses = [] as { label: string; version: number }[];
  for (const [, business] of discoverBusinessDatabases(registry)) {
    const label = `business ${business.id}`;
    const sqlite = new Database(business.database, { readonly: true, fileMustExist: true });
    try {
      const state = readMigrationState(sqlite, businessMigrations, label);
      if (!state.current) {
        throw new Error(`${label} is at schema ${state.currentVersion}; expected ${state.latestVersion}.`);
      }
      if (options.deep) {
        checkForeignKeys(sqlite, label);
        if (sqlite.pragma("integrity_check", { simple: true }) !== "ok") throw new Error(`${label}: integrity check failed.`);
        const drift = findSchemaObjectDrift(sqlite);
        if (drift.length > 0) {
          throw new Error(`${label}: database triggers differ from the application schema (${drift.slice(0, 5).join("; ")}${drift.length > 5 ? `; and ${drift.length - 5} more` : ""}).`);
        }
        reconcileBusinessDatabase(sqlite);
      }
      businesses.push({ label, version: state.currentVersion });
    } finally {
      sqlite.close();
    }
  }

  return { systemVersion, businesses };
}
