"use client";

import { useState } from "react";
import Link from "@/components/ui/link";
import { useRouter } from "next/navigation";
import { Blocks, Copy, FileText, Lock, MoreHorizontal, MousePointerClick, Pencil, Plus, Trash2, Type } from "lucide-react";
import { ChoiceCard, ChoiceCardGroup } from "@/components/ui/choice-card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { FormError } from "@/components/form-error";
import { FormField } from "@/components/ui/form-field";
import { Input } from "@/components/ui/input";
import { Select } from "@/components/ui/select";
import { useConfirmDialog } from "@/components/ui/confirm-dialog";
import { DialogContent, DialogRoot, DialogTitle } from "@/components/ui/dialog";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { useActionPermission } from "@/components/permissions-provider";
import { toast } from "@/lib/toast";
import { createDocumentTemplateAction, deleteDocumentTemplateAction, renameDocumentTemplateAction } from "../actions";
import { TYPE_LABELS } from "../template-labels";
import type { TemplateListEntry } from "../template-service";

const LAYOUT_LABELS: Record<string, string> = { modern: "Modern", classic: "Classic", minimal: "Minimal", "custom-html": "Custom HTML", layout: "Blocks (beta)", designer: "Designer (beta)" };

/** "All documents" or the document types a template is used for. */
function usedForLabel(documentTypes: string[]) {
  return documentTypes.length ? documentTypes.map((type) => TYPE_LABELS[type] ?? type).join(", ") : "All documents";
}

function defaultLabel(defaultFor: string[]) {
  if (!defaultFor.length) return null;
  return defaultFor.includes("*") ? "Default" : `Default for ${defaultFor.map((type) => (TYPE_LABELS[type] ?? type).toLowerCase()).join(", ")}`;
}

type DialogState = { kind: "new" } | { kind: "clone"; fromId: string } | { kind: "rename"; template: TemplateListEntry } | null;
type DesignType = "standard" | "designer" | "blocks";

const DESIGN_TYPES: { value: DesignType; title: string; description: string; icon: React.ReactNode }[] = [
  { value: "standard", title: "Standard", description: "Ready layouts, change colours, wording and options", icon: <FileText className="size-4" /> },
  { value: "designer", title: "Designer (beta)", description: "Pick a design, click any part to change it", icon: <MousePointerClick className="size-4" /> },
  { value: "blocks", title: "Blocks (beta)", description: "Drag blocks into rows and columns", icon: <Blocks className="size-4" /> },
];

/**
 * Settings → PDF templates: the business's templates. The built-in Standard
 * template is locked; others are clones the business edits on their own page.
 */
export function TemplateList({ businessId, templates }: { businessId: string; templates: TemplateListEntry[] }) {
  const router = useRouter();
  const canEdit = useActionPermission("view");
  const { ask, dialog: confirmDialog } = useConfirmDialog();
  const [dialog, setDialog] = useState<DialogState>(null);
  const [name, setName] = useState("");
  const [fromId, setFromId] = useState("");
  const [designType, setDesignType] = useState<DesignType>("standard");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  const editHref = (id: string) => `/b/${businessId}/settings/document-templates/${id}`;

  function startNew() {
    setName("");
    setDesignType("standard");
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
      const result = await createDocumentTemplateAction(businessId, dialog.kind === "new" ? { name, designType } : { name, copyFromId: fromId || null });
      setBusy(false);
      if (result.error || !result.id) return setError(result.error ?? "Could not create the template.");
      setDialog(null);
      toast.success(`Template ${name.trim()} created`);
      router.push(editHref(result.id));
    } else {
      const result = await renameDocumentTemplateAction(businessId, dialog.template.id, name);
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
        const result = await deleteDocumentTemplateAction(businessId, template.id);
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

      <div className="overflow-hidden rounded-lg border border-border bg-surface shadow-sm">
        <ul className="divide-y divide-border">
          {templates.map((template) => {
            const isDefault = defaultLabel(template.defaultFor);
            return (
              <li key={template.id} className="flex items-center gap-3 px-4 py-3" data-settings-row={template.name}>
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-2">
                    {!template.canChange ? (
                      <span className="flex items-center gap-1.5 text-sm font-semibold text-foreground">
                        {template.name}
                        <Lock className="size-3.5 text-muted-foreground" aria-label={template.isBuiltin ? "Built-in, cannot be edited" : "Created by someone else; clone it to change it"} />
                      </span>
                    ) : (
                      <Link href={editHref(template.id)} className="text-sm font-semibold text-foreground hover:text-primary">
                        {template.name}
                      </Link>
                    )}
                    {isDefault ? <Badge tone="info" className="text-xs">{isDefault}</Badge> : null}
                    {template.isBuiltin ? <Badge tone="neutral" className="text-xs">Built-in</Badge> : null}
                  </div>
                  <p className="mt-0.5 truncate text-xs text-muted-foreground">
                    {usedForLabel(template.documentTypes)} · {LAYOUT_LABELS[template.layout] ?? template.layout}
                    {template.usedBy ? ` · ${template.usedBy} document${template.usedBy === 1 ? "" : "s"}` : ""}
                  </p>
                </div>
                <DropdownMenu>
                  <DropdownMenuTrigger asChild>
                    <Button variant="ghost" size="icon" disabled={!canEdit} className="size-7 text-muted-foreground hover:text-foreground" aria-label={`Actions for ${template.name}`}>
                      <MoreHorizontal className="size-4" />
                    </Button>
                  </DropdownMenuTrigger>
                  <DropdownMenuContent align="end" className="w-44">
                    {template.canChange ? (
                      <DropdownMenuItem onSelect={() => router.push(editHref(template.id))}>
                        <Pencil className="size-4" /> Edit
                      </DropdownMenuItem>
                    ) : null}
                    <DropdownMenuItem onSelect={() => startClone(template)}>
                      <Copy className="size-4" /> Clone
                    </DropdownMenuItem>
                    {template.canChange ? (
                      <>
                        <DropdownMenuItem onSelect={() => startRename(template)}>
                          <Type className="size-4" /> Rename
                        </DropdownMenuItem>
                        <DropdownMenuSeparator />
                        <DropdownMenuItem className="text-danger focus:text-danger" onSelect={() => remove(template)}>
                          <Trash2 className="size-4" /> Delete
                        </DropdownMenuItem>
                      </>
                    ) : null}
                  </DropdownMenuContent>
                </DropdownMenu>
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
                  <span className="text-sm font-medium text-foreground">Design type</span>
                  <ChoiceCardGroup ariaLabel="Design type" className="grid-cols-1 gap-2">
                    {DESIGN_TYPES.map((type) => (
                      <ChoiceCard
                        key={type.value}
                        selected={designType === type.value}
                        onSelect={() => setDesignType(type.value)}
                        icon={type.icon}
                        title={type.title}
                        description={type.description}
                        className="p-3"
                      />
                    ))}
                  </ChoiceCardGroup>
                </div>
              ) : null}
              {dialog?.kind === "clone" ? (
                <FormField label="Copy of" htmlFor="template-from">
                  <Select
                    id="template-from"
                    options={templates.map((t) => ({ value: t.id, label: t.name }))}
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
