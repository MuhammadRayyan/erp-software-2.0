import { ReportExportButtons } from "@/components/reports/report-export-buttons";
import { EmptyState } from "@/components/empty-state";
import { PageHeader } from "@/components/page-header";
import Link from "@/components/ui/link";
import { formatDate, formatMoney } from "@/core/format";
import { requireModule } from "@/core/permissions/require-module";
import { getReconciliationSummary } from "@/modules/banking/banking-report-service";
import { BANK_LINES_TO_CHECK, BANK_SAID, NOT_ON_STATEMENT } from "@/modules/banking/words";
import { BackLink } from "@/components/back-link";

export default async function ReconciliationSummaryPage({ params }: { params: Promise<{ businessId: string }> }) {
  const { businessId } = await params;
  const { user } = await requireModule(businessId, "bank-reports");
  await requireModule(businessId, "banking");
  const rows = getReconciliationSummary(businessId, user.id);
  return (
    <div className="page-container">
      <BackLink href={`/b/${businessId}/reports`}>Reports</BackLink>
      <PageHeader title="Reconciliation summary"><ReportExportButtons businessId={businessId} report="reconciliation-summary" /></PageHeader>
      {rows.length ? (
        <div className="data-panel">
          <table className="data-table min-w-table-xl">
            <thead><tr><th>Bank account</th><th>Last reconciled</th><th className="text-right!">{BANK_SAID}</th><th className="text-right!">{NOT_ON_STATEMENT}</th><th className="text-right!">In your books</th><th className="text-right!">Difference</th><th className="text-right!">{BANK_LINES_TO_CHECK}</th></tr></thead>
            <tbody>
              {rows.map(({ last, ...row }) => {
                const amount = (minor?: number) => <td className="money text-right">{minor === undefined ? "—" : formatMoney(minor, row.currency_code)}</td>;
                return (
                  <tr key={row.id}>
                    <td><Link href={`/b/${businessId}/banking/accounts/${row.id}?section=reconciliation`} className="font-medium text-primary hover:underline">{row.name}</Link></td>
                    <td>{last ? formatDate(last.date) : "Never"}</td>
                    {amount(last?.statementMinor)}
                    {amount(last?.notOnStatementMinor)}
                    {amount(last?.bookMinor)}
                    {amount(last?.differenceMinor)}
                    <td className="tabular text-right">{row.lines_to_check}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      ) : <EmptyState title="No bank accounts" description="Create a bank account under Accounts before reconciling." />}
    </div>
  );
}
