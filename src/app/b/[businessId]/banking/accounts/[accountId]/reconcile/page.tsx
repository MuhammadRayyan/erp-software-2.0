import { PageHeader } from "@/components/page-header";
import Link from "@/components/ui/link";
import { CheckCircle2 } from "lucide-react";
import { notFound } from "next/navigation";
import { Badge } from "@/components/ui/badge";
import { countLabel, formatDate, formatMoney, getBusinessTodayIso, minorToDecimalString } from "@/core/format";
import { requireModule } from "@/core/permissions/require-module";
import { journalSourceHref, journalSourceLabel } from "@/modules/accounting/journal-source";
import { getBankAccount } from "@/modules/banking/bank-account-service";
import { CompleteReconciliationButton, ReconciliationStartForm } from "@/modules/banking/reconciliation-controls";
import { getReconciliationSnapshot } from "@/modules/banking/reconciliation-service";
import { BackLink } from "@/components/back-link";
import { listUnmatchedMovements } from "@/modules/banking/matching-service";
import { ReconciliationWorkspace, type WorkspaceClearedLine } from "@/modules/banking/reconciliation-workspace";

export default async function ReconcilePage({ params, searchParams }: { params: Promise<{ businessId: string; accountId: string }>; searchParams: Promise<{ reconciliationId?: string }> }) {
  const { businessId, accountId } = await params; const query = await searchParams; const { user } = await requireModule(businessId, "banking"); const account = getBankAccount(businessId, user.id, accountId); if (!account || account.is_cash_account) notFound();
  const snapshot = query.reconciliationId ? getReconciliationSnapshot(businessId, user.id, query.reconciliationId, accountId) : null; if (query.reconciliationId && !snapshot) notFound();
  return <div className="page-container"><BackLink href={`/b/${businessId}/banking/accounts/${accountId}?section=reconciliation`}>{account.name}</BackLink><PageHeader title="Reconciliation" badges={snapshot && <Badge tone={snapshot.reconciliation.status === "completed" ? "success" : "warning"}>{snapshot.reconciliation.status === "completed" ? "Completed" : "Draft"}</Badge>} />
    {!snapshot ? <ReconciliationStartForm businessId={businessId} accountId={accountId} initial={{ statementDate: getBusinessTodayIso(), statementEndingBalance: minorToDecimalString(account.statement_balance_minor ?? account.book_balance_minor, account.currency_code) }} /> : <div className="space-y-6">
      <div className="grid gap-px overflow-hidden rounded-lg border border-border bg-border sm:grid-cols-2 lg:grid-cols-4"><div className="bg-surface-raised px-4 py-3"><p className="text-xs text-muted-foreground">Statement balance</p><p className="money mt-1 text-lg font-semibold">{formatMoney(snapshot.reconciliation.statement_ending_balance_minor, account.currency_code)}</p><p className="mt-1 text-xs text-muted-foreground">At {formatDate(snapshot.reconciliation.statement_date)}</p></div><div className="bg-surface-raised px-4 py-3"><p className="text-xs text-muted-foreground">Balance in your books</p><p className="money mt-1 text-lg font-semibold">{formatMoney(snapshot.bookBalanceMinor, account.currency_code)}</p></div><div className="bg-surface-raised px-4 py-3"><p className="text-xs text-muted-foreground">Not yet on the statement</p><p className="money mt-1 text-lg font-semibold">{formatMoney(snapshot.outstandingNetMinor, account.currency_code)}</p></div><div className={`px-4 py-3 ${snapshot.differenceMinor === 0 ? "bg-success/10" : "bg-warning/10"}`}><p className="text-xs text-muted-foreground">Difference</p><p className="money mt-1 text-lg font-semibold">{formatMoney(snapshot.differenceMinor, account.currency_code)}</p>{snapshot.ignored.length ? <p className="mt-1 text-xs text-muted-foreground"><a href="#ignored-lines" className="hover:underline">{countLabel(snapshot.ignored.length, "ignored line")}, <span className="money">{formatMoney(snapshot.ignoredNetMinor, account.currency_code)}</span></a></p> : null}</div></div>
      <div className="flex flex-wrap items-start justify-between gap-4 rounded-lg border border-border bg-surface px-4 py-3"><p className="font-medium">Cleared balance: <span className="money">{formatMoney(snapshot.clearedBookBalanceMinor, account.currency_code)}</span></p>{snapshot.reconciliation.status === "draft" ? <CompleteReconciliationButton businessId={businessId} accountId={accountId} reconciliationId={snapshot.reconciliation.id} disabled={snapshot.differenceMinor !== 0} /> : <div className="flex items-center gap-2 text-sm font-medium text-success"><CheckCircle2 className="size-4" /> Completed {snapshot.reconciliation.completed_at ? formatDate(snapshot.reconciliation.completed_at) : ""}</div>}</div>
      {snapshot.reconciliation.status === "draft" ? <ReconciliationWorkspace
        businessId={businessId}
        accountId={accountId}
        ledgerAccountId={account.ledger_account_id}
        currency={account.currency_code}
        statementLines={snapshot.unmatched.map((row) => ({ id: row.id, transactionDate: row.transaction_date, description: row.description, reference: row.reference, amountMinor: row.amount_minor }))}
        movements={listUnmatchedMovements(businessId, user.id, accountId, snapshot.reconciliation.statement_date)}
        cleared={groupClearedLines(snapshot.cleared)}
        ignored={snapshot.ignored.map((row) => ({ id: row.id, transactionDate: row.transaction_date, description: row.description, reference: row.reference, amountMinor: row.amount_minor }))}
      /> : <>
      <section><div className="mb-2 flex items-center justify-between gap-3"><h2 className="text-sm font-semibold">Matched</h2><span className="text-xs text-muted-foreground">{snapshot.cleared.length} statement lines</span></div>{snapshot.cleared.length ? <div className="data-panel"><table className="data-table min-w-table-xl"><thead><tr><th>Date</th><th>Description</th><th>Source</th><th>Journal</th><th className="text-right!">Amount</th></tr></thead><tbody>{snapshot.cleared.map((row) => <tr key={`${row.statement_line_id}-${row.journal_entry_id}`}><td>{formatDate(row.transaction_date)}</td><td>{row.description}</td><td>{journalSourceHref(businessId, row.matched_source_type, row.matched_source_id) ? <Link href={journalSourceHref(businessId, row.matched_source_type, row.matched_source_id)!} className="font-medium text-primary hover:underline">{journalSourceLabel(row.matched_source_type)}</Link> : journalSourceLabel(row.matched_source_type)}</td><td><Link href={`/b/${businessId}/accounting/journal/${row.journal_entry_id}`} className="tabular text-primary hover:underline">{row.entry_number}</Link></td><td className="money text-right">{formatMoney(row.amount_minor, account.currency_code)}</td></tr>)}</tbody></table></div> : <div className="rounded-md border border-border bg-surface px-4 py-5 text-sm text-muted-foreground">No matched statement lines up to this date.</div>}</section>
      <section><div className="mb-2 flex items-center justify-between gap-3"><h2 className="text-sm font-semibold">Unmatched statement lines</h2></div>{snapshot.unmatched.length ? <div className="data-panel"><table className="data-table min-w-table-lg"><thead><tr><th>Date</th><th>Description</th><th>Reference</th><th className="text-right!">Amount</th></tr></thead><tbody>{snapshot.unmatched.map((row) => <tr key={row.id}><td>{formatDate(row.transaction_date)}</td><td>{row.description}</td><td>{row.reference || "—"}</td><td className="money text-right">{formatMoney(row.amount_minor, account.currency_code)}</td></tr>)}</tbody></table></div> : <div className="rounded-md border border-border bg-surface px-4 py-5 text-sm text-muted-foreground">No unmatched statement lines up to this date.</div>}</section>
      {snapshot.ignored.length > 0 && <section id="ignored-lines"><h2 className="mb-2 text-sm font-semibold">Ignored lines</h2><div className="data-panel"><table className="data-table min-w-table-md"><thead><tr><th>Date</th><th>Description</th><th className="text-right!">Amount</th></tr></thead><tbody>{snapshot.ignored.map((row) => <tr key={row.id}><td>{formatDate(row.transaction_date)}</td><td>{row.description}</td><td className="money text-right">{formatMoney(row.amount_minor, account.currency_code)}</td></tr>)}</tbody></table></div></section>}
      </>}
      <section><div className="mb-2 flex items-center justify-between gap-3"><h2 className="text-sm font-semibold">Not yet on the statement</h2><span className="text-xs text-muted-foreground">{snapshot.outstanding.length} entries</span></div>{snapshot.outstanding.length ? <div className="data-panel"><table className="data-table min-w-table-xl"><thead><tr><th>Date</th><th>Entry</th><th>Source</th><th>Description</th><th className="text-right!">Amount</th></tr></thead><tbody>{snapshot.outstanding.map((row) => <tr key={row.journal_entry_id}><td>{formatDate(row.date)}</td><td><Link href={`/b/${businessId}/accounting/journal/${row.journal_entry_id}`} className="tabular text-primary hover:underline">{row.entry_number}</Link></td><td>{journalSourceLabel(row.source_type)}</td><td>{row.description}</td><td className="money text-right">{formatMoney(row.amount_minor, account.currency_code)}</td></tr>)}</tbody></table></div> : <div className="rounded-md border border-border bg-surface px-4 py-5 text-sm text-muted-foreground">Nothing outstanding up to this date.</div>}</section>
    </div>}
  </div>;
}


function groupClearedLines(rows: NonNullable<ReturnType<typeof getReconciliationSnapshot>>["cleared"]): WorkspaceClearedLine[] {
  const byLine = new Map<string, WorkspaceClearedLine>();
  for (const row of rows) {
    const line = byLine.get(row.statement_line_id) ?? {
      id: row.statement_line_id, transactionDate: row.transaction_date, description: row.description,
      reference: null, amountMinor: row.amount_minor, entries: [],
    };
    line.entries.push({ sourceType: row.matched_source_type, sourceId: row.matched_source_id, entryNumber: row.entry_number, journalEntryId: row.journal_entry_id });
    byLine.set(row.statement_line_id, line);
  }
  return [...byLine.values()];
}
