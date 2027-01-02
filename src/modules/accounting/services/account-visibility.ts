import type Database from "better-sqlite3";
import type { SummaryAccountVisibility } from "@/modules/reports/overview-summary";

type AccountUse = Pick<SummaryAccountVisibility, "role" | "featureInUse" | "hasActivity">;

/**
 * What `isSummaryAccountVisible` has to know of an account: whether every
 * business uses it, or it belongs to a feature, and whether that one is in
 * use. The Overview and the chart of accounts leave out the same ones.
 */
export function accountUses(sqlite: Database.Database): (account: { id: string; subtype: string; is_system: number | boolean }) => AccountUse {
  const settings = (sqlite.prepare(`
    SELECT accounts_receivable_account_id AS ar, accounts_payable_account_id AS ap,
      vat_output_account_id AS vat_output, input_vat_account_id AS input_vat,
      default_sales_account_id AS sales, default_cost_of_sales_account_id AS cost_of_sales,
      default_purchase_expense_account_id AS purchases, default_bank_account_id AS bank,
      default_inventory_asset_account_id AS inventory, inventory_adjustment_account_id AS inventory_adjustment,
      pdc_receivable_account_id AS pdc_receivable, pdc_payable_account_id AS pdc_payable,
      realized_fx_gain_account_id AS fx_gain, realized_fx_loss_account_id AS fx_loss,
      unrealized_fx_account_id AS fx_unrealized,
      (SELECT other_currencies FROM business_currency_settings WHERE id = 'default') AS other_currencies,
      EXISTS (SELECT 1 FROM inventory_items) AS uses_items,
      EXISTS (SELECT 1 FROM post_dated_cheques) AS uses_cheques,
      EXISTS (SELECT 1 FROM employees) AS uses_payroll,
      EXISTS (SELECT 1 FROM currencies base WHERE base.is_base = 1 AND (
        EXISTS (SELECT 1 FROM bank_accounts WHERE currency_code <> base.code)
        OR EXISTS (SELECT 1 FROM customers WHERE default_currency_code <> base.code)
        OR EXISTS (SELECT 1 FROM suppliers WHERE default_currency_code <> base.code))) AS uses_currency
    FROM business_accounting_settings WHERE id = 'default'
  `).get() ?? {}) as Record<string, string | number | null>;
  const ids = (...names: string[]) => names.map((name) => settings[name]).filter((value): value is string => typeof value === "string" && value !== "");
  const core = new Set(ids("ar", "ap", "vat_output", "input_vat", "sales", "cost_of_sales", "purchases", "bank"));

  // Built-in accounts that belong to a feature, and whether that feature is set up.
  const featureInUse = new Map<string, boolean>();
  const tie = (accountIds: string[], inUse: boolean) => accountIds.forEach((id) => featureInUse.set(id, inUse));
  const chosen = sqlite.prepare(`
    SELECT 'items' AS feature, inventory_asset_account_id AS id FROM inventory_items
    UNION SELECT 'payroll', account_id FROM payslip_items
  `).all() as { feature: string; id: string }[];
  const chosenFor = (feature: string) => chosen.filter((row) => row.feature === feature).map((row) => row.id);
  tie([...ids("inventory", "inventory_adjustment"), ...chosenFor("items")], Boolean(settings.uses_items));
  tie(ids("pdc_receivable", "pdc_payable"), Boolean(settings.uses_cheques));
  // A business has other currencies in its list from the start: they are in use once a bank account, customer or supplier works in one.
  const otherCurrencies = Boolean(settings.other_currencies);
  const exchangeAccounts = new Set(ids("fx_gain", "fx_loss", "fx_unrealized"));
  tie([...exchangeAccounts], otherCurrencies && Boolean(settings.uses_currency));
  tie(["acct-payroll-payable-2200", ...chosenFor("payroll")], Boolean(settings.uses_payroll));

  const withActivity = new Set(sqlite.prepare(`
    SELECT DISTINCT jl.account_id FROM journal_lines jl
    INNER JOIN journal_entries je ON je.id = jl.journal_entry_id AND je.status = 'posted'
  `).pluck().all() as string[]);

  return ({ id, subtype, is_system }) => ({
    role: core.has(id) || subtype === "bank" || subtype === "cash" ? "core" : is_system ? "feature" : "user",
    featureInUse: featureInUse.get(id) ?? false,
    hasActivity: withActivity.has(id) && (otherCurrencies || !exchangeAccounts.has(id)),
  });
}
