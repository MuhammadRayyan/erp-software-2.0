"use client";

import { useState, useTransition } from "react";
import { ListChecks, LoaderCircle, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { useActionPermission } from "@/components/permissions-provider";
import { toast } from "@/lib/toast";
import { setDocumentFieldOverridesAction } from "../actions";
import type { FieldChoices } from "../field-overrides";
import { PRINT_FIELDS, PRINT_FIELDS_VERSION, applyFieldChoices, fieldForType, type PrintField } from "../print-fields";
import type { TemplateSettings } from "../template-settings";
import type { DocumentTemplatePickerData } from "./document-template-picker";
import { PrintFieldChecklist } from "./print-field-checklist";

/** What a document's Fields button, list and side panel share. */
export type DocumentFieldsModel = {
  documentType: string;
  /** The fields this document can print, in registry order. */
  list: PrintField[];
  shown: (key: string) => boolean;
  /** Set differently from the template. */
  isChanged: (key: string) => boolean;
  changed: number;
  /** The template (or the field list) changed after the choices were made. */
  stale: boolean;
  pending: boolean;
  canEdit: boolean;
  toggle: (key: string, on: boolean) => void;
  reset: () => void;
};

/**
 * A document's own print fields: ticks for the fields its type can print
 * (what prints now), saved as differences from the template
 * (template-service.ts setDocumentFieldOverrides). The paper view changes at
 * once; the PDF and email attachment follow once saved, and the saving
 * action brings the page's new data back with it (no second refresh).
 * Read-only without edit permission on the document, as the picker is.
 * Null where there is nothing to choose (no templates, custom HTML).
 */
export function useDocumentFieldOverrides(
  picker: DocumentTemplatePickerData | undefined,
  /** The settings the document prints with now (its stored choices applied). */
  settings: TemplateSettings,
  /** Shows the paper view with unsaved choices (null: as the server sent it). */
  onPreview: (settings: TemplateSettings | null) => void,
): DocumentFieldsModel | null {
  const canEdit = useActionPermission("edit", picker?.module ?? undefined);
  const template = picker?.templateFields ?? {};
  const stored = picker?.fieldOverrides?.fields ?? {};
  const known = (choices: FieldChoices) => Object.fromEntries(Object.entries(choices).filter(([key]) => Object.hasOwn(template, key)));
  const [fields, setFields] = useState<FieldChoices>(() => known(stored));
  const [pending, startTransition] = useTransition();
  // The server's choices (after a save, or another template) replace the ticks once nothing is being saved; the list stays open.
  const serverKey = `${picker?.selectedId}:${JSON.stringify(stored)}:${JSON.stringify(template)}`;
  const [synced, setSynced] = useState(serverKey);
  if (synced !== serverKey && !pending) {
    setSynced(serverKey);
    setFields(known(stored));
  }

  if (!picker || picker.templates.length === 0 || settings.templateType !== "layout") return null;
  const list = PRINT_FIELDS.filter((field) => fieldForType(field, picker.documentType) && Object.hasOwn(template, field.key));
  if (!list.length) return null;

  const shown = (key: string) => (Object.hasOwn(fields, key) ? fields[key] : template[key]);
  // Only choices that still differ from the template (it may have changed since they were made).
  const isChanged = (key: string) => Object.hasOwn(fields, key) && fields[key] !== template[key];
  const changed = Object.keys(fields).filter(isChanged).length;
  const base = picker.fieldOverrides?.base;
  const stale = Object.keys(stored).length > 0 && (!base || base.templateId !== picker.selectedId || base.templateStamp !== (picker.templateStamp ?? null) || base.fieldsVersion !== PRINT_FIELDS_VERSION);

  /** The paper view with these choices: each field whose value differs from what the server printed is set. */
  function preview(next: FieldChoices) {
    const keys = new Set([...Object.keys(stored), ...Object.keys(next)]);
    const delta = Object.fromEntries([...keys].filter((key) => Object.hasOwn(template, key)).map((key) => [key, Object.hasOwn(next, key) ? next[key] : template[key]]));
    onPreview(Object.keys(delta).length ? applyFieldChoices(settings, delta) : null);
  }

  function save(next: FieldChoices) {
    const previous = fields;
    setFields(next);
    preview(next);
    startTransition(async () => {
      const result = await setDocumentFieldOverridesAction(picker!.businessId, picker!.documentType, picker!.documentId, Object.keys(next).length ? next : null);
      if (result.error) {
        setFields(previous);
        preview(previous);
        toast.error(result.error);
      }
    });
  }

  function toggle(key: string, on: boolean) {
    const next = { ...fields };
    if (on === template[key]) delete next[key];
    else next[key] = on;
    save(next);
  }

  return { documentType: picker.documentType, list, shown, isChanged, changed, stale, pending, canEdit, toggle, reset: () => save({}) };
}

/** The ticks in their groups, the "changed" line and "Reset to template". */
export function DocumentFieldsList({ model }: { model: DocumentFieldsModel }) {
  return (
    <div className="space-y-2">
      {model.stale ? <p className="text-xs text-muted-foreground">The template changed after these choices were made.</p> : null}
      <PrintFieldChecklist
        collapsible
        fields={model.list}
        documentType={model.documentType}
        checked={model.shown}
        changed={model.isChanged}
        disabled={() => !model.canEdit}
        onChange={model.toggle}
      />
      {model.changed > 0 && model.canEdit ? (
        <div className="border-t border-border pt-2">
          <Button variant="ghost" size="sm" onClick={model.reset}>
            Reset to template
          </Button>
        </div>
      ) : null}
    </div>
  );
}

function FieldsButtonLabel({ model }: { model: DocumentFieldsModel }) {
  return (
    <>
      {model.pending ? <LoaderCircle className="size-3.5 animate-spin" /> : <ListChecks className="size-3.5" />}
      {model.changed ? `Fields · ${model.changed} changed` : "Fields"}
    </>
  );
}

export const DOCUMENT_FIELDS_PANEL_ID = "document-fields-panel";

/**
 * The Fields button next to the template picker. Beside the paper (`docked`)
 * it opens and closes the side panel; where there is no room it opens the
 * list over the page.
 */
export function DocumentFieldsButton({ model, docked, panelOpen, onPanelOpen }: { model: DocumentFieldsModel; docked: boolean; panelOpen: boolean; onPanelOpen: (open: boolean) => void }) {
  if (docked) {
    return (
      <Button variant="secondary" size="sm" className="gap-1.5" aria-expanded={panelOpen} aria-controls={DOCUMENT_FIELDS_PANEL_ID} onClick={() => onPanelOpen(!panelOpen)}>
        <FieldsButtonLabel model={model} />
      </Button>
    );
  }
  return (
    <Popover>
      <PopoverTrigger asChild>
        <Button variant="secondary" size="sm" className="gap-1.5">
          <FieldsButtonLabel model={model} />
        </Button>
      </PopoverTrigger>
      <PopoverContent align="end" className="max-h-[min(70vh,var(--radix-popover-content-available-height))] w-72 overflow-y-auto p-3">
        <DocumentFieldsList model={model} />
      </PopoverContent>
    </Popover>
  );
}

/** The Fields list beside the paper: its own scroll, sticky while the page scrolls. */
export function DocumentFieldsPanel({ model, onClose }: { model: DocumentFieldsModel; onClose: () => void }) {
  return (
    <div id={DOCUMENT_FIELDS_PANEL_ID} role="region" aria-label="Fields" className="flex max-h-[calc(100vh-7rem)] flex-col rounded-xl border border-border bg-surface-raised shadow-xs">
      <div className="flex items-center justify-between border-b border-border py-1.5 pr-1.5 pl-3">
        <h3 className="text-sm font-semibold text-foreground">Fields</h3>
        <Button variant="ghost" size="icon" className="size-7" aria-label="Close fields" onClick={onClose}>
          <X className="size-3.5" />
        </Button>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto p-3">
        <DocumentFieldsList model={model} />
      </div>
    </div>
  );
}
