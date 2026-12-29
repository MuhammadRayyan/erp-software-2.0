"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { Code2, Copy, Lock, Plus, Type } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { ChoiceCard, ChoiceCardGroup } from "@/components/ui/choice-card";
import { Button } from "@/components/ui/button";
import { FormError } from "@/components/form-error";
import { FormField } from "@/components/ui/form-field";
import { Input } from "@/components/ui/input";
import { Select } from "@/components/ui/select";
import { useConfirmDialog } from "@/components/ui/confirm-dialog";
import { DialogContent, DialogRoot, DialogTitle } from "@/components/ui/dialog";
import { DropdownMenuItem } from "@/components/ui/dropdown-menu";
import { isRowOpenClick } from "@/components/ui/data-table";
import { ListRowActions } from "@/components/list-row-actions";
import { cn } from "@/lib/cn";
import { useAccountFeature, useActionPermission } from "@/components/permissions-provider";
import { toast } from "@/lib/toast";
import { createDocumentTemplateAction, deleteDocumentTemplateAction, renameDocumentTemplateAction } from "../actions";
import { TYPE_LABELS } from "../template-labels";
import { DEFAULT_PRESET_KEY, PAGE_PRESETS } from "../layout/parts";
import type { TemplateListEntry } from "../template-service";
import { saveAnswer } from "@/lib/action-result";

/** "All documents" or the document types a template is used for. */
function usedForLabel(documentTypes: string[]) {
  return documentTypes.length ? documentTypes.map((type) => TYPE_LABELS[type] ?? type).join(", ") : "All documents";
}

function defaultLabel(defaultFor: string[]) {
  if (!defaultFor.length) return null;
  return defaultFor.includes("*") ? "Default" : `Default for ${defaultFor.map((type) => (TYPE_LABELS[type] ?? type).toLowerCase()).join(", ")}`;
}

type DialogState = { kind: "new" } | { kind: "clone"; fromId: string } | { kind: "rename"; template: TemplateListEntry } | null;

/** Starting designs of a new template: the page presets, or custom HTML. */
const STARTS = [...PAGE_PRESETS.map((preset) => ({ key: preset.key, label: preset.label })), { key: "custom-html", label: "Custom HTML" }];

/**
 * Settings → PDF templates: the business's templates. The built-in Standard
 * template is locked; others are clones the business edits on their own page.
 */
export function TemplateList({ businessId, templates }: { businessId: string; templates: TemplateListEntry[] }) {
  const router = useRouter();
  const canEdit = useActionPermission("view");
  // Custom HTML belongs to the advanced editor: while the platform admin has it off, HTML templates are not made,
  // copied or edited (they still print, and can be renamed, deleted and set as defaults).
  const htmlOn = useAccountFeature("pdf.advanced_editor");
  const isLockedHtml = (template: TemplateListEntry) => !htmlOn && template.layout === "custom-html";
  const starts = htmlOn ? STARTS : STARTS.filter((start) => start.key !== "custom-html");
  const { ask, dialog: confirmDialog } = useConfirmDialog();
  const [dialog, setDialog] = useState<DialogState>(null);
  const [name, setName] = useState("");
  const [fromId, setFromId] = useState("");
  const [preset, setPreset] = useState(DEFAULT_PRESET_KEY);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  const editHref = (id: string) => `/b/${businessId}/settings/document-templates/${id}`;

  function startNew() {
    setName("");
    setPreset(DEFAULT_PRESET_KEY);
    setError("");
    setDialog({ kind: "new" });
  }

  function startClone(source: TemplateListEntry) {
    setFromId(source.id);
    setName(`${source.name} copy`);
    setError("");
    setDialog({ kind: "clone", fromId: source.id });
  }

  function startRename(template: TemplateListEntry) {
    setName(template.name);
    setError("");
    setDialog({ kind: "rename", template });
  }

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    if (!dialog) return;
    setBusy(true);
    setError("");
    if (dialog.kind !== "rename") {
      const result = await saveAnswer(createDocumentTemplateAction(businessId, dialog.kind === "new" ? { name, preset } : { name, copyFromId: fromId || null }));
      setBusy(false);
      if (result.error || !result.id) return setError(result.error ?? "Could not create the template.");
      setDialog(null);
      toast.success(`Template ${name.trim()} created`);
      router.push(editHref(result.id));
    } else {
      const result = await saveAnswer(renameDocumentTemplateAction(businessId, dialog.template.id, name));
      setBusy(false);
      if (result.error) return setError(result.error);
      setDialog(null);
      toast.success("Template renamed");
      router.refresh();
    }
  }

  function remove(template: TemplateListEntry) {
    const used = template.usedBy ? `${template.usedBy} document${template.usedBy === 1 ? "" : "s"} using it will use the default template instead.` : undefined;
    ask({
      title: `Delete ${template.name}?`,
      description: used,
      confirmLabel: "Delete template",
      tone: "danger",
      onConfirm: async () => {
        const result = await saveAnswer(deleteDocumentTemplateAction(businessId, template.id));
        if (result.error) throw new Error(result.error);
        toast.success(`Template ${template.name} deleted`);
        router.refresh();
      },
    });
  }

  return (
    <div className="space-y-4">
      <div className="flex justify-end">
        <Button onClick={startNew}>
          <Plus className="size-4" /> New template
        </Button>
      </div>

      <div className="overflow-hidden rounded-lg border border-border bg-surface-raised shadow-sm">
        <ul className="divide-y divide-border">
          {templates.map((template) => {
            const isDefault = defaultLabel(template.defaultFor);
            const opens = canEdit && template.canChange && !isLockedHtml(template);
            return (
              <li
                key={template.id}
                data-settings-row={template.name}
                className={cn("flex items-center gap-3 px-4 py-3 transition-colors duration-100", opens && "cursor-pointer hover:bg-surface-muted/60")}
                onClick={opens ? (event) => { if (isRowOpenClick(event)) router.push(editHref(template.id)); } : undefined}
              >
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="flex items-center gap-1.5 text-sm font-medium text-foreground">
                      {template.name}
                      {!template.canChange ? (
                        <Lock className="size-3.5 text-muted-foreground" aria-label={template.isBuiltin ? "Built-in, cannot be edited" : "Created by someone else; clone it to change it"} />
                      ) : null}
                    </span>
                    {isDefault ? <Badge tone="info" className="text-xs">{isDefault}</Badge> : null}
                    {template.isBuiltin ? <Badge tone="neutral" className="text-xs">Built-in</Badge> : null}
                  </div>
                  <p className="mt-0.5 truncate text-[13px] text-muted-foreground">
                    {usedForLabel(template.documentTypes)}
                    {template.layout === "custom-html" ? " · Custom HTML" : ""}
                    {template.usedBy ? ` · ${template.usedBy} document${template.usedBy === 1 ? "" : "s"}` : ""}
                  </p>
                </div>
                <ListRowActions
                  name={template.name}
                  editPermission="view"
                  deletePermission="view"
                  canEdit={template.canChange && !isLockedHtml(template)}
                  canDelete={template.canChange}
                  editHref={editHref(template.id)}
                  onDelete={() => remove(template)}
                  menu={
                    canEdit ? (
                      <>
                        {!isLockedHtml(template) ? (
                          <DropdownMenuItem onSelect={() => startClone(template)}>
                            <Copy className="size-4 text-muted-foreground" /> Clone
                          </DropdownMenuItem>
                        ) : null}
                        {template.canChange ? (
                          <DropdownMenuItem onSelect={() => startRename(template)}>
                            <Type className="size-4 text-muted-foreground" /> Rename
                          </DropdownMenuItem>
                        ) : null}
                      </>
                    ) : null
                  }
                />
              </li>
            );
          })}
        </ul>
      </div>

      <DialogRoot open={dialog !== null} onOpenChange={(open) => (!open && !busy ? setDialog(null) : undefined)}>
        <DialogContent className="max-w-lg">
          <form onSubmit={submit}>
            <DialogTitle>{dialog?.kind === "rename" ? "Rename template" : "New template"}</DialogTitle>
            <div className="mt-5 space-y-4">
              <FormField label="Name" htmlFor="template-name" required>
                <Input id="template-name" value={name} maxLength={60} autoFocus onChange={(event) => setName(event.target.value)} />
              </FormField>
              {dialog?.kind === "new" ? (
                <div className="space-y-1.5">
                  <span className="block text-sm font-medium text-foreground">Starting design</span>
                  <ChoiceCardGroup ariaLabel="Starting design" className="grid-cols-2 gap-2">
                    {starts.map((start) => (
                      <ChoiceCard
                        key={start.key}
                        size="compact"
                        className="px-3 py-2"
                        selected={preset === start.key}
                        onSelect={() => setPreset(start.key)}
                        icon={start.key === "custom-html" ? <Code2 /> : undefined}
                        title={start.label}
                      />
                    ))}
                  </ChoiceCardGroup>
                </div>
              ) : null}
              {dialog?.kind === "clone" ? (
                <FormField label="Copy of" htmlFor="template-from">
                  <Select
                    id="template-from"
                    options={templates.filter((t) => !isLockedHtml(t)).map((t) => ({ value: t.id, label: t.name }))}
                    value={fromId}
                    onValueChange={(next) => next && setFromId(next)}
                    allowClear={false}
                  />
                </FormField>
              ) : null}
            </div>
            {error ? <FormError message={error} /> : null}
            <div className="mt-5 flex justify-end gap-2">
              <Button type="button" press variant="ghost" onClick={() => setDialog(null)} disabled={busy}>
                Cancel
              </Button>
              <Button type="submit" disabled={busy || !name.trim()}>
                {dialog?.kind === "rename" ? "Rename" : "Create and edit"}
              </Button>
            </div>
          </form>
        </DialogContent>
      </DialogRoot>
      {confirmDialog}
    </div>
  );
}
