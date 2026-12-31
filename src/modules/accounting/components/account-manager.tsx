"use client";

import { recordNotice } from "@/lib/saved-notice";
import { Fragment, useMemo, useState } from "react";
import Link from "@/components/ui/link";
import { ArrowDown, ArrowUp, ArrowUpDown, BookOpenText, FolderPlus, Pencil, Plus } from "lucide-react";
import { useRouter } from "next/navigation";
import { toast } from "@/lib/toast";
import { Button } from "@/components/ui/button";
import { CheckboxField } from "@/components/ui/checkbox-field";
import { StatusBadge } from "@/components/status-badge";
import { RowHeightButton } from "@/components/columns-dropdown";
import { ListToolbar } from "@/components/list-toolbar";
import { ListRowActions } from "@/components/list-row-actions";
import { RowActiveMenuItem } from "@/components/batch/row-active-menu-item";
import { useTableDensity } from "@/components/use-table-density";
import { DialogContent, DialogRoot, DialogTitle } from "@/components/ui/dialog";
import { DropdownMenuItem } from "@/components/ui/dropdown-menu";
import { useConfirmDialog } from "@/components/ui/confirm-dialog";
import { Input } from "@/components/ui/input";
import { isRowOpenClick } from "@/components/ui/data-table";
import { Label } from "@/components/ui/label";
import { moveBesideShown } from "@/components/reorder-list-model";
import { SmoothRows } from "@/components/smooth-order";
import { LaterBalance } from "@/components/later-balance";
import { formatMoney } from "@/core/format";
import type { BatchActionResult } from "@/modules/shared/batch";
import { addMinor } from "../calculations/money";
import type { AccountInput } from "../account-input";
import {
  accountSectionLabels,
  accountSections,
  arrangeByGroups,
  BANK_CASH_GROUP_ID,
  sectionOfAccount,
  stillOnAccount,
  type AccountSection,
  type AccountSubtype,
  type AccountType,
  type ArrangedGroup,
  type ChartGroup,
} from "../chart-layout";
import { deleteAccountAction, deleteAccountGroupAction, reorderChartAction, saveAccountAction, saveAccountGroupAction } from "../actions";
import { ChartArrangeDialog, type ArrangeGroup, type ChartReorder } from "./chart-arrange-dialog";
import { FormError } from "@/components/form-error";
import { Select } from "@/components/ui/select";
import { useActionPermission } from "@/components/permissions-provider";
import { fieldErrorProps } from "@/lib/form-errors";
import { saveAnswer } from "@/lib/action-result";

type AccountRow = {
  id: string;
  name: string;
  type: AccountType;
  subtype: AccountSubtype;
  groupId: string | null;
  sortOrder: number;
  isSystem: boolean;
  isActive: boolean;
  /** It belongs to an account under Accounts, where it is switched on and off and deleted. */
  moneyAccount?: boolean;
  /** Why it can't be deleted ("it has transactions"), or null. */
  inUse?: string | null;
  /** Built in for something the business doesn't use: folded away. */
  unused?: boolean;
  /** Up to today. */
  balanceMinor?: number;
  /** What the entries dated ahead add to it. */
  laterMinor?: number;
};

type GroupDraft = { id: string | null; name: string; section: AccountSection };

const ACCOUNT_NOUN = { one: "account", many: "accounts" };

/** The chart's two panes, as in Manager: balance sheet sections, then profit and loss sections. */
const PANES: { title: string; sections: AccountSection[] }[] = [
  { title: "Balance sheet", sections: ["asset", "liability", "equity"] },
  { title: "Profit and loss", sections: ["income", "cost_of_sales", "expense"] },
];

const SECTION_OPTIONS = accountSections.map((section) => ({ value: section, label: accountSectionLabels[section] }));

const balanceOf = (account: AccountRow) => account.balanceMinor ?? 0;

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
  const router = useRouter();
  const { density } = useTableDensity();
  const canEdit = useActionPermission("edit");
  const canViewReports = useActionPermission("view", "financials");
  const hasAccountMenu = canEdit || canViewReports;
  const { ask, dialog: confirmDialog } = useConfirmDialog();
  const [editing, setEditing] = useState<AccountRow | null | undefined>(undefined);
  const [values, setValues] = useState<AccountInput>(emptyAccount);
  const [errors, setErrors] = useState<Record<string, string[]>>({});
  const [serverError, setServerError] = useState("");
  const [pending, setPending] = useState(false);
  const [groupDraft, setGroupDraft] = useState<GroupDraft | null>(null);
  const [groupErrors, setGroupErrors] = useState<Record<string, string[]>>({});
  const [groupError, setGroupError] = useState("");
  const [arranging, setArranging] = useState(false);
  const [hideZero, setHideZero] = useState(false);
  const [showUnused, setShowUnused] = useState(false);
  const unusedCount = accounts.filter((account) => account.unused).length;

  const arranged = useMemo(() => arrangeByGroups(accounts, groups), [accounts, groups]);

  /**
   * Every account of a group in its order, as the server checks it: the
   * group's listed rows, then any that sit in it but show under "Other".
   */
  const accountOrderOf = useMemo(() => {
    const orders = new Map<string, string[]>();
    for (const group of arranged) if (group.id) orders.set(group.id, group.rows.map((row) => row.id));
    for (const account of accounts) {
      if (!account.groupId) continue;
      const order = orders.get(account.groupId);
      if (order && !order.includes(account.id)) order.push(account.id);
    }
    return (groupId: string) => orders.get(groupId) ?? [];
  }, [arranged, accounts]);

  const shownAccounts = useMemo(
    () => new Set(accounts.filter((account) => (showUnused || !account.unused) && (!hideZero || balanceOf(account) !== 0 || account.laterMinor)).map((account) => account.id)),
    [accounts, hideZero, showUnused],
  );
  const isGroupShown = (group: ArrangedGroup<AccountRow>) => (group.rows.length ? group.rows.some((row) => shownAccounts.has(row.id)) : !hideZero);
  const shownGroups = new Set(arranged.filter((group) => group.id && isGroupShown(group)).map((group) => group.id as string));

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
    const result = await saveAnswer(saveAccountAction(businessId, editing?.id ?? null, values));
    setPending(false);
    setErrors(result.fieldErrors ?? {});
    if (result.error) return setServerError(result.error);
    setEditing(undefined);
    toast.success(recordNotice("Account", !editing));
    router.refresh();
  }

  /** The row menu's Activate / Deactivate: the dialog's save with only "Active" changed. */
  async function setActive(account: AccountRow, active: boolean): Promise<BatchActionResult> {
    const result = await saveAnswer(saveAccountAction(businessId, account.id, { name: account.name, groupId: account.groupId ?? "", isActive: active }));
    return result.error
      ? { successCount: 0, failedCount: 1, errors: [{ id: account.id, number: account.name, error: result.error }] }
      : { successCount: 1, failedCount: 0, errors: [] };
  }

  function confirmDeleteAccount(account: AccountRow) {
    if (account.inUse) {
      const left = stillOnAccount(account, balanceOf(account), currency);
      // Neither deleting nor switching off is possible yet: only say what to do.
      if (left) return ask({ title: `${account.name} can’t be deleted`, description: left, tone: "warning" });
      ask({
        title: `${account.name} can’t be deleted`,
        description: `${account.inUse.charAt(0).toUpperCase()}${account.inUse.slice(1)}. Make it inactive instead.`,
        confirmLabel: "Make inactive",
        tone: "warning",
        onConfirm: async () => {
          const result = await saveAnswer(saveAccountAction(businessId, account.id, { name: account.name, groupId: account.groupId ?? "", isActive: false }));
          if (result.error) throw new Error(result.error);
          toast.success("Account deactivated");
          router.refresh();
        },
      });
      return;
    }
    ask({
      title: `Delete ${account.name}?`,
      confirmLabel: "Delete account",
      tone: "danger",
      onConfirm: async () => {
        const result = await saveAnswer(deleteAccountAction(businessId, account.id));
        if (result.error) throw new Error(result.error);
        toast.success("Account deleted");
        router.refresh();
      },
    });
  }

  function openGroupEditor(group?: { id: string; name: string; section: AccountSection }) {
    setGroupDraft(group ? { id: group.id, name: group.name, section: group.section } : { id: null, name: "", section: "expense" });
    setGroupErrors({});
    setGroupError("");
  }

  async function saveGroup() {
    if (!groupDraft) return;
    setPending(true);
    setGroupError("");
    const input = groupDraft.id ? { name: groupDraft.name } : { name: groupDraft.name, section: groupDraft.section };
    const result = await saveAnswer(saveAccountGroupAction(businessId, groupDraft.id, input));
    setPending(false);
    setGroupErrors(result.fieldErrors ?? {});
    if (result.error) return setGroupError(result.error);
    toast.success(recordNotice("Group", !groupDraft.id));
    setGroupDraft(null);
    router.refresh();
  }

  function confirmDeleteGroup(group: { id: string; name: string }) {
    ask({
      title: `Delete ${group.name}?`,
      confirmLabel: "Delete group",
      tone: "danger",
      onConfirm: async () => {
        const result = await saveAnswer(deleteAccountGroupAction(businessId, group.id));
        if (result.error) throw new Error(result.error);
        toast.success("Group deleted");
        router.refresh();
      },
    });
  }

  /** Saves new orders one list at a time; a refusal (the chart changed meanwhile) shows and reloads the chart. */
  async function saveOrders(changes: ChartReorder[]) {
    setPending(true);
    for (const change of changes) {
      const result = await saveAnswer(reorderChartAction(businessId, change));
      if (result.error) {
        setPending(false);
        setArranging(false);
        toast.error(result.error);
        router.refresh();
        return false;
      }
    }
    setPending(false);
    if (changes.length) router.refresh();
    return true;
  }

  async function saveArrangement(changes: ChartReorder[]) {
    if (!(await saveOrders(changes))) return;
    setArranging(false);
    if (changes.length) toast.success("Chart arranged");
  }

  function moveGroup(group: { id: string; section: AccountSection }, direction: "up" | "down") {
    const order = arranged.filter((entry) => entry.section === group.section && entry.id).map((entry) => entry.id as string);
    const next = moveBesideShown(order, group.id, direction, shownGroups);
    if (next) void saveOrders([{ groups: next }]);
  }

  function moveAccount(account: AccountRow, direction: "up" | "down") {
    if (!account.groupId) return;
    const next = moveBesideShown(accountOrderOf(account.groupId), account.id, direction, shownAccounts);
    if (next) void saveOrders([{ accounts: { groupId: account.groupId, ids: next } }]);
  }

  const accountNames = new Map(accounts.map((account) => [account.id, account.name]));
  const arrangeGroups: ArrangeGroup[] = arranged
    .filter((group): group is ArrangedGroup<AccountRow> & { id: string } => Boolean(group.id))
    .map((group) => ({
      id: group.id,
      name: group.name,
      section: group.section,
      accounts: accountOrderOf(group.id).map((id) => ({ id, name: accountNames.get(id) ?? id })),
    }));

  function moveItems(canUp: boolean, canDown: boolean, onMove: (direction: "up" | "down") => void) {
    return (
      <>
        <DropdownMenuItem permission="edit" disabled={!canUp || pending} onSelect={() => onMove("up")}>
          <ArrowUp className="size-4 text-muted-foreground" /> Move up
        </DropdownMenuItem>
        <DropdownMenuItem permission="edit" disabled={!canDown || pending} onSelect={() => onMove("down")}>
          <ArrowDown className="size-4 text-muted-foreground" /> Move down
        </DropdownMenuItem>
      </>
    );
  }

  function renderGroup(group: ArrangedGroup<AccountRow>, sectionGroups: ArrangedGroup<AccountRow>[]) {
    const rows = group.rows.filter((row) => shownAccounts.has(row.id));
    const subtotal = addMinor(group.rows.map(balanceOf));
    const realGroups = sectionGroups.filter((entry) => entry.id);
    const position = realGroups.indexOf(group);
    const groupId = group.id;
    const ledgerHref = (account: AccountRow) => `/b/${businessId}/reports/general-ledger?accountId=${account.id}`;
    return (
      <Fragment key={groupId ?? `other-${group.section}`}>
        <tr data-group-row={group.name}>
          <th scope="row">{group.name}</th>
          <td className="money text-right font-semibold">{formatMoney(subtotal, currency)}</td>
          <td className="text-right">
            {groupId ? (
              <ListRowActions
                className="row-actions"
                name={group.name}
                onDelete={() => confirmDeleteGroup({ id: groupId, name: group.name })}
                deletePermission="delete"
                canDelete={!accounts.some((account) => account.groupId === groupId)}
                reserveMenuSpace={canEdit}
                menu={canEdit ? (
                  <>
                    <DropdownMenuItem permission="edit" onSelect={() => openGroupEditor({ id: groupId, name: group.name, section: group.section })}>
                      <Pencil className="size-4 text-muted-foreground" /> Rename
                    </DropdownMenuItem>
                    {moveItems(
                      realGroups.slice(0, position).some((entry) => shownGroups.has(entry.id as string)),
                      realGroups.slice(position + 1).some((entry) => shownGroups.has(entry.id as string)),
                      (direction) => moveGroup({ id: groupId, section: group.section }, direction),
                    )}
                  </>
                ) : null}
              />
            ) : null}
          </td>
        </tr>
        {rows.map((account, index) => (
          <tr
            key={account.id}
            data-account-row={account.name}
            className={canViewReports ? "cursor-pointer" : undefined}
            onClick={canViewReports ? (event) => { if (isRowOpenClick(event)) router.push(ledgerHref(account)); } : undefined}
          >
            <td>
              <span className="flex items-center gap-2 pl-5">
                {canViewReports
                  ? <Link href={ledgerHref(account)} className="font-medium text-primary hover:underline">{account.name}</Link>
                  : <span className="font-medium">{account.name}</span>}
                {!account.isActive && <StatusBadge status="inactive" />}
              </span>
            </td>
            <td className="money text-right">
              <Link
                href={ledgerHref(account)}
                className="tabular font-medium text-primary hover:underline"
                title={`Open the ledger for ${account.name}`}
              >
                {formatMoney(balanceOf(account), currency)}
              </Link>
              <LaterBalance balanceMinor={balanceOf(account)} laterMinor={account.laterMinor ?? 0} currency={currency} />
            </td>
            <td className="text-right">
              <ListRowActions
                className="row-actions"
                name={account.name}
                onEdit={() => openEditor(account)}
                onDelete={account.isSystem || account.moneyAccount || (account.inUse && (!account.isActive || !canEdit || !groupId)) ? undefined : () => confirmDeleteAccount(account)}
                deletePermission="delete"
                reserveMenuSpace={hasAccountMenu}
                menu={hasAccountMenu ? (
                  <>
                    <DropdownMenuItem permission="view" permissionModule="financials" asChild>
                      <Link href={ledgerHref(account)}>
                        <BookOpenText className="size-4 text-muted-foreground" /> General ledger
                      </Link>
                    </DropdownMenuItem>
                    {groupId && moveItems(index > 0, index < rows.length - 1, (direction) => moveAccount(account, direction))}
                    {!account.isSystem && !account.moneyAccount && groupId ? (
                      <RowActiveMenuItem id={account.id} active={account.isActive} noun={ACCOUNT_NOUN} setActive={(_ids, active) => setActive(account, active)} />
                    ) : null}
                  </>
                ) : null}
              />
            </td>
          </tr>
        ))}
      </Fragment>
    );
  }

  return (
    <>
      <ListToolbar>
        <CheckboxField className="text-xs" checked={hideZero} onCheckedChange={(checked) => setHideZero(checked === true)} label="Hide zero balances" />
        {unusedCount > 0 && <CheckboxField className="text-xs" checked={showUnused} onCheckedChange={(checked) => setShowUnused(checked === true)} label={`Show unused accounts (${unusedCount})`} />}
        <div className="ml-auto flex flex-wrap items-center gap-2">
          <RowHeightButton />
          <Button permission="edit" variant="secondary" onClick={() => setArranging(true)}><ArrowUpDown className="size-4" /> Arrange</Button>
          <Button permission="create" variant="secondary" press onClick={() => openGroupEditor()}><FolderPlus className="size-4" /> New group</Button>
          <Button permission="create" onClick={() => openEditor()}><Plus className="size-4" /> New account</Button>
        </div>
      </ListToolbar>
      <div className="grid items-start gap-5 lg:grid-cols-2">
        {PANES.map((pane) => (
          <section key={pane.title} className="data-panel" aria-labelledby={`chart-pane-${pane.sections[0]}`}>
            <div className="flex h-11 items-center border-b border-border bg-surface px-4">
              <h2 id={`chart-pane-${pane.sections[0]}`} className="text-sm font-semibold">{pane.title}</h2>
            </div>
            <table className="data-table" data-density={density}>
              <thead>
                <tr>
                  <th scope="col">Account</th>
                  <th scope="col" className="text-right!">Balance</th>
                  <th scope="col" className="w-24"><span className="sr-only">Actions</span></th>
                </tr>
              </thead>
              {pane.sections.map((section) => {
                const sectionGroups = arranged.filter((group) => group.section === section);
                const total = addMinor(sectionGroups.flatMap((group) => group.rows.map(balanceOf)));
                return (
                  <SmoothRows key={section} data-section={section} order={sectionGroups.filter(isGroupShown).map((group) => `${group.id}:${group.rows.filter((row) => shownAccounts.has(row.id)).map((row) => row.id)}`).join("|")}>
                    <tr>
                      <th scope="rowgroup" colSpan={3}>{accountSectionLabels[section]}</th>
                    </tr>
                    {sectionGroups.filter(isGroupShown).map((group) => renderGroup(group, sectionGroups))}
                    <tr data-section-total={section}>
                      <th scope="row">Total {accountSectionLabels[section].toLowerCase()}</th>
                      <td className="money text-right font-semibold">{formatMoney(total, currency)}</td>
                      <td />
                    </tr>
                  </SmoothRows>
                );
              })}
            </table>
          </section>
        ))}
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
              disabled={Boolean(editing?.isSystem || editing?.moneyAccount)}
              onCheckedChange={(checked) =>
                setValues((current) => ({ ...current, isActive: Boolean(checked) }))
              }
              label="Active"
            />
          </div>
          {serverError && <FormError message={serverError} />}
          <div className="mt-5 flex justify-end gap-2"><Button press variant="ghost" onClick={() => setEditing(undefined)}>Cancel</Button><Button permission={editing ? "edit" : "create"} onClick={save} disabled={pending}>{editing ? "Save changes" : "Save"}</Button></div>
        </DialogContent>
      </DialogRoot>

      <DialogRoot open={groupDraft !== null} onOpenChange={(open) => !open && setGroupDraft(null)}>
        <DialogContent aria-describedby={undefined}>
          <DialogTitle>{groupDraft?.id ? "Rename group" : "New group"}</DialogTitle>
          {groupDraft ? (
            <form className="mt-5 space-y-4" onSubmit={(event) => { event.preventDefault(); void saveGroup(); }}>
              <div className="space-y-1.5"><Label htmlFor="group-name" required>Name</Label><Input id="group-name" value={groupDraft.name} onChange={(event) => setGroupDraft((current) => current && { ...current, name: event.target.value })} {...fieldErrorProps("name", groupErrors.name)} />{groupErrors.name && <p className="field-error">{groupErrors.name[0]}</p>}</div>
              {!groupDraft.id && (
                <div className="space-y-1.5"><Label htmlFor="group-section" required>Section</Label><Select id="group-section" ariaLabel="Section" value={groupDraft.section} onValueChange={(value) => setGroupDraft((current) => current && { ...current, section: value as AccountSection })} options={SECTION_OPTIONS} /></div>
              )}
              {groupError && <FormError message={groupError} />}
              <div className="flex justify-end gap-2"><Button type="button" press variant="ghost" onClick={() => setGroupDraft(null)}>Cancel</Button><Button type="submit" permission={groupDraft.id ? "edit" : "create"} disabled={pending}>{groupDraft.id ? "Save changes" : "Save"}</Button></div>
            </form>
          ) : null}
        </DialogContent>
      </DialogRoot>

      <ChartArrangeDialog
        open={arranging}
        onOpenChange={setArranging}
        sections={accountSections}
        groups={arrangeGroups}
        pending={pending}
        onSave={(changes) => void saveArrangement(changes)}
      />
      {confirmDialog}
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
