"use client";

import Link from "@/components/ui/link";
import { Banknote, ChevronDown, Landmark, Plus } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useActionPermission } from "@/components/permissions-provider";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";

/** "New Account" button that asks whether to create a bank or a cash account. */
export function NewAccountMenu({ businessId }: { businessId: string }) {
  const canCreate = useActionPermission("create");
  if (!canCreate) return null;
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button>
          <Plus className="size-4" /> New account <ChevronDown className="size-3.5 opacity-70" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-48">
        <DropdownMenuItem asChild>
          <Link href={`/b/${businessId}/banking/accounts/new?type=bank`}>
            <Landmark className="size-4 text-muted-foreground" /> Bank account
          </Link>
        </DropdownMenuItem>
        <DropdownMenuItem asChild>
          <Link href={`/b/${businessId}/banking/accounts/new?type=cash`}>
            <Banknote className="size-4 text-muted-foreground" /> Cash account
          </Link>
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
