"use client";

import { useCallback, useEffect, useMemo, useRef, useState, type Dispatch, type SetStateAction } from "react";
import dynamic from "next/dynamic";
import { ArrowLeft, Eye, LoaderCircle, Redo2, Undo2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { ChoiceCard, ChoiceCardGroup } from "@/components/ui/choice-card";
import { SegmentedControl } from "@/components/ui/segmented-control";
import { useConfirmDialog } from "@/components/ui/confirm-dialog";
import { useAccountFeature } from "@/components/permissions-provider";
import { toast } from "@/lib/toast";
import { resolveDocumentVariant } from "../document-variant";
import type { TemplateSettings } from "../template-settings";
import type { DocumentTemplateData } from "../types";
import { isHidden, layoutItems, parseLayout, renderLayoutDocument, showBlock, type LayoutContext, type LayoutData, type LayoutItem } from "./layout-html";
import { PAGE_PRESETS, expandPage, isPartType, itemId, itemLabel, newItemId, newPart, pageIds, presetPage, type PagePreset, type PartType } from "./parts";
import { handOverHiddenParts, hidePart } from "./parts-view";
import { applyTypeFields, setTemplateFields, typeFieldOfPart } from "../print-fields";
import { setItemGap } from "./spacing";
import { FieldsPanel, ItemPanel, PagePanel } from "./part-panels";
import { PAGE_HEIGHT, PAGE_WIDTH } from "./page-sheet";
import { fetchPreviewPdf } from "./preview-pdf";
import { MorphFrame } from "../components/morph-frame";
import { withViewTransition } from "./view-transition";
import { SimpleCanvas, type AddChoice } from "./simple-canvas";

// Puck loads only when Advanced is opened.
const LayoutEditor = dynamic(() => import("./layout-editor"), { ssr: false });

/**
 * The one PDF template editor: a page of smart parts (layout/parts.ts),
 * edited in Simple (click a part of the A4 page, change it in the side
 * panel, drag to reorder) or Advanced (Puck, full screen: drag blocks
 * between zones and parts) on the same data. Undo and redo cover every
 * change, the page settings included.
 */

type Mode = "simple" | "advanced";
/** Read only in event handlers (undo steps). */
const clock = () => Date.now();

/** JSON with object keys sorted, to compare pages whatever order their props are in. */
function stableJson(value: unknown): string {
  return JSON.stringify(value, (_key, inner) =>
    inner && typeof inner === "object" && !Array.isArray(inner) ? Object.fromEntries(Object.entries(inner as Record<string, unknown>).sort(([a], [b]) => a.localeCompare(b))) : inner,
  );
}

/**
 * The settings without the starting design's name: once the page is edited
 * it is no longer that design, so its card stops showing as chosen.
 */
function withoutPreset(settings: TemplateSettings): TemplateSettings {
  const layout = parseLayout(settings.layout);
  if (layout.root?.props?.preset === undefined) return settings;
  const props = { ...layout.root.props };
  delete props.preset;
  return { ...settings, layout: { ...layout, root: { ...layout.root, props } } as TemplateSettings["layout"] };
}

function withContent(settings: TemplateSettings, content: LayoutItem[]): TemplateSettings {
  const layout = parseLayout(settings.layout);
  return { ...settings, layout: { root: layout.root ?? { props: {} }, content } as TemplateSettings["layout"] };
}

/** The settings a while after they stop changing (preset thumbnails do not redraw on every key). */
function useSettled<T>(value: T, delay: number): T {
  const [settled, setSettled] = useState(value);
  useEffect(() => {
    const timer = setTimeout(() => setSettled(value), delay);
    return () => clearTimeout(timer);
  }, [value, delay]);
  return settled;
}

export default function PageEditor({
  businessId,
  documentType,
  settings,
  setSettings,
  sample,
  profileLogoUrl,
  resetKey,
  saveButton,
  fieldTypes = null,
}: {
  businessId: string;
  /** The document type being previewed and worded. */
  documentType: string;
  /** The document types the template is used for (null: all documents): which print fields its lists show. */
  fieldTypes?: readonly string[] | null;
  /** One document type's view of the template (its wording in the flat custom* fields). */
  settings: TemplateSettings;
  setSettings: Dispatch<SetStateAction<TemplateSettings>>;
  sample: DocumentTemplateData;
  profileLogoUrl: string;
  /** Changes when the settings are replaced from outside (discard, another document type): history restarts. */
  resetKey: string | number;
  /** The template's Save button, shown in Advanced's full-screen bar. */
  saveButton: React.ReactNode;
}) {
  const { ask, dialog: confirmDialog } = useConfirmDialog();
  // The platform admin can switch Advanced off for the account: pages made there stay editable in Simple.
  const advancedOn = useAccountFeature("pdf.advanced_editor");
  const [mode, setMode] = useState<Mode>("simple");
  const [selected, setSelected] = useState<string>("page");
  // With the page selected, the side panel shows the page's options or the template's Fields list.
  const [pageTab, setPageTab] = useState<"page" | "fields">("page");
  // Puck reads its data once: a new key remounts it when the page is replaced from outside.
  const [puckKey, setPuckKey] = useState(0);

  const layout = useMemo<LayoutData>(() => parseLayout(settings.layout), [settings.layout]);
  const content = layout.content ?? [];
  // The template as the previewed document type prints it (a delivery note without its amounts); edits go to `settings`.
  const typed = useMemo(() => applyTypeFields(settings, documentType), [settings, documentType]);
  const context = useMemo<LayoutContext>(() => ({ data: sample, variant: resolveDocumentVariant(documentType, typed, sample), settings: typed }), [documentType, sample, typed]);

  // Undo and redo: one step per click; typing in one box is one step.
  const past = useRef<TemplateSettings[]>([]);
  const future = useRef<TemplateSettings[]>([]);
  const lastStep = useRef(0);
  const lastTyped = useRef<Element | null>(null);
  const [, setSteps] = useState(0);
  const current = useRef(settings);
  useEffect(() => {
    current.current = settings;
  }, [settings]);

  useEffect(() => {
    past.current = [];
    future.current = [];
    lastTyped.current = null;
    setSteps((n) => n + 1);
    setPuckKey((key) => key + 1);
  }, [resetKey]);

  const remember = useCallback(() => {
    const active = document.activeElement;
    // Typing in one box, or dragging one slider, is one step.
    const typing = active?.matches("textarea, input:not([type]), input[type=text], input[type=number], input[type=range]") ? active : null;
    const now = clock();
    if (!typing || typing !== lastTyped.current || now - lastStep.current > 1500) {
      past.current = [...past.current.slice(-49), current.current];
      future.current = [];
    }
    lastStep.current = now;
    lastTyped.current = typing;
    setSteps((n) => n + 1);
  }, []);

  /** Every change goes through here, so it can be undone (picking a starting design keeps its name on the page). */
  const change = useCallback(
    (next: (prev: TemplateSettings) => TemplateSettings, options: { keepPreset?: boolean } = {}) => {
      remember();
      setSettings(options.keepPreset ? next : (prev) => withoutPreset(next(prev)));
    },
    [remember, setSettings],
  );

  function restore(from: React.RefObject<TemplateSettings[]>, to: React.RefObject<TemplateSettings[]>) {
    const snapshot = from.current.at(-1);
    if (!snapshot) return;
    from.current = from.current.slice(0, -1);
    to.current = [...to.current, current.current];
    lastTyped.current = null;
    setSettings(snapshot);
    setPuckKey((key) => key + 1);
    setSteps((n) => n + 1);
  }
  const undo = () => restore(past, future);
  const redo = () => restore(future, past);
  const keys = useRef({ undo, redo });
  useEffect(() => {
    keys.current = { undo, redo };
  });
  useEffect(() => {
    // Advanced has its own Ctrl+Z (Puck's), which reaches this history through its changes.
    if (mode !== "simple") return;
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
  }, [mode]);

  // ---------------------------------------------------------------------------
  // Page changes

  const onSettings = useCallback((patch: Partial<TemplateSettings>) => change((prev) => ({ ...prev, ...patch })), [change]);
  const onFields = useCallback((choices: Record<string, boolean>) => change((prev) => setTemplateFields(prev, documentType, choices)), [change, documentType]);
  const editContent = (edit: (items: LayoutItem[]) => LayoutItem[]) => change((prev) => withContent(prev, edit(parseLayout(prev.layout).content ?? [])));
  const indexOf = (items: LayoutItem[], id: string) => items.findIndex((item, index) => itemId(item, index) === id);

  function updateItem(id: string, patch: Record<string, unknown>) {
    editContent((items) => items.map((item, index) => (itemId(item, index) === id ? { ...item, props: { ...item.props, ...patch } } : item)));
  }

  /** The space above a top-level item (pt; 0 is stored as unset). */
  const setSpaceAbove = (id: string, value: number) => editContent((items) => setItemGap(items, id, "spaceAbove", value));

  function step(id: string, direction: -1 | 1) {
    editContent((items) => {
      const from = indexOf(items, id);
      // Past hidden items, so each click visibly moves it.
      let to = from + direction;
      while (to >= 0 && to < items.length && isHidden(items[to])) to += direction;
      if (from < 0 || to < 0 || to >= items.length) return items;
      const next = [...items];
      const [moved] = next.splice(from, 1);
      next.splice(to, 0, moved);
      return next;
    });
  }

  function reorder(id: string, beforeId: string | null) {
    editContent((items) => {
      const from = indexOf(items, id);
      if (from < 0) return items;
      const ids = items.map(itemId);
      const next = items.filter((_, index) => index !== from);
      const nextIds = ids.filter((_, index) => index !== from);
      let to: number;
      if (beforeId) to = nextIds.indexOf(beforeId);
      else {
        // After the last visible item.
        const lastVisible = next.map((item) => !isHidden(item)).lastIndexOf(true);
        to = lastVisible + 1;
      }
      if (to < 0) return items;
      next.splice(to, 0, items[from]);
      return next;
    });
  }

  /** A part whose field has a default of its own on the previewed type (a delivery note's totals) is shown or hidden for that type alone. */
  function setForType(id: string, on: boolean): boolean {
    const field = typeFieldOfPart(content[indexOf(content, id)]?.type ?? "", documentType, settings);
    if (field) onFields({ [field]: on });
    return Boolean(field);
  }

  function hide(id: string) {
    if (setForType(id, false)) return setSelected("page");
    // The customer part holding the number and dates hands them to the header first (parts-view.ts).
    editContent((items) => hidePart(items, id));
    setSelected("page");
  }

  function show(id: string) {
    if (setForType(id, true)) return setSelected(id);
    editContent((items) =>
      items.map((item, index) => (itemId(item, index) === id ? showBlock(item) : item)),
    );
    setSelected(id);
  }

  function remove(id: string) {
    editContent((items) => items.filter((item, index) => itemId(item, index) !== id));
    setSelected("page");
  }

  function add(choice: AddChoice) {
    const item: LayoutItem = isPartType(choice.type)
      ? newPart(choice.type as PartType, choice.props ?? {}, false, pageIds(content))
      : choice.type === "Text"
        ? { type: "Text", props: { id: newItemId("Text"), text: "", align: "left", bold: false, boxed: false } }
        : { type: "Spacer", props: { id: newItemId("Spacer"), size: "medium", line: false } };
    editContent((items) => {
      // After the selected item, else before the footer, else at the end.
      const selectedAt = indexOf(items, selected);
      const footerAt = items.findIndex((other) => other.type === "FooterPart");
      const at = selectedAt >= 0 ? selectedAt + 1 : footerAt >= 0 ? footerAt : items.length;
      return [...items.slice(0, at), item, ...items.slice(at)];
    });
    setSelected(String(item.props.id));
  }

  function pickPreset(preset: PagePreset) {
    ask({
      title: `Start from ${preset.label}?`,
      description: "The page is replaced with this design. Nothing changes until you save.",
      confirmLabel: "Replace the page",
      tone: "warning",
      onConfirm: () =>
        // The page cross-fades into the new design.
        withViewTransition(() => {
          change((prev) => ({ ...prev, fontSize: "normal", ...preset.look, layout: presetPage(preset.key) as TemplateSettings["layout"] }), { keepPreset: true });
          setSelected("page");
          setPuckKey((key) => key + 1);
        }),
    });
  }

  /**
   * A change made in Advanced (Puck tells us after every edit, and once when
   * it opens). A page that is the same apart from key order (or Puck's empty
   * drop zones) is no change.
   */
  const fromPuck = useCallback(
    (data: LayoutData & { zones?: Record<string, unknown> }) => {
      // Puck adds an empty `zones` (its older drop zones; this page keeps blocks in slots).
      const { zones, ...rest } = data;
      const next = { ...rest, ...(zones && Object.keys(zones).length ? { zones } : {}), content: data.content ?? [] };
      if (stableJson(next) === stableJson(parseLayout(current.current.layout))) return;
      // A customer part hidden with "On the page" hands its number and dates to the header first (as in Simple).
      const before = parseLayout(current.current.layout).content ?? [];
      const handed = handOverHiddenParts(before, next.content as LayoutItem[]);
      const settled = handed === next.content ? next : { ...next, content: handed };
      if (settled !== next) setPuckKey((key) => key + 1);
      change((prev) => ({ ...prev, layout: settled as unknown as TemplateSettings["layout"] }));
    },
    [change],
  );

  // ---------------------------------------------------------------------------
  // Preview PDF

  const [pdfLoading, setPdfLoading] = useState(false);
  /** Opens the real PDF of the unsaved template in a new tab (opened at the click, so browsers do not block it). */
  async function previewPdf() {
    const tab = window.open("", "_blank");
    setPdfLoading(true);
    try {
      const blob = await fetchPreviewPdf(businessId, documentType, settings);
      const url = URL.createObjectURL(blob);
      if (tab) tab.location.href = url;
      else window.open(url, "_blank");
      setTimeout(() => URL.revokeObjectURL(url), 120_000);
    } catch (error) {
      tab?.close();
      toast.error(error instanceof Error ? error.message : "The PDF could not be created");
    } finally {
      setPdfLoading(false);
    }
  }

  const selectedItem = selected === "page" ? null : content[indexOf(content, selected)];

  const undoRedo = (
    <>
      <Button variant="ghost" size="sm" className="gap-1.5" onClick={undo} disabled={!past.current.length}>
        <Undo2 className="size-3.5" /> Undo
      </Button>
      <Button variant="ghost" size="sm" className="gap-1.5" onClick={redo} disabled={!future.current.length}>
        <Redo2 className="size-3.5" /> Redo
      </Button>
    </>
  );
  const previewButton = (
    <Button variant="secondary" size="sm" className="gap-1.5" onClick={previewPdf} disabled={pdfLoading}>
      {pdfLoading ? <LoaderCircle className="size-3.5 animate-spin" /> : <Eye className="size-3.5" />}
      Preview PDF
    </Button>
  );
  const switchMode = (next: Mode) => {
    setMode(next);
    setPuckKey((key) => key + 1);
  };

  if (mode === "advanced" && advancedOn) {
    // Full screen, with what is needed there: undo, the real PDF, save and the way back.
    return (
      <>
        <LayoutEditor
          key={puckKey}
          value={layout}
          context={context}
          toolbar={
            <>
              {undoRedo}
              {previewButton}
              {saveButton}
              <Button variant="secondary" size="sm" className="gap-1.5" onClick={() => switchMode("simple")}>
                <ArrowLeft className="size-3.5" /> Back to Simple
              </Button>
            </>
          }
          selectedIndex={selectedItem ? indexOf(content, selected) : -1}
          onSelect={(id) => setSelected(id ?? "page")}
          onChange={fromPuck}
        />
        {confirmDialog}
      </>
    );
  }

  return (
    <div className="space-y-4">
      <PresetRow settings={settings} sample={sample} documentType={documentType} current={typeof layout.root?.props?.preset === "string" ? layout.root.props.preset : null} onPick={pickPreset} />

      <div className="flex flex-wrap items-center gap-2">
        {undoRedo}
        {advancedOn ? (
          <SegmentedControl
            ariaLabel="Editor"
            className="ml-2"
            value={mode}
            onValueChange={switchMode}
            options={[
              { value: "simple", label: "Simple" },
              { value: "advanced", label: "Advanced" },
            ]}
          />
        ) : null}
        <div className="ml-auto">{previewButton}</div>
      </div>

      <div className="grid items-start gap-4 lg:grid-cols-[minmax(0,1fr)_320px]">
        <div className="overflow-x-auto rounded-xl bg-surface-muted p-4 pt-10">
          <SimpleCanvas
            content={layoutItems(parseLayout(typed.layout).content)}
            context={context}
            selected={selectedItem ? selected : "page"}
            onSelect={setSelected}
            onStep={step}
            onReorder={reorder}
            onHide={hide}
            onShow={show}
            onDelete={remove}
            onAdd={add}
            onSpaceAbove={setSpaceAbove}
          />
        </div>
        <aside className="sticky top-32 max-h-[calc(100vh-9rem)] space-y-4 overflow-y-auto rounded-xl border border-border bg-surface p-4 shadow-xs" aria-label="Options">
          {selectedItem ? (
            <h3 className="text-sm font-semibold text-foreground">{itemLabel(selectedItem)}</h3>
          ) : (
            <SegmentedControl
              ariaLabel="Page or fields"
              size="sm"
              className="flex w-full"
              itemClassName="flex-1"
              value={pageTab}
              onValueChange={setPageTab}
              options={[
                { value: "page", label: "Page" },
                { value: "fields", label: "Fields" },
              ]}
            />
          )}
          {selectedItem ? (
            <ItemPanel
              key={selected}
              item={selectedItem}
              itemKey={selected}
              page={content}
              settings={typed}
              documentType={documentType}
              fieldTypes={fieldTypes}
              onProps={(patch) => updateItem(selected, patch)}
              onPage={(next) => editContent(() => next)}
              onSettings={onSettings}
              onFields={onFields}
              onAdvanced={advancedOn ? () => switchMode("advanced") : undefined}
            />
          ) : pageTab === "fields" ? (
            <FieldsPanel settings={typed} documentType={documentType} fieldTypes={fieldTypes} onFields={onFields} />
          ) : (
            <PagePanel settings={settings} onSettings={onSettings} onFields={onFields} onSpaceAbove={setSpaceAbove} profileLogoUrl={profileLogoUrl} />
          )}
        </aside>
      </div>

      {confirmDialog}
    </div>
  );
}

/** The starting designs as small pages (each shows what a UAE tax invoice and tax credit note must show). */
function PresetRow({ settings, sample, documentType, current, onPick }: { settings: TemplateSettings; sample: DocumentTemplateData; documentType: string; current: string | null; onPick: (preset: PagePreset) => void }) {
  const settled = useSettled(settings, 600);
  const thumbs = useMemo(
    () =>
      PAGE_PRESETS.map((preset) => {
        const look = applyTypeFields({ ...settled, fontSize: "normal", ...preset.look, templateType: "layout", layout: presetPage(preset.key) as TemplateSettings["layout"] }, documentType);
        const context = { data: sample, variant: resolveDocumentVariant(documentType, look, sample), settings: look };
        return { preset, html: renderLayoutDocument(expandPage(parseLayout(look.layout)), context, { pagePadding: true }) };
      }),
    [settled, sample, documentType],
  );
  return (
    <div className="space-y-2">
      <h3 className="text-sm font-semibold text-foreground">Starting designs</h3>
      <ChoiceCardGroup ariaLabel="Starting designs" className="flex gap-3 overflow-x-auto pb-1">
        {thumbs.map(({ preset, html }) => (
          <ChoiceCard
            key={preset.key}
            size="compact"
            className="w-36 shrink-0 p-2"
            selected={current === preset.key}
            onSelect={() => onPick(preset)}
            title={preset.label}
            media={
              <span className="pointer-events-none relative block h-40 overflow-hidden rounded border border-border bg-white">
                <MorphFrame title={preset.label} html={html} animate={false} tabIndex={-1} style={{ width: PAGE_WIDTH, height: PAGE_HEIGHT, border: 0, transform: "scale(0.16)", transformOrigin: "0 0" }} />
              </span>
            }
          />
        ))}
      </ChoiceCardGroup>
    </div>
  );
}
