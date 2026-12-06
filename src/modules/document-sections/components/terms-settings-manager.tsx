"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { ArrowDown, ArrowUp, MoreHorizontal, Pencil, Plus, Trash2 } from "lucide-react";
import { RowActiveMenuItem } from "@/components/batch/row-active-menu-item";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { useConfirmDialog } from "@/components/ui/confirm-dialog";
import { DialogContent, DialogRoot, DialogTitle } from "@/components/ui/dialog";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { FormError } from "@/components/form-error";
import { useActionPermission } from "@/components/permissions-provider";
import { toast } from "@/lib/toast";
import { cn } from "@/lib/cn";
import { richDocFirstLine, type RichDoc } from "../rich-text";
import type { TermsSectionSetting } from "../terms-settings-service";
import { batchSetTermsSectionSettingsActiveAction, deleteTermsSectionSettingAction, moveTermsSectionSettingAction, saveTermsSectionSettingAction } from "../actions";
import { RichDocField } from "./rich-doc-field";

type Editing = { id: string | null; name: string; defaultBody: RichDoc | null; defaultOn: boolean };

/** Settings → Document defaults → Terms & conditions: the sections every document can add. */
export function TermsSettingsManager({ businessId, sections }: { businessId: string; sections: TermsSectionSetting[] }) {
  const router = useRouter();
  const canEdit = useActionPermission("edit");
  const [editing, setEditing] = useState<Editing | null>(null);
  const [error, setError] = useState("");
  const [pending, setPending] = useState(false);
  const { ask, dialog } = useConfirmDialog();

  async function run(action: () => Promise<{ error?: string }>, success?: string) {
    setPending(true);
    const result = await action();
    setPending(false);
    if (result.error) {
      toast.error(result.error);
      return false;
    }
    if (success) toast.success(success);
    router.refresh();
    return true;
  }

  async function save() {
    if (!editing) return;
    if (!editing.name.trim()) {
      setError("Enter a name.");
      return;
    }
    setPending(true);
    setError("");
    const result = await saveTermsSectionSettingAction(businessId, editing.id, { name: editing.name, defaultBody: editing.defaultBody, defaultOn: editing.defaultOn });
    setPending(false);
    if (result.error) {
      setError(result.error);
      return;
    }
    toast.success(editing.id ? "Section updated." : "Section added.");
    setEditing(null);
    router.refresh();
  }

  return (
    <div className="space-y-4">
      <div className="flex justify-end">
        <Button permission="edit" onClick={() => { setError(""); setEditing({ id: null, name: "", defaultBody: null, defaultOn: false }); }}>
          <Plus className="size-4" /> Add section
        </Button>
      </div>

      <div className="overflow-hidden rounded-lg border border-border bg-surface shadow-sm">
        {sections.length === 0 ? (
          <div className="p-8 text-center text-sm text-muted-foreground">No sections yet.</div>
        ) : (
          <ul className="divide-y divide-border">
            {sections.map((section, index) => {
              const preview = richDocFirstLine(section.defaultBody);
              return (
                <li key={section.id} className={cn("flex items-center gap-3 px-4 py-3", !section.isActive && "opacity-60")} data-terms-setting={section.name}>
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <button
                        type="button"
                        disabled={!canEdit}
                        onClick={() => { setError(""); setEditing({ id: section.id, name: section.name, defaultBody: section.defaultBody, defaultOn: section.defaultOn }); }}
                        className="text-left text-sm font-semibold text-foreground hover:text-primary disabled:hover:text-foreground"
                      >
                        {section.name}
                      </button>
                      {section.defaultOn && section.isActive ? <Badge tone="info" className="text-xs">Default</Badge> : null}
                      {!section.isActive ? <Badge tone="neutral" className="text-xs">Inactive</Badge> : null}
                    </div>
                    {preview ? <p className="mt-0.5 truncate text-xs text-muted-foreground">{preview}</p> : null}
                  </div>
                  <DropdownMenu>
                    <DropdownMenuTrigger asChild>
                      <Button variant="ghost" size="icon" disabled={!canEdit || pending} className="size-7 text-muted-foreground hover:text-foreground" aria-label={`Actions for ${section.name}`}>
                        <MoreHorizontal className="size-4" />
                      </Button>
                    </DropdownMenuTrigger>
                    <DropdownMenuContent align="end" className="w-44">
                      <DropdownMenuItem onSelect={() => { setError(""); setEditing({ id: section.id, name: section.name, defaultBody: section.defaultBody, defaultOn: section.defaultOn }); }}>
                        <Pencil className="size-4" /> Edit
                      </DropdownMenuItem>
                      <DropdownMenuItem disabled={index === 0} onSelect={() => void run(() => moveTermsSectionSettingAction(businessId, section.id, "up"))}>
                        <ArrowUp className="size-4" /> Move up
                      </DropdownMenuItem>
                      <DropdownMenuItem disabled={index === sections.length - 1} onSelect={() => void run(() => moveTermsSectionSettingAction(businessId, section.id, "down"))}>
                        <ArrowDown className="size-4" /> Move down
                      </DropdownMenuItem>
                      <RowActiveMenuItem id={section.id} active={section.isActive} noun={{ one: "section", many: "sections" }} setActive={(ids, value) => batchSetTermsSectionSettingsActiveAction(businessId, ids, value)} />
                      <DropdownMenuSeparator />
                      <DropdownMenuItem
                        permission="delete"
                        className="text-danger focus:text-danger"
                        onSelect={() =>
                          ask({
                            title: `Delete ${section.name}?`,
                            description: "Documents that already include it keep their own copy of the text.",
                            confirmLabel: "Delete section",
                            tone: "danger",
                            onConfirm: async () => {
                              await run(() => deleteTermsSectionSettingAction(businessId, section.id), "Section deleted.");
                            },
                          })
                        }
                      >
                        <Trash2 className="size-4" /> Delete
                      </DropdownMenuItem>
                    </DropdownMenuContent>
                  </DropdownMenu>
                </li>
              );
            })}
          </ul>
        )}
      </div>

      <DialogRoot open={editing !== null} onOpenChange={(open) => !open && setEditing(null)}>
        <DialogContent className="max-w-2xl">
          <DialogTitle>{editing?.id ? "Edit section" : "New section"}</DialogTitle>
          {editing ? (
            <div className="mt-5 space-y-4">
              <div className="space-y-1.5">
                <Label htmlFor="terms-setting-name" required>Name</Label>
                <Input id="terms-setting-name" value={editing.name} maxLength={200} onChange={(event) => setEditing({ ...editing, name: event.target.value })} />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="terms-setting-body">Default text</Label>
                <RichDocField key={editing.id ?? "new"} id="terms-setting-body" ariaLabel="Default text" value={editing.defaultBody} onChange={(defaultBody) => setEditing((current) => (current ? { ...current, defaultBody } : current))} className="[&_.rich-text-content]:min-h-40" />
              </div>
              <label className="flex cursor-pointer items-center gap-2 text-sm">
                <Checkbox checked={editing.defaultOn} onCheckedChange={(checked) => setEditing({ ...editing, defaultOn: checked === true })} />
                <span>Include on new sales documents</span>
              </label>
            </div>
          ) : null}
          {error ? <FormError message={error} /> : null}
          <div className="mt-5 flex justify-end gap-2">
            <Button press variant="ghost" onClick={() => setEditing(null)}>Cancel</Button>
            <Button permission="edit" onClick={save} disabled={pending}>{editing?.id ? "Save changes" : "Add section"}</Button>
          </div>
        </DialogContent>
      </DialogRoot>
      {dialog}
    </div>
  );
}
