"use client";

import { saveAnswer } from "@/lib/action-result";
import { recordNotice } from "@/lib/saved-notice";
import { useMemo, useState, type FormEvent, type ReactNode } from "react";
import { useRouter } from "next/navigation";
import { Plus } from "lucide-react";
import { RowActiveMenuItem } from "@/components/batch/row-active-menu-item";
import type { BatchNoun } from "@/components/batch/use-batch-runner";
import { EmptyState } from "@/components/empty-state";
import { FormError } from "@/components/form-error";
import { ListRowActions } from "@/components/list-row-actions";
import { PageHeader } from "@/components/page-header";
import { useActionPermission } from "@/components/permissions-provider";
import type { SettingsListEditor } from "@/components/settings-list-manager";
import { SimpleList, type SimpleListFilter } from "@/components/simple-list";
import { ActiveBadge } from "@/components/status-badge";
import { Button } from "@/components/ui/button";
import { useConfirmDialog } from "@/components/ui/confirm-dialog";
import { DialogContent, DialogRoot, DialogTitle } from "@/components/ui/dialog";
import type { ColumnVisibility } from "@/components/use-column-visibility";
import type { CsvColumn } from "@/lib/export-csv";
import { toast } from "@/lib/toast";
import type { BatchActionResult } from "@/modules/shared/batch";

type SetupRow = { id: string; name: string; isActive: boolean };
const statusOf = (row: SetupRow) => (row.isActive ? "active" : "inactive");
const STATUS_FILTER: SimpleListFilter<SetupRow> = {
  key: "status", label: "Status", all: "All statuses", options: ["active", "inactive"].map((value) => ({ value, label: value === "active" ? "Active" : "Inactive" })), matches: (row, value) => statusOf(row) === value,
};
const NO_FILTERS: never[] = [];

/** Payslip items and departments: the page's title, its "New" button, the list, and the small dialog a row opens. */
export function PayrollSetupTable<T extends SetupRow, D>({ businessId, title, storageKey, serverSnapshot, noun, rows, columns, searchText, filters = NO_FILTERS, csv, minWidth, editor, setActive, menu, remove, canRemove }: {
  businessId: string;
  title: string;
  storageKey: string;
  serverSnapshot?: ColumnVisibility;
  noun: BatchNoun;
  rows: T[];
  /** The ones between Name and Status. */
  columns: any[];
  searchText: (row: T) => string;
  filters?: SimpleListFilter<T>[];
  csv: CsvColumn<T>[];
  minWidth: string;
  editor: Pick<SettingsListEditor<T, D>, "empty" | "fromItem" | "render" | "save"> & { validate: (draft: D) => string | undefined };
  setActive: (ids: string[], active: boolean) => Promise<BatchActionResult>;
  /** Menu items before Activate / Deactivate. */
  menu?: (row: T) => ReactNode;
  remove: (row: T) => Promise<{ error?: string }>;
  canRemove?: (row: T) => boolean;
}) {
  const router = useRouter();
  const canEdit = useActionPermission("edit");
  const [editing, setEditing] = useState<{ id: string | null; draft: D } | null>(null);
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const { ask, dialog } = useConfirmDialog();
  const allFilters = useMemo(() => [...filters, STATUS_FILTER as unknown as SimpleListFilter<T>], [filters]);

  function open(row: T | null) {
    setError("");
    setEditing(row ? { id: row.id, draft: editor.fromItem(row) } : { id: null, draft: editor.empty() });
  }

  async function save(event: FormEvent) {
    event.preventDefault();
    if (!editing) return;
    const invalid = editor.validate(editing.draft);
    setError(invalid ?? "");
    if (invalid) return;
    setSaving(true);
    const result = await editor.save(editing.draft, editing.id);
    setSaving(false);
    if (result.error) return setError(result.error);
    toast.success(recordNotice(`${noun.one.charAt(0).toUpperCase()}${noun.one.slice(1)}`, !editing.id));
    setEditing(null);
    router.refresh();
  }

  const askToDelete = (row: T) => ask({
    title: `Delete ${row.name}?`,
    description: "This can't be undone.",
    confirmLabel: `Delete ${noun.one}`,
    tone: "danger",
    onConfirm: async () => {
      const result = await saveAnswer(remove(row));
      if (result.error) throw new Error(result.error);
      toast.success(`${row.name} deleted`);
      router.refresh();
    },
  });

  // The row's actions are this component's own functions, so the columns are made on each draw.
  type Cell = { row: { original: T } };
  const allColumns = [
    { accessorKey: "name", header: "Name", enableHiding: false, meta: { className: "font-medium" } },
    ...columns,
    { id: "status", accessorFn: statusOf, header: "Status", cell: ({ row: { original: row } }: Cell) => <ActiveBadge active={row.isActive} /> },
    {
      id: "actions",
      header: () => <span className="sr-only">Actions</span>,
      enableSorting: false,
      enableHiding: false,
      meta: { className: "w-28 text-right" },
      cell: ({ row: { original: row } }: Cell) => (
        <ListRowActions name={row.name} onEdit={() => open(row)} onDelete={() => askToDelete(row)} deletePermission="delete" canDelete={canRemove?.(row)}
          menu={canEdit ? <>{menu?.(row)}<RowActiveMenuItem id={row.id} active={row.isActive} noun={noun} setActive={setActive} /></> : null} />
      ),
    },
  ];
  const add = <Button permission="create" onClick={() => open(null)}><Plus className="size-4" /> New {noun.one}</Button>;

  return (
    <>
      <PageHeader title={title}>{add}</PageHeader>
      {rows.length ? (
        <SimpleList storageKey={storageKey} businessId={businessId} serverSnapshot={serverSnapshot} rows={rows} columns={allColumns} noun={noun.many} searchText={searchText} filters={allFilters}
          csv={[{ header: "Name", accessorKey: "name" }, ...csv, { header: "Status", accessorFn: (row) => row.isActive ? "Active" : "Inactive" }]} onRowClick={canEdit ? open : undefined} minWidth={minWidth} />
      ) : <EmptyState title={`No ${noun.many} yet`} action={add} />}
      <DialogRoot open={editing !== null} onOpenChange={(value) => !value && setEditing(null)}>
        <DialogContent className="max-w-lg" aria-describedby={undefined}>
          <DialogTitle>{editing?.id ? `Edit ${noun.one}` : `New ${noun.one}`}</DialogTitle>
          {editing && (
            <form onSubmit={save} noValidate>
              <div className="mt-5 space-y-4">
                {editor.render(editing.draft, (update) => setEditing((current) => current && { ...current, draft: update(current.draft) }), { isNew: !editing.id })}
                <FormError message={error} />
              </div>
              <div className="mt-5 flex justify-end gap-2">
                <Button press type="button" variant="ghost" onClick={() => setEditing(null)}>Cancel</Button>
                <Button press type="submit" permission={editing.id ? "edit" : "create"} loading={saving}>{editing.id ? "Save changes" : "Save"}</Button>
              </div>
            </form>
          )}
        </DialogContent>
      </DialogRoot>
      {dialog}
    </>
  );
}
