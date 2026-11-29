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

  const log = sqlite.prepare("SELECT entity_id, field, kept_value, dropped_value FROM data_migration_log WHERE migration_version = 44 ORDER BY id").all() as Record<string, string>[];
  assert.deepEqual(log.map((row) => `${row.entity_id}:${row.field}:${row.kept_value}<-${row.dropped_value}`), [
    "c-conflict:trn:100000000000011<-100000000000029",
    "c-conflict:billing_address:Structured 1<-Free text",
    "s-dubai:trn:100000000000037<-100000000000003",
    "s-dubai:registered_address:Dubai, United Arab Emirates<-Abu Dhabi, United Arab Emirates",
  ]);
  assert.deepEqual(sqlite.prepare("PRAGMA foreign_key_check").all(), []);

  // Re-running is a no-op.
  migrateBusinessDatabase(sqlite, "v44 test");
  assert.equal((sqlite.prepare("SELECT COUNT(*) AS n FROM data_migration_log WHERE migration_version = 44").get() as { n: number }).n, 4);
});

test("v45 turns free-text item units into unit references with UN/ECE codes", () => {
  const sqlite = new Database(":memory:");
  sqlite.pragma("foreign_keys = ON");
  runMigrations(sqlite, { label: "v44", migrations: businessMigrations.filter((m) => m.version <= 44) });
  const now = "2026-01-01T00:00:00.000Z";
  const account = (sqlite.prepare("SELECT id FROM accounts LIMIT 1").get() as { id: string }).id;
  const taxCode = (sqlite.prepare("SELECT id FROM tax_codes LIMIT 1").get() as { id: string }).id;
  sqlite.prepare(`INSERT INTO customers (id, name, created_at, updated_at) VALUES ('c1', 'Customer', ?, ?)`).run(now, now);
  sqlite.prepare(`INSERT INTO sales_invoices (id, invoice_number, customer_id, invoice_date, due_date, subtotal_minor, tax_minor, total_minor, created_by, created_at, updated_at, exchange_rate_date) VALUES ('x', 'INV-1', 'c1', '2026-01-01', '2026-01-01', 0, 0, 0, 'u', ?, ?, '2026-01-01')`).run(now, now);
  const item = sqlite.prepare(`INSERT INTO inventory_items (id, sku, name, unit_name, sales_account_id, inventory_asset_account_id, cost_of_sales_account_id, created_at, updated_at) VALUES (?, ?, ?, ?, '${account}', '${account}', '${account}', ?, ?)`);
  item.run("i-pcs", "A", "Widget", "pcs", now, now);
  item.run("i-units", "B", "Gadget", "Units", now, now);
  item.run("i-kgs", "C", "Flour", "Kgs", now, now);
  item.run("i-pallet", "D", "Pallet goods", "Pallets", now, now);
  sqlite.prepare(`INSERT INTO sales_invoice_lines (id, invoice_id, description, quantity_micros, unit_price_minor, sales_account_id, tax_code_id, item_id, net_amount_minor, tax_amount_minor, gross_amount_minor, position) VALUES ('l-item', 'x', 'w', 10000, 100, ?, ?, 'i-pcs', 100, 5, 105, 0), ('l-free', 'x', 'service', 10000, 100, ?, ?, NULL, 100, 5, 105, 1)`).run(account, taxCode, account, taxCode);

  migrateBusinessDatabase(sqlite, "v45 test");

  assert.ok(!columns(sqlite, "inventory_items").includes("unit_name"));
  assert.ok(!columns(sqlite, "sales_invoice_lines").includes("unit_of_measure"));
  const unitOf = (id: string) => sqlite.prepare("SELECT u.code, u.unece_code AS unece FROM inventory_items i JOIN units_of_measure u ON u.id = i.unit_id WHERE i.id = ?").get(id) as { code: string; unece: string | null };
  assert.deepEqual(unitOf("i-pcs"), { code: "pcs", unece: "H87" });
  assert.deepEqual(unitOf("i-units"), { code: "ea", unece: "C62" }, "generic spellings map to the C62 unit");
  assert.deepEqual(unitOf("i-kgs"), { code: "kg", unece: "KGM" });
  assert.deepEqual(unitOf("i-pallet"), { code: "pallets", unece: null }, "unknown spellings become a unit that needs a code");
  const defaultUnit = sqlite.prepare("SELECT code FROM units_of_measure WHERE is_default = 1").get() as { code: string };
  assert.equal(defaultUnit.code, "ea");
  const lineUnit = (id: string) => (sqlite.prepare("SELECT u.code FROM sales_invoice_lines l JOIN units_of_measure u ON u.id = l.unit_id WHERE l.id = ?").get(id) as { code: string }).code;
  assert.equal(lineUnit("l-item"), "pcs");
  assert.equal(lineUnit("l-free"), "ea");
  assert.deepEqual(sqlite.prepare("PRAGMA foreign_key_check(inventory_items)").all(), []);
});
