"use client";

import Link from "@/components/ui/link";
import { ChevronDown } from "lucide-react";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { StatusBadge } from "@/components/status-badge";

export type FlowStepDocument = { id: string; number: string; href: string; status: string; amount?: string };

/** "3 Invoices" in the flow strip: opens a list of the documents themselves; their total beside it. */
export function FlowStepDocumentsMenu({ label, documents, total }: { label: string; documents: FlowStepDocument[]; total?: string }) {
  return (
    <span className="inline-flex items-center gap-1.5">
      <DropdownMenu>
        <DropdownMenuTrigger className="tabular inline-flex items-center gap-0.5 font-medium text-primary hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring rounded-sm">
          {label} <ChevronDown className="size-3.5" aria-hidden />
        </DropdownMenuTrigger>
        <DropdownMenuContent align="start" className="min-w-64">
          {documents.map((document) => (
            <DropdownMenuItem key={document.id} asChild>
              <Link href={document.href} className="flex items-center justify-between gap-3">
                <span className="tabular font-medium">{document.number}</span>
                <span className="flex items-center gap-2">
                  {document.amount && <span className="money text-xs text-muted-foreground">{document.amount}</span>}
                  <StatusBadge status={document.status} />
                </span>
              </Link>
            </DropdownMenuItem>
          ))}
        </DropdownMenuContent>
      </DropdownMenu>
      {total && <span className="money text-xs text-muted-foreground">{total}</span>}
    </span>
  );
}
