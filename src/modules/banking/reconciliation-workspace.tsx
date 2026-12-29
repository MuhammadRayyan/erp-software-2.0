"use client";

import { saveAnswer } from "@/lib/action-result";
import { DetourLink } from "@/components/detour-link";
import { Badge } from "@/components/ui/badge";
import Link from "@/components/ui/link";
import { useMemo, useState, useTransition, type KeyboardEvent } from "react";
import { useRouter } from "next/navigation";
import { ArrowDownLeft, ArrowUpRight, Check, ExternalLink, Plus, RotateCcw, Search, X } from "lucide-react";
import { toast } from "@/lib/toast";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { CheckboxField } from "@/components/ui/checkbox-field";
import { Input } from "@/components/ui/input";
import { EmptyState } from "@/components/empty-state";
import { useActionPermission, useOpenable } from "@/components/permissions-provider";
import { cn } from "@/lib/cn";
import { countLabel, formatDate, formatMoney, minorToDecimalString } from "@/core/format";
import { journalSourceLabel } from "@/modules/accounting/journal-source";
import { ignoreStatementLineAction, matchStatementLineToManyAction, resetStatementLineAction } from "./actions";
import { EntryLink } from "./entry-link";
import { getSourceHref, type MatchCandidate, type MatchSourceRef } from "./matching-types";
import { recordStatementLineHref } from "./statement-line-links";
import { BANK_LINES_TO_CHECK } from "./words";

export type WorkspaceStatementLine = {
  id: string;
  transactionDate: string;
  description: string;
  reference: string | null;
  amountMinor: number;
};

export type WorkspaceClearedLine = WorkspaceStatementLine & {
  entries: { sourceType: string; sourceId: string; number: string | null; name: string | null; journalEntryId: string }[];
};

const movementKey = (movement: MatchSourceRef) => `${movement.sourceType}:${movement.sourceId}`;

function daysBetween(a: string, b: string) {
  return Math.abs(Date.parse(`${a}T00:00:00Z`) - Date.parse(`${b}T00:00:00Z`)) / 86_400_000;
}

function matches(query: string, ...values: (string | null | undefined)[]) {
  const needle = query.trim().toLowerCase();
  return !needle || values.some((value) => value?.toLowerCase().includes(needle));
}

/**
 * Two-pane matching: pick a statement line on the left, tick one or more book
 * entries on the right until the remaining difference is zero, then match.
 */
export function ReconciliationWorkspace({
  businessId,
  accountId,
  ledgerAccountId,
  currency,
  statementLines,
  movements,
  cleared,
  ignored,
}: {
  businessId: string;
  accountId: string;
  /** The account's ledger account, which receipts and payments name their bank by. */
  ledgerAccountId: string;
  currency: string;
  statementLines: WorkspaceStatementLine[];
  movements: MatchCandidate[];
  cleared: WorkspaceClearedLine[];
  /** Lines of the period set aside: the bank counts them, the books don't. */
  ignored: WorkspaceStatementLine[];
}) {
  const router = useRouter();
  const canEdit = useActionPermission("edit");
  const [pending, startTransition] = useTransition();
  const [selectedLineId, setSelectedLineId] = useState<string | null>(statementLines[0]?.id ?? null);
  const openable = useOpenable();
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [lineQuery, setLineQuery] = useState("");
  const [bookQuery, setBookQuery] = useState("");
  const [sameDirectionOnly, setSameDirectionOnly] = useState(true);

  const visibleLines = useMemo(
    () => statementLines.filter((line) => matches(lineQuery, line.description, line.reference, minorToDecimalString(Math.abs(line.amountMinor), currency))),
    [statementLines, lineQuery, currency],
  );
  const selectedLine = statementLines.find((line) => line.id === selectedLineId) ?? null;

  const rankedMovements = useMemo(() => {
    const filtered = movements.filter((movement) => {
      if (selectedLine && sameDirectionOnly && Math.sign(movement.amountMinor) !== Math.sign(selectedLine.amountMinor)) return false;
      return matches(bookQuery, movement.sourceNumber, movement.party, movement.description, movement.reference,
        minorToDecimalString(Math.abs(movement.amountMinor), currency));
    });
    if (!selectedLine) return filtered;
    const reference = selectedLine.reference?.trim().toLowerCase();
    // Exact amount first, then entries small enough to be part of a split
    // match, then reference match, then nearest date.
    const score = (movement: MatchCandidate) =>
      (movement.amountMinor === selectedLine.amountMinor ? 0 : 1) * 10_000
      + (Math.abs(movement.amountMinor) <= Math.abs(selectedLine.amountMinor) ? 0 : 1) * 1_000
      + (reference && movement.reference?.trim().toLowerCase() === reference ? 0 : 1) * 100
      + Math.min(daysBetween(movement.date, selectedLine.transactionDate), 99);
    return [...filtered].sort((a, b) => score(a) - score(b));
  }, [movements, selectedLine, sameDirectionOnly, bookQuery, currency]);

  const pickedMovements = movements.filter((movement) => picked.has(movementKey(movement)));
  const pickedTotal = pickedMovements.reduce((sum, movement) => sum + movement.amountMinor, 0);
  const remaining = selectedLine ? selectedLine.amountMinor - pickedTotal : 0;
  const canMatch = Boolean(selectedLine) && pickedMovements.length > 0 && remaining === 0;

  function selectLine(id: string) {
    setSelectedLineId(id);
    setPicked(new Set());
  }

  function togglePicked(movement: MatchCandidate) {
    setPicked((current) => {
      const next = new Set(current);
      const key = movementKey(movement);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  }

  function moveSelection(event: KeyboardEvent<HTMLDivElement>) {
    if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
    event.preventDefault();
    const index = visibleLines.findIndex((line) => line.id === selectedLineId);
    const next = visibleLines[Math.min(visibleLines.length - 1, Math.max(0, index + (event.key === "ArrowDown" ? 1 : -1)))];
    if (next) {
      selectLine(next.id);
      document.getElementById(`statement-line-${next.id}`)?.focus();
    }
  }

  function run(action: () => Promise<{ error?: string }>, success: string, advance = false, undo?: { lineId: string; done: string }) {
    startTransition(async () => {
      const result = await saveAnswer(action());
      if (result.error) {
        toast.error(result.error);
        return;
      }
      toast.success(success, undo && { action: { label: "Undo", onClick: () => run(() => resetStatementLineAction(businessId, accountId, undo.lineId), undo.done) } });
      if (advance && selectedLine) {
        const index = statementLines.findIndex((line) => line.id === selectedLine.id);
        const next = statementLines[index + 1] ?? statementLines[index - 1];
        setSelectedLineId(next && next.id !== selectedLine.id ? next.id : null);
      }
      setPicked(new Set());
      router.refresh();
    });
  }

  const match = () => {
    if (!selectedLine || !canMatch) return;
    const sources = pickedMovements.map(({ sourceType, sourceId }) => ({ sourceType, sourceId }));
    run(() => matchStatementLineToManyAction(businessId, accountId, selectedLine.id, sources),
      sources.length === 1 ? `Matched with ${pickedMovements[0].sourceNumber}` : `Matched with ${sources.length} entries`, true, { lineId: selectedLine.id, done: "Match undone" });
  };

  const money = (minor: number) => formatMoney(minor, currency);
  const amountTone = (minor: number) => (minor > 0 ? "text-success" : "text-foreground");
  const isMoneyIn = (selectedLine?.amountMinor ?? 0) > 0;
  const recordHref = selectedLine ? recordStatementLineHref(businessId, { ledgerAccountId, currency }, selectedLine) : "";

  return (
    <div className="space-y-6">
      <div className="grid gap-4 lg:grid-cols-2">
        {/* Statement pane */}
        <section aria-labelledby="statement-pane-title" className="flex lg:min-h-[420px] flex-col overflow-hidden rounded-lg border border-border bg-surface-raised">
          <header className="flex items-center justify-between gap-3 border-b border-border px-4 py-3">
            <div>
              <h2 id="statement-pane-title" className="text-sm font-semibold">Bank statement</h2>
              <p className="text-xs text-muted-foreground">{BANK_LINES_TO_CHECK}: {statementLines.length}</p>
            </div>
            <label className="relative w-44">
              <span className="sr-only">Search statement lines</span>
              <Search className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground" />
              <Input value={lineQuery} onChange={(event) => setLineQuery(event.target.value)} placeholder="Search" className="h-8 pl-8 text-xs" />
            </label>
          </header>
          {visibleLines.length === 0 ? (
            <div className="flex flex-1 items-center justify-center p-6">
              <NoLines searched={statementLines.length > 0} matched={cleared.length} ignored={ignored.length} />
            </div>
          ) : (
            <div role="listbox" aria-label={BANK_LINES_TO_CHECK} className="max-h-[60vh] flex-1 overflow-y-auto" onKeyDown={moveSelection}>
              {visibleLines.map((line) => {
                const selected = line.id === selectedLineId;
                return (
                  <div
                    key={line.id}
                    id={`statement-line-${line.id}`}
                    role="option"
                    aria-selected={selected}
                    tabIndex={selected ? 0 : -1}
                    onClick={() => selectLine(line.id)}
                    onKeyDown={(event) => { if (event.key === "Enter" || event.key === " ") { event.preventDefault(); selectLine(line.id); } }}
                    className={cn(
                      "flex cursor-pointer items-start gap-3 border-b border-l-[3px] border-b-border border-l-transparent px-4 py-2.5 outline-none last:border-b-0 hover:bg-surface-muted focus-visible:bg-surface-muted",
                      selected && "border-l-primary bg-accent hover:bg-accent focus-visible:bg-accent",
                    )}
                  >
                    {line.amountMinor > 0
                      ? <ArrowDownLeft className="mt-0.5 size-4 shrink-0 text-success" aria-label="Money in" />
                      : <ArrowUpRight className="mt-0.5 size-4 shrink-0 text-muted-foreground" aria-label="Money out" />}
                    <div className="min-w-0 flex-1">
                      <p className="truncate text-sm font-medium">{line.description}</p>
                      <p className="truncate text-xs text-muted-foreground">
                        {formatDate(line.transactionDate)}{line.reference ? ` · ${line.reference}` : ""}
                      </p>
                    </div>
                    <span className={cn("money shrink-0 text-sm font-semibold", amountTone(line.amountMinor))}>{money(line.amountMinor)}</span>
                  </div>
                );
              })}
            </div>
          )}
        </section>

        {/* Book pane */}
        <section aria-labelledby="book-pane-title" className="flex lg:min-h-[420px] flex-col overflow-hidden rounded-lg border border-border bg-surface-raised">
          <header className="flex flex-wrap items-center justify-between gap-3 border-b border-border px-4 py-3">
            <div>
              <h2 id="book-pane-title" className="text-sm font-semibold">Your books</h2>
              <p className="text-xs text-muted-foreground">
                {selectedLine ? "Tick what makes up the bank line." : "Choose a bank line."}
              </p>
            </div>
            <div className="flex items-center gap-3">
              <CheckboxField className="text-xs" checked={sameDirectionOnly} onCheckedChange={(value) => setSameDirectionOnly(value === true)} aria-label="Same direction only" label="Same direction" />
              <label className="relative w-40">
                <span className="sr-only">Search book entries</span>
                <Search className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground" />
                <Input value={bookQuery} onChange={(event) => setBookQuery(event.target.value)} placeholder="Search" className="h-8 pl-8 text-xs" />
              </label>
            </div>
          </header>
          {!selectedLine ? (
            <div className="flex flex-1 items-center justify-center p-6 text-sm text-muted-foreground">Choose a bank line first.</div>
          ) : (
            <>
              <div className="max-h-[52vh] flex-1 overflow-y-auto">
                {rankedMovements.length === 0 ? (
                  <p className="px-4 py-6 text-sm text-muted-foreground">
                    {bookQuery ? "Nothing in your books matches your search." : "Nothing left in your books."} Record it below.
                  </p>
                ) : rankedMovements.map((movement) => {
                  const key = movementKey(movement);
                  const checked = picked.has(key);
                  const exact = movement.amountMinor === selectedLine.amountMinor;
                  const href = openable(getSourceHref(businessId, movement.sourceType, movement.sourceId));
                  return (
                    <label
                      key={key}
                      className={cn(
                        "flex cursor-pointer items-start gap-3 border-b border-border px-4 py-2.5 last:border-b-0 hover:bg-surface-muted",
                        checked && "bg-accent hover:bg-accent",
                      )}
                    >
                      <Checkbox className="mt-0.5" checked={checked} disabled={!canEdit} onCheckedChange={() => togglePicked(movement)}
                        aria-label={`Select ${movement.sourceNumber}`} />
                      <div className="min-w-0 flex-1">
                        <p className="flex items-center gap-2 truncate text-sm font-medium">
                          {movement.sourceNumber}
                          {exact ? <Badge tone="success">Exact amount</Badge> : null}
                        </p>
                        <p className="truncate text-xs text-muted-foreground">
                          {journalSourceLabel(movement.sourceType)} · {formatDate(movement.date)}
                          {movement.party || movement.description ? ` · ${movement.party || movement.description}` : ""}{movement.reference ? ` · ${movement.reference}` : ""}
                        </p>
                      </div>
                      <span className={cn("money shrink-0 text-sm font-semibold", amountTone(movement.amountMinor))}>{money(movement.amountMinor)}</span>
                      {href ? (
                        <Link href={href} target="_blank" aria-label={`Open ${movement.sourceNumber} in a new tab`} className="mt-0.5 text-muted-foreground hover:text-foreground" onClick={(event) => event.stopPropagation()}>
                          <ExternalLink className="size-3.5" />
                        </Link>
                      ) : null}
                    </label>
                  );
                })}
              </div>
              <footer className="space-y-3 border-t border-border bg-surface px-4 py-3">
                <dl className="grid grid-cols-3 gap-2 text-xs">
                  <div><dt className="text-muted-foreground">Bank line</dt><dd className="money mt-0.5 text-sm font-semibold">{money(selectedLine.amountMinor)}</dd></div>
                  <div><dt className="text-muted-foreground">Selected ({pickedMovements.length})</dt><dd className="money mt-0.5 text-sm font-semibold">{money(pickedTotal)}</dd></div>
                  <div>
                    <dt className="text-muted-foreground">Remaining</dt>
                    <dd className={cn("money mt-0.5 text-sm font-semibold", remaining === 0 && pickedMovements.length ? "text-success" : "text-warning")} aria-live="polite">{money(remaining)}</dd>
                  </div>
                </dl>
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap gap-1.5">
                    {isMoneyIn ? (
                      <Button press permission="create" permissionModule="payments" asChild size="sm" variant="secondary">
                        <DetourLink href={recordHref}><Plus className="size-3.5" /> Receipt</DetourLink>
                      </Button>
                    ) : (
                      <Button press permission="create" permissionModule="payments" asChild size="sm" variant="secondary">
                        <DetourLink href={recordHref}><Plus className="size-3.5" /> Payment</DetourLink>
                      </Button>
                    )}
                    <Button press permission="create" asChild size="sm" variant="secondary">
                      <DetourLink href={`/b/${businessId}/banking/transactions/new?accountId=${accountId}&statementLineId=${selectedLine.id}`}><Plus className="size-3.5" /> Bank transaction</DetourLink>
                    </Button>
                    <Button press permission="edit" size="sm" variant="ghost" disabled={pending}
                      onClick={() => run(() => ignoreStatementLineAction(businessId, accountId, selectedLine.id), "Line ignored", true, { lineId: selectedLine.id, done: "Line taken back" })}>
                      <X className="size-3.5" /> Ignore
                    </Button>
                  </div>
                  <Button permission="edit" size="sm" loading={pending} disabled={!canMatch} onClick={match}>
                    <Check className="size-3.5" />
                    Match{pickedMovements.length > 1 ? ` ${pickedMovements.length} entries` : ""}
                  </Button>
                </div>
              </footer>
            </>
          )}
        </section>
      </div>

      {ignored.length > 0 && (
        <section id="ignored-lines">
          <div className="mb-2 flex items-center justify-between gap-3">
            <h2 className="text-sm font-semibold">Ignored lines</h2>
            <span className="money text-xs text-muted-foreground">{money(ignored.reduce((sum, line) => sum + line.amountMinor, 0))}</span>
          </div>
          <div className="data-panel">
            <table className="data-table phone-rows min-w-table-md">
              <thead><tr><th>Date</th><th>Bank line</th><th className="text-right!">Amount</th><th><span className="sr-only">Actions</span></th></tr></thead>
              <tbody>
                {ignored.map((line) => (
                  <tr key={line.id}>
                    <td data-place="detail" className="whitespace-nowrap">{formatDate(line.transactionDate)}</td>
                    <td data-place="name" className="col-name"><div className="line-clamp-2">{line.description}</div></td>
                    <td data-place="amount" className="money text-right">{money(line.amountMinor)}</td>
                    <td data-place="actions" className="col-actions text-right">
                      <Button press permission="edit" size="sm" variant="ghost" disabled={pending}
                        onClick={() => run(() => resetStatementLineAction(businessId, accountId, line.id), "Line taken back")}>
                        <RotateCcw className="size-3.5" /> Take back
                      </Button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}

      <section>
        <div className="mb-2 flex items-center justify-between gap-3">
          <h2 className="text-sm font-semibold">Matched</h2>
          <span className="text-xs text-muted-foreground">{countLabel(cleared.length, "bank line")}</span>
        </div>
        {cleared.length ? (
          <div className="data-panel">
            <table className="data-table phone-rows min-w-table-lg">
              <thead><tr><th>Date</th><th>Bank line</th><th>Matched with</th><th className="text-right!">Amount</th><th><span className="sr-only">Actions</span></th></tr></thead>
              <tbody>
                {cleared.map((line) => (
                  <tr key={line.id}>
                    <td data-place="detail" className="whitespace-nowrap">{formatDate(line.transactionDate)}</td>
                    <td data-place="name" className="col-name"><div className="line-clamp-2">{line.description}</div></td>
                    <td data-place="wide">
                      {line.entries.map((entry) => {
                        const href = getSourceHref(businessId, entry.sourceType, entry.sourceId);
                        const about = [entry.number ?? journalSourceLabel(entry.sourceType), entry.name].filter(Boolean).join(" · ");
                        return <div key={entry.journalEntryId} className="truncate"><EntryLink href={href} className="text-primary hover:underline">{about}</EntryLink></div>;
                      })}
                    </td>
                    <td data-place="amount" className="money text-right">{money(line.amountMinor)}</td>
                    <td data-place="actions" className="col-actions text-right">
                      <Button press permission="edit" size="sm" variant="ghost" disabled={pending}
                        onClick={() => run(() => resetStatementLineAction(businessId, accountId, line.id), "Match removed")}>
                        <RotateCcw className="size-3.5" /> Unmatch
                      </Button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <div className="rounded-md border border-border bg-surface px-4 py-5 text-sm text-muted-foreground">No bank line is matched yet.</div>
        )}
      </section>
    </div>
  );
}

/** Says that every line is matched only when it is so. */
function NoLines({ searched, matched, ignored }: { searched: boolean; matched: number; ignored: number }) {
  if (searched) return <EmptyState title="No lines match your search" />;
  if (!matched && !ignored) return <EmptyState title="No bank lines up to this date" />;
  if (ignored) return <EmptyState icon={<Check className="size-5" />} title={`No lines left to match, ${ignored} ignored`} />;
  return <EmptyState icon={<Check className="size-5" />} title="Every bank line is matched" />;
}
