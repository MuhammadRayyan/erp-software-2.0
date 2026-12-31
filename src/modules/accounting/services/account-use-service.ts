import type Database from "better-sqlite3";
import { GRATUITY_PROVISION_ACCOUNT_ID } from "@/modules/payroll/services/gratuity-accrual-service";
import { payrollHeldAccountIds } from "@/modules/payroll/services/payroll-control-accounts";

/**
 * Which accounts each kind of document can use: one answer for its form, its
 * save and Find & recode. An account whose balance must equal a list kept
 * elsewhere (open invoices, the bank register, stock, payroll, cheques) is
 * moved by the documents of that list only, or the two no longer agree.
 */

type Sqlite = Database.Database;

export type RecodableSourceType = "sales_invoice" | "purchase_invoice" | "bank_transaction" | "manual_journal";

type AccountControl = "receivable" | "payable" | "bank" | "inventory" | "gratuity" | "payroll" | "advances" | "cheques" | "vat";

/** Where to go instead. */
const CONTROL_HINTS: Record<AccountControl, string> = {
  receivable: "Use a sales invoice, credit note or receipt.",
  payable: "Use a purchase invoice, debit note or payment.",
  bank: "Use a bank transaction or a transfer.",
  inventory: "Use a stock adjustment.",
  gratuity: "Use the gratuity page in Payroll.",
  payroll: "Payroll keeps it: use Salary payments or Advances under HR & payroll.",
  advances: "Use Advances under HR & payroll.",
  cheques: "Register the cheque under Banking.",
  vat: "",
};

export type AccountForUse = { id: string; name: string; type: string; subtype: string; isActive: boolean; control: AccountControl | null; /** Stock adjustments and exchange losses: the app books them itself. */ byApp: boolean };

/** Every account, with the part of the app that keeps its balance (null: none does). */
export function accountsForUse(sqlite: Sqlite): Map<string, AccountForUse> {
  const payroll = payrollHeldAccountIds(sqlite);
  const rows = sqlite.prepare(`
    SELECT a.id, a.name, a.type, a.subtype, a.is_active AS isActive,
      CASE
        WHEN a.subtype = 'accounts_receivable' OR a.id = s.accounts_receivable_account_id THEN 'receivable'
        WHEN a.subtype = 'accounts_payable' OR a.id = s.accounts_payable_account_id THEN 'payable'
        WHEN a.subtype IN ('bank', 'cash') OR a.id IN (SELECT ledger_account_id FROM bank_accounts WHERE is_owner = 0) THEN 'bank'
        WHEN a.id = s.default_inventory_asset_account_id OR a.id IN (SELECT inventory_asset_account_id FROM inventory_items) THEN 'inventory'
        WHEN a.id IN (s.vat_output_account_id, s.input_vat_account_id) OR a.id IN (SELECT sales_tax_account_id FROM tax_codes WHERE sales_tax_account_id IS NOT NULL)
          OR a.id IN (SELECT purchase_tax_account_id FROM tax_codes WHERE purchase_tax_account_id IS NOT NULL) THEN 'vat'
        WHEN a.id = @gratuity THEN 'gratuity'
        WHEN a.id IN (SELECT value FROM json_each(@payroll)) THEN 'payroll'
        WHEN a.id = 'acct-employee-advances-1220' OR a.id IN (SELECT account_id FROM payslip_items WHERE kind = 'advance') THEN 'advances'
        WHEN a.id IN (COALESCE(s.pdc_receivable_account_id, 'acct-pdc-receivable-1120'), COALESCE(s.pdc_payable_account_id, 'acct-pdc-payable-2020')) THEN 'cheques'
      END AS control,
      a.id IN (s.inventory_adjustment_account_id, s.realized_fx_loss_account_id, s.unrealized_fx_account_id) AND a.id IS NOT s.default_purchase_expense_account_id AS byApp
    FROM accounts a LEFT JOIN business_accounting_settings s ON s.id = 'default'
  `).all({ gratuity: GRATUITY_PROVISION_ACCOUNT_ID, payroll: JSON.stringify([...payroll]) }) as (Omit<AccountForUse, "isActive" | "byApp"> & { isActive: number; byApp: number | null })[];
  return new Map(rows.map((row) => [row.id, { ...row, isActive: Boolean(row.isActive), byApp: Boolean(row.byApp) }]));
}

const KINDS: Record<RecodableSourceType, { one: string; choose: string; fits: (account: AccountForUse) => boolean }> = {
  sales_invoice: { one: "a sales invoice", choose: "Choose an income account.", fits: (account) => account.type === "income" },
  // Costs, and what is bought to keep: a van, a laptop, a deposit.
  purchase_invoice: { one: "a purchase invoice", choose: "Choose a cost or an asset account.", fits: (account) => (account.type === "expense" && !account.byApp) || (account.type === "asset" && !account.control) },
  bank_transaction: {
    one: "a bank transaction", choose: "Choose another account.",
    fits: ({ control }) => control !== "bank" && control !== "receivable" && control !== "payable" && control !== "payroll",
  },
  // Employee advances and cheques stay open until their part of the app is used; VAT is cleared here at the end of its period.
  manual_journal: { one: "a journal entry", choose: "Choose another account.", fits: ({ control }) => !control || control === "vat" || control === "advances" || control === "cheques" },
};

/** Whether documents of this kind can post a line to the account; an inactive one only where it already is. */
export const accountFits = (kind: RecodableSourceType, account: AccountForUse) => KINDS[kind].fits(account);

/** Why documents of this kind can't use the account and what to do instead, or null. */
export function accountRefusal(kind: RecodableSourceType, account: AccountForUse): string | null {
  const { one, choose, fits } = KINDS[kind];
  if (fits(account)) return null;
  const instead = account.control === "bank" && kind === "bank_transaction" ? "Use a transfer."
    : account.control && (kind === "manual_journal" || kind === "bank_transaction") ? CONTROL_HINTS[account.control] : choose;
  return `${account.name} can't be used ${kind === "manual_journal" ? "in" : "on"} ${one}. ${instead}`;
}

/** Shown beside an account that is listed, but can't be chosen. */
export const accountHint = (account: AccountForUse) => (account.control ? CONTROL_HINTS[account.control] : "");

/** The accounts a saved line of a purchase invoice or debit note can post to, by id: also inactive ones and the app's own costs, where a document has them already. */
export const purchaseLineAccounts = (sqlite: Sqlite) => new Map([...accountsForUse(sqlite)].filter(([, account]) => account.type === "expense" || accountFits("purchase_invoice", account)));
