"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Check, ExternalLink, MoreHorizontal, Plus, RotateCcw, Search, Sparkles, Wand2, X } from "lucide-react";
import { DetourLink } from "@/components/detour-link";
import { useActionPermission, useApprovalPolicy, useOpenable } from "@/components/permissions-provider";
import { Button } from "@/components/ui/button";
import { DialogContent, DialogRoot, DialogTitle } from "@/components/ui/dialog";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import Link from "@/components/ui/link";
import { formatDate, formatMoney } from "@/core/format";
import type { ActionKey } from "@/core/permissions/module-access";
import { saveAnswer } from "@/lib/action-result";
import { toast } from "@/lib/toast";
import { journalSourceLabel } from "@/modules/accounting/journal-source";
import { applyBankRuleAction, ignoreStatementLineAction, matchStatementLineAction, resetStatementLineAction } from "./actions";
import { EntryLink } from "./entry-link";
import type { ImportedLine } from "./imported-lines-table";
import { getSourceHref, type MatchCandidate } from "./matching-types";
import { recordStatementLineHref } from "./statement-line-links";

/** Who or what a book entry is about, and its day: enough to see whether it is the same money. */
const aboutEntry = (entry: MatchCandidate) => [entry.party || entry.description || journalSourceLabel(entry.sourceType), formatDate(entry.date)].join(" · ");

/**
 * What can be done with an imported line. An open one is matched with the entry
 * that is probably the same money; without one it is recorded. Everything else
 * is in the menu.
 */
export function StatementLineActions({ businessId, accountId, ledgerAccountId, currency, line }: {
  businessId: string;
  accountId: string;
  /** The account's ledger account, which receipts and payments name their bank by. */
  ledgerAccountId: string;
  currency: string;
  line: ImportedLine;
}) {
  const [finding, setFinding] = useState(false);
  const [pending, startTransition] = useTransition();
  const canEdit = useActionPermission("edit");
  // Money is posted as it is recorded, unless it can wait for approval (`useCanRecordPayment`, here for another module).
  const recording: ActionKey[] = useApprovalPolicy().approvalsEnabled ? ["create"] : ["create", "post"];
  const router = useRouter();
  const openable = useOpenable();
  const { id: lineId, candidates, matchedRule, amount_minor: amountMinor } = line;

  function run(action: () => Promise<{ error?: string }>, done: string, undo?: () => void) {
    startTransition(async () => {
      const result = await saveAnswer(action());
      if (result.error) toast.error(result.error);
      else {
        toast.success(done, undo && { action: { label: "Undo", onClick: undo } });
        setFinding(false);
        router.refresh();
      }
    });
  }
  const reset = (done: string) => run(() => resetStatementLineAction(businessId, accountId, lineId), done);
  const match = (entry: MatchCandidate) => run(
    () => matchStatementLineAction(businessId, accountId, lineId, entry.sourceType, entry.sourceId),
    `Matched with ${entry.sourceNumber}`,
    () => reset("Match undone"),
  );

  if (line.match_status !== "unmatched") {
    const ignored = line.match_status === "ignored";
    // A line something was recorded from is freed by voiding that; one in a completed reconciliation stays.
    const canReset = line.match_status !== "created" && !line.reconciled;
    const href = openable(line.sourceHref);
    if (!canReset && !href) return null;
    return (
      <div className="flex justify-end gap-1">
        {href && <Button press asChild variant="ghost" size="sm"><Link href={href}><ExternalLink className="size-3.5" /> Open</Link></Button>}
        {canReset && (
          <Button permission="edit" variant="ghost" size="sm" disabled={pending} onClick={() => reset(ignored ? "Line taken back" : "Match undone")}>
            <RotateCcw className="size-3.5" /> {ignored ? "Take back" : "Unmatch"}
          </Button>
        )}
      </div>
    );
  }

  const isMoneyIn = amountMinor > 0;
  const recordLabel = isMoneyIn ? "Record receipt" : "Record payment";
  const recordHref = recordStatementLineHref(businessId, { ledgerAccountId, currency }, { id: lineId, amountMinor, transactionDate: line.transaction_date, reference: line.reference, description: line.description });
  const proposed = candidates[0]?.near ? candidates[0] : null;
  const others = candidates.length - (proposed ? 1 : 0);

  return (
    <div className="flex items-start justify-between gap-1.5 sm:justify-end">
      {proposed ? (
        <div className="min-w-0 sm:text-right">
          <Button permission="edit" size="sm" disabled={pending} onClick={() => match(proposed)}>
            <Check className="size-3.5" /> Match {proposed.sourceNumber}
          </Button>
          <p className="mt-1 max-w-56 truncate text-xs text-muted-foreground max-sm:max-w-none" title={aboutEntry(proposed)}>{aboutEntry(proposed)}</p>
        </div>
      ) : (
        <Button press permission={recording} permissionModule="payments" asChild size="sm" variant="secondary">
          <DetourLink href={recordHref}><Plus className="size-3.5" /> {recordLabel}</DetourLink>
        </Button>
      )}

      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button variant="ghost" size="icon" className="size-8 shrink-0 text-muted-foreground hover:text-foreground" disabled={pending} aria-label={`Actions for ${line.description}`}>
            <MoreHorizontal className="size-4" />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="w-60">
          {matchedRule && (
            <DropdownMenuItem permission="edit" onSelect={() => run(() => applyBankRuleAction(businessId, accountId, matchedRule.id, lineId), "Line recorded")}>
              <Wand2 className="size-4" /> <span className="truncate">Apply rule: {matchedRule.name}</span>
            </DropdownMenuItem>
          )}
          {proposed && (
            <DropdownMenuItem permission={recording} permissionModule="payments" asChild>
              <DetourLink href={recordHref}><Plus className="size-4" /> {recordLabel}</DetourLink>
            </DropdownMenuItem>
          )}
          <DropdownMenuItem onSelect={() => setFinding(true)}>
            <Search className="size-4" /> Find other{others ? ` (${others})` : ""}
          </DropdownMenuItem>
          <DropdownMenuItem permission="create" asChild>
            <DetourLink href={`/b/${businessId}/banking/transactions/new?accountId=${accountId}&statementLineId=${lineId}`}>
              <Plus className="size-4" /> Bank transaction
            </DetourLink>
          </DropdownMenuItem>
          <DropdownMenuItem permission="edit" permissionModule="settings" asChild>
            <DetourLink href={`/b/${businessId}/settings/bank-rules?create=1&matchText=${encodeURIComponent(line.description)}&direction=${isMoneyIn ? "money_in" : "money_out"}&bankAccountId=${accountId}`}>
              <Sparkles className="size-4" /> Create bank rule
            </DetourLink>
          </DropdownMenuItem>
          {canEdit && <DropdownMenuSeparator />}
          <DropdownMenuItem
            permission="edit"
            onSelect={() => run(() => ignoreStatementLineAction(businessId, accountId, lineId), "Line ignored", () => reset("Line taken back"))}
          >
            <X className="size-4" /> Ignore line
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>

      <DialogRoot open={finding} onOpenChange={setFinding}>
        <DialogContent className="max-w-lg" aria-describedby={undefined}>
          <DialogTitle>Find other</DialogTitle>
          <div className="mt-3 flex items-start justify-between gap-4 rounded-md bg-surface-muted px-3 py-2 text-sm">
            <div className="min-w-0"><p className="font-medium">{line.description}</p><p className="text-xs text-muted-foreground">{formatDate(line.transaction_date)}</p></div>
            <span className="money shrink-0 font-semibold">{formatMoney(amountMinor, currency)}</span>
          </div>
          <ul className="mt-2 max-h-[50vh] overflow-y-auto">
            {candidates.map((entry) => (
              <li key={`${entry.sourceType}-${entry.sourceId}`} className="flex items-center gap-3 border-b border-border px-1 py-2 last:border-0">
                <div className="min-w-0 flex-1 text-sm">
                  <EntryLink href={getSourceHref(businessId, entry.sourceType, entry.sourceId)} target="_blank" className="inline-flex items-center gap-1 font-medium text-primary hover:underline">
                    {entry.sourceNumber} <ExternalLink className="size-3" aria-hidden="true" />
                  </EntryLink>
                  <p className="truncate text-xs text-muted-foreground">{aboutEntry(entry)}</p>
                </div>
                <Button press permission="edit" size="sm" variant="secondary" disabled={pending} onClick={() => match(entry)}>Match</Button>
              </li>
            ))}
            {!candidates.length && <li className="px-1 py-3 text-sm text-muted-foreground">Nothing with this amount is open in the books.</li>}
          </ul>
        </DialogContent>
      </DialogRoot>
    </div>
  );
}
