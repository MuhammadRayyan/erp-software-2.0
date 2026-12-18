/**
 * The Overview's financial summary (balance sheet and profit and loss side by
 * side, as Manager's Summary): which accounts it lists, how they are grouped,
 * and where each amount drills down to. Pure, so the rules are unit-tested;
 * `getOverviewSummary` in report-service.ts feeds it the ledger figures.
 */
import { addMinor } from "@/modules/accounting/calculations/money";

export type SummaryAccountType = "asset" | "liability" | "equity" | "income" | "expense";

/** What an amount on the summary opens. */
export type SummaryLink =
  | { kind: "account"; accountId: string; scope: "balance" | "period" }
  | { kind: "receivables" }
  | { kind: "payables" }
  | { kind: "vat" }
  | { kind: "retained_earnings" }
  | { kind: "profit_loss" }
  | { kind: "balance_sheet" };

export type SummaryLine = { key: string; name: string; amountMinor: number; link: SummaryLink };
export type SummaryGroup = { key: string; label: string; totalMinor: number; lines: SummaryLine[] };
export type SummarySection = { key: string; label: string; totalMinor: number; groups: SummaryGroup[] };

export type OverviewSummary = {
  from?: string;
  to?: string;
  /** The date the figures run to: `to`, or today when there is none. */
  asOf: string;
  assets: SummarySection;
  liabilities: SummarySection;
  equity: SummarySection;
  income: SummarySection;
  /** Present when the chart has a cost of sales account to show. */
  costOfSales: SummarySection | null;
  grossProfitMinor: number | null;
  expenses: SummarySection;
  netProfitMinor: number;
};

/**
 * Accounts every business uses from day one: bank and cash, the receivable,
 * payable and VAT control accounts, and the default sales, cost of sales and
 * purchases accounts. Other system accounts belong to a feature.
 */
export type SummaryAccountRole = "core" | "feature" | "user";

export type SummaryAccountVisibility = {
  role: SummaryAccountRole;
  isActive: boolean;
  /** The feature the account belongs to has been set up (e.g. an employee exists for payroll accounts). */
  featureInUse: boolean;
  /** Any posted journal line ever hit the account. */
  hasActivity: boolean;
  /** Amount shown on the summary (balance as at the date, or movement in the period). */
  amountMinor: number;
};

/**
 * Whether the summary lists an account. Like Manager, it lists accounts even at
 * zero so a fresh business shows its whole chart: every active account the user
 * made, the core system accounts, and a feature's system accounts once that
 * feature is in use. Anything with an amount is always listed, so totals always
 * add up; inactive accounts appear only then.
 */
export function isSummaryAccountVisible(account: SummaryAccountVisibility): boolean {
  if (account.amountMinor !== 0) return true;
  if (!account.isActive) return false;
  if (account.role === "feature") return account.featureInUse || account.hasActivity;
  return true;
}

/** Sub-headings inside each section, in display order. Bank and cash share one. */
const GROUPS: Record<SummaryAccountType, Array<{ key: string; label: string; subtypes: string[] }>> = {
  asset: [
    { key: "bank_cash", label: "Bank & cash", subtypes: ["bank", "cash"] },
    { key: "accounts_receivable", label: "Accounts receivable", subtypes: ["accounts_receivable"] },
    { key: "current_asset", label: "Current assets", subtypes: ["current_asset"] },
    { key: "fixed_asset", label: "Fixed assets", subtypes: ["fixed_asset"] },
  ],
  liability: [
    { key: "accounts_payable", label: "Accounts payable", subtypes: ["accounts_payable"] },
    { key: "tax_payable", label: "Tax payable", subtypes: ["tax_payable"] },
    { key: "current_liability", label: "Current liabilities", subtypes: ["current_liability"] },
  ],
  equity: [{ key: "equity", label: "Equity", subtypes: ["equity"] }],
  income: [
    { key: "sales", label: "Sales", subtypes: ["sales"] },
    { key: "other_income", label: "Other income", subtypes: ["other_income"] },
  ],
  expense: [
    { key: "cost_of_sales", label: "Cost of sales", subtypes: ["cost_of_sales"] },
    { key: "operating_expense", label: "Operating expenses", subtypes: ["operating_expense"] },
    { key: "other_expense", label: "Other expenses", subtypes: ["other_expense"] },
  ],
};

export type SummaryRow = {
  key: string;
  name: string;
  type: SummaryAccountType;
  subtype: string;
  amountMinor: number;
  link: SummaryLink;
};


/** Groups the rows of one account type into a section, accounts sorted by name. */
export function buildSummarySection(key: string, label: string, type: SummaryAccountType, rows: SummaryRow[]): SummarySection {
  const ofType = rows.filter((row) => row.type === type);
  const known = new Set(GROUPS[type].flatMap((group) => group.subtypes));
  // An account with a subtype outside the list (older data) still counts, under "Other".
  const definitions = [...GROUPS[type], { key: `other_${type}`, label: "Other", subtypes: [] as string[] }];
  const groups: SummaryGroup[] = [];
  for (const group of definitions) {
    const lines = ofType
      .filter((row) => (group.subtypes.length ? group.subtypes.includes(row.subtype) : !known.has(row.subtype)))
      .sort((a, b) => a.name.localeCompare(b.name));
    if (!lines.length) continue;
    groups.push({
      key: group.key,
      label: group.label,
      totalMinor: addMinor(lines.map((line) => line.amountMinor)),
      lines: lines.map(({ key: lineKey, name, amountMinor, link }) => ({ key: lineKey, name, amountMinor, link })),
    });
  }
  return { key, label, totalMinor: addMinor(groups.map((group) => group.totalMinor)), groups };
}

/** Where a summary amount opens, for the period the Overview shows. */
export function summaryLinkHref(businessId: string, link: SummaryLink, period: { from?: string; to?: string }) {
  // `to` is the date the figures run to (today when no period is set), so each report opens on the same numbers.
  const base = `/b/${businessId}`;
  const query = (params: Record<string, string | undefined>) => {
    const search = new URLSearchParams();
    for (const [name, value] of Object.entries(params)) if (value) search.set(name, value);
    const text = search.toString();
    return text ? `?${text}` : "";
  };
  switch (link.kind) {
    case "account":
      return `${base}/reports/general-ledger${query({
        accountId: link.accountId,
        dateFrom: link.scope === "period" ? period.from : undefined,
        dateTo: period.to,
      })}`;
    case "receivables":
      return `${base}/reports/accounts-receivable${query({ asOf: period.to })}`;
    case "payables":
      return `${base}/reports/accounts-payable${query({ asOf: period.to })}`;
    case "vat":
      return `${base}/tax/vat`;
    case "retained_earnings":
      return `${base}/reports/profit-loss${query({ dateTo: period.to })}`;
    case "profit_loss":
      return `${base}/reports/profit-loss${query({ dateFrom: period.from, dateTo: period.to })}`;
    case "balance_sheet":
      return `${base}/reports/balance-sheet${query({ throughDate: period.to })}`;
  }
}
