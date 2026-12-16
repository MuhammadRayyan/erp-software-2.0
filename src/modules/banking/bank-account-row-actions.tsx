"use client";

import Link from "@/components/ui/link";
import { CheckCheck, Upload } from "lucide-react";
import { DropdownMenuItem, DropdownMenuSeparator } from "@/components/ui/dropdown-menu";
import { ListRowActions } from "@/components/list-row-actions";
import { useActionPermission } from "@/components/permissions-provider";
import { RowActiveMenuItem } from "@/components/batch/row-active-menu-item";
import { batchSetBankAccountsActiveAction } from "./actions";

export function BankAccountRowActions({
  businessId,
  accountId,
  accountName,
  isCashAccount,
  isActive,
}: {
  businessId: string;
  accountId: string;
  accountName: string;
  isCashAccount: boolean;
  isActive: boolean;
}) {
  const canEdit = useActionPermission("edit");
  const canCreate = useActionPermission("create");
  const showBankTools = !isCashAccount && canCreate;

  return (
    <ListRowActions
      placement="start"
      name={accountName}
      editHref={`/b/${businessId}/banking/accounts/${accountId}/edit`}
      menuWidth="w-48"
      reserveMenuSpace
      menu={
        showBankTools || canEdit ? (
          <>
            {showBankTools && (
              <>
                <DropdownMenuItem permission="create" asChild>
                  <Link href={`/b/${businessId}/banking/accounts/${accountId}/reconcile`}>
                    <CheckCheck className="size-4 text-muted-foreground" /> Reconcile
                  </Link>
                </DropdownMenuItem>
                <DropdownMenuItem permission="create" asChild>
                  <Link href={`/b/${businessId}/banking/accounts/${accountId}/import`}>
                    <Upload className="size-4 text-muted-foreground" /> Import statement
                  </Link>
                </DropdownMenuItem>
              </>
            )}
            {canEdit && (
              <>
                {showBankTools && <DropdownMenuSeparator />}
                <RowActiveMenuItem
                  id={accountId}
                  active={isActive}
                  noun={{ one: "account", many: "accounts" }}
                  setActive={(ids, value) => batchSetBankAccountsActiveAction(businessId, ids, value)}
                />
              </>
            )}
          </>
        ) : undefined
      }
    />
  );
}
