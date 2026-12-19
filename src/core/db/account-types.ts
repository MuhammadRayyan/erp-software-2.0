// Plain constants shared with client components (account-manager.tsx renders the
// group picker), so unlike the rest of src/core/db this file is not server-only.
export const accountTypes = ["asset", "liability", "equity", "income", "expense"] as const;

export const accountSubtypes = [
  "cash",
  "bank",
  "accounts_receivable",
  "accounts_payable",
  "current_asset",
  "fixed_asset",
  "current_liability",
  "tax_payable",
  "equity",
  "sales",
  "other_income",
  "cost_of_sales",
  "operating_expense",
  "other_expense",
] as const;

/**
 * Sections of the chart of accounts, in chart order (v82). An account's
 * section is its type, except that expense accounts of subtype cost_of_sales
 * form their own section. Groups belong to one section.
 */
export const accountSections = ["asset", "liability", "equity", "income", "cost_of_sales", "expense"] as const;

/**
 * The groups every business starts with (v82), in order within their section.
 * `subtypes`: the accounts placed in the group by default. Ids are fixed so
 * accounts created on first use (payroll, gratuity, FX, opening balances)
 * land in the right group; they can still be renamed, or deleted when empty.
 */
export const seededAccountGroups = [
  { id: "grp-bank-cash", name: "Bank & cash", section: "asset", sortOrder: 10, subtypes: ["bank", "cash"] },
  { id: "grp-accounts-receivable", name: "Accounts receivable", section: "asset", sortOrder: 20, subtypes: ["accounts_receivable"] },
  { id: "grp-current-assets", name: "Current assets", section: "asset", sortOrder: 30, subtypes: ["current_asset"] },
  { id: "grp-fixed-assets", name: "Fixed assets", section: "asset", sortOrder: 40, subtypes: ["fixed_asset"] },
  { id: "grp-accounts-payable", name: "Accounts payable", section: "liability", sortOrder: 10, subtypes: ["accounts_payable"] },
  { id: "grp-tax-payable", name: "Tax payable", section: "liability", sortOrder: 20, subtypes: ["tax_payable"] },
  { id: "grp-current-liabilities", name: "Current liabilities", section: "liability", sortOrder: 30, subtypes: ["current_liability"] },
  { id: "grp-equity", name: "Equity", section: "equity", sortOrder: 10, subtypes: ["equity"] },
  { id: "grp-sales", name: "Sales", section: "income", sortOrder: 10, subtypes: ["sales"] },
  { id: "grp-other-income", name: "Other income", section: "income", sortOrder: 20, subtypes: ["other_income"] },
  { id: "grp-cost-of-sales", name: "Cost of sales", section: "cost_of_sales", sortOrder: 10, subtypes: ["cost_of_sales"] },
  { id: "grp-operating-expenses", name: "Operating expenses", section: "expense", sortOrder: 10, subtypes: ["operating_expense"] },
  { id: "grp-other-expenses", name: "Other expenses", section: "expense", sortOrder: 20, subtypes: ["other_expense"] },
] as const satisfies readonly {
  id: string;
  name: string;
  section: (typeof accountSections)[number];
  sortOrder: number;
  subtypes: readonly (typeof accountSubtypes)[number][];
}[];

/** Where an account of an unknown subtype goes, by type. */
export const fallbackGroupIdByType: Record<(typeof accountTypes)[number], string> = {
  asset: "grp-current-assets",
  liability: "grp-current-liabilities",
  equity: "grp-equity",
  income: "grp-sales",
  expense: "grp-operating-expenses",
};

/** The subtype an account of each type takes when its stored one is not valid for the type. */
export const defaultSubtypeByType: Record<(typeof accountTypes)[number], (typeof accountSubtypes)[number]> = {
  asset: "current_asset",
  liability: "current_liability",
  equity: "equity",
  income: "sales",
  expense: "operating_expense",
};

/** The subtypes each type allows. */
export const accountSubtypesByType: Record<
  (typeof accountTypes)[number],
  readonly (typeof accountSubtypes)[number][]
> = {
  asset: ["cash", "bank", "accounts_receivable", "current_asset", "fixed_asset"],
  liability: ["accounts_payable", "current_liability", "tax_payable"],
  equity: ["equity"],
  income: ["sales", "other_income"],
  expense: ["cost_of_sales", "operating_expense", "other_expense"],
};
