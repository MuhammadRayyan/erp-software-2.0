"use client";

import { saveAnswer } from "@/lib/action-result";
import { recordNotice } from "@/lib/saved-notice";
import { useState, type ReactNode } from "react";
import { useRouter } from "next/navigation";
import { ArrowDown, ArrowUp, Plus, Star } from "lucide-react";
import { RowActiveMenuItem } from "@/components/batch/row-active-menu-item";
import type { BatchNoun } from "@/components/batch/use-batch-runner";
import { FormError } from "@/components/form-error";
import { ListRowActions } from "@/components/list-row-actions";
import { useActionPermission } from "@/components/permissions-provider";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { useConfirmDialog } from "@/components/ui/confirm-dialog";
import { DialogContent, DialogRoot, DialogTitle } from "@/components/ui/dialog";
import { isRowOpenClick } from "@/components/ui/data-table";
import { DropdownMenuItem } from "@/components/ui/dropdown-menu";
import { toast } from "@/lib/toast";
import { cn } from "@/lib/cn";
import type { BatchActionResult } from "@/modules/shared/batch";

type Result = { error?: string };

export interface SettingsListRow {
  title: ReactNode;
  /** One short line under the title (e.g. "30 days from invoice date"). */
  description?: ReactNode;
  /** Extra badges after the built-in Default / Inactive ones. */
  badges?: ReactNode;
}

export interface SettingsListEditor<T, D> {
  /** The draft for a new item. */
  empty: () => D;
  /** Whether an existing item has anything to edit (default: yes). */
  canEdit?: boolean;
  /** The draft for editing an existing item. */
  fromItem: (item: T) => D;
  /** The dialog's fields. */
  render: (draft: D, setDraft: (update: (current: D) => D) => void, context: { isNew: boolean }) => ReactNode;
  /** Returns an error message to show instead of saving. */
  validate?: (draft: D) => string | undefined;
  save: (draft: D, id: string | null) => Promise<Result>;
  dialogClassName?: string;
}

/**
 * The one way settings lists are edited: an Add button, one row per item with
 * Default / Inactive badges, visible Edit and Delete buttons, a "⋯" menu for
 * the rest (Make default, Move, Activate / Deactivate) and an Add / Edit
 * dialog. Clicking a row opens it too. Each list supplies only its own fields
 * and actions; unsupported actions are left out.
 */
export function SettingsListManager<T, D>({
  items,
  getId,
  getName,
  noun,
  row,
  editor,
  isDefault,
  makeDefault,
  isActive,
  setActive,
  move,
  remove,
}: {
  items: T[];
  getId: (item: T) => string;
  getName: (item: T) => string;
  noun: BatchNoun;
  row: (item: T) => SettingsListRow;
  editor: SettingsListEditor<T, D>;
  isDefault?: (item: T) => boolean;
  makeDefault?: (item: T) => Promise<Result>;
  isActive?: (item: T) => boolean;
  setActive?: (ids: string[], active: boolean) => Promise<BatchActionResult>;
  move?: (item: T, direction: "up" | "down") => Promise<Result>;
  remove?: { run: (item: T) => Promise<Result>; description: (item: T) => string; /** Without it every item has Delete. */ can?: (item: T) => boolean };
}) {
  const router = useRouter();
  const canEdit = useActionPermission("edit");
  const [editing, setEditing] = useState<{ id: string | null; draft: D } | null>(null);
  const [error, setError] = useState("");
  const [pending, setPending] = useState(false);
  const { ask, dialog } = useConfirmDialog();
  const capitalized = noun.one.charAt(0).toUpperCase() + noun.one.slice(1);

  async function run(action: () => Promise<Result>, success?: string) {
    setPending(true);
    const result = await saveAnswer(action());
    setPending(false);
    if (result.error) {
      toast.error(result.error);
      return;
    }
    if (success) toast.success(success);
    router.refresh();
  }

  function open(item: T | null) {
    setError("");
    setEditing(item ? { id: getId(item), draft: editor.fromItem(item) } : { id: null, draft: editor.empty() });
  }

  async function save() {
    if (!editing) return;
    const invalid = editor.validate?.(editing.draft);
    if (invalid) {
      setError(invalid);
      return;
    }
    setPending(true);
    setError("");
    const result = await editor.save(editing.draft, editing.id);
    setPending(false);
    if (result.error) {
      setError(result.error);
      return;
    }
    toast.success(recordNotice(capitalized, !editing.id));
    setEditing(null);
    router.refresh();
  }

  return (
    <div className="space-y-4">
      <div className="flex justify-end">
        <Button permission="edit" onClick={() => open(null)}>
          <Plus className="size-4" /> Add {noun.one}
        </Button>
      </div>

      <div className="overflow-hidden rounded-lg border border-border bg-surface-raised shadow-sm">
        {items.length === 0 ? (
          <div className="p-8 text-center text-sm text-muted-foreground">No {noun.many} yet.</div>
        ) : (
          <ul className="divide-y divide-border">
            {items.map((item, index) => {
              const { title, description, badges } = row(item);
              const name = getName(item);
              const active = isActive ? isActive(item) : true;
              const isDefaultItem = isDefault?.(item) ?? false;
              const canMakeDefault = Boolean(makeDefault) && !isDefaultItem && active;
              const menu =
                canEdit && (canMakeDefault || move || setActive) ? (
                  <>
                    {makeDefault && canMakeDefault ? (
                      <DropdownMenuItem onSelect={() => void run(() => makeDefault(item), "Default changed")}>
                        <Star className="size-4 text-muted-foreground" /> Make default
                      </DropdownMenuItem>
                    ) : null}
                    {move ? (
                      <>
                        <DropdownMenuItem disabled={index === 0} onSelect={() => void run(() => move(item, "up"))}>
                          <ArrowUp className="size-4 text-muted-foreground" /> Move up
                        </DropdownMenuItem>
                        <DropdownMenuItem disabled={index === items.length - 1} onSelect={() => void run(() => move(item, "down"))}>
                          <ArrowDown className="size-4 text-muted-foreground" /> Move down
                        </DropdownMenuItem>
                      </>
                    ) : null}
                    {setActive ? <RowActiveMenuItem id={getId(item)} active={active} noun={noun} setActive={setActive} /> : null}
                  </>
                ) : null;
              const opens = canEdit && editor.canEdit !== false;
              return (
                <li
                  key={getId(item)}
                  data-settings-row={name}
                  className={cn("flex items-center gap-3 px-4 py-3 transition-colors duration-100", opens && "cursor-pointer hover:bg-surface-muted/60")}
                  onClick={opens ? (event) => { if (isRowOpenClick(event)) open(item); } : undefined}
                >
                  <div className={cn("min-w-0 flex-1", !active && "opacity-60")}>
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-sm font-medium text-foreground">{title}</span>
                      {isDefaultItem && active ? <Badge tone="info" className="text-xs">Default</Badge> : null}
                      {!active ? <Badge tone="neutral" className="text-xs">Inactive</Badge> : null}
                      {badges}
                    </div>
                    {description ? <p className="mt-0.5 truncate text-[13px] text-muted-foreground">{description}</p> : null}
                  </div>
                  <ListRowActions
                    name={name}
                    disabled={pending}
                    onEdit={opens ? () => open(item) : undefined}
                    onDelete={
                      remove && (remove.can?.(item) ?? true)
                        ? () =>
                            ask({
                              title: `Delete ${name}?`,
                              description: remove.description(item),
                              confirmLabel: `Delete ${noun.one}`,
                              tone: "danger",
                              onConfirm: async () => {
                                await run(() => remove.run(item), `${capitalized} deleted`);
                              },
                            })
                        : undefined
                    }
                    menu={menu}
                    reserveMenuSpace={canEdit && Boolean(makeDefault || move || setActive)}
                  />
                </li>
              );
            })}
          </ul>
        )}
      </div>

      <DialogRoot open={editing !== null} onOpenChange={(value) => !value && setEditing(null)}>
        <DialogContent className={editor.dialogClassName ?? "max-w-lg"}>
          <DialogTitle>{editing?.id ? `Edit ${noun.one}` : `New ${noun.one}`}</DialogTitle>
          {editing ? (
            <div className="mt-5 space-y-4">
              {editor.render(
                editing.draft,
                (update) => setEditing((current) => (current ? { ...current, draft: update(current.draft) } : current)),
                { isNew: editing.id === null },
              )}
            </div>
          ) : null}
          {error ? <FormError message={error} /> : null}
          <div className="mt-5 flex justify-end gap-2">
            <Button press variant="ghost" onClick={() => setEditing(null)}>Cancel</Button>
            <Button permission="edit" onClick={save} disabled={pending}>{editing?.id ? "Save changes" : `Add ${noun.one}`}</Button>
          </div>
        </DialogContent>
      </DialogRoot>
      {dialog}
    </div>
  );
}
