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

/** Display names used when existing per-type designs become named templates (v67). */
const V67_TYPE_NAMES: Record<string, string> = {
  "sales-invoice": "Sales invoice",
  "sales-quote": "Sales quote",
  "sales-order": "Sales order",
  "sales-credit-note": "Credit note",
  "delivery-note": "Delivery note",
  "purchase-quote": "Purchase quote",
  "purchase-order": "Purchase order",
  "purchase-invoice": "Purchase invoice",
  "debit-note": "Debit note",
  "goods-receipt": "Goods receipt",
};
const V67_WORDING_KEYS = [
  "customDocumentTitle", "customPartyLabel", "customDescriptionLabel", "customQuantityLabel", "customUnitPriceLabel",
  "customDiscountLabel", "customAmountLabel", "customTaxLabel", "customTotalLabel",
];

/** Moves a v66 design's title and labels into its document type's wording. */
function v67Settings(settingsJson: string | null, documentType: string): string | null {
  if (!settingsJson) return settingsJson;
  let parsed: Record<string, unknown>;
  try {
    parsed = JSON.parse(settingsJson) as Record<string, unknown>;
  } catch {
    return settingsJson;
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
  const wording: Record<string, unknown> = {};
  for (const key of V67_WORDING_KEYS) {
    if (typeof parsed[key] === "string" && parsed[key]) wording[key] = parsed[key];
    delete parsed[key];
  }
  parsed.typeWording = Object.keys(wording).length ? { [documentType]: wording } : {};
  return JSON.stringify(parsed);
}

/**
 * v67: PDF templates are shared by all document types. One locked built-in
 * "Standard" template; custom templates can be limited to some document types
 * (document_types, JSON; [] = all). created_by is the user who may change
 * it besides administrators (null: administrators only). Defaults: one for all documents ("*") and
 * optional per-type overrides. Each document records its template.
 *
 * Existing designs keep their look: the shared Sales invoice design becomes
 * "My design" (all documents, the default) and a type's own design becomes
 * "<Type> design", limited to that type and its default.
 */
export function migrateNamedDocumentTemplates(sqlite: Database.Database) {
  const columns = (sqlite.prepare("PRAGMA table_info(document_templates)").all() as { name: string }[]).map((c) => c.name);
  if (columns.includes("is_builtin")) return;
  const legacy = sqlite.prepare("SELECT id, document_type, settings_json, custom_html, updated_at FROM document_templates").all() as {
    id: string; document_type: string; settings_json: string | null; custom_html: string | null; updated_at: string;
  }[];
  const now = new Date().toISOString();
  sqlite.exec(`
    DROP TABLE document_templates;
    CREATE TABLE document_templates (
      id TEXT PRIMARY KEY NOT NULL,
      name TEXT NOT NULL,
      is_builtin INTEGER NOT NULL DEFAULT 0 CHECK (is_builtin IN (0, 1)),
      document_types TEXT NOT NULL DEFAULT '[]',
      created_by TEXT,
      settings_json TEXT,
      custom_html TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE INDEX document_template_name_idx ON document_templates(name);
    CREATE TRIGGER document_templates_builtin_locked
      BEFORE DELETE ON document_templates WHEN OLD.is_builtin = 1
      BEGIN SELECT RAISE(ABORT, 'The built-in template cannot be deleted'); END;
    CREATE TABLE document_template_defaults (
      document_type TEXT PRIMARY KEY NOT NULL,
      template_id TEXT NOT NULL REFERENCES document_templates(id) ON DELETE CASCADE,
      updated_at TEXT NOT NULL
    );
    CREATE INDEX document_template_default_template_idx ON document_template_defaults(template_id);
    CREATE TABLE document_template_choices (
      document_type TEXT NOT NULL,
      document_id TEXT NOT NULL,
      template_id TEXT NOT NULL REFERENCES document_templates(id) ON DELETE CASCADE,
      updated_at TEXT NOT NULL,
      PRIMARY KEY (document_type, document_id)
    );
    CREATE INDEX document_template_choice_template_idx ON document_template_choices(template_id);
  `);
  const insert = sqlite.prepare(
    "INSERT INTO document_templates (id, name, is_builtin, document_types, settings_json, custom_html, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
  );
  const setDefault = sqlite.prepare("INSERT INTO document_template_defaults (document_type, template_id, updated_at) VALUES (?, ?, ?)");
  insert.run("standard", "Standard", 1, "[]", null, null, now, now);
  for (const row of legacy) {
    // Only designs saved for a known document type (others came from a tampered URL).
    if (!V67_TYPE_NAMES[row.document_type]) continue;
    const shared = row.document_type === "sales-invoice";
    const label = V67_TYPE_NAMES[row.document_type] ?? row.document_type;
    insert.run(
      row.id,
      shared ? "My design" : `${label} design`,
      0,
      shared ? "[]" : JSON.stringify([row.document_type]),
      v67Settings(row.settings_json, row.document_type),
      row.custom_html,
      row.updated_at,
      row.updated_at,
    );
    setDefault.run(shared ? "*" : row.document_type, row.id, now);
  }
}

/**
 * v68: PDFs print the bank details of a bank account (Banking → Accounts), not
 * details typed into a template. Bank accounts gain SWIFT/BIC; a SWIFT typed
 * on a template is kept on the bank account with the same IBAN. The typed
 * details are then removed from templates.
 */
const V68_TEMPLATE_BANK_KEYS = ["bankName", "bankAccountName", "bankAccountNumber", "bankIban", "bankSwiftBic"];
function migrateTemplateBankDetails(sqlite: Database.Database) {
  const columns = sqlite.prepare("PRAGMA table_info(bank_accounts)").all() as { name: string }[];
  if (!columns.some((column) => column.name === "swift_bic")) sqlite.exec("ALTER TABLE bank_accounts ADD COLUMN swift_bic TEXT");
  const rows = sqlite.prepare("SELECT id, settings_json FROM document_templates WHERE settings_json IS NOT NULL").all() as { id: string; settings_json: string }[];
  const setSwift = sqlite.prepare("UPDATE bank_accounts SET swift_bic = ? WHERE swift_bic IS NULL AND is_cash_account = 0 AND REPLACE(UPPER(iban), ' ', '') = ?");
  const save = sqlite.prepare("UPDATE document_templates SET settings_json = ? WHERE id = ?");
  for (const row of rows) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(row.settings_json);
    } catch {
      continue;
    }
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) continue;
    const settings = parsed as Record<string, unknown>;
    if (!V68_TEMPLATE_BANK_KEYS.some((key) => key in settings)) continue;
    const iban = typeof settings.bankIban === "string" ? settings.bankIban.replace(/\s+/g, "").toUpperCase() : "";
    const swift = typeof settings.bankSwiftBic === "string" ? settings.bankSwiftBic.replace(/\s+/g, "").toUpperCase() : "";
    if (iban && /^[A-Z]{6}[A-Z0-9]{2}([A-Z0-9]{3})?$/.test(swift)) setSwift.run(swift, iban);
    for (const key of V68_TEMPLATE_BANK_KEYS) delete settings[key];
    save.run(JSON.stringify(settings), row.id);
  }
}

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
  {
    version: 67,
    name: "named_document_templates",
    up: migrateNamedDocumentTemplates,
  },
  {
    version: 68,
    name: "bank_account_swift_and_template_bank_details",
    up: migrateTemplateBankDetails,
  },
  {
    version: 69,
    name: "sales_invoice_void_reason_and_replaces",
    // Re-issue: a voided invoice keeps why it was voided, and its replacement
    // points back to it.
    up: (sqlite: Database.Database) => {
      const columns = sqlite.prepare("PRAGMA table_info(sales_invoices)").all() as { name: string }[];
      if (!columns.some((column) => column.name === "void_reason")) sqlite.exec("ALTER TABLE sales_invoices ADD COLUMN void_reason TEXT");
      if (!columns.some((column) => column.name === "replaces_invoice_id")) sqlite.exec("ALTER TABLE sales_invoices ADD COLUMN replaces_invoice_id TEXT");
      sqlite.exec("CREATE INDEX IF NOT EXISTS sales_invoices_replaces_idx ON sales_invoices (replaces_invoice_id) WHERE replaces_invoice_id IS NOT NULL");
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
