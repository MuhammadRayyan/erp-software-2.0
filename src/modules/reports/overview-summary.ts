/**
 * The Overview's financial summary (balance sheet and profit and loss side by
 * side, as Manager's Summary): which accounts it lists, how they are grouped
 * (the chart's groups) and where each amount drills down to. Pure, so the
 * rules are unit-tested; `getOverviewSummary` in report-service.ts feeds it the
 * ledger figures.
 */
import { addMinor } from "@/modules/accounting/calculations/money";
import { arrangeByGroups, sectionOfAccount, type AccountSection } from "@/modules/accounting/chart-layout";
import { reportMembership, type ReportLayout } from "./report-groups";

export type SummaryAccountType = "asset" | "liability" | "equity" | "income" | "expense";

/** What an amount on the summary opens. */
export type SummaryLink =
  | { kind: "account"; accountId: string; scope: "balance" | "period" }
  | { kind: "receivables" }
  | { kind: "payables" }
  | { kind: "vat" }
  | { kind: "profit"; dateFrom?: string; dateTo: string }
  | { kind: "profit_loss" }
  | { kind: "balance_sheet" };

export type SummaryLine = { key: string; name: string; amountMinor: number; link: SummaryLink };
export type SummaryGroup = {
  key: string;
  label: string;
  totalMinor: number;
  lines: SummaryLine[];
  /** A line of its own (the profit to date): never under a sub-heading, and not counted as one of the section's groups. */
  standalone?: boolean;
};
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

export type SummaryRow = {
  key: string;
  name: string;
  type: SummaryAccountType;
  subtype: string;
  amountMinor: number;
  link: SummaryLink;
};


/**
 * The rows of one section of the chart (sectionOfAccount: cost of sales apart
 * from other expenses) under the chart's groups, in the chart's order. Rows
 * with no group, or one that is gone, are listed under "Other"; groups with
 * nothing to list are left out.
 */
export function buildSummarySection(key: string, label: string, section: AccountSection, rows: SummaryRow[], layout: ReportLayout): SummarySection {
  const ofSection = rows.filter((row) => sectionOfAccount(row) === section).map((row) => ({ ...row, id: row.key }));
  const groups: SummaryGroup[] = arrangeByGroups(ofSection, layout.groups, reportMembership(layout.membership), { includeEmpty: false })
    .map((group) => ({
      key: group.id ?? `other_${section}`,
      label: group.name,
      totalMinor: addMinor(group.rows.map((line) => line.amountMinor)),
      lines: group.rows.map(({ key: lineKey, name, amountMinor, link }) => ({ key: lineKey, name, amountMinor, link })),
    }));
  return { key, label, totalMinor: addMinor(groups.map((group) => group.totalMinor)), groups };
}

/**
 * A line closing a section on its own, after its groups (the profit to date at
 * the end of Equity).
 */
export function appendSummaryLine(section: SummarySection, line: SummaryLine): SummarySection {
  return {
    ...section,
    totalMinor: addMinor([section.totalMinor, line.amountMinor]),
    groups: [...section.groups, { key: line.key, label: line.name, totalMinor: line.amountMinor, lines: [line], standalone: true }],
  };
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
    case "profit":
      return `${base}/reports/profit-loss${query({ dateFrom: link.dateFrom, dateTo: link.dateTo })}`;
    case "profit_loss":
      return `${base}/reports/profit-loss${query({ dateFrom: period.from, dateTo: period.to })}`;
    case "balance_sheet":
      return `${base}/reports/balance-sheet${query({ throughDate: period.to })}`;
  }
}
