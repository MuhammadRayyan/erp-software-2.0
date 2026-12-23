"use client";

import Link from "@/components/ui/link";
import { ArrowDownLeft, ArrowUpRight, ChevronDown, Plus } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useActionPermission } from "@/components/permissions-provider";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";

/** "Register cheque" button that asks whether the cheque is issued or received. */
export function RegisterChequeMenu({ businessId }: { businessId: string }) {
  const canCreate = useActionPermission("create");
  if (!canCreate) return null;
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button>
          <Plus className="size-4" /> Register cheque <ChevronDown className="size-4 opacity-70" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        <DropdownMenuItem asChild>
          <Link href={`/b/${businessId}/banking/pdcs/new?direction=payable`}>
            <ArrowUpRight className="size-4 text-warning" /> Issue
          </Link>
        </DropdownMenuItem>
        <DropdownMenuItem asChild>
          <Link href={`/b/${businessId}/banking/pdcs/new?direction=receivable`}>
            <ArrowDownLeft className="size-4 text-success" /> Receive
          </Link>
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
