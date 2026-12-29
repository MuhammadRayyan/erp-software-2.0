import type Database from "better-sqlite3";
import { getBusinessDb } from "@/core/db/business";
import { assertMutationPermission } from "@/core/permissions/mutation-permissions";
import { detachDocumentAttachmentsInTransaction, removeStoredFiles } from "@/modules/attachments/document-attachment-service";
import { recordActivity } from "@/modules/activity-log/activity-log-service";
import { runBatch, type BatchActionResult } from "./batch";
import { DELETABLE_RECORDS, type DeletableKind } from "./deletable-records";

const TABLES: Record<DeletableKind, string> = { customer: "customers", supplier: "suppliers", inventory_item: "inventory_items", bank_account: "bank_accounts", employee: "employees" };

/** What a table's rows are called in "is used by …". One without a name here still blocks, as "other records". */
export const USED_BY: Record<string, string> = {
  projects: "projects", project_customers: "projects",
  sales_quotes: "sales quotes", sales_quote_lines: "sales quotes", sales_orders: "sales orders", sales_order_lines: "sales orders",
  sales_proformas: "pro formas", sales_proforma_lines: "pro formas", purchase_proformas: "pro formas", purchase_proforma_lines: "pro formas",
  sales_invoices: "sales invoices", sales_invoice_lines: "sales invoices", sales_credit_notes: "credit notes", sales_credit_note_lines: "credit notes",
  receipts: "receipts", supplier_payments: "payments", customer_refunds: "refunds", supplier_refunds: "refunds", post_dated_cheques: "cheques",
  purchase_quotes: "purchase quotes", purchase_quote_lines: "purchase quotes", purchase_orders: "purchase orders", purchase_order_lines: "purchase orders",
  purchase_invoices: "purchase invoices", purchase_invoice_lines: "purchase invoices", debit_notes: "debit notes", debit_note_lines: "debit notes",
  delivery_notes: "delivery notes", delivery_note_lines: "delivery notes", goods_receipts: "goods receipts", goods_receipt_lines: "goods receipts",
  inbound_einvoice_documents: "received e-invoices", inbound_einvoice_lines: "received e-invoices", supplier_item_mappings: "received e-invoices",
  stock_adjustments: "stock adjustments", inventory_movements: "stock movements",
  bank_transactions: "money in or out", bank_transfers: "transfers", bank_statement_imports: "bank statements", bank_statement_lines: "bank statements",
  bank_reconciliations: "reconciliations", bank_rules: "bank rules", business_einvoice_settings: "the e-invoicing settings",
  payslip_items: "payslip items", payslip_lines: "payslips", payslips: "payslips", employee_advances: "advances", employee_advance_repayments: "advances", salary_payments: "salary payments",
  gratuity_accrual_lines: "gratuity accruals", manual_journal_lines: "journal entries", tax_codes: "tax codes",
  journal_lines: "journal entries",
};
/** Said only when nothing else is: every document that posts has them too. */
const BEHIND_DOCUMENTS = new Set(["journal entries", "stock movements"]);

/** The columns that refer to `table`. Asked of the database, so a table added later is never forgotten. */
function referencesTo(sqlite: Database.Database, table: string) {
  return sqlite.prepare(`
    SELECT m.name AS tableName, f."from" AS columnName, f.on_delete AS onDelete
    FROM sqlite_master m, pragma_foreign_key_list(m.name) f
    WHERE m.type = 'table' AND f."table" = ?
  `).all(table) as { tableName: string; columnName: string; onDelete: string }[];
}

type Reference = { label: string; find: Database.Statement };
const finders = (sqlite: Database.Database, references: { tableName: string; columnName: string }[]): Reference[] =>
  references.map(({ tableName, columnName }) => ({
    label: USED_BY[tableName] ?? "other records",
    find: sqlite.prepare(`SELECT 1 FROM "${tableName}" WHERE "${columnName}" = ? LIMIT 1`),
  }));
const usersOf = (references: Reference[], id: string) => new Set(references.filter(({ find }) => find.get(id)).map(({ label }) => label));

function assertUnused(name: string, users: Set<string>) {
  if (!users.size) return;
  const documents = [...users].filter((label) => !BEHIND_DOCUMENTS.has(label));
  const list = documents.length ? documents : [...users];
  const shown = list.length > 3 ? [...list.slice(0, 2), "more"] : list;
  const words = shown.length > 1 ? `${shown.slice(0, -1).join(", ")} and ${shown.at(-1)}` : shown[0];
  throw new Error(`${name} is used by ${words}, so it can't be deleted. Make it inactive instead.`);
}

/** Whether anything stands on a bank or cash account or its ledger account; the settings that point at it don't count. */
export function isMoneyAccountUsed(sqlite: Database.Database, accountId: string, ledgerId: string) {
  const users = (table: string, id: string) => usersOf(finders(sqlite, referencesTo(sqlite, table).filter(({ tableName }) => tableName !== "bank_accounts" && tableName !== "business_accounting_settings")), id);
  return users("bank_accounts", accountId).size > 0 || users("accounts", ledgerId).size > 0;
}

/**
 * Deletes the records nothing refers to; one in use stays and says by what,
 * void and draft documents included. Its custom field values go with it, and
 * for a bank or cash account the ledger account made for it.
 */
export function deleteUnusedRecords(businessId: string, userId: string, kind: DeletableKind, ids: readonly string[]): BatchActionResult {
  assertMutationPermission(businessId, userId, DELETABLE_RECORDS[kind].module, "delete");
  const { sqlite, paths } = getBusinessDb(businessId, userId);
  const table = TABLES[kind];
  const { noun } = DELETABLE_RECORDS[kind];
  const row = sqlite.prepare(`SELECT * FROM ${table} WHERE id = ?`);
  // What only describes the record (a supplier's e-invoice identities) goes with it. A bank rule is somebody's work.
  const users = finders(sqlite, referencesTo(sqlite, table).filter(({ tableName, onDelete }) => onDelete !== "CASCADE" || tableName === "bank_rules"));
  // Receipts, payments and journal entries name a bank account by its ledger account.
  const ledgerUsers = kind === "bank_account"
    ? finders(sqlite, referencesTo(sqlite, "accounts").filter(({ tableName }) => tableName !== "bank_accounts" && tableName !== "business_accounting_settings"))
    : [];
  const inSettings = finders(sqlite, kind === "bank_account" ? referencesTo(sqlite, "accounts").filter(({ tableName }) => tableName === "business_accounting_settings") : []);

  const files: string[] = [];
  const remove = sqlite.transaction((id: string) => {
    const record = row.get(id) as { name: string; ledger_account_id?: string } | undefined;
    if (!record) throw new Error(`This ${noun.one} was already deleted.`);
    const ledgerId = kind === "bank_account" ? record.ledger_account_id! : null;
    assertUnused(record.name, new Set([...usersOf(users, id), ...(ledgerId ? usersOf(ledgerUsers, ledgerId) : [])]));
    sqlite.prepare("DELETE FROM custom_field_values WHERE entity_id = ?").run(id);
    if (kind === "employee") files.push(...detachDocumentAttachmentsInTransaction(sqlite, "employee", id));
    sqlite.prepare(`DELETE FROM ${table} WHERE id = ?`).run(id);
    // The app made and named this ledger account; a built-in or chosen one stays for the next bank account.
    if (ledgerId && !usersOf(inSettings, ledgerId).size) sqlite.prepare("DELETE FROM accounts WHERE id = ? AND is_system = 0 AND name = ?").run(ledgerId, record.name);
    recordActivity(businessId, {
      userId, action: "deleted", entityType: kind, entityId: id, entityNumber: record.name,
      summary: `Deleted ${noun.one} "${record.name}"`, sqlite,
    });
  });
  const nameOf = (id: string) => (row.get(id) as { name: string } | undefined)?.name;
  const result = runBatch(ids, (id) => remove.immediate(id), nameOf);
  removeStoredFiles(paths.attachments, files);
  return result;
}
