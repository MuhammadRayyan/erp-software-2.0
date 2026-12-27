import type Database from "better-sqlite3";
import { accountStateForBusiness } from "./account-state";

/**
 * Document types a plan can cap, by their header table. No plan caps documents
 * today (trials have none since 2026-12-18, owner decision): the check stays as
 * groundwork. Every insert into one of these tables calls
 * `assertDocumentCapacity` right before it (tests/platform/saas-plans-and-trials.test.ts
 * checks the source).
 */
export const CAPPED_DOCUMENT_TABLES = {
  sales_quotes: "sales quotes",
  sales_orders: "sales orders",
  sales_invoices: "sales invoices",
  sales_credit_notes: "credit notes",
  receipts: "receipts",
  customer_refunds: "customer refunds",
  purchase_quotes: "purchase quotes",
  purchase_orders: "purchase orders",
  purchase_invoices: "purchase invoices",
  debit_notes: "debit notes",
  supplier_payments: "payments",
  supplier_refunds: "supplier refunds",
  delivery_notes: "delivery notes",
  goods_receipts: "goods receipts",
  stock_adjustments: "stock adjustments",
  bank_transactions: "bank transactions",
  bank_transfers: "bank transfers",
  post_dated_cheques: "cheques",
  sales_proformas: "pro forma invoices",
  purchase_proformas: "supplier pro formas",
  manual_journals: "journal entries",
  payslips: "payslips",
  employee_advances: "employee advances",
  salary_payments: "salary payments",
} as const;

export type CappedDocumentTable = keyof typeof CAPPED_DOCUMENT_TABLES;

export function isCappedDocumentTable(table: string): table is CappedDocumentTable {
  return Object.hasOwn(CAPPED_DOCUMENT_TABLES, table);
}

/**
 * Refuses a new document of this type when the business's plan caps it and
 * the cap is reached. Every row counts — drafts, posted, void, superseded
 * revisions — except drafts that were deleted (their rows are gone), so voiding
 * does not make room but deleting a draft does. Applies to everyone, the
 * platform admin included (change the plan to lift it). Call it inside the
 * insert's transaction, just before the insert.
 */
export function assertDocumentCapacity(businessId: string, sqlite: Database.Database, table: string) {
  if (!isCappedDocumentTable(table)) throw new Error(`Unknown document type for the plan cap: ${table}`);
  const cap = accountStateForBusiness(businessId).documentCap;
  if (cap === null) return;
  const { n } = sqlite.prepare(`SELECT COUNT(*) AS n FROM "${table}"`).get() as { n: number };
  if (n >= cap) {
    throw new Error(`DOCUMENT_LIMIT: This account includes up to ${cap} ${CAPPED_DOCUMENT_TABLES[table]}.`);
  }
}
