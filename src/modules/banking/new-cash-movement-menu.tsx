"use client";

import { ArrowDownLeft, ArrowRightLeft, ArrowUpRight, ChevronDown, Plus } from "lucide-react";
import { DetourLink } from "@/components/detour-link";
import { useActionPermission } from "@/components/permissions-provider";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { otherMoneyHref } from "./statement-line-links";

/** "New transaction" of an account: the forms of Payments, Receipts and Transfers with the account filled in, which come back here. */
export function NewCashMovementMenu({ businessId, accountId }: { businessId: string; accountId: string }) {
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
          <DetourLink back="cancel" href={otherMoneyHref(businessId, "money_out", { bankAccountId: accountId })}><ArrowUpRight className="size-4 text-muted-foreground" /> Money out</DetourLink>
        </DropdownMenuItem>
        <DropdownMenuItem asChild>
          <DetourLink back="cancel" href={otherMoneyHref(businessId, "money_in", { bankAccountId: accountId })}><ArrowDownLeft className="size-4 text-muted-foreground" /> Money in</DetourLink>
        </DropdownMenuItem>
        {canPost ? (
          <DropdownMenuItem asChild>
            <DetourLink back="cancel" href={`/b/${businessId}/banking/transfers/new?fromAccountId=${accountId}`}><ArrowRightLeft className="size-4 text-muted-foreground" /> Transfer</DetourLink>
          </DropdownMenuItem>
        ) : null}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
