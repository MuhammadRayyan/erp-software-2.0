"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { ArrowDown, ArrowUp } from "lucide-react";
import { ActionBar, AutoField, FieldLabel, Puck, createUsePuck, type Config, type Data, type Field, type Fields, type UiState } from "@puckeditor/core";
import "@puckeditor/core/no-external.css";
import {
  COLUMN_SLOTS,
  LAYOUT_BLOCKS,
  ROW_TYPES,
  SPACER_HEIGHT_MAX,
  columnWidths,
  layoutCss,
  renderBlockHtml,
  spaceAboveOf,
  spacerHeightPt,
  type LayoutContext,
  type LayoutData,
  type LayoutItem,
} from "./layout-html";
import { SECTION_GAP_DEFAULT, SECTION_GAP_MAX, SPACE_ABOVE_MAX, sectionGapShown } from "./spacing";
import {
  PART_DEFAULTS,
  PART_LABELS,
  PART_SLOTS,
  PART_TYPES,
  ZONE_LABELS,
  defaultZonesWithoutIds,
  dividerBlock,
  expandItemOnPage,
  isHidden,
  isZonePart,
  itemLabel,
  pagePlan,
  partOnPage,
  partProps,
  settleTotals,
  slotsOf,
  zoneAlign,
  zoneLayout,
  zonesOf,
  type PartType,
  type ZoneName,
  type ZonePartType,
} from "./parts";
import { onPageShown, onPageStored, BESIDE_OPTIONS, FOOTER_ARRANGEMENTS, HEADER_ARRANGEMENTS, applyBeside, applyFooterArrangement, applyHeaderArrangement, besideOf, footerArrangementOf, headerArrangementOf, type Beside, type FooterArrangement } from "./parts-view";
import { HEX_COLOR } from "../template-settings";
import { BLOCK_SPECS, PART_FIELDS, fieldVisible, type BlockFieldSpec, type FieldSpec } from "./part-fields";
import { PART_BLOCK, PRINT_FIELDS } from "../print-fields";
import { PageSheet } from "./page-sheet";

/**
 * The Advanced editor: Puck, full screen, on the same page the Simple editor
 * edits. Option parts (line items, totals…) are one Puck component each with
 * the fields of the Simple panel; the header, customer and footer show their
 * zones, so their blocks (logo, title, number and dates…) can be dragged
 * between zones and parts; plain blocks can go anywhere. Every field comes
 * from part-fields.ts (the Simple panels use the same specs), and every
 * block draws with the HTML function the PDF uses (layout-html.ts), from the
 * sample document passed in `context`.
 */

/** A colour; empty (or `reset`) means the default, shown as `defaultLabel`. */
const colorField = (label: string, reset = "", defaultLabel = "Main colour"): Field => ({
  type: "custom",
  label,
  render: ({ value, onChange, id }) => {
    const current = typeof value === "string" ? value : "";
    const isDefault = !current || current === reset;
    return (
      <FieldLabel label={label} el="div">
        <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
          <input id={id} type="color" aria-label={label} value={HEX_COLOR.test(current) ? current : HEX_COLOR.test(reset) ? reset : "#356fd0"} onChange={(event) => onChange(event.target.value)} style={{ width: 40, height: 28, padding: 0, border: "1px solid #d1d5db", borderRadius: 4 }} />
          <span style={{ fontSize: 12, color: "#6b7280" }}>{isDefault ? defaultLabel : current}</span>
          {!isDefault ? (
            <button type="button" onClick={() => onChange(reset)} style={{ fontSize: 12, color: "#2563eb" }}>
              Reset
            </button>
          ) : null}
        </div>
      </FieldLabel>
    );
  },
});

/** A number of points on a slider; `shown` is what it reads while unset, and choosing `unset` stores nothing (prints as before). */
function PointsSlider({ id, label, value, max, unset, onChange }: { id?: string; label: string; value: number; max: number; unset: number; onChange: (value: number | undefined) => void }) {
  return (
    <FieldLabel label={label} el="div">
      <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
        <input id={id} type="range" min={0} max={max} value={value} aria-label={label} onChange={(event) => {
          const next = Number(event.target.value);
          onChange(next === unset ? undefined : next);
        }} style={{ flex: 1, accentColor: "#356fd0" }} />
        <span style={{ minWidth: 44, textAlign: "right", fontSize: 12, color: "#6b7280", fontVariantNumeric: "tabular-nums" }}>{value} pt</span>
      </div>
    </FieldLabel>
  );
}

/** The space above any block, part or row (pt; layout/spacing.ts). */
const spaceAboveField: Field = {
  type: "custom",
  label: "Space above (pt)",
  render: ({ value, onChange, id }) => <PointsSlider id={id} label="Space above (pt)" value={spaceAboveOf({ spaceAbove: value })} max={SPACE_ABOVE_MAX} unset={0} onChange={onChange} />,
};

/** The space between a Sections or Terms block's (or part's) sections. */
const betweenField: Field = {
  type: "custom",
  label: "Between sections (pt)",
  render: ({ value, onChange, id }) => <PointsSlider id={id} label="Between sections (pt)" value={sectionGapShown({ sectionGap: value })} max={SECTION_GAP_MAX} unset={SECTION_GAP_DEFAULT} onChange={onChange} />,
};

/** A Spacer's space: its own height, reading as its size's until moved. */
function SpacerHeight({ id, value, onChange }: { id?: string; value: unknown; onChange: (value: number | undefined) => void }) {
  const selected = usePuck((s) => s.selectedItem) as LayoutItem | null;
  return <PointsSlider id={id} label="Space (pt)" value={spacerHeightPt({ size: selected?.props?.size, height: value })} max={SPACER_HEIGHT_MAX} unset={-1} onChange={onChange} />;
}
const spacerHeightField: Field = { type: "custom", label: "Space (pt)", render: ({ value, onChange, id }) => <SpacerHeight id={id} value={value} onChange={onChange} /> };

/** The space above an item, drawn over it on the canvas (the PDF prints it as a margin). */
function SpaceAbove({ props }: { props: Record<string, unknown> }) {
  const space = spaceAboveOf(props);
  return space ? <div aria-hidden style={{ height: `${space}pt` }} /> : null;
}

/** A block or part option as a Puck field (the same choices as the Simple panel). */
function puckField(spec: BlockFieldSpec): Field {
  switch (spec.kind) {
    case "choice":
      return spec.options.length <= 4
        ? { type: "radio", label: spec.label, options: spec.options.map((option) => ({ label: option.label, value: option.value })) }
        : { type: "select", label: spec.label, options: spec.options.map((option) => ({ label: option.label, value: option.value })) };
    case "switch":
      return {
        type: "radio",
        label: spec.label,
        options: [
          { label: spec.yes ?? "Show", value: spec.on ?? true },
          { label: spec.no ?? "Hide", value: spec.off ?? false },
        ],
      };
    case "text":
      return spec.multiline ? { type: "textarea", label: spec.label } : { type: "text", label: spec.label };
    case "color":
      return colorField(spec.label, spec.reset, spec.defaultLabel);
  }
}

const isBlockField = (spec: FieldSpec): spec is BlockFieldSpec => (spec.kind === "choice" || spec.kind === "switch" || spec.kind === "text" || spec.kind === "color") && !spec.block;

/**
 * An option part's "show" ticks (print fields of its panel) as switches on
 * its own props: the field's target on the block the part stands for.
 */
function printSwitches(specs: FieldSpec[], part?: PartType): FieldSpec[] {
  const block = part ? PART_BLOCK[part] : undefined;
  return specs.flatMap((spec): FieldSpec[] => {
    if (spec.kind !== "print") return [spec];
    if (!block) return [];
    return PRINT_FIELDS.filter((field) => field.panel === part && field.group === spec.group).flatMap((field) =>
      field.targets.flatMap((target): FieldSpec[] => (target.kind === "prop" && target.blocks.includes(block) ? [{ kind: "switch", key: target.prop, label: field.label }] : [])),
    );
  });
}

/** Puck fields from specs, leaving out those that do not apply to the props (as the Simple panel does). */
function specFields(specs: FieldSpec[], part?: PartType) {
  const usable = printSwitches(specs, part).filter(isBlockField);
  const fields: Fields = Object.fromEntries(usable.map((spec) => [spec.key, puckField(spec)]));
  const resolve = (props: Record<string, unknown>, all: Fields) =>
    Object.fromEntries(
      Object.entries(all).filter(([key]) => {
        const spec = usable.find((candidate) => candidate.key === key);
        return !spec || fieldVisible(spec, props);
      }),
    ) as Fields;
  return { fields, resolve };
}

const hiddenStrip: React.CSSProperties = {
  margin: "0 0 10px",
  padding: "3px 8px",
  border: "1px dashed #d1d5db",
  borderRadius: 3,
  color: "#9ca3af",
  font: "italic 12px system-ui, sans-serif",
};

/** Show or hide a block, part or row on the page. */
const onPageField: Field = {
  type: "custom",
  label: "On the page",
  render: ({ value, onChange }) => (
    <FieldLabel label="On the page" el="div">
      <AutoField
        field={{ type: "radio", options: [{ label: "Show", value: false }, { label: "Hide", value: true }] }}
        value={onPageShown(value)}
        onChange={(next: boolean) => onChange(onPageStored(next))}
      />
    </FieldLabel>
  ),
};

/** What every block and part reads from Puck's metadata: the sample document and the whole page. */
type EditorMetadata = { layout: LayoutContext; page: LayoutItem[] };

const usePuck = createUsePuck();

/** Columns and zones hold blocks only: rows and parts sit on the page itself. */
const NOT_IN_SLOTS = [...ROW_TYPES, ...PART_TYPES];

/** One Puck component per option part: its options as fields, drawn by expanding into its block. */
function optionPartComponent(type: PartType): Config["components"][string] {
  const { fields, resolve } = specFields(PART_FIELDS[type], type);
  const all: Fields = { hidden: onPageField, ...fields, spaceAbove: spaceAboveField, ...(type === "SectionsPart" || type === "TermsPart" ? { sectionGap: betweenField } : {}) };
  return {
    label: PART_LABELS[type],
    fields: all,
    defaultProps: { ...PART_DEFAULTS[type] },
    // A part prints once: never duplicated (Sections are added above or below from the list).
    permissions: { duplicate: false },
    resolveFields: (data) => resolve(partProps(type, data.props as Record<string, unknown>) as unknown as Record<string, unknown>, all),
    render: ({ puck, ...props }) => {
      const { layout, page } = puck.metadata as EditorMetadata;
      const item: LayoutItem = { type, props: props as LayoutItem["props"] };
      // Hidden parts stay in the editor as a faint strip, so they can be found and shown again.
      if (props.hidden === true) return <div style={hiddenStrip}>Hidden: {itemLabel(item)}</div>;
      return (
        <div>
          <SpaceAbove props={props} />
          <div dangerouslySetInnerHTML={{ __html: expandItemOnPage(item, page).map((block) => renderBlockHtml(block, layout)).join("") }} />
        </div>
      );
    },
  };
}

/** The arrangement of a zone part: its presets, "Custom" when none matches; picking one redistributes the zones. */
function ArrangementField({ type }: { type: ZonePartType }) {
  const selected = usePuck((s) => s.selectedItem) as LayoutItem | null;
  const content = usePuck((s) => s.appState.data.content) as unknown as LayoutItem[];
  const dispatch = usePuck((s) => s.dispatch);
  const id = typeof selected?.props?.id === "string" ? selected.props.id : null;
  const item = content.find((other) => other.props?.id === id) ?? selected;
  const options =
    type === "HeaderPart"
      ? HEADER_ARRANGEMENTS.map((option) => ({ label: option.label, value: option.key }))
      : type === "PartiesPart"
        ? BESIDE_OPTIONS.map((option) => ({ label: `Beside the customer: ${option.label.toLowerCase()}`, value: option.value }))
        : FOOTER_ARRANGEMENTS.map((option) => ({ label: option.label, value: option.value }));
  const current = type === "HeaderPart" ? headerArrangementOf(content, id) : type === "PartiesPart" ? besideOf(item) : footerArrangementOf(item);
  const apply = (page: LayoutItem[], key: string) =>
    type === "HeaderPart" ? applyHeaderArrangement(page, key, id) : type === "PartiesPart" ? applyBeside(page, key as Beside, id) : applyFooterArrangement(page, key as FooterArrangement, id);
  return (
    <FieldLabel label="Arrangement" el="div">
      <AutoField
        field={{ type: "select", options: [{ label: "Custom", value: "" }, ...options] }}
        value={current ?? ""}
        onChange={(key: string) => {
          if (!key) return;
          dispatch({ type: "setData", data: (previous: Data) => ({ ...previous, content: apply(previous.content as unknown as LayoutItem[], key) as unknown as Data["content"] }) });
        }}
      />
    </FieldLabel>
  );
}

/**
 * A zone part on the canvas, laid out by the same rule as the PDF
 * (zoneLayout): the zones that print take their printed widths; an empty
 * zone stays as a slim dashed strip to drop on, widening while a block is
 * dragged.
 */
function ZonePartView({ type, id, slots, metadata }: { type: ZonePartType; id: string; slots: Record<string, (props: Record<string, unknown>) => React.ReactNode>; metadata: EditorMetadata }) {
  const dragging = usePuck((s) => s.appState.ui.isDragging);
  const live = usePuck((s) => s.getItemById(id)) as LayoutItem | undefined;
  const item = live ?? metadata.page.find((other) => other.props?.id === id) ?? { type, props: { id } };
  if (isHidden(item)) return <div style={hiddenStrip}>Hidden: {PART_LABELS[type]}</div>;
  const zones = zonesOf(item);
  const layout = zoneLayout(type, zones);
  const rowZones = layout.row?.zones ?? [];
  const widths = layout.row ? columnWidths({ columns: rowZones.length, split: layout.row.split }) : [];
  const columns: ZoneName[] = type === "HeaderPart" ? ["left", "center", "right"] : ["left", "right"];
  const track = (zone: ZoneName) => {
    const at = rowZones.indexOf(zone);
    if (at >= 0) return `minmax(0, ${widths[at]}fr)`;
    if (layout.before.includes(zone)) return "minmax(0, 1fr)";
    return dragging ? "minmax(56px, 0.5fr)" : "auto";
  };
  const header = type === "HeaderPart" ? partProps("HeaderPart", item.props) : null;
  const align = type === "FooterPart" ? "end" : header?.verticalAlign === "center" ? "center" : "start";
  // Blocks set to "auto" follow their zone, as they print (zoneBlocks resolves them for the PDF).
  const follow = (name: ZoneName) => {
    const side = zoneAlign(type, name);
    return { "--l-align": side, "--l-justify": side === "right" ? "flex-end" : side === "center" ? "center" : "flex-start" } as React.CSSProperties;
  };
  const zone = (name: ZoneName, wide = false) => {
    const Slot = slots[name];
    const empty = !(zones[name] ?? []).length;
    const style: React.CSSProperties = empty
      ? { minWidth: dragging ? 56 : 14, minHeight: dragging ? 40 : 18, border: "1px dashed #cbd5e1", borderRadius: 3, backgroundColor: dragging ? "rgba(53,111,208,.06)" : "transparent", ...(wide ? { marginBottom: 6 } : {}) }
      : {};
    return Slot ? <Slot key={name} style={style} minEmptyHeight={dragging ? 40 : 18} /> : null;
  };
  const divider = dividerBlock(item);
  const stacked = (names: readonly ZoneName[]) =>
    names
      .filter((name) => !columns.includes(name))
      .map((name) => (
        <div key={name} style={follow(name)}>
          {zone(name, true)}
        </div>
      ));
  return (
    <div>
      <SpaceAbove props={item.props} />
      {type === "FooterPart" ? stacked(["above"]) : null}
      <div style={{ display: "grid", gridTemplateColumns: columns.map(track).join(" "), columnGap: 12, alignItems: align, marginBottom: 4 }}>
        {columns.map((name) => (
          <div key={name} style={{ minWidth: 0, ...follow(name) }} aria-label={`${PART_LABELS[type]}: ${ZONE_LABELS[name]}`}>
            {zone(name)}
          </div>
        ))}
      </div>
      {type !== "FooterPart" ? stacked(PART_SLOTS[type]) : null}
      {divider ? <div dangerouslySetInnerHTML={{ __html: renderBlockHtml(divider, metadata.layout) }} /> : null}
    </div>
  );
}

/** The header, customer and footer: their zones as slots (blocks only), an Arrangement select and the part's own options. */
function zonePartComponent(type: ZonePartType): Config["components"][string] {
  const { fields, resolve } = specFields(PART_FIELDS[type]);
  const all: Fields = {
    hidden: onPageField,
    arrangement: { type: "custom", label: "Arrangement", render: () => <ArrangementField type={type} /> },
    ...Object.fromEntries(PART_SLOTS[type].map((zone) => [zone, { type: "slot", label: ZONE_LABELS[zone], disallow: NOT_IN_SLOTS } as Field])),
    ...fields,
    spaceAbove: spaceAboveField,
  };
  return {
    label: PART_LABELS[type],
    fields: all,
    defaultProps: { ...PART_DEFAULTS[type], ...defaultZonesWithoutIds(type) },
    permissions: { duplicate: false },
    resolveFields: (data) => resolve(partProps(type, data.props as Record<string, unknown>) as unknown as Record<string, unknown>, all),
    render: ({ puck, id, ...props }) => (
      <ZonePartView type={type} id={id} slots={props as unknown as Record<string, (props: Record<string, unknown>) => React.ReactNode>} metadata={puck.metadata as EditorMetadata} />
    ),
  };
}

function buildConfig(): Config {
  const components: Config["components"] = {};
  for (const [type, spec] of Object.entries(BLOCK_SPECS)) {
    const render = LAYOUT_BLOCKS[type];
    const { fields: own, resolve } = specFields(spec.fields);
    // Show or hide on the page: a block hidden in Simple (None, a switched-off element) can be shown again here.
    // A Spacer's space is a slider (its size still prints until it is moved).
    const ownFields = type === "Spacer" ? { height: spacerHeightField, ...Object.fromEntries(Object.entries(own).filter(([key]) => key !== "size")) } : own;
    const fields: Fields = { hidden: onPageField, ...ownFields, ...(type === "Sections" || type === "Terms" ? { sectionGap: betweenField } : {}), spaceAbove: spaceAboveField };
    components[type] = {
      label: spec.label,
      fields,
      defaultProps: spec.defaults,
      resolveFields: (data) => resolve(data.props as Record<string, unknown>, fields),
      render: ({ puck, ...props }) => {
        const { layout, page } = puck.metadata as EditorMetadata;
        // Hidden in Simple (None, or a zone's element switched off): a strip here, as it does not print.
        if ((props as Record<string, unknown>).hidden === true) return <div style={hiddenStrip}>Hidden: {spec.label}</div>;
        // Line items and totals follow the page's one decision on where the totals print.
        const item = type === "LineItems" || type === "Totals" ? settleTotals({ type, props: props as LayoutItem["props"] }, pagePlan(page)) : null;
        // Totals print once: a second totals block does not print.
        if (item && item.props.hidden === true) return <div style={hiddenStrip}>Hidden: {spec.label}</div>;
        return (
          <>
            <SpaceAbove props={props as Record<string, unknown>} />
            <div className="l-block" dangerouslySetInnerHTML={{ __html: render(item ? item.props : (props as Record<string, unknown>), layout) }} />
          </>
        );
      },
    };
  }
  for (const type of PART_TYPES) components[type] = isZonePart(type) ? zonePartComponent(type) : optionPartComponent(type);
  const rowConfig = (label: string): Config["components"][string] => ({
    label,
    fields: {
      hidden: onPageField,
      columns: { type: "radio", label: "Columns", options: [{ label: "1", value: 1 }, { label: "2", value: 2 }, { label: "3", value: 3 }] },
      split: {
        type: "select",
        label: "Widths",
        options: [
          { label: "Equal", value: "equal" },
          { label: "Wide left (2 columns)", value: "wide-left" },
          { label: "Wide right (2 columns)", value: "wide-right" },
          { label: "Wide middle (3 columns)", value: "wide-middle" },
        ],
      },
      gap: { type: "radio", label: "Gap", options: [{ label: "None", value: "none" }, { label: "Medium", value: "medium" }, { label: "Large", value: "large" }] },
      spaceAbove: spaceAboveField,
      verticalAlign: { type: "radio", label: "Line up", options: [{ label: "Top", value: "top" }, { label: "Middle", value: "center" }, { label: "Bottom", value: "bottom" }] },
      column1: { type: "slot", label: "Left", disallow: NOT_IN_SLOTS },
      column2: { type: "slot", label: "Middle", disallow: NOT_IN_SLOTS },
      column3: { type: "slot", label: "Right", disallow: NOT_IN_SLOTS },
    },
    defaultProps: { columns: 2, split: "equal", gap: "medium", verticalAlign: "top", column1: [], column2: [], column3: [] },
    render: (props) => {
      if ((props as Record<string, unknown>).hidden === true) return <div style={hiddenStrip}>Hidden: {label}</div>;
      const widths = columnWidths(props);
      const gap = props.gap === "none" ? 0 : props.gap === "large" ? 24 : 12;
      const align = props.verticalAlign === "center" ? "center" : props.verticalAlign === "bottom" ? "end" : "start";
      return (
        <div>
          <SpaceAbove props={props as Record<string, unknown>} />
          <div style={{ display: "grid", gridTemplateColumns: widths.map((w) => `minmax(0, ${w}fr)`).join(" "), columnGap: gap, alignItems: align, marginBottom: 4 }}>
            {widths.map((_, i) => {
              const Column = props[COLUMN_SLOTS[i]] as unknown as (p: { minEmptyHeight?: number }) => React.ReactNode;
              return <Column key={COLUMN_SLOTS[i]} minEmptyHeight={48} />;
            })}
          </div>
        </div>
      );
    },
  });
  // Named rows show their name in the outline instead of "Columns".
  components.HeaderRow = rowConfig("Header row");
  components.DetailsRow = rowConfig("Customer row");
  components.FooterRow = rowConfig("Footer row");
  components.Columns = rowConfig("Columns");
  return {
    categories: {
      parts: { title: "Parts", components: [...PART_TYPES] },
      page: { title: "Rows", components: ["HeaderRow", "DetailsRow", "Columns", "FooterRow", "Spacer"] },
      header: { title: "Header", components: ["Logo", "CompanyDetails", "CompanyBox", "DocumentTitle", "DocumentDetails"] },
      parties: { title: "Customer and details", components: ["Party", "Subject", "CustomFields"] },
      body: { title: "Body", components: ["Sections", "LineItems", "Totals", "BankDetails", "Notes", "Terms"] },
      other: { title: "Other", components: ["Text", "Signature"] },
    },
    root: {
      fields: {},
      // The page draws its letterhead, margins, page numbers and watermark like the Simple canvas.
      render: ({ children, puck }: { children: React.ReactNode; puck: { metadata: Record<string, unknown> } }) => {
        const { layout } = puck.metadata as EditorMetadata;
        return (
          <div style={{ background: "#ffffff", minHeight: "100%" }}>
            <style>{layoutCss(layout.settings)}</style>
            <PageSheet settings={layout.settings} data={layout.data}>{children}</PageSheet>
          </div>
        );
      },
    },
    components,
  };
}

/** The top-level item a block sits in, through columns and zones (itself when it is top level). */
export function topLevelIdOf(content: LayoutItem[], id: string): string | null {
  const contains = (item: LayoutItem, depth: number): boolean =>
    item?.props?.id === id || (depth < 6 && slotsOf(item?.type ?? "").some((slot) => Array.isArray(item.props?.[slot]) && (item.props[slot] as LayoutItem[]).some((child) => contains(child, depth + 1))));
  const found = content.find((item) => contains(item, 0));
  return typeof found?.props?.id === "string" ? found.props.id : null;
}

/** The parts not on the page yet (a part prints once; Sections twice: above and below the lines). */
const missingParts = (content: LayoutItem[]) => PART_TYPES.filter((type) => partOnPage(content, type) < (type === "SectionsPart" ? 2 : 1));

/**
 * Keeps the drawer's Parts list to the parts not on the page, and hides the
 * group when there are none (instead of an empty heading).
 */
function PartsListSync() {
  const content = usePuck((s) => s.appState.data.content) as unknown as LayoutItem[];
  const dispatch = usePuck((s) => s.dispatch);
  const key = missingParts(content).join(",");
  useEffect(() => {
    const missing = key ? key.split(",") : [];
    dispatch({
      type: "setUi",
      ui: (previous: UiState) => ({ componentList: { ...previous.componentList, parts: { ...previous.componentList.parts, components: missing, visible: missing.length > 0 } } }),
      recordHistory: false,
    });
  }, [key, dispatch]);
  return null;
}

/** Tells the page editor which top-level item is selected, so switching to Simple keeps it. */
function SelectionReporter({ onSelect }: { onSelect: React.RefObject<((id: string | null) => void) | undefined> }) {
  const selectedId = usePuck((s) => s.selectedItem?.props?.id as string | undefined);
  const content = usePuck((s) => s.appState.data.content) as unknown as LayoutItem[];
  const topLevel = selectedId ? topLevelIdOf(content, selectedId) : null;
  useEffect(() => {
    onSelect.current?.(topLevel);
  }, [topLevel, onSelect]);
  return null;
}

/** The selected block's place: its zone's items and its index there. */
function useSelectedPlace() {
  const selector = usePuck((s) => s.appState.ui.itemSelector);
  const count = usePuck((s) => {
    const zone = s.appState.ui.itemSelector?.zone ?? "root:default-zone";
    if (zone === "root:default-zone") return s.appState.data.content.length;
    const [parentId, slot] = zone.split(":");
    const parent = s.getItemById(parentId) as LayoutItem | undefined;
    return Array.isArray(parent?.props?.[slot]) ? (parent.props[slot] as unknown[]).length : 0;
  });
  return { selector, count };
}

/** Move up and Move down on the selected block's bar (within its zone or the page). */
function MoveActions() {
  const dispatch = usePuck((s) => s.dispatch);
  const { selector, count } = useSelectedPlace();
  if (!selector) return null;
  const zone = selector.zone ?? "root:default-zone";
  const move = (to: number) => {
    dispatch({ type: "reorder", sourceIndex: selector.index, destinationIndex: to, destinationZone: zone });
    dispatch({ type: "setUi", ui: { itemSelector: { index: to, zone } }, recordHistory: false });
  };
  return (
    <>
      <ActionBar.Action label="Move up" disabled={selector.index <= 0} onClick={() => move(selector.index - 1)}>
        <ArrowUp size={16} />
      </ActionBar.Action>
      <ActionBar.Action label="Move down" disabled={selector.index >= count - 1} onClick={() => move(selector.index + 1)}>
        <ArrowDown size={16} />
      </ActionBar.Action>
    </>
  );
}

/**
 * Puck scrolls a selected block into view with scrollIntoView(), which also
 * scrolls every container around the canvas. Inside the canvas frame,
 * scroll only the canvas panel instead.
 */
function CanvasFrame({ children, document: frameDocument }: { children: React.ReactNode; document?: Document }) {
  useEffect(() => {
    const win = frameDocument?.defaultView as (Window & typeof globalThis) | null | undefined;
    const frame = win?.frameElement as HTMLElement | null | undefined;
    if (!win || !frame) return;
    const original = win.Element.prototype.scrollIntoView;
    win.Element.prototype.scrollIntoView = function scrollWithinCanvas(this: Element) {
      let panel = frame.parentElement;
      while (panel && !(panel.scrollHeight > panel.clientHeight + 1 && /(auto|scroll)/.test(getComputedStyle(panel).overflowY))) panel = panel.parentElement;
      if (!panel || panel === document.documentElement || panel === document.body) return;
      const frameRect = frame.getBoundingClientRect();
      const scale = frame.offsetHeight ? frameRect.height / frame.offsetHeight : 1;
      const top = frameRect.top + this.getBoundingClientRect().top * scale - panel.getBoundingClientRect().top;
      panel.scrollBy({ top: top - 48, behavior: "smooth" });
    };
    return () => {
      win.Element.prototype.scrollIntoView = original;
    };
  }, [frameDocument]);
  return <>{children}</>;
}

/**
 * A block in the list: drag it onto the page, or click it to add it after
 * the selected block (in its zone or column), or at the end of the page.
 * Parts and rows always go on the page, after the part holding the selection.
 */
function DrawerItem({ children, name }: { children: React.ReactNode; name: string }) {
  const dispatch = usePuck((s) => s.dispatch);
  const selector = usePuck((s) => s.appState.ui.itemSelector);
  const selectedId = usePuck((s) => s.selectedItem?.props?.id as string | undefined);
  const content = usePuck((s) => s.appState.data.content) as unknown as LayoutItem[];
  const down = useRef<{ x: number; y: number } | null>(null);
  return (
    <div
      onPointerDown={(event) => {
        down.current = { x: event.clientX, y: event.clientY };
      }}
      onClick={(event) => {
        const start = down.current;
        // A drag ends with a click too; only a click that did not move adds a block.
        if (start && Math.hypot(event.clientX - start.x, event.clientY - start.y) > 4) return;
        const root = "root:default-zone";
        const pageOnly = (PART_TYPES as readonly string[]).includes(name) || ROW_TYPES.has(name);
        const inSlot = selector?.zone && selector.zone !== root;
        let zone = selector?.zone ?? root;
        let index = selector ? selector.index + 1 : content.length;
        if (pageOnly && inSlot) {
          const top = selectedId ? topLevelIdOf(content, selectedId) : null;
          const at = content.findIndex((item) => item.props?.id === top);
          zone = root;
          index = at >= 0 ? at + 1 : content.length;
        }
        dispatch({ type: "insert", componentType: name, destinationIndex: index, destinationZone: zone });
        dispatch({ type: "setUi", ui: { itemSelector: { index, zone } } });
      }}
    >
      {children}
    </div>
  );
}

export default function LayoutEditor({
  value,
  context,
  toolbar,
  selectedIndex = -1,
  onSelect,
  onChange,
}: {
  value: LayoutData;
  /** The sample document the blocks draw, with the template's current look. */
  context: LayoutContext;
  /** The editor bar's buttons (undo, Preview PDF, Save, Back to Simple). */
  toolbar?: React.ReactNode;
  /** The top-level item to select when the editor opens (-1: none). */
  selectedIndex?: number;
  /** The top-level item selected now (null: none). */
  onSelect?: (id: string | null) => void;
  onChange: (layout: LayoutData) => void;
}) {
  const config = useMemo(() => buildConfig(), []);
  // Parts read the whole page (line items look at the totals' placement).
  const metadata = useMemo<EditorMetadata>(() => ({ layout: context, page: value.content ?? [] }), [context, value]);
  const selectRef = useRef(onSelect);
  useEffect(() => {
    selectRef.current = onSelect;
  }, [onSelect]);
  // Puck reads its data and first selection once; the page editor remounts it when the page is replaced.
  const [initial] = useState(() => ({
    data: value as unknown as Data,
    ui: (selectedIndex >= 0 ? { itemSelector: { index: selectedIndex, zone: "root:default-zone" } } : {}) as Partial<UiState>,
  }));
  const overrides = useMemo(
    () => ({
      header: () => <></>,
      drawerItem: DrawerItem,
      iframe: CanvasFrame,
      actionBar: ({ children, label, parentAction, dragHandle }: { children: React.ReactNode; label?: string; parentAction: React.ReactNode; dragHandle?: React.ReactNode }) => (
        <ActionBar>
          <ActionBar.Group>
            {parentAction}
            {label ? <ActionBar.Label label={label} /> : null}
          </ActionBar.Group>
          <ActionBar.Group>
            <MoveActions />
            {children}
          </ActionBar.Group>
          {dragHandle ? <ActionBar.Group>{dragHandle}</ActionBar.Group> : null}
        </ActionBar>
      ),
      puck: ({ children }: { children: React.ReactNode }) => (
        <>
          {children}
          <SelectionReporter onSelect={selectRef} />
          <PartsListSync />
        </>
      ),
    }),
    [],
  );
  return (
    <div className="fixed inset-0 z-50 flex flex-col bg-surface" role="dialog" aria-label="Advanced editor">
      <div className="flex items-center justify-between gap-2 border-b border-border bg-surface px-3 py-1.5 text-sm">
        <span className="font-medium text-foreground">Advanced</span>
        <div className="flex items-center gap-2">{toolbar}</div>
      </div>
      <div className="min-h-0 flex-1">
        <Puck
          config={config}
          data={initial.data}
          ui={initial.ui}
          metadata={metadata}
          onChange={(data) => onChange(data as unknown as LayoutData)}
          viewports={[{ width: 794, height: "auto", label: "A4" }]}
          overrides={overrides}
          dnd={{ enableDragHandle: true }}
          height="100%"
        />
      </div>
    </div>
  );
}
