import test from "node:test";
import assert from "node:assert/strict";
import Database from "better-sqlite3";

// The deep check compares the system database's triggers (audit_events
// append-only, super-admin deletion guard) with a freshly migrated one, as it
// already does for business databases. Runs on the isolated data directory.
const { getSystemSqlite, migrateSystemDatabase } = await import("../../src/core/db/system");
const { checkDatabases } = await import("../../src/core/db/check");
const { findSystemSchemaObjectDrift } = await import("../../src/core/db/schema-objects");

const system = getSystemSqlite();
const triggerSql = (name: string) =>
  (system.prepare("SELECT sql FROM sqlite_master WHERE type = 'trigger' AND name = ?").get(name) as { sql: string } | undefined)?.sql;

test("a freshly migrated system database has the expected triggers and no drift", () => {
  const fresh = new Database(":memory:");
  try {
    migrateSystemDatabase(fresh);
    const names = (fresh.prepare("SELECT name FROM sqlite_master WHERE type = 'trigger' ORDER BY name").all() as { name: string }[]).map((r) => r.name);
    assert.deepEqual(names, ["audit_events_no_delete", "audit_events_no_update", "prevent_superadmin_deletion"]);
    assert.deepEqual(findSystemSchemaObjectDrift(fresh), []);
  } finally {
    fresh.close();
  }
  assert.deepEqual(findSystemSchemaObjectDrift(system), []);
  assert.doesNotThrow(() => checkDatabases({ deep: true }));
});

test("deep check: a missing, changed or extra system trigger fails; the shallow check does not look", () => {
  const original = triggerSql("audit_events_no_delete")!;
  assert.ok(original);
  try {
    system.exec(`DROP TRIGGER "audit_events_no_delete"`);
    assert.deepEqual(findSystemSchemaObjectDrift(system), ["missing trigger audit_events_no_delete"]);
    assert.throws(() => checkDatabases({ deep: true }), /system database: database triggers differ from the application schema \(missing trigger audit_events_no_delete\)/);
    assert.doesNotThrow(() => checkDatabases({ deep: false }));

    // Same name, weakened body.
    system.exec(`CREATE TRIGGER "audit_events_no_delete" BEFORE DELETE ON "audit_events" WHEN 0 BEGIN SELECT RAISE(ABORT, 'x'); END;`);
    assert.throws(() => checkDatabases({ deep: true }), /trigger audit_events_no_delete differs from the application schema/);
    system.exec(`DROP TRIGGER "audit_events_no_delete"`);
    system.exec(original);
    assert.doesNotThrow(() => checkDatabases({ deep: true }));

    // A trigger the application does not know.
    system.exec(`CREATE TRIGGER "rogue_trigger" AFTER INSERT ON "audit_events" BEGIN SELECT 1; END;`);
    assert.throws(() => checkDatabases({ deep: true }), /unexpected trigger rogue_trigger/);
  } finally {
    system.exec(`DROP TRIGGER IF EXISTS "rogue_trigger"`);
    if (!triggerSql("audit_events_no_delete")) system.exec(original);
  }
  assert.deepEqual(findSystemSchemaObjectDrift(system), []);
});
