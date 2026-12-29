"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { Check, FolderInput, FolderPlus } from "lucide-react";
import { toast } from "@/lib/toast";
import { Button } from "@/components/ui/button";
import { CheckboxField } from "@/components/ui/checkbox-field";
import { DialogContent, DialogRoot, DialogTitle } from "@/components/ui/dialog";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { FormField } from "@/components/ui/form-field";
import { Input } from "@/components/ui/input";
import { SaveBar } from "@/components/ui/save-bar";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { ListRowActions } from "@/components/list-row-actions";
import { ReorderList } from "@/components/reorder-list";
import { useUnsavedChanges } from "@/hooks/use-unsaved-changes";
import {
  APPROVAL_QUEUE_PATH,
  completeNavGroups,
  getNavGroupLabel,
  getNavItemLabel,
  isCustomNavGroup,
  NAV_GROUP_LABEL_MAX,
  nextCustomGroupKey,
  normalizeHiddenNavPaths,
  normalizeNavGroups,
  sameNavGroups,
  type NavCustomization,
  type NavLayoutGroup,
} from "@/components/app-shell/nav-customization";
import { useApprovalPolicy } from "@/components/permissions-provider";
import { sameOrder } from "@/components/reorder-list-model";
import { saveNavCustomizationAction } from "@/modules/preferences/nav-customization-actions";
import { saveAnswer } from "@/lib/action-result";

const moveButtonId = (path: string) => `move-item-${path}`;

/** The sidebar as a list to arrange: tick what shows, put groups and items in order, move items between groups, make own groups. */
export function NavCustomizationForm({
  businessId,
  initial,
  canEdit,
}: {
  businessId: string;
  initial: NavCustomization;
  canEdit: boolean;
}) {
  const router = useRouter();
  const { approvalsEnabled } = useApprovalPolicy();
  // The approval queue can't be arranged while approvals are off; saving puts it back in its default place.
  const isOffered = (path: string) => approvalsEnabled || path !== APPROVAL_QUEUE_PATH;
  const layoutOf = (layout: readonly NavLayoutGroup[] | null) => completeNavGroups(layout).map((group) => ({ ...group, items: group.items.filter(isOffered) }));
  const [saved, setSaved] = useState<NavCustomization>(initial);
  const [hiddenSet, setHiddenSet] = useState<Set<string>>(() => new Set(initial.hiddenPaths));
  const [groups, setGroups] = useState<NavLayoutGroup[]>(() => layoutOf(initial.groups));
  const [saving, setSaving] = useState(false);
  const [groupDraft, setGroupDraft] = useState<{ key: string | null; label: string; error?: string } | null>(null);
  const focusItem = useRef<string | null>(null);

  // An item moved to another group is drawn anew there: keep keyboard focus on it.
  useEffect(() => {
    if (!focusItem.current) return;
    document.getElementById(moveButtonId(focusItem.current))?.focus();
    focusItem.current = null;
  }, [groups]);

  const hiddenPaths = useMemo(() => normalizeHiddenNavPaths([...hiddenSet]), [hiddenSet]);
  const hiddenCount = hiddenPaths.filter(isOffered).length;
  const totalCount = groups.reduce((count, group) => count + group.items.length, 0);
  const isDefaultLayout = normalizeNavGroups(groups) === null;
  const dirty = !sameOrder(hiddenPaths, saved.hiddenPaths) || !sameNavGroups(groups, layoutOf(saved.groups));
  useUnsavedChanges(dirty);

  const setShown = (paths: readonly string[], shown: boolean) => {
    setHiddenSet((prev) => {
      const next = new Set(prev);
      for (const path of paths) {
        if (shown) next.delete(path);
        else next.add(path);
      }
      return next;
    });
  };

  const reorderGroups = (order: string[]) => {
    if (!canEdit) return;
    setGroups((current) => order.flatMap((key) => current.find((group) => group.key === key) ?? []));
  };

  const reorderItems = (key: string, items: string[]) => {
    if (!canEdit) return;
    setGroups((current) => current.map((group) => (group.key === key ? { ...group, items } : group)));
  };

  const moveToGroup = (path: string, key: string) => {
    focusItem.current = path;
    setGroups((current) => current.map((group) => {
      if (group.key === key) return { ...group, items: [...group.items, path] };
      return group.items.includes(path) ? { ...group, items: group.items.filter((item) => item !== path) } : group;
    }));
  };

  // Its items go back to their default groups.
  const deleteGroup = (key: string) => setGroups((current) => layoutOf(current.filter((group) => group.key !== key)));

  const saveGroup = () => {
    if (!groupDraft) return;
    const label = groupDraft.label.trim();
    const taken = groups.some((group) => group.key !== groupDraft.key && getNavGroupLabel(group).toLowerCase() === label.toLowerCase());
    if (!label || taken) {
      setGroupDraft({ ...groupDraft, error: label ? "Another group has this name" : "Enter a name" });
      return;
    }
    setGroups((current) => groupDraft.key
      ? current.map((group) => (group.key === groupDraft.key ? { ...group, label } : group))
      : [...current, { key: nextCustomGroupKey(current), label, items: [] }]);
    setGroupDraft(null);
  };

  const showSaved = (customization: NavCustomization) => {
    setHiddenSet(new Set(customization.hiddenPaths));
    setGroups(layoutOf(customization.groups));
  };

  const handleSave = async () => {
    if (!canEdit || saving) return;
    setSaving(true);
    try {
      const result = await saveAnswer(saveNavCustomizationAction(businessId, { hiddenPaths, groups }));
      if (result.error) {
        toast.error(result.error);
        return;
      }
      const next = result.saved ?? { hiddenPaths, groups };
      setSaved(next);
      showSaved(next);
      toast.success("Menu saved");
      router.refresh();
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="max-w-2xl space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-border bg-surface-raised px-4 py-3">
        <div className="flex items-center gap-2 text-sm text-muted-foreground">
          <Check className="size-4 text-primary" />
          <span>
            <strong className="font-semibold text-foreground">{totalCount - hiddenCount}</strong> of{" "}
            <strong className="font-semibold text-foreground">{totalCount}</strong> sections visible in
            navigation
          </span>
        </div>
        {canEdit && (
          <div className="flex flex-wrap items-center gap-2">
            {hiddenCount > 0 && (
              <Button type="button" variant="secondary" size="sm" disabled={saving} onClick={() => setHiddenSet(new Set())}>
                Show all
              </Button>
            )}
            {(hiddenCount > 0 || !isDefaultLayout) && (
              <Button type="button" variant="secondary" size="sm" disabled={saving} onClick={() => showSaved({ hiddenPaths: [], groups: null })}>
                Reset
              </Button>
            )}
            <Button type="button" variant="secondary" size="sm" disabled={saving} onClick={() => setGroupDraft({ key: null, label: "" })}>
              <FolderPlus className="size-4" /> New group
            </Button>
          </div>
        )}
      </div>

      <fieldset disabled={!canEdit} className="min-w-0 rounded-lg border border-border bg-surface-raised p-3">
        <ReorderList
          items={groups.map((group) => ({ id: group.key, label: getNavGroupLabel(group) }))}
          ariaLabel="Menu groups"
          onReorder={reorderGroups}
          className="space-y-3"
          rowClassName="h-9"
          itemProps={(item) => ({ "data-nav-group": item.label })}
          renderItem={({ id, label }) => {
            const group = groups.find((entry) => entry.key === id);
            if (!group) return null;
            const visible = group.items.filter((path) => !hiddenSet.has(path)).length;
            return (
              <>
                <CheckboxField
                  id={`customize-group-${id}`}
                  className="min-w-0 flex-1"
                  checked={visible > 0 && visible < group.items.length ? "indeterminate" : visible > 0}
                  disabled={!canEdit || !group.items.length}
                  onCheckedChange={() => setShown(group.items, visible === 0)}
                  label={<span className="line-clamp-1 font-semibold break-all">{label}</span>}
                />
                {isCustomNavGroup(id) && canEdit ? (
                  <ListRowActions
                    name={label}
                    onEdit={() => setGroupDraft({ key: id, label })}
                    onDelete={() => deleteGroup(id)}
                  />
                ) : null}
                <span className="shrink-0 text-xs text-muted-foreground tabular-nums">
                  {visible}/{group.items.length}
                </span>
              </>
            );
          }}
          renderBelow={({ id, label }) => {
            const group = groups.find((entry) => entry.key === id);
            if (!group?.items.length) return null;
            return (
              <ReorderList
                items={group.items.map((path) => ({ id: path, label: getNavItemLabel(path) }))}
                ariaLabel={`${label} items`}
                className="ml-6"
                onReorder={(order) => reorderItems(id, order)}
                itemProps={(item) => ({ "data-nav-item": item.id })}
                renderItem={(item) => {
                  const shown = !hiddenSet.has(item.id);
                  return (
                    <>
                      <CheckboxField
                        id={`customize-item-${item.id}`}
                        className="min-w-0 flex-1"
                        checked={shown}
                        disabled={!canEdit}
                        onCheckedChange={() => setShown([item.id], !shown)}
                        label={<span className={shown ? "" : "text-muted-foreground line-through"}>{item.label}</span>}
                      />
                      {canEdit ? (
                        <MoveToGroupMenu
                          path={item.id}
                          name={item.label}
                          groups={groups.filter((entry) => entry.key !== id)}
                          onMove={(key) => moveToGroup(item.id, key)}
                        />
                      ) : null}
                    </>
                  );
                }}
              />
            );
          }}
        />
      </fieldset>

      {canEdit ? <SaveBar dirty={dirty} saving={saving} onSave={handleSave} onDiscard={() => showSaved(saved)} /> : null}

      <DialogRoot open={groupDraft !== null} onOpenChange={(open) => !open && setGroupDraft(null)}>
        <DialogContent aria-describedby={undefined}>
          <DialogTitle>{groupDraft?.key ? "Rename group" : "New group"}</DialogTitle>
          {groupDraft ? (
            <form className="mt-5 space-y-4" onSubmit={(event) => { event.preventDefault(); saveGroup(); }}>
              <FormField label="Name" htmlFor="nav-group-name" required error={groupDraft.error}>
                <Input
                  id="nav-group-name"
                  value={groupDraft.label}
                  maxLength={NAV_GROUP_LABEL_MAX}
                  onChange={(event) => setGroupDraft({ key: groupDraft.key, label: event.target.value })}
                />
              </FormField>
              <div className="flex justify-end gap-2">
                <Button type="button" press variant="ghost" onClick={() => setGroupDraft(null)}>Cancel</Button>
                <Button type="submit">{groupDraft.key ? "Rename group" : "Add group"}</Button>
              </div>
            </form>
          ) : null}
        </DialogContent>
      </DialogRoot>
    </div>
  );
}

function MoveToGroupMenu({ path, name, groups, onMove }: { path: string; name: string; groups: NavLayoutGroup[]; onMove: (key: string) => void }) {
  return (
    <DropdownMenu>
      <Tooltip>
        <TooltipTrigger asChild>
          <DropdownMenuTrigger asChild>
            <Button id={moveButtonId(path)} type="button" variant="ghost" size="icon" className="size-7 text-muted-foreground hover:text-foreground" aria-label={`Move ${name} to another group`}>
              <FolderInput className="size-4" />
            </Button>
          </DropdownMenuTrigger>
        </TooltipTrigger>
        <TooltipContent>Move to group</TooltipContent>
      </Tooltip>
      <DropdownMenuContent align="end" className="max-h-80 w-52 overflow-y-auto">
        <DropdownMenuLabel>Move to</DropdownMenuLabel>
        {groups.map((group) => (
          <DropdownMenuItem key={group.key} onSelect={() => onMove(group.key)}>
            <span className="truncate">{getNavGroupLabel(group)}</span>
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
