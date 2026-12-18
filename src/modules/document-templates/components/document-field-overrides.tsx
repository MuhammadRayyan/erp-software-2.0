"use client";

import { useId, useState, useTransition } from "react";
import { ListChecks, LoaderCircle, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { FormField } from "@/components/ui/form-field";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Select } from "@/components/ui/select";
import { useActionPermission } from "@/components/permissions-provider";
import { toast } from "@/lib/toast";
import { setDocumentFieldOverridesAction } from "../actions";
import type { FieldChoices } from "../field-overrides";
import {
  PRINT_FIELDS,
  PRINT_FIELDS_VERSION,
  PRINT_OPTIONS,
  applyFieldChoices,
  applyPrintOptions,
  fieldForType,
  printOptionValue,
  type PrintField,
  type PrintOption,
  type PrintOptionChoices,
  type PrintOptionKey,
} from "../print-fields";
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
  /** The print options (row height, spare space) the template has, and this document's value of each. */
  options: readonly PrintOption[];
  optionValue: (key: PrintOptionKey) => string;
  setOption: (key: PrintOptionKey, value: string) => void;
  /** Fields and options set differently from the template. */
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
  const templateOptions = picker?.templateOptions ?? {};
  const stored = picker?.fieldOverrides?.fields ?? {};
  const storedOptions = picker?.fieldOverrides?.options ?? {};
  const known = (choices: FieldChoices) => Object.fromEntries(Object.entries(choices).filter(([key]) => Object.hasOwn(template, key)));
  /** Option choices the template has, and only where they differ from it. */
  const knownOptions = (choices: PrintOptionChoices): PrintOptionChoices =>
    Object.fromEntries(Object.entries(choices).filter(([key, value]) => Object.hasOwn(templateOptions, key) && value !== templateOptions[key as PrintOptionKey]));
  const [fields, setFields] = useState<FieldChoices>(() => known(stored));
  const [options, setOptions] = useState<PrintOptionChoices>(() => knownOptions(storedOptions));
  const [pending, startTransition] = useTransition();
  // The server's choices (after a save, or another template) replace the ticks once nothing is being saved; the list stays open.
  const serverKey = `${picker?.selectedId}:${JSON.stringify(stored)}:${JSON.stringify(storedOptions)}:${JSON.stringify(template)}:${JSON.stringify(templateOptions)}`;
  const [synced, setSynced] = useState(serverKey);
  if (synced !== serverKey && !pending) {
    setSynced(serverKey);
    setFields(known(stored));
    setOptions(knownOptions(storedOptions));
  }

  if (!picker || picker.templates.length === 0 || settings.templateType !== "layout") return null;
  const list = PRINT_FIELDS.filter((field) => fieldForType(field, picker.documentType) && Object.hasOwn(template, field.key));
  if (!list.length) return null;
  const optionList = PRINT_OPTIONS.filter((option) => Object.hasOwn(templateOptions, option.key));

  const shown = (key: string) => (Object.hasOwn(fields, key) ? fields[key] : template[key]);
  // Only choices that still differ from the template (it may have changed since they were made).
  const isChanged = (key: string) => Object.hasOwn(fields, key) && fields[key] !== template[key];
  const optionValue = (key: PrintOptionKey) => options[key] ?? templateOptions[key] ?? PRINT_OPTIONS.find((option) => option.key === key)!.default;
  const changed = Object.keys(fields).filter(isChanged).length + Object.keys(options).length;
  const base = picker.fieldOverrides?.base;
  const stale = Object.keys(stored).length + Object.keys(storedOptions).length > 0 && (!base || base.templateId !== picker.selectedId || base.templateStamp !== (picker.templateStamp ?? null) || base.fieldsVersion !== PRINT_FIELDS_VERSION);

  /** The paper view with these choices: each field and option whose value differs from what the server printed is set. */
  function preview(next: FieldChoices, nextOptions: PrintOptionChoices) {
    const keys = new Set([...Object.keys(stored), ...Object.keys(next)]);
    const delta = Object.fromEntries([...keys].filter((key) => Object.hasOwn(template, key)).map((key) => [key, Object.hasOwn(next, key) ? next[key] : template[key]]));
    const optionDelta = Object.fromEntries(
      optionList
        .map((option) => [option.key, nextOptions[option.key] ?? templateOptions[option.key] ?? option.default] as const)
        .filter(([key, value]) => value !== printOptionValue(settings, PRINT_OPTIONS.find((option) => option.key === key)!)),
    );
    const fieldsDone = Object.keys(delta).length ? applyFieldChoices(settings, delta) : settings;
    onPreview(Object.keys(delta).length || Object.keys(optionDelta).length ? applyPrintOptions(fieldsDone, optionDelta) : null);
  }

  function save(next: FieldChoices, nextOptions: PrintOptionChoices) {
    const previous = fields;
    const previousOptions = options;
    setFields(next);
    setOptions(nextOptions);
    preview(next, nextOptions);
    startTransition(async () => {
      const result = await setDocumentFieldOverridesAction(
        picker!.businessId,
        picker!.documentType,
        picker!.documentId,
        Object.keys(next).length ? next : null,
        Object.keys(nextOptions).length ? nextOptions : null,
      );
      if (result.error) {
        setFields(previous);
        setOptions(previousOptions);
        preview(previous, previousOptions);
        toast.error(result.error);
      }
    });
  }

  function toggle(key: string, on: boolean) {
    const next = { ...fields };
    if (on === template[key]) delete next[key];
    else next[key] = on;
    save(next, options);
  }

  function setOption(key: PrintOptionKey, value: string) {
    const next = { ...options };
    if (value === templateOptions[key]) delete next[key];
    else next[key] = value;
    save(fields, next);
  }

  return {
    documentType: picker.documentType,
    list,
    shown,
    isChanged,
    options: optionList,
    optionValue,
    setOption,
    changed,
    stale,
    pending,
    canEdit,
    toggle,
    reset: () => save({}, {}),
  };
}

/** One print option of a document: a small dropdown, read-only without edit permission. */
function OptionSelect({ model, option }: { model: DocumentFieldsModel; option: PrintOption }) {
  const id = useId();
  return (
    <FormField label={option.label} htmlFor={id}>
      <Select id={id} ariaLabel={option.label} size="sm" value={model.optionValue(option.key)} allowClear={false} disabled={!model.canEdit} onValueChange={(value) => value && model.setOption(option.key, value)} options={[...option.choices]} />
    </FormField>
  );
}

/** The ticks in their groups, the "changed" line and "Reset to template". */
export function DocumentFieldsList({ model }: { model: DocumentFieldsModel }) {
  return (
    <div className="space-y-2">
      {model.stale ? <p className="text-xs text-muted-foreground">The template changed after these choices were made.</p> : null}
      {model.options.length ? (
        <div className="space-y-2 border-b border-border pb-2">
          {model.options.map((option) => (
            <OptionSelect key={option.key} model={model} option={option} />
          ))}
        </div>
      ) : null}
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
