import { PageHeader } from "@/components/page-header";
import Link from "@/components/ui/link";
import { notFound } from "next/navigation";
import type { ReactNode } from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { countLabel, formatDate, formatMoney, getBusinessTodayIso } from "@/core/format";
import { requireModule } from "@/core/permissions/require-module";
import { cn } from "@/lib/cn";
import { journalSourceHref, journalSourceLabel } from "@/modules/accounting/journal-source";
import { getBankAccount } from "@/modules/banking/bank-account-service";
import { EntryName, EntryType } from "@/modules/banking/entry-cells";
import { CompleteReconciliationButton, ReconciliationStartForm, StartAgainButton } from "@/modules/banking/reconciliation-controls";
import { UndoReconciliationButton } from "@/modules/banking/reconciliation-list";
import { canTick, getOpenReconciliationId, getReconciliationSnapshot, listReconciliations, type ReconciliationSnapshot } from "@/modules/banking/reconciliation-service";
import { hasStatementLines } from "@/modules/banking/statement-service";
import { EntryTick } from "@/modules/banking/entry-tick";
import { BackLink } from "@/components/back-link";
import { listUnmatchedMovements } from "@/modules/banking/matching-service";
import { ReconciliationWorkspace, type WorkspaceClearedLine } from "@/modules/banking/reconciliation-workspace";
import { BANK_SAID, NOT_ON_STATEMENT } from "@/modules/banking/words";

/** Rows of a list on this page; the account's own list has them all. */
const ROWS_SHOWN = 200;

export default async function ReconcilePage({ params, searchParams }: { params: Promise<{ businessId: string; accountId: string }>; searchParams: Promise<{ reconciliationId?: string; notYet?: string }> }) {
  const { businessId, accountId } = await params;
  const query = await searchParams;
  const { user } = await requireModule(businessId, "banking");
  const account = getBankAccount(businessId, user.id, accountId);
  if (!account || account.is_cash_account) notFound();
  const asked = typeof query.reconciliationId === "string" ? query.reconciliationId : "";
  const id = asked || getOpenReconciliationId(businessId, user.id, accountId);
  // What a person said about entries from before the first statement (`getReconciliationSnapshot`); kept in the address until it is completed.
  const notYet = typeof query.notYet === "string" ? query.notYet.split(",").filter(Boolean).slice(0, 200) : [];
  const snapshot = id ? getReconciliationSnapshot(businessId, user.id, id, accountId, notYet) : null;
  if (asked && !snapshot) notFound();
  const path = `/b/${businessId}/banking/accounts/${accountId}`;
  const back = <BackLink href={`${path}?section=reconciliation`}>{account.name}</BackLink>;

  if (!snapshot) {
    return (
      <div className="page-container">
        {back}
        <PageHeader title="Reconciliation" />
        <ReconciliationStartForm businessId={businessId} accountId={accountId} statementDate={getBusinessTodayIso()} />
      </div>
    );
  }

  const { reconciliation, previous, beforeFirst } = snapshot;
  const open = reconciliation.status === "draft";
  const others = listReconciliations(businessId, user.id, accountId);
  const canUndo = others.some((row) => row.id === reconciliation.id && row.can_undo);
  const money = (minor: number) => formatMoney(minor, account.currency_code);
  // A paper statement has no lines to match: its entries are ticked in the list below.
  const hasLines = hasStatementLines(businessId, user.id, accountId);
  const tickIds = new Set(open ? snapshot.outstanding.filter((entry) => canTick(snapshot, entry)).map((entry) => entry.journal_entry_id) : []);
  const tick = (ids: string[], ticked: boolean, label: string) => <EntryTick businessId={businessId} accountId={accountId} reconciliationId={reconciliation.id} ids={ids} ticked={ticked} label={label} />;
  const tickedIds = snapshot.ticked.map((entry) => entry.journal_entry_id);
  const sayNotYet = (id: string, said: string) => `${path}/reconcile?reconciliationId=${reconciliation.id}&notYet=${[...notYet.filter((other) => other !== id && other !== `-${id}`), said].join(",")}`;

  return (
    <div className="page-container">
      {back}
      <PageHeader title="Reconciliation" badges={<Badge tone={open ? "warning" : "success"}>{open ? "Open" : "Completed"}</Badge>}>
        {open && <StartAgainButton businessId={businessId} accountId={accountId} />}
        {canUndo && <UndoReconciliationButton businessId={businessId} accountId={accountId} reconciliationId={reconciliation.id} statementDate={reconciliation.statement_date} openDate={others.find((row) => row.status === "draft")?.statement_date} />}
      </PageHeader>
      <div className="space-y-6">
        <div className="grid grid-cols-2 gap-px overflow-hidden rounded-lg border border-border bg-border lg:grid-cols-4">
          <Figure label={BANK_SAID} amount={money(reconciliation.statement_ending_balance_minor)}>on {formatDate(reconciliation.statement_date)}</Figure>
          <Figure label="In your books" amount={money(snapshot.bookBalanceMinor)} />
          <Figure label={NOT_ON_STATEMENT} amount={money(snapshot.outstandingNetMinor)} />
          <Figure label="Difference" amount={money(snapshot.differenceMinor)} className={snapshot.differenceMinor === 0 ? "bg-success/10" : "bg-warning/10"}>
            {snapshot.ignored.length > 0 && <a href="#ignored-lines" className="hover:underline">{countLabel(snapshot.ignored.length, "ignored line")}, <span className="money">{money(snapshot.ignoredNetMinor)}</span></a>}
          </Figure>
        </div>

        <div className="flex flex-wrap items-start justify-between gap-4 rounded-lg border border-border bg-surface px-4 py-3">
          {previous
            ? <p className="text-sm">Reconciled to <Link href={`${path}/reconcile?reconciliationId=${previous.id}`} className="font-medium text-primary hover:underline">{formatDate(previous.statement_date)}</Link>: <span className="money font-medium">{money(previous.statement_ending_balance_minor)}</span></p>
            : <p className="text-sm">Before the first statement: <span className="money font-medium">{money(beforeFirst.amountMinor)}</span></p>}
          {open ? <CompleteReconciliationButton businessId={businessId} accountId={accountId} reconciliationId={reconciliation.id} notYet={notYet} disabled={snapshot.differenceMinor !== 0} />
            : <p className="text-sm text-muted-foreground">Completed {reconciliation.completed_at ? formatDate(reconciliation.completed_at) : ""}</p>}
          <BeforeFirstEntries businessId={businessId} beforeFirst={beforeFirst} money={money} notYetHref={open ? (id) => sayNotYet(id, id) : undefined} />
        </div>

        {open ? hasLines && <ReconciliationWorkspace
          businessId={businessId}
          accountId={accountId}
          ledgerAccountId={account.ledger_account_id}
          currency={account.currency_code}
          statementLines={snapshot.unmatched.map((row) => ({ id: row.id, transactionDate: row.transaction_date, description: row.description, reference: row.reference, amountMinor: row.amount_minor }))}
          movements={listUnmatchedMovements(businessId, user.id, accountId, reconciliation.statement_date).filter((movement) => !tickedIds.includes(movement.journalEntryId))}
          cleared={groupClearedLines(snapshot.cleared)}
          ignored={snapshot.ignored.map((row) => ({ id: row.id, transactionDate: row.transaction_date, description: row.description, reference: row.reference, amountMinor: row.amount_minor }))}
        /> : (hasLines || snapshot.cleared.length > 0) && <CompletedLines businessId={businessId} snapshot={snapshot} money={money} />}

        <EntrySection title={NOT_ON_STATEMENT} count={snapshot.outstanding.length} rows={snapshot.outstanding} businessId={businessId} money={money}
          empty="Everything up to this date is on the statement."
          tick={tickIds.size > 0 ? { all: tick([...tickIds], false, "Tick all"), one: (entry) => tickIds.has(entry.journal_entry_id) && tick([entry.journal_entry_id], false, `On the statement: ${entry.number ?? (entry.entry_number || journalSourceLabel(entry.source_type))}`) } : undefined}
          action={(entry) => (open && !previous && entry.doc_id && entry.is_before && !entry.matched_later ? <Button press asChild size="sm" variant="ghost"><Link scroll={false} replace href={sayNotYet(entry.doc_id, `-${entry.doc_id}`)}>At the bank before</Link></Button> : null)}
          last={snapshot.olderNetMinor ? { label: "Older entries", amountMinor: snapshot.olderNetMinor } : undefined} />
        {snapshot.ticked.length > 0 && <EntrySection title="On the statement" count={snapshot.ticked.length} rows={snapshot.ticked} businessId={businessId} money={money} empty=""
          tick={open ? { all: tick(tickedIds, true, "Take off all"), one: (entry) => tick([entry.journal_entry_id], true, `On the statement: ${entry.number ?? (entry.entry_number || journalSourceLabel(entry.source_type))}`) } : undefined} />}
      </div>
    </div>
  );
}

function Figure({ label, amount, className, children }: { label: string; amount: string; className?: string; children?: ReactNode }) {
  return (
    <div className="bg-surface-raised">
      <div className={cn("h-full px-4 py-3", className)}>
        <p className="text-xs text-muted-foreground">{label}</p>
        <p className="money mt-1 text-lg font-semibold">{amount}</p>
        {children && <p className="mt-1 text-xs text-muted-foreground">{children}</p>}
      </div>
    </div>
  );
}

/** What a first reconciliation begins with. A payment from before that the bank paid later can be taken out of it. */
function BeforeFirstEntries({ businessId, beforeFirst, money, notYetHref }: { businessId: string; beforeFirst: ReconciliationSnapshot["beforeFirst"]; money: (minor: number) => string; notYetHref?: (documentId: string) => string }) {
  if (!beforeFirst.entries.some((entry) => entry.source_type !== "opening_balance")) return null;
  return (
    <details className="min-w-0 basis-full">
      <summary className="cursor-pointer text-sm text-muted-foreground">{countLabel(beforeFirst.count, "entry", "entries")}</summary>
      <div className="mt-3">
        <EntryTable businessId={businessId} rows={beforeFirst.entries} money={money} action={notYetHref && ((entry) => (entry.source_type === "opening_balance" || !entry.doc_id ? null
          : <Button press asChild size="sm" variant="ghost"><Link scroll={false} replace href={notYetHref(entry.doc_id)}>{NOT_ON_STATEMENT}</Link></Button>))} />
        {beforeFirst.count > beforeFirst.entries.length && <p className="mt-2 text-xs text-muted-foreground">The newest {beforeFirst.entries.length} of {beforeFirst.count}</p>}
      </div>
    </details>
  );
}

type Entry = ReconciliationSnapshot["outstanding"][number];

type Tick = { all: ReactNode; one: (entry: Entry) => ReactNode };

function EntryTable({ businessId, rows, money, action, tick, last }: { businessId: string; rows: Entry[]; money: (minor: number) => string; action?: (entry: Entry) => ReactNode; tick?: Tick; last?: { label: string; amountMinor: number } }) {
  return (
    <div className="data-panel">
      <table className="data-table phone-rows min-w-table-lg">
        <thead><tr>{tick && <th className="w-10">{tick.all}</th>}<th>Date</th><th>Type</th><th>Name</th><th>Reference</th><th className="text-right!">Amount</th>{action && <th><span className="sr-only">Actions</span></th>}</tr></thead>
        <tbody>
          {rows.map((row) => (
            <tr key={row.journal_entry_id}>
              {tick && <td>{tick.one(row)}</td>}
              <td data-place="detail" className="whitespace-nowrap">{formatDate(row.date)}</td>
              <td><EntryType businessId={businessId} sourceType={row.source_type} sourceId={row.source_id} number={row.number} /></td>
              <td data-place="name" className="col-name">
                <EntryName href={journalSourceHref(businessId, row.source_type, row.source_id)} sourceType={row.source_type} name={row.name} description={row.description} note={row.booked_later ? "On the statement, in your books later" : undefined} />
              </td>
              <td className="max-w-40 truncate text-muted-foreground" title={row.reference ?? undefined}>{row.reference}</td>
              <td data-place="amount" className="money text-right">{money(row.amount_minor)}</td>
              {action && <td data-place="wide" className="col-actions text-right">{action(row)}</td>}
            </tr>
          ))}
          {last && <tr>{tick && <td />}<td /><td /><td data-place="name" className="col-name">{last.label}</td><td /><td data-place="amount" className="money text-right">{money(last.amountMinor)}</td>{action && <td />}</tr>}
        </tbody>
      </table>
    </div>
  );
}

function EntrySection({ title, count, rows, empty, last, ...table }: { title: string; count: number; rows: Entry[]; empty: string; businessId: string; money: (minor: number) => string; action?: (entry: Entry) => ReactNode; tick?: Tick; last?: { label: string; amountMinor: number } }) {
  return (
    <section>
      <SectionTitle title={title} count={countLabel(count, "entry", "entries")} />
      {count || last ? <EntryTable {...table} rows={rows.slice(-ROWS_SHOWN)} last={last} /> : <NothingHere>{empty}</NothingHere>}
      {count > ROWS_SHOWN && <p className="mt-2 text-xs text-muted-foreground">The newest {ROWS_SHOWN} of {count}</p>}
    </section>
  );
}

const SectionTitle = ({ title, count }: { title: string; count: string }) => (
  <div className="mb-2 flex items-center justify-between gap-3"><h2 className="text-sm font-semibold">{title}</h2><span className="text-xs text-muted-foreground">{count}</span></div>
);
const NothingHere = ({ children }: { children: ReactNode }) => <div className="rounded-md border border-border bg-surface px-4 py-5 text-sm text-muted-foreground">{children}</div>;

/** The bank lines of a completed reconciliation, as they stood then. */
function CompletedLines({ businessId, snapshot, money }: { businessId: string; snapshot: ReconciliationSnapshot; money: (minor: number) => string }) {
  const lines = groupClearedLines(snapshot.cleared);
  const plain = (rows: { id: string; transaction_date: string; description: string; amount_minor: number }[]) => (
    <div className="data-panel">
      <table className="data-table phone-rows min-w-table-md">
        <thead><tr><th>Date</th><th>Description</th><th className="text-right!">Amount</th></tr></thead>
        <tbody>{rows.map((row) => <tr key={row.id}><td data-place="detail" className="whitespace-nowrap">{formatDate(row.transaction_date)}</td><td data-place="name" className="col-name">{row.description}</td><td data-place="amount" className="money text-right">{money(row.amount_minor)}</td></tr>)}</tbody>
      </table>
    </div>
  );
  return (
    <>
      <section>
        <SectionTitle title="Matched" count={countLabel(lines.length, "bank line")} />
        {lines.length ? (
          <div className="data-panel">
            <table className="data-table phone-rows min-w-table-lg">
              <thead><tr><th>Date</th><th>Bank line</th><th>Matched with</th><th className="text-right!">Amount</th></tr></thead>
              <tbody>
                {lines.map((line) => (
                  <tr key={line.id}>
                    <td data-place="detail2" className="whitespace-nowrap">{formatDate(line.transactionDate)}</td>
                    <td data-place="name" className="col-name"><div className="line-clamp-2">{line.description}</div></td>
                    <td data-place="detail">{line.entries.map((entry) => <EntryType key={entry.journalEntryId} businessId={businessId} sourceType={entry.sourceType} sourceId={entry.sourceId} number={entry.number} />)}</td>
                    <td data-place="amount" className="money text-right">{money(line.amountMinor)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : <NothingHere>No bank lines were matched.</NothingHere>}
      </section>
      {snapshot.unmatched.length > 0 && <section><SectionTitle title="Bank lines left open" count={countLabel(snapshot.unmatched.length, "bank line")} />{plain(snapshot.unmatched)}</section>}
      {snapshot.ignored.length > 0 && <section id="ignored-lines"><SectionTitle title="Ignored lines" count={countLabel(snapshot.ignored.length, "bank line")} />{plain(snapshot.ignored)}</section>}
    </>
  );
}

function groupClearedLines(rows: ReconciliationSnapshot["cleared"]): WorkspaceClearedLine[] {
  const byLine = new Map<string, WorkspaceClearedLine>();
  for (const row of rows) {
    const line = byLine.get(row.statement_line_id) ?? {
      id: row.statement_line_id, transactionDate: row.transaction_date, description: row.description,
      reference: null, amountMinor: row.amount_minor, entries: [],
    };
    line.entries.push({ sourceType: row.matched_source_type, sourceId: row.matched_source_id, number: row.number, name: row.name, journalEntryId: row.journal_entry_id });
    byLine.set(row.statement_line_id, line);
  }
  return [...byLine.values()];
}
