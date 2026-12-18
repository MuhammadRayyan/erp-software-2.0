"use client";

import { useMemo, useState } from "react";
import Link from "@/components/ui/link";
import { BookOpenText, MoreHorizontal, Pencil, Plus, Trash2 } from "lucide-react";
import { useRouter } from "next/navigation";
import { toast } from "@/lib/toast";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { CheckboxField } from "@/components/ui/checkbox-field";
import { StatusBadge } from "@/components/status-badge";
import { DensityToggle } from "@/components/density-toggle";
import { useColumns, type PlainColumn } from "@/components/columns-dropdown";
import { useTableDensity } from "@/components/use-table-density";
import { DialogContent, DialogDescription, DialogRoot, DialogTitle } from "@/components/ui/dialog";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { isRowOpenClick } from "@/components/ui/data-table";
import { Label } from "@/components/ui/label";
import { formatMoney } from "@/core/format";
import { accountTypes } from "../account-types";
import { accountTypeLabels, type AccountInput } from "../account-input";
import { accountSectionLabels, BANK_CASH_GROUP_ID, sectionOfAccount, type AccountSubtype, type AccountType, type ChartGroup } from "../chart-layout";
import { deleteAccountAction, saveAccountAction } from "../actions";
import { FormError } from "@/components/form-error";
import { Select } from "@/components/ui/select";
import { useActionPermission } from "@/components/permissions-provider";
import { fieldErrorProps } from "@/lib/form-errors";

type AccountRow = {
  id: string;
  name: string;
  type: AccountType;
  subtype: AccountSubtype;
  groupId: string | null;
  isSystem: boolean;
  isActive: boolean;
  balanceMinor?: number;
};


export function AccountManager({
  businessId,
  accounts,
  groups,
  currency = "AED",
}: {
  businessId: string;
  accounts: AccountRow[];
  groups: ChartGroup[];
  currency?: string;
}) {
  const emptyAccount: AccountInput = {
    name: "",
    groupId: (groups.find((group) => group.id === "grp-operating-expenses") ?? groups.find((group) => group.id !== BANK_CASH_GROUP_ID))?.id ?? "",
    isActive: true,
  };
  const groupNames = useMemo(() => new Map(groups.map((group) => [group.id, group.name])), [groups]);
  const router = useRouter();
  const { density } = useTableDensity();
  const canEdit = useActionPermission("edit");
  const canViewReports = useActionPermission("view", "reports");
  const canDelete = useActionPermission("delete");
  const [editing, setEditing] = useState<AccountRow | null | undefined>(undefined);
  const [values, setValues] = useState<AccountInput>(emptyAccount);
  const [errors, setErrors] = useState<Record<string, string[]>>({});
  const [serverError, setServerError] = useState("");
  const [pending, setPending] = useState(false);
  const [deleting, setDeleting] = useState<AccountRow | null>(null);

  function openEditor(account?: AccountRow) {
    setEditing(account ?? null);
    setValues(account ? {
      name: account.name,
      groupId: account.groupId ?? "",
      isActive: account.isActive,
    } : emptyAccount);
    setErrors({});
    setServerError("");
  }

  async function save() {
    setPending(true);
    setServerError("");
    const result = await saveAccountAction(businessId, editing?.id ?? null, values);
    setPending(false);
    setErrors(result.fieldErrors ?? {});
    if (result.error) return setServerError(result.error);
    setEditing(undefined);
    toast.success(editing ? "Account updated" : "Account created");
    router.refresh();
  }

  async function remove() {
    if (!deleting) return;
    setPending(true);
    const result = await deleteAccountAction(businessId, deleting.id);
    setPending(false);
    if (result.error) return setServerError(result.error);
    setDeleting(null);
    toast.success("Account deleted");
    router.refresh();
  }

  const columns = useMemo<PlainColumn<AccountRow>[]>(
    () => [
      {
        id: "name",
        header: "Account",
        enableHiding: false,
        cell: (account) => (
          <>
            <span className={canEdit ? "font-medium text-primary hover:underline" : "font-medium"}>{account.name}</span>
            {account.isSystem && <Badge className="ml-2">System</Badge>}
          </>
        ),
      },
      { id: "group", header: "Group", className: "text-muted-foreground", cell: (account) => (account.groupId && groupNames.get(account.groupId)) || "Other" },
      { id: "status", header: "Status", cell: (account) => <StatusBadge status={account.isActive ? "active" : "inactive"} /> },
      {
        id: "balance",
        header: "Balance",
        headerClassName: "text-right!",
        className: "money text-right",
        cell: (account) => (
          <Link
            href={`/b/${businessId}/reports/general-ledger?accountId=${account.id}`}
            className="tabular font-medium text-primary hover:underline"
            title={`Open the ledger for ${account.name}`}
          >
            {formatMoney(account.balanceMinor ?? 0, currency)}
          </Link>
        ),
      },
    ],
    [businessId, canEdit, currency, groupNames],
  );
  const { dropdown, shownColumns } = useColumns({ storageKey: "chart-of-accounts", businessId, columns });

  return (
    <>
      <div className="mb-4 flex items-center justify-end gap-2">
        <DensityToggle />
        {dropdown}
        <Button permission="create" onClick={() => openEditor()}><Plus className="size-4" /> New account</Button>
      </div>
      <div className="space-y-5">
        {accountTypes.map((type) => {
          const rows = accounts.filter((account) => account.type === type);
          if (!rows.length) return null;
          return (
            <section key={type} className="data-panel">
              <div className="flex h-11 items-center border-b border-border bg-surface px-4">
                <h2 className="text-sm font-semibold">{accountTypeLabels[type]}</h2>
                <span className="ml-2 text-xs text-muted-foreground">{rows.length}</span>
              </div>
              <div className="overflow-x-auto">
                <table className="data-table min-w-table-md" data-density={density}>
                  <thead><tr>{shownColumns.map((column) => <th key={column.id} className={column.headerClassName}>{column.header}</th>)}<th className="w-12"><span className="sr-only">Actions</span></th></tr></thead>
                  <tbody>
                    {rows.map((account) => (
                      <tr key={account.id} className={canEdit ? "cursor-pointer" : undefined} onClick={canEdit ? (event) => { if (isRowOpenClick(event)) openEditor(account); } : undefined}>
                        {shownColumns.map((column) => (
                          <td key={column.id} className={column.className}>{column.cell(account)}</td>
                        ))}
                        <td className="text-right">
                          {(canEdit || canViewReports || (!account.isSystem && canDelete)) ? (
                            <DropdownMenu>
                              <DropdownMenuTrigger asChild><Button variant="ghost" size="icon" className="size-7 text-muted-foreground hover:text-foreground" aria-label={`Actions for ${account.name}`}><MoreHorizontal className="size-4" /></Button></DropdownMenuTrigger>
                              <DropdownMenuContent align="end">
                                <DropdownMenuItem permission="edit" onSelect={() => openEditor(account)}><Pencil className="size-4" /> Edit</DropdownMenuItem>
                                <DropdownMenuItem permission="view" permissionModule="reports" asChild>
                                  <Link href={`/b/${businessId}/reports/general-ledger?accountId=${account.id}`}>
                                    <BookOpenText className="size-4" /> General ledger
                                  </Link>
                                </DropdownMenuItem>
                                {!account.isSystem && canDelete && (
                                  <>
                                    {(canEdit || canViewReports) && <DropdownMenuSeparator />}
                                    <DropdownMenuItem permission="delete" className="text-danger focus:text-danger" onSelect={() => { setServerError(""); setDeleting(account); }}><Trash2 className="size-4" /> Delete</DropdownMenuItem>
                                  </>
                                )}
                              </DropdownMenuContent>
                            </DropdownMenu>
                          ) : null}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </section>
          );
        })}
      </div>

      <DialogRoot open={editing !== undefined} onOpenChange={(open) => !open && setEditing(undefined)}>
        <DialogContent aria-describedby={undefined}>
          <DialogTitle>{editing ? "Edit account" : "New account"}</DialogTitle>
          <div className="mt-5 grid gap-4 sm:grid-cols-2">
            <div className="space-y-1.5 sm:col-span-2"><Label htmlFor="account-name" required>Name</Label><Input id="account-name" value={values.name} onChange={(event) => setValues((current) => ({ ...current, name: event.target.value }))} {...fieldErrorProps("name", errors.name)} />{errors.name && <p className="field-error">{errors.name[0]}</p>}</div>
            <div className="space-y-1.5 sm:col-span-2"><Label htmlFor="account-group" required>Group</Label><Select id="account-group" ariaLabel="Group" value={values.groupId} onValueChange={(value) => setValues((current) => ({ ...current, groupId: value }))} options={groupOptions(groups, editing ?? null)} {...fieldErrorProps("groupId", errors.groupId)} />{errors.groupId && <p className="field-error">{errors.groupId[0]}</p>}</div>
            <CheckboxField
              className="min-h-9 items-center sm:col-span-2"
              checked={values.isActive}
              disabled={!!editing?.isSystem}
              onCheckedChange={(checked) =>
                setValues((current) => ({ ...current, isActive: Boolean(checked) }))
              }
              label="Active"
            />
          </div>
          {serverError && <FormError message={serverError} />}
          <div className="mt-5 flex justify-end gap-2"><Button press variant="ghost" onClick={() => setEditing(undefined)}>Cancel</Button><Button permission={editing ? "edit" : "create"} onClick={save} disabled={pending}>{editing ? "Save changes" : "Create account"}</Button></div>
        </DialogContent>
      </DialogRoot>

      <DialogRoot open={!!deleting} onOpenChange={(open) => { if (!open) setDeleting(null); }}>
        <DialogContent>
          <DialogTitle>Delete {deleting?.name}?</DialogTitle>
          <DialogDescription>An account can only be deleted if no transaction or setting uses it.</DialogDescription>
          {serverError && <FormError message={serverError} />}
          <div className="mt-5 flex justify-end gap-2"><Button press variant="secondary" onClick={() => setDeleting(null)}>Cancel</Button><Button permission={"delete"} variant="danger" onClick={remove} disabled={pending}>Delete account</Button></div>
        </DialogContent>
      </DialogRoot>
    </>
  );
}

/**
 * The groups an account can be put in, under their section. A system account
 * stays in its section; only bank and cash ledgers go in Bank & cash.
 */
function groupOptions(groups: ChartGroup[], account: AccountRow | null) {
  const section = account?.isSystem ? sectionOfAccount(account) : null;
  const bankOrCash = account?.subtype === "bank" || account?.subtype === "cash";
  return groups
    .filter((group) => (!section || group.section === section) && (group.id !== BANK_CASH_GROUP_ID || bankOrCash))
    .map((group) => ({ value: group.id, label: group.name, group: accountSectionLabels[group.section] }));
}
