import { ReportExportButtons } from "@/components/reports/report-export-buttons";
import { EmptyState } from "@/components/empty-state";
import { PageHeader } from "@/components/page-header";
import Link from "@/components/ui/link";
import { Badge } from "@/components/ui/badge";
import { formatDate, formatMoney } from "@/core/format";
import { requireModule } from "@/core/permissions/require-module";
import { getReconciliationSummary } from "@/modules/banking/banking-report-service";
import { BackLink } from "@/components/back-link";

export default async function ReconciliationSummaryPage({ params }: { params: Promise<{ businessId: string }> }) {
  const { businessId } = await params; const { user } = await requireModule(businessId, "reports"); await requireModule(businessId, "banking"); const rows = getReconciliationSummary(businessId, user.id);
  return <div className="page-container"><BackLink href={`/b/${businessId}/reports`}>Reports</BackLink><PageHeader title="Reconciliation summary"><ReportExportButtons businessId={businessId} report="reconciliation-summary" /></PageHeader>{rows.length ? <div className="data-panel"><table className="data-table min-w-table-xl"><thead><tr><th>Bank account</th><th>Last reconciled</th><th className="text-right!">Statement balance</th><th className="text-right!">Balance in your books</th><th className="text-right!">Difference</th><th className="text-right!">Unmatched</th><th>Status</th></tr></thead><tbody>{rows.map((row) => { const difference = row.statement_balance_minor === null ? null : row.statement_balance_minor - row.book_balance_minor; return <tr key={row.id}><td><Link href={`/b/${businessId}/banking/accounts/${row.id}?section=reconciliation`} className="font-medium text-primary hover:underline">{row.name}</Link></td><td>{row.last_reconciled_date ? formatDate(row.last_reconciled_date) : "Never"}</td><td className="money text-right">{row.statement_balance_minor === null ? "—" : formatMoney(row.statement_balance_minor, row.currency_code)}</td><td className="money text-right">{formatMoney(row.book_balance_minor, row.currency_code)}</td><td className="money text-right">{difference === null ? "—" : formatMoney(difference, row.currency_code)}</td><td className="tabular text-right">{row.outstanding_count}</td><td><Badge tone={row.last_reconciled_date ? "success" : "neutral"}>{row.last_reconciled_date ? "Reconciled" : "Not reconciled"}</Badge></td></tr>; })}</tbody></table></div> : <EmptyState title="No bank accounts" description="Create a bank account under Accounts before reconciling." />}</div>;
}
