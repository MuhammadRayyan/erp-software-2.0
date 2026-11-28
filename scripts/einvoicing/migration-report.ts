// Phase 0 exit check: migrates a COPY of a business database and prints a
// before/after report of party, business and item identity fields, plus every
// value the migrations discarded (data_migration_log). The source is untouched.
//
//   npx tsx --import ./scripts/server-only-node.mjs scripts/einvoicing/migration-report.ts <business.sqlite>

import Database from "better-sqlite3";
import { copyFileSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { migrateBusinessDatabase } from "../../src/core/db/business-migrations";

const source = process.argv[2];
if (!source) { console.error("Usage: migration-report.ts <business.sqlite>"); process.exit(1); }
const work = mkdtempSync(path.join(tmpdir(), "einv-report-"));
const copy = path.join(work, "copy.sqlite");
const original = new Database(source, { readonly: true, fileMustExist: true });
await original.backup(copy);
original.close();

const columns = (db: Database.Database, table: string) => (db.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[]).map((c) => c.name);
const pick = (db: Database.Database, table: string, wanted: string[]) => {
  const have = columns(db, table);
  const cols = wanted.filter((c) => have.includes(c));
  return db.prepare(`SELECT ${cols.join(", ")} FROM ${table} ORDER BY id`).all() as Record<string, unknown>[];
};
const PARTY = ["id", "name", "legal_name", "trn", "tax_reference", "billing_address", "address", "registered_address", "address_line_1", "address_line_2", "city", "country_subdivision", "country_code"];

const db = new Database(copy);
const before = {
  version: (db.prepare("SELECT MAX(version) AS v FROM schema_migrations").get() as { v: number }).v,
  customers: pick(db, "customers", PARTY),
  suppliers: pick(db, "suppliers", PARTY),
  items: pick(db, "inventory_items", ["id", "name", "unit_name", "unit_id"]),
};
migrateBusinessDatabase(db, "report copy");
const after = {
  version: (db.prepare("SELECT MAX(version) AS v FROM schema_migrations").get() as { v: number }).v,
  customers: pick(db, "customers", PARTY),
  suppliers: pick(db, "suppliers", PARTY),
  items: db.prepare("SELECT i.id, i.name, u.code AS unit, u.unece_code FROM inventory_items i LEFT JOIN units_of_measure u ON u.id = i.unit_id ORDER BY i.id").all() as Record<string, unknown>[],
};
const log = db.prepare("SELECT entity_type, entity_id, field, kept_value, dropped_value, note FROM data_migration_log ORDER BY id").all();
const integrity = db.pragma("integrity_check", { simple: true });
const fkViolations = (db.prepare("PRAGMA foreign_key_check").all() as unknown[]).length;
db.close();
rmSync(work, { recursive: true, force: true });

const show = (title: string, rows: Record<string, unknown>[]) => {
  console.log(`\n## ${title} (${rows.length})`);
  for (const row of rows) console.log(" ", JSON.stringify(Object.fromEntries(Object.entries(row).filter(([, v]) => v !== null && v !== ""))));
};
console.log(`# Migration report for ${path.basename(path.dirname(source))}/${path.basename(source)}`);
console.log(`schema ${before.version} -> ${after.version}; integrity ${integrity}; foreign key violations ${fkViolations}`);
console.log(`customers ${before.customers.length} -> ${after.customers.length}; suppliers ${before.suppliers.length} -> ${after.suppliers.length}; items ${before.items.length} -> ${after.items.length}`);
show("Customers before", before.customers); show("Customers after", after.customers);
show("Suppliers before", before.suppliers); show("Suppliers after", after.suppliers);
show("Items before", before.items); show("Items after", after.items);
console.log(`\n## Values discarded and kept in data_migration_log (${log.length})`);
for (const row of log) console.log(" ", JSON.stringify(row));
if (before.customers.length !== after.customers.length || before.suppliers.length !== after.suppliers.length || before.items.length !== after.items.length || integrity !== "ok" || fkViolations) process.exit(2);
