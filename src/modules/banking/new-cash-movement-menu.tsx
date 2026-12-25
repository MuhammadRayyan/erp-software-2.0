"use client";

import { ArrowDownLeft, ArrowRightLeft, ArrowUpRight, ChevronDown, Plus } from "lucide-react";
import { useActionPermission } from "@/components/permissions-provider";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import Link from "@/components/ui/link";

/** "New transaction" button that asks which: money in, money out, or a transfer between accounts. */
export function NewCashMovementMenu({ businessId }: { businessId: string }) {
  const canCreate = useActionPermission("create");
  // A transfer is posted as it is saved.
  const canPost = useActionPermission("post");
  if (!canCreate) return null;
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button>
          <Plus className="size-4" /> New transaction <ChevronDown className="size-3.5 opacity-70" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-44">
        <DropdownMenuItem asChild>
          <Link href={`/b/${businessId}/banking/transactions/new?type=money_out`}><ArrowUpRight className="size-4 text-muted-foreground" /> Money out</Link>
        </DropdownMenuItem>
        <DropdownMenuItem asChild>
          <Link href={`/b/${businessId}/banking/transactions/new?type=money_in`}><ArrowDownLeft className="size-4 text-muted-foreground" /> Money in</Link>
        </DropdownMenuItem>
        {canPost ? (
          <DropdownMenuItem asChild>
            <Link href={`/b/${businessId}/banking/transfers/new`}><ArrowRightLeft className="size-4 text-muted-foreground" /> Transfer</Link>
          </DropdownMenuItem>
        ) : null}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
