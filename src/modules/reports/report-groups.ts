/**
 * Financial reports laid out by the chart of accounts (v82): the lines of the
 * balance sheet and the profit and loss under the chart's groups, in the
 * chart's order. Groups are presentation only, so every total here is the sum
 * of the same lines the report queries return; grouping never changes them.
 * Pure (client-safe), so the rules are unit-tested.
 */
import { addMinor } from "@/modules/accounting/calculations/money";
import {
  arrangeByGroups,
  sectionOfAccount,
  type AccountSection,
  type ChartGroup,
  type ChartMembership,
} from "@/modules/accounting/chart-layout";

/** The chart's groups and each account's place in them (getChartLayout). */
export type ReportLayout = {
  groups: readonly ChartGroup[];
  membership: ReadonlyMap<string, ChartMembership>;
};

/**
 * Balance sheet lines that are not ledger accounts, and the seeded group they
 * sit at the end of: customer credit balances with current liabilities,
 * supplier advances with current assets. Under "Other" when that group is gone.
 */
const REPORT_LINE_GROUPS: Record<string, string> = {
  "reclass:customer-credits": "grp-current-liabilities",
  "reclass:supplier-advances": "grp-current-assets",
};

/** The layout's membership, plus the report-only lines (last in their group). */
export function reportMembership(membership: ReadonlyMap<string, ChartMembership>): Map<string, ChartMembership> {
  const result = new Map(membership);
  for (const [id, groupId] of Object.entries(REPORT_LINE_GROUPS)) {
    result.set(id, { groupId, sortOrder: Number.MAX_SAFE_INTEGER });
  }
  return result;
}

type ReportRow = { id: string; name: string; type: string; subtype: string; amountsMinor: number[] };

export type ReportGroup<R> = {
  /** The group's id; null for "Other". */
  id: string | null;
  name: string;
  section: AccountSection;
  rows: R[];
  /** One total per report column. */
  totalsMinor: number[];
};

const sumColumns = (amounts: readonly (readonly number[])[], columns: number) =>
  Array.from({ length: columns }, (_, idx) => addMinor(amounts.map((values) => values[idx] ?? 0)));

/** The rows of the given sections under their groups, in chart order; groups without rows are left out. */
export function groupReportRows<R extends ReportRow>(
  rows: readonly R[],
  layout: ReportLayout,
  sections: readonly AccountSection[],
  columns: number,
): ReportGroup<R>[] {
  const inSections = rows.filter((row) => sections.includes(sectionOfAccount(row)));
  return arrangeByGroups(inSections, layout.groups, reportMembership(layout.membership), { includeEmpty: false })
    .map((group) => ({ id: group.id, name: group.name, section: group.section, rows: group.rows, totalsMinor: sumColumns(group.rows.map((row) => row.amountsMinor), columns) }));
}

/** The sum of some groups, per column. */
export function sumGroups(groups: readonly ReportGroup<unknown>[], columns: number): number[] {
  return sumColumns(groups.map((group) => group.totalsMinor), columns);
}

/** Row id → the name of the group it is listed under (for exports). */
export function groupNameByRow(groups: readonly ReportGroup<{ id: string }>[]): Map<string, string> {
  return new Map(groups.flatMap((group) => group.rows.map((row) => [row.id, group.name] as const)));
}

/**
 * The profit and loss under the chart's groups: income, cost of sales and
 * expenses, with total income, gross profit and net profit per column.
 */
export function arrangeProfitAndLoss<R extends ReportRow>(rows: readonly R[], layout: ReportLayout, columns: number) {
  const income = groupReportRows(rows, layout, ["income"], columns);
  const costOfSales = groupReportRows(rows, layout, ["cost_of_sales"], columns);
  const expenses = groupReportRows(rows, layout, ["expense"], columns);
  const totalIncomeMinor = sumGroups(income, columns);
  const totalCostOfSalesMinor = sumGroups(costOfSales, columns);
  const totalExpensesMinor = sumGroups(expenses, columns);
  const grossProfitMinor = totalIncomeMinor.map((value, idx) => addMinor([value, -totalCostOfSalesMinor[idx]]));
  const netProfitMinor = grossProfitMinor.map((value, idx) => addMinor([value, -totalExpensesMinor[idx]]));
  return { income, costOfSales, expenses, totalIncomeMinor, totalCostOfSalesMinor, grossProfitMinor, totalExpensesMinor, netProfitMinor };
}

/**
 * The balance sheet under the chart's groups. Retained earnings is not an
 * account: it closes Equity on its own line, after the groups.
 */
export function arrangeBalanceSheet<R extends ReportRow>(
  rows: readonly R[],
  retainedEarningsMinor: readonly number[],
  layout: ReportLayout,
  columns: number,
) {
  const assets = groupReportRows(rows, layout, ["asset"], columns);
  const liabilities = groupReportRows(rows, layout, ["liability"], columns);
  const equity = groupReportRows(rows, layout, ["equity"], columns);
  const totalAssetsMinor = sumGroups(assets, columns);
  const totalLiabilitiesMinor = sumGroups(liabilities, columns);
  const equityAccountsMinor = sumGroups(equity, columns);
  const totalEquityMinor = equityAccountsMinor.map((value, idx) => addMinor([value, retainedEarningsMinor[idx] ?? 0]));
  const totalLiabilitiesAndEquityMinor = totalLiabilitiesMinor.map((value, idx) => addMinor([value, totalEquityMinor[idx]]));
  return { assets, liabilities, equity, totalAssetsMinor, totalLiabilitiesMinor, totalEquityMinor, totalLiabilitiesAndEquityMinor };
}
