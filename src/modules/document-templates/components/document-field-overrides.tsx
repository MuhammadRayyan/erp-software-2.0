"use client";

import { useOtherCurrencies } from "@/components/other-currencies-provider";
import { useMemo, useState, useTransition } from "react";
import { ListChecks, LoaderCircle, X } from "lucide-react";
import Link from "@/components/ui/link";
import { Button } from "@/components/ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { useActionPermission, useMayOpen, usePermissionChecker } from "@/components/permissions-provider";
import { toast } from "@/lib/toast";
import { setDocumentFieldOverridesAction } from "../actions";
import type { FieldChoices } from "../field-overrides";
import {
  CURRENCY_PRINT_FIELD,
  PRINT_FIELDS,
  PRINT_FIELDS_VERSION,
  PRINT_OPTIONS,
  applyFieldChoices,
  applyPrintOptions,
  fieldForType,
  printOptionValue,
  type PrintField,
  type PrintOptionChoices,
  type PrintOptionKey,
  type PrintOptionValue,
} from "../print-fields";
import { applyGaps, pageSections, type GapChoices, type PageSection } from "../layout/spacing";
import type { TemplateSettings } from "../template-settings";
import type { DocumentTemplateData, DocumentTemplateVariant, MissingBankDetails } from "../types";
import type { DocumentTemplatePickerData } from "./document-template-picker";
import { CollapsibleGroup, PrintFieldChecklist } from "./print-field-checklist";
import { SpacingControls } from "./print-spacing";
import { saveAnswer } from "@/lib/action-result";

/** A document's spacing: its row height, how it fills the page, and the space above (and between the sections of) each part that prints on it. */
export type DocumentSpacingModel = {
  options: Required<PrintOptionChoices>;
  sections: PageSection[];
  /** Set differently from the template. */
  differs: boolean;
  /** `commit` false: shown on the paper only (a slider moving); true: saved. */
  setOption: (key: PrintOptionKey, value: PrintOptionValue, commit: boolean) => void;
  setGap: (key: string, value: number, commit: boolean) => void;
};

/** What a document's Fields button, list and side panel share. */
export type DocumentFieldsModel = {
  documentType: string;
  /** Why ticking "Bank details" prints nothing, with the way to put it right. */
  bankNote: React.ReactNode;
  /** The fields this document can print, in registry order. */
  list: PrintField[];
  shown: (key: string) => boolean;
  /** Set differently from the template. */
  isChanged: (key: string) => boolean;
  spacing: DocumentSpacingModel;
  /** Fields, options and spaces set differently from the template. */
  changed: number;
  /** The template (or the field list) changed after the choices were made. */
  stale: boolean;
  pending: boolean;
  canEdit: boolean;
  toggle: (key: string, on: boolean) => void;
  reset: () => void;
};

type Choices = { fields: FieldChoices; options: PrintOptionChoices; gaps: GapChoices };

/** Only the choices that still differ from the template (it may have changed since they were made). */
function differing<T extends Record<string, unknown>>(choices: T, template: Record<string, unknown>): T {
  return Object.fromEntries(Object.entries(choices).filter(([key, value]) => Object.hasOwn(template, key) && value !== template[key])) as T;
}

/**
 * A document's own print fields: ticks for the fields its type can print
 * (what prints now), its print options and spacing, saved as differences
 * from the template (template-service.ts setDocumentFieldOverrides). The
 * paper view changes at once; the PDF and email attachment follow once
 * saved, and the saving action brings the page's new data back with it (no
 * second refresh). Read-only without edit permission on the document, as
 * the picker is. Null where there is nothing to choose (no templates, custom
 * HTML).
 */
export function useDocumentFieldOverrides(
  picker: DocumentTemplatePickerData | undefined,
  /** The settings the document prints with now (its stored choices applied). */
  settings: TemplateSettings,
  /** The document, to list the parts that print on it. */
  data: DocumentTemplateData,
  variant: DocumentTemplateVariant,
  /** Shows the paper view with unsaved choices (null: as the server sent it). */
  onPreview: (settings: TemplateSettings | null) => void,
): DocumentFieldsModel | null {
  const otherCurrencies = useOtherCurrencies();
  const canEdit = useActionPermission("edit", picker?.module ?? undefined);
  const template = picker?.templateFields ?? {};
  const templateOptions = picker?.templateOptions ?? {};
  const templateGaps = picker?.templateGaps ?? {};
  const stored: Choices = { fields: picker?.fieldOverrides?.fields ?? {}, options: picker?.fieldOverrides?.options ?? {}, gaps: picker?.fieldOverrides?.gaps ?? {} };
  const known = (choices: Choices): Choices => ({
    fields: Object.fromEntries(Object.entries(choices.fields).filter(([key]) => Object.hasOwn(template, key))),
    options: differing(choices.options, templateOptions),
    gaps: differing(choices.gaps, templateGaps),
  });
  const [choices, setChoices] = useState<Choices>(() => known(stored));
  const [pending, startTransition] = useTransition();
  // The server's choices (after a save, or another template) replace these once nothing is being saved; the list stays open.
  const serverKey = JSON.stringify([picker?.selectedId, stored, template, templateOptions, templateGaps]);
  const [synced, setSynced] = useState(serverKey);
  if (synced !== serverKey && !pending) {
    setSynced(serverKey);
    setChoices(known(stored));
  }

  /** The settings with these choices: each field, option and space whose value differs from what the server printed is set (null: none does). */
  function applied(next: Choices): TemplateSettings | null {
    const fieldKeys = new Set([...Object.keys(stored.fields), ...Object.keys(next.fields)]);
    const fieldDelta = Object.fromEntries([...fieldKeys].filter((key) => Object.hasOwn(template, key)).map((key) => [key, Object.hasOwn(next.fields, key) ? next.fields[key] : template[key]]));
    const optionDelta = Object.fromEntries(
      PRINT_OPTIONS.filter((option) => Object.hasOwn(templateOptions, option.key))
        .map((option) => [option.key, next.options[option.key] ?? templateOptions[option.key] ?? option.default] as const)
        .filter(([key, value]) => value !== printOptionValue(settings, PRINT_OPTIONS.find((option) => option.key === key)!)),
    );
    const gapKeys = new Set([...Object.keys(stored.gaps), ...Object.keys(next.gaps)]);
    const gapDelta = Object.fromEntries([...gapKeys].filter((key) => Object.hasOwn(templateGaps, key)).map((key) => [key, next.gaps[key] ?? templateGaps[key]]));
    if (!Object.keys(fieldDelta).length && !Object.keys(optionDelta).length && !Object.keys(gapDelta).length) return null;
    const fieldsDone = Object.keys(fieldDelta).length ? applyFieldChoices(settings, fieldDelta) : settings;
    return applyGaps(applyPrintOptions(fieldsDone, optionDelta), gapDelta);
  }

  // What the document prints with these choices: the parts whose space can be set, and their values.
  const isLayout = settings.templateType === "layout";
  const printing = useMemo(() => (isLayout ? (applied(choices) ?? settings) : settings), [isLayout, choices, settings, serverKey]); // eslint-disable-line react-hooks/exhaustive-deps
  const sections = useMemo(() => (isLayout ? pageSections(printing, { data, variant, settings: printing }) : []), [isLayout, printing, data, variant]);

  if (!picker || picker.templates.length === 0 || !isLayout) return null;
  const list = PRINT_FIELDS.filter((field) => fieldForType(field, picker.documentType) && Object.hasOwn(template, field.key) && (otherCurrencies || field.key !== CURRENCY_PRINT_FIELD));
  if (!list.length) return null;

  const shown = (key: string) => (Object.hasOwn(choices.fields, key) ? choices.fields[key] : template[key]);
  const isChanged = (key: string) => Object.hasOwn(choices.fields, key) && choices.fields[key] !== template[key];
  const spacingChanges = Object.keys(choices.options).length + Object.keys(choices.gaps).length;
  const changed = Object.keys(choices.fields).filter(isChanged).length + spacingChanges;
  const base = picker.fieldOverrides?.base;
  const storedCount = Object.keys(stored.fields).length + Object.keys(stored.options).length + Object.keys(stored.gaps).length;
  const stale = storedCount > 0 && (!base || base.templateId !== picker.selectedId || base.templateStamp !== (picker.templateStamp ?? null) || base.fieldsVersion !== PRINT_FIELDS_VERSION);

  function save(next: Choices) {
    const previous = choices;
    setChoices(next);
    onPreview(applied(next));
    startTransition(async () => {
      const result = await saveAnswer(setDocumentFieldOverridesAction(
        picker!.businessId,
        picker!.documentType,
        picker!.documentId,
        Object.keys(next.fields).length ? next.fields : null,
        Object.keys(next.options).length ? next.options : null,
        Object.keys(next.gaps).length ? next.gaps : null,
      ));
      if (result.error) {
        setChoices(previous);
        onPreview(applied(previous));
        toast.error(result.error);
      }
    });
  }

  /** Saved (commit), or shown on the paper only while a slider moves. */
  const choose = (next: Choices, commit: boolean) => (commit ? save(next) : onPreview(applied(next)));

  function toggle(key: string, on: boolean) {
    const fields = { ...choices.fields };
    if (on === template[key]) delete fields[key];
    else fields[key] = on;
    save({ ...choices, fields });
  }

  function setOption(key: PrintOptionKey, value: PrintOptionValue, commit: boolean) {
    const options: Record<string, PrintOptionValue> = { ...choices.options };
    if (value === templateOptions[key]) delete options[key];
    else options[key] = value;
    choose({ ...choices, options: options as PrintOptionChoices }, commit);
  }

  function setGap(key: string, value: number, commit: boolean) {
    const gaps = { ...choices.gaps };
    if (value === templateGaps[key]) delete gaps[key];
    else gaps[key] = value;
    choose({ ...choices, gaps }, commit);
  }

  return {
    documentType: picker.documentType,
    bankNote: picker.missingBank ? <BankNote businessId={picker.businessId} missing={picker.missingBank} /> : null,
    list,
    shown,
    isChanged,
    spacing: {
      options: Object.fromEntries(PRINT_OPTIONS.map((option) => [option.key, printOptionValue(printing, option)])) as Required<PrintOptionChoices>,
      sections,
      differs: spacingChanges > 0,
      setOption,
      setGap,
    },
    changed,
    stale,
    pending,
    canEdit,
    toggle,
    reset: () => save({ fields: {}, options: {}, gaps: {} }),
  };
}

/** The reason, and the way out for who may take it. */
function BankNote({ businessId, missing }: { businessId: string; missing: MissingBankDetails }) {
  const can = usePermissionChecker();
  const mayOpen = useMayOpen();
  const base = `/b/${businessId}`;
  const { text, link, href, allowed } = {
    "no-iban": { text: `${missing.name} has no IBAN yet.`, link: "Add it", href: `${base}/banking/accounts/${missing.id}/edit`, allowed: can("edit", "banking") },
    "none-chosen": { text: "No bank account is chosen to pay into.", link: "Choose one", href: `${base}/settings/einvoicing`, allowed: can("configure", "einvoicing") },
    inactive: { text: `${missing.name} is inactive.`, link: "Activate it", href: `${base}/banking/accounts/${missing.id}`, allowed: can("edit", "banking") },
    "no-account": { text: "There is no bank account yet.", link: "Add one", href: `${base}/banking/accounts/new`, allowed: can("create", "banking") },
  }[missing.reason];
  return (
    <p className="pl-6 text-xs text-muted-foreground">
      {text}
      {allowed && mayOpen(href) ? <> <Link className="text-primary hover:underline" href={href}>{link}</Link></> : null}
    </p>
  );
}

/** The document's spacing as the last group of its Fields list: closed unless the document's spacing differs from its template. */
function SpacingGroup({ model }: { model: DocumentFieldsModel }) {
  const [open, setOpen] = useState(model.spacing.differs);
  return (
    <CollapsibleGroup title="Spacing" open={open} onOpenChange={setOpen}>
      <SpacingControls
        options={model.spacing.options}
        sections={model.spacing.sections}
        between
        disabled={!model.canEdit}
        onOption={model.spacing.setOption}
        onGap={model.spacing.setGap}
      />
    </CollapsibleGroup>
  );
}

/** The ticks in their groups, the spacing, and "Reset to template". */
export function DocumentFieldsList({ model }: { model: DocumentFieldsModel }) {
  return (
    <div className="space-y-2">
      {model.stale ? <p className="text-xs text-muted-foreground">The template changed after these choices were made.</p> : null}
      <div className="divide-y divide-border">
        <PrintFieldChecklist
          collapsible
          fields={model.list}
          documentType={model.documentType}
          checked={model.shown}
          changed={model.isChanged}
          disabled={() => !model.canEdit}
          onChange={model.toggle}
          note={(key) => (key === "body.bank" ? model.bankNote : null)}
        />
        <SpacingGroup model={model} />
      </div>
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
      Fields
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
