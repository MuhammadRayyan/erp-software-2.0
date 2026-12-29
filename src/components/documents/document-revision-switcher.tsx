"use client";

import Link from "@/components/ui/link";
import { Check, ChevronDown, History } from "lucide-react";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { StatusBadge } from "@/components/status-badge";
import { formatDate, formatMoney } from "@/core/format";

export type DocumentRevisionItem = {
  id: string;
  documentNumber: string;
  revisionNumber: number;
  isLatestRevision: boolean;
  documentStatus: string;
  totalMinor: number;
  currencyCode: string;
  documentDate: string;
};

export function DocumentRevisionSwitcher({
  currentId,
  baseHref,
  revisions,
}: {
  currentId: string;
  baseHref: string;
  revisions: DocumentRevisionItem[];
}) {
  // One version: its number says all there is.
  if (revisions.length <= 1) return null;

  return (
    <DropdownMenu>
      <DropdownMenuTrigger className="inline-flex items-center gap-1.5 rounded-full border border-border bg-surface-raised px-2.5 py-1 text-xs font-medium text-foreground transition-colors hover:bg-surface-muted hover:border-border-strong focus:outline-none focus:ring-1 focus:ring-ring">
        <History className="size-3.5 text-primary" />
        <span>{revisions.length} versions</span>
        <ChevronDown className="size-4 text-muted-foreground" />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="w-80 p-1.5">
        <div className="max-h-72 space-y-1 overflow-y-auto">
          {revisions.map((rev) => {
            const isSelected = rev.id === currentId;
            return (
              <DropdownMenuItem key={rev.id} asChild>
                <Link
                  href={`${baseHref}/${rev.id}`}
                  className={`flex w-full cursor-pointer items-center justify-between rounded-md p-2 text-xs transition-colors ${
                    isSelected
                      ? "bg-surface-muted font-semibold text-foreground"
                      : "text-muted-foreground hover:bg-surface-muted/50 hover:text-foreground"
                  }`}
                >
                  <div className="flex flex-col gap-0.5">
                    <div className="flex items-center gap-1.5">
                      <span className="tabular font-medium text-foreground">
                        {rev.documentNumber}
                      </span>
                      {rev.isLatestRevision ? (
                        <span className="rounded bg-primary/10 px-1 py-0.2 text-[10px] font-semibold text-primary">
                          Current
                        </span>
                      ) : null}
                      {rev.revisionNumber === 0 ? <span className="text-[11px] font-normal text-muted-foreground">Original</span> : null}
                    </div>
                    <span className="text-[11px] text-muted-foreground">
                      {formatDate(rev.documentDate)} · {formatMoney(rev.totalMinor, rev.currencyCode)}
                    </span>
                  </div>
                  <div className="flex items-center gap-2">
                    <StatusBadge status={rev.documentStatus} />
                    {isSelected && <Check className="size-3.5 text-primary" />}
                  </div>
                </Link>
              </DropdownMenuItem>
            );
          })}
        </div>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
