import "server-only";

import { randomUUID } from "node:crypto";
import type Database from "better-sqlite3";
import { MIGRATION_TABLE, createHistoryTable, runMigrations, type SqliteMigration } from "./migrations/runner";
import { BUSINESS_BASELINE_HISTORY, BUSINESS_BASELINE_SQL, BUSINESS_BASELINE_VERSION } from "./business-baseline.generated";

/**
 * Business database migrations.
 *
 * Versions 0–85 are squashed (2026-12-09 and 2027-01-01) into one baseline
 * (business-baseline.generated.ts, made by scripts/generate-business-baseline.ts):
 * a new database is created from it in one step. Those versions stay in the
 * registry by name so existing databases at v85 or later validate as before; a database
 * or backup older than the baseline cannot be upgraded by this release.
 *
 * To change the schema: append a migration below with the next version, then
 * regenerate the baseline (so new databases start at the latest version) and
 * run `npm run check:schema`.
 */
/** The last version folded into the squash; later migrations below are real steps. */
const SQUASHED_THROUGH = 85;

function olderThanBaseline(version: number) {
  return () => {
    throw new Error(
      `This business database is at schema version ${version - 1}, older than the v${SQUASHED_THROUGH} baseline this release starts from. ` +
        "Open it with the release of 28 December 2026 first, or restore a newer backup.",
    );
  };
}

const V91_LINE_TABLES = [
  "sales_quote_lines", "sales_order_lines", "sales_invoice_lines", "sales_proforma_lines", "sales_credit_note_lines", "delivery_note_lines",
  "purchase_quote_lines", "purchase_order_lines", "purchase_invoice_lines", "purchase_proforma_lines", "debit_note_lines", "goods_receipt_lines",
];

export const businessMigrations = [
  ...BUSINESS_BASELINE_HISTORY.filter(([version]) => version <= SQUASHED_THROUGH).map(([version, name]) => ({ version, name, up: olderThanBaseline(version) })),
  {
    // E-invoicing: the date it starts from (documents dated earlier need none).
    version: 86,
    name: "einvoice_start_date",
    up: (sqlite) => addColumnIfMissing(sqlite, "business_einvoice_settings", "start_date", "TEXT"),
  },
  {
    version: 87,
    name: "vat_clearing_journals_and_statement_templates",
    up: migrateVatClearingAndStatementTemplates,
  },
  {
    version: 88,
    name: "einvoice_reason_codes_exports_and_network_delivery",
    up: migrateEInvoiceCases,
  },
  {
    // The expense account a stock adjustment posts to; null: the business's inventory adjustment account.
    version: 89,
    name: "stock_adjustment_account",
    up: (sqlite) => {
      addColumnIfMissing(sqlite, "stock_adjustments", "account_id", 'TEXT REFERENCES "accounts"("id")');
      // Statements print with their default template: what was chosen for one customer or supplier no longer counts.
      sqlite.exec("DELETE FROM document_template_choices WHERE document_type IN ('customer-statement', 'supplier-statement')");
    },
  },
  {
    // The date format now applies to what is printed and emailed. Until here it
    // did nothing and everyone had the default, so the look they know is kept.
    version: 90,
    name: "date_format_of_documents",
    up: (sqlite) => {
      sqlite.exec("UPDATE business_profile SET date_format = 'DD MMM YYYY' WHERE date_format = 'DD/MM/YYYY'");
    },
  },
  {
    // Line descriptions with lists and bold text, on every document with line items.
    version: 91,
    name: "formatted_line_descriptions",
    up: (sqlite) => {
      for (const table of V91_LINE_TABLES) addColumnIfMissing(sqlite, table, "description_rich", "TEXT");
      // A submitted e-invoice's lines stay as they were sent, their formatting too.
      for (const table of ["sales_invoice_lines", "sales_credit_note_lines"]) {
        const name = `${table}_einvoice_locked_update`;
        const trigger = sqlite.prepare("SELECT sql FROM sqlite_master WHERE type = 'trigger' AND name = ?").get(name) as { sql: string } | undefined;
        if (!trigger || trigger.sql.includes("description_rich")) continue;
        sqlite.exec(`DROP TRIGGER ${name}; ${trigger.sql.replace("BEFORE UPDATE OF ", "BEFORE UPDATE OF description_rich, ")}`);
      }
    },
  },
  {
    // Pictures in the sections of documents; the files are under attachments/document-images.
    version: 92,
    name: "document_images",
    up: (sqlite) => {
      sqlite.exec(`CREATE TABLE IF NOT EXISTS document_images (
        id TEXT PRIMARY KEY NOT NULL,
        original_name TEXT NOT NULL,
        mime_type TEXT NOT NULL,
        size_bytes INTEGER NOT NULL,
        width INTEGER NOT NULL,
        height INTEGER NOT NULL,
        uploaded_by TEXT NOT NULL,
        created_at TEXT NOT NULL,
        unused_since TEXT
      )`);
    },
  },
  {
    // Payroll rework: departments, pay items per employee, the month a payslip is for, advances and salary payments.
    version: 93,
    name: "payroll_departments_advances_and_salary_payments",
    up: migratePayrollRework,
  },
  {
    version: 94,
    name: "payroll_dated_salaries_month_entries_and_leave",
    up: migrateDatedSalaries,
  },
  {
    // Refunds become documents of their own: several credits in one refund, drafts and approval, numbers set in Settings.
    version: 95,
    name: "refund_documents_and_bill_reissue",
    up: migrateRefundDocuments,
  },
  {
    // The repairs of the full walk-through: one version for all of them.
    version: 96,
    name: "full_walkthrough_repairs",
    up: migrateWalkthroughRepairs,
  },
  {
    // Edits overwrite: what a document was before is kept in its history, and the books open for a time only.
    version: 97,
    name: "document_history_and_books_openings",
    up: migrateDocumentHistory,
  },
  {
    // What the walk-through still asked for: one version for all of it, a function for each module.
    version: 98,
    name: "finish_walkthrough",
    up: finishWalkthrough,
  },
  {
    // An invoice says what part of the agreement each line is, and the pro forma it was made from.
    version: 99,
    name: "finish_sales_documents",
    up: finishSalesDocuments,
  },
  {
    // Expenses and the owner's money, a rest that is closed, a reconciliation without a file.
    version: 100,
    name: "finish_money",
    up: finishMoney,
  },
  {
    // An item is kept in stock only when its "Track stock" is ticked.
    version: 101,
    name: "track_stock",
    up: migrateTrackStock,
  },
  {
    // One switch for other currencies, off for everybody; nothing that is stored changes.
    version: 102,
    name: "other_currencies",
    up: (sqlite) => addColumnIfMissing(sqlite, "business_currency_settings", "other_currencies", "INTEGER NOT NULL DEFAULT 0 CHECK (other_currencies IN (0, 1))"),
  },
  {
    // A purchase invoice of a closed month keeps its date and is booked on the first open day.
    version: 103,
    name: "purchase_invoice_supplier_date",
    up: (sqlite) => addColumnIfMissing(sqlite, "purchase_invoices", "supplier_invoice_date", "TEXT"),
  },
  {
    // The approval process was taken out.
    version: 104,
    name: "remove_approvals",
    up: removeApprovals,
  },
  {
    version: 105,
    name: "remove_unused_inbound_tables",
    up: removeUnusedInboundTables,
  },
  // New migrations go here.
] satisfies readonly SqliteMigration[];

const MONTHS = ["january", "february", "march", "april", "may", "june", "july", "august", "september", "october", "november", "december"];

/** The one month a text names ("November 2026", "Sept 2026", "2026-11", "11/2026"); null when it names none, or two. */
function periodOfDescription(description: string | null) {
  const found = new Set<string>();
  const add = (year: string, month: number) => { if (month >= 1 && month <= 12) found.add(`${year}-${String(month).padStart(2, "0")}`); };
  const value = (description ?? "").toLowerCase();
  for (const [, word, year] of value.matchAll(/([a-z]{3,9})[\s.,/'-]*(20\d{2})(?!\d)/g)) add(year, MONTHS.findIndex((name) => name.startsWith(word) || (word === "sept" && name === "september")) + 1);
  for (const [, year, month] of value.matchAll(/(?<!\d)(20\d{2})[-/.](\d{1,2})(?!\d)/g)) add(year, Number(month));
  for (const [, month, year] of value.matchAll(/(?<!\d)(\d{1,2})[-/.](20\d{2})(?!\d)/g)) add(year, Number(month));
  return found.size === 1 ? [...found][0] : null;
}

/**
 * v96: the repairs of the full walk-through (December 2026).
 *  - Other money on an asset, debt or equity account without VAT (the owner's
 *    money, a loan, paying the VAT) is no sale or purchase, so its rows leave
 *    the VAT records: they stood in the FTA audit file and made the return
 *    differ from the books. They hold no VAT, so no return changes; the
 *    snapshots of finalized returns stay as they are.
 *  - One list of accounts to pay from and into (addMissingMoneyAccounts), and
 *    one name for an account and its ledger account where that was still
 *    called "Bank" or "Cash". No amount changes.
 */
export function migrateWalkthroughRepairs(sqlite: Database.Database) {
  sqlite.exec(`
    DELETE FROM tax_entries
    WHERE source_type IN ('bank_transaction', 'bank_transaction_void') AND vat_category = 'out_of_scope'
      AND vat_amount_minor = 0 AND output_vat_minor = 0 AND recoverable_vat_minor = 0
      AND source_line_id IN (
        SELECT l.id FROM bank_transaction_lines l INNER JOIN accounts a ON a.id = l.account_id WHERE a.type IN ('asset', 'liability', 'equity')
      )
  `);
  addMissingMoneyAccounts(sqlite);
}

/** The account behind "Owner's own money" in Paid from and Paid into: the owner's equity, never listed among the bank accounts. */
export const OWNER_MONEY_ACCOUNT_ID = "00000000-0000-4000-8000-000000003000";

/**
 * v100, money and bank (2026-12-30). No figure and no posting changes.
 *  - bank_transactions.contact_trn: the supplier's TRN on an expense with VAT.
 *  - bank_accounts.is_owner: the one row that stands for the owner's own money.
 *  - receipts and supplier_payments: the rest of an invoice closed by a bank
 *    charge or because it isn't worth chasing, with the account it is booked to
 *    and the invoice it was left on. A posted one may get another rate now (its
 *    entry is written again); its currency still can't change.
 *  - A customer's or supplier's currency is set on them alone: the triggers
 *    that made it follow the last document (v56) go. What they set stays, as it
 *    can't be told from what a person chose.
 *  - payslips.joining_date: the one it was made with, from the employee for
 *    those there are, the best that is known.
 *  - bank_reconciliation_items.statement_line_id may be empty: an entry ticked
 *    by hand, without a bank file.
 */
export function finishMoney(sqlite: Database.Database) {
  addColumnIfMissing(sqlite, "bank_transactions", "contact_trn", "TEXT");
  addColumnIfMissing(sqlite, "bank_accounts", "is_owner", "INTEGER NOT NULL DEFAULT 0");
  const now = new Date().toISOString();
  sqlite.prepare(`
    INSERT OR IGNORE INTO bank_accounts (id, name, currency_code, ledger_account_id, is_cash_account, is_active, is_owner, created_at, updated_at)
    SELECT ?, 'Owner''s own money', (SELECT base_currency_code FROM business_currency_settings WHERE id = 'default'), id, 1, 1, 1, ?, ? FROM accounts WHERE id = 'acct-equity-3000'
  `).run(OWNER_MONEY_ACCOUNT_ID, now, now);

  for (const [table, trigger] of [["receipts", "posted_receipt_currency_immutable"], ["supplier_payments", "posted_supplier_payment_currency_immutable"]] as const) {
    addColumnIfMissing(sqlite, table, "closed_minor", "INTEGER NOT NULL DEFAULT 0");
    addColumnIfMissing(sqlite, table, "base_closed_minor", "INTEGER NOT NULL DEFAULT 0");
    addColumnIfMissing(sqlite, table, "closed_as", "TEXT CHECK (closed_as IS NULL OR closed_as IN ('bank_charge', 'write_off'))");
    addColumnIfMissing(sqlite, table, "closed_account_id", "TEXT REFERENCES accounts(id)");
    addColumnIfMissing(sqlite, table, "closed_document_id", "TEXT");
    sqlite.exec(`
      DROP TRIGGER IF EXISTS "${trigger}";
      CREATE TRIGGER ${trigger} BEFORE UPDATE OF currency_code ON ${table}
        WHEN OLD.document_status = 'posted' AND NEW.currency_code <> OLD.currency_code
        BEGIN SELECT RAISE(ABORT, 'Posted document currency is immutable'); END;
    `);
  }

  for (const name of sqlite.prepare("SELECT name FROM sqlite_master WHERE type = 'trigger' AND name GLOB '*_party_currency_*'").pluck().all() as string[]) sqlite.exec(`DROP TRIGGER "${name}"`);

  if (!(sqlite.pragma("table_info(payslips)") as { name: string }[]).some((column) => column.name === "joining_date")) {
    sqlite.exec("ALTER TABLE payslips ADD COLUMN joining_date TEXT");
    sqlite.exec("UPDATE payslips SET joining_date = (SELECT joining_date FROM employees WHERE id = payslips.employee_id) WHERE document_status = 'posted'");
  }

  const items = sqlite.prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'bank_reconciliation_items'").pluck().get() as string;
  if (/"statement_line_id" TEXT NOT NULL/.test(items)) {
    // Nothing refers to it, so it is made again.
    sqlite.exec(`
      CREATE TABLE "bank_reconciliation_items_new" (
        "id" TEXT PRIMARY KEY NOT NULL,
        "reconciliation_id" TEXT NOT NULL REFERENCES bank_reconciliations(id) ON DELETE CASCADE,
        "statement_line_id" TEXT REFERENCES bank_statement_lines(id),
        "journal_entry_id" TEXT NOT NULL REFERENCES journal_entries(id),
        "created_at" TEXT NOT NULL
      );
      INSERT INTO "bank_reconciliation_items_new" SELECT id, reconciliation_id, statement_line_id, journal_entry_id, created_at FROM "bank_reconciliation_items" ORDER BY rowid;
      DROP TABLE "bank_reconciliation_items";
      ALTER TABLE "bank_reconciliation_items_new" RENAME TO "bank_reconciliation_items";
      CREATE INDEX bank_reconciliation_item_reconciliation_idx ON bank_reconciliation_items(reconciliation_id);
      CREATE INDEX bank_reconciliation_item_journal_idx ON bank_reconciliation_items(journal_entry_id);
      CREATE UNIQUE INDEX bank_reconciliation_line_journal_idx ON bank_reconciliation_items(statement_line_id, journal_entry_id);
      CREATE INDEX bank_reconciliation_statement_line_idx2 ON bank_reconciliation_items(statement_line_id);
      CREATE UNIQUE INDEX bank_reconciliation_ticked_idx ON bank_reconciliation_items(reconciliation_id, journal_entry_id) WHERE statement_line_id IS NULL;
    `);
  }
}

/**
 * The history of posted documents, which nothing can change or empty, and the
 * times the books were opened. Versions that edits left behind in the ledger
 * and the VAT rows (`_superseded` with its `_amendment`) move into the history.
 * Sales without an emirate get the one of the VAT details.
 */
export function migrateDocumentHistory(sqlite: Database.Database) {
  sqlite.exec(`
    CREATE TABLE IF NOT EXISTS "document_history" (
      "id" TEXT PRIMARY KEY NOT NULL,
      "document_type" TEXT NOT NULL,
      "document_id" TEXT NOT NULL,
      "document_number" TEXT,
      "revision" INTEGER NOT NULL,
      "action" TEXT NOT NULL CHECK ("action" IN ('edited', 'voided', 'deleted')),
      "reason" TEXT,
      "user_id" TEXT NOT NULL,
      "user_name" TEXT NOT NULL,
      "created_at" TEXT NOT NULL,
      "content_hash" TEXT NOT NULL,
      "snapshot_json" TEXT NOT NULL
    );
    CREATE UNIQUE INDEX IF NOT EXISTS "document_history_version_idx" ON "document_history" ("document_type", "document_id", "revision");
    CREATE INDEX IF NOT EXISTS "document_history_created_idx" ON "document_history" ("created_at");
    CREATE TRIGGER IF NOT EXISTS "document_history_no_update" BEFORE UPDATE ON "document_history"
      BEGIN SELECT RAISE(ABORT, 'The history of a document cannot be changed'); END;
    CREATE TRIGGER IF NOT EXISTS "document_history_no_delete" BEFORE DELETE ON "document_history"
      BEGIN SELECT RAISE(ABORT, 'The history of a document cannot be deleted'); END;
    CREATE TABLE IF NOT EXISTS "books_openings" (
      "id" TEXT PRIMARY KEY NOT NULL,
      "open_from" TEXT NOT NULL,
      "lock_date" TEXT NOT NULL,
      "reason" TEXT NOT NULL,
      "for_user_id" TEXT,
      "opened_by" TEXT NOT NULL,
      "opened_by_name" TEXT NOT NULL,
      "opened_at" TEXT NOT NULL,
      "closes_at" TEXT NOT NULL,
      "closed_at" TEXT,
      "closed_by_name" TEXT
    );
    CREATE INDEX IF NOT EXISTS "books_openings_closes_idx" ON "books_openings" ("closes_at");
    CREATE TRIGGER IF NOT EXISTS "books_openings_no_delete" BEFORE DELETE ON "books_openings"
      BEGIN SELECT RAISE(ABORT, 'The record of an opening cannot be deleted'); END;
  `);
  sqlite.exec(`
    DROP TRIGGER IF EXISTS "manual_journals_posted_undeletable";
    CREATE TRIGGER "manual_journals_posted_undeletable"
      BEFORE DELETE ON "manual_journals" WHEN OLD.document_status <> 'draft'
        AND NOT EXISTS (SELECT 1 FROM "document_history" WHERE "document_type" = 'manual_journal' AND "document_id" = OLD.id AND "action" = 'deleted')
      BEGIN SELECT RAISE(ABORT, 'Only draft journal entries can be deleted'); END;
  `);
  moveOldVersionsToHistory(sqlite);
  fillEmiratesOnce(sqlite);
}

/**
 * v99: a line of an invoice or purchase invoice keeps what part of the agreement it
 * is (src/modules/documents/line-part.ts), and the invoice the pro forma it was
 * made from, which itself names its last invoice only. An order names what it
 * took over from its quote. Those from before say nothing: they stay and print
 * as they were issued. Only columns are added, so submitted e-invoices are not
 * touched.
 */
export function finishSalesDocuments(sqlite: Database.Database) {
  for (const table of ["sales_invoice_lines", "purchase_invoice_lines"]) {
    addColumnIfMissing(sqlite, table, "part_quantity_micros", "INTEGER");
    addColumnIfMissing(sqlite, table, "part_unit_price_minor", "INTEGER");
    addColumnIfMissing(sqlite, table, "already_invoiced_minor", "INTEGER NOT NULL DEFAULT 0");
  }
  for (const [side, index] of [["sales", "sales_invoices_proforma_idx"], ["purchase", "purchase_invoice_proforma_idx"]]) {
    addColumnIfMissing(sqlite, `${side}_invoices`, `${side}_proforma_id`, `TEXT REFERENCES "${side}_proformas"("id") ON DELETE SET NULL`);
    sqlite.exec(`CREATE INDEX IF NOT EXISTS "${index}" ON "${side}_invoices" ("${side}_proforma_id") WHERE "${side}_proforma_id" IS NOT NULL`);
    addColumnIfMissing(sqlite, `${side}_orders`, "taken_from_quote_json", "TEXT");
  }
}

function moveOldVersionsToHistory(sqlite: Database.Database) {
  type Entry = { id: string; number: string; date: string; sourceType: string; sourceId: string; description: string; postedAt: string };
  const old = sqlite.prepare(`
    SELECT id, entry_number AS number, date, source_type AS sourceType, source_id AS sourceId, description, posted_at AS postedAt
    FROM journal_entries WHERE source_type LIKE '%\\_superseded' ESCAPE '\\' ORDER BY posted_at, rowid
  `).all() as Entry[];
  const reversalOf = sqlite.prepare("SELECT id, date, posted_at AS postedAt FROM journal_entries WHERE source_type = ? AND source_id = ?");
  const linesOf = sqlite.prepare("SELECT account_id, description, debit_minor, credit_minor, customer_id, supplier_id, project_id, reference, currency_amount_minor FROM journal_lines WHERE journal_entry_id = ? ORDER BY position");
  const rest = sqlite.prepare(`
    SELECT 1 FROM journal_lines WHERE journal_entry_id IN (?, ?)
    GROUP BY account_id, COALESCE(customer_id, ''), COALESCE(supplier_id, ''), COALESCE(project_id, '')
    HAVING SUM(debit_minor - credit_minor) <> 0 OR SUM(COALESCE(currency_amount_minor, 0)) <> 0 LIMIT 1
  `);
  const vatRest = sqlite.prepare(`
    SELECT 1 FROM tax_entries WHERE source_type IN (?, ?) AND source_id = ?
    GROUP BY tax_date, tax_code_id, COALESCE(supply_emirate, '') HAVING SUM(net_amount_minor) <> 0 OR SUM(vat_amount_minor) <> 0 LIMIT 1
  `);
  const reconciled = sqlite.prepare("SELECT 1 FROM bank_reconciliation_items WHERE journal_entry_id IN (?, ?) LIMIT 1");
  const vatOf = sqlite.prepare("SELECT * FROM tax_entries WHERE source_type = ? AND source_id = ? ORDER BY rowid");
  const who = sqlite.prepare("SELECT user_id AS id, user_name AS name FROM activity_logs WHERE entity_id = ? AND created_at >= ? ORDER BY created_at LIMIT 1");
  const revisionOf = sqlite.prepare("SELECT COALESCE(MAX(revision), 0) + 1 FROM document_history WHERE document_type = ? AND document_id = ?").pluck();
  const accountName = sqlite.prepare("SELECT name FROM accounts WHERE id = ?").pluck();
  const insert = sqlite.prepare(`
    INSERT INTO document_history (id, document_type, document_id, document_number, revision, action, reason, user_id, user_name, created_at, content_hash, snapshot_json)
    VALUES (?, ?, ?, ?, ?, 'edited', NULL, ?, ?, ?, ?, ?)
  `);
  for (const entry of old) {
    const type = entry.sourceType.slice(0, -"_superseded".length);
    const amendment = `${type}_amendment`;
    const reversal = reversalOf.get(amendment, entry.sourceId) as { id: string; date: string; postedAt: string } | undefined;
    // Only a pair that cancels itself on one day can go without changing a figure. One taken back on another day
    // (its own was in a closed month) stays in the ledger.
    if (!reversal || reversal.date !== entry.date || rest.get(entry.id, reversal.id) || vatRest.get(entry.sourceType, amendment, entry.sourceId) || reconciled.get(entry.id, reversal.id)) continue;
    const documentId = entry.sourceId.split(":")[0];
    const lines = linesOf.all(entry.id) as { account_id: string }[];
    const vat = vatOf.all(entry.sourceType, entry.sourceId) as { source_number?: string }[];
    const user = who.get(documentId, reversal.postedAt) as { id: string; name: string } | undefined;
    insert.run(randomUUID(), type, documentId, vat[0]?.source_number ?? null, revisionOf.get(type, documentId), user?.id ?? "", user?.name ?? "Earlier change", reversal.postedAt, `before-97:${entry.number}`, JSON.stringify({
      children: {}, files: [], vat,
      entries: [{ number: entry.number, date: entry.date, sourceType: type, description: entry.description.replace(/ \(superseded by amendment \d+\)$/, ""), postedAt: entry.postedAt, lines }],
      names: Object.fromEntries(lines.map((line) => [line.account_id, accountName.get(line.account_id)])),
    }));
    sqlite.prepare("DELETE FROM tax_entries WHERE source_type IN (?, ?) AND source_id = ?").run(entry.sourceType, amendment, entry.sourceId);
    sqlite.prepare("DELETE FROM journal_lines WHERE journal_entry_id IN (?, ?)").run(entry.id, reversal.id);
    sqlite.prepare("DELETE FROM journal_entries WHERE id IN (?, ?)").run(entry.id, reversal.id);
  }
}

/** The one-time form of `fillMissingSupplyEmirates` (tax-entry-service.ts), for sales outside every finalized return. */
function fillEmiratesOnce(sqlite: Database.Database) {
  const settings = sqlite.prepare("SELECT default_supply_emirate AS emirate, COALESCE(tax_lock_date, '') AS locked FROM business_tax_settings WHERE id = 'default'").get() as { emirate: string | null; locked: string } | undefined;
  if (!settings?.emirate) return;
  const missing = sqlite.prepare(`
    SELECT DISTINCT replace(source_type, '_void', '') AS type, source_id AS id FROM tax_entries te
    WHERE direction = 'sales' AND vat_category = 'standard' AND supply_emirate IS NULL
      AND source_type IN ('sales_invoice', 'sales_invoice_void', 'sales_credit_note', 'sales_credit_note_void', 'bank_transaction', 'bank_transaction_void')
      AND NOT EXISTS (SELECT 1 FROM tax_entries other WHERE other.source_id = te.source_id AND other.tax_date <= ?)
  `).all(settings.locked) as { type: string; id: string }[];
  const tables: Record<string, string> = { sales_invoice: "sales_invoices", sales_credit_note: "sales_credit_notes", bank_transaction: "bank_transactions" };
  for (const { type, id } of missing) {
    sqlite.prepare("UPDATE tax_entries SET supply_emirate = ? WHERE source_type IN (?, ?) AND source_id = ? AND direction = 'sales' AND vat_category = 'standard' AND supply_emirate IS NULL").run(settings.emirate, type, `${type}_void`, id);
    // A sent e-invoice is locked against every change of the document itself.
    sqlite.prepare(`UPDATE ${tables[type]} SET supply_emirate = ? WHERE id = ? AND supply_emirate IS NULL
      AND NOT EXISTS (SELECT 1 FROM einvoice_documents e WHERE e.source_type = ? AND e.source_id = ? AND e.status IN ('Submitting', 'Submitted', 'Accepted'))`).run(settings.emirate, id, type, id);
    sqlite.prepare("DELETE FROM vat_data_review WHERE source_type = ? AND source_id = ? AND issue_type = 'missing_emirate'").run(type, id);
  }
}

/** The accounts every business starts with: the bank and the cash box of the chart. A bank rule asks for a UUID. */
export const READY_MADE_BANK_ID = "b0000000-0000-4000-8000-000000001010";
const READY_MADE = { "acct-bank-1010": READY_MADE_BANK_ID, "acct-cash-1000": "b0000000-0000-4000-8000-000000001000" };

/**
 * Money goes only to the accounts people see under Accounts, so every bank or
 * cash ledger account that was used without one gets one; the two of the chart
 * also where the business has no account of that kind. Then ledger accounts
 * still called "Bank" or "Cash" take the name of their account (one typed by
 * hand stays), and one switched off in the chart is on again: the switch is
 * under Accounts now.
 */
export function addMissingMoneyAccounts(sqlite: Database.Database) {
  const now = new Date().toISOString();
  const missing = sqlite.prepare(`
    SELECT a.id, a.name, a.subtype, a.is_active AS isActive FROM accounts a
    WHERE a.type = 'asset' AND a.subtype IN ('bank', 'cash') AND a.id NOT IN (SELECT ledger_account_id FROM bank_accounts) AND (
      a.id IN (
        SELECT account_id FROM journal_lines UNION SELECT bank_account_id FROM receipts UNION SELECT bank_account_id FROM supplier_payments
        UNION SELECT bank_account_id FROM customer_refunds UNION SELECT bank_account_id FROM supplier_refunds
      )
      OR (a.is_active = 1 AND a.id IN ('acct-bank-1010', 'acct-cash-1000') AND NOT EXISTS (SELECT 1 FROM bank_accounts ba WHERE ba.is_cash_account = (a.subtype = 'cash')))
    )
  `).all() as { id: string; name: string; subtype: string; isActive: number }[];
  const add = sqlite.prepare(`
    INSERT INTO bank_accounts (id, name, currency_code, ledger_account_id, is_cash_account, is_active, created_at, updated_at)
    VALUES (?, ?, (SELECT base_currency_code FROM business_currency_settings WHERE id = 'default'), ?, ?, ?, ?, ?)
  `);
  for (const ledger of missing) add.run(READY_MADE[ledger.id as keyof typeof READY_MADE] ?? randomUUID(), ledger.name, ledger.id, ledger.subtype === "cash" ? 1 : 0, ledger.isActive, now, now);

  const named = sqlite.prepare(`
    SELECT a.id, MIN(ba.name) AS name FROM accounts a INNER JOIN bank_accounts ba ON ba.ledger_account_id = a.id
    WHERE a.name IN ('Bank', 'Cash') GROUP BY a.id HAVING COUNT(*) = 1 AND MIN(ba.name) <> a.name
  `).all() as { id: string; name: string }[];
  const taken = sqlite.prepare("SELECT 1 FROM accounts WHERE id <> ? AND LOWER(TRIM(name)) = LOWER(TRIM(?))");
  const rename = sqlite.prepare("UPDATE accounts SET name = ?, updated_at = ? WHERE id = ?");
  for (const { id, name } of named) {
    let free = name;
    for (let number = 2; taken.get(id, free); number += 1) free = `${name} (${number})`;
    rename.run(free, now, id);
  }
  sqlite.prepare("UPDATE accounts SET is_active = 1, updated_at = ? WHERE is_active = 0 AND id IN (SELECT ledger_account_id FROM bank_accounts)").run(now);
}

/** Gives a new number series its columns, with the first of `prefixes` no other series uses. */
function addNumberSeries(sqlite: Database.Database, series: string, prefixes: readonly string[]) {
  const columns = (sqlite.prepare("PRAGMA table_info(business_accounting_settings)").all() as { name: string }[]).map((column) => column.name);
  if (columns.includes(`${series}_prefix`)) return;
  const settings = sqlite.prepare("SELECT * FROM business_accounting_settings WHERE id = 'default'").get() as Record<string, unknown> | undefined;
  const used = new Set(columns.filter((column) => column.endsWith("_prefix")).map((column) => String(settings?.[column] ?? "").trim().toUpperCase()));
  addColumnIfMissing(sqlite, "business_accounting_settings", `${series}_prefix`, `TEXT NOT NULL DEFAULT '${prefixes[0]}'`);
  addColumnIfMissing(sqlite, "business_accounting_settings", `${series}_next_number`, "INTEGER NOT NULL DEFAULT 1");
  addColumnIfMissing(sqlite, "business_accounting_settings", `${series}_padding`, "INTEGER NOT NULL DEFAULT 4");
  const free = prefixes.find((prefix) => !used.has(prefix));
  if (free && free !== prefixes[0]) sqlite.prepare(`UPDATE business_accounting_settings SET ${series}_prefix = ? WHERE id = 'default'`).run(free);
}

/**
 * v93: HR & payroll rework (owner's tester notes, 2026-12-27).
 *  - departments: a list of their own; the text on each employee becomes a link.
 *  - employee_pay_items: what an employee is paid every month, any number of
 *    payslip items, in place of four fixed salary columns.
 *  - payslip_items.kind says what the app itself uses an item for (basic
 *    salary for gratuity, advances, …), so renaming one breaks nothing;
 *    is_variable marks what changes from month to month (a column of its own
 *    in the pay run, variable pay in the WPS file).
 *  - payslip_lines.quantity_micros: the days of an unpaid leave line, which the
 *    WPS file reports. employees.gratuity_eligible: off for UAE and GCC
 *    nationals (pension law) and staff in a savings scheme.
 *  - payslips.period is the month a payslip pays for. A period text that is no
 *    month moves to the notes.
 *  - employee_documents: Emirates ID, passport, visa, labour card, … and when
 *    each expires.
 *  - employee_advances with their repayments, and payslip_lines.advance_id: the
 *    payslip line that takes an advance back.
 *  - salary_payments and their lines: one payment for one or many payslips.
 *    payslips.settled_minor is what bank entries to Payroll Payable had paid of
 *    a payslip before this, worked out from the account's balance.
 * No invoice or credit note row is touched, so the e-invoice locks do not apply.
 */
export function migratePayrollRework(sqlite: Database.Database) {
  const now = new Date().toISOString();
  const hasColumn = (table: string, column: string) =>
    (sqlite.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[]).some((entry) => entry.name === column);
  sqlite.exec(`
    CREATE TABLE IF NOT EXISTS "departments" (
      "id" TEXT PRIMARY KEY NOT NULL,
      "name" TEXT NOT NULL UNIQUE,
      "is_active" INTEGER NOT NULL DEFAULT 1,
      "created_at" TEXT NOT NULL,
      "updated_at" TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS "employee_pay_items" (
      "id" TEXT PRIMARY KEY NOT NULL,
      "employee_id" TEXT NOT NULL REFERENCES "employees"("id") ON DELETE CASCADE,
      "item_id" TEXT NOT NULL REFERENCES "payslip_items"("id"),
      "amount_minor" INTEGER NOT NULL CHECK (amount_minor >= 0),
      "position" INTEGER NOT NULL DEFAULT 0
    );
    CREATE UNIQUE INDEX IF NOT EXISTS "employee_pay_item_unique_idx" ON "employee_pay_items" ("employee_id", "item_id");
    CREATE INDEX IF NOT EXISTS "employee_pay_item_item_idx" ON "employee_pay_items" ("item_id");

    CREATE TABLE IF NOT EXISTS "employee_documents" (
      "id" TEXT PRIMARY KEY NOT NULL,
      "employee_id" TEXT NOT NULL REFERENCES "employees"("id") ON DELETE CASCADE,
      "type" TEXT NOT NULL,
      "number" TEXT,
      "expiry_date" TEXT,
      "position" INTEGER NOT NULL DEFAULT 0
    );
    CREATE INDEX IF NOT EXISTS "employee_document_employee_idx" ON "employee_documents" ("employee_id", "expiry_date");

    CREATE TABLE IF NOT EXISTS "employee_advances" (
      "id" TEXT PRIMARY KEY NOT NULL,
      "advance_number" TEXT NOT NULL UNIQUE,
      "employee_id" TEXT NOT NULL REFERENCES "employees"("id"),
      "date" TEXT NOT NULL,
      "amount_minor" INTEGER NOT NULL CHECK (amount_minor > 0),
      "monthly_deduction_minor" INTEGER CHECK (monthly_deduction_minor IS NULL OR monthly_deduction_minor > 0),
      "deduct_from" TEXT NOT NULL,
      "bank_account_id" TEXT REFERENCES "bank_accounts"("id"),
      "account_id" TEXT NOT NULL REFERENCES "accounts"("id"),
      "reference" TEXT,
      "notes" TEXT,
      "document_status" TEXT NOT NULL DEFAULT 'draft' CHECK (document_status IN ('draft', 'posted', 'void')),
      "created_by" TEXT NOT NULL,
      "created_at" TEXT NOT NULL,
      "updated_at" TEXT NOT NULL,
      "posted_at" TEXT,
      "voided_at" TEXT
    );
    CREATE INDEX IF NOT EXISTS "employee_advance_employee_idx" ON "employee_advances" ("employee_id", "document_status");
    CREATE INDEX IF NOT EXISTS "employee_advance_status_date_idx" ON "employee_advances" ("document_status", "date");
    CREATE INDEX IF NOT EXISTS "employee_advance_bank_idx" ON "employee_advances" ("bank_account_id");
    CREATE TRIGGER IF NOT EXISTS "employee_advances_posted_undeletable"
      BEFORE DELETE ON "employee_advances" WHEN OLD.document_status <> 'draft'
      BEGIN SELECT RAISE(ABORT, 'Only draft advances can be deleted'); END;

    CREATE TABLE IF NOT EXISTS "employee_advance_repayments" (
      "id" TEXT PRIMARY KEY NOT NULL,
      "advance_id" TEXT NOT NULL REFERENCES "employee_advances"("id"),
      "date" TEXT NOT NULL,
      "amount_minor" INTEGER NOT NULL CHECK (amount_minor > 0),
      "bank_account_id" TEXT NOT NULL REFERENCES "bank_accounts"("id"),
      "reference" TEXT,
      "document_status" TEXT NOT NULL DEFAULT 'posted' CHECK (document_status IN ('posted', 'void')),
      "created_by" TEXT NOT NULL,
      "created_at" TEXT NOT NULL,
      "voided_at" TEXT
    );
    CREATE INDEX IF NOT EXISTS "employee_advance_repayment_advance_idx" ON "employee_advance_repayments" ("advance_id");
    CREATE INDEX IF NOT EXISTS "employee_advance_repayment_bank_idx" ON "employee_advance_repayments" ("bank_account_id");

    CREATE TABLE IF NOT EXISTS "salary_payments" (
      "id" TEXT PRIMARY KEY NOT NULL,
      "payment_number" TEXT NOT NULL UNIQUE,
      "date" TEXT NOT NULL,
      "bank_account_id" TEXT NOT NULL REFERENCES "bank_accounts"("id"),
      "total_minor" INTEGER NOT NULL CHECK (total_minor > 0),
      "reference" TEXT,
      "notes" TEXT,
      "document_status" TEXT NOT NULL DEFAULT 'draft' CHECK (document_status IN ('draft', 'posted', 'void')),
      "created_by" TEXT NOT NULL,
      "created_at" TEXT NOT NULL,
      "updated_at" TEXT NOT NULL,
      "posted_at" TEXT,
      "voided_at" TEXT
    );
    CREATE INDEX IF NOT EXISTS "salary_payment_status_date_idx" ON "salary_payments" ("document_status", "date");
    CREATE INDEX IF NOT EXISTS "salary_payment_bank_idx" ON "salary_payments" ("bank_account_id");
    CREATE TRIGGER IF NOT EXISTS "salary_payments_posted_undeletable"
      BEFORE DELETE ON "salary_payments" WHEN OLD.document_status <> 'draft'
      BEGIN SELECT RAISE(ABORT, 'Only draft salary payments can be deleted'); END;
    CREATE TABLE IF NOT EXISTS "salary_payment_lines" (
      "id" TEXT PRIMARY KEY NOT NULL,
      "payment_id" TEXT NOT NULL REFERENCES "salary_payments"("id") ON DELETE CASCADE,
      "payslip_id" TEXT NOT NULL REFERENCES "payslips"("id"),
      "amount_minor" INTEGER NOT NULL CHECK (amount_minor > 0),
      "position" INTEGER NOT NULL DEFAULT 0
    );
    CREATE UNIQUE INDEX IF NOT EXISTS "salary_payment_line_unique_idx" ON "salary_payment_lines" ("payment_id", "payslip_id");
    CREATE INDEX IF NOT EXISTS "salary_payment_line_payslip_idx" ON "salary_payment_lines" ("payslip_id");
  `);

  addColumnIfMissing(sqlite, "payslip_lines", "advance_id", 'TEXT REFERENCES "employee_advances"("id")');
  addColumnIfMissing(sqlite, "payslip_lines", "quantity_micros", "INTEGER");
  sqlite.exec('CREATE INDEX IF NOT EXISTS "payslip_lines_advance_idx" ON "payslip_lines" ("advance_id") WHERE advance_id IS NOT NULL');

  addColumnIfMissing(sqlite, "payslip_items", "kind", "TEXT");
  addColumnIfMissing(sqlite, "payslip_items", "is_variable", "INTEGER NOT NULL DEFAULT 0");
  const seedItem = sqlite.prepare(`
    INSERT OR IGNORE INTO payslip_items (id, name, type, account_id, is_active, position, created_at, updated_at)
    SELECT ?, ?, 'earnings', account_id, 1, ?, ?, ? FROM payslip_items WHERE id = ?
  `);
  seedItem.run("item-other-allowance", "Other Allowance", 4, now, now, "item-transport-allowance");
  seedItem.run("item-leave-salary", "Leave Salary", 6, now, now, "item-eosb-gratuity");
  const setKind = sqlite.prepare("UPDATE payslip_items SET kind = ?, is_variable = ? WHERE id = ?");
  for (const [id, kind, variable] of [
    ["item-basic-salary", "basic", 0], ["item-overtime-pay", "overtime", 1], ["item-bonus-commission", "bonus", 1],
    ["item-eosb-gratuity", "gratuity", 0], ["item-leave-salary", "leave_salary", 0],
    ["item-advance-deduction", "advance", 0], ["item-unpaid-leave", "unpaid_leave", 1], ["item-other-deduction", null, 1],
  ] as const) setKind.run(kind, variable, id);

  addColumnIfMissing(sqlite, "employees", "department_id", 'TEXT REFERENCES "departments"("id")');
  addColumnIfMissing(sqlite, "employees", "pay_method", "TEXT NOT NULL DEFAULT 'wps' CHECK (pay_method IN ('wps', 'bank', 'cash'))");
  addColumnIfMissing(sqlite, "employees", "leaving_date", "TEXT");
  addColumnIfMissing(sqlite, "employees", "nationality", "TEXT");
  addColumnIfMissing(sqlite, "employees", "gratuity_eligible", "INTEGER NOT NULL DEFAULT 1");
  addColumnIfMissing(sqlite, "employees", "notes", "TEXT");
  sqlite.exec(`
    CREATE INDEX IF NOT EXISTS "employee_department_idx" ON "employees" ("department_id");
    CREATE INDEX IF NOT EXISTS "employee_code_idx" ON "employees" ("code");
  `);
  if (hasColumn("employees", "department")) {
    const findDepartment = sqlite.prepare("SELECT id FROM departments WHERE lower(name) = lower(?)");
    const addDepartment = sqlite.prepare("INSERT INTO departments (id, name, is_active, created_at, updated_at) VALUES (?, ?, 1, ?, ?)");
    const link = sqlite.prepare("UPDATE employees SET department_id = ? WHERE id = ?");
    for (const row of sqlite.prepare("SELECT id, trim(department) AS name FROM employees WHERE trim(COALESCE(department, '')) <> '' ORDER BY rowid").all() as { id: string; name: string }[]) {
      let department = findDepartment.get(row.name) as { id: string } | undefined;
      if (!department) {
        department = { id: randomUUID() };
        addDepartment.run(department.id, row.name, now, now);
      }
      link.run(department.id, row.id);
    }
    sqlite.exec("ALTER TABLE employees DROP COLUMN department");
  }
  if (hasColumn("employees", "wps_enabled")) {
    sqlite.exec(`
      UPDATE employees SET pay_method = CASE WHEN wps_enabled = 1 THEN 'wps' WHEN trim(COALESCE(iban, '')) <> '' THEN 'bank' ELSE 'cash' END;
      ALTER TABLE employees DROP COLUMN wps_enabled;
    `);
  }
  if (hasColumn("employees", "basic_salary_minor")) {
    for (const [position, [column, itemId]] of ([
      ["basic_salary_minor", "item-basic-salary"], ["housing_allowance_minor", "item-housing-allowance"],
      ["transport_allowance_minor", "item-transport-allowance"], ["other_allowances_minor", "item-other-allowance"],
    ] as const).entries()) {
      sqlite.prepare(`
        INSERT OR IGNORE INTO employee_pay_items (id, employee_id, item_id, amount_minor, position)
        SELECT lower(hex(randomblob(16))), e.id, i.id, e.${column}, ? FROM employees e INNER JOIN payslip_items i ON i.id = ?
        WHERE COALESCE(e.${column}, 0) > 0
      `).run(position + 1, itemId);
      sqlite.exec(`ALTER TABLE employees DROP COLUMN ${column}`);
    }
  }

  addColumnIfMissing(sqlite, "payslips", "period", "TEXT NOT NULL DEFAULT ''");
  if (hasColumn("payslips", "period_description")) {
    const setPeriod = sqlite.prepare("UPDATE payslips SET period = ?, notes = ? WHERE id = ?");
    for (const row of sqlite.prepare("SELECT id, date, period_description AS description, notes FROM payslips").all() as { id: string; date: string; description: string | null; notes: string | null }[]) {
      const period = periodOfDescription(row.description);
      // Anything the text said beyond the month is kept as a note.
      const words = (row.description ?? "").trim();
      const text = period && /^(\w+\.?[\s,-]*\d{4}|\d{4}[-/.]\d{1,2}|\d{1,2}[-/.]\d{4})$/.test(words) ? "" : words;
      setPeriod.run(period ?? row.date.slice(0, 7), text && !(row.notes ?? "").includes(text) ? [text, row.notes].filter(Boolean).join("\n") : row.notes, row.id);
    }
    sqlite.exec("ALTER TABLE payslips DROP COLUMN period_description");
  }
  sqlite.exec('CREATE INDEX IF NOT EXISTS "payslip_period_idx" ON "payslips" ("period", "document_status")');

  if (!hasColumn("payslips", "settled_minor")) {
    addColumnIfMissing(sqlite, "payslips", "settled_minor", "INTEGER NOT NULL DEFAULT 0");
    // Until now a salary was paid by an ordinary bank transaction or journal to Payroll Payable. What that
    // account still owes is the newest payslips; the ones before it were paid.
    let owed = (sqlite.prepare("SELECT COALESCE(SUM(credit_minor - debit_minor), 0) FROM journal_lines WHERE account_id = 'acct-payroll-payable-2200'").pluck().get() as number) ?? 0;
    const settle = sqlite.prepare("UPDATE payslips SET settled_minor = ? WHERE id = ?");
    for (const { id, net } of sqlite.prepare("SELECT id, net_amount_minor AS net FROM payslips WHERE document_status = 'posted' ORDER BY period DESC, date DESC, rowid DESC").all() as { id: string; net: number }[]) {
      const unpaid = Math.min(net, Math.max(owed, 0));
      owed -= unpaid;
      if (net > unpaid) settle.run(net - unpaid, id);
    }
  }

  addNumberSeries(sqlite, "employee", ["EMP-", "STAFF-", "E-"]);
  // Employees already numbered that way: go on after the last one, as wide as theirs.
  const { prefix } = sqlite.prepare("SELECT employee_prefix AS prefix FROM business_accounting_settings WHERE id = 'default'").get() as { prefix: string };
  const numbers = (sqlite.prepare("SELECT code FROM employees WHERE code LIKE ? || '%'").pluck().all(prefix) as string[])
    .map((code) => code.trim().slice(prefix.length)).filter((digits) => /^\d{1,9}$/.test(digits));
  if (numbers.length) {
    sqlite.prepare("UPDATE business_accounting_settings SET employee_next_number = ?, employee_padding = ? WHERE id = 'default'")
      .run(Math.max(...numbers.map(Number)) + 1, Math.min(Math.max(...numbers.map((digits) => digits.length)), 10));
  }
  addNumberSeries(sqlite, "employee_advance", ["ADV-", "EADV-", "LOAN-"]);
  addNumberSeries(sqlite, "salary_payment", ["SAL-", "SALPAY-", "WAGE-"]);
}

/**
 * v94: HR & payroll, second round (owner's test notes, 2026-12-28).
 *  - employee_salaries with their items: a salary is valid from a month on, so
 *    a raise keeps what was paid before it, and can be entered ahead. The one
 *    salary kept until now (employee_pay_items) becomes the first.
 *    pay_difference: what payslips already posted fall short of it is paid with
 *    the next one.
 *  - payroll_entries: what is typed for one month only (overtime, a bonus,
 *    days of unpaid leave, another deduction of an advance). A payslip is worked
 *    out from salary, entries and advances until it is posted.
 *  - employee_leave: days away; unpaid ones come off the month's pay. A row of
 *    type "balance" says how many days of annual leave were left on a date.
 *  - employees.annual_leave_days (30 by law) and date_of_birth, which the
 *    labour contract must state.
 *  - A payslip item for the difference a backdated raise leaves.
 *    payslips.salary_minor: the monthly salary a payslip was made for, which that
 *    difference is worked out against (empty when it holds no salary).
 *  - payslips.last_day: the last working day on a final payslip, kept on the
 *    employee once it is posted.
 *  - A joining or leaving date that is no date moves to the notes.
 */
export function migrateDatedSalaries(sqlite: Database.Database) {
  const now = new Date().toISOString();
  sqlite.exec(`
    CREATE TABLE IF NOT EXISTS "employee_salaries" (
      "id" TEXT PRIMARY KEY NOT NULL,
      "employee_id" TEXT NOT NULL REFERENCES "employees"("id") ON DELETE CASCADE,
      "from_period" TEXT NOT NULL,
      "reason" TEXT,
      "pay_difference" INTEGER NOT NULL DEFAULT 0 CHECK (pay_difference IN (0, 1)),
      "created_by" TEXT,
      "created_at" TEXT NOT NULL,
      "updated_at" TEXT NOT NULL
    );
    CREATE UNIQUE INDEX IF NOT EXISTS "employee_salary_period_idx" ON "employee_salaries" ("employee_id", "from_period");
    CREATE TABLE IF NOT EXISTS "employee_salary_items" (
      "id" TEXT PRIMARY KEY NOT NULL,
      "salary_id" TEXT NOT NULL REFERENCES "employee_salaries"("id") ON DELETE CASCADE,
      "item_id" TEXT NOT NULL REFERENCES "payslip_items"("id"),
      "amount_minor" INTEGER NOT NULL CHECK (amount_minor >= 0),
      "position" INTEGER NOT NULL DEFAULT 0
    );
    CREATE UNIQUE INDEX IF NOT EXISTS "employee_salary_item_unique_idx" ON "employee_salary_items" ("salary_id", "item_id");
    CREATE INDEX IF NOT EXISTS "employee_salary_item_item_idx" ON "employee_salary_items" ("item_id");

    CREATE TABLE IF NOT EXISTS "payroll_entries" (
      "id" TEXT PRIMARY KEY NOT NULL,
      "employee_id" TEXT NOT NULL REFERENCES "employees"("id") ON DELETE CASCADE,
      "period" TEXT NOT NULL,
      "item_id" TEXT REFERENCES "payslip_items"("id"),
      "advance_id" TEXT REFERENCES "employee_advances"("id") ON DELETE CASCADE,
      "amount_minor" INTEGER NOT NULL DEFAULT 0 CHECK (amount_minor >= 0),
      "quantity_micros" INTEGER,
      "note" TEXT,
      "created_by" TEXT NOT NULL,
      "created_at" TEXT NOT NULL,
      "updated_at" TEXT NOT NULL,
      CHECK ((item_id IS NULL) <> (advance_id IS NULL))
    );
    CREATE UNIQUE INDEX IF NOT EXISTS "payroll_entry_item_idx" ON "payroll_entries" ("period", "employee_id", "item_id") WHERE item_id IS NOT NULL;
    CREATE UNIQUE INDEX IF NOT EXISTS "payroll_entry_advance_idx" ON "payroll_entries" ("period", "employee_id", "advance_id") WHERE advance_id IS NOT NULL;
    CREATE INDEX IF NOT EXISTS "payroll_entry_employee_idx" ON "payroll_entries" ("employee_id");

    CREATE TABLE IF NOT EXISTS "employee_leave" (
      "id" TEXT PRIMARY KEY NOT NULL,
      "employee_id" TEXT NOT NULL REFERENCES "employees"("id") ON DELETE CASCADE,
      "type" TEXT NOT NULL CHECK (type IN ('annual', 'sick', 'unpaid', 'other', 'balance')),
      "from_date" TEXT NOT NULL,
      "to_date" TEXT NOT NULL,
      "days_micros" INTEGER NOT NULL,
      "notes" TEXT,
      "created_by" TEXT NOT NULL,
      "created_at" TEXT NOT NULL,
      "updated_at" TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS "employee_leave_employee_idx" ON "employee_leave" ("employee_id", "from_date");
    CREATE INDEX IF NOT EXISTS "employee_leave_type_date_idx" ON "employee_leave" ("type", "to_date");
  `);
  addColumnIfMissing(sqlite, "employees", "annual_leave_days", "INTEGER NOT NULL DEFAULT 30");
  addColumnIfMissing(sqlite, "employees", "date_of_birth", "TEXT");
  addColumnIfMissing(sqlite, "payslips", "last_day", "TEXT");
  addColumnIfMissing(sqlite, "payslips", "paid_days", "INTEGER");
  addColumnIfMissing(sqlite, "payslips", "leave_micros", "INTEGER");
  addColumnIfMissing(sqlite, "payslip_lines", "corrects_period", "TEXT");
  sqlite.exec('CREATE INDEX IF NOT EXISTS "payslip_lines_corrects_idx" ON "payslip_lines" ("corrects_period") WHERE corrects_period IS NOT NULL');

  // Every list works out service and leave from these: one text that is no date would stop them all.
  for (const [column, label] of [["joining_date", "Joining date"], ["leaving_date", "Leaving date"]] as const) {
    sqlite.prepare(`UPDATE employees SET notes = trim(? || ': ' || ${column} || char(10) || COALESCE(notes, ''), char(10)), ${column} = NULL WHERE ${column} IS NOT NULL AND trim(${column}) <> '' AND date(${column}) IS NOT ${column}`).run(label);
    sqlite.exec(`UPDATE employees SET ${column} = NULL WHERE trim(${column}) = ''`);
  }

  if (sqlite.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'employee_pay_items'").get()) {
    // Valid from the month they joined; without that date, from their first payslip or the month they were entered here.
    sqlite.exec(`
      INSERT INTO employee_salaries (id, employee_id, from_period, created_at, updated_at)
        SELECT lower(hex(randomblob(16))), e.id, COALESCE(substr(e.joining_date, 1, 7), MIN(substr(e.created_at, 1, 7), COALESCE((SELECT MIN(p.period) FROM payslips p WHERE p.employee_id = e.id), '9999-12'))), e.created_at, '${now}'
        FROM employees e WHERE EXISTS (SELECT 1 FROM employee_pay_items pay WHERE pay.employee_id = e.id AND pay.amount_minor > 0);
      INSERT INTO employee_salary_items (id, salary_id, item_id, amount_minor, position)
        SELECT pay.id, s.id, pay.item_id, pay.amount_minor, pay.position FROM employee_pay_items pay INNER JOIN employee_salaries s ON s.employee_id = pay.employee_id WHERE pay.amount_minor > 0;
      DROP TABLE employee_pay_items;
    `);
  }

  if (!(sqlite.prepare("PRAGMA table_info(payslips)").all() as { name: string }[]).some((column) => column.name === "salary_minor")) {
    addColumnIfMissing(sqlite, "payslips", "salary_minor", "INTEGER");
    // The one salary known until now is the one they were made for.
    sqlite.exec(`
      UPDATE payslips SET salary_minor = (SELECT NULLIF(SUM(x.amount_minor), 0) FROM employee_salaries s INNER JOIN employee_salary_items x ON x.salary_id = s.id INNER JOIN payslip_items i ON i.id = x.item_id AND i.type = 'earnings' WHERE s.employee_id = payslips.employee_id)
      WHERE EXISTS (SELECT 1 FROM payslip_lines l LEFT JOIN payslip_items i ON i.id = l.item_id WHERE l.payslip_id = payslips.id AND l.type = 'earnings' AND (l.item_id IS NULL OR i.kind = 'basic'));
    `);
  }

  sqlite.prepare(`
    INSERT OR IGNORE INTO payslip_items (id, name, type, account_id, kind, is_active, position, created_at, updated_at)
    SELECT 'item-salary-difference', 'Salary Difference', 'earnings', account_id, 'salary_difference', 1, 6, ?, ? FROM payslip_items WHERE id = 'item-basic-salary'
  `).run(now, now);
}

/** v98: each module adds its own function here until the version is released. */
export function finishWalkthrough(sqlite: Database.Database) {
  finishEmployees(sqlite);
}

/**
 * inventory_items.track_stock: on for goods that ever moved (opening stock is
 * a movement too) and for goods that a posted bill put on the inventory account
 * and no receipt brought yet, or what they cost would stay there. Off for the
 * others and for services. Entries, movements and the accounts of posted lines
 * stay as they are.
 */
export function migrateTrackStock(sqlite: Database.Database) {
  addColumnIfMissing(sqlite, "inventory_items", "track_stock", "INTEGER NOT NULL DEFAULT 0");
  sqlite.exec(`UPDATE inventory_items SET track_stock = 1 WHERE item_type <> 'S' AND EXISTS (SELECT 1 FROM inventory_movements m WHERE m.item_id = inventory_items.id);
    WITH billed AS (
      SELECT l.item_id, COALESCE(pi.purchase_order_id, pi.id) AS flow, MAX(SUM(CASE WHEN l.unit_price_minor <> l.part_unit_price_minor THEN 0 ELSE l.quantity_micros END), COALESCE(MAX(CASE WHEN l.unit_price_minor <> l.part_unit_price_minor THEN l.part_quantity_micros END), 0)) AS micros
      FROM purchase_invoice_lines l INNER JOIN purchase_invoices pi ON pi.id = l.purchase_invoice_id INNER JOIN accounts a ON a.id = l.expense_account_id AND a.type = 'asset'
      WHERE l.item_id IS NOT NULL AND pi.document_status = 'posted'
        AND NOT (pi.total_minor > 0 AND pi.total_minor <= COALESCE((SELECT SUM(n.total_minor) FROM debit_notes n WHERE n.purchase_invoice_id = pi.id AND n.document_status = 'posted'), 0))
      GROUP BY 1, 2
    ), received AS (
      SELECT l.item_id, COALESCE(gr.purchase_order_id, pi.purchase_order_id, pi.id) AS flow, SUM(l.quantity_micros) AS micros
      FROM goods_receipt_lines l INNER JOIN goods_receipts gr ON gr.id = l.goods_receipt_id LEFT JOIN purchase_invoices pi ON pi.id = gr.purchase_invoice_id AND pi.document_status = 'posted'
      WHERE l.item_id IS NOT NULL AND gr.document_status = 'posted' GROUP BY 1, 2
    )
    UPDATE inventory_items SET track_stock = 1 WHERE item_type <> 'S' AND track_stock = 0 AND EXISTS (SELECT 1 FROM billed b
      WHERE b.item_id = inventory_items.id AND b.micros > COALESCE((SELECT r.micros FROM received r WHERE r.item_id = b.item_id AND r.flow = b.flow), 0));`);
}

/**
 * Employees (2026-12-30). No figure of a payslip changes.
 *  - employee_leave takes maternity, parental, bereavement and study leave.
 *  - payslip_items.rate_basis_points: what an hour of overtime is worth, times
 *    the hour of the basic salary (12500 is 1.25). "Overtime Pay" is called
 *    Overtime, unless it was renamed, and night and rest day or holiday
 *    overtime stand beside it, on the same account. Hours go into the
 *    quantity_micros that month entries and payslip lines have already; an
 *    amount typed before stays an amount.
 *  - employee_salaries.take_back: what payslips already posted paid above the
 *    salary comes off the next ones. Off for every salary there is.
 */
export function finishEmployees(sqlite: Database.Database) {
  const leave = sqlite.prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'employee_leave'").pluck().get() as string;
  if (!leave.includes("'maternity'")) {
    // A check can't be changed: the table is made again. Nothing refers to it.
    sqlite.exec(`
      CREATE TABLE "employee_leave_new" (
        "id" TEXT PRIMARY KEY NOT NULL,
        "employee_id" TEXT NOT NULL REFERENCES "employees"("id") ON DELETE CASCADE,
        "type" TEXT NOT NULL CHECK (type IN ('annual', 'sick', 'unpaid', 'maternity', 'parental', 'bereavement', 'study', 'other', 'balance')),
        "from_date" TEXT NOT NULL,
        "to_date" TEXT NOT NULL,
        "days_micros" INTEGER NOT NULL,
        "notes" TEXT,
        "created_by" TEXT NOT NULL,
        "created_at" TEXT NOT NULL,
        "updated_at" TEXT NOT NULL
      );
      INSERT INTO "employee_leave_new" (id, employee_id, type, from_date, to_date, days_micros, notes, created_by, created_at, updated_at)
        SELECT id, employee_id, type, from_date, to_date, days_micros, notes, created_by, created_at, updated_at FROM "employee_leave" ORDER BY rowid;
      DROP TABLE "employee_leave";
      ALTER TABLE "employee_leave_new" RENAME TO "employee_leave";
      CREATE INDEX "employee_leave_employee_idx" ON "employee_leave" ("employee_id", "from_date");
      CREATE INDEX "employee_leave_type_date_idx" ON "employee_leave" ("type", "to_date");
    `);
  }

  addColumnIfMissing(sqlite, "employee_salaries", "take_back", "INTEGER NOT NULL DEFAULT 0 CHECK (take_back IN (0, 1))");
  addColumnIfMissing(sqlite, "payslip_items", "rate_basis_points", "INTEGER");
  const now = new Date().toISOString();
  const overtime = sqlite.prepare("SELECT id, name, position FROM payslip_items WHERE kind = 'overtime' ORDER BY id = 'item-overtime-pay' DESC, rowid LIMIT 1").get() as { id: string; name: string; position: number } | undefined;
  if (overtime) {
    const isTaken = sqlite.prepare("SELECT 1 FROM payslip_items WHERE type = 'earnings' AND lower(name) = lower(?)").pluck();
    if (overtime.name === "Overtime Pay" && !isTaken.get("Overtime")) sqlite.prepare("UPDATE payslip_items SET name = 'Overtime' WHERE id = ?").run(overtime.id);
    const more = [["item-overtime-night", "Night Overtime"], ["item-overtime-rest-day", "Rest Day / Holiday Overtime"]] as const;
    const exists = sqlite.prepare("SELECT 1 FROM payslip_items WHERE id = ?").pluck();
    const missing = more.filter(([id]) => !exists.get(id));
    if (missing.length) sqlite.prepare("UPDATE payslip_items SET position = position + ? WHERE type = 'earnings' AND position > ?").run(missing.length, overtime.position);
    for (const [index, [id, name]] of missing.entries()) {
      sqlite.prepare(`INSERT INTO payslip_items (id, name, type, account_id, kind, is_variable, is_active, position, created_at, updated_at)
        SELECT ?, ?, 'earnings', account_id, 'overtime', 1, is_active, ?, ?, ? FROM payslip_items WHERE id = ?`).run(id, isTaken.get(name) ? `${name} (hours)` : name, overtime.position + index + 1, now, now, overtime.id);
    }
    sqlite.exec("UPDATE payslip_items SET kind = 'overtime', is_variable = 1 WHERE id IN ('item-overtime-night', 'item-overtime-rest-day') AND kind IS NULL");
    sqlite.exec("UPDATE payslip_items SET rate_basis_points = CASE WHEN id IN ('item-overtime-night', 'item-overtime-rest-day') THEN 15000 ELSE 12500 END WHERE kind = 'overtime' AND rate_basis_points IS NULL");
  }
}

/**
 * v95 (one form for receipts and payments, 2026-12-28):
 *  - A refund can pay back several credits: what it takes from each receipt,
 *    payment or note moves to `customer_refund_lines` / `supplier_refund_lines`
 *    (every existing refund gets its one line), and it can be a draft or wait
 *    for approval. Refunds are numbered from the numbering settings, going on
 *    after the numbers used so far.
 *  - Money in and money out can name who it is from or for.
 *  - A bill can be re-issued as a sales invoice can: it remembers which bill it
 *    replaces and why that one was voided.
 *  - Payroll entries stop naming people (`clearNamesFromPayrollEntries`).
 * No invoice or credit note row changes, so the e-invoice locks do not apply.
 */
export function migrateRefundDocuments(sqlite: Database.Database) {
  const sides = [
    { side: "customer", party: "customers", note: ["credit_note_id", "sales_credit_notes"], payment: ["receipt_id", "receipts"], prefix: "CRF-" },
    { side: "supplier", party: "suppliers", note: ["debit_note_id", "debit_notes"], payment: ["supplier_payment_id", "supplier_payments"], prefix: "SRF-" },
  ] as const;
  for (const { side, party, note, payment, prefix } of sides) {
    const table = `${side}_refunds`;
    const lines = `${side}_refund_lines`;
    const kept = `id, refund_number, ${side}_id, date, bank_account_id, amount_minor, currency_code, exchange_rate_to_base, exchange_rate_date, exchange_rate_source,
      base_amount_minor, released_carrying_amount_minor, realized_fx_amount_minor, reference, description, document_status, created_by, created_at, posted_at, voided_at`;
    if (!sqlite.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(lines)) {
      sqlite.exec(`
        CREATE TABLE ${table}_v95 (
          id TEXT PRIMARY KEY NOT NULL,
          refund_number TEXT NOT NULL,
          ${side}_id TEXT NOT NULL REFERENCES ${party}(id),
          date TEXT NOT NULL,
          bank_account_id TEXT NOT NULL REFERENCES accounts(id),
          amount_minor INTEGER NOT NULL CHECK (amount_minor > 0),
          currency_code TEXT NOT NULL REFERENCES currencies(code),
          exchange_rate_to_base TEXT NOT NULL DEFAULT '1',
          exchange_rate_date TEXT NOT NULL,
          exchange_rate_source TEXT NOT NULL DEFAULT 'Base',
          base_amount_minor INTEGER NOT NULL,
          released_carrying_amount_minor INTEGER NOT NULL,
          realized_fx_amount_minor INTEGER NOT NULL DEFAULT 0,
          reference TEXT,
          description TEXT,
          document_status TEXT NOT NULL DEFAULT 'posted' CHECK (document_status IN ('draft', 'pending_approval', 'posted', 'void')),
          created_by TEXT NOT NULL,
          created_at TEXT NOT NULL,
          posted_at TEXT,
          voided_at TEXT
        );
        INSERT INTO ${table}_v95 (${kept}) SELECT ${kept} FROM ${table} ORDER BY rowid;
        CREATE TEMP TABLE ${lines}_v95 AS SELECT id, ${note[0]}, ${payment[0]}, amount_minor, released_carrying_amount_minor, realized_fx_amount_minor FROM ${table};
        DROP TABLE ${table};
        ALTER TABLE ${table}_v95 RENAME TO ${table};
        CREATE UNIQUE INDEX ${side}_refund_number_idx ON ${table}(refund_number);
        CREATE INDEX ${side}_refund_${side}_idx ON ${table}(${side}_id);
        CREATE INDEX ${side}_refund_status_date_idx ON ${table}(document_status, date);
        CREATE TABLE ${lines} (
          id TEXT PRIMARY KEY NOT NULL,
          refund_id TEXT NOT NULL REFERENCES ${table}(id) ON DELETE CASCADE,
          ${note[0]} TEXT REFERENCES ${note[1]}(id),
          ${payment[0]} TEXT REFERENCES ${payment[1]}(id),
          amount_minor INTEGER NOT NULL CHECK (amount_minor > 0),
          released_carrying_amount_minor INTEGER NOT NULL,
          realized_fx_amount_minor INTEGER NOT NULL DEFAULT 0,
          position INTEGER NOT NULL,
          CHECK ((${note[0]} IS NULL) <> (${payment[0]} IS NULL))
        );
        INSERT INTO ${lines} (id, refund_id, ${note[0]}, ${payment[0]}, amount_minor, released_carrying_amount_minor, realized_fx_amount_minor, position)
          SELECT id || '-1', id, ${note[0]}, ${payment[0]}, amount_minor, released_carrying_amount_minor, realized_fx_amount_minor, 1 FROM ${lines}_v95;
        DROP TABLE ${lines}_v95;
        CREATE UNIQUE INDEX ${side}_refund_line_note_idx ON ${lines}(refund_id, ${note[0]}) WHERE ${note[0]} IS NOT NULL;
        CREATE UNIQUE INDEX ${side}_refund_line_payment_idx ON ${lines}(refund_id, ${payment[0]}) WHERE ${payment[0]} IS NOT NULL;
        CREATE INDEX ${side}_refund_line_note_source_idx ON ${lines}(${note[0]}) WHERE ${note[0]} IS NOT NULL;
        CREATE INDEX ${side}_refund_line_payment_source_idx ON ${lines}(${payment[0]}) WHERE ${payment[0]} IS NOT NULL;
      `);
    }
    addColumnIfMissing(sqlite, "business_accounting_settings", `${side}_refund_prefix`, `TEXT NOT NULL DEFAULT '${prefix}'`);
    addColumnIfMissing(sqlite, "business_accounting_settings", `${side}_refund_next_number`, "INTEGER NOT NULL DEFAULT 1");
    addColumnIfMissing(sqlite, "business_accounting_settings", `${side}_refund_padding`, "INTEGER NOT NULL DEFAULT 4");
    sqlite.prepare(`UPDATE business_accounting_settings SET ${side}_refund_next_number =
      1 + COALESCE((SELECT MAX(CAST(substr(refund_number, ?) AS INTEGER)) FROM ${table} WHERE substr(refund_number, 1, ?) = ?), 0)`).run(prefix.length + 1, prefix.length, prefix);
  }
  addColumnIfMissing(sqlite, "bank_transactions", "contact_name", "TEXT");
  addColumnIfMissing(sqlite, "purchase_invoices", "replaces_invoice_id", "TEXT");
  addColumnIfMissing(sqlite, "purchase_invoices", "void_reason", "TEXT");
  sqlite.exec("CREATE INDEX IF NOT EXISTS purchase_invoice_replaces_idx ON purchase_invoices (replaces_invoice_id) WHERE replaces_invoice_id IS NOT NULL");
  clearNamesFromPayrollEntries(sqlite);
}

/**
 * Payroll entries posted before v95 say who earned what: by full name until
 * v92, by Employee ID after, and with whatever was typed on a payslip line.
 * More people read the ledger than may see salaries, so these texts become what
 * the app writes now, the document's number and the pay item's own name.
 * Only texts change: no date, account, amount or line.
 */
function clearNamesFromPayrollEntries(sqlite: Database.Database) {
  const PAYROLL = "(je.source_type LIKE 'payslip%' OR je.source_type LIKE 'employee_advance%' OR je.source_type LIKE 'salary_payment%' OR je.source_type LIKE 'gratuity_accrual%')";
  const numbers = (sql: string) => new Map((sqlite.prepare(sql).all() as { id: string; number: string }[]).map((row) => [row.id, row.number]));
  const payslips = numbers("SELECT id, payslip_number AS number FROM payslips");
  const advances = numbers("SELECT id, advance_number AS number FROM employee_advances UNION ALL SELECT r.id, a.advance_number FROM employee_advance_repayments r INNER JOIN employee_advances a ON a.id = r.advance_id");
  const documents = new Set([...payslips.values(), ...advances.values()]);
  // "Payroll Deductions" is what the Manager.io import calls the ones it brings in.
  const items = sqlite.prepare("SELECT name, type FROM (SELECT name, type FROM payslip_items UNION SELECT 'Payroll Deductions', 'deduction') ORDER BY length(name) DESC").all() as { name: string; type: string }[];
  const payslipLines = new Map<string, { type: string; description: string; item: string }[]>();
  for (const { payslipId, ...line } of sqlite.prepare("SELECT l.payslip_id AS payslipId, l.type, l.description, i.name AS item FROM payslip_lines l INNER JOIN payslip_items i ON i.id = l.item_id ORDER BY length(l.description) DESC").all() as { payslipId: string; type: string; description: string; item: string }[]) {
    payslipLines.set(payslipId, [...(payslipLines.get(payslipId) ?? []), line]);
  }
  // An edited document's earlier entries carry its id and a revision.
  const documentId = (sourceId: string) => sourceId.replace(/:\d+$/, "");
  /** "PS-0001 (EMP-0001)" → "PS-0001": the longest number that exists, for prefixes with a bracket of their own. */
  const numberOf = (text: string) => {
    for (let end = text.length; end > 0; end = text.lastIndexOf(" (", end - 1)) if (documents.has(text.slice(0, end))) return text.slice(0, end);
    return text.split(" (")[0];
  };
  const payItem = (sourceId: string, type: string, text: string) =>
    payslipLines.get(documentId(sourceId))?.find((line) => line.type === type && text.startsWith(`${line.description} (`))?.item
    // The payslip was changed since: what the app writes itself starts with the item's name.
    ?? items.find(({ name, type: itemType }) => itemType === type && text.startsWith(name) && !/^[\p{L}\p{N}]/u.test(text.slice(name.length)))?.name
    ?? (type === "earnings" ? "Other pay" : "Other deduction");
  const lineText = (sourceId: string, text: string) => {
    const [, sign, pay] = /^\[(Earnings|Deduction)\] ([\s\S]*)$/.exec(text) ?? [];
    if (sign) {
      const provision = / - (?:from EOSB provision|in excess of provision)$/.exec(pay)?.[0] ?? "";
      return `[${sign}] ${payItem(sourceId, sign.toLowerCase(), pay)} (${payslips.get(documentId(sourceId)) ?? "payslip"})${provision}`;
    }
    if (text.startsWith("Net Salary Payable (")) return `Net Salary Payable (${payslips.get(documentId(sourceId)) ?? "payslip"})`;
    const [, start, number] = /^(Salary paid |Advance |Repayment of (?!employee advance ))([\s\S]*)$/.exec(text) ?? [];
    if (start) return `${start}${numberOf(number)}`;
    return /^(?:Gratuity accrual|EOSB provision)(?: released)? \d{4}-\d{2}(?=: )/.exec(text)?.[0] ?? text;
  };
  const setLine = sqlite.prepare("UPDATE journal_lines SET description = ? WHERE id = ?");
  for (const line of sqlite.prepare(`SELECT jl.id, jl.description, je.source_id AS sourceId FROM journal_lines jl INNER JOIN journal_entries je ON je.id = jl.journal_entry_id WHERE ${PAYROLL}`).all() as { id: string; description: string; sourceId: string }[]) {
    const reversal = line.description.startsWith("Reversal: ") ? "Reversal: " : "";
    const text = reversal + lineText(line.sourceId, line.description.slice(reversal.length));
    if (text !== line.description) setLine.run(text, line.id);
  }
  const setEntry = sqlite.prepare("UPDATE journal_entries SET description = ? WHERE id = ?");
  for (const entry of sqlite.prepare(`SELECT je.id, je.description, je.source_id AS sourceId FROM journal_entries je WHERE je.source_type IN ('payslip', 'payslip_superseded', 'payslip_void')`).all() as { id: string; description: string; sourceId: string }[]) {
    const number = payslips.get(documentId(entry.sourceId)) ?? "payslip";
    const [month, superseded] = [/, [A-Z][a-z]+ \d{4}(?=$| \(superseded )/, / \(superseded by amendment \d+\)$/].map((part) => part.exec(entry.description)?.[0] ?? "");
    const text = entry.description.startsWith("Payroll: ") ? `Payroll: ${number}${month}${superseded}` : entry.description.startsWith("Reverse Payslip ") ? `Reverse Payslip ${number}` : entry.description;
    if (text !== entry.description) setEntry.run(text, entry.id);
  }
}

/**
 * v88 (e-invoicing for more cases, 2026-12-23):
 *  - einvoice_documents.not_applicable_code says why a document has no
 *    e-invoice, filled from the reason text. `unsupported` ones still need an
 *    e-invoice, so the check job is queued to look at them again.
 *  - tax_codes.is_export marks a zero-rated sales code as an export (owner
 *    decision): existing codes stay unticked. A business that has not started
 *    yet (no customers) and still has the seeded "Zero Rated" code gets a
 *    "Zero Rated Export" code beside it, so new businesses start with one.
 *  - customers.einvoice_delivery keeps two choices, on the UAE network or not:
 *    "deemed supply" and "export, buyer not on Peppol" become "not on the
 *    network" (each change in data_migration_log). The column's CHECK still
 *    allows the old values; nothing sets them any more.
 *  - customers.einvoice_same_tax_group: no e-invoice between members of one
 *    Tax Group (Ministerial Decision 269 of 2026).
 *  - business_einvoice_settings.seller_tin: the TIN of a business that is not
 *    VAT registered (its own field; endpoint_identifier stays the VAT group
 *    address override).
 * Only einvoice_documents, tax_codes and customers are touched, and of
 * einvoice_documents only rows that are NotApplicable: no invoice or credit
 * note row changes, so the e-invoice locks do not apply.
 */
export function migrateEInvoiceCases(sqlite: Database.Database) {
  const now = new Date().toISOString();
  addColumnIfMissing(sqlite, "einvoice_documents", "not_applicable_code",
    "TEXT CHECK (not_applicable_code IS NULL OR not_applicable_code IN ('consumer', 'individual', 'before_start', 'voided', 'off', 'excluded', 'unsupported'))");
  sqlite.exec(`
    UPDATE einvoice_documents SET not_applicable_code = CASE
      WHEN not_applicable_reason LIKE 'Consumer (B2C)%' THEN 'consumer'
      WHEN not_applicable_reason LIKE 'No e-invoice needed: the seller is an individual%' THEN 'individual'
      WHEN not_applicable_reason LIKE 'Dated before %' THEN 'before_start'
      WHEN not_applicable_reason = 'Document voided.' THEN 'voided'
      WHEN not_applicable_reason = 'E-invoicing is turned off.' THEN 'off'
      WHEN not_applicable_reason LIKE 'Not supported yet:%' THEN 'unsupported'
      ELSE NULL END
    WHERE status = 'NotApplicable' AND not_applicable_code IS NULL;
  `);
  const unsupported = sqlite.prepare("SELECT 1 FROM einvoice_documents WHERE status = 'NotApplicable' AND not_applicable_code = 'unsupported' LIMIT 1").get();
  const refreshWaiting = sqlite.prepare("SELECT 1 FROM background_jobs WHERE kind = 'einvoice.refresh' AND dedupe_key = 'all' AND status IN ('pending', 'running', 'failed')").get();
  if (unsupported && !refreshWaiting) {
    sqlite.prepare(`
      INSERT INTO background_jobs (id, kind, payload_json, dedupe_key, status, run_at, max_attempts, created_at, updated_at)
      VALUES (?, 'einvoice.refresh', '{}', 'all', 'pending', ?, 8, ?, ?)
    `).run(randomUUID(), now, now, now);
  }

  addColumnIfMissing(sqlite, "tax_codes", "is_export", "INTEGER NOT NULL DEFAULT 0 CHECK (is_export IN (0, 1))");
  const notStarted = !sqlite.prepare("SELECT 1 FROM customers LIMIT 1").get();
  if (notStarted) {
    sqlite.exec(`
      INSERT OR IGNORE INTO tax_codes (id, name, rate_basis_points, sales_tax_account_id, is_active, created_at, updated_at, purchase_tax_account_id, direction, vat_category, is_recoverable, exemption_reason_code, is_export)
      SELECT 'tax-zero-rated-export-sales', 'Zero Rated Export', 0, NULL, 1, created_at, updated_at, NULL, 'sales', 'zero_rated', 0, NULL, 1
      FROM tax_codes
      WHERE id = 'tax-zero-rated-sales' AND name = 'Zero Rated' AND vat_category = 'zero_rated' AND is_active = 1
        AND NOT EXISTS (SELECT 1 FROM tax_codes WHERE LOWER(name) = 'zero rated export');
    `);
  }

  addColumnIfMissing(sqlite, "business_einvoice_settings", "seller_tin", "TEXT");
  addColumnIfMissing(sqlite, "customers", "einvoice_same_tax_group", "INTEGER NOT NULL DEFAULT 0 CHECK (einvoice_same_tax_group IN (0, 1))");
  const moved = sqlite.prepare("SELECT id, einvoice_delivery AS delivery FROM customers WHERE einvoice_delivery IN ('deemed_supply', 'export_not_on_peppol')").all() as { id: string; delivery: string }[];
  const log = sqlite.prepare(`
    INSERT INTO data_migration_log (migration_version, entity_type, entity_id, field, kept_value, dropped_value, note, created_at)
    VALUES (88, 'customer', ?, 'einvoice_delivery', 'not_on_einvoicing', ?, ?, ?)
  `);
  const setDelivery = sqlite.prepare("UPDATE customers SET einvoice_delivery = 'not_on_einvoicing', updated_at = ? WHERE id = ?");
  for (const row of moved) {
    setDelivery.run(now, row.id);
    log.run(row.id, row.delivery, row.delivery === "export_not_on_peppol"
      ? "Export is marked on the zero-rated tax code of the sale, not on the customer; the customer is not on the network."
      : "Deemed supplies are not e-invoiced here; the customer is not on the network.", now);
  }
}

/**
 * v87: a journal entry remembers the VAT period it clears, one live entry per
 * period. Statements of account have templates of their own: they start on the
 * one they printed with, the sales invoice's default, where that template is
 * offered for all documents. No invoice or credit note row is touched, so the
 * e-invoice locks do not apply.
 */
export function migrateVatClearingAndStatementTemplates(sqlite: Database.Database) {
  addColumnIfMissing(sqlite, "manual_journals", "vat_period_id", 'TEXT REFERENCES "vat_periods"("id")');
  sqlite.exec(`
    CREATE UNIQUE INDEX IF NOT EXISTS "manual_journal_vat_period_idx" ON "manual_journals" ("vat_period_id") WHERE vat_period_id IS NOT NULL AND document_status <> 'void';
    INSERT OR IGNORE INTO "document_template_defaults" ("document_type", "template_id", "updated_at")
      SELECT statement."type", d."template_id", d."updated_at"
      FROM "document_template_defaults" d
      INNER JOIN "document_templates" t ON t."id" = d."template_id" AND t."document_types" = '[]'
      CROSS JOIN (SELECT 'customer-statement' AS "type" UNION ALL SELECT 'supplier-statement') statement
      WHERE d."document_type" = 'sales-invoice';
  `);
}

function addColumnIfMissing(sqlite: Database.Database, table: string, column: string, definition: string) {
  const columns = sqlite.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[];
  if (!columns.some((entry) => entry.name === column)) sqlite.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`);
}

/** v104: documents that wait for an approval become drafts again (nothing of them was posted), and the tables of the approval process go. */
export function removeApprovals(sqlite: Database.Database) {
  for (const [table, column] of [
    ["sales_invoices", "document_status"], ["purchase_invoices", "document_status"], ["purchase_orders", "status"],
    ["receipts", "document_status"], ["supplier_payments", "document_status"], ["customer_refunds", "document_status"], ["supplier_refunds", "document_status"],
  ]) sqlite.exec(`UPDATE ${table} SET ${column} = 'draft' WHERE ${column} = 'pending_approval'`);
  for (const table of ["approval_rules", "approval_requests", "notifications"]) sqlite.exec(`DROP TABLE IF EXISTS ${table}`);
}

/** v105: the tables prepared for receiving e-invoices, which nothing ever wrote to. Receiving is built anew with the provider that is chosen. */
export function removeUnusedInboundTables(sqlite: Database.Database) {
  sqlite.exec("DROP INDEX IF EXISTS purchase_invoice_inbound_source_idx");
  if ((sqlite.pragma("table_info(purchase_invoices)") as { name: string }[]).some((column) => column.name === "inbound_einvoice_document_id")) sqlite.exec("ALTER TABLE purchase_invoices DROP COLUMN inbound_einvoice_document_id");
  for (const table of ["inbound_einvoice_events", "inbound_einvoice_lines", "supplier_einvoice_identities", "supplier_item_mappings", "inbound_einvoice_documents"]) sqlite.exec(`DROP TABLE IF EXISTS ${table}`);
}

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
