"use client";

import { saveAnswer } from "@/lib/action-result";
import { DetourLink } from "@/components/detour-link";
import Link from "@/components/ui/link";
import { useState, useTransition } from "react";
import { Check, ExternalLink, MoreHorizontal, Plus, RotateCcw, Search, Sparkles, Wand2, X } from "lucide-react";
import { useRouter } from "next/navigation";
import { useActionPermission, useApprovalPolicy } from "@/components/permissions-provider";
import type { ActionKey } from "@/core/permissions/module-access";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { formatDate, formatMoney } from "@/core/format";
import {
  applyBankRuleAction,
  ignoreStatementLineAction,
  matchStatementLineAction,
  resetStatementLineAction,
} from "./actions";
import { getSourceHref, type MatchCandidate } from "./matching-types";
import { recordStatementLineHref } from "./statement-line-links";

export function StatementLineActions({
  businessId,
  accountId,
  ledgerAccountId,
  lineId,
  status,
  currency,
  candidates,
  amountMinor,
  transactionDate,
  reference,
  description,
  matchedRule,
}: {
  businessId: string;
  accountId: string;
  /** The account's ledger account, which receipts and payments name their bank by. */
  ledgerAccountId: string;
  lineId: string;
  status: "unmatched" | "matched" | "created" | "ignored";
  currency: string;
  candidates: MatchCandidate[];
  amountMinor: number;
  transactionDate: string;
  reference: string | null;
  description: string;
  matchedRule?: { id: string; name: string } | null;
}) {
  const [expanded, setExpanded] = useState(false);
  const [error, setError] = useState("");
  const [pending, startTransition] = useTransition();
  const canEdit = useActionPermission("edit");
  // Money is posted as it is recorded, unless it can wait for approval (`useCanRecordPayment`, here for another module).
  const recording: ActionKey[] = useApprovalPolicy().approvalsEnabled ? ["create"] : ["create", "post"];
  const router = useRouter();

  function run(action: () => Promise<{ error?: string }>) {
    setError("");
    startTransition(async () => {
      const result = await saveAnswer(action());
      if (result.error) setError(result.error);
      else router.refresh();
    });
  }

  if (status !== "unmatched") {
    return (
      <div>
        <Button
          permission="edit"
          variant="ghost"
          size="sm"
          disabled={pending || status === "created"}
          onClick={() => run(() => resetStatementLineAction(businessId, accountId, lineId))}
        >
          <RotateCcw className="size-3.5" /> {status === "created" ? "Linked transaction" : "Reset"}
        </Button>
        {error && <p className="mt-1 text-xs text-danger">{error}</p>}
      </div>
    );
  }

  const isMoneyIn = amountMinor > 0;
  const isMoneyOut = amountMinor < 0;
  const recordHref = recordStatementLineHref(businessId, { ledgerAccountId, currency }, { id: lineId, amountMinor, transactionDate, reference, description });

  return (
    <div className="min-w-55">
      <div className="flex flex-wrap items-center gap-1.5">
        {matchedRule ? (
          <Button
            permission="edit"
            size="sm"
            disabled={pending}
            className="bg-primary hover:bg-primary/90 text-primary-foreground shadow-xs font-medium"
            onClick={() =>
              run(() => applyBankRuleAction(businessId, accountId, matchedRule.id, lineId))
            }
          >
            <Wand2 className="size-3.5 mr-1" /> Apply rule: {matchedRule.name}
          </Button>
        ) : candidates[0] ? (
          <Button
            permission="edit"
            size="sm"
            disabled={pending}
            onClick={() =>
              run(() =>
                matchStatementLineAction(
                  businessId,
                  accountId,
                  lineId,
                  candidates[0].sourceType,
                  candidates[0].sourceId,
                ),
              )
            }
          >
            <Check className="size-3.5" /> Match {candidates[0].sourceNumber}
          </Button>
        ) : null}

        {isMoneyIn && (
          <Button press
            permission={recording}
            permissionModule="payments"
            asChild
            variant={matchedRule || candidates[0] ? "secondary" : "primary"}
            size="sm"
          >
            <DetourLink href={recordHref}>
              <Plus className="size-3.5" /> Record receipt
            </DetourLink>
          </Button>
        )}

        {isMoneyOut && (
          <Button press
            permission={recording}
            permissionModule="payments"
            asChild
            variant={matchedRule || candidates[0] ? "secondary" : "primary"}
            size="sm"
          >
            <DetourLink href={recordHref}>
              <Plus className="size-3.5" /> Record payment
            </DetourLink>
          </Button>
        )}

        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button variant="secondary" size="sm" aria-label="More statement line actions">
              <MoreHorizontal className="size-3.5" /> More
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="w-56">
            {matchedRule && candidates[0] && (
              <DropdownMenuItem
                permission="edit"
                disabled={pending}
                onSelect={() =>
                  run(() =>
                    matchStatementLineAction(
                      businessId,
                      accountId,
                      lineId,
                      candidates[0].sourceType,
                      candidates[0].sourceId,
                    ),
                  )
                }
              >
                <Check className="size-4" /> Match {candidates[0].sourceNumber}
              </DropdownMenuItem>
            )}
            <DropdownMenuItem onSelect={() => setExpanded((value) => !value)}>
              <Search className="size-4" /> Find other{candidates.length ? ` (${candidates.length})` : ""}
            </DropdownMenuItem>
            <DropdownMenuItem permission="create" asChild>
              <DetourLink
                href={`/b/${businessId}/banking/transactions/new?accountId=${accountId}&statementLineId=${lineId}`}
              >
                <Plus className="size-4" /> Bank transaction
              </DetourLink>
            </DropdownMenuItem>
            <DropdownMenuItem permission="edit" permissionModule="settings" asChild>
              <DetourLink
                href={`/b/${businessId}/settings/bank-rules?create=1&matchText=${encodeURIComponent(description)}&direction=${isMoneyIn ? "money_in" : "money_out"}&bankAccountId=${accountId}`}
              >
                <Sparkles className="size-4 text-primary" /> Create bank rule
              </DetourLink>
            </DropdownMenuItem>
            {canEdit && <DropdownMenuSeparator />}
            <DropdownMenuItem
              permission="edit"
              disabled={pending}
              onSelect={() => run(() => ignoreStatementLineAction(businessId, accountId, lineId))}
            >
              <X className="size-4" /> Ignore line
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>

      {expanded && (
        <div className="mt-2 rounded-md border border-border bg-surface p-2">
          {candidates.length ? (
            candidates.map((candidate) => (
              <div
                key={`${candidate.sourceType}-${candidate.sourceId}`}
                className="flex items-center gap-3 border-b border-border px-1 py-2 last:border-0"
              >
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-2">
                    <span className="font-medium">{candidate.sourceNumber}</span>
                    <span className="text-xs text-muted-foreground">{formatDate(candidate.date)}</span>
                  </div>
                  <p className="truncate text-xs text-muted-foreground">
                    {candidate.party || candidate.description || candidate.sourceType} ·{" "}
                    {formatMoney(Math.abs(candidate.amountMinor), currency)}
                  </p>
                </div>
                <Button press
                  permission="edit"
                  size="sm"
                  variant="secondary"
                  disabled={pending}
                  onClick={() =>
                    run(() =>
                      matchStatementLineAction(
                        businessId,
                        accountId,
                        lineId,
                        candidate.sourceType,
                        candidate.sourceId,
                      ),
                    )
                  }
                >
                  Match
                </Button>
                <Link
                  aria-label={`Open ${candidate.sourceNumber}`}
                  href={getSourceHref(businessId, candidate.sourceType, candidate.sourceId) ?? "#"}
                  className="text-muted-foreground hover:text-foreground"
                >
                  <ExternalLink className="size-4" />
                </Link>
              </div>
            ))
          ) : (
            <p className="px-1 py-2 text-sm text-muted-foreground">
              No exact unmatched transaction was found. Create a bank transaction or review source documents.
            </p>
          )}
        </div>
      )}
      {error && <p className="mt-1.5 text-xs text-danger">{error}</p>}
    </div>
  );
}
