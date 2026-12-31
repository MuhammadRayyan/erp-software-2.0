"use client";

import { useOtherCurrencies } from "@/components/other-currencies-provider";
import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { FormField } from "@/components/ui/form-field";
import { SegmentedControl } from "@/components/ui/segmented-control";
import { Select } from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { IMAGE_ACCEPT } from "@/lib/image-upload";
import { cn } from "@/lib/cn";
import { toast } from "@/lib/toast";
import { ChoiceCard, ChoiceCardGroup } from "@/components/ui/choice-card";
import { OptionGroupHeading, PrintFieldChecklist } from "../components/print-field-checklist";
import { HEX_COLOR, templateSettingsSchema, type TemplateSettings } from "../template-settings";
import { canPrint } from "../document-capabilities";
import { TYPE_LABELS } from "../template-labels";
import { CURRENCY_PRINT_FIELD, PRINT_FIELDS, PRINT_OPTIONS, fieldForTypes, fieldLabel, fieldStates, printOptionValue, withPrintOption, type FieldState, type PrintField, type PrintGroup, type PrintOptionChoices } from "../print-fields";
import { SpacingControls, SpacingSlider } from "../components/print-spacing";
import { SECTION_GAP_DEFAULT, SECTION_GAP_MAX, SPACE_ABOVE_MAX, holdsSections, pageSections, sectionGapShown, spaceAboveOf } from "./spacing";
import { SPACER_HEIGHT_MAX, spacerHeightPt } from "./layout-html";
import { BLOCK_SPECS, PART_FIELDS, PLAIN_FIELDS, fieldVisible, settingValue, switchOn, type FieldSpec, type SettingKey } from "./part-fields";
import { isPartType, isZonePart, partProps, type PartType } from "./parts";
import {
  BESIDE_OPTIONS,
  FOOTER_ARRANGEMENTS,
  HEADER_ARRANGEMENTS,
  applyBeside,
  applyFooterArrangement,
  applyHeaderArrangement,
  besideOf,
  customerSideOf,
  elementPosition,
  footerArrangementOf,
  headerArrangementOf,
  moveElement,
  patchTargets,
  setCustomerSide,
  setFooterText,
  targetProps,
  type Beside,
  type FooterArrangement,
  type Position,
} from "./parts-view";
import { prepareTemplateImage, type TemplateImageKey } from "./template-images";
import type { LayoutItem } from "./layout-html";

/**
 * The side panel of the page editor: the Page panel (look, logo, letterhead,
 * margins…) and one panel per part, built from the specs of part-fields.ts
 * (the same ones Advanced uses). The header, customer and footer panels
 * edit the blocks in their zones through parts-view.ts.
 */

type Props = Record<string, unknown>;
type OnSettings = (patch: Partial<TemplateSettings>) => void;
/** Sets print fields (print-fields.ts applyFieldChoices) on the template being edited. */
type OnFields = (choices: Record<string, boolean>) => void;

/** Which print fields a panel lists: the template's document types (null: all documents), and the type previewed (its wording). */
type FieldScope = { types: readonly string[] | null; documentType: string };

/** The print fields of a panel and group, with what they show now (only those the page has somewhere for). */
function panelFields(settings: TemplateSettings, scope: FieldScope, panel: string, group: PrintGroup): { field: PrintField; state: FieldState }[] {
  const states = fieldStates(settings, null);
  return PRINT_FIELDS.filter((field) => field.panel === panel && field.group === group && fieldForTypes(field, scope.types) && states[field.key]?.available).map((field) => ({ field, state: states[field.key] }));
}

const GroupHeading = OptionGroupHeading;

function Toggle({ label, checked, onChange }: { label: string; checked: boolean; onChange: (checked: boolean) => void }) {
  return (
    <div className="flex items-center justify-between gap-3 text-sm text-foreground">
      <span>{label}</span>
      <Switch checked={checked} onCheckedChange={onChange} aria-label={label} />
    </div>
  );
}

/**
 * A colour: the picker and its #rrggbb code. With `reset`, the colour can go
 * back to the default (`defaultLabel` shows while it is the default).
 */
function ColorField({ label, value, fallback, reset, defaultLabel, onChange }: { label: string; value: string; fallback: string; reset?: string; defaultLabel?: string; onChange: (value: string) => void }) {
  const id = useId();
  const isDefault = reset !== undefined && (!value || value === reset);
  const [draft, setDraft] = useState(value);
  useEffect(() => setDraft(value), [value]);
  return (
    <FormField label={label} htmlFor={isDefault ? undefined : id}>
      <div className="flex items-center gap-2">
        <input type="color" aria-label={`Pick ${label.toLowerCase()}`} value={HEX_COLOR.test(value) ? value : fallback} onChange={(event) => onChange(event.target.value)} className="h-8 w-10 shrink-0 cursor-pointer rounded border border-border bg-transparent p-0" />
        {isDefault ? (
          <span className="text-xs text-muted-foreground">{defaultLabel}</span>
        ) : (
          <Input
            id={id}
            className="h-8 font-mono text-xs"
            value={draft}
            aria-invalid={!HEX_COLOR.test(draft)}
            onChange={(event) => {
              const next = event.target.value.trim();
              setDraft(next);
              // Only complete codes reach the template, so the page never breaks mid-typing.
              if (HEX_COLOR.test(next)) onChange(next.toLowerCase());
            }}
            onBlur={() => setDraft(value)}
          />
        )}
        {reset !== undefined && !isDefault ? (
          <Button type="button" variant="ghost" size="sm" className="h-7 px-2 text-xs" onClick={() => onChange(reset)}>
            Reset
          </Button>
        ) : null}
      </div>
    </FormField>
  );
}

/** A choice: a segmented control when the options are few and short, else a dropdown. */
function Choice({ label, value, options, onChange }: { label: string; value: string; options: { value: string; label: string }[]; onChange: (value: string) => void }) {
  const id = useId();
  const length = options.reduce((sum, option) => sum + option.label.length, 0);
  const short = options.length <= 2 ? length <= 34 : options.length <= 4 && length <= 26;
  return (
    <FormField label={label} htmlFor={short ? undefined : id}>
      {short ? (
        <SegmentedControl ariaLabel={label} size="sm" className="flex w-full" itemClassName="flex-1" value={value} onValueChange={onChange} options={options} />
      ) : (
        <Select id={id} ariaLabel={label} size="sm" value={value} allowClear={false} onValueChange={(next) => next && onChange(next)} options={options} />
      )}
    </FormField>
  );
}

function TextField({ label, value, max, multiline, onChange }: { label: string; value: string; max: number; multiline?: boolean; onChange: (value: string) => void }) {
  const id = useId();
  return (
    <FormField label={label} htmlFor={id}>
      {multiline ? (
        <Textarea id={id} rows={3} value={value} maxLength={max} onChange={(event) => onChange(event.target.value)} />
      ) : (
        <Input id={id} className="h-8" value={value} maxLength={max} onChange={(event) => onChange(event.target.value)} />
      )}
    </FormField>
  );
}

// ---------------------------------------------------------------------------
// Arrangement pictures

const sketchBox = (grow: number, tone: "logo" | "title" | "text" | "empty" = "text") => (
  <span style={{ flex: grow }} className={cn("rounded-[2px]", tone === "logo" ? "bg-primary/50" : tone === "title" ? "bg-foreground/50" : tone === "empty" ? "" : "bg-foreground/15")} />
);
const stacked = (...rows: ReactNode[]) => (
  <span className="flex flex-1 flex-col items-stretch gap-0.5">
    {rows.map((row, index) => (
      <span key={index} className="flex flex-1 justify-center gap-0.5">
        {row}
      </span>
    ))}
  </span>
);

/** Pictures to pick from; none selected when the part matches none of them (Custom). */
function Arrangements({ label, options, selected, onPick }: { label: string; options: { key: string; label: string; sketch: ReactNode }[]; selected: string | null; onPick: (key: string) => void }) {
  return (
    <FormField label={label}>
      <ChoiceCardGroup ariaLabel={label} className="grid-cols-3 gap-1.5">
        {options.map((option) => (
          <ChoiceCard
            key={option.key}
            size="compact"
            selected={selected === option.key}
            onSelect={() => onPick(option.key)}
            title={option.label}
            media={<span className="flex h-8 items-stretch gap-0.5 rounded bg-surface-muted p-1">{option.sketch}</span>}
          />
        ))}
      </ChoiceCardGroup>
      {selected === null ? <p className="text-xs text-muted-foreground">Custom</p> : null}
    </FormField>
  );
}

/** Pictures of the header arrangements (parts-view.ts). */
const HEADER_SKETCHES: Record<string, ReactNode> = {
  "logo-left": <>{sketchBox(1, "logo")}{sketchBox(1, "title")}{sketchBox(1)}</>,
  "logo-center": <>{sketchBox(1)}{sketchBox(1, "logo")}{sketchBox(1, "title")}</>,
  "logo-right": <>{sketchBox(1, "title")}{sketchBox(1, "empty")}{sketchBox(1, "logo")}</>,
  "logo-top": stacked(<span className="w-1/3 rounded-[2px] bg-primary/50" />, <span className="w-1/2 rounded-[2px] bg-foreground/50" />),
  "side-by-side": stacked(<>{sketchBox(1, "logo")}{sketchBox(2)}</>, <span className="w-1/2 rounded-[2px] bg-foreground/50" />),
  "no-logo": <>{sketchBox(1)}{sketchBox(1, "empty")}{sketchBox(1, "title")}</>,
};

const FOOTER_SKETCHES: Record<string, ReactNode> = {
  "signature-right": <>{sketchBox(2, "empty")}{sketchBox(1)}</>,
  "signature-left": <>{sketchBox(1)}{sketchBox(2, "empty")}</>,
  "two-signatures": <>{sketchBox(1)}{sketchBox(1, "empty")}{sketchBox(1)}</>,
  "text-only": <>{sketchBox(3)}</>,
};

const BESIDE_SKETCHES: Record<string, ReactNode> = {
  nothing: <>{sketchBox(1)}{sketchBox(1, "empty")}</>,
  company: <>{sketchBox(1)}{sketchBox(1)}</>,
  details: <>{sketchBox(1)}{sketchBox(1, "title")}</>,
  fields: <>{sketchBox(1)}{sketchBox(1, "logo")}</>,
};

// ---------------------------------------------------------------------------
// Field lists

/** A zone part being edited: the page it sits on (elements can move to other parts) and how to change it. */
type ZoneContext = { page: LayoutItem[]; item: LayoutItem; id: string; onPage: (page: LayoutItem[]) => void };

/** The props a field reads and where its changes go: the part's own, or a block inside a zone part (null: not shown). */
function bind(field: FieldSpec, props: Props, onProps: (patch: Props) => void, zone?: ZoneContext): { props: Props; set: (patch: Props) => void } | null {
  if (!("block" in field) || !field.block || !zone) return { props, set: onProps };
  const target = targetProps(zone.item, field.block);
  // The footer's text is added by typing it.
  if (field.kind === "text" && field.create && field.block === "Text" && (!target || target.hidden !== true)) {
    return { props: target ?? {}, set: (patch) => zone.onPage(setFooterText(zone.page, zone.id, patch)) };
  }
  // An element's options show while it prints.
  if (!target || target.hidden === true) return null;
  return { props: target, set: (patch) => zone.onPage(patchTargets(zone.page, zone.id, field.block!, patch)) };
}

/** The fields of a part or plain block (and the template settings some of them edit). */
function FieldList({
  fields,
  props,
  onProps,
  settings,
  onSettings,
  zone,
  panel,
  scope,
  onFields,
}: {
  fields: FieldSpec[];
  props: Props;
  onProps: (patch: Props) => void;
  settings: TemplateSettings;
  onSettings: OnSettings;
  zone?: ZoneContext;
  /** The part whose panel this is (its "show" ticks). */
  panel?: string;
  scope?: FieldScope;
  onFields?: OnFields;
}) {
  const otherCurrencies = useOtherCurrencies();
  return (
    <div className="space-y-3">
      {fields.map((field, index) => {
        const key = `${field.kind}-${"key" in field ? field.key : "label" in field ? field.label : field.group}-${index}`;
        switch (field.kind) {
          case "group":
            return fieldVisible(field, props) ? <GroupHeading key={key}>{field.label}</GroupHeading> : null;
          case "position": {
            if (!zone) return null;
            const position = elementPosition(zone.page, field.element, zone.id);
            return <Choice key={key} label={field.label} value={position ?? ""} options={field.options} onChange={(value) => zone.onPage(moveElement(zone.page, field.element, value as Position, zone.id))} />;
          }
          case "print": {
            if (!panel || !scope || !onFields || !fieldVisible(field, props)) return null;
            return (
              <div key={key} className="space-y-3">
                {panelFields(settings, scope, panel, field.group).filter((entry) => otherCurrencies || entry.field.key !== CURRENCY_PRINT_FIELD).map(({ field: print, state }) => (
                  <Toggle key={print.key} label={fieldLabel(print, scope.documentType)} checked={state.on} onChange={(on) => onFields({ [print.key]: on })} />
                ))}
              </div>
            );
          }
          case "setting":
            return fieldVisible(field, props) ? (
              <TextField key={key} label={field.label} value={settingValue(settings, field.key)} max={field.max} multiline={field.multiline} onChange={(value) => onSettings({ [field.key]: value } as Partial<Record<SettingKey, string>>)} />
            ) : null;
        }
        const bound = bind(field, props, onProps, zone);
        if (!bound || !fieldVisible(field, bound.props)) return null;
        const value = bound.props[field.key];
        switch (field.kind) {
          case "choice":
            return <Choice key={key} label={field.label} value={String(value ?? "")} options={field.options} onChange={(next) => bound.set({ [field.key]: next })} />;
          case "switch":
            return <Toggle key={key} label={field.label} checked={switchOn(field, bound.props)} onChange={(on) => bound.set({ [field.key]: on ? (field.on ?? true) : (field.off ?? false) })} />;
          case "text":
            return <TextField key={key} label={field.label} value={String(value ?? "")} max={field.max} multiline={field.multiline} onChange={(next) => bound.set({ [field.key]: next })} />;
          case "color": {
            const fallback = field.reset && HEX_COLOR.test(field.reset) ? field.reset : settings.primaryColor;
            return <ColorField key={key} label={field.label} value={String(value ?? "")} reset={field.reset} defaultLabel={field.defaultLabel} fallback={fallback} onChange={(next) => bound.set({ [field.key]: next })} />;
          }
        }
      })}
    </div>
  );
}

/** The one line naming the document type whose wording a panel edits. */
function WordingHint({ documentType }: { documentType: string }) {
  const label = (TYPE_LABELS[documentType] ?? "document").toLowerCase();
  return <p className="text-xs text-muted-foreground">Wording for {label}s. Empty boxes print the standard wording; change Preview as to word another document.</p>;
}

/** The pictures (and customer side) at the top of a zone part's panel. */
function ZonePictures({ zone }: { zone: ZoneContext }) {
  const { page, item, id, onPage } = zone;
  if (item.type === "HeaderPart") {
    return (
      <Arrangements
        label="Arrangement"
        options={HEADER_ARRANGEMENTS.map((option) => ({ key: option.key, label: option.label, sketch: HEADER_SKETCHES[option.key] }))}
        selected={headerArrangementOf(page, id)}
        onPick={(key) => onPage(applyHeaderArrangement(page, key, id))}
      />
    );
  }
  if (item.type === "PartiesPart") {
    const side = customerSideOf(item);
    return (
      <>
        <Arrangements label="Beside the customer" options={BESIDE_OPTIONS.map((option) => ({ key: option.value, label: option.label, sketch: BESIDE_SKETCHES[option.value] }))} selected={besideOf(item)} onPick={(key) => onPage(applyBeside(page, key as Beside, id))} />
        {side ? (
          <Choice
            label="Customer on the"
            value={side}
            options={[
              { value: "left", label: "Left" },
              { value: "right", label: "Right" },
            ]}
            onChange={(next) => onPage(setCustomerSide(page, next as "left" | "right", id))}
          />
        ) : null}
      </>
    );
  }
  return (
    <Arrangements
      label="Arrangement"
      options={FOOTER_ARRANGEMENTS.map((option) => ({ key: option.value, label: option.label, sketch: FOOTER_SKETCHES[option.value] }))}
      selected={footerArrangementOf(item)}
      onPick={(key) => onPage(applyFooterArrangement(page, key as FooterArrangement, id))}
    />
  );
}

/**
 * The space above a top-level item, and between its sections for a Sections
 * or Terms part (0 and the default are stored as unset, so it prints as
 * before). Moves live; undo groups one drag (page-editor.tsx).
 */
function ItemSpacing({ item, onProps }: { item: LayoutItem; onProps: (patch: Props) => void }) {
  return (
    <div className="space-y-3">
      <SpacingSlider label="Space above" value={spaceAboveOf(item.props)} max={SPACE_ABOVE_MAX} unit="pt" onChange={(value) => value !== spaceAboveOf(item.props) && onProps({ spaceAbove: value || undefined })} />
      {holdsSections(item) ? (
        <SpacingSlider
          label="Between sections"
          value={sectionGapShown(item.props)}
          max={SECTION_GAP_MAX}
          unit="pt"
          onChange={(value) => value !== sectionGapShown(item.props) && onProps({ sectionGap: value === SECTION_GAP_DEFAULT ? undefined : value })}
        />
      ) : null}
    </div>
  );
}

/** A Spacer's space as a slider (its own height in pt; until moved, the height of its size) and its line switch. */
function SpacerFields({ item, onProps, settings, onSettings }: { item: LayoutItem; onProps: (patch: Props) => void; settings: TemplateSettings; onSettings: OnSettings }) {
  const height = spacerHeightPt(item.props);
  return (
    <>
      <SpacingSlider label="Space" value={height} max={SPACER_HEIGHT_MAX} unit="pt" onChange={(value) => value !== height && onProps({ height: value })} />
      <FieldList fields={BLOCK_SPECS.Spacer.fields.filter((field) => field.kind !== "choice")} props={item.props ?? {}} onProps={onProps} settings={settings} onSettings={onSettings} />
    </>
  );
}

/** The panel of a selected top-level item: a part's options, a plain block's few options, or a pointer to Advanced; then its spacing. */
export function ItemPanel({
  item,
  itemKey,
  page,
  settings,
  documentType,
  fieldTypes,
  onProps,
  onPage,
  onSettings,
  onFields,
  onAdvanced,
}: {
  item: LayoutItem;
  /** The item's id on the page. */
  itemKey: string;
  /** The whole page (a header's elements can move to the customer part). */
  page: LayoutItem[];
  settings: TemplateSettings;
  documentType: string;
  /** The template's document types (null: all documents): which print fields its ticks list. */
  fieldTypes: readonly string[] | null;
  onProps: (patch: Props) => void;
  onPage: (page: LayoutItem[]) => void;
  onSettings: OnSettings;
  onFields: OnFields;
  /** Absent while the advanced editor is off for the account: such a block is then only moved, hidden or deleted. */
  onAdvanced?: () => void;
}) {
  if (isPartType(item.type)) {
    const type: PartType = item.type;
    const props = partProps(type, item.props) as unknown as Props;
    // A statement's table has its own columns: only the transaction's name can be changed.
    const fields = canPrint(documentType, "statement") && type === "LinesPart"
      ? PART_FIELDS[type].filter((field) => field.kind !== "setting" || field.key === "customDescriptionLabel").map((field) => (field.kind === "setting" ? { ...field, label: "Transaction" } : field))
      : PART_FIELDS[type];
    const zone = isZonePart(type) ? { page, item, id: itemKey, onPage } : undefined;
    return (
      <div className="space-y-4">
        {zone ? <ZonePictures zone={zone} /> : null}
        {fields.some((field) => field.kind === "setting" && field.perType) ? <WordingHint documentType={documentType} /> : null}
        <FieldList fields={fields} props={props} onProps={onProps} settings={settings} onSettings={onSettings} zone={zone} panel={type} scope={{ types: fieldTypes, documentType }} onFields={onFields} />
        <ItemSpacing item={item} onProps={onProps} />
      </div>
    );
  }
  const plain = PLAIN_FIELDS[item.type];
  return (
    <div className="space-y-4">
      {item.type === "Spacer" ? (
        <SpacerFields item={item} onProps={onProps} settings={settings} onSettings={onSettings} />
      ) : plain ? (
        <FieldList fields={plain} props={item.props ?? {}} onProps={onProps} settings={settings} onSettings={onSettings} />
      ) : onAdvanced ? (
        <div className="space-y-3">
          <p className="text-sm text-muted-foreground">Edit this block in Advanced.</p>
          <Button type="button" variant="secondary" size="sm" onClick={onAdvanced}>
            Open Advanced
          </Button>
        </div>
      ) : null}
      <ItemSpacing item={item} onProps={onProps} />
    </div>
  );
}

// ---------------------------------------------------------------------------
// Page panel

/** An uploaded template image: shows it, uploads a new one, removes it. */
function ImageField({ label, imageKey, settings, onSettings, fallback }: { label: string; imageKey: TemplateImageKey; settings: TemplateSettings; onSettings: OnSettings; fallback?: { src: string; note: string } }) {
  const input = useRef<HTMLInputElement>(null);
  const value = settings[imageKey];
  const shown = typeof value === "string" && value ? value : (fallback?.src ?? "");
  return (
    <FormField label={label}>
      <div className="flex items-center gap-2">
        {shown ? (
          // eslint-disable-next-line @next/next/no-img-element -- embedded data URL or the profile logo
          <img src={shown} alt="" className="h-9 max-w-[96px] rounded border border-border bg-white object-contain p-0.5" />
        ) : null}
        <Button type="button" variant="secondary" size="sm" onClick={() => input.current?.click()}>
          {value ? "Replace" : "Upload"}
        </Button>
        {value ? (
          <Button type="button" variant="ghost" size="sm" onClick={() => onSettings({ [imageKey]: null })}>
            Remove
          </Button>
        ) : null}
        <input
          ref={input}
          type="file"
          accept={IMAGE_ACCEPT}
          aria-label={label}
          className="hidden"
          onChange={async (event) => {
            const file = event.target.files?.[0];
            event.target.value = "";
            if (!file) return;
            const result = await prepareTemplateImage(imageKey, file, settings);
            if (!result.ok) return void toast.error(result.error);
            onSettings({ [imageKey]: result.dataUrl });
          }}
        />
      </div>
      {!value && fallback && shown ? <p className="text-xs text-muted-foreground">{fallback.note}</p> : null}
    </FormField>
  );
}

const shape = templateSettingsSchema.shape;
/** Each margin with the largest value the schema accepts. */
const MARGINS = [
  ["marginTop", "Top", shape.marginTop.unwrap().maxValue ?? 300],
  ["marginBottom", "Bottom", shape.marginBottom.unwrap().maxValue ?? 300],
  ["marginLeft", "Left", shape.marginLeft.unwrap().maxValue ?? 150],
  ["marginRight", "Right", shape.marginRight.unwrap().maxValue ?? 150],
] as const;

function MarginInput({ settingKey, label, max, value, onSettings }: { settingKey: (typeof MARGINS)[number][0]; label: string; max: number; value: number; onSettings: OnSettings }) {
  const id = useId();
  const [draft, setDraft] = useState(String(value));
  useEffect(() => setDraft(String(value)), [value]);
  return (
    <FormField label={label} htmlFor={id}>
      <Input
        id={id}
        type="number"
        inputMode="numeric"
        className="h-8 tabular"
        value={draft}
        onChange={(event) => {
          setDraft(event.target.value);
          const next = Number(event.target.value);
          if (event.target.value !== "" && Number.isInteger(next) && next >= 0) onSettings({ [settingKey]: Math.min(max, next) });
        }}
        onBlur={() => setDraft(String(value))}
      />
    </FormField>
  );
}

/** Top, bottom, left and right margins in points. */
export function MarginFields({ settings, onSettings }: { settings: TemplateSettings; onSettings: OnSettings }) {
  return (
    <div className="grid grid-cols-2 gap-3">
      {MARGINS.map(([key, label, max]) => (
        <MarginInput key={key} settingKey={key} label={label} max={max} value={settings[key] ?? 40} onSettings={onSettings} />
      ))}
    </div>
  );
}

const LETTERHEAD_OPTIONS = [
  { value: "digital", label: "None" },
  { value: "images", label: "Header and footer images" },
  { value: "background", label: "Background image" },
  { value: "preprinted", label: "Pre-printed paper" },
];

/**
 * The template's Fields list: every print field of its document types,
 * grouped, one tick each (written through the registry, so a field printed
 * in several places changes everywhere). Fields the page has nowhere for are
 * shown unticked and disabled.
 */
export function FieldsPanel({ settings, documentType, fieldTypes, onFields }: { settings: TemplateSettings; documentType: string; fieldTypes: readonly string[] | null; onFields: OnFields }) {
  const states = fieldStates(settings, null);
  const otherCurrencies = useOtherCurrencies();
  const fields = PRINT_FIELDS.filter((field) => fieldForTypes(field, fieldTypes) && states[field.key] && (otherCurrencies || field.key !== CURRENCY_PRINT_FIELD));
  return (
    <PrintFieldChecklist
      collapsible
      fields={fields}
      documentType={documentType}
      checked={(key) => states[key].available && states[key].on}
      disabled={(key) => !states[key].available}
      onChange={(key, on) => onFields({ [key]: on })}
    />
  );
}

export function PagePanel({
  settings,
  onSettings,
  onFields,
  onSpaceAbove,
  profileLogoUrl,
}: {
  settings: TemplateSettings;
  onSettings: OnSettings;
  onFields: OnFields;
  /** Sets the space above a top-level item (pt). */
  onSpaceAbove: (id: string, value: number) => void;
  profileLogoUrl: string;
}) {
  const watermarkId = useId();
  const letterhead = settings.letterheadMode ?? "digital";
  return (
    <div className="space-y-3">
      <GroupHeading>Look</GroupHeading>
      <ColorField label="Main colour" value={settings.primaryColor} fallback="#356fd0" onChange={(primaryColor) => onSettings({ primaryColor })} />
      <Choice
        label="Font"
        value={settings.fontName}
        onChange={(fontName) => onSettings({ fontName: fontName as TemplateSettings["fontName"] })}
        options={[
          { value: "Inter", label: "Inter" },
          { value: "Roboto", label: "Roboto" },
          { value: "Open Sans", label: "Open Sans" },
          { value: "Lato", label: "Lato" },
        ]}
      />
      <Choice
        label="Text size"
        value={settings.fontSize}
        onChange={(fontSize) => onSettings({ fontSize: fontSize as TemplateSettings["fontSize"] })}
        options={[
          { value: "small", label: "Small" },
          { value: "normal", label: "Normal" },
          { value: "large", label: "Large" },
        ]}
      />
      <ImageField label="Logo" imageKey="logoUrl" settings={settings} onSettings={onSettings} fallback={profileLogoUrl ? { src: profileLogoUrl, note: "From your business details" } : undefined} />

      <GroupHeading>Letterhead</GroupHeading>
      <Choice
        label="Letterhead"
        value={letterhead}
        options={LETTERHEAD_OPTIONS}
        // The uploaded images stay: they print again when "Header and footer images" is chosen.
        onChange={(mode) => onSettings({ letterheadMode: mode as TemplateSettings["letterheadMode"] })}
      />
      {letterhead === "images" ? (
        <>
          <ImageField label="Header image" imageKey="headerImageUrl" settings={settings} onSettings={onSettings} />
          <ImageField label="Footer image" imageKey="footerImageUrl" settings={settings} onSettings={onSettings} />
          <Choice
            label="Print the images on"
            value={settings.imagesRepeat ?? "every-page"}
            onChange={(imagesRepeat) => onSettings({ imagesRepeat: imagesRepeat as TemplateSettings["imagesRepeat"] })}
            options={[
              { value: "every-page", label: "Every page" },
              { value: "first-last", label: "First and last page" },
            ]}
          />
          <Choice
            label="Text and the images"
            value={settings.imagesSpace ?? "reserve"}
            onChange={(imagesSpace) => onSettings({ imagesSpace: imagesSpace as TemplateSettings["imagesSpace"] })}
            options={[
              { value: "reserve", label: "Keep clear" },
              { value: "overlap", label: "Run over" },
            ]}
          />
        </>
      ) : null}
      {letterhead === "background" ? <ImageField label="Background image" imageKey="letterheadBackgroundUrl" settings={settings} onSettings={onSettings} /> : null}

      <GroupHeading>Margins (pt)</GroupHeading>
      <MarginFields settings={settings} onSettings={onSettings} />

      <GroupHeading>Spacing</GroupHeading>
      <SpacingControls
        options={Object.fromEntries(PRINT_OPTIONS.map((option) => [option.key, printOptionValue(settings, option)])) as Required<PrintOptionChoices>}
        sections={pageSections(settings)}
        onOption={(key, value) => {
          const option = PRINT_OPTIONS.find((candidate) => candidate.key === key)!;
          if (value === printOptionValue(settings, option)) return;
          // The default is stored as unset, so the template prints as it did before the option.
          onSettings({ [key]: withPrintOption(settings, key, value)[key] } as Partial<TemplateSettings>);
        }}
        onGap={(id, value) => onSpaceAbove(id, value)}
      />

      <GroupHeading>Signature</GroupHeading>
      <ImageField label="Signature or stamp" imageKey="signatureImageUrl" settings={settings} onSettings={onSettings} />

      <GroupHeading>Page</GroupHeading>
      <FieldList fields={[{ kind: "print", group: "page" }]} props={{}} onProps={() => undefined} settings={settings} onSettings={onSettings} panel="page" scope={{ types: null, documentType: "" }} onFields={onFields} />
      <FormField label="Watermark" htmlFor={watermarkId}>
        <Input id={watermarkId} className="h-8" value={settings.watermarkText ?? ""} maxLength={30} onChange={(event) => onSettings({ watermarkText: event.target.value })} />
      </FormField>
    </div>
  );
}
