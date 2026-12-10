"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { ArrowDown, ArrowUp, Blocks, Eye, EyeOff, Redo2, Undo2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Label } from "@/components/ui/label";
import { SegmentedControl } from "@/components/ui/segmented-control";
import { Switch } from "@/components/ui/switch";
import { Select } from "@/components/ui/select";
import { cn } from "@/lib/cn";
import {
  DESIGN_PRESETS,
  PART_LABELS,
  designToLayout,
  partBlocks,
  type Design,
  type FooterArrangement,
  type HeaderArrangement,
  type PartKey,
  type PartiesArrangement,
} from "./design";
import { layoutCss, renderBlockHtml, renderLayoutDocument, type LayoutContext } from "./layout-html";
import type { TemplateSettings } from "../template-settings";

/**
 * Designer (beta): pick a design from the gallery, then click a part of the
 * page to change it. Parts move with the arrows and hide with the eye.
 */

const PAGE_WIDTH = 794;
const pt = (value: number | undefined) => `${value ?? 40}pt`;

type Selected = PartKey | "page";
/** Read only in event handlers (undo steps). */
const clock = () => Date.now();
type PageLook = Pick<TemplateSettings, "primaryColor" | "fontName" | "fontSize">;
type Snapshot = { design: Design; page: PageLook };

export default function TemplateDesigner({
  design,
  context,
  onDesignChange: applyDesign,
  onSettingsChange: applySettings,
  onEditAsBlocks,
}: {
  design: Design;
  /** Sample document and the template's look (colour, font, logo). */
  context: LayoutContext;
  onDesignChange: (design: Design) => void;
  onSettingsChange: (patch: Partial<TemplateSettings>) => void;
  /** Turns this design into a Blocks (beta) page for free editing. */
  onEditAsBlocks?: () => void;
}) {
  const [selected, setSelected] = useState<Selected>("page");
  const visible = design.order.filter((key) => !design.hidden.includes(key));

  // Undo and redo: one step per click, typing in a box counts as one step.
  const past = useRef<Snapshot[]>([]);
  const future = useRef<Snapshot[]>([]);
  const lastStep = useRef(0);
  const lastTyped = useRef<Element | null>(null);
  const [, setSteps] = useState(0);
  const { primaryColor, fontName, fontSize } = context.settings;
  const current = (): Snapshot => ({ design, page: { primaryColor, fontName, fontSize } });
  function remember() {
    // Typing in one box is one step; every click is its own step.
    const typing = document.activeElement?.matches("textarea, input:not([type]), input[type=text]") ? document.activeElement : null;
    const now = clock();
    if (!typing || typing !== lastTyped.current || now - lastStep.current > 1500) {
      past.current = [...past.current.slice(-49), current()];
      future.current = [];
    }
    lastStep.current = now;
    lastTyped.current = typing;
    setSteps((n) => n + 1);
  }
  const onDesignChange = (next: Design) => {
    remember();
    applyDesign(next);
  };
  const onSettingsChange = (patch: Partial<TemplateSettings>) => {
    remember();
    applySettings(patch);
  };
  function restore(from: React.RefObject<Snapshot[]>, to: React.RefObject<Snapshot[]>) {
    const snapshot = from.current.at(-1);
    if (!snapshot) return;
    from.current = from.current.slice(0, -1);
    to.current = [...to.current, current()];
    lastTyped.current = null;
    applyDesign(snapshot.design);
    applySettings(snapshot.page);
    setSteps((n) => n + 1);
  }
  const undo = () => restore(past, future);
  const redo = () => restore(future, past);
  const keys = useRef({ undo, redo });
  keys.current = { undo, redo };
  useEffect(() => {
    function onKey(event: KeyboardEvent) {
      if (!(event.ctrlKey || event.metaKey) || event.key.toLowerCase() !== "z") return;
      const target = event.target as HTMLElement | null;
      if (target?.closest("input, textarea, select, [contenteditable]")) return;
      event.preventDefault();
      if (event.shiftKey) keys.current.redo();
      else keys.current.undo();
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const set = <K extends keyof Design>(key: K, value: Partial<Design[K]>) =>
    onDesignChange({ ...design, [key]: { ...(design[key] as object), ...(value as object) } as Design[K] });

  function move(key: PartKey, direction: -1 | 1) {
    const order = [...design.order];
    // Move past hidden parts so each click visibly changes the page.
    let target = order.indexOf(key) + direction;
    while (target >= 0 && target < order.length && design.hidden.includes(order[target])) target += direction;
    if (target < 0 || target >= order.length) return;
    order.splice(order.indexOf(key), 1);
    order.splice(target, 0, key);
    onDesignChange({ ...design, order });
  }

  function toggleHidden(key: PartKey) {
    const hidden = design.hidden.includes(key) ? design.hidden.filter((k) => k !== key) : [...design.hidden, key];
    onDesignChange({ ...design, hidden });
    setSelected(design.hidden.includes(key) ? key : "page");
  }

  return (
    <div className="space-y-4">
      <PresetGallery current={design.preset} context={context} onPick={(preset) => {
        onDesignChange(preset.design);
        onSettingsChange({ primaryColor: preset.primaryColor });
        setSelected("page");
      }} />

      <div className="flex flex-wrap items-center gap-2">
        <Button variant="ghost" size="sm" className="gap-1.5" onClick={undo} disabled={!past.current.length}>
          <Undo2 className="size-3.5" /> Undo
        </Button>
        <Button variant="ghost" size="sm" className="gap-1.5" onClick={redo} disabled={!future.current.length}>
          <Redo2 className="size-3.5" /> Redo
        </Button>
        {onEditAsBlocks ? (
          <Button variant="ghost" size="sm" className="ml-auto gap-1.5" onClick={onEditAsBlocks}>
            <Blocks className="size-3.5" /> Edit as blocks
          </Button>
        ) : null}
      </div>

      <div className="grid items-start gap-4 lg:grid-cols-[minmax(0,1fr)_300px]">
        <div className="overflow-x-auto rounded-xl bg-surface-muted p-4">
          <style>{layoutCss(context.settings)}{designerCss}</style>
          <div
            className="l-page l-print mx-auto bg-white shadow-sm"
            style={{ width: PAGE_WIDTH, minHeight: 1123, padding: `${pt(context.settings.marginTop)} ${pt(context.settings.marginRight)} ${pt(context.settings.marginBottom)} ${pt(context.settings.marginLeft)}` }}
            onClick={() => setSelected("page")}
          >
            {visible.map((key, index) => (
              <div
                key={key}
                data-part={key}
                className={cn("d-part", selected === key && "d-selected")}
                onClick={(event) => {
                  event.stopPropagation();
                  setSelected(key);
                }}
              >
                <div className="d-tools" onClick={(event) => event.stopPropagation()}>
                  <span className="d-name">{PART_LABELS[key]}</span>
                  <button type="button" aria-label={`Move ${PART_LABELS[key]} up`} disabled={index === 0} onClick={() => move(key, -1)}>
                    <ArrowUp className="size-3.5" />
                  </button>
                  <button type="button" aria-label={`Move ${PART_LABELS[key]} down`} disabled={index === visible.length - 1} onClick={() => move(key, 1)}>
                    <ArrowDown className="size-3.5" />
                  </button>
                  <button type="button" aria-label={`Hide ${PART_LABELS[key]}`} onClick={() => toggleHidden(key)}>
                    <EyeOff className="size-3.5" />
                  </button>
                </div>
                <div dangerouslySetInnerHTML={{ __html: partBlocks(design, key).map((item) => renderBlockHtml(item, context)).join("") }} />
              </div>
            ))}
          </div>
          {design.hidden.length ? (
            <div className="mx-auto mt-3 flex max-w-[794px] flex-wrap items-center gap-2 text-xs text-muted-foreground">
              Hidden:
              {design.hidden.map((key) => (
                <button key={key} type="button" onClick={() => toggleHidden(key)} className="inline-flex items-center gap-1 rounded-full border border-border bg-surface px-2 py-0.5 text-foreground hover:bg-surface-muted">
                  <Eye className="size-3" /> {PART_LABELS[key]}
                </button>
              ))}
            </div>
          ) : null}
        </div>

        <aside className="sticky top-36 space-y-4 rounded-xl border border-border bg-surface p-4 shadow-xs" aria-label="Options">
          <h3 className="text-sm font-semibold text-foreground">{selected === "page" ? "Page" : PART_LABELS[selected]}</h3>
          {selected === "page" ? (
            <PageOptions settings={context.settings} onSettingsChange={onSettingsChange} />
          ) : (
            <PartOptions part={selected} design={design} set={set} />
          )}
          {selected === "page" ? <p className="text-xs text-muted-foreground">Click a part of the page to change it.</p> : null}
        </aside>
      </div>
    </div>
  );
}

const designerCss = `
.d-part{position:relative;cursor:pointer;outline:1px dashed transparent;outline-offset:4px;border-radius:2px}
.d-part:hover{outline-color:#93c5fd}
.d-selected,.d-selected:hover{outline:2px solid #2563eb}
.d-tools{position:absolute;top:-30px;right:-4px;display:none;align-items:center;gap:2px;background:#fff;border:1px solid #d1d5db;border-radius:6px;padding:2px 4px;z-index:5;font-family:system-ui,sans-serif;font-size:12px;color:#374151;box-shadow:0 1px 3px rgba(0,0,0,.1)}
.d-part:hover>.d-tools,.d-selected>.d-tools{display:flex}
.d-tools button{display:grid;place-items:center;width:22px;height:22px;border-radius:4px}
.d-tools button:hover{background:#f3f4f6}.d-tools button:disabled{opacity:.35}
.d-name{padding:0 6px 0 2px;font-weight:600}
.d-part[data-part="note"] .l-empty,.d-part[data-part="bank"] .l-empty{display:block}
`;

function PresetGallery({ current, context, onPick }: { current: string; context: LayoutContext; onPick: (preset: (typeof DESIGN_PRESETS)[number]) => void }) {
  const thumbs = useMemo(
    () =>
      DESIGN_PRESETS.map((preset) => ({
        preset,
        html: renderLayoutDocument(designToLayout(preset.design), { ...context, settings: { ...context.settings, primaryColor: preset.primaryColor } }, { pagePadding: true }),
      })),
    [context],
  );
  return (
    <div className="flex gap-3 overflow-x-auto pb-1" role="group" aria-label="Designs">
      {thumbs.map(({ preset, html }) => (
        <button
          key={preset.key}
          type="button"
          onClick={() => onPick(preset)}
          aria-pressed={current === preset.key}
          className={cn(
            "w-40 shrink-0 rounded-lg border bg-surface p-2 text-left transition-colors",
            current === preset.key ? "border-primary ring-2 ring-primary/30" : "border-border hover:border-primary/50",
          )}
        >
          <div className="pointer-events-none h-44 overflow-hidden rounded border border-border bg-white">
            <iframe title={preset.label} srcDoc={html} sandbox="" tabIndex={-1} style={{ width: PAGE_WIDTH, height: 1123, border: 0, transform: "scale(0.175)", transformOrigin: "0 0" }} />
          </div>
          <div className="mt-2 text-sm font-medium text-foreground">{preset.label}</div>
          <div className="line-clamp-2 text-xs text-muted-foreground">{preset.description}</div>
        </button>
      ))}
    </div>
  );
}

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="space-y-1.5">
      <Label className="text-xs">{label}</Label>
      {children}
    </div>
  );
}

function Toggle({ label, checked, onChange }: { label: string; checked: boolean; onChange: (checked: boolean) => void }) {
  return (
    <label className="flex items-center justify-between gap-3 text-sm">
      {label}
      <Switch checked={checked} onCheckedChange={onChange} aria-label={label} />
    </label>
  );
}

function ColorInput({ label, value, fallback, onChange }: { label: string; value: string; fallback: string; onChange: (value: string) => void }) {
  return (
    <Field label={label}>
      <div className="flex items-center gap-2">
        <input type="color" aria-label={label} value={value || fallback} onChange={(event) => onChange(event.target.value)} className="h-8 w-10 cursor-pointer rounded border border-border bg-transparent p-0" />
        <span className="text-xs text-muted-foreground">{value || "Template colour"}</span>
        {value ? (
          <button type="button" className="text-xs text-primary hover:underline" onClick={() => onChange("")}>
            Reset
          </button>
        ) : null}
      </div>
    </Field>
  );
}

/** Arrangement choices drawn as tiny page sketches. */
function Arrangements<T extends string>({ value, options, onChange }: { value: T; options: { value: T; label: string; sketch: React.ReactNode }[]; onChange: (value: T) => void }) {
  return (
    <div className="grid grid-cols-2 gap-2">
      {options.map((option) => (
        <button
          key={option.value}
          type="button"
          aria-pressed={value === option.value}
          onClick={() => onChange(option.value)}
          className={cn("rounded-md border p-1.5 text-left text-[11px]", value === option.value ? "border-primary bg-primary/5 text-foreground" : "border-border text-muted-foreground hover:border-primary/50")}
        >
          <div className="mb-1 flex h-8 items-stretch gap-0.5 rounded bg-surface-muted p-1">{option.sketch}</div>
          {option.label}
        </button>
      ))}
    </div>
  );
}

const box = (grow: number, tone: "logo" | "title" | "text" | "empty" = "text") => (
  <span style={{ flex: grow }} className={cn("rounded-[2px]", tone === "logo" ? "bg-primary/50" : tone === "title" ? "bg-foreground/50" : tone === "empty" ? "" : "bg-foreground/15")} />
);

function PageOptions({ settings, onSettingsChange }: { settings: TemplateSettings; onSettingsChange: (patch: Partial<TemplateSettings>) => void }) {
  return (
    <div className="space-y-4">
      <ColorInput label="Main colour" value={settings.primaryColor} fallback="#356fd0" onChange={(primaryColor) => primaryColor && onSettingsChange({ primaryColor })} />
      <Field label="Font">
        <Select
          ariaLabel="Font"
          value={settings.fontName}
          allowClear={false}
          onValueChange={(fontName) => fontName && onSettingsChange({ fontName: fontName as TemplateSettings["fontName"] })}
          options={[
            { value: "Inter", label: "Inter" },
            { value: "Roboto", label: "Roboto" },
            { value: "Open Sans", label: "Open Sans" },
            { value: "Lato", label: "Lato" },
          ]}
        />
      </Field>
      <Field label="Text size">
        <SegmentedControl
          ariaLabel="Text size"
          size="sm"
          value={settings.fontSize}
          onValueChange={(fontSize) => onSettingsChange({ fontSize })}
          options={[
            { value: "small", label: "Small" },
            { value: "normal", label: "Normal" },
            { value: "large", label: "Large" },
          ]}
        />
      </Field>
      <p className="text-xs text-muted-foreground">The logo, letterhead, margins and bank details are under More settings below.</p>
    </div>
  );
}

function PartOptions({ part, design, set }: { part: PartKey; design: Design; set: <K extends keyof Design>(key: K, value: Partial<Design[K]>) => void }) {
  switch (part) {
    case "header": {
      const h = design.header;
      return (
        <div className="space-y-4">
          <Field label="Arrangement">
            <Arrangements<HeaderArrangement>
              value={h.arrangement}
              onChange={(arrangement) => set("header", { arrangement })}
              options={[
                { value: "logo-left", label: "Logo left", sketch: <>{box(1, "logo")}{box(1, "title")}{box(1)}</> },
                { value: "logo-center", label: "Logo centre", sketch: <>{box(1)}{box(1, "logo")}{box(1)}</> },
                { value: "logo-right", label: "Logo right", sketch: <>{box(1, "title")}{box(1, "empty")}{box(1, "logo")}</> },
                { value: "letterhead", label: "Letterhead", sketch: <>{box(1, "logo")}{box(2)}</> },
              ]}
            />
          </Field>
          <Field label="Logo size">
            <SegmentedControl ariaLabel="Logo size" size="sm" value={h.logoSize} onValueChange={(logoSize) => set("header", { logoSize })} options={[{ value: "small", label: "Small" }, { value: "medium", label: "Medium" }, { value: "large", label: "Large" }]} />
          </Field>
          <Field label="Title">
            <Input value={h.titleText} maxLength={60} onChange={(event) => set("header", { titleText: event.target.value })} />
          </Field>
          <Field label="Title size">
            <SegmentedControl ariaLabel="Title size" size="sm" value={h.titleSize} onValueChange={(titleSize) => set("header", { titleSize })} options={[{ value: "small", label: "Small" }, { value: "medium", label: "Medium" }, { value: "large", label: "Large" }]} />
          </Field>
          <Toggle label="Your address, phone and TRN" checked={h.showCompanyDetails} onChange={(showCompanyDetails) => set("header", { showCompanyDetails })} />
        </div>
      );
    }
    case "parties": {
      const p = design.parties;
      return (
        <div className="space-y-4">
          <Field label="Arrangement">
            <Arrangements<PartiesArrangement>
              value={p.arrangement}
              onChange={(arrangement) => set("parties", { arrangement })}
              options={[
                { value: "customer", label: "Customer box", sketch: <>{box(1)}{box(1, "empty")}</> },
                { value: "two-boxes", label: "Customer and you", sketch: <>{box(1)}{box(1)}</> },
                { value: "customer-details", label: "Customer and dates", sketch: <>{box(1)}{box(1, "title")}</> },
              ]}
            />
          </Field>
          <Field label="Heading">
            <SegmentedControl ariaLabel="Heading" size="sm" value={p.headingStyle} onValueChange={(headingStyle) => set("parties", { headingStyle })} options={[{ value: "bar", label: "Bar" }, { value: "underline", label: "Underline" }, { value: "plain", label: "Plain" }]} />
          </Field>
          {p.headingStyle !== "plain" ? <ColorInput label="Heading colour" value={p.headingColor} fallback="#356fd0" onChange={(headingColor) => set("parties", { headingColor })} /> : null}
          <Toggle label="Border around the box" checked={p.box === "border"} onChange={(on) => set("parties", { box: on ? "border" : "none" })} />
          <Field label="Labels">
            <SegmentedControl ariaLabel="Labels" size="sm" value={p.labelStyle} onValueChange={(labelStyle) => set("parties", { labelStyle })} options={[{ value: "table", label: "Label : value" }, { value: "stacked", label: "Label above" }]} />
          </Field>
          <Toggle label="Email" checked={p.showEmail} onChange={(showEmail) => set("parties", { showEmail })} />
          <Toggle label="Phone" checked={p.showPhone} onChange={(showPhone) => set("parties", { showPhone })} />
        </div>
      );
    }
    case "subject":
      return (
        <Field label="Style">
          <SegmentedControl ariaLabel="Style" size="sm" value={design.subject.style} onValueChange={(style) => set("subject", { style })} options={[{ value: "bar", label: "Grey bar" }, { value: "plain", label: "Plain" }]} />
        </Field>
      );
    case "sectionsAbove":
    case "sectionsBelow":
    case "lines": {
      const isLines = part === "lines";
      const look = isLines ? design.lines : design.sections;
      const key = isLines ? "lines" : "sections";
      return (
        <div className="space-y-4">
          {!isLines ? (
            <Field label="Section titles">
              <SegmentedControl ariaLabel="Section titles" size="sm" value={design.sections.headingStyle} onValueChange={(headingStyle) => set("sections", { headingStyle })} options={[{ value: "bar", label: "Bar" }, { value: "underline", label: "Underline" }, { value: "plain", label: "Plain" }]} />
            </Field>
          ) : null}
          <ColorInput label="Header colour" value={look.headerColor} fallback="#356fd0" onChange={(headerColor) => set(key, { headerColor })} />
          <ColorInput label="Header text" value={look.headerTextColor} fallback="#ffffff" onChange={(headerTextColor) => set(key, { headerTextColor: headerTextColor || "#ffffff" })} />
          <Field label="Borders">
            <SegmentedControl ariaLabel="Borders" size="sm" value={look.borders} onValueChange={(borders) => set(key, { borders })} options={[{ value: "grid", label: "Grid" }, { value: "rows", label: "Rows" }, { value: "none", label: "None" }]} />
          </Field>
          <Toggle label="Shade alternate rows" checked={look.zebra} onChange={(zebra) => set(key, { zebra })} />
          {isLines ? (
            <>
              <Toggle label="Number the rows" checked={design.lines.numbered} onChange={(numbered) => set("lines", { numbered })} />
              <Toggle label="Unit column" checked={design.lines.showUnit} onChange={(showUnit) => set("lines", { showUnit })} />
              <Toggle label="Totals inside the table" checked={design.totals.placement === "in-table"} onChange={(on) => set("totals", { placement: on ? "in-table" : "box" })} />
              <p className="text-xs text-muted-foreground">Column names are under More settings → Wording.</p>
            </>
          ) : (
            <p className="text-xs text-muted-foreground">The sections themselves are added on each document with Add section.</p>
          )}
        </div>
      );
    }
    case "totals": {
      const t = design.totals;
      return (
        <div className="space-y-4">
          <Field label="Placement">
            <SegmentedControl ariaLabel="Placement" size="sm" value={t.placement} onValueChange={(placement) => set("totals", { placement })} options={[{ value: "box", label: "Box on the right" }, { value: "in-table", label: "In the table" }]} />
          </Field>
          {t.placement === "box" ? (
            <>
              <Field label="Width">
                <SegmentedControl ariaLabel="Width" size="sm" value={t.width} onValueChange={(width) => set("totals", { width })} options={[{ value: "half", label: "Half" }, { value: "full", label: "Full" }]} />
              </Field>
              <Field label="Heading bar (optional)">
                <Input value={t.title} maxLength={60} onChange={(event) => set("totals", { title: event.target.value })} />
              </Field>
            </>
          ) : null}
          <Field label="Subtotal label">
            <Input value={t.subtotalLabel} maxLength={60} onChange={(event) => set("totals", { subtotalLabel: event.target.value })} />
          </Field>
          <Field label="VAT label">
            <Input value={t.taxLabel} maxLength={60} onChange={(event) => set("totals", { taxLabel: event.target.value })} />
          </Field>
          <Field label="Total label">
            <Input value={t.totalLabel} maxLength={60} onChange={(event) => set("totals", { totalLabel: event.target.value })} />
          </Field>
          <Toggle label="Amount in words" checked={t.showInWords} onChange={(showInWords) => set("totals", { showInWords })} />
          {t.showInWords ? (
            <Field label="Words band">
              <SegmentedControl ariaLabel="Words band" size="sm" value={t.wordsStyle} onValueChange={(wordsStyle) => set("totals", { wordsStyle })} options={[{ value: "bar", label: "Coloured" }, { value: "light", label: "Light" }]} />
            </Field>
          ) : null}
        </div>
      );
    }
    case "terms": {
      const t = design.terms;
      return (
        <div className="space-y-4">
          <Field label="Title above the terms">
            <Input value={t.title} maxLength={60} onChange={(event) => set("terms", { title: event.target.value })} />
          </Field>
          <Field label="Section headings">
            <SegmentedControl ariaLabel="Section headings" size="sm" value={t.headingStyle} onValueChange={(headingStyle) => set("terms", { headingStyle })} options={[{ value: "bar", label: "Bar" }, { value: "plain", label: "Plain" }]} />
          </Field>
          {t.headingStyle === "bar" ? <ColorInput label="Bar colour" value={t.headingColor === "#e5e7eb" ? "" : t.headingColor} fallback="#e5e7eb" onChange={(headingColor) => set("terms", { headingColor: headingColor || "#e5e7eb" })} /> : null}
        </div>
      );
    }
    case "bank": {
      const b = design.bank;
      return (
        <div className="space-y-4">
          <Field label="Heading">
            <Input value={b.title} maxLength={60} onChange={(event) => set("bank", { title: event.target.value })} />
          </Field>
          <Field label="Heading style">
            <SegmentedControl ariaLabel="Heading style" size="sm" value={b.headingStyle} onValueChange={(headingStyle) => set("bank", { headingStyle })} options={[{ value: "bar", label: "Bar" }, { value: "underline", label: "Underline" }, { value: "plain", label: "Plain" }]} />
          </Field>
          <Toggle label="Border around the box" checked={b.box === "border"} onChange={(on) => set("bank", { box: on ? "border" : "none" })} />
          <p className="text-xs text-muted-foreground">The bank account comes from Banking → Accounts: the invoice&apos;s payment bank account, else the default in Settings → E-invoicing.</p>
        </div>
      );
    }
    case "note": {
      const n = design.note;
      return (
        <div className="space-y-4">
          <Field label="Text">
            <Textarea value={n.text} rows={4} maxLength={1000} onChange={(event) => set("note", { text: event.target.value })} />
          </Field>
          <Field label="Align">
            <SegmentedControl ariaLabel="Align" size="sm" value={n.align} onValueChange={(align) => set("note", { align })} options={[{ value: "left", label: "Left" }, { value: "center", label: "Centre" }, { value: "right", label: "Right" }]} />
          </Field>
          <Toggle label="Bold" checked={n.bold} onChange={(bold) => set("note", { bold })} />
          <Toggle label="Box around it" checked={n.boxed} onChange={(boxed) => set("note", { boxed })} />
        </div>
      );
    }
    case "footer": {
      const f = design.footer;
      return (
        <div className="space-y-4">
          <Field label="Arrangement">
            <Arrangements<FooterArrangement>
              value={f.arrangement}
              onChange={(arrangement) => set("footer", { arrangement })}
              options={[
                { value: "signature-right", label: "Signature right", sketch: <>{box(2, "empty")}{box(1)}</> },
                { value: "two-signatures", label: "Customer and you", sketch: <>{box(1)}{box(1, "empty")}{box(1)}</> },
                { value: "text-only", label: "Text only", sketch: <>{box(3)}</> },
              ]}
            />
          </Field>
          <Field label="Text">
            <Input value={f.text} maxLength={200} onChange={(event) => set("footer", { text: event.target.value })} />
          </Field>
          {f.arrangement !== "text-only" ? (
            <Field label="Your signature label">
              <Input value={f.signatureLabel} maxLength={60} onChange={(event) => set("footer", { signatureLabel: event.target.value })} />
            </Field>
          ) : null}
          {f.arrangement === "two-signatures" ? (
            <Field label="Customer signature label">
              <Input value={f.customerLabel} maxLength={60} onChange={(event) => set("footer", { customerLabel: event.target.value })} />
            </Field>
          ) : null}
        </div>
      );
    }
  }
}
