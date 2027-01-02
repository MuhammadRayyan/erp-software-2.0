"use client";

import { DetourLink } from "@/components/detour-link";
import Link from "@/components/ui/link";
import { CircleSlash, MoreHorizontal, FileEdit, CheckCheck, Upload } from "lucide-react";
import { useRouter } from "next/navigation";
import { useWayBack } from "@/hooks/use-way-back";
import { useConfirmDialog } from "@/components/ui/confirm-dialog";
import { toast } from "@/lib/toast";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { useActionPermission } from "@/components/permissions-provider";
import { RowActiveMenuItem } from "@/components/batch/row-active-menu-item";
import { RowDeleteMenuItem, useDeleteRecords } from "@/components/batch/use-delete-records";
import { batchSetBankAccountsActiveAction } from "./actions";

export function BankAccountRowActions({
  businessId,
  accountId,
  accountName,
  isCashAccount,
  isActive,
  deactivateNote,
}: {
  businessId: string;
  accountId: string;
  accountName: string;
  isCashAccount: boolean;
  isActive: boolean;
  /** What stands on it (`deactivateQuestion`); null: nothing. */
  deactivateNote: string | null;
}) {
  const canEdit = useActionPermission("edit");
  const canCreate = useActionPermission("create");
  // An inactive account takes nothing new: it is edited, activated or deleted.
  const showBankTools = !isCashAccount && canCreate && isActive;
  const canDelete = useActionPermission("delete");
  const { askDelete, dialog } = useDeleteRecords(businessId, "bank_account");
  const { ask, dialog: question } = useConfirmDialog();
  const router = useRouter();
  // The list opened from an invoice that lacks an IBAN: saving leads back to the invoice, not here.
  const wayBack = useWayBack();
  if (!canEdit && !showBankTools && !canDelete) return null;

  return (
    <div className="flex items-center justify-end gap-1">
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button
            variant="ghost"
            size="icon"
            className="size-7 text-muted-foreground hover:text-foreground"
            aria-label={`Actions for ${accountName}`}
          >
            <MoreHorizontal className="size-4" />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="w-48">
          <DropdownMenuItem permission="edit" asChild>
            <DetourLink back={wayBack ? "pass" : "save"} href={`/b/${businessId}/banking/accounts/${accountId}/edit`}>
              <FileEdit className="size-4 text-muted-foreground" /> Edit account
            </DetourLink>
          </DropdownMenuItem>
          {showBankTools && (
            <>
              {canEdit && <DropdownMenuSeparator />}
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
              <DropdownMenuSeparator />
              {isActive && deactivateNote ? (
                <DropdownMenuItem permission="edit" onSelect={() => ask({
                  title: `Deactivate ${accountName}?`,
                  description: deactivateNote,
                  confirmLabel: "Deactivate",
                  tone: "warning",
                  onConfirm: async () => {
                    const { errors } = await batchSetBankAccountsActiveAction(businessId, [accountId], false);
                    if (errors.length) throw new Error(errors[0].error);
                    toast.success("Account deactivated");
                    router.refresh();
                  },
                })}>
                  <CircleSlash className="size-4 text-muted-foreground" /> Deactivate
                </DropdownMenuItem>
              ) : (
                <RowActiveMenuItem
                  id={accountId}
                  active={isActive}
                  noun={{ one: "account", many: "accounts" }}
                  setActive={(ids, value) => batchSetBankAccountsActiveAction(businessId, ids, value)}
                />
              )}
            </>
          )}
          <RowDeleteMenuItem onSelect={() => askDelete([{ id: accountId, name: accountName }])} />
        </DropdownMenuContent>
      </DropdownMenu>
      {dialog}
      {question}
    </div>
  );
}
