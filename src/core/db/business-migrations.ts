import "server-only";

import type Database from "better-sqlite3";
import { randomUUID } from "node:crypto";
import { plainTextToRichDoc } from "@/modules/document-sections/rich-text";
import { termsSectionsToPlainText, type DocumentTermsSection } from "@/modules/document-sections/sections";
import { runMigrations, type SqliteMigration } from "./migrations/runner";
import { detectAndValidateBusinessBaseline } from "./migrations/business-baseline";

const PHASE_0_SCHEMA = `
  CREATE TABLE IF NOT EXISTS "customers" (
    "id" TEXT PRIMARY KEY NOT NULL,
    "name" TEXT NOT NULL,
    "email" TEXT,
    "phone" TEXT,
    "tax_reference" TEXT,
    "status" TEXT NOT NULL DEFAULT 'active' CHECK ("status" IN ('active', 'archived')),
    "created_at" TEXT NOT NULL,
    "updated_at" TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS "sales_invoices" (
    "id" TEXT PRIMARY KEY NOT NULL,
    "invoice_number" TEXT NOT NULL UNIQUE,
    "customer_id" TEXT NOT NULL REFERENCES "customers"("id"),
    "invoice_date" TEXT NOT NULL,
    "due_date" TEXT NOT NULL,
    "reference" TEXT,
    "status" TEXT NOT NULL DEFAULT 'draft'
      CHECK ("status" IN ('draft', 'sent', 'partial', 'paid', 'overdue')),
    "subtotal_minor" INTEGER NOT NULL,
    "tax_minor" INTEGER NOT NULL,
    "total_minor" INTEGER NOT NULL,
    "created_by" TEXT NOT NULL,
    "created_at" TEXT NOT NULL,
    "updated_at" TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS "invoice_customer_idx" ON "sales_invoices" ("customer_id");
  CREATE TABLE IF NOT EXISTS "sales_invoice_lines" (
    "id" TEXT PRIMARY KEY NOT NULL,
    "invoice_id" TEXT NOT NULL REFERENCES "sales_invoices"("id") ON DELETE CASCADE,
    "description" TEXT NOT NULL,
    "quantity" REAL NOT NULL,
    "rate_minor" INTEGER NOT NULL,
    "tax_rate" REAL NOT NULL,
    "position" INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS "invoice_lines_invoice_idx" ON "sales_invoice_lines" ("invoice_id");
  CREATE TABLE IF NOT EXISTS "document_templates" (
    "id" TEXT PRIMARY KEY NOT NULL,
    "document_type" TEXT NOT NULL UNIQUE,
    "name" TEXT NOT NULL,
    "template_json" TEXT NOT NULL,
    "updated_at" TEXT NOT NULL
  );
`;

const PHASE_1_SCHEMA = `
  CREATE TABLE "accounts" (
    "id" TEXT PRIMARY KEY NOT NULL,
    "code" TEXT NOT NULL UNIQUE,
    "name" TEXT NOT NULL,
    "type" TEXT NOT NULL CHECK ("type" IN ('asset', 'liability', 'equity', 'income', 'expense')),
    "subtype" TEXT NOT NULL,
    "is_system" INTEGER NOT NULL DEFAULT 0,
    "is_active" INTEGER NOT NULL DEFAULT 1,
    "created_at" TEXT NOT NULL,
    "updated_at" TEXT NOT NULL
  );
  CREATE TABLE "tax_codes" (
    "id" TEXT PRIMARY KEY NOT NULL,
    "name" TEXT NOT NULL,
    "rate_basis_points" INTEGER NOT NULL CHECK ("rate_basis_points" >= 0 AND "rate_basis_points" <= 10000),
    "sales_tax_account_id" TEXT REFERENCES "accounts"("id"),
    "is_active" INTEGER NOT NULL DEFAULT 1,
    "created_at" TEXT NOT NULL,
    "updated_at" TEXT NOT NULL
  );
  CREATE TABLE "business_accounting_settings" (
    "id" TEXT PRIMARY KEY NOT NULL,
    "accounts_receivable_account_id" TEXT NOT NULL REFERENCES "accounts"("id"),
    "default_sales_account_id" TEXT NOT NULL REFERENCES "accounts"("id"),
    "default_bank_account_id" TEXT NOT NULL REFERENCES "accounts"("id"),
    "vat_output_account_id" TEXT NOT NULL REFERENCES "accounts"("id"),
    "invoice_prefix" TEXT NOT NULL,
    "invoice_next_number" INTEGER NOT NULL CHECK ("invoice_next_number" > 0),
    "invoice_padding" INTEGER NOT NULL CHECK ("invoice_padding" BETWEEN 1 AND 10),
    "receipt_prefix" TEXT NOT NULL,
    "receipt_next_number" INTEGER NOT NULL CHECK ("receipt_next_number" > 0),
    "journal_prefix" TEXT NOT NULL,
    "journal_next_number" INTEGER NOT NULL CHECK ("journal_next_number" > 0),
    "created_at" TEXT NOT NULL,
    "updated_at" TEXT NOT NULL
  );
  CREATE TABLE "sales_invoices" (
    "id" TEXT PRIMARY KEY NOT NULL,
    "invoice_number" TEXT NOT NULL UNIQUE,
    "customer_id" TEXT NOT NULL REFERENCES "customers"("id"),
    "invoice_date" TEXT NOT NULL,
    "due_date" TEXT NOT NULL,
    "reference" TEXT,
    "document_status" TEXT NOT NULL DEFAULT 'draft'
      CHECK ("document_status" IN ('draft', 'posted', 'void')),
    "subtotal_minor" INTEGER NOT NULL CHECK ("subtotal_minor" >= 0),
    "tax_minor" INTEGER NOT NULL CHECK ("tax_minor" >= 0),
    "total_minor" INTEGER NOT NULL CHECK ("total_minor" >= 0),
    "created_by" TEXT NOT NULL,
    "created_at" TEXT NOT NULL,
    "updated_at" TEXT NOT NULL,
    "posted_at" TEXT,
    "voided_at" TEXT
  );
  CREATE UNIQUE INDEX "sales_invoice_number_idx" ON "sales_invoices" ("invoice_number");
  CREATE INDEX "sales_invoice_customer_idx" ON "sales_invoices" ("customer_id");
  CREATE TABLE "sales_invoice_lines" (
    "id" TEXT PRIMARY KEY NOT NULL,
    "invoice_id" TEXT NOT NULL REFERENCES "sales_invoices"("id") ON DELETE CASCADE,
    "description" TEXT NOT NULL,
    "quantity_micros" INTEGER NOT NULL CHECK ("quantity_micros" > 0),
    "unit_price_minor" INTEGER NOT NULL CHECK ("unit_price_minor" >= 0),
    "sales_account_id" TEXT NOT NULL REFERENCES "accounts"("id"),
    "tax_code_id" TEXT NOT NULL REFERENCES "tax_codes"("id"),
    "net_amount_minor" INTEGER NOT NULL CHECK ("net_amount_minor" >= 0),
    "tax_amount_minor" INTEGER NOT NULL CHECK ("tax_amount_minor" >= 0),
    "gross_amount_minor" INTEGER NOT NULL CHECK ("gross_amount_minor" >= 0),
    "position" INTEGER NOT NULL
  );
  CREATE INDEX "sales_invoice_lines_invoice_idx" ON "sales_invoice_lines" ("invoice_id");
  CREATE TABLE "journal_entries" (
    "id" TEXT PRIMARY KEY NOT NULL,
    "entry_number" TEXT NOT NULL UNIQUE,
    "date" TEXT NOT NULL,
    "source_type" TEXT NOT NULL,
    "source_id" TEXT NOT NULL,
    "description" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'posted' CHECK ("status" = 'posted'),
    "created_at" TEXT NOT NULL,
    "posted_at" TEXT NOT NULL,
    UNIQUE ("source_type", "source_id")
  );
  CREATE INDEX "journal_date_idx" ON "journal_entries" ("date");
  CREATE TABLE "journal_lines" (
    "id" TEXT PRIMARY KEY NOT NULL,
    "journal_entry_id" TEXT NOT NULL REFERENCES "journal_entries"("id") ON DELETE CASCADE,
    "account_id" TEXT NOT NULL REFERENCES "accounts"("id"),
    "description" TEXT NOT NULL,
    "debit_minor" INTEGER NOT NULL DEFAULT 0,
    "credit_minor" INTEGER NOT NULL DEFAULT 0,
    "customer_id" TEXT REFERENCES "customers"("id"),
    "reference" TEXT,
    "position" INTEGER NOT NULL,
    CHECK ("debit_minor" >= 0 AND "credit_minor" >= 0),
    CHECK (("debit_minor" > 0 AND "credit_minor" = 0) OR ("credit_minor" > 0 AND "debit_minor" = 0))
  );
  CREATE INDEX "journal_lines_entry_idx" ON "journal_lines" ("journal_entry_id");
  CREATE INDEX "journal_lines_account_idx" ON "journal_lines" ("account_id");
  CREATE INDEX "journal_lines_customer_idx" ON "journal_lines" ("customer_id");
  CREATE TABLE "receipts" (
    "id" TEXT PRIMARY KEY NOT NULL,
    "receipt_number" TEXT NOT NULL UNIQUE,
    "customer_id" TEXT NOT NULL REFERENCES "customers"("id"),
    "date" TEXT NOT NULL,
    "bank_account_id" TEXT NOT NULL REFERENCES "accounts"("id"),
    "amount_minor" INTEGER NOT NULL CHECK ("amount_minor" > 0),
    "reference" TEXT,
    "description" TEXT,
    "document_status" TEXT NOT NULL DEFAULT 'posted' CHECK ("document_status" IN ('posted', 'void')),
    "created_by" TEXT NOT NULL,
    "created_at" TEXT NOT NULL,
    "posted_at" TEXT NOT NULL,
    "voided_at" TEXT
  );
  CREATE INDEX "receipt_customer_idx" ON "receipts" ("customer_id");
  CREATE TABLE "receipt_allocations" (
    "id" TEXT PRIMARY KEY NOT NULL,
    "receipt_id" TEXT NOT NULL REFERENCES "receipts"("id") ON DELETE CASCADE,
    "sales_invoice_id" TEXT NOT NULL REFERENCES "sales_invoices"("id"),
    "amount_minor" INTEGER NOT NULL CHECK ("amount_minor" > 0),
    UNIQUE ("receipt_id", "sales_invoice_id")
  );
  CREATE INDEX "receipt_allocation_invoice_idx" ON "receipt_allocations" ("sales_invoice_id");
`;

type LegacyInvoice = {
  id: string;
  invoice_number: string;
  customer_id: string;
  invoice_date: string;
  due_date: string;
  reference: string | null;
  created_by: string;
  created_at: string;
  updated_at: string;
};

type LegacyLine = {
  id: string;
  invoice_id: string;
  description: string;
  quantity: number;
  rate_minor: number;
  tax_rate: number;
  position: number;
};

function createPhase0Baseline(sqlite: Database.Database) {
  sqlite.exec(PHASE_0_SCHEMA);
}

function seedDefaultAccounts(sqlite: Database.Database, now: string) {
  const rows = [
    ["acct-cash-1000", "1000", "Cash", "asset", "cash", 0],
    ["acct-bank-1010", "1010", "Bank", "asset", "bank", 1],
    ["acct-ar-1100", "1100", "Accounts Receivable", "asset", "accounts_receivable", 1],
    ["acct-current-assets-1200", "1200", "Other Current Assets", "asset", "current_asset", 0],
    ["acct-fixed-assets-1500", "1500", "Fixed Assets", "asset", "fixed_asset", 0],
    ["acct-ap-2000", "2000", "Accounts Payable", "liability", "accounts_payable", 0],
    ["acct-vat-payable-2100", "2100", "VAT Payable", "liability", "tax_payable", 1],
    ["acct-equity-3000", "3000", "Owner's Equity / Retained Earnings", "equity", "equity", 0],
    ["acct-sales-4000", "4000", "Sales", "income", "sales", 1],
    ["acct-other-income-4100", "4100", "Other Income", "income", "other_income", 0],
    ["acct-cost-sales-5000", "5000", "Cost of Sales", "expense", "cost_of_sales", 0],
    ["acct-operating-expenses-6000", "6000", "Operating Expenses", "expense", "operating_expense", 0],
  ] as const;
  const insert = sqlite.prepare(`
    INSERT INTO accounts
      (id, code, name, type, subtype, is_system, is_active, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, 1, ?, ?)
  `);
  for (const row of rows) insert.run(...row, now, now);
}

function upgradeToPhase1(sqlite: Database.Database) {
  const legacyInvoices = sqlite.prepare("SELECT * FROM sales_invoices").all() as LegacyInvoice[];
  const legacyLines = sqlite
    .prepare("SELECT * FROM sales_invoice_lines ORDER BY invoice_id, position")
    .all() as LegacyLine[];
  const now = new Date().toISOString();

  sqlite.exec(`
        ALTER TABLE "sales_invoice_lines" RENAME TO "phase0_sales_invoice_lines";
        ALTER TABLE "sales_invoices" RENAME TO "phase0_sales_invoices";
        DROP INDEX IF EXISTS "invoice_lines_invoice_idx";
        DROP INDEX IF EXISTS "invoice_customer_idx";
        ${PHASE_1_SCHEMA}
      `);
  seedDefaultAccounts(sqlite, now);
  sqlite
    .prepare(`
          INSERT INTO tax_codes
            (id, name, rate_basis_points, sales_tax_account_id, is_active, created_at, updated_at)
          VALUES
            ('tax-no-vat', 'No VAT', 0, NULL, 1, ?, ?),
            ('tax-uae-vat-5', 'UAE VAT 5%', 500, 'acct-vat-payable-2100', 1, ?, ?)
        `)
    .run(now, now, now, now);

  const largestLegacyNumber = legacyInvoices.reduce((largest, invoice) => {
    const match = invoice.invoice_number.match(/(\d+)$/);
    return Math.max(largest, match ? Number(match[1]) : 0);
  }, 0);
  sqlite
    .prepare(`
          INSERT INTO business_accounting_settings (
            id, accounts_receivable_account_id, default_sales_account_id,
            default_bank_account_id, vat_output_account_id,
            invoice_prefix, invoice_next_number, invoice_padding,
            receipt_prefix, receipt_next_number, journal_prefix, journal_next_number,
            created_at, updated_at
          ) VALUES (
            'default', 'acct-ar-1100', 'acct-sales-4000',
            'acct-bank-1010', 'acct-vat-payable-2100',
            'INV-', ?, 5, 'REC-', 1, 'JE-', 1, ?, ?
          )
        `)
    .run(largestLegacyNumber + 1, now, now);

  const insertTaxCode = sqlite.prepare(`
        INSERT OR IGNORE INTO tax_codes
          (id, name, rate_basis_points, sales_tax_account_id, is_active, created_at, updated_at)
        VALUES (?, ?, ?, 'acct-vat-payable-2100', 1, ?, ?)
      `);
  for (const rate of new Set(legacyLines.map((line) => Math.round(line.tax_rate * 100)))) {
    if (rate === 0 || rate === 500) continue;
    insertTaxCode.run(
      `tax-legacy-${rate}`,
      `Legacy VAT ${(rate / 100).toFixed(2)}%`,
      rate,
      now,
      now,
    );
  }

  const insertInvoice = sqlite.prepare(`
        INSERT INTO sales_invoices (
          id, invoice_number, customer_id, invoice_date, due_date, reference,
          document_status, subtotal_minor, tax_minor, total_minor,
          created_by, created_at, updated_at, posted_at, voided_at
        ) VALUES (?, ?, ?, ?, ?, ?, 'draft', ?, ?, ?, ?, ?, ?, NULL, NULL)
      `);
  const insertLine = sqlite.prepare(`
        INSERT INTO sales_invoice_lines (
          id, invoice_id, description, quantity_micros, unit_price_minor,
          sales_account_id, tax_code_id, net_amount_minor, tax_amount_minor,
          gross_amount_minor, position
        ) VALUES (?, ?, ?, ?, ?, 'acct-sales-4000', ?, ?, ?, ?, ?)
      `);

  for (const invoice of legacyInvoices) {
    const lines = legacyLines.filter((line) => line.invoice_id === invoice.id);
    let subtotalMinor = 0;
    let taxMinor = 0;
    for (const line of lines) {
      const quantityMicros = Math.max(1, Math.round(line.quantity * 10_000));
      const netMinor = Math.round((line.rate_minor * quantityMicros) / 10_000);
      const rateBasisPoints = Math.round(line.tax_rate * 100);
      const lineTaxMinor = Math.round((netMinor * rateBasisPoints) / 10_000);
      const taxCodeId =
        rateBasisPoints === 0
          ? "tax-no-vat"
          : rateBasisPoints === 500
            ? "tax-uae-vat-5"
            : `tax-legacy-${rateBasisPoints}`;
      insertLine.run(
        line.id,
        line.invoice_id,
        line.description,
        quantityMicros,
        line.rate_minor,
        taxCodeId,
        netMinor,
        lineTaxMinor,
        netMinor + lineTaxMinor,
        line.position,
      );
      subtotalMinor += netMinor;
      taxMinor += lineTaxMinor;
    }
    insertInvoice.run(
      invoice.id,
      invoice.invoice_number,
      invoice.customer_id,
      invoice.invoice_date,
      invoice.due_date,
      invoice.reference,
      subtotalMinor,
      taxMinor,
      subtotalMinor + taxMinor,
      invoice.created_by,
      invoice.created_at,
      invoice.updated_at,
    );
  }

  sqlite.exec(`
    DROP TABLE "phase0_sales_invoice_lines";
    DROP TABLE "phase0_sales_invoices";
  `);
}

function upgradeToPhase2(sqlite: Database.Database) {
  const now = new Date().toISOString();
  sqlite.exec(`
    CREATE TABLE "suppliers" (
      "id" TEXT PRIMARY KEY NOT NULL,
      "name" TEXT NOT NULL,
      "email" TEXT,
      "phone" TEXT,
      "tax_reference" TEXT,
      "address" TEXT,
      "notes" TEXT,
      "is_active" INTEGER NOT NULL DEFAULT 1,
      "created_at" TEXT NOT NULL,
      "updated_at" TEXT NOT NULL
    );

    INSERT OR IGNORE INTO accounts
      (id, code, name, type, subtype, is_system, is_active, created_at, updated_at)
    VALUES
      ('acct-input-vat-2110', '2110', 'VAT Recoverable / Input VAT', 'asset', 'current_asset', 1, 1, '${now}', '${now}'),
      ('acct-purchases-6100', '6100', 'General Purchases / Expenses', 'expense', 'operating_expense', 1, 1, '${now}', '${now}');
    UPDATE accounts SET is_system = 1, updated_at = '${now}' WHERE id = 'acct-ap-2000';

    ALTER TABLE tax_codes ADD COLUMN purchase_tax_account_id TEXT REFERENCES accounts(id);
    UPDATE tax_codes
      SET purchase_tax_account_id = CASE WHEN rate_basis_points > 0 THEN 'acct-input-vat-2110' ELSE NULL END,
          updated_at = '${now}';

    ALTER TABLE business_accounting_settings RENAME TO phase1_business_accounting_settings;
    CREATE TABLE "business_accounting_settings" (
      "id" TEXT PRIMARY KEY NOT NULL,
      "accounts_receivable_account_id" TEXT NOT NULL REFERENCES accounts(id),
      "default_sales_account_id" TEXT NOT NULL REFERENCES accounts(id),
      "default_bank_account_id" TEXT NOT NULL REFERENCES accounts(id),
      "vat_output_account_id" TEXT NOT NULL REFERENCES accounts(id),
      "accounts_payable_account_id" TEXT NOT NULL REFERENCES accounts(id),
      "input_vat_account_id" TEXT NOT NULL REFERENCES accounts(id),
      "default_purchase_expense_account_id" TEXT NOT NULL REFERENCES accounts(id),
      "invoice_prefix" TEXT NOT NULL,
      "invoice_next_number" INTEGER NOT NULL CHECK (invoice_next_number > 0),
      "invoice_padding" INTEGER NOT NULL CHECK (invoice_padding BETWEEN 1 AND 10),
      "receipt_prefix" TEXT NOT NULL,
      "receipt_next_number" INTEGER NOT NULL CHECK (receipt_next_number > 0),
      "credit_note_prefix" TEXT NOT NULL,
      "credit_note_next_number" INTEGER NOT NULL CHECK (credit_note_next_number > 0),
      "purchase_order_prefix" TEXT NOT NULL,
      "purchase_order_next_number" INTEGER NOT NULL CHECK (purchase_order_next_number > 0),
      "purchase_invoice_prefix" TEXT NOT NULL,
      "purchase_invoice_next_number" INTEGER NOT NULL CHECK (purchase_invoice_next_number > 0),
      "supplier_payment_prefix" TEXT NOT NULL,
      "supplier_payment_next_number" INTEGER NOT NULL CHECK (supplier_payment_next_number > 0),
      "journal_prefix" TEXT NOT NULL,
      "journal_next_number" INTEGER NOT NULL CHECK (journal_next_number > 0),
      "created_at" TEXT NOT NULL,
      "updated_at" TEXT NOT NULL
    );
    INSERT INTO business_accounting_settings (
      id, accounts_receivable_account_id, default_sales_account_id, default_bank_account_id,
      vat_output_account_id, accounts_payable_account_id, input_vat_account_id,
      default_purchase_expense_account_id, invoice_prefix, invoice_next_number, invoice_padding,
      receipt_prefix, receipt_next_number, credit_note_prefix, credit_note_next_number,
      purchase_order_prefix, purchase_order_next_number, purchase_invoice_prefix,
      purchase_invoice_next_number, supplier_payment_prefix, supplier_payment_next_number,
      journal_prefix, journal_next_number, created_at, updated_at
    )
    SELECT id, accounts_receivable_account_id, default_sales_account_id, default_bank_account_id,
      vat_output_account_id, 'acct-ap-2000', 'acct-input-vat-2110', 'acct-purchases-6100',
      invoice_prefix, invoice_next_number, invoice_padding, receipt_prefix, receipt_next_number,
      'CN-', 1, 'PO-', 1, 'PI-', 1, 'PAY-', 1,
      journal_prefix, journal_next_number, created_at, '${now}'
    FROM phase1_business_accounting_settings;
    DROP TABLE phase1_business_accounting_settings;

    CREATE TABLE "purchase_orders" (
      "id" TEXT PRIMARY KEY NOT NULL,
      "order_number" TEXT NOT NULL UNIQUE,
      "supplier_id" TEXT NOT NULL REFERENCES suppliers(id),
      "date" TEXT NOT NULL,
      "expected_date" TEXT,
      "reference" TEXT,
      "notes" TEXT,
      "status" TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'issued', 'closed', 'cancelled', 'superseded')),
      "subtotal_minor" INTEGER NOT NULL CHECK (subtotal_minor >= 0),
      "tax_minor" INTEGER NOT NULL CHECK (tax_minor >= 0),
      "total_minor" INTEGER NOT NULL CHECK (total_minor >= 0),
      "created_by" TEXT NOT NULL,
      "created_at" TEXT NOT NULL,
      "updated_at" TEXT NOT NULL,
      "issued_at" TEXT,
      "closed_at" TEXT,
      "cancelled_at" TEXT
    );
    CREATE INDEX purchase_order_supplier_idx ON purchase_orders(supplier_id);
    CREATE TABLE "purchase_order_lines" (
      "id" TEXT PRIMARY KEY NOT NULL,
      "purchase_order_id" TEXT NOT NULL REFERENCES purchase_orders(id) ON DELETE CASCADE,
      "description" TEXT NOT NULL,
      "quantity_micros" INTEGER NOT NULL CHECK (quantity_micros > 0),
      "unit_price_minor" INTEGER NOT NULL CHECK (unit_price_minor >= 0),
      "expense_account_id" TEXT REFERENCES accounts(id),
      "tax_code_id" TEXT NOT NULL REFERENCES tax_codes(id),
      "net_amount_minor" INTEGER NOT NULL CHECK (net_amount_minor >= 0),
      "tax_amount_minor" INTEGER NOT NULL CHECK (tax_amount_minor >= 0),
      "gross_amount_minor" INTEGER NOT NULL CHECK (gross_amount_minor >= 0),
      "position" INTEGER NOT NULL
    );
    CREATE INDEX purchase_order_lines_order_idx ON purchase_order_lines(purchase_order_id);

    CREATE TABLE "purchase_invoices" (
      "id" TEXT PRIMARY KEY NOT NULL,
      "internal_number" TEXT NOT NULL UNIQUE,
      "supplier_id" TEXT NOT NULL REFERENCES suppliers(id),
      "supplier_invoice_number" TEXT NOT NULL,
      "invoice_date" TEXT NOT NULL,
      "due_date" TEXT NOT NULL,
      "reference" TEXT,
      "purchase_order_id" TEXT REFERENCES purchase_orders(id),
      "document_status" TEXT NOT NULL DEFAULT 'draft' CHECK (document_status IN ('draft', 'posted', 'void')),
      "subtotal_minor" INTEGER NOT NULL CHECK (subtotal_minor >= 0),
      "tax_minor" INTEGER NOT NULL CHECK (tax_minor >= 0),
      "total_minor" INTEGER NOT NULL CHECK (total_minor >= 0),
      "created_by" TEXT NOT NULL,
      "created_at" TEXT NOT NULL,
      "updated_at" TEXT NOT NULL,
      "posted_at" TEXT,
      "voided_at" TEXT
    );
    CREATE INDEX purchase_invoice_supplier_idx ON purchase_invoices(supplier_id);
    CREATE INDEX purchase_invoice_order_idx ON purchase_invoices(purchase_order_id);
    CREATE TABLE "purchase_invoice_lines" (
      "id" TEXT PRIMARY KEY NOT NULL,
      "purchase_invoice_id" TEXT NOT NULL REFERENCES purchase_invoices(id) ON DELETE CASCADE,
      "description" TEXT NOT NULL,
      "quantity_micros" INTEGER NOT NULL CHECK (quantity_micros > 0),
      "unit_price_minor" INTEGER NOT NULL CHECK (unit_price_minor >= 0),
      "expense_account_id" TEXT NOT NULL REFERENCES accounts(id),
      "tax_code_id" TEXT NOT NULL REFERENCES tax_codes(id),
      "net_amount_minor" INTEGER NOT NULL CHECK (net_amount_minor >= 0),
      "tax_amount_minor" INTEGER NOT NULL CHECK (tax_amount_minor >= 0),
      "gross_amount_minor" INTEGER NOT NULL CHECK (gross_amount_minor >= 0),
      "position" INTEGER NOT NULL
    );
    CREATE INDEX purchase_invoice_lines_invoice_idx ON purchase_invoice_lines(purchase_invoice_id);

    CREATE TABLE "supplier_payments" (
      "id" TEXT PRIMARY KEY NOT NULL,
      "payment_number" TEXT NOT NULL UNIQUE,
      "supplier_id" TEXT NOT NULL REFERENCES suppliers(id),
      "date" TEXT NOT NULL,
      "bank_account_id" TEXT NOT NULL REFERENCES accounts(id),
      "amount_minor" INTEGER NOT NULL CHECK (amount_minor > 0),
      "reference" TEXT,
      "description" TEXT,
      "document_status" TEXT NOT NULL DEFAULT 'posted' CHECK (document_status IN ('posted', 'void')),
      "created_by" TEXT NOT NULL,
      "created_at" TEXT NOT NULL,
      "posted_at" TEXT NOT NULL,
      "voided_at" TEXT
    );
    CREATE INDEX supplier_payment_supplier_idx ON supplier_payments(supplier_id);
    CREATE TABLE "supplier_payment_allocations" (
      "id" TEXT PRIMARY KEY NOT NULL,
      "payment_id" TEXT NOT NULL REFERENCES supplier_payments(id) ON DELETE CASCADE,
      "purchase_invoice_id" TEXT NOT NULL REFERENCES purchase_invoices(id),
      "amount_minor" INTEGER NOT NULL CHECK (amount_minor > 0),
      UNIQUE(payment_id, purchase_invoice_id)
    );
    CREATE INDEX supplier_payment_allocation_invoice_idx ON supplier_payment_allocations(purchase_invoice_id);

    CREATE TABLE "sales_credit_notes" (
      "id" TEXT PRIMARY KEY NOT NULL,
      "credit_note_number" TEXT NOT NULL UNIQUE,
      "customer_id" TEXT NOT NULL REFERENCES customers(id),
      "source_invoice_id" TEXT NOT NULL REFERENCES sales_invoices(id),
      "date" TEXT NOT NULL,
      "reference" TEXT,
      "reason" TEXT,
      "document_status" TEXT NOT NULL DEFAULT 'draft' CHECK (document_status IN ('draft', 'posted', 'void')),
      "subtotal_minor" INTEGER NOT NULL CHECK (subtotal_minor >= 0),
      "tax_minor" INTEGER NOT NULL CHECK (tax_minor >= 0),
      "total_minor" INTEGER NOT NULL CHECK (total_minor >= 0),
      "created_by" TEXT NOT NULL,
      "created_at" TEXT NOT NULL,
      "updated_at" TEXT NOT NULL,
      "posted_at" TEXT,
      "voided_at" TEXT
    );
    CREATE INDEX sales_credit_note_customer_idx ON sales_credit_notes(customer_id);
    CREATE INDEX sales_credit_note_invoice_idx ON sales_credit_notes(source_invoice_id);
    CREATE TABLE "sales_credit_note_lines" (
      "id" TEXT PRIMARY KEY NOT NULL,
      "credit_note_id" TEXT NOT NULL REFERENCES sales_credit_notes(id) ON DELETE CASCADE,
      "description" TEXT NOT NULL,
      "quantity_micros" INTEGER NOT NULL CHECK (quantity_micros > 0),
      "unit_price_minor" INTEGER NOT NULL CHECK (unit_price_minor >= 0),
      "sales_account_id" TEXT NOT NULL REFERENCES accounts(id),
      "tax_code_id" TEXT NOT NULL REFERENCES tax_codes(id),
      "net_amount_minor" INTEGER NOT NULL CHECK (net_amount_minor >= 0),
      "tax_amount_minor" INTEGER NOT NULL CHECK (tax_amount_minor >= 0),
      "gross_amount_minor" INTEGER NOT NULL CHECK (gross_amount_minor >= 0),
      "position" INTEGER NOT NULL
    );
    CREATE INDEX sales_credit_note_lines_note_idx ON sales_credit_note_lines(credit_note_id);
    CREATE TABLE "sales_credit_note_allocations" (
      "id" TEXT PRIMARY KEY NOT NULL,
      "credit_note_id" TEXT NOT NULL REFERENCES sales_credit_notes(id) ON DELETE CASCADE,
      "sales_invoice_id" TEXT NOT NULL REFERENCES sales_invoices(id),
      "amount_minor" INTEGER NOT NULL CHECK (amount_minor > 0),
      UNIQUE(credit_note_id, sales_invoice_id)
    );
    CREATE INDEX sales_credit_note_allocation_invoice_idx ON sales_credit_note_allocations(sales_invoice_id);

    ALTER TABLE journal_lines ADD COLUMN supplier_id TEXT REFERENCES suppliers(id);
    CREATE INDEX journal_lines_supplier_idx ON journal_lines(supplier_id);
  `);
}

function upgradeToPhase3(sqlite: Database.Database) {
  sqlite.exec(`
    CREATE TABLE "projects" (
      "id" TEXT PRIMARY KEY NOT NULL,
      "code" TEXT NOT NULL UNIQUE,
      "name" TEXT NOT NULL,
      "customer_id" TEXT REFERENCES customers(id),
      "status" TEXT NOT NULL DEFAULT 'draft'
        CHECK (status IN ('draft', 'active', 'on_hold', 'completed', 'cancelled')),
      "description" TEXT,
      "start_date" TEXT,
      "target_end_date" TEXT,
      "actual_end_date" TEXT,
      "budget_revenue_minor" INTEGER CHECK (budget_revenue_minor IS NULL OR budget_revenue_minor >= 0),
      "budget_cost_minor" INTEGER CHECK (budget_cost_minor IS NULL OR budget_cost_minor >= 0),
      "manager_name" TEXT,
      "is_active" INTEGER NOT NULL DEFAULT 1,
      "created_at" TEXT NOT NULL,
      "updated_at" TEXT NOT NULL
    );
    CREATE INDEX project_customer_idx ON projects(customer_id);
    CREATE INDEX project_status_idx ON projects(status);

    CREATE TABLE "project_notes" (
      "id" TEXT PRIMARY KEY NOT NULL,
      "project_id" TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
      "body" TEXT NOT NULL,
      "created_by" TEXT NOT NULL,
      "created_at" TEXT NOT NULL,
      "updated_at" TEXT
    );
    CREATE INDEX project_notes_project_idx ON project_notes(project_id);

    CREATE TABLE "project_attachments" (
      "id" TEXT PRIMARY KEY NOT NULL,
      "project_id" TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
      "original_name" TEXT NOT NULL,
      "storage_path" TEXT NOT NULL UNIQUE,
      "mime_type" TEXT NOT NULL,
      "size_bytes" INTEGER NOT NULL CHECK (size_bytes >= 0),
      "uploaded_by" TEXT NOT NULL,
      "created_at" TEXT NOT NULL
    );
    CREATE INDEX project_attachments_project_idx ON project_attachments(project_id);

    ALTER TABLE business_accounting_settings
      ADD COLUMN project_prefix TEXT NOT NULL DEFAULT 'PRJ-';
    ALTER TABLE business_accounting_settings
      ADD COLUMN project_next_number INTEGER NOT NULL DEFAULT 1 CHECK (project_next_number > 0);

    ALTER TABLE sales_invoices ADD COLUMN project_id TEXT REFERENCES projects(id);
    ALTER TABLE sales_invoice_lines ADD COLUMN project_id TEXT REFERENCES projects(id);
    ALTER TABLE sales_credit_notes ADD COLUMN project_id TEXT REFERENCES projects(id);
    ALTER TABLE sales_credit_note_lines ADD COLUMN project_id TEXT REFERENCES projects(id);
    ALTER TABLE purchase_orders ADD COLUMN project_id TEXT REFERENCES projects(id);
    ALTER TABLE purchase_order_lines ADD COLUMN project_id TEXT REFERENCES projects(id);
    ALTER TABLE purchase_invoices ADD COLUMN project_id TEXT REFERENCES projects(id);
    ALTER TABLE purchase_invoice_lines ADD COLUMN project_id TEXT REFERENCES projects(id);
    ALTER TABLE journal_lines ADD COLUMN project_id TEXT REFERENCES projects(id);

    CREATE INDEX sales_invoice_project_idx ON sales_invoices(project_id);
    CREATE INDEX sales_invoice_lines_project_idx ON sales_invoice_lines(project_id);
    CREATE INDEX sales_credit_note_project_idx ON sales_credit_notes(project_id);
    CREATE INDEX sales_credit_note_lines_project_idx ON sales_credit_note_lines(project_id);
    CREATE INDEX purchase_order_project_idx ON purchase_orders(project_id);
    CREATE INDEX purchase_order_lines_project_idx ON purchase_order_lines(project_id);
    CREATE INDEX purchase_invoice_project_idx ON purchase_invoices(project_id);
    CREATE INDEX purchase_invoice_lines_project_idx ON purchase_invoice_lines(project_id);
    CREATE INDEX journal_lines_project_idx ON journal_lines(project_id);
  `);
}

function upgradeToPhase4(sqlite: Database.Database) {
  const now = new Date().toISOString();
  sqlite.exec(`
    INSERT OR IGNORE INTO accounts
      (id, code, name, type, subtype, is_system, is_active, created_at, updated_at)
    VALUES
      ('acct-inventory-1210', '1210', 'Inventory Asset', 'asset', 'current_asset', 1, 1, '${now}', '${now}'),
      ('acct-inventory-adjustment-5010', '5010', 'Inventory Adjustments', 'expense', 'cost_of_sales', 1, 1, '${now}', '${now}');
    UPDATE accounts SET is_system = 1, updated_at = '${now}' WHERE id = 'acct-cost-sales-5000';

    ALTER TABLE business_accounting_settings
      ADD COLUMN goods_receipt_prefix TEXT NOT NULL DEFAULT 'GR-';
    ALTER TABLE business_accounting_settings
      ADD COLUMN goods_receipt_next_number INTEGER NOT NULL DEFAULT 1 CHECK (goods_receipt_next_number > 0);
    ALTER TABLE business_accounting_settings
      ADD COLUMN delivery_note_prefix TEXT NOT NULL DEFAULT 'DN-';
    ALTER TABLE business_accounting_settings
      ADD COLUMN delivery_note_next_number INTEGER NOT NULL DEFAULT 1 CHECK (delivery_note_next_number > 0);
    ALTER TABLE business_accounting_settings
      ADD COLUMN stock_adjustment_prefix TEXT NOT NULL DEFAULT 'SA-';
    ALTER TABLE business_accounting_settings
      ADD COLUMN stock_adjustment_next_number INTEGER NOT NULL DEFAULT 1 CHECK (stock_adjustment_next_number > 0);
    ALTER TABLE business_accounting_settings
      ADD COLUMN default_inventory_asset_account_id TEXT NOT NULL DEFAULT 'acct-inventory-1210' REFERENCES accounts(id);
    ALTER TABLE business_accounting_settings
      ADD COLUMN default_cost_of_sales_account_id TEXT NOT NULL DEFAULT 'acct-cost-sales-5000' REFERENCES accounts(id);
    ALTER TABLE business_accounting_settings
      ADD COLUMN inventory_adjustment_account_id TEXT NOT NULL DEFAULT 'acct-inventory-adjustment-5010' REFERENCES accounts(id);

    CREATE TABLE "inventory_items" (
      "id" TEXT PRIMARY KEY NOT NULL,
      "sku" TEXT,
      "name" TEXT NOT NULL,
      "description" TEXT,
      "unit_name" TEXT NOT NULL,
      "sales_price_minor" INTEGER CHECK (sales_price_minor IS NULL OR sales_price_minor >= 0),
      "purchase_price_minor" INTEGER CHECK (purchase_price_minor IS NULL OR purchase_price_minor >= 0),
      "sales_account_id" TEXT NOT NULL REFERENCES accounts(id),
      "inventory_asset_account_id" TEXT NOT NULL REFERENCES accounts(id),
      "cost_of_sales_account_id" TEXT NOT NULL REFERENCES accounts(id),
      "is_active" INTEGER NOT NULL DEFAULT 1,
      "created_at" TEXT NOT NULL,
      "updated_at" TEXT NOT NULL
    );
    CREATE UNIQUE INDEX inventory_item_sku_idx ON inventory_items(sku COLLATE NOCASE) WHERE sku IS NOT NULL;
    CREATE INDEX inventory_item_name_idx ON inventory_items(name);

    CREATE TABLE "inventory_locations" (
      "id" TEXT PRIMARY KEY NOT NULL,
      "code" TEXT NOT NULL UNIQUE,
      "name" TEXT NOT NULL,
      "address" TEXT,
      "is_default" INTEGER NOT NULL DEFAULT 0,
      "is_active" INTEGER NOT NULL DEFAULT 1,
      "created_at" TEXT NOT NULL,
      "updated_at" TEXT NOT NULL
    );
    INSERT INTO inventory_locations
      (id, code, name, address, is_default, is_active, created_at, updated_at)
    VALUES ('location-main', 'MAIN', 'Main Warehouse', NULL, 1, 1, '${now}', '${now}');

    ALTER TABLE sales_invoice_lines ADD COLUMN item_id TEXT REFERENCES inventory_items(id);
    ALTER TABLE purchase_order_lines ADD COLUMN item_id TEXT REFERENCES inventory_items(id);
    ALTER TABLE purchase_invoice_lines ADD COLUMN item_id TEXT REFERENCES inventory_items(id);
    CREATE INDEX sales_invoice_lines_item_idx ON sales_invoice_lines(item_id);
    CREATE INDEX purchase_order_lines_item_idx ON purchase_order_lines(item_id);
    CREATE INDEX purchase_invoice_lines_item_idx ON purchase_invoice_lines(item_id);

    CREATE TABLE "goods_receipts" (
      "id" TEXT PRIMARY KEY NOT NULL,
      "receipt_number" TEXT NOT NULL UNIQUE,
      "supplier_id" TEXT NOT NULL REFERENCES suppliers(id),
      "purchase_order_id" TEXT REFERENCES purchase_orders(id),
      "purchase_invoice_id" TEXT REFERENCES purchase_invoices(id),
      "date" TEXT NOT NULL,
      "location_id" TEXT NOT NULL REFERENCES inventory_locations(id),
      "reference" TEXT,
      "project_id" TEXT REFERENCES projects(id),
      "notes" TEXT,
      "document_status" TEXT NOT NULL DEFAULT 'draft' CHECK (document_status IN ('draft', 'posted', 'void')),
      "created_by" TEXT NOT NULL,
      "created_at" TEXT NOT NULL,
      "updated_at" TEXT NOT NULL,
      "posted_at" TEXT,
      "voided_at" TEXT
    );
    CREATE INDEX goods_receipt_supplier_idx ON goods_receipts(supplier_id);
    CREATE INDEX goods_receipt_order_idx ON goods_receipts(purchase_order_id);
    CREATE INDEX goods_receipt_invoice_idx ON goods_receipts(purchase_invoice_id);
    CREATE TABLE "goods_receipt_lines" (
      "id" TEXT PRIMARY KEY NOT NULL,
      "goods_receipt_id" TEXT NOT NULL REFERENCES goods_receipts(id) ON DELETE CASCADE,
      "item_id" TEXT NOT NULL REFERENCES inventory_items(id),
      "description" TEXT NOT NULL,
      "quantity_micros" INTEGER NOT NULL CHECK (quantity_micros > 0),
      "unit_cost_minor" INTEGER NOT NULL CHECK (unit_cost_minor >= 0),
      "project_id" TEXT REFERENCES projects(id),
      "purchase_order_line_id" TEXT REFERENCES purchase_order_lines(id),
      "purchase_invoice_line_id" TEXT REFERENCES purchase_invoice_lines(id),
      "position" INTEGER NOT NULL
    );
    CREATE INDEX goods_receipt_lines_receipt_idx ON goods_receipt_lines(goods_receipt_id);
    CREATE INDEX goods_receipt_lines_order_line_idx ON goods_receipt_lines(purchase_order_line_id);

    CREATE TABLE "delivery_notes" (
      "id" TEXT PRIMARY KEY NOT NULL,
      "delivery_number" TEXT NOT NULL UNIQUE,
      "customer_id" TEXT NOT NULL REFERENCES customers(id),
      "sales_invoice_id" TEXT REFERENCES sales_invoices(id),
      "date" TEXT NOT NULL,
      "location_id" TEXT NOT NULL REFERENCES inventory_locations(id),
      "reference" TEXT,
      "project_id" TEXT REFERENCES projects(id),
      "notes" TEXT,
      "document_status" TEXT NOT NULL DEFAULT 'draft' CHECK (document_status IN ('draft', 'posted', 'void')),
      "created_by" TEXT NOT NULL,
      "created_at" TEXT NOT NULL,
      "updated_at" TEXT NOT NULL,
      "posted_at" TEXT,
      "voided_at" TEXT
    );
    CREATE INDEX delivery_note_customer_idx ON delivery_notes(customer_id);
    CREATE INDEX delivery_note_invoice_idx ON delivery_notes(sales_invoice_id);
    CREATE TABLE "delivery_note_lines" (
      "id" TEXT PRIMARY KEY NOT NULL,
      "delivery_note_id" TEXT NOT NULL REFERENCES delivery_notes(id) ON DELETE CASCADE,
      "item_id" TEXT NOT NULL REFERENCES inventory_items(id),
      "description" TEXT NOT NULL,
      "quantity_micros" INTEGER NOT NULL CHECK (quantity_micros > 0),
      "project_id" TEXT REFERENCES projects(id),
      "sales_invoice_line_id" TEXT REFERENCES sales_invoice_lines(id),
      "position" INTEGER NOT NULL
    );
    CREATE INDEX delivery_note_lines_note_idx ON delivery_note_lines(delivery_note_id);
    CREATE INDEX delivery_note_lines_invoice_line_idx ON delivery_note_lines(sales_invoice_line_id);

    CREATE TABLE "stock_adjustments" (
      "id" TEXT PRIMARY KEY NOT NULL,
      "adjustment_number" TEXT NOT NULL UNIQUE,
      "date" TEXT NOT NULL,
      "location_id" TEXT NOT NULL REFERENCES inventory_locations(id),
      "item_id" TEXT NOT NULL REFERENCES inventory_items(id),
      "quantity_delta_micros" INTEGER NOT NULL CHECK (quantity_delta_micros <> 0),
      "unit_cost_minor" INTEGER CHECK (unit_cost_minor IS NULL OR unit_cost_minor >= 0),
      "reason" TEXT NOT NULL,
      "project_id" TEXT REFERENCES projects(id),
      "notes" TEXT,
      "document_status" TEXT NOT NULL DEFAULT 'draft' CHECK (document_status IN ('draft', 'posted', 'void')),
      "created_by" TEXT NOT NULL,
      "created_at" TEXT NOT NULL,
      "updated_at" TEXT NOT NULL,
      "posted_at" TEXT,
      "voided_at" TEXT
    );

    CREATE TABLE "inventory_movements" (
      "id" TEXT PRIMARY KEY NOT NULL,
      "date" TEXT NOT NULL,
      "item_id" TEXT NOT NULL REFERENCES inventory_items(id),
      "location_id" TEXT NOT NULL REFERENCES inventory_locations(id),
      "movement_type" TEXT NOT NULL CHECK (movement_type IN ('goods_receipt', 'delivery', 'adjustment_in', 'adjustment_out', 'opening_balance')),
      "quantity_delta_micros" INTEGER NOT NULL CHECK (quantity_delta_micros <> 0),
      "unit_cost_micros" INTEGER NOT NULL CHECK (unit_cost_micros >= 0),
      "value_delta_minor" INTEGER NOT NULL,
      "source_type" TEXT NOT NULL,
      "source_id" TEXT NOT NULL,
      "source_line_id" TEXT,
      "project_id" TEXT REFERENCES projects(id),
      "description" TEXT,
      "created_at" TEXT NOT NULL
    );
    CREATE INDEX inventory_movement_item_location_idx ON inventory_movements(item_id, location_id);
    CREATE INDEX inventory_movement_source_idx ON inventory_movements(source_type, source_id);
    CREATE INDEX inventory_movement_date_idx ON inventory_movements(date);
    CREATE INDEX inventory_movement_project_idx ON inventory_movements(project_id);
  `);
}

function upgradeToPhase5(sqlite: Database.Database) {
  sqlite.exec(`
    ALTER TABLE business_accounting_settings
      ADD COLUMN bank_transaction_prefix TEXT NOT NULL DEFAULT 'BT-';
    ALTER TABLE business_accounting_settings
      ADD COLUMN bank_transaction_next_number INTEGER NOT NULL DEFAULT 1 CHECK (bank_transaction_next_number > 0);
    ALTER TABLE business_accounting_settings
      ADD COLUMN bank_transfer_prefix TEXT NOT NULL DEFAULT 'TRF-';
    ALTER TABLE business_accounting_settings
      ADD COLUMN bank_transfer_next_number INTEGER NOT NULL DEFAULT 1 CHECK (bank_transfer_next_number > 0);

    CREATE TABLE "bank_accounts" (
      "id" TEXT PRIMARY KEY NOT NULL,
      "name" TEXT NOT NULL,
      "account_code" TEXT,
      "bank_name" TEXT,
      "account_number_masked" TEXT,
      "currency_code" TEXT NOT NULL CHECK (length(currency_code) = 3),
      "ledger_account_id" TEXT NOT NULL REFERENCES accounts(id),
      "is_cash_account" INTEGER NOT NULL DEFAULT 0,
      "is_active" INTEGER NOT NULL DEFAULT 1,
      "created_at" TEXT NOT NULL,
      "updated_at" TEXT NOT NULL
    );
    CREATE UNIQUE INDEX bank_account_ledger_idx ON bank_accounts(ledger_account_id);
    CREATE INDEX bank_account_active_idx ON bank_accounts(is_active);

    CREATE TABLE "bank_statement_imports" (
      "id" TEXT PRIMARY KEY NOT NULL,
      "bank_account_id" TEXT NOT NULL REFERENCES bank_accounts(id),
      "file_name" TEXT NOT NULL,
      "row_count" INTEGER NOT NULL CHECK (row_count > 0),
      "imported_count" INTEGER NOT NULL CHECK (imported_count >= 0),
      "duplicate_count" INTEGER NOT NULL CHECK (duplicate_count >= 0),
      "mapping_json" TEXT NOT NULL,
      "status" TEXT NOT NULL DEFAULT 'completed' CHECK (status = 'completed'),
      "created_by" TEXT NOT NULL,
      "created_at" TEXT NOT NULL
    );
    CREATE INDEX bank_statement_import_account_idx ON bank_statement_imports(bank_account_id);

    CREATE TABLE "bank_statement_lines" (
      "id" TEXT PRIMARY KEY NOT NULL,
      "import_id" TEXT NOT NULL REFERENCES bank_statement_imports(id) ON DELETE CASCADE,
      "bank_account_id" TEXT NOT NULL REFERENCES bank_accounts(id),
      "transaction_date" TEXT NOT NULL,
      "value_date" TEXT,
      "description" TEXT NOT NULL,
      "reference" TEXT,
      "amount_minor" INTEGER NOT NULL CHECK (amount_minor <> 0),
      "external_id" TEXT,
      "fingerprint" TEXT NOT NULL,
      "match_status" TEXT NOT NULL DEFAULT 'unmatched'
        CHECK (match_status IN ('unmatched', 'matched', 'created', 'ignored')),
      "matched_source_type" TEXT,
      "matched_source_id" TEXT,
      "created_at" TEXT NOT NULL,
      CHECK (
        (match_status IN ('matched', 'created') AND matched_source_type IS NOT NULL AND matched_source_id IS NOT NULL)
        OR (match_status IN ('unmatched', 'ignored') AND matched_source_type IS NULL AND matched_source_id IS NULL)
      )
    );
    CREATE UNIQUE INDEX bank_statement_line_fingerprint_idx
      ON bank_statement_lines(bank_account_id, fingerprint);
    CREATE INDEX bank_statement_line_account_status_idx
      ON bank_statement_lines(bank_account_id, match_status);
    CREATE INDEX bank_statement_line_source_idx
      ON bank_statement_lines(matched_source_type, matched_source_id);

    CREATE TABLE "bank_transactions" (
      "id" TEXT PRIMARY KEY NOT NULL,
      "transaction_number" TEXT NOT NULL UNIQUE,
      "bank_account_id" TEXT NOT NULL REFERENCES bank_accounts(id),
      "date" TEXT NOT NULL,
      "type" TEXT NOT NULL CHECK (type IN ('money_in', 'money_out')),
      "reference" TEXT,
      "description" TEXT NOT NULL,
      "total_minor" INTEGER NOT NULL CHECK (total_minor > 0),
      "statement_line_id" TEXT REFERENCES bank_statement_lines(id),
      "document_status" TEXT NOT NULL DEFAULT 'draft'
        CHECK (document_status IN ('draft', 'posted', 'void')),
      "created_by" TEXT NOT NULL,
      "created_at" TEXT NOT NULL,
      "updated_at" TEXT NOT NULL,
      "posted_at" TEXT,
      "voided_at" TEXT
    );
    CREATE UNIQUE INDEX bank_transaction_number_idx ON bank_transactions(transaction_number);
    CREATE UNIQUE INDEX bank_transaction_statement_line_idx
      ON bank_transactions(statement_line_id) WHERE statement_line_id IS NOT NULL;
    CREATE INDEX bank_transaction_account_idx ON bank_transactions(bank_account_id);

    CREATE TABLE "bank_transaction_lines" (
      "id" TEXT PRIMARY KEY NOT NULL,
      "bank_transaction_id" TEXT NOT NULL REFERENCES bank_transactions(id) ON DELETE CASCADE,
      "account_id" TEXT NOT NULL REFERENCES accounts(id),
      "tax_code_id" TEXT REFERENCES tax_codes(id),
      "project_id" TEXT REFERENCES projects(id),
      "description" TEXT NOT NULL,
      "net_amount_minor" INTEGER NOT NULL CHECK (net_amount_minor > 0),
      "tax_amount_minor" INTEGER NOT NULL CHECK (tax_amount_minor >= 0),
      "gross_amount_minor" INTEGER NOT NULL CHECK (gross_amount_minor > 0),
      "position" INTEGER NOT NULL,
      CHECK (gross_amount_minor = net_amount_minor + tax_amount_minor)
    );
    CREATE INDEX bank_transaction_line_transaction_idx
      ON bank_transaction_lines(bank_transaction_id);
    CREATE INDEX bank_transaction_line_project_idx ON bank_transaction_lines(project_id);

    CREATE TABLE "bank_transfers" (
      "id" TEXT PRIMARY KEY NOT NULL,
      "transfer_number" TEXT NOT NULL UNIQUE,
      "from_bank_account_id" TEXT NOT NULL REFERENCES bank_accounts(id),
      "to_bank_account_id" TEXT NOT NULL REFERENCES bank_accounts(id),
      "date" TEXT NOT NULL,
      "amount_minor" INTEGER NOT NULL CHECK (amount_minor > 0),
      "reference" TEXT,
      "description" TEXT,
      "document_status" TEXT NOT NULL DEFAULT 'posted'
        CHECK (document_status IN ('posted', 'void')),
      "created_by" TEXT NOT NULL,
      "created_at" TEXT NOT NULL,
      "posted_at" TEXT NOT NULL,
      "voided_at" TEXT,
      CHECK (from_bank_account_id <> to_bank_account_id)
    );
    CREATE UNIQUE INDEX bank_transfer_number_idx ON bank_transfers(transfer_number);
    CREATE INDEX bank_transfer_from_idx ON bank_transfers(from_bank_account_id);
    CREATE INDEX bank_transfer_to_idx ON bank_transfers(to_bank_account_id);

    CREATE TABLE "bank_reconciliations" (
      "id" TEXT PRIMARY KEY NOT NULL,
      "bank_account_id" TEXT NOT NULL REFERENCES bank_accounts(id),
      "statement_date" TEXT NOT NULL,
      "statement_ending_balance_minor" INTEGER NOT NULL,
      "status" TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'completed')),
      "created_by" TEXT NOT NULL,
      "created_at" TEXT NOT NULL,
      "updated_at" TEXT NOT NULL,
      "completed_at" TEXT
    );
    CREATE INDEX bank_reconciliation_account_date_idx
      ON bank_reconciliations(bank_account_id, statement_date);

    CREATE TABLE "bank_reconciliation_items" (
      "id" TEXT PRIMARY KEY NOT NULL,
      "reconciliation_id" TEXT NOT NULL REFERENCES bank_reconciliations(id) ON DELETE CASCADE,
      "statement_line_id" TEXT NOT NULL REFERENCES bank_statement_lines(id),
      "journal_entry_id" TEXT NOT NULL REFERENCES journal_entries(id),
      "created_at" TEXT NOT NULL
    );
    CREATE UNIQUE INDEX bank_reconciliation_statement_line_idx
      ON bank_reconciliation_items(statement_line_id);
    CREATE INDEX bank_reconciliation_item_reconciliation_idx
      ON bank_reconciliation_items(reconciliation_id);
    CREATE INDEX bank_reconciliation_item_journal_idx
      ON bank_reconciliation_items(journal_entry_id);
  `);
}

function upgradeToPhase6(sqlite: Database.Database) {
  const now = new Date().toISOString();
  sqlite.exec(`
    ALTER TABLE tax_codes ADD COLUMN direction TEXT NOT NULL DEFAULT 'both'
      CHECK (direction IN ('sales', 'purchases', 'both'));
    ALTER TABLE tax_codes ADD COLUMN vat_category TEXT
      CHECK (vat_category IS NULL OR vat_category IN ('standard', 'zero_rated', 'exempt', 'out_of_scope', 'reverse_charge', 'import'));
    ALTER TABLE tax_codes ADD COLUMN is_recoverable INTEGER NOT NULL DEFAULT 0;

    ALTER TABLE sales_invoices ADD COLUMN tax_date TEXT NOT NULL DEFAULT '';
    ALTER TABLE sales_invoices ADD COLUMN supply_emirate TEXT
      CHECK (supply_emirate IS NULL OR supply_emirate IN ('abu_dhabi', 'dubai', 'sharjah', 'ajman', 'umm_al_quwain', 'ras_al_khaimah', 'fujairah'));
    UPDATE sales_invoices SET tax_date = invoice_date WHERE tax_date = '';

    ALTER TABLE sales_credit_notes ADD COLUMN tax_date TEXT NOT NULL DEFAULT '';
    ALTER TABLE sales_credit_notes ADD COLUMN supply_emirate TEXT
      CHECK (supply_emirate IS NULL OR supply_emirate IN ('abu_dhabi', 'dubai', 'sharjah', 'ajman', 'umm_al_quwain', 'ras_al_khaimah', 'fujairah'));
    UPDATE sales_credit_notes SET tax_date = date WHERE tax_date = '';

    ALTER TABLE purchase_invoices ADD COLUMN tax_date TEXT NOT NULL DEFAULT '';
    UPDATE purchase_invoices SET tax_date = invoice_date WHERE tax_date = '';

    ALTER TABLE bank_transactions ADD COLUMN tax_date TEXT NOT NULL DEFAULT '';
    ALTER TABLE bank_transactions ADD COLUMN supply_emirate TEXT
      CHECK (supply_emirate IS NULL OR supply_emirate IN ('abu_dhabi', 'dubai', 'sharjah', 'ajman', 'umm_al_quwain', 'ras_al_khaimah', 'fujairah'));
    UPDATE bank_transactions SET tax_date = date WHERE tax_date = '';

    CREATE TABLE business_tax_settings (
      id TEXT PRIMARY KEY NOT NULL,
      vat_registered INTEGER NOT NULL DEFAULT 0,
      trn TEXT,
      vat_registration_effective_date TEXT,
      vat_deregistration_date TEXT,
      default_supply_emirate TEXT
        CHECK (default_supply_emirate IS NULL OR default_supply_emirate IN ('abu_dhabi', 'dubai', 'sharjah', 'ajman', 'umm_al_quwain', 'ras_al_khaimah', 'fujairah')),
      tax_lock_date TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    INSERT INTO business_tax_settings (
      id, vat_registered, trn, vat_registration_effective_date,
      vat_deregistration_date, default_supply_emirate, tax_lock_date, created_at, updated_at
    ) VALUES ('default', 0, NULL, NULL, NULL, NULL, NULL, '${now}', '${now}');

    CREATE TABLE vat_periods (
      id TEXT PRIMARY KEY NOT NULL,
      period_reference TEXT NOT NULL UNIQUE,
      start_date TEXT NOT NULL,
      end_date TEXT NOT NULL,
      filing_due_date TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'open'
        CHECK (status IN ('open', 'prepared', 'finalized', 'filed_externally', 'reopened')),
      finalized_at TEXT,
      finalized_by TEXT,
      filed_at TEXT,
      filed_by TEXT,
      filing_reference TEXT,
      reopened_at TEXT,
      reopened_by TEXT,
      reopen_reason TEXT,
      notes TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      CHECK (start_date <= end_date)
    );
    CREATE INDEX vat_period_date_idx ON vat_periods(start_date, end_date);
    CREATE INDEX vat_period_status_idx ON vat_periods(status);
    CREATE UNIQUE INDEX vat_period_reference_idx ON vat_periods(period_reference);

    CREATE TABLE tax_entries (
      id TEXT PRIMARY KEY NOT NULL,
      tax_date TEXT NOT NULL,
      source_type TEXT NOT NULL,
      source_id TEXT NOT NULL,
      source_line_id TEXT NOT NULL,
      source_number TEXT NOT NULL,
      party_name TEXT,
      tax_code_id TEXT NOT NULL REFERENCES tax_codes(id),
      tax_code_name TEXT NOT NULL,
      rate_basis_points INTEGER NOT NULL,
      vat_category TEXT NOT NULL
        CHECK (vat_category IN ('standard', 'zero_rated', 'exempt', 'out_of_scope', 'reverse_charge', 'import')),
      direction TEXT NOT NULL CHECK (direction IN ('sales', 'purchases')),
      net_amount_minor INTEGER NOT NULL,
      vat_amount_minor INTEGER NOT NULL,
      output_vat_minor INTEGER NOT NULL DEFAULT 0,
      recoverable_vat_minor INTEGER NOT NULL DEFAULT 0,
      supply_emirate TEXT
        CHECK (supply_emirate IS NULL OR supply_emirate IN ('abu_dhabi', 'dubai', 'sharjah', 'ajman', 'umm_al_quwain', 'ras_al_khaimah', 'fujairah')),
      project_id TEXT REFERENCES projects(id),
      created_at TEXT NOT NULL,
      UNIQUE (source_type, source_id, source_line_id)
    );
    CREATE INDEX tax_entry_date_idx ON tax_entries(tax_date);
    CREATE INDEX tax_entry_source_idx ON tax_entries(source_type, source_id);
    CREATE INDEX tax_entry_bucket_idx ON tax_entries(direction, vat_category, tax_date);
    CREATE INDEX tax_entry_emirate_idx ON tax_entries(supply_emirate, tax_date);
    CREATE INDEX tax_entry_tax_code_idx ON tax_entries(tax_code_id);
    CREATE UNIQUE INDEX tax_entry_source_line_idx ON tax_entries(source_type, source_id, source_line_id);

    CREATE TABLE vat_adjustments (
      id TEXT PRIMARY KEY NOT NULL,
      period_id TEXT NOT NULL REFERENCES vat_periods(id) ON DELETE CASCADE,
      report_bucket TEXT NOT NULL,
      amount_minor INTEGER NOT NULL DEFAULT 0,
      vat_amount_minor INTEGER NOT NULL DEFAULT 0,
      reason TEXT NOT NULL,
      reference TEXT,
      created_by TEXT NOT NULL,
      created_at TEXT NOT NULL
    );
    CREATE INDEX vat_adjustment_period_idx ON vat_adjustments(period_id);

    CREATE TABLE vat_period_snapshots (
      id TEXT PRIMARY KEY NOT NULL,
      period_id TEXT NOT NULL REFERENCES vat_periods(id) ON DELETE CASCADE,
      snapshot_kind TEXT NOT NULL CHECK (snapshot_kind IN ('finalized', 'filed_externally')),
      snapshot_json TEXT NOT NULL,
      created_by TEXT NOT NULL,
      created_at TEXT NOT NULL
    );
    CREATE INDEX vat_snapshot_period_idx ON vat_period_snapshots(period_id, created_at);

    CREATE TABLE vat_period_audit (
      id TEXT PRIMARY KEY NOT NULL,
      period_id TEXT NOT NULL REFERENCES vat_periods(id) ON DELETE CASCADE,
      action TEXT NOT NULL CHECK (action IN ('created', 'prepared', 'finalized', 'reopened', 'filed_externally', 'adjustment_added')),
      reason_or_reference TEXT,
      created_by TEXT NOT NULL,
      created_at TEXT NOT NULL
    );
    CREATE INDEX vat_period_audit_period_idx ON vat_period_audit(period_id, created_at);

    CREATE TABLE vat_data_review (
      id TEXT PRIMARY KEY NOT NULL,
      source_type TEXT NOT NULL,
      source_id TEXT NOT NULL,
      source_line_id TEXT NOT NULL,
      tax_date TEXT NOT NULL,
      issue_type TEXT NOT NULL CHECK (issue_type IN ('ambiguous_zero_rate', 'missing_emirate', 'missing_classification')),
      details TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'resolved')),
      resolved_at TEXT,
      created_at TEXT NOT NULL,
      UNIQUE (source_type, source_id, source_line_id, issue_type)
    );
    CREATE INDEX vat_data_review_date_idx ON vat_data_review(tax_date, status);
    CREATE INDEX vat_data_review_source_idx ON vat_data_review(source_type, source_id);
    CREATE UNIQUE INDEX vat_data_review_source_issue_idx
      ON vat_data_review(source_type, source_id, source_line_id, issue_type);

    UPDATE tax_codes
      SET direction = 'both',
          vat_category = CASE WHEN rate_basis_points > 0 THEN 'standard' ELSE vat_category END,
          is_recoverable = CASE WHEN rate_basis_points > 0 AND purchase_tax_account_id IS NOT NULL THEN 1 ELSE 0 END,
          updated_at = '${now}';
    UPDATE tax_codes
      SET vat_category = 'out_of_scope', direction = 'both', is_recoverable = 0, updated_at = '${now}'
      WHERE id = 'tax-no-vat';

    INSERT OR IGNORE INTO tax_codes (
      id, name, rate_basis_points, sales_tax_account_id, purchase_tax_account_id,
      is_active, created_at, updated_at, direction, vat_category, is_recoverable
    ) VALUES
      ('tax-uae-vat-5-sales', 'UAE VAT 5% Sales', 500, 'acct-vat-payable-2100', NULL, 1, '${now}', '${now}', 'sales', 'standard', 0),
      ('tax-uae-vat-5-purchases', 'UAE VAT 5% Purchases', 500, NULL, 'acct-input-vat-2110', 1, '${now}', '${now}', 'purchases', 'standard', 1),
      ('tax-zero-rated-sales', 'Zero Rated', 0, NULL, NULL, 1, '${now}', '${now}', 'sales', 'zero_rated', 0),
      ('tax-exempt-sales', 'Exempt', 0, NULL, NULL, 1, '${now}', '${now}', 'sales', 'exempt', 0),
      ('tax-out-of-scope', 'Out of Scope', 0, NULL, NULL, 1, '${now}', '${now}', 'both', 'out_of_scope', 0),
      ('tax-reverse-charge-purchases', 'Reverse Charge 5% Purchases', 500, 'acct-vat-payable-2100', 'acct-input-vat-2110', 1, '${now}', '${now}', 'purchases', 'reverse_charge', 1),
      ('tax-import-vat-purchases', 'Import VAT 5% Purchases', 500, NULL, 'acct-input-vat-2110', 1, '${now}', '${now}', 'purchases', 'import', 1);

    INSERT INTO tax_entries (
      id, tax_date, source_type, source_id, source_line_id, source_number, party_name,
      tax_code_id, tax_code_name, rate_basis_points, vat_category, direction,
      net_amount_minor, vat_amount_minor, output_vat_minor, recoverable_vat_minor,
      supply_emirate, project_id, created_at
    )
    SELECT lower(hex(randomblob(16))), si.invoice_date, 'sales_invoice', si.id, sil.id,
      si.invoice_number, c.name, tc.id, tc.name, tc.rate_basis_points, 'standard', 'sales',
      sil.net_amount_minor, sil.tax_amount_minor, sil.tax_amount_minor, 0, NULL,
      COALESCE(sil.project_id, si.project_id), '${now}'
    FROM sales_invoices si
    INNER JOIN sales_invoice_lines sil ON sil.invoice_id = si.id
    INNER JOIN tax_codes tc ON tc.id = sil.tax_code_id
    INNER JOIN customers c ON c.id = si.customer_id
    WHERE si.document_status = 'posted' AND tc.rate_basis_points > 0;

    INSERT INTO tax_entries (
      id, tax_date, source_type, source_id, source_line_id, source_number, party_name,
      tax_code_id, tax_code_name, rate_basis_points, vat_category, direction,
      net_amount_minor, vat_amount_minor, output_vat_minor, recoverable_vat_minor,
      supply_emirate, project_id, created_at
    )
    SELECT lower(hex(randomblob(16))), scn.date, 'sales_credit_note', scn.id, scnl.id,
      scn.credit_note_number, c.name, tc.id, tc.name, tc.rate_basis_points, 'standard', 'sales',
      -scnl.net_amount_minor, -scnl.tax_amount_minor, -scnl.tax_amount_minor, 0, NULL,
      COALESCE(scnl.project_id, scn.project_id), '${now}'
    FROM sales_credit_notes scn
    INNER JOIN sales_credit_note_lines scnl ON scnl.credit_note_id = scn.id
    INNER JOIN tax_codes tc ON tc.id = scnl.tax_code_id
    INNER JOIN customers c ON c.id = scn.customer_id
    WHERE scn.document_status = 'posted' AND tc.rate_basis_points > 0;

    INSERT INTO tax_entries (
      id, tax_date, source_type, source_id, source_line_id, source_number, party_name,
      tax_code_id, tax_code_name, rate_basis_points, vat_category, direction,
      net_amount_minor, vat_amount_minor, output_vat_minor, recoverable_vat_minor,
      supply_emirate, project_id, created_at
    )
    SELECT lower(hex(randomblob(16))), pi.invoice_date, 'purchase_invoice', pi.id, pil.id,
      pi.internal_number, s.name, tc.id, tc.name, tc.rate_basis_points, 'standard', 'purchases',
      pil.net_amount_minor, pil.tax_amount_minor, 0, pil.tax_amount_minor, NULL,
      COALESCE(pil.project_id, pi.project_id), '${now}'
    FROM purchase_invoices pi
    INNER JOIN purchase_invoice_lines pil ON pil.purchase_invoice_id = pi.id
    INNER JOIN tax_codes tc ON tc.id = pil.tax_code_id
    INNER JOIN suppliers s ON s.id = pi.supplier_id
    WHERE pi.document_status = 'posted' AND tc.rate_basis_points > 0;

    INSERT INTO tax_entries (
      id, tax_date, source_type, source_id, source_line_id, source_number, party_name,
      tax_code_id, tax_code_name, rate_basis_points, vat_category, direction,
      net_amount_minor, vat_amount_minor, output_vat_minor, recoverable_vat_minor,
      supply_emirate, project_id, created_at
    )
    SELECT lower(hex(randomblob(16))), bt.date, 'bank_transaction', bt.id, btl.id,
      bt.transaction_number, NULL, tc.id, tc.name, tc.rate_basis_points, 'standard',
      CASE WHEN bt.type = 'money_in' THEN 'sales' ELSE 'purchases' END,
      btl.net_amount_minor, btl.tax_amount_minor,
      CASE WHEN bt.type = 'money_in' THEN btl.tax_amount_minor ELSE 0 END,
      CASE WHEN bt.type = 'money_out' THEN btl.tax_amount_minor ELSE 0 END,
      NULL, btl.project_id, '${now}'
    FROM bank_transactions bt
    INNER JOIN bank_transaction_lines btl ON btl.bank_transaction_id = bt.id
    INNER JOIN tax_codes tc ON tc.id = btl.tax_code_id
    WHERE bt.document_status = 'posted' AND tc.rate_basis_points > 0;

    INSERT OR IGNORE INTO vat_data_review (
      id, source_type, source_id, source_line_id, tax_date, issue_type, details, status, created_at
    )
    SELECT lower(hex(randomblob(16))), 'sales_invoice', si.id, sil.id, si.invoice_date,
      'ambiguous_zero_rate', 'Historical 0% Sales Invoice line requires Zero Rated, Exempt, or Out-of-Scope classification.', 'open', '${now}'
    FROM sales_invoices si INNER JOIN sales_invoice_lines sil ON sil.invoice_id = si.id
    INNER JOIN tax_codes tc ON tc.id = sil.tax_code_id
    WHERE si.document_status = 'posted' AND tc.rate_basis_points = 0;
    INSERT OR IGNORE INTO vat_data_review (
      id, source_type, source_id, source_line_id, tax_date, issue_type, details, status, created_at
    )
    SELECT lower(hex(randomblob(16))), 'sales_credit_note', scn.id, scnl.id, scn.date,
      'ambiguous_zero_rate', 'Historical 0% Sales Credit Note line requires Zero Rated, Exempt, or Out-of-Scope classification.', 'open', '${now}'
    FROM sales_credit_notes scn INNER JOIN sales_credit_note_lines scnl ON scnl.credit_note_id = scn.id
    INNER JOIN tax_codes tc ON tc.id = scnl.tax_code_id
    WHERE scn.document_status = 'posted' AND tc.rate_basis_points = 0;
    INSERT OR IGNORE INTO vat_data_review (
      id, source_type, source_id, source_line_id, tax_date, issue_type, details, status, created_at
    )
    SELECT lower(hex(randomblob(16))), 'purchase_invoice', pi.id, pil.id, pi.invoice_date,
      'ambiguous_zero_rate', 'Historical 0% Purchase Invoice line requires Exempt, Out-of-Scope, or another supported classification.', 'open', '${now}'
    FROM purchase_invoices pi INNER JOIN purchase_invoice_lines pil ON pil.purchase_invoice_id = pi.id
    INNER JOIN tax_codes tc ON tc.id = pil.tax_code_id
    WHERE pi.document_status = 'posted' AND tc.rate_basis_points = 0;
    INSERT OR IGNORE INTO vat_data_review (
      id, source_type, source_id, source_line_id, tax_date, issue_type, details, status, created_at
    )
    SELECT lower(hex(randomblob(16))), 'bank_transaction', bt.id, btl.id, bt.date,
      'ambiguous_zero_rate', 'Historical 0% Bank Transaction line requires an explicit VAT classification.', 'open', '${now}'
    FROM bank_transactions bt INNER JOIN bank_transaction_lines btl ON btl.bank_transaction_id = bt.id
    INNER JOIN tax_codes tc ON tc.id = btl.tax_code_id
    WHERE bt.document_status = 'posted' AND tc.rate_basis_points = 0;

    INSERT OR IGNORE INTO vat_data_review (
      id, source_type, source_id, source_line_id, tax_date, issue_type, details, status, created_at
    )
    SELECT lower(hex(randomblob(16))), source_type, source_id, source_line_id, tax_date,
      'missing_emirate', 'Historical standard-rated Sale has no reviewed supply Emirate.', 'open', '${now}'
    FROM tax_entries
    WHERE direction = 'sales' AND vat_category = 'standard' AND supply_emirate IS NULL;
  `);
}

function upgradeToPhase7(sqlite: Database.Database) {
  const now = new Date().toISOString();
  sqlite.exec(`
    ALTER TABLE customers ADD COLUMN legal_name TEXT;
    ALTER TABLE customers ADD COLUMN trn TEXT;
    ALTER TABLE customers ADD COLUMN legal_registration_identifier TEXT;
    ALTER TABLE customers ADD COLUMN electronic_address TEXT;
    ALTER TABLE customers ADD COLUMN electronic_address_scheme TEXT;
    ALTER TABLE customers ADD COLUMN address_line_1 TEXT;
    ALTER TABLE customers ADD COLUMN city TEXT;
    ALTER TABLE customers ADD COLUMN country_subdivision TEXT;
    ALTER TABLE customers ADD COLUMN country_code TEXT;
    ALTER TABLE customers ADD COLUMN buyer_reference TEXT;

    ALTER TABLE sales_invoices ADD COLUMN einvoice_transaction_flags_json TEXT NOT NULL
      DEFAULT '{"freeTradeZone":false,"deemedSupply":false,"marginScheme":false,"summaryInvoice":false,"continuousSupply":false,"agentBilling":false,"eCommerce":false,"export":false}';

    ALTER TABLE sales_credit_notes ADD COLUMN einvoice_reason_code TEXT;
    ALTER TABLE sales_credit_notes ADD COLUMN einvoice_transaction_flags_json TEXT NOT NULL
      DEFAULT '{"freeTradeZone":false,"deemedSupply":false,"marginScheme":false,"summaryInvoice":false,"continuousSupply":false,"agentBilling":false,"eCommerce":false,"export":false}';

    CREATE TABLE business_einvoice_settings (
      id TEXT PRIMARY KEY NOT NULL,
      enabled INTEGER NOT NULL DEFAULT 0,
      legal_name TEXT,
      legal_registration_identifier TEXT,
      address_line_1 TEXT,
      city TEXT,
      country_subdivision TEXT,
      country_code TEXT NOT NULL DEFAULT 'AE',
      participant_identifier TEXT,
      participant_identifier_scheme TEXT,
      endpoint_identifier TEXT,
      endpoint_identifier_scheme TEXT,
      asp_provider_key TEXT,
      asp_environment TEXT NOT NULL DEFAULT 'disabled'
        CHECK (asp_environment IN ('disabled', 'mock', 'sandbox', 'production')),
      specification_version TEXT NOT NULL DEFAULT '1.0.4',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    INSERT INTO business_einvoice_settings (
      id, enabled, country_code, asp_environment, specification_version, created_at, updated_at
    ) VALUES ('default', 0, 'AE', 'disabled', '1.0.4', '${now}', '${now}');

    CREATE TABLE einvoice_documents (
      id TEXT PRIMARY KEY NOT NULL,
      source_type TEXT NOT NULL CHECK (source_type IN ('sales_invoice', 'sales_credit_note')),
      source_id TEXT NOT NULL,
      document_type TEXT NOT NULL CHECK (document_type IN ('invoice', 'credit_note')),
      uuid TEXT NOT NULL,
      specification_version TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'NotPrepared'
        CHECK (status IN ('NotPrepared', 'NeedsData', 'ValidationFailed', 'Ready', 'Submitted', 'Accepted', 'Rejected')),
      canonical_json TEXT,
      xml_payload TEXT,
      payload_hash TEXT,
      validation_json TEXT,
      provider_key TEXT,
      provider_environment TEXT,
      exchange_status TEXT,
      reporting_status TEXT,
      last_error TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      validated_at TEXT,
      submitted_at TEXT,
      accepted_at TEXT,
      rejected_at TEXT
    );
    CREATE UNIQUE INDEX einvoice_document_source_idx
      ON einvoice_documents(source_type, source_id);
    CREATE UNIQUE INDEX einvoice_document_uuid_idx ON einvoice_documents(uuid);
    CREATE INDEX einvoice_document_status_idx ON einvoice_documents(status, updated_at);

    CREATE TABLE einvoice_submissions (
      id TEXT PRIMARY KEY NOT NULL,
      document_id TEXT NOT NULL REFERENCES einvoice_documents(id) ON DELETE CASCADE,
      provider_key TEXT NOT NULL,
      provider_environment TEXT NOT NULL,
      attempt_number INTEGER NOT NULL,
      status TEXT NOT NULL CHECK (status IN ('Submitted', 'Accepted', 'Rejected', 'Failed')),
      provider_request_id TEXT,
      exchange_status TEXT,
      reporting_status TEXT,
      response_code TEXT,
      response_payload TEXT,
      error_message TEXT,
      submitted_at TEXT NOT NULL,
      responded_at TEXT,
      created_at TEXT NOT NULL,
      CHECK (attempt_number > 0)
    );
    CREATE UNIQUE INDEX einvoice_submission_attempt_idx
      ON einvoice_submissions(document_id, attempt_number);
    CREATE INDEX einvoice_submission_document_idx
      ON einvoice_submissions(document_id, created_at);
  `);
}

function upgradeToPhase8(sqlite: Database.Database) {
  sqlite.exec(`
    ALTER TABLE suppliers ADD COLUMN legal_name TEXT;
    ALTER TABLE suppliers ADD COLUMN trn TEXT;
    ALTER TABLE suppliers ADD COLUMN legal_registration_identifier TEXT;
    ALTER TABLE suppliers ADD COLUMN electronic_address TEXT;
    ALTER TABLE suppliers ADD COLUMN electronic_address_scheme TEXT;
    ALTER TABLE suppliers ADD COLUMN registered_address TEXT;
    ALTER TABLE suppliers ADD COLUMN country_code TEXT;

    CREATE INDEX supplier_einvoice_endpoint_idx
      ON suppliers(electronic_address_scheme, electronic_address)
      WHERE electronic_address IS NOT NULL;
    CREATE INDEX supplier_einvoice_trn_idx ON suppliers(trn) WHERE trn IS NOT NULL;
    CREATE INDEX supplier_einvoice_registration_idx
      ON suppliers(legal_registration_identifier)
      WHERE legal_registration_identifier IS NOT NULL;

    CREATE TABLE inbound_einvoice_documents (
      id TEXT PRIMARY KEY NOT NULL,
      provider_key TEXT NOT NULL,
      environment TEXT NOT NULL,
      provider_document_id TEXT,
      document_type TEXT NOT NULL CHECK (document_type IN ('invoice', 'credit_note')),
      specification_version TEXT NOT NULL,
      document_uuid TEXT NOT NULL,
      seller_endpoint_id TEXT,
      seller_endpoint_scheme TEXT,
      seller_trn TEXT,
      seller_legal_registration_identifier TEXT,
      seller_legal_name TEXT NOT NULL,
      buyer_endpoint_id TEXT,
      buyer_endpoint_scheme TEXT,
      buyer_trn TEXT,
      buyer_legal_registration_identifier TEXT,
      buyer_legal_name TEXT,
      document_number TEXT NOT NULL,
      issue_date TEXT NOT NULL,
      tax_date TEXT,
      due_date TEXT,
      currency_code TEXT NOT NULL,
      source_invoice_reference TEXT,
      status TEXT NOT NULL DEFAULT 'Received' CHECK (status IN (
        'Received', 'ValidationFailed', 'Validated', 'NeedsSupplier', 'NeedsReview',
        'ReadyForDraft', 'DraftCreated', 'Processed', 'Rejected', 'Archived'
      )),
      network_status TEXT,
      raw_xml TEXT NOT NULL,
      raw_hash TEXT NOT NULL,
      canonical_json TEXT NOT NULL,
      validation_result_json TEXT,
      subtotal_minor INTEGER NOT NULL,
      allowance_total_minor INTEGER NOT NULL DEFAULT 0,
      charge_total_minor INTEGER NOT NULL DEFAULT 0,
      tax_minor INTEGER NOT NULL,
      total_minor INTEGER NOT NULL,
      amount_due_minor INTEGER NOT NULL,
      buyer_identity_verified INTEGER NOT NULL DEFAULT 0,
      supplier_id TEXT REFERENCES suppliers(id),
      purchase_order_id TEXT REFERENCES purchase_orders(id),
      goods_receipt_id TEXT REFERENCES goods_receipts(id),
      purchase_invoice_id TEXT REFERENCES purchase_invoices(id) ON DELETE SET NULL,
      duplicate_of_id TEXT REFERENCES inbound_einvoice_documents(id),
      duplicate_kind TEXT CHECK (duplicate_kind IN ('hard', 'likely')),
      last_error TEXT,
      rejection_reason TEXT,
      received_at TEXT NOT NULL,
      validated_at TEXT,
      reviewed_by TEXT,
      reviewed_at TEXT,
      archived_at TEXT
    );
    CREATE UNIQUE INDEX inbound_einvoice_provider_document_idx
      ON inbound_einvoice_documents(provider_key, environment, provider_document_id)
      WHERE provider_document_id IS NOT NULL;
    CREATE UNIQUE INDEX inbound_einvoice_raw_hash_idx ON inbound_einvoice_documents(raw_hash);
    CREATE UNIQUE INDEX inbound_einvoice_uuid_seller_idx
      ON inbound_einvoice_documents(
        document_uuid,
        COALESCE(seller_endpoint_scheme, ''),
        COALESCE(seller_endpoint_id, ''),
        COALESCE(seller_trn, ''),
        COALESCE(seller_legal_registration_identifier, '')
      );
    CREATE INDEX inbound_einvoice_status_received_idx
      ON inbound_einvoice_documents(status, received_at);
    CREATE INDEX inbound_einvoice_supplier_number_idx
      ON inbound_einvoice_documents(supplier_id, document_number);
    CREATE INDEX inbound_einvoice_purchase_order_idx
      ON inbound_einvoice_documents(purchase_order_id);
    CREATE INDEX inbound_einvoice_goods_receipt_idx
      ON inbound_einvoice_documents(goods_receipt_id);
    CREATE INDEX inbound_einvoice_purchase_invoice_idx
      ON inbound_einvoice_documents(purchase_invoice_id);

    CREATE TABLE inbound_einvoice_lines (
      id TEXT PRIMARY KEY NOT NULL,
      inbound_document_id TEXT NOT NULL REFERENCES inbound_einvoice_documents(id) ON DELETE CASCADE,
      source_line_id TEXT NOT NULL,
      order_line_reference TEXT,
      supplier_item_identifier TEXT,
      erp_item_identifier TEXT,
      description TEXT NOT NULL,
      item_name TEXT,
      quantity_micros INTEGER NOT NULL CHECK (quantity_micros > 0),
      unit_code TEXT NOT NULL,
      unit_price_minor INTEGER NOT NULL CHECK (unit_price_minor >= 0),
      net_amount_minor INTEGER NOT NULL CHECK (net_amount_minor >= 0),
      tax_amount_minor INTEGER NOT NULL CHECK (tax_amount_minor >= 0),
      gross_amount_minor INTEGER NOT NULL CHECK (gross_amount_minor >= 0),
      tax_category TEXT NOT NULL,
      tax_rate_basis_points INTEGER NOT NULL CHECK (tax_rate_basis_points >= 0),
      match_status TEXT NOT NULL DEFAULT 'Unmatched'
        CHECK (match_status IN ('Matched', 'Possible Match', 'Unmatched')),
      purchase_order_line_id TEXT REFERENCES purchase_order_lines(id),
      item_id TEXT REFERENCES inventory_items(id),
      expense_account_id TEXT REFERENCES accounts(id),
      tax_code_id TEXT REFERENCES tax_codes(id),
      project_id TEXT REFERENCES projects(id),
      position INTEGER NOT NULL
    );
    CREATE UNIQUE INDEX inbound_einvoice_line_position_idx
      ON inbound_einvoice_lines(inbound_document_id, position);
    CREATE INDEX inbound_einvoice_line_order_idx
      ON inbound_einvoice_lines(purchase_order_line_id);
    CREATE INDEX inbound_einvoice_line_item_idx ON inbound_einvoice_lines(item_id);

    CREATE TABLE supplier_einvoice_identities (
      id TEXT PRIMARY KEY NOT NULL,
      supplier_id TEXT NOT NULL REFERENCES suppliers(id) ON DELETE CASCADE,
      identity_type TEXT NOT NULL CHECK (identity_type IN ('endpoint', 'trn', 'legal_registration')),
      identifier TEXT NOT NULL,
      scheme TEXT NOT NULL DEFAULT '',
      confirmed_by TEXT NOT NULL,
      confirmed_at TEXT NOT NULL,
      created_at TEXT NOT NULL
    );
    CREATE UNIQUE INDEX supplier_einvoice_identity_value_idx
      ON supplier_einvoice_identities(identity_type, scheme, identifier);
    CREATE INDEX supplier_einvoice_identity_supplier_idx
      ON supplier_einvoice_identities(supplier_id);

    CREATE TABLE supplier_item_mappings (
      id TEXT PRIMARY KEY NOT NULL,
      supplier_id TEXT NOT NULL REFERENCES suppliers(id) ON DELETE CASCADE,
      supplier_item_identifier TEXT NOT NULL,
      item_id TEXT NOT NULL REFERENCES inventory_items(id),
      unit_code TEXT,
      confirmed_by TEXT NOT NULL,
      confirmed_at TEXT NOT NULL
    );
    CREATE UNIQUE INDEX supplier_item_mapping_value_idx
      ON supplier_item_mappings(supplier_id, supplier_item_identifier);
    CREATE INDEX supplier_item_mapping_item_idx ON supplier_item_mappings(item_id);

    CREATE TABLE inbound_einvoice_events (
      id TEXT PRIMARY KEY NOT NULL,
      inbound_document_id TEXT NOT NULL REFERENCES inbound_einvoice_documents(id) ON DELETE CASCADE,
      provider_key TEXT NOT NULL,
      event_type TEXT NOT NULL,
      status TEXT NOT NULL,
      provider_event_id TEXT,
      raw_response TEXT,
      created_by TEXT,
      created_at TEXT NOT NULL
    );
    CREATE UNIQUE INDEX inbound_einvoice_provider_event_idx
      ON inbound_einvoice_events(provider_key, provider_event_id)
      WHERE provider_event_id IS NOT NULL;
    CREATE INDEX inbound_einvoice_event_document_idx
      ON inbound_einvoice_events(inbound_document_id, created_at);

    ALTER TABLE purchase_invoices ADD COLUMN inbound_einvoice_document_id TEXT
      REFERENCES inbound_einvoice_documents(id);
    CREATE UNIQUE INDEX purchase_invoice_inbound_source_idx
      ON purchase_invoices(inbound_einvoice_document_id)
      WHERE inbound_einvoice_document_id IS NOT NULL;
    CREATE INDEX purchase_invoice_supplier_document_idx
      ON purchase_invoices(supplier_id, supplier_invoice_number, document_status);

    CREATE TRIGGER inbound_einvoice_original_immutable
    BEFORE UPDATE OF provider_key, environment, provider_document_id, document_type,
      specification_version, document_uuid, raw_xml, raw_hash, canonical_json, received_at
    ON inbound_einvoice_documents
    WHEN NEW.provider_key IS NOT OLD.provider_key
      OR NEW.environment IS NOT OLD.environment
      OR NEW.provider_document_id IS NOT OLD.provider_document_id
      OR NEW.document_type IS NOT OLD.document_type
      OR NEW.specification_version IS NOT OLD.specification_version
      OR NEW.document_uuid IS NOT OLD.document_uuid
      OR NEW.raw_xml IS NOT OLD.raw_xml
      OR NEW.raw_hash IS NOT OLD.raw_hash
      OR NEW.canonical_json IS NOT OLD.canonical_json
      OR NEW.received_at IS NOT OLD.received_at
    BEGIN
      SELECT RAISE(ABORT, 'Inbound eInvoice original payload is immutable');
    END;
    CREATE TRIGGER inbound_einvoice_no_delete
    BEFORE DELETE ON inbound_einvoice_documents
    BEGIN
      SELECT RAISE(ABORT, 'Inbound eInvoice documents must be archived, not deleted');
    END;
    CREATE TRIGGER inbound_einvoice_line_source_immutable
    BEFORE UPDATE OF source_line_id, order_line_reference, supplier_item_identifier,
      erp_item_identifier, quantity_micros, unit_code, unit_price_minor,
      net_amount_minor, tax_amount_minor, gross_amount_minor, tax_category,
      tax_rate_basis_points, position
    ON inbound_einvoice_lines
    BEGIN
      SELECT RAISE(ABORT, 'Inbound eInvoice source line facts are immutable');
    END;
    CREATE TRIGGER inbound_einvoice_events_no_update
    BEFORE UPDATE ON inbound_einvoice_events
    BEGIN
      SELECT RAISE(ABORT, 'Inbound eInvoice history is append-only');
    END;
    CREATE TRIGGER inbound_einvoice_events_no_delete
    BEFORE DELETE ON inbound_einvoice_events
    BEGIN
      SELECT RAISE(ABORT, 'Inbound eInvoice history is append-only');
    END;
  `);
}

function upgradeToPhase9(sqlite: Database.Database) {
  const now = new Date().toISOString();
  sqlite.exec(`
    CREATE TABLE currencies (
      code TEXT PRIMARY KEY NOT NULL CHECK (length(code) = 3 AND code = upper(code)),
      name TEXT NOT NULL,
      symbol TEXT,
      minor_unit INTEGER NOT NULL CHECK (minor_unit BETWEEN 0 AND 6),
      is_base INTEGER NOT NULL DEFAULT 0 CHECK (is_base IN (0, 1)),
      is_active INTEGER NOT NULL DEFAULT 1 CHECK (is_active IN (0, 1)),
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE UNIQUE INDEX currency_single_base_idx ON currencies(is_base) WHERE is_base = 1;
    CREATE INDEX currency_active_idx ON currencies(is_active, code);
    INSERT INTO currencies (code, name, symbol, minor_unit, is_base, is_active, created_at, updated_at)
    VALUES
      ('AED', 'UAE Dirham', 'د.إ', 2, 1, 1, '${now}', '${now}'),
      ('USD', 'US Dollar', '$', 2, 0, 1, '${now}', '${now}'),
      ('EUR', 'Euro', '€', 2, 0, 1, '${now}', '${now}'),
      ('JPY', 'Japanese Yen', '¥', 0, 0, 1, '${now}', '${now}');

    CREATE TABLE business_currency_settings (
      id TEXT PRIMARY KEY NOT NULL CHECK (id = 'default'),
      base_currency_code TEXT NOT NULL REFERENCES currencies(code),
      metadata_source TEXT NOT NULL DEFAULT 'migration_default'
        CHECK (metadata_source IN ('migration_default', 'registry', 'configured', 'backup')),
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    INSERT INTO business_currency_settings
      (id, base_currency_code, metadata_source, created_at, updated_at)
    VALUES ('default', 'AED', 'migration_default', '${now}', '${now}');

    CREATE TABLE exchange_rates (
      id TEXT PRIMARY KEY NOT NULL,
      currency_code TEXT NOT NULL REFERENCES currencies(code),
      rate_date TEXT NOT NULL,
      rate_to_base TEXT NOT NULL,
      source TEXT NOT NULL CHECK (source IN ('Manual', 'CBUAE', 'Imported', 'FutureProvider')),
      source_reference TEXT,
      created_by TEXT,
      created_at TEXT NOT NULL
    );
    CREATE UNIQUE INDEX exchange_rate_currency_date_source_idx
      ON exchange_rates(currency_code, rate_date, source);
    CREATE INDEX exchange_rate_date_idx ON exchange_rates(rate_date, currency_code);

    ALTER TABLE customers ADD COLUMN default_currency_code TEXT REFERENCES currencies(code);
    ALTER TABLE suppliers ADD COLUMN default_currency_code TEXT REFERENCES currencies(code);
    UPDATE customers SET default_currency_code = 'AED' WHERE default_currency_code IS NULL;
    UPDATE suppliers SET default_currency_code = 'AED' WHERE default_currency_code IS NULL;

    INSERT OR IGNORE INTO accounts
      (id, code, name, type, subtype, is_system, is_active, created_at, updated_at)
    VALUES
      ('acct-realized-fx-gain-4200', '4200', 'Realized FX Gain', 'income', 'other_income', 1, 1, '${now}', '${now}'),
      ('acct-realized-fx-loss-6200', '6200', 'Realized FX Loss', 'expense', 'other_expense', 1, 1, '${now}', '${now}');
    ALTER TABLE business_accounting_settings ADD COLUMN realized_fx_gain_account_id TEXT REFERENCES accounts(id);
    ALTER TABLE business_accounting_settings ADD COLUMN realized_fx_loss_account_id TEXT REFERENCES accounts(id);
    UPDATE business_accounting_settings
      SET realized_fx_gain_account_id = 'acct-realized-fx-gain-4200',
          realized_fx_loss_account_id = 'acct-realized-fx-loss-6200',
          updated_at = '${now}'
      WHERE id = 'default';

    ALTER TABLE sales_invoices ADD COLUMN currency_code TEXT NOT NULL DEFAULT 'AED';
    ALTER TABLE sales_invoices ADD COLUMN exchange_rate_to_base TEXT NOT NULL DEFAULT '1';
    ALTER TABLE sales_invoices ADD COLUMN exchange_rate_date TEXT NOT NULL DEFAULT '';
    ALTER TABLE sales_invoices ADD COLUMN exchange_rate_source TEXT NOT NULL DEFAULT 'Base';
    ALTER TABLE sales_invoices ADD COLUMN base_subtotal_minor INTEGER NOT NULL DEFAULT 0;
    ALTER TABLE sales_invoices ADD COLUMN base_tax_minor INTEGER NOT NULL DEFAULT 0;
    ALTER TABLE sales_invoices ADD COLUMN base_total_minor INTEGER NOT NULL DEFAULT 0;
    UPDATE sales_invoices SET exchange_rate_date = tax_date,
      base_subtotal_minor = subtotal_minor, base_tax_minor = tax_minor, base_total_minor = total_minor;

    ALTER TABLE sales_credit_notes ADD COLUMN currency_code TEXT NOT NULL DEFAULT 'AED';
    ALTER TABLE sales_credit_notes ADD COLUMN exchange_rate_to_base TEXT NOT NULL DEFAULT '1';
    ALTER TABLE sales_credit_notes ADD COLUMN exchange_rate_date TEXT NOT NULL DEFAULT '';
    ALTER TABLE sales_credit_notes ADD COLUMN exchange_rate_source TEXT NOT NULL DEFAULT 'Base';
    ALTER TABLE sales_credit_notes ADD COLUMN base_subtotal_minor INTEGER NOT NULL DEFAULT 0;
    ALTER TABLE sales_credit_notes ADD COLUMN base_tax_minor INTEGER NOT NULL DEFAULT 0;
    ALTER TABLE sales_credit_notes ADD COLUMN base_total_minor INTEGER NOT NULL DEFAULT 0;
    UPDATE sales_credit_notes SET exchange_rate_date = tax_date,
      base_subtotal_minor = subtotal_minor, base_tax_minor = tax_minor, base_total_minor = total_minor;

    ALTER TABLE purchase_orders ADD COLUMN currency_code TEXT NOT NULL DEFAULT 'AED';
    ALTER TABLE purchase_orders ADD COLUMN exchange_rate_to_base TEXT NOT NULL DEFAULT '1';
    ALTER TABLE purchase_orders ADD COLUMN exchange_rate_date TEXT NOT NULL DEFAULT '';
    ALTER TABLE purchase_orders ADD COLUMN exchange_rate_source TEXT NOT NULL DEFAULT 'Base';
    ALTER TABLE purchase_orders ADD COLUMN base_subtotal_minor INTEGER NOT NULL DEFAULT 0;
    ALTER TABLE purchase_orders ADD COLUMN base_tax_minor INTEGER NOT NULL DEFAULT 0;
    ALTER TABLE purchase_orders ADD COLUMN base_total_minor INTEGER NOT NULL DEFAULT 0;
    UPDATE purchase_orders SET exchange_rate_date = date,
      base_subtotal_minor = subtotal_minor, base_tax_minor = tax_minor, base_total_minor = total_minor;

    ALTER TABLE purchase_invoices ADD COLUMN currency_code TEXT NOT NULL DEFAULT 'AED';
    ALTER TABLE purchase_invoices ADD COLUMN exchange_rate_to_base TEXT NOT NULL DEFAULT '1';
    ALTER TABLE purchase_invoices ADD COLUMN exchange_rate_date TEXT NOT NULL DEFAULT '';
    ALTER TABLE purchase_invoices ADD COLUMN exchange_rate_source TEXT NOT NULL DEFAULT 'Base';
    ALTER TABLE purchase_invoices ADD COLUMN base_subtotal_minor INTEGER NOT NULL DEFAULT 0;
    ALTER TABLE purchase_invoices ADD COLUMN base_tax_minor INTEGER NOT NULL DEFAULT 0;
    ALTER TABLE purchase_invoices ADD COLUMN base_total_minor INTEGER NOT NULL DEFAULT 0;
    UPDATE purchase_invoices SET exchange_rate_date = tax_date,
      base_subtotal_minor = subtotal_minor, base_tax_minor = tax_minor, base_total_minor = total_minor;

    ALTER TABLE receipts ADD COLUMN currency_code TEXT NOT NULL DEFAULT 'AED';
    ALTER TABLE receipts ADD COLUMN exchange_rate_to_base TEXT NOT NULL DEFAULT '1';
    ALTER TABLE receipts ADD COLUMN exchange_rate_date TEXT NOT NULL DEFAULT '';
    ALTER TABLE receipts ADD COLUMN exchange_rate_source TEXT NOT NULL DEFAULT 'Base';
    ALTER TABLE receipts ADD COLUMN base_amount_minor INTEGER NOT NULL DEFAULT 0;
    ALTER TABLE receipts ADD COLUMN released_carrying_amount_minor INTEGER NOT NULL DEFAULT 0;
    ALTER TABLE receipts ADD COLUMN realized_fx_amount_minor INTEGER NOT NULL DEFAULT 0;
    UPDATE receipts SET exchange_rate_date = date, base_amount_minor = amount_minor,
      released_carrying_amount_minor = amount_minor, realized_fx_amount_minor = 0;

    ALTER TABLE supplier_payments ADD COLUMN currency_code TEXT NOT NULL DEFAULT 'AED';
    ALTER TABLE supplier_payments ADD COLUMN exchange_rate_to_base TEXT NOT NULL DEFAULT '1';
    ALTER TABLE supplier_payments ADD COLUMN exchange_rate_date TEXT NOT NULL DEFAULT '';
    ALTER TABLE supplier_payments ADD COLUMN exchange_rate_source TEXT NOT NULL DEFAULT 'Base';
    ALTER TABLE supplier_payments ADD COLUMN base_amount_minor INTEGER NOT NULL DEFAULT 0;
    ALTER TABLE supplier_payments ADD COLUMN released_carrying_amount_minor INTEGER NOT NULL DEFAULT 0;
    ALTER TABLE supplier_payments ADD COLUMN realized_fx_amount_minor INTEGER NOT NULL DEFAULT 0;
    UPDATE supplier_payments SET exchange_rate_date = date, base_amount_minor = amount_minor,
      released_carrying_amount_minor = amount_minor, realized_fx_amount_minor = 0;

    ALTER TABLE receipt_allocations ADD COLUMN foreign_amount_allocated INTEGER NOT NULL DEFAULT 0;
    ALTER TABLE receipt_allocations ADD COLUMN base_carrying_amount_released INTEGER NOT NULL DEFAULT 0;
    ALTER TABLE receipt_allocations ADD COLUMN settlement_base_amount INTEGER NOT NULL DEFAULT 0;
    ALTER TABLE receipt_allocations ADD COLUMN realized_fx_amount INTEGER NOT NULL DEFAULT 0;
    UPDATE receipt_allocations SET foreign_amount_allocated = amount_minor,
      base_carrying_amount_released = amount_minor, settlement_base_amount = amount_minor;

    ALTER TABLE supplier_payment_allocations ADD COLUMN foreign_amount_allocated INTEGER NOT NULL DEFAULT 0;
    ALTER TABLE supplier_payment_allocations ADD COLUMN base_carrying_amount_released INTEGER NOT NULL DEFAULT 0;
    ALTER TABLE supplier_payment_allocations ADD COLUMN settlement_base_amount INTEGER NOT NULL DEFAULT 0;
    ALTER TABLE supplier_payment_allocations ADD COLUMN realized_fx_amount INTEGER NOT NULL DEFAULT 0;
    UPDATE supplier_payment_allocations SET foreign_amount_allocated = amount_minor,
      base_carrying_amount_released = amount_minor, settlement_base_amount = amount_minor;

    ALTER TABLE sales_credit_note_allocations ADD COLUMN foreign_amount_allocated INTEGER NOT NULL DEFAULT 0;
    ALTER TABLE sales_credit_note_allocations ADD COLUMN base_carrying_amount_released INTEGER NOT NULL DEFAULT 0;
    UPDATE sales_credit_note_allocations SET foreign_amount_allocated = amount_minor,
      base_carrying_amount_released = amount_minor;

    ALTER TABLE tax_entries ADD COLUMN document_currency TEXT NOT NULL DEFAULT 'AED';
    ALTER TABLE tax_entries ADD COLUMN foreign_net_minor INTEGER NOT NULL DEFAULT 0;
    ALTER TABLE tax_entries ADD COLUMN foreign_vat_minor INTEGER NOT NULL DEFAULT 0;
    ALTER TABLE tax_entries ADD COLUMN exchange_rate_to_base TEXT NOT NULL DEFAULT '1';
    ALTER TABLE tax_entries ADD COLUMN base_net_minor INTEGER NOT NULL DEFAULT 0;
    ALTER TABLE tax_entries ADD COLUMN base_vat_minor INTEGER NOT NULL DEFAULT 0;
    ALTER TABLE tax_entries ADD COLUMN rate_date TEXT NOT NULL DEFAULT '';
    ALTER TABLE tax_entries ADD COLUMN rate_source TEXT NOT NULL DEFAULT 'Base';
    UPDATE tax_entries SET foreign_net_minor = net_amount_minor,
      foreign_vat_minor = vat_amount_minor, base_net_minor = net_amount_minor,
      base_vat_minor = vat_amount_minor, rate_date = tax_date;

    CREATE INDEX sales_invoice_currency_idx ON sales_invoices(currency_code, document_status);
    CREATE INDEX purchase_invoice_currency_idx ON purchase_invoices(currency_code, document_status);
    CREATE INDEX receipt_currency_idx ON receipts(currency_code, document_status);
    CREATE INDEX supplier_payment_currency_idx ON supplier_payments(currency_code, document_status);

    CREATE TRIGGER sales_invoice_currency_exists_insert
    BEFORE INSERT ON sales_invoices WHEN NOT EXISTS (SELECT 1 FROM currencies WHERE code = NEW.currency_code)
    BEGIN SELECT RAISE(ABORT, 'Sales Invoice currency is not configured'); END;
    CREATE TRIGGER sales_invoice_currency_exists_update
    BEFORE UPDATE OF currency_code ON sales_invoices WHEN NOT EXISTS (SELECT 1 FROM currencies WHERE code = NEW.currency_code)
    BEGIN SELECT RAISE(ABORT, 'Sales Invoice currency is not configured'); END;
    CREATE TRIGGER sales_credit_note_currency_exists_insert
    BEFORE INSERT ON sales_credit_notes WHEN NOT EXISTS (SELECT 1 FROM currencies WHERE code = NEW.currency_code)
    BEGIN SELECT RAISE(ABORT, 'Sales Credit Note currency is not configured'); END;
    CREATE TRIGGER sales_credit_note_currency_exists_update
    BEFORE UPDATE OF currency_code ON sales_credit_notes WHEN NOT EXISTS (SELECT 1 FROM currencies WHERE code = NEW.currency_code)
    BEGIN SELECT RAISE(ABORT, 'Sales Credit Note currency is not configured'); END;
    CREATE TRIGGER purchase_order_currency_exists_insert
    BEFORE INSERT ON purchase_orders WHEN NOT EXISTS (SELECT 1 FROM currencies WHERE code = NEW.currency_code)
    BEGIN SELECT RAISE(ABORT, 'Purchase Order currency is not configured'); END;
    CREATE TRIGGER purchase_order_currency_exists_update
    BEFORE UPDATE OF currency_code ON purchase_orders WHEN NOT EXISTS (SELECT 1 FROM currencies WHERE code = NEW.currency_code)
    BEGIN SELECT RAISE(ABORT, 'Purchase Order currency is not configured'); END;
    CREATE TRIGGER purchase_invoice_currency_exists_insert
    BEFORE INSERT ON purchase_invoices WHEN NOT EXISTS (SELECT 1 FROM currencies WHERE code = NEW.currency_code)
    BEGIN SELECT RAISE(ABORT, 'Purchase Invoice currency is not configured'); END;
    CREATE TRIGGER purchase_invoice_currency_exists_update
    BEFORE UPDATE OF currency_code ON purchase_invoices WHEN NOT EXISTS (SELECT 1 FROM currencies WHERE code = NEW.currency_code)
    BEGIN SELECT RAISE(ABORT, 'Purchase Invoice currency is not configured'); END;
    CREATE TRIGGER receipt_currency_exists_insert
    BEFORE INSERT ON receipts WHEN NOT EXISTS (SELECT 1 FROM currencies WHERE code = NEW.currency_code)
    BEGIN SELECT RAISE(ABORT, 'Receipt currency is not configured'); END;
    CREATE TRIGGER receipt_currency_exists_update
    BEFORE UPDATE OF currency_code ON receipts WHEN NOT EXISTS (SELECT 1 FROM currencies WHERE code = NEW.currency_code)
    BEGIN SELECT RAISE(ABORT, 'Receipt currency is not configured'); END;
    CREATE TRIGGER supplier_payment_currency_exists_insert
    BEFORE INSERT ON supplier_payments WHEN NOT EXISTS (SELECT 1 FROM currencies WHERE code = NEW.currency_code)
    BEGIN SELECT RAISE(ABORT, 'Supplier Payment currency is not configured'); END;
    CREATE TRIGGER supplier_payment_currency_exists_update
    BEFORE UPDATE OF currency_code ON supplier_payments WHEN NOT EXISTS (SELECT 1 FROM currencies WHERE code = NEW.currency_code)
    BEGIN SELECT RAISE(ABORT, 'Supplier Payment currency is not configured'); END;

    CREATE TRIGGER posted_sales_invoice_currency_immutable
    BEFORE UPDATE OF currency_code, exchange_rate_to_base, exchange_rate_date, exchange_rate_source
    ON sales_invoices WHEN OLD.document_status = 'posted' AND (
      NEW.currency_code <> OLD.currency_code OR NEW.exchange_rate_to_base <> OLD.exchange_rate_to_base
      OR NEW.exchange_rate_date <> OLD.exchange_rate_date OR NEW.exchange_rate_source <> OLD.exchange_rate_source)
    BEGIN SELECT RAISE(ABORT, 'Posted document currency and exchange rate are immutable'); END;
    CREATE TRIGGER posted_purchase_invoice_currency_immutable
    BEFORE UPDATE OF currency_code, exchange_rate_to_base, exchange_rate_date, exchange_rate_source
    ON purchase_invoices WHEN OLD.document_status = 'posted' AND (
      NEW.currency_code <> OLD.currency_code OR NEW.exchange_rate_to_base <> OLD.exchange_rate_to_base
      OR NEW.exchange_rate_date <> OLD.exchange_rate_date OR NEW.exchange_rate_source <> OLD.exchange_rate_source)
    BEGIN SELECT RAISE(ABORT, 'Posted document currency and exchange rate are immutable'); END;
    CREATE TRIGGER IF NOT EXISTS posted_credit_note_currency_immutable
    BEFORE UPDATE OF currency_code, exchange_rate_to_base, exchange_rate_date, exchange_rate_source
    ON sales_credit_notes WHEN OLD.document_status = 'posted' AND (
      NEW.currency_code <> OLD.currency_code OR NEW.exchange_rate_to_base <> OLD.exchange_rate_to_base
      OR NEW.exchange_rate_date <> OLD.exchange_rate_date OR NEW.exchange_rate_source <> OLD.exchange_rate_source)
    BEGIN SELECT RAISE(ABORT, 'Posted document currency and exchange rate are immutable'); END;
    CREATE TRIGGER IF NOT EXISTS posted_receipt_currency_immutable
    BEFORE UPDATE OF currency_code, exchange_rate_to_base, exchange_rate_date, exchange_rate_source
    ON receipts WHEN OLD.document_status = 'posted' AND (
      NEW.currency_code <> OLD.currency_code OR NEW.exchange_rate_to_base <> OLD.exchange_rate_to_base
      OR NEW.exchange_rate_date <> OLD.exchange_rate_date OR NEW.exchange_rate_source <> OLD.exchange_rate_source)
    BEGIN SELECT RAISE(ABORT, 'Posted document currency and exchange rate are immutable'); END;
    CREATE TRIGGER IF NOT EXISTS posted_supplier_payment_currency_immutable
    BEFORE UPDATE OF currency_code, exchange_rate_to_base, exchange_rate_date, exchange_rate_source
    ON supplier_payments WHEN OLD.document_status = 'posted' AND (
      NEW.currency_code <> OLD.currency_code OR NEW.exchange_rate_to_base <> OLD.exchange_rate_to_base
      OR NEW.exchange_rate_date <> OLD.exchange_rate_date OR NEW.exchange_rate_source <> OLD.exchange_rate_source)
    BEGIN SELECT RAISE(ABORT, 'Posted document currency and exchange rate are immutable'); END;
  `);
}

function upgradeToPhase10(sqlite: Database.Database) {
  sqlite.exec(`
    ALTER TABLE document_templates ADD COLUMN settings_json TEXT;
    ALTER TABLE document_templates ADD COLUMN custom_html TEXT;
    UPDATE document_templates
    SET settings_json = '{"templateType":"modern","primaryColor":"#356fd0","fontName":"Inter","footerText":"Thank you for your business","showTaxColumn":true}'
    WHERE settings_json IS NULL;
  `);
}

function upgradeToPhase11(sqlite: Database.Database) {
  sqlite.exec(`
    ALTER TABLE customers ADD COLUMN billing_address TEXT;
    ALTER TABLE customers ADD COLUMN delivery_address TEXT;
    ALTER TABLE customers ADD COLUMN is_active INTEGER NOT NULL DEFAULT 1;
  `);
}

function upgradeToPhase13(sqlite: Database.Database) {
  sqlite.exec(`
    CREATE TABLE custom_field_definitions (
      id TEXT PRIMARY KEY,
      entity_type TEXT NOT NULL,
      name TEXT NOT NULL,
      field_type TEXT NOT NULL,
      select_options TEXT NOT NULL DEFAULT '[]',
      position INTEGER NOT NULL DEFAULT 0,
      is_required INTEGER NOT NULL DEFAULT 0,
      show_in_list INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE TABLE custom_field_values (
      id TEXT PRIMARY KEY,
      definition_id TEXT NOT NULL REFERENCES custom_field_definitions(id) ON DELETE CASCADE,
      entity_id TEXT NOT NULL,
      value TEXT NOT NULL DEFAULT '',
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE UNIQUE INDEX custom_field_values_definition_entity ON custom_field_values(definition_id, entity_id);
    CREATE INDEX custom_field_definitions_entity ON custom_field_definitions(entity_type, position);
  `);
}

function upgradeToPhase14(sqlite: Database.Database) {
  sqlite.exec(`
    CREATE TABLE sent_emails (
      id TEXT PRIMARY KEY,
      message_id TEXT NOT NULL,
      from_address TEXT NOT NULL,
      to_addresses TEXT NOT NULL,
      cc_addresses TEXT NOT NULL DEFAULT '',
      subject TEXT NOT NULL,
      body_html TEXT NOT NULL,
      body_text TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL DEFAULT 'queued' CHECK (status IN ('queued','sent','delivered','failed')),
      related_entity_type TEXT,
      related_entity_id TEXT,
      related_document_number TEXT,
      attachment_filename TEXT,
      attachment_size_bytes INTEGER,
      sent_at TEXT,
      error_message TEXT,
      created_by TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE INDEX sent_emails_created_idx ON sent_emails (created_at);
    CREATE INDEX sent_emails_related_idx ON sent_emails (related_entity_type, related_entity_id);
  `);
}

function upgradeToPhase12(sqlite: Database.Database) {
  sqlite.exec(`
    ALTER TABLE business_accounting_settings ADD COLUMN project_padding INTEGER NOT NULL DEFAULT 4;
    ALTER TABLE business_accounting_settings ADD COLUMN goods_receipt_padding INTEGER NOT NULL DEFAULT 4;
    ALTER TABLE business_accounting_settings ADD COLUMN delivery_note_padding INTEGER NOT NULL DEFAULT 4;
    ALTER TABLE business_accounting_settings ADD COLUMN stock_adjustment_padding INTEGER NOT NULL DEFAULT 4;
    ALTER TABLE business_accounting_settings ADD COLUMN bank_transaction_padding INTEGER NOT NULL DEFAULT 4;
    ALTER TABLE business_accounting_settings ADD COLUMN bank_transfer_padding INTEGER NOT NULL DEFAULT 4;
    
    UPDATE business_accounting_settings SET
      project_padding = invoice_padding,
      goods_receipt_padding = invoice_padding,
      delivery_note_padding = invoice_padding,
      stock_adjustment_padding = invoice_padding,
      bank_transaction_padding = invoice_padding,
      bank_transfer_padding = invoice_padding;

    UPDATE customers SET is_active = 0 WHERE status = 'archived';
    UPDATE customers SET is_active = 1 WHERE status = 'active' OR status IS NULL;
    ALTER TABLE customers DROP COLUMN status;
  `);
}

export const businessMigrations = [
  { version: 0, name: "phase_0_baseline", up: createPhase0Baseline },
  {
    version: 1,
    name: "phase_1_accounting_core",
    up: upgradeToPhase1,
    foreignKeys: "off",
  },
  {
    version: 2,
    name: "phase_2_receivables_payables",
    up: upgradeToPhase2,
    foreignKeys: "off",
  },
  {
    version: 3,
    name: "phase_3_projects_operational_linking",
    up: upgradeToPhase3,
  },
  {
    version: 4,
    name: "phase_4_basic_inventory",
    up: upgradeToPhase4,
    foreignKeys: "off",
  },
  {
    version: 5,
    name: "phase_5_banking_reconciliation",
    up: upgradeToPhase5,
  },
  {
    version: 6,
    name: "phase_6_uae_vat_reporting",
    up: upgradeToPhase6,
  },
  {
    version: 7,
    name: "phase_7_outbound_einvoicing",
    up: upgradeToPhase7,
  },
  {
    version: 8,
    name: "phase_8_inbound_supplier_einvoicing",
    up: upgradeToPhase8,
  },
  {
    version: 9,
    name: "phase_9_multi_currency_foundation",
    up: upgradeToPhase9,
  },
  {
    version: 10,
    name: "document_template_settings",
    up: upgradeToPhase10,
  },
  {
    version: 11,
    name: "customer_addresses_active",
    up: upgradeToPhase11,
  },
  {
    version: 12,
    name: "numbering_padding_and_customer_status",
    up: upgradeToPhase12,
  },
  {
    version: 13,
    name: "custom_fields",
    up: upgradeToPhase13,
  },
  {
    version: 14,
    name: "sent_emails",
    up: upgradeToPhase14,
  },
  {
    version: 15,
    name: "new_modules_and_discounts",
    up: upgradeToPhase15,
  },

  
    {
      version: 16,
      name: "form_defaults",
      up: (sqlite) => {
        sqlite.exec(`
          CREATE TABLE IF NOT EXISTS form_defaults (
            id TEXT PRIMARY KEY,
            form_type TEXT NOT NULL,
            payload_json TEXT NOT NULL,
            updated_at TEXT NOT NULL
          );
          CREATE UNIQUE INDEX IF NOT EXISTS form_defaults_form_type_idx ON form_defaults(form_type);
        `);
      },
    },
    {
      version: 17,
      name: "sales_invoice_quote_link",
      up: (sqlite) => {
        // Add quote_id column to sales_invoices if missing (links an invoice to
        // its source sales quote). Guarded so re-runs on already-migrated DBs
        // don't throw.
        const cols = sqlite.prepare("PRAGMA table_info(sales_invoices)").all() as { name: string }[];
        if (!cols.some((c) => c.name === "quote_id")) {
          sqlite.exec(`ALTER TABLE sales_invoices ADD COLUMN quote_id TEXT;`);
          sqlite.exec(`CREATE INDEX IF NOT EXISTS sales_invoices_quote_idx ON sales_invoices(quote_id) WHERE quote_id IS NOT NULL;`);
        }
      },
    },
    {
      version: 18,
      name: "sales_quote_revisions",
      up: (sqlite) => {
        const cols = sqlite.prepare("PRAGMA table_info(sales_quotes)").all() as { name: string }[];
        if (!cols.some((c) => c.name === "base_quote_number")) {
          sqlite.exec(`ALTER TABLE sales_quotes ADD COLUMN base_quote_number TEXT;`);
          sqlite.exec(`ALTER TABLE sales_quotes ADD COLUMN root_quote_id TEXT;`);
          sqlite.exec(`ALTER TABLE sales_quotes ADD COLUMN revision_number INTEGER NOT NULL DEFAULT 0;`);
          sqlite.exec(`ALTER TABLE sales_quotes ADD COLUMN is_latest_revision INTEGER NOT NULL DEFAULT 1;`);
          sqlite.exec(`UPDATE sales_quotes SET base_quote_number = quote_number, root_quote_id = id WHERE base_quote_number IS NULL;`);
          sqlite.exec(`CREATE INDEX IF NOT EXISTS sales_quotes_root_idx ON sales_quotes(root_quote_id);`);
          sqlite.exec(`CREATE INDEX IF NOT EXISTS sales_quotes_base_number_idx ON sales_quotes(base_quote_number);`);
        }
      },
    },
    {
      version: 19,
      name: "purchase_quotes",
      up: (sqlite) => {
        // 1. Create purchase_quotes table
        sqlite.exec(`
          CREATE TABLE IF NOT EXISTS "purchase_quotes" (
            "id" TEXT PRIMARY KEY NOT NULL,
            "quote_number" TEXT NOT NULL UNIQUE,
            "base_quote_number" TEXT,
            "root_quote_id" TEXT,
            "revision_number" INTEGER NOT NULL DEFAULT 0,
            "is_latest_revision" INTEGER NOT NULL DEFAULT 1,
            "supplier_id" TEXT NOT NULL REFERENCES suppliers(id),
            "project_id" TEXT REFERENCES projects(id),
            "quote_date" TEXT NOT NULL,
            "expiry_date" TEXT NOT NULL,
            "reference" TEXT,
            "document_status" TEXT NOT NULL DEFAULT 'draft' CHECK (document_status IN ('draft', 'sent', 'accepted', 'rejected', 'superseded', 'cancelled')),
            "amounts_include_tax" INTEGER NOT NULL DEFAULT 0,
            "subtotal_minor" INTEGER NOT NULL,
            "tax_minor" INTEGER NOT NULL,
            "total_minor" INTEGER NOT NULL,
            "currency_code" TEXT NOT NULL DEFAULT 'AED' REFERENCES currencies(code),
            "exchange_rate_to_base" TEXT NOT NULL DEFAULT '1',
            "exchange_rate_date" TEXT NOT NULL,
            "exchange_rate_source" TEXT NOT NULL DEFAULT 'Base',
            "base_subtotal_minor" INTEGER NOT NULL,
            "base_tax_minor" INTEGER NOT NULL,
            "base_total_minor" INTEGER NOT NULL,
            "notes" TEXT,
            "terms" TEXT,
            "created_by" TEXT NOT NULL,
            "created_at" TEXT NOT NULL,
            "updated_at" TEXT NOT NULL
          );
          CREATE INDEX IF NOT EXISTS purchase_quote_supplier_idx ON purchase_quotes(supplier_id);
          CREATE INDEX IF NOT EXISTS purchase_quote_project_idx ON purchase_quotes(project_id);
          CREATE INDEX IF NOT EXISTS purchase_quote_root_idx ON purchase_quotes(root_quote_id);
          CREATE INDEX IF NOT EXISTS purchase_quote_base_number_idx ON purchase_quotes(base_quote_number);

          CREATE TABLE IF NOT EXISTS "purchase_quote_lines" (
            "id" TEXT PRIMARY KEY NOT NULL,
            "quote_id" TEXT NOT NULL REFERENCES purchase_quotes(id) ON DELETE CASCADE,
            "description" TEXT NOT NULL,
            "quantity_micros" INTEGER NOT NULL,
            "unit_price_minor" INTEGER NOT NULL,
            "discount_type" TEXT NOT NULL DEFAULT 'none' CHECK (discount_type IN ('none', 'percentage', 'fixed')),
            "discount_value" TEXT NOT NULL DEFAULT '0',
            "expense_account_id" TEXT NOT NULL REFERENCES accounts(id),
            "tax_code_id" TEXT NOT NULL REFERENCES tax_codes(id),
            "project_id" TEXT REFERENCES projects(id),
            "item_id" TEXT REFERENCES inventory_items(id),
            "net_amount_minor" INTEGER NOT NULL,
            "tax_amount_minor" INTEGER NOT NULL,
            "gross_amount_minor" INTEGER NOT NULL,
            "position" INTEGER NOT NULL
          );
          CREATE INDEX IF NOT EXISTS purchase_quote_lines_quote_idx ON purchase_quote_lines(quote_id);
        `);

        // 2. Add purchase_quote_id to purchase_orders if missing
        const poCols = sqlite.prepare("PRAGMA table_info(purchase_orders)").all() as { name: string }[];
        if (!poCols.some((c) => c.name === "purchase_quote_id")) {
          sqlite.exec(`ALTER TABLE purchase_orders ADD COLUMN purchase_quote_id TEXT;`);
          sqlite.exec(`CREATE INDEX IF NOT EXISTS purchase_orders_quote_idx ON purchase_orders(purchase_quote_id) WHERE purchase_quote_id IS NOT NULL;`);
        }

        // 3. Add numbering columns to business_accounting_settings if missing
        const settingsCols = sqlite.prepare("PRAGMA table_info(business_accounting_settings)").all() as { name: string }[];
        if (!settingsCols.some((c) => c.name === "purchase_quote_prefix")) {
          sqlite.exec(`
            ALTER TABLE business_accounting_settings ADD COLUMN purchase_quote_prefix TEXT NOT NULL DEFAULT 'PQ-';
            ALTER TABLE business_accounting_settings ADD COLUMN purchase_quote_next_number INTEGER NOT NULL DEFAULT 1;
            ALTER TABLE business_accounting_settings ADD COLUMN purchase_quote_padding INTEGER NOT NULL DEFAULT 4;
          `);
        }
      },
    },
    {
      version: 20,
      name: "notes_and_terms",
      up: (sqlite) => {
        const tables = [
          "sales_quotes", "sales_orders", "sales_invoices", "sales_credit_notes",
          "purchase_orders", "purchase_invoices", "debit_notes", "receipts"
        ];
        for (const table of tables) {
          const cols = sqlite.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[];
          if (!cols.some((c) => c.name === "notes")) {
            sqlite.exec(`ALTER TABLE ${table} ADD COLUMN notes TEXT;`);
          }
          if (!cols.some((c) => c.name === "terms")) {
            sqlite.exec(`ALTER TABLE ${table} ADD COLUMN terms TEXT;`);
          }
        }
      },
    },
    {
      version: 21,
      name: "order_revisions",
      up: (sqlite) => {
        const soCols = sqlite.prepare("PRAGMA table_info(sales_orders)").all() as { name: string }[];
        if (!soCols.some((c) => c.name === "base_order_number")) {
          sqlite.exec(`ALTER TABLE sales_orders ADD COLUMN base_order_number TEXT;`);
          sqlite.exec(`ALTER TABLE sales_orders ADD COLUMN root_order_id TEXT;`);
          sqlite.exec(`ALTER TABLE sales_orders ADD COLUMN revision_number INTEGER NOT NULL DEFAULT 0;`);
          sqlite.exec(`ALTER TABLE sales_orders ADD COLUMN is_latest_revision INTEGER NOT NULL DEFAULT 1;`);
        }

        const poCols = sqlite.prepare("PRAGMA table_info(purchase_orders)").all() as { name: string }[];
        if (!poCols.some((c) => c.name === "base_order_number")) {
          sqlite.exec(`ALTER TABLE purchase_orders ADD COLUMN base_order_number TEXT;`);
          sqlite.exec(`ALTER TABLE purchase_orders ADD COLUMN root_order_id TEXT;`);
          sqlite.exec(`ALTER TABLE purchase_orders ADD COLUMN revision_number INTEGER NOT NULL DEFAULT 0;`);
          sqlite.exec(`ALTER TABLE purchase_orders ADD COLUMN is_latest_revision INTEGER NOT NULL DEFAULT 1;`);
        }
      },
    },
    {
      version: 22,
      name: "drop_account_code",
      foreignKeys: "off",
      up: (sqlite) => {
        const cols = sqlite.prepare("PRAGMA table_info(accounts)").all() as { name: string }[];
        if (cols.some((c) => c.name === "code")) {
          // Drop the unique index if it exists externally
          try { sqlite.exec(`DROP INDEX IF EXISTS account_code_idx;`); } catch { /* ignore */ }
          
          // SQLite cannot DROP COLUMN if the column has a UNIQUE constraint inline.
          // We must do a table rebuild (create new, copy, drop old, rename).
          
          // Must disable foreign keys temporarily to drop a referenced table
          sqlite.pragma("foreign_keys = OFF");
          
          sqlite.exec(`
            CREATE TABLE accounts_new (
              id TEXT PRIMARY KEY NOT NULL,
              name TEXT NOT NULL,
              type TEXT NOT NULL CHECK (type IN ('asset', 'liability', 'equity', 'income', 'expense')),
              subtype TEXT NOT NULL,
              is_system INTEGER NOT NULL DEFAULT 0,
              is_active INTEGER NOT NULL DEFAULT 1,
              created_at TEXT NOT NULL,
              updated_at TEXT NOT NULL
            );
            
            INSERT INTO accounts_new (id, name, type, subtype, is_system, is_active, created_at, updated_at)
            SELECT id, name, type, subtype, is_system, is_active, created_at, updated_at FROM accounts;
            
            DROP TABLE accounts;
            ALTER TABLE accounts_new RENAME TO accounts;
          `);
          
          // Re-enable foreign keys
          sqlite.pragma("foreign_keys = ON");
        }
      },
    },
    {
      version: 23,
      name: "add_customer_terms",
      up: (sqlite) => {
        const customerCols = (sqlite.prepare("PRAGMA table_info(customers)").all() as { name: string }[]).map((c) => c.name);
        if (!customerCols.includes("payment_terms_days")) {
          sqlite.exec(`ALTER TABLE customers ADD COLUMN payment_terms_days INTEGER NOT NULL DEFAULT 0;`);
        }
        if (!customerCols.includes("credit_limit_minor")) {
          sqlite.exec(`ALTER TABLE customers ADD COLUMN credit_limit_minor INTEGER;`);
        }
        const supplierCols = (sqlite.prepare("PRAGMA table_info(suppliers)").all() as { name: string }[]).map((c) => c.name);
        if (!supplierCols.includes("payment_terms_days")) {
          sqlite.exec(`ALTER TABLE suppliers ADD COLUMN payment_terms_days INTEGER NOT NULL DEFAULT 0;`);
        }
        if (!supplierCols.includes("credit_limit_minor")) {
          sqlite.exec(`ALTER TABLE suppliers ADD COLUMN credit_limit_minor INTEGER;`);
        }
      },
    },
    {
      version: 24,
      name: "add_supplier_terms",
      up: (sqlite) => {
        const supplierCols = (sqlite.prepare("PRAGMA table_info(suppliers)").all() as { name: string }[]).map((c) => c.name);
        if (!supplierCols.includes("payment_terms_days")) {
          sqlite.exec(`ALTER TABLE suppliers ADD COLUMN payment_terms_days INTEGER NOT NULL DEFAULT 0;`);
        }
        if (!supplierCols.includes("credit_limit_minor")) {
          sqlite.exec(`ALTER TABLE suppliers ADD COLUMN credit_limit_minor INTEGER;`);
        }
      },
    },
    {
      version: 25,
      name: "business_profile_and_localization",
      up: (sqlite) => {
        sqlite.exec(`
          CREATE TABLE IF NOT EXISTS business_profile (
            id TEXT PRIMARY KEY NOT NULL,
            legal_name TEXT,
            trading_name TEXT,
            company_registration_number TEXT,
            tax_id TEXT,
            email TEXT,
            phone TEXT,
            website TEXT,
            address_line_1 TEXT,
            address_line_2 TEXT,
            city TEXT,
            state_or_emirate TEXT,
            postal_code TEXT,
            country TEXT NOT NULL DEFAULT 'United Arab Emirates',
            country_code TEXT NOT NULL DEFAULT 'AE',
            logo_url TEXT,
            date_format TEXT NOT NULL DEFAULT 'DD/MM/YYYY',
            time_format TEXT NOT NULL DEFAULT '12h',
            financial_year_start_month INTEGER NOT NULL DEFAULT 1,
            created_at TEXT NOT NULL,
            updated_at TEXT NOT NULL
          );
        `);

        const profile = sqlite.prepare("SELECT id FROM business_profile WHERE id = 'default'").get();
        if (!profile) {
          const now = new Date().toISOString();
          let trn: string | null = null;
          let defaultEmirate: string | null = null;
          let legalName: string | null = null;
          let regId: string | null = null;
          let addr1: string | null = null;
          let city: string | null = null;
          let countryCode: string = "AE";

          try {
            const taxRow = sqlite.prepare("SELECT trn, default_supply_emirate FROM business_tax_settings WHERE id = 'default'").get() as { trn?: string; default_supply_emirate?: string } | undefined;
            if (taxRow) {
              trn = taxRow.trn || null;
              defaultEmirate = taxRow.default_supply_emirate || null;
            }
          } catch { /* ignore */ }

          try {
            const einvoiceRow = sqlite.prepare("SELECT legal_name, legal_registration_identifier, address_line_1, city, country_subdivision, country_code FROM business_einvoice_settings WHERE id = 'default'").get() as { legal_name?: string; legal_registration_identifier?: string; address_line_1?: string; city?: string; country_subdivision?: string; country_code?: string } | undefined;
            if (einvoiceRow) {
              legalName = einvoiceRow.legal_name || null;
              regId = einvoiceRow.legal_registration_identifier || null;
              addr1 = einvoiceRow.address_line_1 || null;
              city = einvoiceRow.city || null;
              if (einvoiceRow.country_subdivision) defaultEmirate = einvoiceRow.country_subdivision;
              if (einvoiceRow.country_code) countryCode = einvoiceRow.country_code;
            }
          } catch { /* ignore */ }

          sqlite.prepare(`
            INSERT INTO business_profile (
              id, legal_name, trading_name, company_registration_number, tax_id,
              address_line_1, city, state_or_emirate, country_code,
              date_format, time_format, financial_year_start_month, created_at, updated_at
            ) VALUES (
              'default', ?, ?, ?, ?,
              ?, ?, ?, ?,
              'DD/MM/YYYY', '12h', 1, ?, ?
            )
          `).run(
            legalName,
            legalName,
            regId,
            trn,
            addr1,
            city,
            defaultEmirate,
            countryCode,
            now,
            now
          );
        }

        const acctCols = (sqlite.prepare("PRAGMA table_info(business_accounting_settings)").all() as { name: string }[]).map((c) => c.name);
        if (!acctCols.includes("receipt_padding")) {
          sqlite.exec(`ALTER TABLE business_accounting_settings ADD COLUMN receipt_padding INTEGER NOT NULL DEFAULT 4;`);
        }
        if (!acctCols.includes("credit_note_padding")) {
          sqlite.exec(`ALTER TABLE business_accounting_settings ADD COLUMN credit_note_padding INTEGER NOT NULL DEFAULT 4;`);
        }
        if (!acctCols.includes("purchase_order_padding")) {
          sqlite.exec(`ALTER TABLE business_accounting_settings ADD COLUMN purchase_order_padding INTEGER NOT NULL DEFAULT 4;`);
        }
        if (!acctCols.includes("purchase_invoice_padding")) {
          sqlite.exec(`ALTER TABLE business_accounting_settings ADD COLUMN purchase_invoice_padding INTEGER NOT NULL DEFAULT 4;`);
        }
        if (!acctCols.includes("supplier_payment_padding")) {
          sqlite.exec(`ALTER TABLE business_accounting_settings ADD COLUMN supplier_payment_padding INTEGER NOT NULL DEFAULT 4;`);
        }
        if (!acctCols.includes("debit_note_prefix")) {
          sqlite.exec(`ALTER TABLE business_accounting_settings ADD COLUMN debit_note_prefix TEXT NOT NULL DEFAULT 'DN-';`);
        }
        if (!acctCols.includes("debit_note_next_number")) {
          sqlite.exec(`ALTER TABLE business_accounting_settings ADD COLUMN debit_note_next_number INTEGER NOT NULL DEFAULT 1;`);
        }
        if (!acctCols.includes("debit_note_padding")) {
          sqlite.exec(`ALTER TABLE business_accounting_settings ADD COLUMN debit_note_padding INTEGER NOT NULL DEFAULT 4;`);
        }
        if (!acctCols.includes("journal_padding")) {
          sqlite.exec(`ALTER TABLE business_accounting_settings ADD COLUMN journal_padding INTEGER NOT NULL DEFAULT 4;`);
        }
      },
    },
    {
      version: 26,
      name: "align_debit_note_lines_expense_account",
      up: (sqlite) => {
        const cols = (sqlite.prepare("PRAGMA table_info(debit_note_lines)").all() as { name: string }[]).map((c) => c.name);
        if (cols.includes("purchase_account_id") && !cols.includes("expense_account_id")) {
          sqlite.exec(`ALTER TABLE debit_note_lines RENAME COLUMN purchase_account_id TO expense_account_id;`);
        }
      },
    },
    {
      version: 27,
      name: "manager_features_lock_uom_terms_email",
      up: (sqlite) => {
        const acctCols = (sqlite.prepare("PRAGMA table_info(business_accounting_settings)").all() as { name: string }[]).map((c) => c.name);
        if (!acctCols.includes("financial_lock_date")) {
          sqlite.exec(`ALTER TABLE business_accounting_settings ADD COLUMN financial_lock_date TEXT;`);
        }
        if (!acctCols.includes("opening_balances_date")) {
          sqlite.exec(`ALTER TABLE business_accounting_settings ADD COLUMN opening_balances_date TEXT;`);
        }

        // Units of measure
        sqlite.exec(`
          CREATE TABLE IF NOT EXISTS units_of_measure (
            id TEXT PRIMARY KEY NOT NULL,
            code TEXT NOT NULL UNIQUE,
            name TEXT NOT NULL,
            is_active INTEGER NOT NULL DEFAULT 1,
            created_at TEXT NOT NULL,
            updated_at TEXT NOT NULL
          );
        `);
        const now = new Date().toISOString();
        const defaultUoms = [
          { id: "uom_pcs", code: "pcs", name: "Pieces" },
          { id: "uom_hrs", code: "hrs", name: "Hours" },
          { id: "uom_days", code: "days", name: "Days" },
          { id: "uom_kg", code: "kg", name: "Kilograms" },
          { id: "uom_m", code: "m", name: "Meters" },
          { id: "uom_box", code: "box", name: "Boxes" },
          { id: "uom_set", code: "set", name: "Sets" },
          { id: "uom_ltr", code: "ltr", name: "Liters" },
          { id: "uom_ton", code: "ton", name: "Tons" },
          { id: "uom_sqm", code: "sqm", name: "Square Meters" },
        ];
        const insertUom = sqlite.prepare(`
          INSERT OR IGNORE INTO units_of_measure (id, code, name, is_active, created_at, updated_at)
          VALUES (?, ?, ?, 1, ?, ?)
        `);
        for (const u of defaultUoms) {
          insertUom.run(u.id, u.code, u.name, now, now);
        }

        // Add unit_of_measure to inventory_items
        const itemCols = (sqlite.prepare("PRAGMA table_info(inventory_items)").all() as { name: string }[]).map((c) => c.name);
        if (!itemCols.includes("unit_of_measure")) {
          sqlite.exec(`ALTER TABLE inventory_items ADD COLUMN unit_of_measure TEXT DEFAULT 'pcs';`);
        }

        // Add unit_of_measure to line tables
        const lineTables = [
          "sales_invoice_lines",
          "sales_quote_lines",
          "sales_order_lines",
          "purchase_invoice_lines",
          "purchase_quote_lines",
          "purchase_order_lines",
          "delivery_note_lines",
          "goods_receipt_lines",
        ];
        for (const tbl of lineTables) {
          try {
            const cols = (sqlite.prepare(`PRAGMA table_info(${tbl})`).all() as { name: string }[]).map((c) => c.name);
            if (!cols.includes("unit_of_measure")) {
              sqlite.exec(`ALTER TABLE ${tbl} ADD COLUMN unit_of_measure TEXT DEFAULT 'pcs';`);
            }
          } catch {
            // ignore if table doesn't exist
          }
        }

        // Payment terms
        sqlite.exec(`
          CREATE TABLE IF NOT EXISTS payment_terms (
            id TEXT PRIMARY KEY NOT NULL,
            name TEXT NOT NULL,
            days INTEGER NOT NULL DEFAULT 30,
            is_eom INTEGER NOT NULL DEFAULT 0,
            is_default INTEGER NOT NULL DEFAULT 0,
            is_active INTEGER NOT NULL DEFAULT 1,
            created_at TEXT NOT NULL,
            updated_at TEXT NOT NULL
          );
        `);
        const defaultTerms = [
          { id: "pt_due_on_receipt", name: "Due on Receipt", days: 0, is_eom: 0, is_default: 0 },
          { id: "pt_net_15", name: "Net 15", days: 15, is_eom: 0, is_default: 0 },
          { id: "pt_net_30", name: "Net 30", days: 30, is_eom: 0, is_default: 1 },
          { id: "pt_net_45", name: "Net 45", days: 45, is_eom: 0, is_default: 0 },
          { id: "pt_net_60", name: "Net 60", days: 60, is_eom: 0, is_default: 0 },
          { id: "pt_end_of_month", name: "End of Month (EOM)", days: 0, is_eom: 1, is_default: 0 },
        ];
        const insertTerm = sqlite.prepare(`
          INSERT OR IGNORE INTO payment_terms (id, name, days, is_eom, is_default, is_active, created_at, updated_at)
          VALUES (?, ?, ?, ?, ?, 1, ?, ?)
        `);
        for (const t of defaultTerms) {
          insertTerm.run(t.id, t.name, t.days, t.is_eom, t.is_default, now, now);
        }

        // Add payment_terms_id to customers and suppliers if missing
        const custCols = (sqlite.prepare("PRAGMA table_info(customers)").all() as { name: string }[]).map((c) => c.name);
        if (!custCols.includes("payment_terms_id")) {
          sqlite.exec(`ALTER TABLE customers ADD COLUMN payment_terms_id TEXT;`);
        }
        const suppCols = (sqlite.prepare("PRAGMA table_info(suppliers)").all() as { name: string }[]).map((c) => c.name);
        if (!suppCols.includes("payment_terms_id")) {
          sqlite.exec(`ALTER TABLE suppliers ADD COLUMN payment_terms_id TEXT;`);
        }

        // Email templates
        sqlite.exec(`
          CREATE TABLE IF NOT EXISTS email_templates (
            id TEXT PRIMARY KEY NOT NULL,
            document_type TEXT NOT NULL UNIQUE,
            name TEXT NOT NULL,
            subject TEXT NOT NULL,
            body TEXT NOT NULL,
            created_at TEXT NOT NULL,
            updated_at TEXT NOT NULL
          );
        `);
        const defaultEmailTemplates = [
          {
            id: "et_sales_invoice",
            document_type: "sales_invoice",
            name: "Sales Invoice",
            subject: "Invoice {{document_number}} from {{business_name}}",
            body: "Dear {{customer_name}},\n\nPlease find attached invoice {{document_number}} for {{total_amount}}, due on {{due_date}}.\n\nThank you for your business.\n\nBest regards,\n{{business_name}}",
          },
          {
            id: "et_sales_quote",
            document_type: "sales_quote",
            name: "Sales Quote",
            subject: "Quotation {{document_number}} from {{business_name}}",
            body: "Dear {{customer_name}},\n\nThank you for your inquiry. Please find attached quotation {{document_number}} totaling {{total_amount}}.\n\nPlease let us know if you have any questions or require amendments.\n\nBest regards,\n{{business_name}}",
          },
          {
            id: "et_sales_order",
            document_type: "sales_order",
            name: "Sales Order",
            subject: "Order Confirmation {{document_number}} - {{business_name}}",
            body: "Dear {{customer_name}},\n\nWe have received your order {{document_number}} for {{total_amount}}.\n\nWe are processing this order and will update you once fulfilled.\n\nBest regards,\n{{business_name}}",
          },
          {
            id: "et_delivery_note",
            document_type: "delivery_note",
            name: "Delivery Note",
            subject: "Delivery Note {{document_number}} - {{business_name}}",
            body: "Dear {{customer_name}},\n\nPlease find attached delivery note {{document_number}} for your recent shipment.\n\nBest regards,\n{{business_name}}",
          },
          {
            id: "et_purchase_order",
            document_type: "purchase_order",
            name: "Purchase Order",
            subject: "Purchase Order {{document_number}} from {{business_name}}",
            body: "Dear {{supplier_name}},\n\nPlease find attached purchase order {{document_number}} totaling {{total_amount}}.\n\nKindly acknowledge receipt and confirm expected delivery schedule.\n\nBest regards,\n{{business_name}}",
          },
          {
            id: "et_customer_statement",
            document_type: "customer_statement",
            name: "Customer Statement",
            subject: "Account Statement from {{business_name}}",
            body: "Dear {{customer_name}},\n\nPlease find attached your latest statement of account from {{business_name}} showing outstanding balance of {{total_amount}}.\n\nKindly arrange settlement for any overdue amounts at your earliest convenience.\n\nBest regards,\n{{business_name}}",
          },
          {
            id: "et_payment_receipt",
            document_type: "payment_receipt",
            name: "Receipt",
            subject: "Receipt {{document_number}} - Thank You",
            body: "Dear {{customer_name}},\n\nThank you for your payment of {{total_amount}} received on {{document_date}} (Ref: {{document_number}}).\n\nBest regards,\n{{business_name}}",
          },
        ];
        const insertEmailTpl = sqlite.prepare(`
          INSERT OR IGNORE INTO email_templates (id, document_type, name, subject, body, created_at, updated_at)
          VALUES (?, ?, ?, ?, ?, ?, ?)
        `);
        for (const et of defaultEmailTemplates) {
          insertEmailTpl.run(et.id, et.document_type, et.name, et.subject, et.body, now, now);
        }
      },
    },
    {
      version: 28,
      name: "performance_indexes",
      up: (sqlite) => {
        sqlite.exec(`
          CREATE INDEX IF NOT EXISTS "sales_invoice_status_date_idx" ON "sales_invoices" ("document_status", "invoice_date");
          CREATE INDEX IF NOT EXISTS "sales_invoice_customer_status_idx" ON "sales_invoices" ("customer_id", "document_status");
          CREATE INDEX IF NOT EXISTS "purchase_invoice_status_date_idx" ON "purchase_invoices" ("document_status", "invoice_date");
          CREATE INDEX IF NOT EXISTS "purchase_invoice_supplier_status_idx" ON "purchase_invoices" ("supplier_id", "document_status");
          CREATE INDEX IF NOT EXISTS "journal_lines_account_entry_idx" ON "journal_lines" ("account_id", "journal_entry_id");
          CREATE INDEX IF NOT EXISTS "journal_entries_date_status_idx" ON "journal_entries" ("date", "status");
          CREATE INDEX IF NOT EXISTS "bank_transaction_account_date_status_idx" ON "bank_transactions" ("bank_account_id", "date", "document_status");
        `);
      },
    },
    {
      version: 29,
      name: "project_customers_multi_client",
      up: (sqlite) => {
        sqlite.exec(`
          CREATE TABLE IF NOT EXISTS project_customers (
            id TEXT PRIMARY KEY NOT NULL,
            project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
            customer_id TEXT NOT NULL REFERENCES customers(id) ON DELETE RESTRICT,
            role TEXT NOT NULL DEFAULT 'co_client' CHECK (role IN ('primary_client', 'co_client', 'joint_venture', 'tenant', 'bill_to', 'sponsor', 'consultant')),
            billing_percentage REAL,
            is_primary INTEGER NOT NULL DEFAULT 0,
            notes TEXT,
            created_at TEXT NOT NULL,
            updated_at TEXT NOT NULL
          );
          CREATE UNIQUE INDEX IF NOT EXISTS project_customer_unique_idx ON project_customers(project_id, customer_id);
          CREATE INDEX IF NOT EXISTS project_customers_project_idx ON project_customers(project_id);
          CREATE INDEX IF NOT EXISTS project_customers_customer_idx ON project_customers(customer_id);
        `);
        const now = new Date().toISOString();
        sqlite.prepare(`
          INSERT OR IGNORE INTO project_customers (id, project_id, customer_id, role, is_primary, created_at, updated_at)
          SELECT lower(hex(randomblob(16))), id, customer_id, 'primary_client', 1, ?, ?
          FROM projects
          WHERE customer_id IS NOT NULL
        `).run(now, now);
      },
    },
    {
      version: 30,
      name: "bank_rules",
      up: (sqlite) => {
        sqlite.exec(`
          CREATE TABLE IF NOT EXISTS "bank_rules" (
            "id" TEXT PRIMARY KEY NOT NULL,
            "name" TEXT NOT NULL,
            "rule_order" INTEGER NOT NULL DEFAULT 0,
            "direction" TEXT NOT NULL DEFAULT 'both' CHECK (direction IN ('money_in', 'money_out', 'both')),
            "match_field" TEXT NOT NULL DEFAULT 'any' CHECK (match_field IN ('description', 'reference', 'any')),
            "match_type" TEXT NOT NULL DEFAULT 'contains' CHECK (match_type IN ('contains', 'exact', 'starts_with')),
            "match_text" TEXT NOT NULL,
            "bank_account_id" TEXT REFERENCES bank_accounts(id) ON DELETE CASCADE,
            "target_account_id" TEXT NOT NULL REFERENCES accounts(id),
            "target_tax_code_id" TEXT REFERENCES tax_codes(id),
            "auto_description" TEXT,
            "is_active" INTEGER NOT NULL DEFAULT 1,
            "created_at" TEXT NOT NULL,
            "updated_at" TEXT NOT NULL
          );
          CREATE INDEX IF NOT EXISTS bank_rules_order_idx ON bank_rules(is_active, rule_order);
          CREATE INDEX IF NOT EXISTS bank_rules_account_idx ON bank_rules(bank_account_id);
        `);
      },
    },
    {
      version: 31,
      name: "activity_logs",
      up: (sqlite) => {
        sqlite.exec(`
          CREATE TABLE IF NOT EXISTS "activity_logs" (
            "id" TEXT PRIMARY KEY NOT NULL,
            "business_id" TEXT NOT NULL,
            "user_id" TEXT NOT NULL,
            "user_name" TEXT NOT NULL,
            "user_email" TEXT NOT NULL,
            "action" TEXT NOT NULL,
            "entity_type" TEXT NOT NULL,
            "entity_id" TEXT,
            "entity_number" TEXT,
            "summary" TEXT NOT NULL,
            "details_json" TEXT,
            "ip_address" TEXT,
            "created_at" TEXT NOT NULL
          );
          CREATE INDEX IF NOT EXISTS "activity_logs_user_idx" ON "activity_logs" ("user_id");
          CREATE INDEX IF NOT EXISTS "activity_logs_entity_idx" ON "activity_logs" ("entity_type", "entity_id");
          CREATE INDEX IF NOT EXISTS "activity_logs_action_idx" ON "activity_logs" ("action");
          CREATE INDEX IF NOT EXISTS "activity_logs_created_at_idx" ON "activity_logs" ("created_at" DESC);
        `);
      },
    },
    {
      version: 32,
      name: "activity_log_retention_settings",
      up: (sqlite) => {
        sqlite.exec(`
          CREATE TABLE IF NOT EXISTS "activity_log_settings" (
            "id" TEXT PRIMARY KEY NOT NULL,
            "business_id" TEXT NOT NULL,
            "retention_enabled" INTEGER NOT NULL DEFAULT 0,
            "retention_days" INTEGER NOT NULL DEFAULT 90,
            "last_cleanup_at" TEXT,
            "last_cleanup_count" INTEGER NOT NULL DEFAULT 0,
            "created_at" TEXT NOT NULL,
            "updated_at" TEXT NOT NULL
          );
        `);
      },
    },
    {
      version: 33,
      name: "employees_and_contracting_payroll",
      up: (sqlite) => {
        sqlite.exec(`
          CREATE TABLE IF NOT EXISTS "employees" (
            "id" TEXT PRIMARY KEY NOT NULL,
            "code" TEXT,
            "name" TEXT NOT NULL,
            "email" TEXT,
            "phone" TEXT,
            "address" TEXT,
            "designation" TEXT,
            "is_active" INTEGER NOT NULL DEFAULT 1,
            "created_at" TEXT NOT NULL,
            "updated_at" TEXT NOT NULL
          );
          CREATE INDEX IF NOT EXISTS "employee_name_idx" ON "employees"("name");

          CREATE TABLE IF NOT EXISTS "payslips" (
            "id" TEXT PRIMARY KEY NOT NULL,
            "payslip_number" TEXT NOT NULL UNIQUE,
            "employee_id" TEXT NOT NULL REFERENCES "employees"("id"),
            "date" TEXT NOT NULL,
            "period_description" TEXT,
            "gross_amount_minor" INTEGER NOT NULL,
            "deductions_minor" INTEGER NOT NULL DEFAULT 0,
            "net_amount_minor" INTEGER NOT NULL,
            "document_status" TEXT NOT NULL DEFAULT 'posted' CHECK ("document_status" IN ('draft', 'posted', 'void')),
            "notes" TEXT,
            "created_by" TEXT NOT NULL,
            "created_at" TEXT NOT NULL,
            "posted_at" TEXT,
            "updated_at" TEXT NOT NULL
          );
          CREATE INDEX IF NOT EXISTS "payslip_employee_idx" ON "payslips"("employee_id");
          CREATE INDEX IF NOT EXISTS "payslip_date_idx" ON "payslips"("date");
        `);
      },
    },
    {
      version: 34,
      name: "payroll_items_and_lines",
      up: (sqlite) => {
        // 1. Extend employees with optional compensation & departmental fields
        const empCols = (sqlite.prepare("PRAGMA table_info(employees)").all() as { name: string }[]).map((c) => c.name);
        if (!empCols.includes("joining_date")) {
          sqlite.exec(`ALTER TABLE employees ADD COLUMN joining_date TEXT;`);
        }
        if (!empCols.includes("department")) {
          sqlite.exec(`ALTER TABLE employees ADD COLUMN department TEXT;`);
        }
        if (!empCols.includes("basic_salary_minor")) {
          sqlite.exec(`ALTER TABLE employees ADD COLUMN basic_salary_minor INTEGER;`);
        }
        if (!empCols.includes("housing_allowance_minor")) {
          sqlite.exec(`ALTER TABLE employees ADD COLUMN housing_allowance_minor INTEGER;`);
        }
        if (!empCols.includes("transport_allowance_minor")) {
          sqlite.exec(`ALTER TABLE employees ADD COLUMN transport_allowance_minor INTEGER;`);
        }
        if (!empCols.includes("other_allowances_minor")) {
          sqlite.exec(`ALTER TABLE employees ADD COLUMN other_allowances_minor INTEGER;`);
        }

        // 2. Extend payslips with journal_entry_id
        const payslipCols = (sqlite.prepare("PRAGMA table_info(payslips)").all() as { name: string }[]).map((c) => c.name);
        if (!payslipCols.includes("journal_entry_id")) {
          sqlite.exec(`ALTER TABLE payslips ADD COLUMN journal_entry_id TEXT REFERENCES journal_entries(id);`);
          sqlite.exec(`CREATE INDEX IF NOT EXISTS "payslip_journal_entry_idx" ON "payslips"("journal_entry_id");`);
        }

        // 3. Extend business_accounting_settings with payslip numbering sequences
        const acctCols = (sqlite.prepare("PRAGMA table_info(business_accounting_settings)").all() as { name: string }[]).map((c) => c.name);
        if (!acctCols.includes("payslip_prefix")) {
          sqlite.exec(`ALTER TABLE business_accounting_settings ADD COLUMN payslip_prefix TEXT NOT NULL DEFAULT 'PS-';`);
        }
        if (!acctCols.includes("payslip_next_number")) {
          sqlite.exec(`ALTER TABLE business_accounting_settings ADD COLUMN payslip_next_number INTEGER NOT NULL DEFAULT 1;`);
        }
        if (!acctCols.includes("payslip_padding")) {
          sqlite.exec(`ALTER TABLE business_accounting_settings ADD COLUMN payslip_padding INTEGER NOT NULL DEFAULT 4;`);
        }

        // 4. Create payslip_items and payslip_lines tables
        sqlite.exec(`
          CREATE TABLE IF NOT EXISTS "payslip_items" (
            "id" TEXT PRIMARY KEY NOT NULL,
            "name" TEXT NOT NULL,
            "type" TEXT NOT NULL CHECK ("type" IN ('earnings', 'deduction')),
            "account_id" TEXT NOT NULL REFERENCES "accounts"("id"),
            "description" TEXT,
            "is_active" INTEGER NOT NULL DEFAULT 1,
            "position" INTEGER NOT NULL DEFAULT 0,
            "created_at" TEXT NOT NULL,
            "updated_at" TEXT NOT NULL
          );
          CREATE INDEX IF NOT EXISTS "payslip_items_type_idx" ON "payslip_items"("type", "is_active");

          CREATE TABLE IF NOT EXISTS "payslip_lines" (
            "id" TEXT PRIMARY KEY NOT NULL,
            "payslip_id" TEXT NOT NULL REFERENCES "payslips"("id") ON DELETE CASCADE,
            "item_id" TEXT REFERENCES "payslip_items"("id"),
            "type" TEXT NOT NULL CHECK ("type" IN ('earnings', 'deduction')),
            "description" TEXT NOT NULL,
            "account_id" TEXT NOT NULL REFERENCES "accounts"("id"),
            "amount_minor" INTEGER NOT NULL,
            "position" INTEGER NOT NULL DEFAULT 0
          );
          CREATE INDEX IF NOT EXISTS "payslip_lines_payslip_idx" ON "payslip_lines"("payslip_id");
          CREATE INDEX IF NOT EXISTS "payslip_lines_account_idx" ON "payslip_lines"("account_id");
        `);

        // 5. Seed standard default accounts (strictly without 'code' column)
        const now = new Date().toISOString();
        sqlite.prepare(`
          INSERT OR IGNORE INTO accounts (id, name, type, subtype, is_system, is_active, created_at, updated_at)
          VALUES (?, ?, ?, ?, 1, 1, ?, ?)
        `).run("acct-salaries-expense-6100", "6100 - Salaries & Wages Expense", "expense", "operating_expense", now, now);

        sqlite.prepare(`
          INSERT OR IGNORE INTO accounts (id, name, type, subtype, is_system, is_active, created_at, updated_at)
          VALUES (?, ?, ?, ?, 1, 1, ?, ?)
        `).run("acct-payroll-payable-2200", "2200 - Payroll Payable", "liability", "current_liability", now, now);

        sqlite.prepare(`
          INSERT OR IGNORE INTO accounts (id, name, type, subtype, is_system, is_active, created_at, updated_at)
          VALUES (?, ?, ?, ?, 1, 1, ?, ?)
        `).run("acct-employee-advances-1220", "1220 - Employee Advances & Loans", "asset", "current_asset", now, now);

        sqlite.prepare(`
          INSERT OR IGNORE INTO accounts (id, name, type, subtype, is_system, is_active, created_at, updated_at)
          VALUES (?, ?, ?, ?, 1, 1, ?, ?)
        `).run("acct-payroll-deductions-4200", "4200 - Payroll Deductions Recovery", "income", "other_income", now, now);

        // 6. Seed default payslip_items
        const defaultItems = [
          { id: "item-basic-salary", name: "Basic Salary", type: "earnings", accountId: "acct-salaries-expense-6100", description: "Standard monthly basic salary", pos: 1 },
          { id: "item-housing-allowance", name: "Housing Allowance", type: "earnings", accountId: "acct-salaries-expense-6100", description: "Standard housing allowance", pos: 2 },
          { id: "item-transport-allowance", name: "Transport Allowance", type: "earnings", accountId: "acct-salaries-expense-6100", description: "Standard transport allowance", pos: 3 },
          { id: "item-overtime-pay", name: "Overtime Pay", type: "earnings", accountId: "acct-salaries-expense-6100", description: "Additional hours overtime compensation", pos: 4 },
          { id: "item-bonus-commission", name: "Bonus / Commission", type: "earnings", accountId: "acct-salaries-expense-6100", description: "Performance bonus or sales commission", pos: 5 },
          { id: "item-eosb-gratuity", name: "End of Service Gratuity", type: "earnings", accountId: "acct-salaries-expense-6100", description: "UAE Labor Law Article 51 severance gratuity", pos: 6 },
          { id: "item-advance-deduction", name: "Advance / Loan Deduction", type: "deduction", accountId: "acct-employee-advances-1220", description: "Recovery of employee salary advance or loan", pos: 7 },
          { id: "item-unpaid-leave", name: "Unpaid Leave / Absence", type: "deduction", accountId: "acct-salaries-expense-6100", description: "Deduction for unpaid leave or unauthorized absence", pos: 8 },
          { id: "item-other-deduction", name: "Other Deduction", type: "deduction", accountId: "acct-payroll-deductions-4200", description: "Miscellaneous payroll deduction", pos: 9 },
        ];

        const insertItem = sqlite.prepare(`
          INSERT OR IGNORE INTO payslip_items (id, name, type, account_id, description, is_active, position, created_at, updated_at)
          VALUES (?, ?, ?, ?, ?, 1, ?, ?, ?)
        `);

        for (const it of defaultItems) {
          insertItem.run(it.id, it.name, it.type, it.accountId, it.description, it.pos, now, now);
        }
      },
    },
    {
      version: 35,
      name: "email_settings",
      up: (sqlite) => {
        sqlite.exec(`
          CREATE TABLE IF NOT EXISTS "email_settings" (
            "id" TEXT PRIMARY KEY NOT NULL DEFAULT 'default',
            "sender_name" TEXT,
            "sender_email" TEXT,
            "reply_to_email" TEXT,
            "smtp_host" TEXT,
            "smtp_port" INTEGER,
            "smtp_secure" INTEGER NOT NULL DEFAULT 0,
            "smtp_user" TEXT,
            "smtp_pass" TEXT,
            "is_active" INTEGER NOT NULL DEFAULT 0,
            "last_tested_at" TEXT,
            "last_test_status" TEXT,
            "last_test_error" TEXT,
            "created_at" TEXT NOT NULL,
            "updated_at" TEXT NOT NULL
          );
        `);
      },
    },
    {
      version: 36,
      name: "legal_entity_snapshotting",
      up: (sqlite) => {
        const tables = ["sales_invoices", "sales_credit_notes"];
        const colsToAdd = [
          { name: "seller_legal_name", type: "TEXT" },
          { name: "seller_trn", type: "TEXT" },
          { name: "seller_address", type: "TEXT" },
          { name: "customer_legal_name", type: "TEXT" },
          { name: "customer_trn", type: "TEXT" },
          { name: "customer_address", type: "TEXT" },
        ];
        for (const tbl of tables) {
          try {
            const existing = (sqlite.prepare(`PRAGMA table_info(${tbl})`).all() as { name: string }[]).map((c) => c.name);
            for (const col of colsToAdd) {
              if (!existing.includes(col.name)) {
                sqlite.exec(`ALTER TABLE ${tbl} ADD COLUMN ${col.name} ${col.type};`);
              }
            }
          } catch {
            // Table might not exist yet in certain test fixtures
          }
        }
      },
    },
    {
      version: 37,
      name: "roadmap_pillars_1_2_3",
      foreignKeys: "off",
      up: (sqlite) => {
        const now = new Date().toISOString();

        const addColumnIfMissing = (table: string, column: string, definition: string) => {
          const exists = sqlite.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(table);
          if (!exists) return;
          const cols = (sqlite.prepare(`PRAGMA table_info("${table}")`).all() as { name: string }[]).map((c) => c.name);
          if (!cols.includes(column)) {
            sqlite.exec(`ALTER TABLE "${table}" ADD COLUMN "${column}" ${definition};`);
          }
        };

        // 1. Custom Fields: Printed PDF filtering
        addColumnIfMissing("custom_field_definitions", "show_on_pdf", "INTEGER NOT NULL DEFAULT 1");

        // 2. Employees & Business Profile: UAE WPS fields
        addColumnIfMissing("employees", "mol_person_id", "TEXT");
        addColumnIfMissing("employees", "bank_routing_code", "TEXT");
        addColumnIfMissing("employees", "iban", "TEXT");
        addColumnIfMissing("employees", "wps_enabled", "INTEGER NOT NULL DEFAULT 1");

        addColumnIfMissing("business_profile", "mol_establishment_id", "TEXT");
        addColumnIfMissing("business_profile", "wps_bank_routing_code", "TEXT");

        // 3. PDC Clearing Accounts & Accounting Settings
        const hasAccounts = sqlite.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='accounts'").get();
        if (hasAccounts) {
          sqlite.prepare(`
            INSERT OR IGNORE INTO accounts (id, name, type, subtype, is_system, is_active, created_at, updated_at)
            VALUES
              ('acct-pdc-receivable-1120', 'Post-Dated Cheques Receivable', 'asset', 'current_asset', 1, 1, ?, ?),
              ('acct-pdc-payable-2020', 'Post-Dated Cheques Payable', 'liability', 'current_liability', 1, 1, ?, ?)
          `).run(now, now, now, now);
        }

        addColumnIfMissing("business_accounting_settings", "pdc_receivable_account_id", "TEXT REFERENCES accounts(id)");
        addColumnIfMissing("business_accounting_settings", "pdc_payable_account_id", "TEXT REFERENCES accounts(id)");
        addColumnIfMissing("business_accounting_settings", "pdc_prefix", "TEXT NOT NULL DEFAULT 'PDC-'");
        addColumnIfMissing("business_accounting_settings", "pdc_next_number", "INTEGER NOT NULL DEFAULT 1");
        addColumnIfMissing("business_accounting_settings", "pdc_padding", "INTEGER NOT NULL DEFAULT 4");

        const hasSettings = sqlite.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='business_accounting_settings'").get();
        if (hasSettings && hasAccounts) {
          sqlite.prepare(`
            UPDATE business_accounting_settings
            SET pdc_receivable_account_id = COALESCE(pdc_receivable_account_id, 'acct-pdc-receivable-1120'),
                pdc_payable_account_id = COALESCE(pdc_payable_account_id, 'acct-pdc-payable-2020')
            WHERE id = 'default'
          `).run();
        }

        // 4. Saved Custom Report Views
        sqlite.exec(`
          CREATE TABLE IF NOT EXISTS "saved_reports" (
            "id" TEXT PRIMARY KEY NOT NULL,
            "name" TEXT NOT NULL,
            "report_type" TEXT NOT NULL CHECK ("report_type" IN ('profit_loss', 'balance_sheet', 'trial_balance', 'general_ledger', 'vat_transactions', 'project_profitability')),
            "description" TEXT,
            "config_json" TEXT NOT NULL,
            "created_by" TEXT NOT NULL,
            "is_shared" INTEGER NOT NULL DEFAULT 1,
            "created_at" TEXT NOT NULL,
            "updated_at" TEXT NOT NULL
          );
          CREATE INDEX IF NOT EXISTS "saved_reports_type_idx" ON "saved_reports" ("report_type");
        `);

        // 5. Post-Dated Cheques (PDC)
        sqlite.exec(`
          CREATE TABLE IF NOT EXISTS "post_dated_cheques" (
            "id" TEXT PRIMARY KEY NOT NULL,
            "pdc_number" TEXT NOT NULL UNIQUE,
            "direction" TEXT NOT NULL CHECK ("direction" IN ('receivable', 'payable')),
            "cheque_number" TEXT NOT NULL,
            "cheque_bank_name" TEXT,
            "issue_date" TEXT NOT NULL,
            "maturity_date" TEXT NOT NULL,
            "customer_id" TEXT REFERENCES "customers"("id"),
            "supplier_id" TEXT REFERENCES "suppliers"("id"),
            "sales_invoice_id" TEXT REFERENCES "sales_invoices"("id"),
            "purchase_invoice_id" TEXT REFERENCES "purchase_invoices"("id"),
            "bank_account_id" TEXT NOT NULL REFERENCES "bank_accounts"("id"),
            "currency_code" TEXT NOT NULL DEFAULT 'AED' REFERENCES "currencies"("code"),
            "amount_minor" INTEGER NOT NULL CHECK ("amount_minor" > 0),
            "status" TEXT NOT NULL DEFAULT 'held' CHECK ("status" IN ('held', 'deposited', 'cleared', 'bounced', 'cancelled')),
            "reference" TEXT,
            "notes" TEXT,
            "deposited_at" TEXT,
            "cleared_at" TEXT,
            "bounced_at" TEXT,
            "bounce_reason" TEXT,
            "cancelled_at" TEXT,
            "created_by" TEXT NOT NULL,
            "created_at" TEXT NOT NULL,
            "updated_at" TEXT NOT NULL
          );
          CREATE UNIQUE INDEX IF NOT EXISTS "pdc_number_idx" ON "post_dated_cheques" ("pdc_number");
          CREATE INDEX IF NOT EXISTS "pdc_status_maturity_idx" ON "post_dated_cheques" ("status", "maturity_date");
          CREATE INDEX IF NOT EXISTS "pdc_direction_idx" ON "post_dated_cheques" ("direction", "status");
          CREATE INDEX IF NOT EXISTS "pdc_customer_idx" ON "post_dated_cheques" ("customer_id");
          CREATE INDEX IF NOT EXISTS "pdc_supplier_idx" ON "post_dated_cheques" ("supplier_id");
        `);

        // 6. Maker-Checker Approval Rules, Requests & Notifications
        sqlite.exec(`
          CREATE TABLE IF NOT EXISTS "approval_rules" (
            "id" TEXT PRIMARY KEY NOT NULL,
            "entity_type" TEXT NOT NULL UNIQUE,
            "module" TEXT NOT NULL,
            "is_enabled" INTEGER NOT NULL DEFAULT 0,
            "threshold_minor" INTEGER NOT NULL DEFAULT 0,
            "require_checker_separation" INTEGER NOT NULL DEFAULT 1,
            "updated_at" TEXT NOT NULL
          );
          CREATE UNIQUE INDEX IF NOT EXISTS "approval_rules_entity_type_idx" ON "approval_rules" ("entity_type");

          CREATE TABLE IF NOT EXISTS "approval_requests" (
            "id" TEXT PRIMARY KEY NOT NULL,
            "entity_type" TEXT NOT NULL,
            "entity_id" TEXT NOT NULL,
            "entity_number" TEXT NOT NULL,
            "module" TEXT NOT NULL,
            "amount_minor" INTEGER NOT NULL DEFAULT 0,
            "base_amount_minor" INTEGER NOT NULL DEFAULT 0,
            "currency_code" TEXT NOT NULL DEFAULT 'AED',
            "status" TEXT NOT NULL DEFAULT 'pending' CHECK ("status" IN ('pending', 'approved', 'rejected', 'withdrawn')),
            "requested_by" TEXT NOT NULL,
            "requested_by_name" TEXT NOT NULL,
            "requested_at" TEXT NOT NULL,
            "decided_by" TEXT,
            "decided_by_name" TEXT,
            "decided_at" TEXT,
            "decision_note" TEXT,
            "target_intent" TEXT NOT NULL DEFAULT 'post'
          );
          CREATE INDEX IF NOT EXISTS "approval_requests_status_idx" ON "approval_requests" ("status", "requested_at");
          CREATE INDEX IF NOT EXISTS "approval_requests_entity_idx" ON "approval_requests" ("entity_type", "entity_id");
          CREATE INDEX IF NOT EXISTS "approval_requests_requester_idx" ON "approval_requests" ("requested_by");

          CREATE TABLE IF NOT EXISTS "notifications" (
            "id" TEXT PRIMARY KEY NOT NULL,
            "recipient_user_id" TEXT NOT NULL,
            "type" TEXT NOT NULL,
            "title" TEXT NOT NULL,
            "message" TEXT NOT NULL,
            "entity_type" TEXT,
            "entity_id" TEXT,
            "entity_number" TEXT,
            "action_url" TEXT,
            "actor_user_id" TEXT,
            "actor_name" TEXT,
            "is_read" INTEGER NOT NULL DEFAULT 0,
            "read_at" TEXT,
            "created_at" TEXT NOT NULL
          );
          CREATE INDEX IF NOT EXISTS "notifications_recipient_idx" ON "notifications" ("recipient_user_id", "is_read", "created_at");
        `);

        const defaultRules: Array<[string, string, string]> = [
          ["rule-purchase-order", "purchase_order", "purchases"],
          ["rule-purchase-invoice", "purchase_invoice", "purchases"],
          ["rule-supplier-payment", "supplier_payment", "purchases"],
          ["rule-sales-invoice", "sales_invoice", "sales"],
          ["rule-receipt", "receipt", "sales"],
          ["rule-sales-credit-note", "sales_credit_note", "sales"],
          ["rule-debit-note", "debit_note", "purchases"],
          ["rule-purchase-quote", "purchase_quote", "purchases"],
          ["rule-sales-order", "sales_order", "sales"],
          ["rule-sales-quote", "sales_quote", "sales"],
        ];
        const insertRule = sqlite.prepare(`
          INSERT OR IGNORE INTO approval_rules (id, entity_type, module, is_enabled, threshold_minor, require_checker_separation, updated_at)
          VALUES (?, ?, ?, 0, 0, 1, ?)
        `);
        for (const [id, entityType, mod] of defaultRules) {
          insertRule.run(id, entityType, mod, now);
        }

        // 7. Rebuild document tables to support 'pending_approval' in status CHECK constraints
        const rebuildTable = (table: string, transformSql: (sql: string) => string) => {
          const tableRow = sqlite
            .prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = ?")
            .get(table) as { sql: string } | undefined;
          if (!tableRow?.sql) return;
          const updatedSql = transformSql(tableRow.sql);
          if (updatedSql === tableRow.sql) return;

          const dependentObjects = sqlite
            .prepare("SELECT type, name, sql FROM sqlite_master WHERE tbl_name = ? AND type IN ('index', 'trigger') AND sql IS NOT NULL")
            .all(table) as Array<{ type: string; name: string; sql: string }>;

          const tempName = `${table}_mig37`;
          const createTempSql = updatedSql.replace(
            new RegExp(`^CREATE\\s+TABLE\\s+(?:IF\\s+NOT\\s+EXISTS\\s+)?["']?${table}["']?`, "i"),
            `CREATE TABLE "${tempName}"`,
          );
          if (createTempSql === updatedSql) {
            throw new Error(`Could not rewrite CREATE TABLE header for ${table}`);
          }

          sqlite.exec(createTempSql);
          sqlite.exec(`INSERT INTO "${tempName}" SELECT * FROM "${table}";`);
          sqlite.exec(`DROP TABLE "${table}";`);
          sqlite.exec(`ALTER TABLE "${tempName}" RENAME TO "${table}";`);
          for (const obj of dependentObjects) {
            sqlite.exec(obj.sql);
          }
        };

        const addPendingToDraftPostedVoid = (sql: string) => {
          if (sql.includes("'pending_approval'")) return sql;
          return sql.replace(
            /CHECK\s*\(\s*("?document_status"?)\s+IN\s*\(\s*'draft'\s*,\s*'posted'\s*,\s*'void'\s*\)\s*\)/i,
            "CHECK ($1 IN ('draft', 'pending_approval', 'posted', 'void'))",
          );
        };

        for (const tbl of ["sales_invoices", "purchase_invoices", "sales_credit_notes", "bank_transactions"]) {
          rebuildTable(tbl, addPendingToDraftPostedVoid);
        }

        rebuildTable("purchase_orders", (sql) => {
          if (sql.includes("'pending_approval'")) return sql;
          return sql.replace(
            /CHECK\s*\(\s*("?status"?)\s+IN\s*\(\s*'draft'\s*,\s*'issued'\s*,\s*'closed'\s*,\s*'cancelled'\s*,\s*'superseded'\s*\)\s*\)/i,
            "CHECK ($1 IN ('draft', 'pending_approval', 'issued', 'closed', 'cancelled', 'superseded'))",
          );
        });

        rebuildTable("purchase_quotes", (sql) => {
          if (sql.includes("'pending_approval'")) return sql;
          return sql.replace(
            /CHECK\s*\(\s*("?document_status"?)\s+IN\s*\(\s*'draft'\s*,\s*'sent'\s*,\s*'accepted'\s*,\s*'rejected'\s*,\s*'superseded'\s*,\s*'cancelled'\s*\)\s*\)/i,
            "CHECK ($1 IN ('draft', 'pending_approval', 'sent', 'accepted', 'rejected', 'superseded', 'cancelled'))",
          );
        });

        const updateSettlementSql = (sql: string) => {
          let next = sql;
          if (!next.includes("'pending_approval'")) {
            next = next.replace(
              /CHECK\s*\(\s*("?document_status"?)\s+IN\s*\(\s*'posted'\s*,\s*'void'\s*\)\s*\)/i,
              "CHECK ($1 IN ('draft', 'pending_approval', 'posted', 'void'))",
            );
          }
          next = next.replace(/("?posted_at"?\s+TEXT)\s+NOT\s+NULL/i, "$1");
          return next;
        };

        rebuildTable("receipts", updateSettlementSql);
        rebuildTable("supplier_payments", updateSettlementSql);
      },
    },
    {
      version: 38,
      name: "38_settlement_date_indexes",
      up: (sqlite) => {
        sqlite.exec(`
          CREATE INDEX IF NOT EXISTS receipt_date_idx ON receipts(date);
          CREATE INDEX IF NOT EXISTS receipt_status_date_idx ON receipts(document_status, date);
          CREATE INDEX IF NOT EXISTS supplier_payment_date_idx ON supplier_payments(date);
          CREATE INDEX IF NOT EXISTS supplier_payment_status_date_idx ON supplier_payments(document_status, date);
          CREATE INDEX IF NOT EXISTS sales_credit_note_date_idx ON sales_credit_notes(date);
          CREATE INDEX IF NOT EXISTS sales_credit_note_status_date_idx ON sales_credit_notes(document_status, date);
        `);
      },
    },
    {
      version: 39,
      name: "statement_match_items",
      up: (sqlite) => {
        // One row per book entry matched to a statement line, so a single bank
        // deposit can clear several receipts (and vice versa). Lines matched to
        // one source keep matched_source_type/id; split matches use
        // matched_source_type = 'multiple'. This table is the source of truth
        // for "is this book entry already matched".
        sqlite.exec(`
          CREATE TABLE IF NOT EXISTS "bank_statement_match_items" (
            "id" TEXT PRIMARY KEY NOT NULL,
            "statement_line_id" TEXT NOT NULL REFERENCES bank_statement_lines(id) ON DELETE CASCADE,
            "bank_account_id" TEXT NOT NULL REFERENCES bank_accounts(id),
            "source_type" TEXT NOT NULL,
            "source_id" TEXT NOT NULL,
            "created_at" TEXT NOT NULL
          );
          CREATE UNIQUE INDEX IF NOT EXISTS bank_statement_match_item_unique_idx
            ON bank_statement_match_items(statement_line_id, source_type, source_id);
          CREATE UNIQUE INDEX IF NOT EXISTS bank_statement_match_item_source_idx
            ON bank_statement_match_items(bank_account_id, source_type, source_id);

          INSERT OR IGNORE INTO bank_statement_match_items (id, statement_line_id, bank_account_id, source_type, source_id, created_at)
          SELECT lower(hex(randomblob(16))), id, bank_account_id, matched_source_type, matched_source_id, created_at
          FROM bank_statement_lines
          WHERE match_status IN ('matched', 'created')
            AND matched_source_type IS NOT NULL AND matched_source_type <> 'multiple';

          DROP INDEX IF EXISTS bank_reconciliation_statement_line_idx;
          CREATE UNIQUE INDEX IF NOT EXISTS bank_reconciliation_line_journal_idx
            ON bank_reconciliation_items(statement_line_id, journal_entry_id);
          CREATE INDEX IF NOT EXISTS bank_reconciliation_statement_line_idx2
            ON bank_reconciliation_items(statement_line_id);
        `);
      },
    },
    {
      version: 40,
      name: "document_status_date_indexes",
      up: (sqlite) => {
        // List pages filter by status and sort/filter by document date. Purchase
        // orders keep their workflow state in `status` (no document_status).
        // The two journal indexes dropped here are leading-column prefixes of
        // journal_entries_date_status_idx and journal_lines_account_entry_idx,
        // which serve every query they did.
        sqlite.exec(`
          CREATE INDEX IF NOT EXISTS sales_quote_status_date_idx ON sales_quotes(document_status, quote_date);
          CREATE INDEX IF NOT EXISTS sales_order_status_date_idx ON sales_orders(document_status, order_date);
          CREATE INDEX IF NOT EXISTS delivery_note_status_date_idx ON delivery_notes(document_status, date);
          CREATE INDEX IF NOT EXISTS purchase_quote_status_date_idx ON purchase_quotes(document_status, quote_date);
          CREATE INDEX IF NOT EXISTS purchase_order_status_date_idx ON purchase_orders(status, date);
          CREATE INDEX IF NOT EXISTS goods_receipt_status_date_idx ON goods_receipts(document_status, date);
          CREATE INDEX IF NOT EXISTS debit_note_status_date_idx ON debit_notes(document_status, debit_note_date);
          DROP INDEX IF EXISTS journal_date_idx;
          DROP INDEX IF EXISTS journal_lines_account_idx;
        `);
      },
    },
    {
      version: 41,
      name: "41_party_credit_allocations_and_refunds",
      up: (sqlite) => {
        // A credit/debit note may exceed what is still open on its source
        // document (e.g. crediting a fully paid invoice). The excess stays on
        // the note as party credit that can be applied to another document or
        // refunded through the bank. settlement_base_amount records how much of
        // the note's base value an allocation consumed (it differs from the
        // released document carrying amount only by realized FX).
        const creditColumns = (sqlite.prepare("PRAGMA table_info(sales_credit_note_allocations)").all() as { name: string }[])
          .map((column) => column.name);
        if (!creditColumns.includes("settlement_base_amount")) {
          sqlite.exec("ALTER TABLE sales_credit_note_allocations ADD COLUMN settlement_base_amount INTEGER");
        }
        if (!creditColumns.includes("realized_fx_amount")) {
          sqlite.exec("ALTER TABLE sales_credit_note_allocations ADD COLUMN realized_fx_amount INTEGER NOT NULL DEFAULT 0");
        }
        sqlite.exec(`
          UPDATE sales_credit_note_allocations
          SET settlement_base_amount = base_carrying_amount_released
          WHERE settlement_base_amount IS NULL;

          CREATE TABLE IF NOT EXISTS debit_note_allocations (
            id TEXT PRIMARY KEY NOT NULL,
            debit_note_id TEXT NOT NULL REFERENCES debit_notes(id) ON DELETE CASCADE,
            purchase_invoice_id TEXT NOT NULL REFERENCES purchase_invoices(id),
            amount_minor INTEGER NOT NULL CHECK (amount_minor > 0),
            base_carrying_amount_released INTEGER NOT NULL,
            settlement_base_amount INTEGER NOT NULL,
            realized_fx_amount INTEGER NOT NULL DEFAULT 0
          );
          CREATE UNIQUE INDEX IF NOT EXISTS debit_note_invoice_allocation_idx
            ON debit_note_allocations(debit_note_id, purchase_invoice_id);
          CREATE INDEX IF NOT EXISTS debit_note_allocation_invoice_idx
            ON debit_note_allocations(purchase_invoice_id);

          -- Existing linked debit notes settled their bill in full.
          INSERT OR IGNORE INTO debit_note_allocations (
            id, debit_note_id, purchase_invoice_id, amount_minor,
            base_carrying_amount_released, settlement_base_amount, realized_fx_amount
          )
          SELECT lower(hex(randomblob(16))), dn.id, dn.purchase_invoice_id, dn.total_minor,
            dn.base_total_minor, dn.base_total_minor, 0
          FROM debit_notes dn
          WHERE dn.purchase_invoice_id IS NOT NULL
            AND dn.document_status IN ('posted', 'void')
            AND dn.total_minor > 0;

          CREATE TABLE IF NOT EXISTS customer_refunds (
            id TEXT PRIMARY KEY NOT NULL,
            refund_number TEXT NOT NULL,
            customer_id TEXT NOT NULL REFERENCES customers(id),
            credit_note_id TEXT NOT NULL REFERENCES sales_credit_notes(id),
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
            document_status TEXT NOT NULL DEFAULT 'posted' CHECK (document_status IN ('posted', 'void')),
            created_by TEXT NOT NULL,
            created_at TEXT NOT NULL,
            posted_at TEXT,
            voided_at TEXT
          );
          CREATE UNIQUE INDEX IF NOT EXISTS customer_refund_number_idx ON customer_refunds(refund_number);
          CREATE INDEX IF NOT EXISTS customer_refund_customer_idx ON customer_refunds(customer_id);
          CREATE INDEX IF NOT EXISTS customer_refund_credit_note_idx ON customer_refunds(credit_note_id);

          CREATE TABLE IF NOT EXISTS supplier_refunds (
            id TEXT PRIMARY KEY NOT NULL,
            refund_number TEXT NOT NULL,
            supplier_id TEXT NOT NULL REFERENCES suppliers(id),
            debit_note_id TEXT NOT NULL REFERENCES debit_notes(id),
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
            document_status TEXT NOT NULL DEFAULT 'posted' CHECK (document_status IN ('posted', 'void')),
            created_by TEXT NOT NULL,
            created_at TEXT NOT NULL,
            posted_at TEXT,
            voided_at TEXT
          );
          CREATE UNIQUE INDEX IF NOT EXISTS supplier_refund_number_idx ON supplier_refunds(refund_number);
          CREATE INDEX IF NOT EXISTS supplier_refund_supplier_idx ON supplier_refunds(supplier_id);
          CREATE INDEX IF NOT EXISTS supplier_refund_debit_note_idx ON supplier_refunds(debit_note_id);
        `);
      },
    },
    {
      version: 42,
      name: "gratuity_accruals",
      up: (sqlite) => {
        // Monthly end-of-service gratuity (EOSB) accruals. One posted run per
        // month; each line records the employee's accrued liability at month end
        // and the provision movement booked (Dr gratuity expense / Cr provision).
        sqlite.exec(`
          CREATE TABLE IF NOT EXISTS "gratuity_accruals" (
            "id" TEXT PRIMARY KEY NOT NULL,
            "period" TEXT NOT NULL,
            "accrual_date" TEXT NOT NULL,
            "status" TEXT NOT NULL CHECK ("status" IN ('posted', 'reversed')),
            "total_amount_minor" INTEGER NOT NULL,
            "journal_entry_id" TEXT REFERENCES journal_entries(id),
            "reversal_journal_entry_id" TEXT REFERENCES journal_entries(id),
            "created_by" TEXT NOT NULL,
            "created_at" TEXT NOT NULL,
            "updated_at" TEXT NOT NULL,
            "reversed_by" TEXT,
            "reversed_at" TEXT
          );
          CREATE UNIQUE INDEX IF NOT EXISTS gratuity_accrual_posted_period_idx
            ON gratuity_accruals(period) WHERE status = 'posted';
          CREATE INDEX IF NOT EXISTS gratuity_accrual_period_idx ON gratuity_accruals(period);

          CREATE TABLE IF NOT EXISTS "gratuity_accrual_lines" (
            "id" TEXT PRIMARY KEY NOT NULL,
            "accrual_id" TEXT NOT NULL REFERENCES gratuity_accruals(id) ON DELETE CASCADE,
            "employee_id" TEXT NOT NULL REFERENCES employees(id),
            "liability_minor" INTEGER NOT NULL,
            "opening_provision_minor" INTEGER NOT NULL,
            "amount_minor" INTEGER NOT NULL
          );
          CREATE INDEX IF NOT EXISTS gratuity_accrual_lines_accrual_idx ON gratuity_accrual_lines(accrual_id);
          CREATE INDEX IF NOT EXISTS gratuity_accrual_lines_employee_idx ON gratuity_accrual_lines(employee_id);
        `);
      },
    },
    {
      version: 43,
      name: "foreign_currency_banking_and_fx_revaluation",
      up: (sqlite) => {
        const addColumn = (table: string, column: string, definition: string) => {
          const existing = (sqlite.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[]).map((c) => c.name);
          if (!existing.includes(column)) sqlite.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition};`);
        };
        // Signed (debit-positive) amount in the bank account's own currency, set on
        // journal lines that post to a foreign-currency bank ledger. NULL elsewhere:
        // a base-currency bank's account-currency amount is its debit minus credit.
        addColumn("journal_lines", "currency_amount_minor", "INTEGER");

        // Bank transactions keep their entered amounts in the bank account's currency
        // plus the rate snapshot and base equivalent used for the ledger.
        addColumn("bank_transactions", "exchange_rate_to_base", "TEXT NOT NULL DEFAULT '1'");
        addColumn("bank_transactions", "exchange_rate_date", "TEXT");
        addColumn("bank_transactions", "exchange_rate_source", "TEXT NOT NULL DEFAULT 'Base'");
        addColumn("bank_transactions", "base_total_minor", "INTEGER NOT NULL DEFAULT 0");
        sqlite.exec(`
          UPDATE bank_transactions SET base_total_minor = total_minor WHERE base_total_minor = 0;
          UPDATE bank_transactions SET exchange_rate_date = date WHERE exchange_rate_date IS NULL;
        `);

        // Transfers: amount_minor is in the source account's currency, to_amount_minor
        // in the destination's. Each side's base value and rate are kept; any
        // difference between them is realized FX on the conversion.
        addColumn("bank_transfers", "to_amount_minor", "INTEGER NOT NULL DEFAULT 0");
        addColumn("bank_transfers", "from_rate_to_base", "TEXT NOT NULL DEFAULT '1'");
        addColumn("bank_transfers", "to_rate_to_base", "TEXT NOT NULL DEFAULT '1'");
        addColumn("bank_transfers", "from_base_amount_minor", "INTEGER NOT NULL DEFAULT 0");
        addColumn("bank_transfers", "to_base_amount_minor", "INTEGER NOT NULL DEFAULT 0");
        addColumn("bank_transfers", "realized_fx_amount_minor", "INTEGER NOT NULL DEFAULT 0");
        sqlite.exec(`
          UPDATE bank_transfers SET to_amount_minor = amount_minor WHERE to_amount_minor = 0;
          UPDATE bank_transfers SET from_base_amount_minor = amount_minor WHERE from_base_amount_minor = 0;
          UPDATE bank_transfers SET to_base_amount_minor = amount_minor WHERE to_base_amount_minor = 0;
        `);

        addColumn("business_accounting_settings", "unrealized_fx_account_id", "TEXT REFERENCES accounts(id)");

        sqlite.exec(`
          CREATE TABLE IF NOT EXISTS fx_revaluations (
            id TEXT PRIMARY KEY NOT NULL,
            revaluation_number TEXT NOT NULL,
            date TEXT NOT NULL,
            reversal_date TEXT NOT NULL,
            rates_json TEXT NOT NULL,
            net_adjustment_minor INTEGER NOT NULL,
            status TEXT NOT NULL DEFAULT 'posted' CHECK (status IN ('posted', 'void')),
            notes TEXT,
            created_by TEXT NOT NULL,
            created_at TEXT NOT NULL,
            voided_by TEXT,
            voided_at TEXT
          );
          CREATE UNIQUE INDEX IF NOT EXISTS fx_revaluation_number_idx ON fx_revaluations(revaluation_number);
          CREATE INDEX IF NOT EXISTS fx_revaluation_date_idx ON fx_revaluations(date, status);
          CREATE UNIQUE INDEX IF NOT EXISTS fx_revaluation_active_date_idx
            ON fx_revaluations(date) WHERE status = 'posted';

          CREATE TABLE IF NOT EXISTS fx_revaluation_lines (
            id TEXT PRIMARY KEY NOT NULL,
            revaluation_id TEXT NOT NULL REFERENCES fx_revaluations(id) ON DELETE CASCADE,
            kind TEXT NOT NULL CHECK (kind IN ('receivable', 'customer_credit', 'payable', 'supplier_credit', 'bank')),
            source_type TEXT NOT NULL,
            source_id TEXT NOT NULL,
            source_number TEXT NOT NULL,
            party_id TEXT,
            party_name TEXT,
            account_id TEXT NOT NULL REFERENCES accounts(id),
            currency_code TEXT NOT NULL,
            foreign_open_minor INTEGER NOT NULL,
            carrying_base_minor INTEGER NOT NULL,
            rate_to_base TEXT NOT NULL,
            revalued_base_minor INTEGER NOT NULL,
            adjustment_minor INTEGER NOT NULL,
            position INTEGER NOT NULL
          );
          CREATE INDEX IF NOT EXISTS fx_revaluation_line_run_idx ON fx_revaluation_lines(revaluation_id);
          CREATE INDEX IF NOT EXISTS fx_revaluation_line_source_idx ON fx_revaluation_lines(source_type, source_id);
        `);
      },
    },
    {
      version: 44,
      name: "einvoicing_identity_consolidation",
      up: (sqlite) => migrateIdentityConsolidation(sqlite),
    },
    {
      version: 45,
      name: "einvoicing_units_items_tax_codes",
      up: (sqlite) => migrateUnitsItemsTaxCodes(sqlite),
    },
    {
      version: 46,
      name: "einvoicing_payment_means",
      up: (sqlite) => {
        const columns = (table: string) => (sqlite.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[]).map((c) => c.name);
        const addColumn = (table: string, column: string, definition: string) => {
          if (!columns(table).includes(column)) sqlite.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition};`);
        };
        // Full IBAN for payment instructions (IBT-084 when paying by credit transfer).
        addColumn("bank_accounts", "iban", "TEXT");
        // Payment means (IBT-081, UNCL4461) and the account the customer pays into.
        addColumn("sales_invoices", "payment_means_code", "TEXT");
        addColumn("sales_invoices", "payment_bank_account_id", "TEXT REFERENCES bank_accounts(id)");
      },
    },
    {
      version: 47,
      name: "einvoicing_draft_number_series",
      up: (sqlite) => {
        // Owner decision D1: sales invoices and credit notes get their fiscal
        // number at posting. Drafts carry a reference from their own series,
        // kept in draft_number after posting for traceability. Existing drafts
        // keep the number they already hold, so no fiscal number goes unused.
        const columns = (table: string) => (sqlite.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[]).map((c) => c.name);
        const addColumn = (table: string, column: string, definition: string) => {
          if (!columns(table).includes(column)) sqlite.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition};`);
        };
        addColumn("business_accounting_settings", "invoice_draft_prefix", "TEXT NOT NULL DEFAULT 'DRAFT-INV-'");
        addColumn("business_accounting_settings", "invoice_draft_next_number", "INTEGER NOT NULL DEFAULT 1");
        addColumn("business_accounting_settings", "invoice_draft_padding", "INTEGER NOT NULL DEFAULT 4");
        addColumn("business_accounting_settings", "credit_note_draft_prefix", "TEXT NOT NULL DEFAULT 'DRAFT-CN-'");
        addColumn("business_accounting_settings", "credit_note_draft_next_number", "INTEGER NOT NULL DEFAULT 1");
        addColumn("business_accounting_settings", "credit_note_draft_padding", "INTEGER NOT NULL DEFAULT 4");
        addColumn("sales_invoices", "draft_number", "TEXT");
        addColumn("sales_credit_notes", "draft_number", "TEXT");
        sqlite.exec(`
          CREATE UNIQUE INDEX IF NOT EXISTS sales_invoice_draft_number_idx ON sales_invoices(draft_number) WHERE draft_number IS NOT NULL;
          CREATE UNIQUE INDEX IF NOT EXISTS sales_credit_note_draft_number_idx ON sales_credit_notes(draft_number) WHERE draft_number IS NOT NULL;
        `);
      },
    },
    {
      version: 48,
      name: "einvoicing_document_lifecycle_and_background_jobs",
      foreignKeys: "off",
      up: (sqlite) => migrateEInvoiceLifecycle(sqlite),
    },
    {
      version: 49,
      name: "calculation_version_category_vat",
      up: (sqlite) => {
        // Owner decision D3: new documents compute VAT per category (version 2).
        // Documents that already exist keep per-line rounding (version 1) and are
        // never recomputed; drafts move to version 2 when they are next saved.
        for (const table of ["sales_invoices", "sales_credit_notes", "purchase_invoices", "debit_notes"]) {
          const columns = (sqlite.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[]).map((c) => c.name);
          if (columns.includes("calculation_version")) continue;
          sqlite.exec(`ALTER TABLE ${table} ADD COLUMN calculation_version INTEGER NOT NULL DEFAULT 2 CHECK (calculation_version IN (1, 2));`);
          sqlite.exec(`UPDATE ${table} SET calculation_version = 1;`);
        }
      },
    },
    {
      version: 50,
      name: "draft_series_and_line_units_across_documents",
      up: (sqlite) => {
        const columns = (table: string) => (sqlite.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[]).map((c) => c.name);
        const addColumn = (table: string, column: string, definition: string) => {
          if (!columns(table).includes(column)) sqlite.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition};`);
        };
        // D1 extended to every posted ledger document with a draft or approval
        // state: purchase invoices, debit notes, receipts and supplier payments get
        // a draft reference until posting. Existing drafts keep their number.
        for (const [prefixColumn, prefix] of [
          ["purchase_invoice_draft", "DRAFT-PI-"],
          ["debit_note_draft", "DRAFT-DN-"],
          ["receipt_draft", "DRAFT-RCT-"],
          ["supplier_payment_draft", "DRAFT-PAY-"],
        ] as const) {
          addColumn("business_accounting_settings", `${prefixColumn}_prefix`, `TEXT NOT NULL DEFAULT '${prefix}'`);
          addColumn("business_accounting_settings", `${prefixColumn}_next_number`, "INTEGER NOT NULL DEFAULT 1");
          addColumn("business_accounting_settings", `${prefixColumn}_padding`, "INTEGER NOT NULL DEFAULT 4");
        }
        for (const table of ["purchase_invoices", "debit_notes", "receipts", "supplier_payments"]) {
          addColumn(table, "draft_number", "TEXT");
          sqlite.exec(`CREATE UNIQUE INDEX IF NOT EXISTS ${table}_draft_number_idx ON ${table}(draft_number) WHERE draft_number IS NOT NULL;`);
        }
        // Every document line stores its unit (the item's, else the default unit),
        // so the unit carries from quote to order to invoice and onto PDFs.
        for (const table of [
          "sales_quote_lines", "sales_order_lines", "purchase_quote_lines", "purchase_order_lines",
          "purchase_invoice_lines", "debit_note_lines", "delivery_note_lines", "goods_receipt_lines",
        ]) {
          addColumn(table, "unit_id", "TEXT REFERENCES units_of_measure(id)");
          const hasItem = columns(table).includes("item_id");
          sqlite.exec(`
            UPDATE ${table} SET unit_id = COALESCE(
              ${hasItem ? `(SELECT i.unit_id FROM inventory_items i WHERE i.id = ${table}.item_id),` : ""}
              (SELECT u.id FROM units_of_measure u WHERE u.is_default = 1)
            ) WHERE unit_id IS NULL;
          `);
        }
      },
    },
    {
      version: 51,
      name: "repair_settlement_journal_numbers_and_parties",
      up: (sqlite) => repairSettlementJournals(sqlite),
    },
    {
      version: 52,
      name: "distinct_delivery_note_prefix",
      // Debit notes and delivery notes both defaulted to "DN-", so DN-0001 could
      // name two documents. The delivery note (not a tax document) moves to "DEL-";
      // numbers already issued are kept and the series continues from its next number.
      up: (sqlite) => {
        const row = sqlite.prepare(`
          SELECT delivery_note_prefix AS delivery, debit_note_prefix AS debit
          FROM business_accounting_settings WHERE id = 'default'
        `).get() as { delivery: string; debit: string } | undefined;
        if (!row || row.delivery.trim().toUpperCase() !== row.debit.trim().toUpperCase()) return;
        sqlite.prepare("UPDATE business_accounting_settings SET delivery_note_prefix = 'DEL-' WHERE id = 'default'").run();
        sqlite.prepare(`
          INSERT INTO data_migration_log (migration_version, entity_type, entity_id, field, kept_value, dropped_value, note, created_at)
          VALUES (52, 'business_accounting_settings', 'default', 'delivery_note_prefix', 'DEL-', ?, 'Delivery note prefix was the same as the debit note prefix', ?)
        `).run(row.delivery, new Date().toISOString());
      },
    },
    {
      version: 53,
      name: "einvoicing_phase1_outbox_and_source_locks",
      up: (sqlite) => migrateEInvoicePhase1(sqlite),
    },
    {
      version: 54,
      name: "email_signatures_and_bcc",
      up: (sqlite) => migrateEmailSignatures(sqlite),
    },
    {
      version: 55,
      name: "email_style",
      // "plain" sends a message like a normal mail client (default); "branded" adds a header and frame.
      up: (sqlite) => {
        const columns = (sqlite.prepare("PRAGMA table_info(email_settings)").all() as { name: string }[]).map((c) => c.name);
        if (!columns.includes("email_style")) {
          sqlite.exec(
            "ALTER TABLE email_settings ADD COLUMN email_style TEXT NOT NULL DEFAULT 'plain' CHECK (email_style IN ('plain', 'branded'));",
          );
        }
      },
    },
    {
      version: 56,
      name: "drop_party_legal_name_and_quote_order_line_accounts",
      // Customers and suppliers no longer have a separate legal name, and
      // quotes and orders no longer carry a ledger account per line (only
      // invoices post). Rebuilding the line tables needs foreign keys off.
      foreignKeys: "off",
      up: (sqlite) => migrateDropLegalNameAndTradeLineAccounts(sqlite),
    },
    {
      version: 57,
      name: "quote_order_draft_numbers_and_revision_tracking",
      // Quotes and orders get their number when issued; drafts carry a
      // reference from their own series (like invoices), so deleting a draft
      // never leaves a gap. Revisions remember the status they had before being
      // superseded and which revision they replaced, so "Make current" and
      // deleting a draft revision restore the right one with its real status.
      up: (sqlite) => migrateQuoteOrderDraftNumbers(sqlite),
    },
    {
      version: 58,
      name: "quote_content_and_terms_sections",
      // Quotes can carry custom tables and text blocks, and terms &
      // conditions as named sections chosen from a list kept in Settings.
      // A quote's notes and terms move into sections called "Notes" and
      // "Terms & Conditions" so nothing is lost.
      up: (sqlite) => migrateQuoteContentAndTermsSections(sqlite),
    },
    {
      version: 59,
      name: "document_discount",
      // A discount on the whole document (percentage or fixed), before VAT.
      // The header keeps what was entered and its amount; each line keeps how
      // much the discount took off its net, VAT and gross, so the line table
      // can show figures before the discount and the totals reconcile.
      up: (sqlite) => migrateDocumentDiscount(sqlite),
    },
    {
      version: 60,
      name: "document_sections_on_all_documents",
      // Orders, invoices, purchase documents and credit/debit notes get the
      // quote's custom sections and terms & conditions sections. Their notes
      // and terms move into "Notes" and "Terms & Conditions" sections; the
      // terms column keeps the sections as plain text (e-invoices, emails).
      up: (sqlite) => migrateDocumentSectionsEverywhere(sqlite),
    },
    {
      version: 61,
      name: "refunds_from_payments_and_allocation_removals",
      // Money a customer overpaid (left unallocated on a receipt) can be
      // refunded, like credit-note credit; a supplier refund can likewise come
      // from an unallocated supplier payment. A refund now points at either a
      // note or a payment. Removing an allocation (un-applying credit) keeps a
      // record of what was removed and of the FX journal that undid it.
      foreignKeys: "off",
      up: (sqlite) => migrateRefundsFromPaymentsAndAllocationRemovals(sqlite),
    },
    {
      version: 62,
      name: "cheque_types_and_settlement_link",
      // The cheque register holds post-dated and current cheques. A cleared
      // cheque points at the receipt or supplier payment it created. Adding the
      // type check rebuilds the table.
      foreignKeys: "off",
      up: (sqlite) => migrateChequeTypesAndSettlementLink(sqlite),
    },
    {
      version: 63,
      name: "sales_document_subject",
      // Quotes, orders and invoices get a one-line subject, printed under the
      // customer details and carried from quote to order to invoice.
      up: (sqlite) => {
        // Receipt emails are titled "Receipt", like the receipt PDF.
        sqlite.exec(`
          UPDATE email_templates
          SET subject = 'Receipt' || substr(subject, length('Payment Receipt') + 1)
          WHERE document_type IN ('receipt', 'payment_receipt')
            AND subject IN ('Payment Receipt {{document_number}} from {{business_name}}', 'Payment Receipt {{document_number}} - Thank You')
        `);
        sqlite.exec("UPDATE email_templates SET name = 'Receipt' WHERE document_type IN ('receipt', 'payment_receipt') AND name = 'Payment Receipt'");
        for (const table of ["sales_quotes", "sales_orders", "sales_invoices"]) {
          const columns = (sqlite.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[]).map((c) => c.name);
          if (columns.length > 0 && !columns.includes("subject")) sqlite.exec(`ALTER TABLE ${table} ADD COLUMN subject TEXT`);
        }
      },
    },
    {
      version: 64,
      name: "email_templates_single_currency",
      // {{total_amount}} already includes the currency ("AED 1,050.00"); the
      // seeded templates added {{currency}} after it, so emails said "… AED".
      up: (sqlite) => migrateEmailTemplatesSingleCurrency(sqlite),
    },
    {
      version: 65,
      name: "drop_document_templates_template_json",
      // The v1 template_json column was superseded by settings_json (v10) and
      // nothing reads it; it was only still written as a NOT NULL placeholder.
      up: (sqlite) => {
        const columns = (sqlite.prepare("PRAGMA table_info(document_templates)").all() as { name: string }[]).map((c) => c.name);
        if (columns.includes("template_json")) sqlite.exec("ALTER TABLE document_templates DROP COLUMN template_json;");
      },
    },
  ] satisfies readonly SqliteMigration[];

// v64: "{{total_amount}} {{currency}}" printed the currency twice.
export function migrateEmailTemplatesSingleCurrency(sqlite: Database.Database) {
  sqlite.exec(`
    UPDATE email_templates
    SET body = REPLACE(body, '{{total_amount}} {{currency}}', '{{total_amount}}'),
        subject = REPLACE(subject, '{{total_amount}} {{currency}}', '{{total_amount}}')
    WHERE body LIKE '%{{total_amount}} {{currency}}%' OR subject LIKE '%{{total_amount}} {{currency}}%'
  `);
}

// ---------------------------------------------------------------------------
// v62: cheque types (post-dated / current) and settlement link.
export function migrateChequeTypesAndSettlementLink(sqlite: Database.Database) {
  const columns = (sqlite.prepare("PRAGMA table_info(post_dated_cheques)").all() as { name: string }[]).map((c) => c.name);
  if (columns.length === 0 || columns.includes("cheque_type")) return;
  sqlite.exec(`
    CREATE TABLE post_dated_cheques__v62 (
      "id" TEXT PRIMARY KEY NOT NULL,
      "pdc_number" TEXT NOT NULL UNIQUE,
      "cheque_type" TEXT NOT NULL DEFAULT 'post_dated' CHECK ("cheque_type" IN ('post_dated', 'current')),
      "direction" TEXT NOT NULL CHECK ("direction" IN ('receivable', 'payable')),
      "cheque_number" TEXT NOT NULL,
      "cheque_bank_name" TEXT,
      "issue_date" TEXT NOT NULL,
      "maturity_date" TEXT NOT NULL,
      "customer_id" TEXT REFERENCES "customers"("id"),
      "supplier_id" TEXT REFERENCES "suppliers"("id"),
      "sales_invoice_id" TEXT REFERENCES "sales_invoices"("id"),
      "purchase_invoice_id" TEXT REFERENCES "purchase_invoices"("id"),
      "bank_account_id" TEXT NOT NULL REFERENCES "bank_accounts"("id"),
      "currency_code" TEXT NOT NULL DEFAULT 'AED' REFERENCES "currencies"("code"),
      "amount_minor" INTEGER NOT NULL CHECK ("amount_minor" > 0),
      "status" TEXT NOT NULL DEFAULT 'held' CHECK ("status" IN ('held', 'deposited', 'cleared', 'bounced', 'cancelled')),
      "reference" TEXT,
      "notes" TEXT,
      "deposited_at" TEXT,
      "cleared_at" TEXT,
      "bounced_at" TEXT,
      "bounce_reason" TEXT,
      "cancelled_at" TEXT,
      "receipt_id" TEXT REFERENCES "receipts"("id"),
      "supplier_payment_id" TEXT REFERENCES "supplier_payments"("id"),
      "created_by" TEXT NOT NULL,
      "created_at" TEXT NOT NULL,
      "updated_at" TEXT NOT NULL
    );
    INSERT INTO post_dated_cheques__v62 (
      id, pdc_number, cheque_type, direction, cheque_number, cheque_bank_name, issue_date, maturity_date,
      customer_id, supplier_id, sales_invoice_id, purchase_invoice_id, bank_account_id, currency_code,
      amount_minor, status, reference, notes, deposited_at, cleared_at, bounced_at, bounce_reason,
      cancelled_at, created_by, created_at, updated_at
    )
    SELECT id, pdc_number, 'post_dated', direction, cheque_number, cheque_bank_name, issue_date, maturity_date,
      customer_id, supplier_id, sales_invoice_id, purchase_invoice_id, bank_account_id, currency_code,
      amount_minor, status, reference, notes, deposited_at, cleared_at, bounced_at, bounce_reason,
      cancelled_at, created_by, created_at, updated_at
    FROM post_dated_cheques;
    DROP TABLE post_dated_cheques;
    ALTER TABLE post_dated_cheques__v62 RENAME TO post_dated_cheques;
    CREATE UNIQUE INDEX IF NOT EXISTS "pdc_number_idx" ON "post_dated_cheques" ("pdc_number");
    CREATE INDEX IF NOT EXISTS "pdc_status_maturity_idx" ON "post_dated_cheques" ("status", "maturity_date");
    CREATE INDEX IF NOT EXISTS "pdc_direction_idx" ON "post_dated_cheques" ("direction", "status");
    CREATE INDEX IF NOT EXISTS "pdc_customer_idx" ON "post_dated_cheques" ("customer_id");
    CREATE INDEX IF NOT EXISTS "pdc_supplier_idx" ON "post_dated_cheques" ("supplier_id");
    CREATE INDEX IF NOT EXISTS "pdc_receipt_idx" ON "post_dated_cheques" ("receipt_id");
    CREATE INDEX IF NOT EXISTS "pdc_supplier_payment_idx" ON "post_dated_cheques" ("supplier_payment_id");
  `);
  // Cheques cleared before v62 created their receipt/payment with the
  // reference "<PDC number> / Cheque <cheque number>"; link them back.
  sqlite.exec(`
    UPDATE post_dated_cheques SET receipt_id = (
      SELECT r.id FROM receipts r
      WHERE r.customer_id = post_dated_cheques.customer_id
        AND r.reference = post_dated_cheques.pdc_number || ' / Cheque ' || post_dated_cheques.cheque_number
        AND r.document_status = 'posted'
      ORDER BY r.created_at DESC LIMIT 1
    ) WHERE status = 'cleared' AND direction = 'receivable';
    UPDATE post_dated_cheques SET supplier_payment_id = (
      SELECT sp.id FROM supplier_payments sp
      WHERE sp.supplier_id = post_dated_cheques.supplier_id
        AND sp.reference = post_dated_cheques.pdc_number || ' / Cheque ' || post_dated_cheques.cheque_number
        AND sp.document_status = 'posted'
      ORDER BY sp.created_at DESC LIMIT 1
    ) WHERE status = 'cleared' AND direction = 'payable';
  `);
}

// ---------------------------------------------------------------------------
// v61: refunds sourced from receipts/supplier payments; allocation removals.
const REFUND_TABLE_REBUILDS = [
  { table: "customer_refunds", party: "customer_id", partyTable: "customers", note: "credit_note_id", noteTable: "sales_credit_notes", payment: "receipt_id", paymentTable: "receipts", prefix: "customer_refund" },
  { table: "supplier_refunds", party: "supplier_id", partyTable: "suppliers", note: "debit_note_id", noteTable: "debit_notes", payment: "supplier_payment_id", paymentTable: "supplier_payments", prefix: "supplier_refund" },
] as const;

export function migrateRefundsFromPaymentsAndAllocationRemovals(sqlite: Database.Database) {
  for (const t of REFUND_TABLE_REBUILDS) {
    const columns = (sqlite.prepare(`PRAGMA table_info(${t.table})`).all() as { name: string }[]).map((c) => c.name);
    if (columns.includes(t.payment)) continue;
    sqlite.exec(`
      CREATE TABLE ${t.table}__v61 (
        id TEXT PRIMARY KEY NOT NULL,
        refund_number TEXT NOT NULL,
        ${t.party} TEXT NOT NULL REFERENCES ${t.partyTable}(id),
        ${t.note} TEXT REFERENCES ${t.noteTable}(id),
        ${t.payment} TEXT REFERENCES ${t.paymentTable}(id),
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
        document_status TEXT NOT NULL DEFAULT 'posted' CHECK (document_status IN ('posted', 'void')),
        created_by TEXT NOT NULL,
        created_at TEXT NOT NULL,
        posted_at TEXT,
        voided_at TEXT,
        CHECK ((${t.note} IS NULL) <> (${t.payment} IS NULL))
      );
      INSERT INTO ${t.table}__v61 (
        id, refund_number, ${t.party}, ${t.note}, ${t.payment}, date, bank_account_id, amount_minor,
        currency_code, exchange_rate_to_base, exchange_rate_date, exchange_rate_source,
        base_amount_minor, released_carrying_amount_minor, realized_fx_amount_minor,
        reference, description, document_status, created_by, created_at, posted_at, voided_at
      )
      SELECT id, refund_number, ${t.party}, ${t.note}, NULL, date, bank_account_id, amount_minor,
        currency_code, exchange_rate_to_base, exchange_rate_date, exchange_rate_source,
        base_amount_minor, released_carrying_amount_minor, realized_fx_amount_minor,
        reference, description, document_status, created_by, created_at, posted_at, voided_at
      FROM ${t.table};
      DROP TABLE ${t.table};
      ALTER TABLE ${t.table}__v61 RENAME TO ${t.table};
      CREATE UNIQUE INDEX IF NOT EXISTS ${t.prefix}_number_idx ON ${t.table}(refund_number);
      CREATE INDEX IF NOT EXISTS ${t.prefix}_${t.party.replace("_id", "")}_idx ON ${t.table}(${t.party});
      CREATE INDEX IF NOT EXISTS ${t.prefix}_${t.note.replace("_id", "")}_idx ON ${t.table}(${t.note});
      CREATE INDEX IF NOT EXISTS ${t.prefix}_${t.payment.replace("_id", "")}_idx ON ${t.table}(${t.payment});
    `);
  }

  sqlite.exec(`
    CREATE TABLE IF NOT EXISTS credit_allocation_removals (
      id TEXT PRIMARY KEY NOT NULL,
      side TEXT NOT NULL CHECK (side IN ('customer', 'supplier')),
      source_kind TEXT NOT NULL CHECK (source_kind IN ('payment', 'note')),
      source_id TEXT NOT NULL,
      allocation_id TEXT NOT NULL,
      document_id TEXT NOT NULL,
      amount_minor INTEGER NOT NULL,
      base_carrying_amount_released INTEGER NOT NULL,
      settlement_base_amount INTEGER NOT NULL,
      realized_fx_amount INTEGER NOT NULL DEFAULT 0,
      allocation_date TEXT NOT NULL,
      removed_by TEXT NOT NULL,
      removed_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS credit_allocation_removal_source_idx ON credit_allocation_removals(source_kind, source_id);
    CREATE INDEX IF NOT EXISTS credit_allocation_removal_document_idx ON credit_allocation_removals(document_id);
  `);
}

// ---------------------------------------------------------------------------
// v60: custom sections and terms sections on every commercial document.
const SECTION_DOCUMENT_TABLES = ["sales_orders", "sales_invoices", "sales_credit_notes", "purchase_quotes", "purchase_orders", "purchase_invoices", "debit_notes"] as const;

export function migrateDocumentSectionsEverywhere(sqlite: Database.Database) {
  for (const table of SECTION_DOCUMENT_TABLES) {
    const columns = new Set((sqlite.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[]).map((c) => c.name));
    if (!columns.has("content_sections")) sqlite.exec(`ALTER TABLE ${table} ADD COLUMN content_sections TEXT;`);
    if (!columns.has("terms_sections")) sqlite.exec(`ALTER TABLE ${table} ADD COLUMN terms_sections TEXT;`);
    const notesColumn = columns.has("notes") ? "notes" : "NULL";
    const termsColumn = columns.has("terms") ? "terms" : "NULL";
    const rows = sqlite.prepare(`SELECT id, ${notesColumn} AS notes, ${termsColumn} AS terms FROM ${table} WHERE terms_sections IS NULL AND (TRIM(COALESCE(${notesColumn}, '')) <> '' OR TRIM(COALESCE(${termsColumn}, '')) <> '')`).all() as { id: string; notes: string | null; terms: string | null }[];
    const set = [`terms_sections = ?`, columns.has("notes") ? "notes = NULL" : "", columns.has("terms") ? "terms = ?" : ""].filter(Boolean).join(", ");
    const update = sqlite.prepare(`UPDATE ${table} SET ${set} WHERE id = ?`);
    for (const row of rows) {
      const sections = [
        { id: randomUUID(), sourceId: null, title: "Terms & Conditions", body: plainTextToRichDoc(row.terms) },
        { id: randomUUID(), sourceId: null, title: "Notes", body: plainTextToRichDoc(row.notes) },
      ].filter((section) => section.body);
      if (!sections.length) continue;
      const text = termsSectionsToPlainText(sections as DocumentTermsSection[]) || null;
      try {
        if (columns.has("terms")) update.run(JSON.stringify(sections), text, row.id);
        else update.run(JSON.stringify(sections), row.id);
      } catch {
        // A document locked by an issued e-invoice keeps its notes and terms as they are.
      }
    }
  }
}

// ---------------------------------------------------------------------------
// v59: discount on the whole document.
export const DOCUMENT_DISCOUNT_TABLES = [
  ["sales_quotes", "sales_quote_lines"],
  ["sales_orders", "sales_order_lines"],
  ["sales_invoices", "sales_invoice_lines"],
  ["sales_credit_notes", "sales_credit_note_lines"],
  ["purchase_quotes", "purchase_quote_lines"],
  ["purchase_orders", "purchase_order_lines"],
  ["purchase_invoices", "purchase_invoice_lines"],
  ["debit_notes", "debit_note_lines"],
] as const;

export function migrateDocumentDiscount(sqlite: Database.Database) {
  const columnsOf = (table: string) => new Set((sqlite.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[]).map((c) => c.name));
  for (const [header, lines] of DOCUMENT_DISCOUNT_TABLES) {
    const headerColumns = columnsOf(header);
    if (!headerColumns.has("document_discount_type")) {
      sqlite.exec(`
        ALTER TABLE ${header} ADD COLUMN document_discount_type TEXT NOT NULL DEFAULT 'none' CHECK (document_discount_type IN ('none', 'percentage', 'fixed'));
        ALTER TABLE ${header} ADD COLUMN document_discount_value TEXT NOT NULL DEFAULT '0';
        ALTER TABLE ${header} ADD COLUMN document_discount_minor INTEGER NOT NULL DEFAULT 0 CHECK (document_discount_minor >= 0);
      `);
    }
    const lineColumns = columnsOf(lines);
    if (!lineColumns.has("document_discount_net_minor")) {
      sqlite.exec(`
        ALTER TABLE ${lines} ADD COLUMN document_discount_net_minor INTEGER NOT NULL DEFAULT 0;
        ALTER TABLE ${lines} ADD COLUMN document_discount_tax_minor INTEGER NOT NULL DEFAULT 0;
        ALTER TABLE ${lines} ADD COLUMN document_discount_gross_minor INTEGER NOT NULL DEFAULT 0;
      `);
    }
  }
}

// ---------------------------------------------------------------------------
// v58: custom sections and terms & conditions sections on sales quotes.
const DEFAULT_TERMS_SECTIONS = [
  ["terms-payment", "Payment Terms"],
  ["terms-delivery", "Delivery Terms"],
  ["terms-warranty", "Warranty Terms"],
  ["terms-completion", "Completion"],
  ["terms-validity", "Proposal Validity"],
  ["terms-general-notes", "General Notes"],
  ["terms-exclusions", "Exclusions"],
  ["terms-force-majeure", "Force Majeure Disclaimer"],
] as const;

export function migrateQuoteContentAndTermsSections(sqlite: Database.Database) {
  // Party currency triggers: recompute from the latest document (replaces the
  // first v56 triggers, which followed whichever document was saved last).
  installPartyCurrencyTriggers(sqlite);
  const columns = (sqlite.prepare("PRAGMA table_info(sales_quotes)").all() as { name: string }[]).map((c) => c.name);
  if (!columns.includes("content_sections")) sqlite.exec("ALTER TABLE sales_quotes ADD COLUMN content_sections TEXT;");
  if (!columns.includes("terms_sections")) sqlite.exec("ALTER TABLE sales_quotes ADD COLUMN terms_sections TEXT;");
  sqlite.exec(`
    CREATE TABLE IF NOT EXISTS document_terms_sections (
      id TEXT PRIMARY KEY NOT NULL,
      name TEXT NOT NULL,
      default_body TEXT,
      default_on INTEGER NOT NULL DEFAULT 0,
      position INTEGER NOT NULL DEFAULT 0,
      is_active INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
  `);
  const now = new Date().toISOString();
  const insert = sqlite.prepare("INSERT OR IGNORE INTO document_terms_sections (id, name, default_body, default_on, position, is_active, created_at, updated_at) VALUES (?, ?, ?, ?, ?, 1, ?, ?)");
  DEFAULT_TERMS_SECTIONS.forEach(([id, name], index) => insert.run(id, name, null, 0, index + 1, now, now));

  // Default notes/terms set for the quote form become sections ticked on new quotes.
  const defaults = sqlite.prepare("SELECT payload_json FROM form_defaults WHERE form_type = 'sales-quote'").get() as { payload_json: string } | undefined;
  let payload: { defaultNotes?: string; defaultTerms?: string } = {};
  try {
    payload = defaults ? JSON.parse(defaults.payload_json) : {};
  } catch {
    payload = {};
  }
  const extra: [string, string, string | undefined][] = [
    ["terms-default-terms", "Terms & Conditions", payload.defaultTerms],
    ["terms-default-notes", "Notes", payload.defaultNotes],
  ];
  extra.forEach(([id, name, text], index) => {
    const body = plainTextToRichDoc(text);
    if (body) insert.run(id, name, JSON.stringify(body), 1, index - 2, now, now);
  });

  // Existing quotes: notes and terms become sections.
  const quotes = sqlite.prepare("SELECT id, notes, terms FROM sales_quotes WHERE (notes IS NOT NULL AND TRIM(notes) <> '') OR (terms IS NOT NULL AND TRIM(terms) <> '')").all() as { id: string; notes: string | null; terms: string | null }[];
  const update = sqlite.prepare("UPDATE sales_quotes SET terms_sections = ?, notes = NULL, terms = NULL WHERE id = ?");
  for (const quote of quotes) {
    const sections = [
      { id: randomUUID(), sourceId: null, title: "Terms & Conditions", body: plainTextToRichDoc(quote.terms) },
      { id: randomUUID(), sourceId: null, title: "Notes", body: plainTextToRichDoc(quote.notes) },
    ].filter((section) => section.body);
    update.run(sections.length ? JSON.stringify(sections) : null, quote.id);
  }
}

// ---------------------------------------------------------------------------
// v57: draft references for quotes/orders; revision restore tracking.
const QUOTE_ORDER_DRAFT_SERIES = [
  { table: "sales_quotes", setting: "sales_quote", prefix: "DRAFT-SQ-" },
  { table: "sales_orders", setting: "sales_order", prefix: "DRAFT-SO-" },
  { table: "purchase_quotes", setting: "purchase_quote", prefix: "DRAFT-PQ-" },
  { table: "purchase_orders", setting: "purchase_order", prefix: "DRAFT-PO-" },
] as const;

export function migrateQuoteOrderDraftNumbers(sqlite: Database.Database) {
  const columns = (table: string) => (sqlite.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[]).map((c) => c.name);
  const addColumn = (table: string, column: string, definition: string) => {
    if (!columns(table).includes(column)) sqlite.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition};`);
  };
  for (const series of QUOTE_ORDER_DRAFT_SERIES) {
    addColumn("business_accounting_settings", `${series.setting}_draft_prefix`, `TEXT NOT NULL DEFAULT '${series.prefix}'`);
    addColumn("business_accounting_settings", `${series.setting}_draft_next_number`, "INTEGER NOT NULL DEFAULT 1");
    addColumn("business_accounting_settings", `${series.setting}_draft_padding`, "INTEGER NOT NULL DEFAULT 4");
    addColumn(series.table, "draft_number", "TEXT");
    addColumn(series.table, "superseded_from_status", "TEXT");
    addColumn(series.table, "previous_revision_id", "TEXT");
    sqlite.exec(`CREATE UNIQUE INDEX IF NOT EXISTS ${series.table}_draft_number_idx ON ${series.table}(draft_number) WHERE draft_number IS NOT NULL;`);
  }
  // Superseded revisions recorded before v57 were issued when replaced.
  sqlite.exec(`
    UPDATE sales_quotes SET superseded_from_status = 'sent' WHERE document_status = 'superseded' AND superseded_from_status IS NULL;
    UPDATE purchase_quotes SET superseded_from_status = 'sent' WHERE document_status = 'superseded' AND superseded_from_status IS NULL;
    UPDATE sales_orders SET superseded_from_status = 'active' WHERE document_status = 'superseded' AND superseded_from_status IS NULL;
    UPDATE purchase_orders SET superseded_from_status = 'issued' WHERE status = 'superseded' AND superseded_from_status IS NULL;
  `);
}

// ---------------------------------------------------------------------------
// v56: no party legal name; no account on quote/order lines.
export function migrateDropLegalNameAndTradeLineAccounts(sqlite: Database.Database) {
  const columns = (table: string) => (sqlite.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[]).map((c) => c.name);

  // Draft sales documents that copied the customer's legal name now take the
  // customer's name. Posted documents keep the buyer name they were issued
  // with; rows locked by an issued e-invoice are skipped.
  for (const table of ["sales_invoices", "sales_credit_notes"]) {
    if (!columns(table).includes("customer_legal_name") || !columns("customers").includes("legal_name")) continue;
    const draftOnly = columns(table).includes("document_status") ? "AND d.document_status = 'draft'" : "AND 0";
    const rows = sqlite.prepare(`
      SELECT d.id, c.name FROM ${table} d JOIN customers c ON c.id = d.customer_id
      WHERE d.customer_legal_name IS NOT NULL AND d.customer_legal_name = c.legal_name AND c.legal_name <> c.name ${draftOnly}
    `).all() as { id: string; name: string }[];
    const update = sqlite.prepare(`UPDATE ${table} SET customer_legal_name = ? WHERE id = ?`);
    for (const row of rows) {
      try { update.run(row.name, row.id); } catch { /* locked by an issued e-invoice */ }
    }
  }
  // Legal names that differed from the name are kept in the migration log.
  const hasLog = Boolean(sqlite.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'data_migration_log'").get());
  for (const table of ["customers", "suppliers"]) {
    if (!columns(table).includes("legal_name")) continue;
    if (hasLog) {
      sqlite.prepare(`
        INSERT INTO data_migration_log (migration_version, entity_type, entity_id, field, kept_value, dropped_value, note, created_at)
        SELECT 56, ?, id, 'legal_name', name, legal_name, 'Separate legal name removed; the party name is used on documents and e-invoices.', ?
        FROM ${table} WHERE legal_name IS NOT NULL AND TRIM(legal_name) <> '' AND legal_name <> name
      `).run(table === "customers" ? "customer" : "supplier", new Date().toISOString());
    }
    sqlite.exec(`ALTER TABLE ${table} DROP COLUMN legal_name;`);
  }

  // Rebuild the quote/order line tables without their account column.
  const lineTables: [string, string][] = [
    ["sales_quote_lines", "sales_account_id"],
    ["sales_order_lines", "sales_account_id"],
    ["purchase_quote_lines", "expense_account_id"],
    ["purchase_order_lines", "expense_account_id"],
  ];
  for (const [table, column] of lineTables) {
    const existing = columns(table);
    if (!existing.includes(column)) continue;
    const createSql = (sqlite.prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = ?").get(table) as { sql: string }).sql;
    const withoutColumn = createSql.replace(new RegExp(`\\n\\s*"?${column}"?\\s+TEXT(?:\\s+NOT NULL)?\\s+REFERENCES accounts\\(id\\),`), "");
    if (withoutColumn === createSql) throw new Error(`v56: could not remove ${column} from ${table}`);
    const tempName = `${table}_v56`;
    const createTemp = withoutColumn.replace(/^CREATE\s+TABLE\s+"?[A-Za-z_]+"?/i, `CREATE TABLE "${tempName}"`);
    const dependents = sqlite
      .prepare("SELECT sql FROM sqlite_master WHERE tbl_name = ? AND type IN ('index', 'trigger') AND sql IS NOT NULL")
      .all(table) as { sql: string }[];
    const kept = existing.filter((name) => name !== column).map((name) => `"${name}"`).join(", ");
    sqlite.exec(createTemp);
    sqlite.exec(`INSERT INTO "${tempName}" (${kept}) SELECT ${kept} FROM "${table}";`);
    sqlite.exec(`DROP TABLE "${table}";`);
    sqlite.exec(`ALTER TABLE "${tempName}" RENAME TO "${table}";`);
    for (const dependent of dependents) sqlite.exec(dependent.sql);
  }
  for (const [table] of lineTables) {
    const problems = sqlite.prepare(`PRAGMA foreign_key_check("${table}")`).all();
    if (problems.length) throw new Error(`v56: foreign key check failed for ${table} (${problems.length} rows)`);
  }

  // A party's currency is no longer typed in: it follows the currency of its
  // latest quote, order, invoice or note, so the next document starts there.
  const base = sqlite.prepare("SELECT code, minor_unit FROM currencies WHERE is_base = 1").get() as { code: string; minor_unit: number } | undefined;
  const documentTables = PARTY_DOCUMENT_TABLES;
  if (base) {
    for (const partyTable of ["customers", "suppliers"] as const) {
      const partyColumn = partyTable === "customers" ? "customer_id" : "supplier_id";
      const latest = documentTables
        .filter(([, owner]) => owner === partyTable)
        .map(([table]) => `SELECT currency_code, created_at FROM ${table} WHERE ${partyColumn} = p.id`)
        .join(" UNION ALL ");
      sqlite.exec(`
        UPDATE ${partyTable} AS p SET default_currency_code = COALESCE(
          (SELECT currency_code FROM (${latest}) ORDER BY created_at DESC LIMIT 1),
          '${base.code.replace(/'/g, "")}'
        );
      `);
    }
    // Credit limits were saved as typed (e.g. 50000) but read as minor units.
    sqlite.prepare("UPDATE customers SET credit_limit_minor = credit_limit_minor * ? WHERE credit_limit_minor IS NOT NULL")
      .run(10 ** base.minor_unit);
  }
  installPartyCurrencyTriggers(sqlite);
}

const PARTY_DOCUMENT_TABLES: [string, "customers" | "suppliers", "customer_id" | "supplier_id"][] = [
    ["sales_quotes", "customers", "customer_id"],
    ["sales_orders", "customers", "customer_id"],
    ["sales_invoices", "customers", "customer_id"],
    ["sales_credit_notes", "customers", "customer_id"],
    ["purchase_quotes", "suppliers", "supplier_id"],
    ["purchase_orders", "suppliers", "supplier_id"],
    ["purchase_invoices", "suppliers", "supplier_id"],
    ["debit_notes", "suppliers", "supplier_id"],
];

/**
 * A party's currency follows its latest quote, order, invoice or note (by
 * creation). Recomputed whenever one is added, deleted or changes currency, so
 * re-saving an older document does not move it.
 */
export function installPartyCurrencyTriggers(sqlite: Database.Database) {
  const base = sqlite.prepare("SELECT code FROM currencies WHERE is_base = 1").get() as { code: string } | undefined;
  const fallback = base ? `'${base.code.replace(/'/g, "")}'` : "NULL";
  for (const [table, partyTable, partyColumn] of PARTY_DOCUMENT_TABLES) {
    const latest = (ref: "NEW" | "OLD") =>
      PARTY_DOCUMENT_TABLES.filter(([, owner]) => owner === partyTable)
        .map(([other]) => `SELECT currency_code, created_at FROM ${other} WHERE ${partyColumn} = ${ref}.${partyColumn}`)
        .join(" UNION ALL ");
    const recompute = (ref: "NEW" | "OLD") =>
      `UPDATE ${partyTable} SET default_currency_code = COALESCE((SELECT currency_code FROM (${latest(ref)}) ORDER BY created_at DESC LIMIT 1), ${fallback}, default_currency_code) WHERE id = ${ref}.${partyColumn};`;
    sqlite.exec(`
      DROP TRIGGER IF EXISTS ${table}_party_currency_insert;
      DROP TRIGGER IF EXISTS ${table}_party_currency_update;
      DROP TRIGGER IF EXISTS ${table}_party_currency_delete;
      CREATE TRIGGER ${table}_party_currency_insert AFTER INSERT ON ${table}
      BEGIN ${recompute("NEW")} END;
      CREATE TRIGGER ${table}_party_currency_update AFTER UPDATE OF currency_code ON ${table}
      WHEN NEW.currency_code IS NOT OLD.currency_code
      BEGIN ${recompute("NEW")} END;
      CREATE TRIGGER ${table}_party_currency_delete AFTER DELETE ON ${table}
      BEGIN ${recompute("OLD")} END;
    `);
  }
}

// ---------------------------------------------------------------------------
// v54: email signatures. One business signature (email_settings) and an
// optional personal signature per member (user_email_signatures), plus the Bcc
// list on the sent-email log.
export function migrateEmailSignatures(sqlite: Database.Database) {
  const columns = (table: string) => (sqlite.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[]).map((c) => c.name);
  if (!columns("email_settings").includes("signature_html")) {
    sqlite.exec("ALTER TABLE email_settings ADD COLUMN signature_html TEXT;");
  }
  if (!columns("sent_emails").includes("bcc_addresses")) {
    sqlite.exec("ALTER TABLE sent_emails ADD COLUMN bcc_addresses TEXT NOT NULL DEFAULT '';");
  }
  sqlite.exec(`
    CREATE TABLE IF NOT EXISTS user_email_signatures (
      user_id TEXT PRIMARY KEY NOT NULL,
      signature_html TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
  `);
}

// ---------------------------------------------------------------------------
// v51: receipts and supplier payments were posted with "undefined" in place of
// their number and without the customer/supplier on the AR/AP line, because
// the settlement service passed snake_case fields to camelCase posting
// functions. Amounts and accounts were always right; this restores the
// number (entry description, line description, reference) and the party link
// on the original and any void reversal. Each repaired entry is logged.
export function repairSettlementJournals(sqlite: Database.Database) {
  const now = new Date().toISOString();
  const log = sqlite.prepare(`
    INSERT INTO data_migration_log (migration_version, entity_type, entity_id, field, kept_value, dropped_value, note, created_at)
    VALUES (51, 'journal_entry', ?, 'description', ?, ?, ?, ?)
  `);
  const kinds = [
    { table: "receipts", numberColumn: "receipt_number", partyColumn: "customer_id", sourceTypes: ["receipt", "receipt_void"], controlLine: "Receipt undefined" },
    { table: "supplier_payments", numberColumn: "payment_number", partyColumn: "supplier_id", sourceTypes: ["supplier_payment", "supplier_payment_void"], controlLine: "Payment undefined" },
  ] as const;
  for (const kind of kinds) {
    const entries = sqlite.prepare(`
      SELECT je.id, je.description, p.${kind.numberColumn} AS number, p.${kind.partyColumn} AS party_id,
             p.bank_account_id
      FROM journal_entries je INNER JOIN ${kind.table} p ON p.id = je.source_id
      WHERE je.source_type IN (${kind.sourceTypes.map(() => "?").join(", ")})
        AND p.${kind.numberColumn} IS NOT NULL
        AND (je.description LIKE '%undefined%' OR EXISTS (
          SELECT 1 FROM journal_lines jl WHERE jl.journal_entry_id = je.id AND jl.description LIKE '%undefined%'))
    `).all(...kind.sourceTypes) as { id: string; description: string; number: string; party_id: string; bank_account_id: string }[];
    for (const entry of entries) {
      // The bank and the AR/AP lines share the description "<Kind> undefined"
      // (FX lines read "Realized FX ..."); the control line is the non-bank one.
      sqlite.prepare(`
        UPDATE journal_lines SET ${kind.partyColumn} = ?
        WHERE journal_entry_id = ? AND ${kind.partyColumn} IS NULL
          AND description IN (?, ?) AND account_id <> ?
      `).run(entry.party_id, entry.id, kind.controlLine, `Reversal: ${kind.controlLine}`, entry.bank_account_id);
      sqlite.prepare(`
        UPDATE journal_lines
        SET description = REPLACE(description, 'undefined', ?),
            reference = CASE WHEN reference IS NULL OR reference = 'undefined' THEN ? ELSE reference END
        WHERE journal_entry_id = ? AND description LIKE '%undefined%'
      `).run(entry.number, entry.number, entry.id);
      const fixed = entry.description.replace(/undefined/g, entry.number);
      if (fixed !== entry.description) {
        sqlite.prepare("UPDATE journal_entries SET description = ? WHERE id = ?").run(fixed, entry.id);
      }
      log.run(entry.id, fixed, entry.description, `Restored ${kind.table === "receipts" ? "receipt" : "payment"} number and ${kind.partyColumn} on the control line`, now);
    }
  }
}

// ---------------------------------------------------------------------------
// v44: one owner per identity fact (E-invoicing plan, Phase 0.1).
//
// Self-contained on purpose: migrations must not import application modules,
// whose behaviour can change after the migration has shipped.
// ---------------------------------------------------------------------------

const V44_EMIRATES: Record<string, string> = {
  abu_dhabi: "abu_dhabi", "abu dhabi": "abu_dhabi", abudhabi: "abu_dhabi", auh: "abu_dhabi",
  dubai: "dubai", dxb: "dubai",
  sharjah: "sharjah", shj: "sharjah",
  ajman: "ajman", ajm: "ajman", aj: "ajman",
  umm_al_quwain: "umm_al_quwain", "umm al quwain": "umm_al_quwain", "umm al-quwain": "umm_al_quwain", "umm al qaiwain": "umm_al_quwain", uaq: "umm_al_quwain",
  ras_al_khaimah: "ras_al_khaimah", "ras al khaimah": "ras_al_khaimah", "ras al-khaimah": "ras_al_khaimah", rak: "ras_al_khaimah",
  fujairah: "fujairah", "al fujairah": "fujairah", fuj: "fujairah",
};
const V44_EMIRATE_LABELS: Record<string, string> = {
  abu_dhabi: "Abu Dhabi", dubai: "Dubai", sharjah: "Sharjah", ajman: "Ajman",
  umm_al_quwain: "Umm Al Quwain", ras_al_khaimah: "Ras Al Khaimah", fujairah: "Fujairah",
};

function v44Emirate(value: string | null | undefined): string | null {
  if (!value) return null;
  return V44_EMIRATES[value.trim().toLowerCase().replace(/\s+/g, " ")] ?? null;
}

/** Emirate mentioned in a free-text address ("Office 4, Dubai, United Arab Emirates" → dubai). */
function v44EmirateInText(text: string): string | null {
  const lower = text.toLowerCase();
  for (const [slug, label] of Object.entries(V44_EMIRATE_LABELS)) {
    if (lower.includes(label.toLowerCase())) return slug;
  }
  return null;
}

function v44Blank(value: string | null | undefined) {
  return !value || !value.trim();
}

/** Digits-only form of a value that looks like a UAE TRN typed with spaces or dashes. */
function v44NormaliseTrn(value: string | null | undefined): string | null {
  if (v44Blank(value)) return null;
  const trimmed = value!.trim();
  const compact = trimmed.replace(/[\s-]+/g, "");
  return /^\d{15}$/.test(compact) ? compact : trimmed;
}

/** First line → line 1, the remaining lines → line 2 (comma separated). */
function v44SplitAddress(text: string): { line1: string; line2: string | null } {
  const lines = text.split(/\r?\n/).map((line) => line.trim().replace(/,$/, "")).filter(Boolean);
  return { line1: (lines[0] ?? "").slice(0, 160), line2: lines.length > 1 ? lines.slice(1).join(", ").slice(0, 160) : null };
}

function migrateIdentityConsolidation(sqlite: Database.Database) {
  const columns = (table: string) => (sqlite.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[]).map((c) => c.name);
  const addColumn = (table: string, column: string, definition: string) => {
    if (!columns(table).includes(column)) sqlite.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition};`);
  };
  const dropColumn = (table: string, column: string) => {
    if (columns(table).includes(column)) sqlite.exec(`ALTER TABLE ${table} DROP COLUMN ${column};`);
  };
  const now = new Date().toISOString();

  // Every value the consolidation discards is kept here, so nothing is lost
  // silently and the before/after report can be produced from one table.
  sqlite.exec(`
    CREATE TABLE IF NOT EXISTS data_migration_log (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      migration_version INTEGER NOT NULL,
      entity_type TEXT NOT NULL,
      entity_id TEXT NOT NULL,
      field TEXT NOT NULL,
      kept_value TEXT,
      dropped_value TEXT,
      note TEXT,
      created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS data_migration_log_entity_idx ON data_migration_log(entity_type, entity_id);
  `);
  const log = sqlite.prepare(`
    INSERT INTO data_migration_log (migration_version, entity_type, entity_id, field, kept_value, dropped_value, note, created_at)
    VALUES (44, ?, ?, ?, ?, ?, ?, ?)
  `);
  const record = (entity: string, id: string, field: string, kept: string | null, dropped: string | null, note: string) =>
    log.run(entity, id, field, kept, dropped, note, now);

  /**
   * The TRN lived in two columns. The edit forms showed `tax_reference` first,
   * so the user-maintained value is kept when the two disagree.
   */
  const mergeTrn = (entity: string, id: string, taxReference: string | null, trn: string | null) => {
    const preferred = v44NormaliseTrn(taxReference);
    const other = v44NormaliseTrn(trn);
    if (preferred && other && preferred !== other) {
      record(entity, id, "trn", preferred, other, "tax_reference and trn differed; kept tax_reference (the field shown on the form)");
    }
    return preferred ?? other;
  };

  // --- Customers ----------------------------------------------------------
  addColumn("customers", "address_line_2", "TEXT");
  addColumn("customers", "postal_code", "TEXT");
  addColumn("customers", "legal_registration_type", "TEXT");
  addColumn("customers", "legal_registration_authority", "TEXT");
  addColumn("customers", "einvoice_party_kind", "TEXT NOT NULL DEFAULT 'business' CHECK (einvoice_party_kind IN ('business', 'government', 'consumer'))");

  const customerCols = columns("customers");
  if (customerCols.includes("tax_reference") || customerCols.includes("billing_address")) {
    const rows = sqlite.prepare(`
      SELECT id, ${customerCols.includes("tax_reference") ? "tax_reference" : "NULL AS tax_reference"}, trn,
        ${customerCols.includes("billing_address") ? "billing_address" : "NULL AS billing_address"},
        address_line_1, address_line_2, city, country_subdivision, country_code
      FROM customers
    `).all() as {
      id: string; tax_reference: string | null; trn: string | null; billing_address: string | null;
      address_line_1: string | null; address_line_2: string | null; city: string | null;
      country_subdivision: string | null; country_code: string | null;
    }[];
    const update = sqlite.prepare(`
      UPDATE customers SET trn = ?, address_line_1 = ?, address_line_2 = ?, city = ?, country_subdivision = ?, country_code = ? WHERE id = ?
    `);
    for (const row of rows) {
      const trn = mergeTrn("customer", row.id, row.tax_reference, row.trn);
      let line1 = v44Blank(row.address_line_1) ? null : row.address_line_1!.trim();
      let line2 = v44Blank(row.address_line_2) ? null : row.address_line_2!.trim();
      let subdivision = v44Blank(row.country_subdivision) ? null : row.country_subdivision!.trim();
      let country = v44Blank(row.country_code) ? null : row.country_code!.trim().toUpperCase();
      const billing = v44Blank(row.billing_address) ? null : row.billing_address!.trim();
      if (billing) {
        if (!line1) {
          const split = v44SplitAddress(billing);
          line1 = split.line1 || null;
          line2 = line2 ?? split.line2;
          subdivision = subdivision ?? v44EmirateInText(billing);
          if (/united arab emirates|\buae\b/i.test(billing) || v44EmirateInText(billing)) country = country ?? "AE";
        } else if (billing !== [line1, line2].filter(Boolean).join("\n")) {
          record("customer", row.id, "billing_address", [line1, line2, row.city].filter(Boolean).join(", "), billing, "structured address already present; free-text billing address dropped");
        }
      }
      const emirate = v44Emirate(subdivision);
      if (emirate) {
        subdivision = emirate;
        country = country ?? "AE";
      }
      if (!country && trn && /^1\d{14}$/.test(trn)) country = "AE";
      update.run(trn, line1, line2, row.city, subdivision, country, row.id);
    }
  }
  dropColumn("customers", "tax_reference");
  dropColumn("customers", "billing_address");

  // --- Suppliers ----------------------------------------------------------
  addColumn("suppliers", "address_line_1", "TEXT");
  addColumn("suppliers", "address_line_2", "TEXT");
  addColumn("suppliers", "city", "TEXT");
  addColumn("suppliers", "country_subdivision", "TEXT");
  addColumn("suppliers", "postal_code", "TEXT");
  addColumn("suppliers", "legal_registration_type", "TEXT");
  addColumn("suppliers", "legal_registration_authority", "TEXT");

  const supplierCols = columns("suppliers");
  if (supplierCols.includes("tax_reference") || supplierCols.includes("address")) {
    const has = (column: string) => supplierCols.includes(column) ? column : `NULL AS ${column}`;
    const rows = sqlite.prepare(`
      SELECT id, ${has("tax_reference")}, trn, ${has("address")}, ${has("registered_address")}, address_line_1, country_code FROM suppliers
    `).all() as {
      id: string; tax_reference: string | null; trn: string | null; address: string | null;
      registered_address: string | null; address_line_1: string | null; country_code: string | null;
    }[];
    const update = sqlite.prepare(`
      UPDATE suppliers SET trn = ?, address_line_1 = ?, address_line_2 = ?, city = ?, country_subdivision = ?, country_code = ? WHERE id = ?
    `);
    for (const row of rows) {
      const trn = mergeTrn("supplier", row.id, row.tax_reference, row.trn);
      const address = v44Blank(row.address) ? null : row.address!.trim();
      const registered = v44Blank(row.registered_address) ? null : row.registered_address!.trim();
      const text = address ?? registered;
      if (address && registered && address !== registered) {
        record("supplier", row.id, "registered_address", address, registered, "address and registered_address differed; kept address (the field shown on the form)");
      }
      let country = v44Blank(row.country_code) ? null : row.country_code!.trim().toUpperCase();
      let line1: string | null = v44Blank(row.address_line_1) ? null : row.address_line_1!.trim();
      let line2: string | null = null;
      let city: string | null = null;
      let subdivision: string | null = null;
      if (text && !line1) {
        subdivision = v44EmirateInText(text);
        if (subdivision || /united arab emirates|\buae\b/i.test(text)) country = country ?? "AE";
        // "Dubai, United Arab Emirates" carries only a city/emirate, not a street.
        const rest = text.replace(/,?\s*(united arab emirates|uae)\.?\s*$/i, "").trim();
        if (subdivision && rest.toLowerCase() === V44_EMIRATE_LABELS[subdivision].toLowerCase()) {
          city = V44_EMIRATE_LABELS[subdivision];
        } else if (rest) {
          const split = v44SplitAddress(rest);
          line1 = split.line1 || null;
          line2 = split.line2;
        }
      }
      if (!country && trn && /^1\d{14}$/.test(trn)) country = "AE";
      update.run(trn, line1, line2, city, subdivision, country, row.id);
    }
  }
  dropColumn("suppliers", "tax_reference");
  dropColumn("suppliers", "address");
  dropColumn("suppliers", "registered_address");

  // --- Business identity --------------------------------------------------
  const profileCols = columns("business_profile");
  const profile = sqlite.prepare(`SELECT * FROM business_profile WHERE id = 'default'`).get() as Record<string, string | null> | undefined;
  if (profile && profileCols.includes("tax_id")) {
    const profileTrn = v44NormaliseTrn(profile.tax_id);
    const tax = sqlite.prepare(`SELECT trn FROM business_tax_settings WHERE id = 'default'`).get() as { trn: string | null } | undefined;
    if (!tax) {
      sqlite.prepare(`INSERT INTO business_tax_settings (id, vat_registered, trn, created_at, updated_at) VALUES ('default', 0, ?, ?, ?)`).run(profileTrn, now, now);
    } else if (v44Blank(tax.trn) && profileTrn) {
      sqlite.prepare(`UPDATE business_tax_settings SET trn = ?, updated_at = ? WHERE id = 'default'`).run(profileTrn, now);
    } else if (profileTrn && v44NormaliseTrn(tax.trn) !== profileTrn) {
      record("business_profile", "default", "tax_id", tax.trn, profileTrn, "business_profile.tax_id differed from business_tax_settings.trn; kept the tax settings value");
    }
  }
  if (profile) {
    const emirate = v44Emirate(profile.state_or_emirate);
    if (emirate && emirate !== profile.state_or_emirate) {
      sqlite.prepare(`UPDATE business_profile SET state_or_emirate = ? WHERE id = 'default'`).run(emirate);
    }
  }
  dropColumn("business_profile", "tax_id");

  // --- E-invoice settings: only e-invoice-specific data remains ------------
  const einvoiceCols = columns("business_einvoice_settings");
  const einvoice = sqlite.prepare(`SELECT * FROM business_einvoice_settings WHERE id = 'default'`).get() as Record<string, string | null> | undefined;
  if (einvoice && profile && einvoiceCols.includes("legal_registration_identifier")
    && !v44Blank(einvoice.legal_registration_identifier) && v44Blank(profile.company_registration_number)) {
    sqlite.prepare(`UPDATE business_profile SET company_registration_number = ? WHERE id = 'default'`).run(einvoice.legal_registration_identifier);
  }
  for (const column of [
    "legal_name", "legal_registration_identifier", "address_line_1", "city", "country_subdivision",
    "country_code", "participant_identifier", "participant_identifier_scheme", "endpoint_identifier_scheme",
  ]) dropColumn("business_einvoice_settings", column);
  addColumn("business_einvoice_settings", "asp_credentials", "TEXT");
  addColumn("business_einvoice_settings", "legal_registration_type", "TEXT");
  addColumn("business_einvoice_settings", "legal_registration_authority", "TEXT");
  addColumn("business_einvoice_settings", "default_payment_means_code", "TEXT");
  addColumn("business_einvoice_settings", "default_payment_bank_account_id", "TEXT REFERENCES bank_accounts(id)");
  addColumn("business_einvoice_settings", "submission_mode", "TEXT NOT NULL DEFAULT 'manual' CHECK (submission_mode IN ('manual', 'auto_on_post'))");
}





// ---------------------------------------------------------------------------
// v45: UN/ECE unit codes, item unit as a reference, item type / HS code,
// exemption reason on tax codes, line units (E-invoicing plan, Phase 0.2/0.3).
// ---------------------------------------------------------------------------

/** UN/ECE Rec 20 code for the units the app seeds and common free-text spellings. */
const V45_UNECE: Record<string, string> = {
  pcs: "H87", pc: "H87", piece: "H87", pieces: "H87",
  ea: "C62", each: "C62", unit: "C62", units: "C62", nos: "C62", no: "C62",
  hrs: "HUR", hr: "HUR", hour: "HUR", hours: "HUR",
  days: "DAY", day: "DAY",
  kg: "KGM", kgs: "KGM", kilogram: "KGM", kilograms: "KGM",
  g: "GRM", gram: "GRM", grams: "GRM",
  m: "MTR", meter: "MTR", meters: "MTR", metre: "MTR", metres: "MTR",
  box: "XBX", boxes: "XBX",
  set: "SET", sets: "SET",
  ltr: "LTR", l: "LTR", liter: "LTR", liters: "LTR", litre: "LTR", litres: "LTR",
  ton: "TNE", tons: "TNE", tonne: "TNE", tonnes: "TNE",
  sqm: "MTK", m2: "MTK",
  month: "MON", months: "MON",
  pack: "XPK", packs: "XPK",
};

function migrateUnitsItemsTaxCodes(sqlite: Database.Database) {
  const columns = (table: string) => (sqlite.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[]).map((c) => c.name);
  const tableExists = (table: string) => Boolean(sqlite.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(table));
  const addColumn = (table: string, column: string, definition: string) => {
    if (tableExists(table) && !columns(table).includes(column)) sqlite.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition};`);
  };
  const dropColumn = (table: string, column: string) => {
    if (tableExists(table) && columns(table).includes(column)) sqlite.exec(`ALTER TABLE ${table} DROP COLUMN ${column};`);
  };
  const now = new Date().toISOString();

  // --- Units: UN/ECE code and one default unit for free-text lines ----------
  addColumn("units_of_measure", "unece_code", "TEXT");
  addColumn("units_of_measure", "is_default", "INTEGER NOT NULL DEFAULT 0");
  sqlite.exec(`CREATE UNIQUE INDEX IF NOT EXISTS units_of_measure_default_idx ON units_of_measure(is_default) WHERE is_default = 1;`);
  const setCode = sqlite.prepare("UPDATE units_of_measure SET unece_code = ? WHERE id = ? AND unece_code IS NULL");
  for (const unit of sqlite.prepare("SELECT id, code, name FROM units_of_measure").all() as { id: string; code: string; name: string }[]) {
    const code = V45_UNECE[unit.code.trim().toLowerCase()] ?? V45_UNECE[unit.name.trim().toLowerCase()];
    if (code) setCode.run(code, unit.id);
  }
  sqlite.prepare(`INSERT OR IGNORE INTO units_of_measure (id, code, name, unece_code, is_active, created_at, updated_at) VALUES ('uom_ea', 'ea', 'Each', 'C62', 1, ?, ?)`).run(now, now);
  if (!sqlite.prepare("SELECT 1 FROM units_of_measure WHERE is_default = 1").get()) {
    sqlite.exec(`UPDATE units_of_measure SET is_default = 1 WHERE id = (SELECT id FROM units_of_measure WHERE code = 'ea' ORDER BY created_at LIMIT 1);`);
  }

  // --- Items: unit reference instead of free text --------------------------
  addColumn("inventory_items", "unit_id", "TEXT REFERENCES units_of_measure(id)");
  addColumn("inventory_items", "item_type", "TEXT NOT NULL DEFAULT 'G' CHECK (item_type IN ('G', 'S', 'B'))");
  addColumn("inventory_items", "hs_code", "TEXT");
  if (columns("inventory_items").includes("unit_name")) {
    const units = sqlite.prepare("SELECT id, code, name FROM units_of_measure").all() as { id: string; code: string; name: string }[];
    const byKey = new Map<string, string>();
    for (const unit of units) {
      byKey.set(unit.code.trim().toLowerCase(), unit.id);
      if (!byKey.has(unit.name.trim().toLowerCase())) byKey.set(unit.name.trim().toLowerCase(), unit.id);
    }
    // Spellings of the same UN/ECE unit resolve to the unit that already carries that code.
    const byUnece = new Map((sqlite.prepare("SELECT id, unece_code FROM units_of_measure WHERE unece_code IS NOT NULL ORDER BY created_at").all() as { id: string; unece_code: string }[])
      .reverse().map((unit) => [unit.unece_code, unit.id]));
    const insertUnit = sqlite.prepare("INSERT INTO units_of_measure (id, code, name, unece_code, is_active, created_at, updated_at) VALUES (?, ?, ?, ?, 1, ?, ?)");
    const setUnit = sqlite.prepare("UPDATE inventory_items SET unit_id = ? WHERE id = ?");
    const items = sqlite.prepare("SELECT id, unit_name FROM inventory_items WHERE unit_id IS NULL").all() as { id: string; unit_name: string | null }[];
    for (const item of items) {
      const raw = (item.unit_name ?? "").trim() || "ea";
      const key = raw.toLowerCase();
      let unitId = byKey.get(key) ?? (V45_UNECE[key] ? byUnece.get(V45_UNECE[key]) : undefined);
      if (!unitId) {
        // Unknown spelling: a new unit without a UN/ECE code ("needs code" in Settings > Units).
        unitId = `uom_${key.replace(/[^a-z0-9]+/g, "_").slice(0, 24)}_${item.id.slice(0, 8)}`;
        insertUnit.run(unitId, key.slice(0, 30), raw.slice(0, 60), V45_UNECE[key] ?? null, now, now);
        byKey.set(key, unitId);
      }
      setUnit.run(unitId, item.id);
    }
  }
  sqlite.exec(`CREATE INDEX IF NOT EXISTS inventory_item_unit_idx ON inventory_items(unit_id);`);
  dropColumn("inventory_items", "unit_name");
  dropColumn("inventory_items", "unit_of_measure");

  // --- Document lines -------------------------------------------------------
  // The v27 unit_of_measure text columns were never read or written.
  for (const table of [
    "sales_invoice_lines", "sales_quote_lines", "sales_order_lines", "purchase_invoice_lines",
    "purchase_quote_lines", "purchase_order_lines", "delivery_note_lines", "goods_receipt_lines",
  ]) dropColumn(table, "unit_of_measure");
  addColumn("sales_invoice_lines", "unit_id", "TEXT REFERENCES units_of_measure(id)");
  addColumn("sales_credit_note_lines", "unit_id", "TEXT REFERENCES units_of_measure(id)");
  addColumn("sales_credit_note_lines", "item_id", "TEXT REFERENCES inventory_items(id)");
  sqlite.exec(`
    CREATE INDEX IF NOT EXISTS sales_credit_note_lines_item_idx ON sales_credit_note_lines(item_id);
    UPDATE sales_invoice_lines SET unit_id = COALESCE(
      (SELECT i.unit_id FROM inventory_items i WHERE i.id = sales_invoice_lines.item_id),
      (SELECT id FROM units_of_measure WHERE is_default = 1)
    ) WHERE unit_id IS NULL;
    UPDATE sales_credit_note_lines SET unit_id = (SELECT id FROM units_of_measure WHERE is_default = 1) WHERE unit_id IS NULL;
  `);

  // --- Tax codes ------------------------------------------------------------
  addColumn("tax_codes", "exemption_reason_code", "TEXT");
}

// ---------------------------------------------------------------------------
// v48: e-invoice document lifecycle (plan 4.5) and the background job queue (0.6).
// einvoice_documents holds no production data yet, so it is rebuilt to change
// its status CHECK. Statuses map: NotPrepared -> NotApplicable,
// ValidationFailed -> NeedsData.
// ---------------------------------------------------------------------------
// ---------------------------------------------------------------------------
// v53 (E-invoicing Phase 1): outbox bookkeeping, service accounting codes and
// database-level locks on submitted sales documents.
const EINVOICE_LOCKED_STATUSES = "('Submitting', 'Submitted', 'Accepted')";
const SOURCE_LOCKS = [
  {
    table: "sales_invoices", sourceType: "sales_invoice", key: "id",
    columns: "invoice_number, customer_id, invoice_date, tax_date, supply_emirate, due_date, reference, document_status, subtotal_minor, tax_minor, total_minor, currency_code, exchange_rate_to_base, base_subtotal_minor, base_tax_minor, base_total_minor, amounts_include_tax, payment_means_code, payment_bank_account_id, einvoice_transaction_flags_json, calculation_version, seller_legal_name, seller_trn, seller_address, customer_legal_name, customer_trn, customer_address",
  },
  {
    table: "sales_credit_notes", sourceType: "sales_credit_note", key: "id",
    columns: "credit_note_number, customer_id, source_invoice_id, date, tax_date, supply_emirate, reference, reason, document_status, subtotal_minor, tax_minor, total_minor, currency_code, exchange_rate_to_base, base_subtotal_minor, base_tax_minor, base_total_minor, amounts_include_tax, einvoice_reason_code, einvoice_transaction_flags_json, calculation_version, seller_legal_name, seller_trn, seller_address, customer_legal_name, customer_trn, customer_address",
  },
] as const;
const LINE_LOCKS = [
  { table: "sales_invoice_lines", sourceType: "sales_invoice", parent: "invoice_id" },
  { table: "sales_credit_note_lines", sourceType: "sales_credit_note", parent: "credit_note_id" },
] as const;
// Fields that reach the customer or the FTA. Ledger account and project stay
// editable (Find & Recode "internal" changes).
const LINE_FISCAL_COLUMNS = "description, quantity_micros, unit_price_minor, tax_code_id, item_id, unit_id, net_amount_minor, tax_amount_minor, gross_amount_minor, discount_type, discount_value, position";

export function migrateEInvoicePhase1(sqlite: Database.Database) {
  const columns = (table: string) => (sqlite.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[]).map((c) => c.name);
  const addColumn = (table: string, column: string, definition: string) => {
    if (!columns(table).includes(column)) sqlite.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition};`);
  };
  // Reporting deadline (MD 197/2026: 14 business days) and where a rejection happened.
  addColumn("einvoice_documents", "report_due_date", "TEXT");
  addColumn("einvoice_documents", "rejection_stage", "TEXT CHECK (rejection_stage IS NULL OR rejection_stage IN ('provider', 'exchange', 'reporting'))");
  // Which payload each attempt carried, and the idempotency key sent with it.
  addColumn("einvoice_submissions", "idempotency_key", "TEXT");
  addColumn("einvoice_submissions", "payload_hash", "TEXT");
  // Non-secret provider options (mock scenario now; endpoints and client ids later).
  addColumn("business_einvoice_settings", "asp_config_json", "TEXT");
  // BTAE-17 service accounting code (scheme SAC), required for services (ibr-185-ae, ibr-186-ae).
  addColumn("inventory_items", "service_accounting_code", "TEXT");

  sqlite.exec(`
    CREATE INDEX IF NOT EXISTS einvoice_document_report_due_idx ON einvoice_documents(report_due_date)
      WHERE status NOT IN ('NotApplicable', 'Accepted');

    -- What the mock provider has received: lets it answer a resent document
    -- (same idempotency key) with the original outcome, like a real ASP.
    CREATE TABLE IF NOT EXISTS einvoice_mock_transmissions (
      id TEXT PRIMARY KEY NOT NULL,
      idempotency_key TEXT NOT NULL,
      document_uuid TEXT NOT NULL,
      document_number TEXT NOT NULL,
      payload_hash TEXT NOT NULL,
      scenario TEXT NOT NULL,
      provider_document_id TEXT NOT NULL,
      status_checks INTEGER NOT NULL DEFAULT 0,
      received_at TEXT NOT NULL
    );
    CREATE UNIQUE INDEX IF NOT EXISTS einvoice_mock_transmission_key_idx ON einvoice_mock_transmissions(idempotency_key);
    CREATE INDEX IF NOT EXISTS einvoice_mock_transmission_document_idx ON einvoice_mock_transmissions(provider_document_id);

    -- The payload is also frozen while it is being sent.
    DROP TRIGGER IF EXISTS einvoice_document_submitted_immutable;
    CREATE TRIGGER einvoice_document_submitted_immutable
    BEFORE UPDATE OF uuid, xml_payload, payload_hash, canonical_json, source_type, source_id, document_type, specification_version
    ON einvoice_documents
    WHEN OLD.status IN ${EINVOICE_LOCKED_STATUSES}
    BEGIN SELECT RAISE(ABORT, 'A submitted e-invoice cannot be changed'); END;

    -- A production acceptance is final; only test environments may be reset.
    CREATE TRIGGER IF NOT EXISTS einvoice_document_production_accepted_final
    BEFORE UPDATE OF status, environment ON einvoice_documents
    WHEN OLD.status = 'Accepted' AND OLD.environment = 'production'
      AND (NEW.status <> 'Accepted' OR NEW.environment <> 'production')
    BEGIN SELECT RAISE(ABORT, 'An e-invoice accepted in production cannot be reset'); END;
  `);

  // Database backstop for assertSourceMutable(): a sales document whose
  // e-invoice is being sent, submitted or accepted cannot change its fiscal
  // content or be deleted, whatever code path tries.
  const lockedDocument = (sourceType: string, idExpression: string) =>
    `EXISTS (SELECT 1 FROM einvoice_documents d WHERE d.source_type = '${sourceType}' AND d.source_id = ${idExpression} AND d.status IN ${EINVOICE_LOCKED_STATUSES})`;
  const message = "This document has been submitted as an e-invoice and cannot be changed. Issue a credit note instead.";
  for (const lock of SOURCE_LOCKS) {
    sqlite.exec(`
      CREATE TRIGGER IF NOT EXISTS ${lock.table}_einvoice_locked_update
      BEFORE UPDATE OF ${lock.columns} ON ${lock.table}
      WHEN ${lockedDocument(lock.sourceType, `OLD.${lock.key}`)}
      BEGIN SELECT RAISE(ABORT, '${message}'); END;
      CREATE TRIGGER IF NOT EXISTS ${lock.table}_einvoice_locked_delete
      BEFORE DELETE ON ${lock.table}
      WHEN ${lockedDocument(lock.sourceType, `OLD.${lock.key}`)}
      BEGIN SELECT RAISE(ABORT, '${message}'); END;
    `);
  }
  for (const lock of LINE_LOCKS) {
    sqlite.exec(`
      CREATE TRIGGER IF NOT EXISTS ${lock.table}_einvoice_locked_insert
      BEFORE INSERT ON ${lock.table}
      WHEN ${lockedDocument(lock.sourceType, `NEW.${lock.parent}`)}
      BEGIN SELECT RAISE(ABORT, '${message}'); END;
      CREATE TRIGGER IF NOT EXISTS ${lock.table}_einvoice_locked_update
      BEFORE UPDATE OF ${LINE_FISCAL_COLUMNS}, ${lock.parent} ON ${lock.table}
      WHEN ${lockedDocument(lock.sourceType, `OLD.${lock.parent}`)}
      BEGIN SELECT RAISE(ABORT, '${message}'); END;
      CREATE TRIGGER IF NOT EXISTS ${lock.table}_einvoice_locked_delete
      BEFORE DELETE ON ${lock.table}
      WHEN ${lockedDocument(lock.sourceType, `OLD.${lock.parent}`)}
      BEGIN SELECT RAISE(ABORT, '${message}'); END;
    `);
  }
}

function migrateEInvoiceLifecycle(sqlite: Database.Database) {
  const columns = (sqlite.prepare("PRAGMA table_info(einvoice_documents)").all() as { name: string }[]).map((c) => c.name);
  if (!columns.includes("attempt_count")) {
    sqlite.exec(`
      CREATE TABLE einvoice_documents_v48 (
        id TEXT PRIMARY KEY NOT NULL,
        source_type TEXT NOT NULL CHECK (source_type IN ('sales_invoice', 'sales_credit_note')),
        source_id TEXT NOT NULL,
        document_type TEXT NOT NULL CHECK (document_type IN ('invoice', 'credit_note')),
        uuid TEXT NOT NULL,
        specification_version TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'NotApplicable'
          CHECK (status IN ('NotApplicable', 'NeedsData', 'Ready', 'Queued', 'Submitting', 'Submitted', 'Accepted', 'Rejected', 'Failed', 'Held')),
        not_applicable_reason TEXT,
        environment TEXT NOT NULL DEFAULT 'disabled' CHECK (environment IN ('disabled', 'mock', 'sandbox', 'production')),
        canonical_json TEXT,
        xml_payload TEXT,
        payload_hash TEXT,
        validation_json TEXT,
        provider_key TEXT,
        provider_environment TEXT,
        provider_document_id TEXT,
        exchange_status TEXT,
        reporting_status TEXT,
        attempt_count INTEGER NOT NULL DEFAULT 0 CHECK (attempt_count >= 0),
        next_attempt_at TEXT,
        lease_until TEXT,
        last_error TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        validated_at TEXT,
        submitted_at TEXT,
        accepted_at TEXT,
        rejected_at TEXT
      );
      INSERT INTO einvoice_documents_v48 (
        id, source_type, source_id, document_type, uuid, specification_version, status,
        canonical_json, xml_payload, payload_hash, validation_json, provider_key, provider_environment,
        exchange_status, reporting_status, last_error, created_at, updated_at, validated_at,
        submitted_at, accepted_at, rejected_at
      )
      SELECT id, source_type, source_id, document_type, uuid, specification_version,
        CASE status WHEN 'NotPrepared' THEN 'NotApplicable' WHEN 'ValidationFailed' THEN 'NeedsData' ELSE status END,
        canonical_json, xml_payload, payload_hash, validation_json, provider_key, provider_environment,
        exchange_status, reporting_status, last_error, created_at, updated_at, validated_at,
        submitted_at, accepted_at, rejected_at
      FROM einvoice_documents;
      DROP TABLE einvoice_documents;
      ALTER TABLE einvoice_documents_v48 RENAME TO einvoice_documents;
      CREATE UNIQUE INDEX einvoice_document_source_idx ON einvoice_documents(source_type, source_id);
      CREATE UNIQUE INDEX einvoice_document_uuid_idx ON einvoice_documents(uuid);
      CREATE INDEX einvoice_document_status_idx ON einvoice_documents(status, updated_at);
      CREATE INDEX einvoice_document_due_idx ON einvoice_documents(status, next_attempt_at) WHERE status IN ('Queued', 'Failed');
    `);
  }
  // A submitted or accepted e-invoice is immutable (plan principle 8); the service
  // guard (assertSourceMutable) and these triggers enforce it independently.
  sqlite.exec(`
    CREATE TRIGGER IF NOT EXISTS einvoice_document_submitted_immutable
    BEFORE UPDATE OF uuid, xml_payload, payload_hash, canonical_json, source_type, source_id, document_type, specification_version
    ON einvoice_documents
    WHEN OLD.status IN ('Submitted', 'Accepted')
    BEGIN SELECT RAISE(ABORT, 'A submitted e-invoice cannot be changed'); END;

    CREATE TRIGGER IF NOT EXISTS einvoice_document_submitted_undeletable
    BEFORE DELETE ON einvoice_documents
    WHEN OLD.status IN ('Submitting', 'Submitted', 'Accepted')
    BEGIN SELECT RAISE(ABORT, 'A submitted e-invoice cannot be deleted'); END;

    CREATE TRIGGER IF NOT EXISTS einvoice_submission_append_only
    BEFORE UPDATE OF document_id, attempt_number, provider_key, provider_environment, submitted_at ON einvoice_submissions
    BEGIN SELECT RAISE(ABORT, 'E-invoice submission attempts are append-only'); END;

    CREATE TRIGGER IF NOT EXISTS einvoice_submission_undeletable
    BEFORE DELETE ON einvoice_submissions
    BEGIN SELECT RAISE(ABORT, 'E-invoice submission attempts cannot be deleted'); END;
  `);

  // Per-business durable job queue picked up by the background runner
  // (src/core/jobs). Email and other slow work can move onto it later.
  sqlite.exec(`
    CREATE TABLE IF NOT EXISTS background_jobs (
      id TEXT PRIMARY KEY NOT NULL,
      kind TEXT NOT NULL,
      payload_json TEXT NOT NULL DEFAULT '{}',
      dedupe_key TEXT,
      status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'running', 'done', 'failed', 'dead')),
      run_at TEXT NOT NULL,
      lease_owner TEXT,
      lease_until TEXT,
      attempts INTEGER NOT NULL DEFAULT 0,
      max_attempts INTEGER NOT NULL DEFAULT 8,
      last_error TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      finished_at TEXT
    );
    CREATE UNIQUE INDEX IF NOT EXISTS background_job_dedupe_idx ON background_jobs(kind, dedupe_key) WHERE dedupe_key IS NOT NULL AND status IN ('pending', 'running', 'failed');
    CREATE INDEX IF NOT EXISTS background_job_due_idx ON background_jobs(status, run_at);
  `);
}

export function upgradeToPhase15(db: Database.Database) {
  db.exec(`
    ALTER TABLE business_accounting_settings ADD COLUMN sales_quote_prefix TEXT NOT NULL DEFAULT 'SQ-';
    ALTER TABLE business_accounting_settings ADD COLUMN sales_quote_next_number INTEGER NOT NULL DEFAULT 1;
    ALTER TABLE business_accounting_settings ADD COLUMN sales_quote_padding INTEGER NOT NULL DEFAULT 4;
    ALTER TABLE business_accounting_settings ADD COLUMN sales_order_prefix TEXT NOT NULL DEFAULT 'SO-';
    ALTER TABLE business_accounting_settings ADD COLUMN sales_order_next_number INTEGER NOT NULL DEFAULT 1;
    ALTER TABLE business_accounting_settings ADD COLUMN sales_order_padding INTEGER NOT NULL DEFAULT 4;
  `);

  // Add amountsIncludeTax to existing headers
  db.exec(`ALTER TABLE sales_invoices ADD COLUMN amounts_include_tax INTEGER NOT NULL DEFAULT 0;`);
  db.exec(`ALTER TABLE sales_invoices ADD COLUMN sales_order_id TEXT;`);
  db.exec(`ALTER TABLE sales_credit_notes ADD COLUMN amounts_include_tax INTEGER NOT NULL DEFAULT 0;`);
  db.exec(`ALTER TABLE purchase_orders ADD COLUMN amounts_include_tax INTEGER NOT NULL DEFAULT 0;`);
  db.exec(`ALTER TABLE purchase_invoices ADD COLUMN amounts_include_tax INTEGER NOT NULL DEFAULT 0;`);

  // Add discount fields to existing lines
  db.exec(`ALTER TABLE sales_invoice_lines ADD COLUMN discount_type TEXT NOT NULL DEFAULT 'none';`);
  db.exec(`ALTER TABLE sales_invoice_lines ADD COLUMN discount_value TEXT NOT NULL DEFAULT '0';`);
  
  db.exec(`ALTER TABLE sales_credit_note_lines ADD COLUMN discount_type TEXT NOT NULL DEFAULT 'none';`);
  db.exec(`ALTER TABLE sales_credit_note_lines ADD COLUMN discount_value TEXT NOT NULL DEFAULT '0';`);
  
  db.exec(`ALTER TABLE purchase_order_lines ADD COLUMN discount_type TEXT NOT NULL DEFAULT 'none';`);
  db.exec(`ALTER TABLE purchase_order_lines ADD COLUMN discount_value TEXT NOT NULL DEFAULT '0';`);
  
  db.exec(`ALTER TABLE purchase_invoice_lines ADD COLUMN discount_type TEXT NOT NULL DEFAULT 'none';`);
  db.exec(`ALTER TABLE purchase_invoice_lines ADD COLUMN discount_value TEXT NOT NULL DEFAULT '0';`);

  // Create Quotes
  db.exec(`
    CREATE TABLE IF NOT EXISTS sales_quotes (
      id TEXT PRIMARY KEY,
      quote_number TEXT NOT NULL,
      customer_id TEXT NOT NULL REFERENCES customers(id),
      project_id TEXT REFERENCES projects(id),
      quote_date TEXT NOT NULL,
      expiry_date TEXT NOT NULL,
      reference TEXT,
      document_status TEXT NOT NULL DEFAULT 'draft',
      amounts_include_tax INTEGER NOT NULL DEFAULT 0,
      subtotal_minor INTEGER NOT NULL,
      tax_minor INTEGER NOT NULL,
      total_minor INTEGER NOT NULL,
      currency_code TEXT NOT NULL DEFAULT 'AED' REFERENCES currencies(code),
      exchange_rate_to_base TEXT NOT NULL DEFAULT '1',
      exchange_rate_date TEXT NOT NULL,
      exchange_rate_source TEXT NOT NULL DEFAULT 'Base',
      base_subtotal_minor INTEGER NOT NULL,
      base_tax_minor INTEGER NOT NULL,
      base_total_minor INTEGER NOT NULL,
      created_by TEXT NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE UNIQUE INDEX IF NOT EXISTS sales_quote_number_idx ON sales_quotes(quote_number);
    CREATE INDEX IF NOT EXISTS sales_quote_customer_idx ON sales_quotes(customer_id);
    CREATE INDEX IF NOT EXISTS sales_quote_project_idx ON sales_quotes(project_id);

    CREATE TABLE IF NOT EXISTS sales_quote_lines (
      id TEXT PRIMARY KEY,
      quote_id TEXT NOT NULL REFERENCES sales_quotes(id) ON DELETE CASCADE,
      description TEXT NOT NULL,
      quantity_micros INTEGER NOT NULL,
      unit_price_minor INTEGER NOT NULL,
      discount_type TEXT NOT NULL DEFAULT 'none',
      discount_value TEXT NOT NULL DEFAULT '0',
      sales_account_id TEXT NOT NULL REFERENCES accounts(id),
      tax_code_id TEXT NOT NULL REFERENCES tax_codes(id),
      project_id TEXT REFERENCES projects(id),
      item_id TEXT REFERENCES inventory_items(id),
      net_amount_minor INTEGER NOT NULL,
      tax_amount_minor INTEGER NOT NULL,
      gross_amount_minor INTEGER NOT NULL,
      position INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS sales_quote_lines_quote_idx ON sales_quote_lines(quote_id);
  `);

  // Create Orders
  db.exec(`
    CREATE TABLE IF NOT EXISTS sales_orders (
      id TEXT PRIMARY KEY,
      order_number TEXT NOT NULL,
      customer_id TEXT NOT NULL REFERENCES customers(id),
      sales_quote_id TEXT REFERENCES sales_quotes(id),
      project_id TEXT REFERENCES projects(id),
      order_date TEXT NOT NULL,
      delivery_date TEXT NOT NULL,
      reference TEXT,
      document_status TEXT NOT NULL DEFAULT 'draft',
      amounts_include_tax INTEGER NOT NULL DEFAULT 0,
      subtotal_minor INTEGER NOT NULL,
      tax_minor INTEGER NOT NULL,
      total_minor INTEGER NOT NULL,
      currency_code TEXT NOT NULL DEFAULT 'AED' REFERENCES currencies(code),
      exchange_rate_to_base TEXT NOT NULL DEFAULT '1',
      exchange_rate_date TEXT NOT NULL,
      exchange_rate_source TEXT NOT NULL DEFAULT 'Base',
      base_subtotal_minor INTEGER NOT NULL,
      base_tax_minor INTEGER NOT NULL,
      base_total_minor INTEGER NOT NULL,
      created_by TEXT NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE UNIQUE INDEX IF NOT EXISTS sales_order_number_idx ON sales_orders(order_number);
    CREATE INDEX IF NOT EXISTS sales_order_customer_idx ON sales_orders(customer_id);
    CREATE INDEX IF NOT EXISTS sales_order_project_idx ON sales_orders(project_id);

    CREATE TABLE IF NOT EXISTS sales_order_lines (
      id TEXT PRIMARY KEY,
      order_id TEXT NOT NULL REFERENCES sales_orders(id) ON DELETE CASCADE,
      description TEXT NOT NULL,
      quantity_micros INTEGER NOT NULL,
      unit_price_minor INTEGER NOT NULL,
      discount_type TEXT NOT NULL DEFAULT 'none',
      discount_value TEXT NOT NULL DEFAULT '0',
      sales_account_id TEXT NOT NULL REFERENCES accounts(id),
      tax_code_id TEXT NOT NULL REFERENCES tax_codes(id),
      project_id TEXT REFERENCES projects(id),
      item_id TEXT REFERENCES inventory_items(id),
      net_amount_minor INTEGER NOT NULL,
      tax_amount_minor INTEGER NOT NULL,
      gross_amount_minor INTEGER NOT NULL,
      position INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS sales_order_lines_order_idx ON sales_order_lines(order_id);
  `);

  // Create Debit Notes
  db.exec(`
    CREATE TABLE IF NOT EXISTS debit_notes (
      id TEXT PRIMARY KEY,
      debit_note_number TEXT NOT NULL,
      supplier_id TEXT NOT NULL REFERENCES suppliers(id),
      purchase_invoice_id TEXT REFERENCES purchase_invoices(id),
      project_id TEXT REFERENCES projects(id),
      debit_note_date TEXT NOT NULL,
      tax_date TEXT NOT NULL,
      reference TEXT,
      document_status TEXT NOT NULL DEFAULT 'draft',
      amounts_include_tax INTEGER NOT NULL DEFAULT 0,
      subtotal_minor INTEGER NOT NULL,
      tax_minor INTEGER NOT NULL,
      total_minor INTEGER NOT NULL,
      currency_code TEXT NOT NULL DEFAULT 'AED' REFERENCES currencies(code),
      exchange_rate_to_base TEXT NOT NULL DEFAULT '1',
      exchange_rate_date TEXT NOT NULL,
      exchange_rate_source TEXT NOT NULL DEFAULT 'Base',
      base_subtotal_minor INTEGER NOT NULL,
      base_tax_minor INTEGER NOT NULL,
      base_total_minor INTEGER NOT NULL,
      created_by TEXT NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      posted_at TEXT,
      voided_at TEXT
    );
    CREATE UNIQUE INDEX IF NOT EXISTS debit_note_number_idx ON debit_notes(debit_note_number);
    CREATE INDEX IF NOT EXISTS debit_note_supplier_idx ON debit_notes(supplier_id);
    CREATE INDEX IF NOT EXISTS debit_note_project_idx ON debit_notes(project_id);

    CREATE TABLE IF NOT EXISTS debit_note_lines (
      id TEXT PRIMARY KEY,
      debit_note_id TEXT NOT NULL REFERENCES debit_notes(id) ON DELETE CASCADE,
      description TEXT NOT NULL,
      quantity_micros INTEGER NOT NULL,
      unit_price_minor INTEGER NOT NULL,
      discount_type TEXT NOT NULL DEFAULT 'none',
      discount_value TEXT NOT NULL DEFAULT '0',
      expense_account_id TEXT NOT NULL REFERENCES accounts(id),
      tax_code_id TEXT NOT NULL REFERENCES tax_codes(id),
      project_id TEXT REFERENCES projects(id),
      item_id TEXT REFERENCES inventory_items(id),
      net_amount_minor INTEGER NOT NULL,
      tax_amount_minor INTEGER NOT NULL,
      gross_amount_minor INTEGER NOT NULL,
      position INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS debit_note_lines_note_idx ON debit_note_lines(debit_note_id);

    CREATE TRIGGER IF NOT EXISTS posted_debit_note_currency_immutable
    BEFORE UPDATE OF currency_code, exchange_rate_to_base, exchange_rate_date, exchange_rate_source
    ON debit_notes WHEN OLD.document_status = 'posted' AND (
      NEW.currency_code <> OLD.currency_code OR NEW.exchange_rate_to_base <> OLD.exchange_rate_to_base
      OR NEW.exchange_rate_date <> OLD.exchange_rate_date OR NEW.exchange_rate_source <> OLD.exchange_rate_source)
    BEGIN SELECT RAISE(ABORT, 'Posted document currency and exchange rate are immutable'); END;
  `);
}

export function migrateBusinessDatabase(sqlite: Database.Database, label = "business database") {
  sqlite.pragma("journal_mode = WAL");
  sqlite.pragma("foreign_keys = ON");
  runMigrations(sqlite, {
    label,
    migrations: businessMigrations,
    legacyHistoryTable: "business_schema_migrations",
    baselineVersion: detectAndValidateBusinessBaseline,
  });
}

