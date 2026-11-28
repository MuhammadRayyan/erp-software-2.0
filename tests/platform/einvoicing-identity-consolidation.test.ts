import assert from "node:assert/strict";
import { test } from "node:test";
import Database from "better-sqlite3";

const { businessMigrations, migrateBusinessDatabase } = await import("../../src/core/db/business-migrations");
const { runMigrations } = await import("../../src/core/db/migrations/runner");

/** A business database at v43 holding the duplicated identity columns v44 removes. */
function legacyDatabase() {
  const sqlite = new Database(":memory:");
  sqlite.pragma("foreign_keys = ON");
  runMigrations(sqlite, { label: "v43", migrations: businessMigrations.filter((m) => m.version <= 43) });
  const now = "2026-01-01T00:00:00.000Z";
  sqlite.pragma("foreign_keys = OFF");
  const customer = sqlite.prepare(`INSERT INTO customers (id, name, tax_reference, trn, billing_address, address_line_1, country_subdivision, country_code, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
  customer.run("c-mirror", "Mirror LLC", "100000000000003", "100000000000003", "", "", "DXB", "AE", now, now);
  customer.run("c-billing", "Billing LLC", "100 1111 2222 3303", null, "Office 12, Gold Tower\nJLT\nDubai", "", "", "", now, now);
  customer.run("c-conflict", "Conflict LLC", "100000000000011", "100000000000029", "Free text", "Structured 1", "", "", now, now);
  customer.run("c-foreign", "Acme Inc", "US-12", null, "1 Market St", "", "", "US", now, now);
  const supplier = sqlite.prepare(`INSERT INTO suppliers (id, name, tax_reference, trn, address, registered_address, country_code, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`);
  supplier.run("s-dubai", "Atlas", "100000000000037", "100000000000003", "Dubai, United Arab Emirates", "Abu Dhabi, United Arab Emirates", "AE", now, now);
  supplier.run("s-street", "Street Co", null, "100000000000045", "Warehouse 4, Al Quoz\nDubai", null, null, now, now);
  sqlite.prepare(`INSERT OR REPLACE INTO business_profile (id, legal_name, tax_id, state_or_emirate, company_registration_number, country, country_code, date_format, time_format, financial_year_start_month, created_at, updated_at) VALUES ('default', 'Seller LLC', '100222333444003', 'Abu Dhabi', NULL, 'United Arab Emirates', 'AE', 'DD/MM/YYYY', '12h', 1, ?, ?)`).run(now, now);
  sqlite.prepare(`DELETE FROM business_tax_settings`).run();
  sqlite.prepare(`INSERT OR REPLACE INTO business_einvoice_settings (id, enabled, legal_registration_identifier, country_code, asp_environment, specification_version, created_at, updated_at) VALUES ('default', 0, 'TL-777', 'AE', 'disabled', '1.0.4', ?, ?)`).run(now, now);
  sqlite.pragma("foreign_keys = ON");
  return sqlite;
}

const columns = (sqlite: Database.Database, table: string) =>
  (sqlite.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[]).map((c) => c.name);

test("v44 consolidates party and business identity into single columns without losing data", () => {
  const sqlite = legacyDatabase();
  migrateBusinessDatabase(sqlite, "v44 test");

  for (const [table, dropped] of [
    ["customers", ["tax_reference", "billing_address"]],
    ["suppliers", ["tax_reference", "address", "registered_address"]],
    ["business_profile", ["tax_id"]],
    ["business_einvoice_settings", ["legal_name", "legal_registration_identifier", "address_line_1", "city", "country_subdivision", "country_code", "participant_identifier"]],
  ] as const) {
    for (const column of dropped) assert.ok(!columns(sqlite, table).includes(column), `${table}.${column} should be dropped`);
  }

  const customer = (id: string) => sqlite.prepare("SELECT * FROM customers WHERE id = ?").get(id) as Record<string, string | null>;
  assert.equal(customer("c-mirror").trn, "100000000000003");
  assert.equal(customer("c-mirror").country_subdivision, "dubai", "PINT code DXB becomes the slug");

  const billing = customer("c-billing");
  assert.equal(billing.trn, "100111122223303", "spaces stripped from a UAE TRN");
  assert.equal(billing.address_line_1, "Office 12, Gold Tower");
  assert.equal(billing.address_line_2, "JLT, Dubai");
  assert.equal(billing.country_subdivision, "dubai");
  assert.equal(billing.country_code, "AE");

  assert.equal(customer("c-conflict").trn, "100000000000011", "the form-visible tax_reference wins");
  assert.equal(customer("c-conflict").address_line_1, "Structured 1");
  assert.equal(customer("c-foreign").trn, "US-12");
  assert.equal(customer("c-foreign").address_line_1, "1 Market St");
  assert.equal(customer("c-foreign").country_code, "US");

  const supplier = (id: string) => sqlite.prepare("SELECT * FROM suppliers WHERE id = ?").get(id) as Record<string, string | null>;
  assert.equal(supplier("s-dubai").trn, "100000000000037");
  assert.equal(supplier("s-dubai").address_line_1, null);
  assert.equal(supplier("s-dubai").city, "Dubai");
  assert.equal(supplier("s-dubai").country_subdivision, "dubai");
  assert.equal(supplier("s-street").address_line_1, "Warehouse 4, Al Quoz");
  assert.equal(supplier("s-street").address_line_2, "Dubai");

  assert.equal((sqlite.prepare("SELECT trn FROM business_tax_settings").get() as { trn: string }).trn, "100222333444003");
  const profile = sqlite.prepare("SELECT state_or_emirate, company_registration_number FROM business_profile").get() as Record<string, string>;
  assert.equal(profile.state_or_emirate, "abu_dhabi");
  assert.equal(profile.company_registration_number, "TL-777", "registration id moved from e-invoice settings");
  assert.equal((sqlite.prepare("SELECT submission_mode FROM business_einvoice_settings").get() as { submission_mode: string }).submission_mode, "manual");

  const log = sqlite.prepare("SELECT entity_id, field, kept_value, dropped_value FROM data_migration_log ORDER BY id").all() as Record<string, string>[];
  assert.deepEqual(log.map((row) => `${row.entity_id}:${row.field}:${row.kept_value}<-${row.dropped_value}`), [
    "c-conflict:trn:100000000000011<-100000000000029",
    "c-conflict:billing_address:Structured 1<-Free text",
    "s-dubai:trn:100000000000037<-100000000000003",
    "s-dubai:registered_address:Dubai, United Arab Emirates<-Abu Dhabi, United Arab Emirates",
  ]);
  assert.deepEqual(sqlite.prepare("PRAGMA foreign_key_check").all(), []);

  // Re-running is a no-op.
  migrateBusinessDatabase(sqlite, "v44 test");
  assert.equal((sqlite.prepare("SELECT COUNT(*) AS n FROM data_migration_log").get() as { n: number }).n, 4);
});
