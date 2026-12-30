import type { PartySide } from "@/modules/settlement/credit-sources";

/**
 * SQL: what each customer owes, or what we owe each supplier, in the business's
 * own currency: `party_id`, `balance_minor`. Read from their lines on Accounts
 * receivable or payable, so it is what the ledger says, exchange gains and
 * losses included. `one`: only the party of the first parameter.
 */
export function partyBalancesSql(side: PartySide, one = false) {
  const [party, account, amount] = side === "customer"
    ? ["customer_id", "accounts_receivable_account_id", "jl.debit_minor - jl.credit_minor"]
    : ["supplier_id", "accounts_payable_account_id", "jl.credit_minor - jl.debit_minor"];
  return `
    SELECT jl.${party} AS party_id, SUM(${amount}) AS balance_minor
    FROM journal_lines jl INNER JOIN journal_entries je ON je.id = jl.journal_entry_id AND je.status = 'posted'
    WHERE jl.account_id = (SELECT ${account} FROM business_accounting_settings WHERE id = 'default') AND jl.${party} ${one ? "= ?" : "IS NOT NULL"}
    GROUP BY jl.${party}`;
}
