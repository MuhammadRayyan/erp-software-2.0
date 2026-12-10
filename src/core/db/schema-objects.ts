import "server-only";

import Database from "better-sqlite3";
import { migrateBusinessDatabase } from "./business-migrations";
import { migrateSystemDatabase } from "./system";

type SchemaObject = { type: "trigger" | "view"; name: string; sql: string | null };

let referenceObjects: Map<string, SchemaObject> | undefined;
let systemReferenceObjects: Map<string, SchemaObject> | undefined;

function listTriggersAndViews(sqlite: Database.Database) {
  return sqlite
    .prepare("SELECT type, name, sql FROM sqlite_master WHERE type IN ('trigger', 'view') ORDER BY name")
    .all() as SchemaObject[];
}

function normalizeSql(sql: string | null) {
  return (sql ?? "").replace(/\s+/g, " ").trim().toLowerCase();
}

/** Triggers and views produced by migrating a fresh business database. */
function getReferenceObjects() {
  if (!referenceObjects) {
    const reference = new Database(":memory:");
    try {
      reference.pragma("foreign_keys = ON");
      migrateBusinessDatabase(reference, "reference business schema");
      referenceObjects = new Map(listTriggersAndViews(reference).map((object) => [object.name, object]));
    } finally {
      reference.close();
    }
  }
  return referenceObjects;
}

/** Names of the triggers a freshly migrated business database has. */
export function referenceTriggerNames() {
  return [...getReferenceObjects().values()]
    .filter((object) => object.type === "trigger")
    .map((object) => object.name)
    .sort();
}

/** Triggers and views produced by migrating a fresh system database (e.g. audit_events append-only). */
function getSystemReferenceObjects() {
  if (!systemReferenceObjects) {
    const reference = new Database(":memory:");
    try {
      reference.pragma("foreign_keys = ON");
      migrateSystemDatabase(reference);
      systemReferenceObjects = new Map(listTriggersAndViews(reference).map((object) => [object.name, object]));
    } finally {
      reference.close();
    }
  }
  return systemReferenceObjects;
}

/**
 * Differences between a business database's triggers and views and those of a
 * freshly migrated one. A table rebuild that forgets to re-create its triggers
 * drops them silently (production lost three immutability triggers that way,
 * restored in v66), so the deep check and `db:verify-schema` report these.
 */
export function findSchemaObjectDrift(sqlite: Database.Database) {
  return compareSchemaObjects(sqlite, getReferenceObjects());
}

/**
 * The same comparison for the system database against a freshly migrated one:
 * a missing `audit_events_no_update` / `audit_events_no_delete` trigger would
 * let the audit trail be rewritten without anyone noticing.
 */
export function findSystemSchemaObjectDrift(sqlite: Database.Database) {
  return compareSchemaObjects(sqlite, getSystemReferenceObjects());
}

function compareSchemaObjects(sqlite: Database.Database, reference: Map<string, SchemaObject>) {
  const actual = new Map(listTriggersAndViews(sqlite).map((object) => [object.name, object]));
  const issues: string[] = [];
  for (const [name, expected] of reference) {
    const found = actual.get(name);
    if (!found) issues.push(`missing ${expected.type} ${name}`);
    else if (normalizeSql(found.sql) !== normalizeSql(expected.sql)) issues.push(`${expected.type} ${name} differs from the application schema`);
  }
  for (const [name, found] of actual) {
    if (!reference.has(name)) issues.push(`unexpected ${found.type} ${name}`);
  }
  return issues;
}

/**
 * An uploaded business database becomes a live tenant database, so it must not
 * carry its own triggers or views: those run inside the app's transactions and
 * could silently rewrite posted ledger rows or the activity log. Unknown
 * objects are rejected; known objects whose definition differs from the
 * migrated reference are replaced with the reference definition.
 */
export function enforceReferenceSchemaObjects(sqlite: Database.Database) {
  const reference = getReferenceObjects();
  const actual = listTriggersAndViews(sqlite);

  const unexpected = actual.filter((object) => reference.get(object.name)?.type !== object.type);
  if (unexpected.length > 0) {
    const names = unexpected.slice(0, 5).map((object) => `${object.type} ${object.name}`).join(", ");
    throw new Error(`Backup contains database objects that are not part of the application schema: ${names}.`);
  }

  const tampered = actual.filter((object) => normalizeSql(object.sql) !== normalizeSql(reference.get(object.name)!.sql));
  if (tampered.length === 0) return { replaced: 0 };

  sqlite.transaction(() => {
    for (const object of tampered) {
      const definition = reference.get(object.name)!;
      sqlite.exec(`DROP ${object.type.toUpperCase()} IF EXISTS "${object.name.replaceAll('"', '""')}"`);
      if (definition.sql) sqlite.exec(definition.sql);
    }
  })();
  return { replaced: tampered.length };
}
