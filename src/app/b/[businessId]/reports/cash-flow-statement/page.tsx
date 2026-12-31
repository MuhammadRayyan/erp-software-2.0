import { openWithPeriod } from "@/modules/reports/report-start";
import { Fragment } from "react";
import { EmptyState } from "@/components/empty-state";
import { ReportDrilldownButton } from "@/components/reports/report-drilldown-button";
import Link from "@/components/ui/link";
import { formatMoney } from "@/core/format";
import { requireModule } from "@/core/permissions/require-module";
import { getCashFlowStatement, type CashFlowLine } from "@/modules/reports/cash-flow-statement-service";
import { countLaterEntries } from "@/modules/reports/later-entries";
import { PeriodReportShell } from "@/modules/reports/trade-report-page";

type Query = { dateFrom?: string; dateTo?: string };

export default async function CashFlowStatementPage({ params, searchParams }: { params: Promise<{ businessId: string }>; searchParams: Promise<Query> }) {
  const { businessId } = await params;
  const query = await searchParams;
  const { dateFrom, dateTo } = query;
  const { user, access } = await requireModule(businessId, "financials");
  openWithPeriod(access.business, user.id, "cash-flow-statement", query);
  const { currency } = access.business;
  const statement = getCashFlowStatement(businessId, user.id, { dateFrom, dateTo });
  const period = new URLSearchParams({ dateFrom: dateFrom ?? "", dateTo: dateTo ?? "" });
  const money = (minor: number) => formatMoney(minor, currency);
  const line = ({ key, name, amountMinor }: CashFlowLine, className = "") => (
    <tr key={key}>
      <td className={className}>{name}</td>
      <td className="money text-right"><ReportDrilldownButton businessId={businessId} currency={currency} label={money(amountMinor)} query={{ kind: "cash_flow", lineKey: key, dateFrom, dateTo }} title={name} /></td>
    </tr>
  );
  const total = (label: string, minor: number) => <tr className="bg-surface font-semibold"><td>{label}</td><td className="money text-right">{money(minor)}</td></tr>;
  return (
    <PeriodReportShell business={access.business} userId={user.id} report="cash-flow-statement" title="Cash flow statement" query={query} later={countLaterEntries(businessId, user.id, "cash", query)}>
      {statement.accounts.length || statement.sections.length || statement.otherLines.length ? (
        <>
          <div className="data-panel overflow-x-auto">
            <table className="data-table min-w-table-md">
              <thead><tr><th>Cash flow</th><th className="text-right!">Amount</th></tr></thead>
              <tbody>
                {total("Opening balance", statement.openingMinor)}
                {statement.sections.map((section) => (
                  <Fragment key={section.key}>
                    <tr><td colSpan={2} className="bg-surface-muted font-semibold">{section.title}</td></tr>
                    {section.lines.map((entry) => line(entry, "pl-6!"))}
                    <tr className="font-medium"><td>Net cash from {section.title.toLowerCase()}</td><td className="money text-right">{money(section.totalMinor)}</td></tr>
                  </Fragment>
                ))}
                {statement.otherLines.map((entry) => line(entry))}
                {total("Closing balance", statement.closingMinor)}
              </tbody>
            </table>
          </div>
          <div className="data-panel mt-4 overflow-x-auto">
            <table className="data-table min-w-table-md">
              <thead><tr><th>Bank and cash accounts</th><th className="text-right!">Opening balance</th><th className="text-right!">Closing balance</th></tr></thead>
              <tbody>
                {statement.accounts.map((account) => (
                  <tr key={account.id}>
                    <td><Link href={`/b/${businessId}/reports/general-ledger?accountId=${encodeURIComponent(account.id)}&${period}`} className="text-primary hover:underline">{account.name}</Link></td>
                    <td className="money text-right">{money(account.openingMinor)}</td>
                    <td className="money text-right">{money(account.closingMinor)}</td>
                  </tr>
                ))}
                <tr className="bg-surface font-semibold"><td>Total</td><td className="money text-right">{money(statement.openingMinor)}</td><td className="money text-right">{money(statement.closingMinor)}</td></tr>
              </tbody>
            </table>
          </div>
        </>
      ) : <EmptyState title="No bank or cash entries in this period" />}
    </PeriodReportShell>
  );
}
