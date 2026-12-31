/**
 * The one page model behind the PDF template editor.
 *
 * A template's page is a list of items (Puck data, stored in
 * `settings.layout`, `root.props.model` = 2). Each item is a "part" of the
 * page (header, customer, line items, totals…) or a plain block (free text,
 * columns, spacers…). Two kinds of part:
 *
 * - Option parts (Subject, Sections, Line items, Totals, Bank, Notes, Terms)
 *   are one block each; their props are that block's options.
 * - Zone parts (Header, Customer, Footer) hold real blocks in named zones
 *   (PART_SLOTS): the logo, your details, the title, number and dates, the
 *   customer box… Advanced drags them between zones; Simple moves them with
 *   Position choices and arrangement pictures (parts-view.ts).
 *
 * A part draws itself by expanding into the plain blocks of layout-html.ts
 * (expandPage); zones become a row of columns by one rule (zoneLayout), used
 * by the PDF and both editors alike, so what is edited is what prints.
 *
 * Pages saved before zones (option-style header, customer and footer parts),
 * older Designer designs and the old Standard designs are converted once on
 * read (normalizeTemplateSettings), printing as they did.
 */
import { COLUMN_SLOTS, FOOTER_START, MAX_NESTING, ROW_TYPES, block, hideBlock, isHidden, layoutItems, parseLayout, sectionGapOf, spaceAboveOf, type LayoutData, type LayoutItem } from "./layout-html";
import { parseDesign, type Design } from "./design";
import { PART_FIELDS } from "./part-fields";
import { PRINT_FIELDS, applyFieldChoices, applyFieldVersion, PRINT_FIELDS_VERSION } from "../print-fields";
import type { TemplateSettings } from "../template-settings";

// ---------------------------------------------------------------------------
// Part types and their options

export const PART_TYPES = [
  "HeaderPart",
  "PartiesPart",
  "SubjectPart",
  "SectionsPart",
  "LinesPart",
  "TotalsPart",
  "BankPart",
  "NotesPart",
  "TermsPart",
  "FooterPart",
] as const;
export type PartType = (typeof PART_TYPES)[number];

export const PART_LABELS: Record<PartType, string> = {
  HeaderPart: "Header",
  PartiesPart: "Customer and details",
  SubjectPart: "Subject",
  SectionsPart: "Sections",
  LinesPart: "Line items",
  TotalsPart: "Totals",
  BankPart: "Bank details",
  NotesPart: "Notes",
  TermsPart: "Terms and conditions",
  FooterPart: "Signature and footer",
};

export const isPartType = (type: string): type is PartType => (PART_TYPES as readonly string[]).includes(type);

/** The zones of each zone part, in print order within its row. */
export const PART_SLOTS = {
  HeaderPart: ["left", "center", "right", "below"],
  PartiesPart: ["left", "right", "below"],
  FooterPart: ["above", "left", "right"],
} as const;
export type ZonePartType = keyof typeof PART_SLOTS;
export type ZoneName = (typeof PART_SLOTS)[ZonePartType][number];
export const isZonePart = (type: string): type is ZonePartType => Object.hasOwn(PART_SLOTS, type);

/**
 * The page model version: pages without it are converted on read. 2: zones;
 * 3: blocks in zones align "auto" (follow their zone, see ZONE_ALIGN).
 */
export const PAGE_MODEL = 3;
/** The first page model with zones. */
const FIRST_ZONE_MODEL = 2;

/** Zone names readable by people (Advanced shows them on empty zones). */
export const ZONE_LABELS: Record<ZoneName, string> = { left: "Left", center: "Centre", right: "Right", below: "Below", above: "Above" };

/** The row a zone part prints its zones in (its name shows in the editor's outline). */
const ZONE_ROW: Record<ZonePartType, string> = { HeaderPart: "HeaderRow", PartiesPart: "DetailsRow", FooterPart: "FooterRow" };

/** The slots of an item that hold blocks: a row's columns, a zone part's zones. */
export function slotsOf(type: string): readonly string[] {
  if (ROW_TYPES.has(type)) return COLUMN_SLOTS;
  if (isZonePart(type)) return PART_SLOTS[type];
  return [];
}

type Column = "left" | "center" | "right";
type HeadingStyle = "bar" | "underline" | "plain";
type TableLook = { headerColor: string; headerTextColor: string; borders: "grid" | "rows" | "none"; zebra: boolean };

/** The header's own options (its blocks sit in its zones). */
export type HeaderProps = { divider: "none" | "line" | "band"; verticalAlign: "top" | "center" };
export type PartiesProps = Record<string, never>;
export type FooterProps = Record<string, never>;
export type SubjectProps = { style: "bar" | "plain" };
export type SectionsProps = TableLook & { placement: "above" | "below"; headingStyle: HeadingStyle | "none" };
export type LinesProps = TableLook & {
  numbered: boolean;
  showQuantity: boolean;
  showUnit: boolean;
  showUnitPrice: boolean;
  showTax: boolean;
  showDiscount: boolean;
  showProject: boolean;
  showAmount: boolean;
  showLineNotes: boolean;
  showLineCustomFields: boolean;
  showBaseAmount: boolean;
  /** Statements of account: the reference column, and the aging under the table. */
  showReference: boolean;
  showAging: boolean;
};
export type TotalsProps = {
  placement: "box" | "in-table";
  width: "half" | "full";
  title: string;
  subtotalLabel: string;
  taxLabel: string;
  showInWords: boolean;
  wordsStyle: "bar" | "light";
  showPaid: boolean;
  showForeign: boolean;
  showReverseCharge: boolean;
  /** Payslips: the tables under the net pay. */
  showAdvances: boolean;
  showPayments: boolean;
  showYearToDate: boolean;
};
/** `color`: the heading's own colour (empty: the main colour). */
export type BankProps = { title: string; headingStyle: HeadingStyle; box: "border" | "none"; labelStyle: "table" | "stacked"; color: string };
export type NotesProps = { title: string; headingStyle: HeadingStyle };
export type TermsProps = { title: string; headingStyle: "bar" | "plain"; headingColor: string };

export type PartProps = {
  HeaderPart: HeaderProps;
  PartiesPart: PartiesProps;
  SubjectPart: SubjectProps;
  SectionsPart: SectionsProps;
  LinesPart: LinesProps;
  TotalsPart: TotalsProps;
  BankPart: BankProps;
  NotesPart: NotesProps;
  TermsPart: TermsProps;
  FooterPart: FooterProps;
};

const TABLE: TableLook = { headerColor: "", headerTextColor: "#ffffff", borders: "rows", zebra: false };

export const PART_DEFAULTS: PartProps = {
  HeaderPart: { divider: "none", verticalAlign: "top" },
  PartiesPart: {},
  SubjectPart: { style: "plain" },
  SectionsPart: { ...TABLE, borders: "grid", placement: "above", headingStyle: "plain" },
  LinesPart: { ...TABLE, numbered: true, showQuantity: true, showUnit: true, showUnitPrice: true, showTax: true, showDiscount: true, showProject: false, showAmount: true, showLineNotes: true, showLineCustomFields: true, showBaseAmount: true, showReference: true, showAging: true },
  TotalsPart: { placement: "box", width: "half", title: "", subtotalLabel: "", taxLabel: "", showInWords: true, wordsStyle: "light", showPaid: true, showForeign: true, showReverseCharge: true, showAdvances: true, showPayments: true, showYearToDate: true },
  BankPart: { title: "", headingStyle: "underline", box: "none", labelStyle: "table", color: "" },
  NotesPart: { title: "Notes", headingStyle: "plain" },
  TermsPart: { title: "", headingStyle: "plain", headingColor: "#e5e7eb" },
  FooterPart: {},
};

type Allowed = Map<string, Set<unknown>>;

/** The values each choice option accepts (from the panel's options, part-fields.ts); block options of zone parts are the blocks' own. */
const ALLOWED: Record<PartType, Allowed> = Object.fromEntries(
  PART_TYPES.map((type) => [
    type,
    new Map(
      PART_FIELDS[type].flatMap((field): [string, Set<unknown>][] => {
        if ("block" in field && field.block) return [];
        if (field.kind === "choice") return [[field.key, new Set(field.options.map((option) => option.value))]];
        if (field.kind === "switch" && (typeof field.on === "string" || typeof field.off === "string")) return [[field.key, new Set([field.on, field.off])]];
        return [];
      }),
    ),
  ]),
) as Record<PartType, Allowed>;

/** Options with anything missing, of the wrong type or not one of the offered choices (stored JSON can hold anything) taken from the defaults. */
function validOptions<T>(defaults: Record<string, unknown>, allowed: Allowed, props: Record<string, unknown> | undefined): T {
  const out: Record<string, unknown> = { ...defaults };
  const given = props && typeof props === "object" ? props : {};
  for (const [key, value] of Object.entries(given)) {
    if (!(key in defaults) || typeof value !== typeof defaults[key]) continue;
    if (allowed.has(key) && !allowed.get(key)!.has(value)) continue;
    out[key] = value;
  }
  return out as T;
}

/** A part's own options (a zone part's blocks are in its zones, see zonesOf), checked against what the panel offers. */
export function partProps<T extends PartType>(type: T, props: Record<string, unknown> | undefined): PartProps[T] {
  return validOptions<PartProps[T]>(PART_DEFAULTS[type] as Record<string, unknown>, ALLOWED[type], props);
}

/** A zone part's zones: each a list of usable blocks (no rows or parts inside a zone; stored JSON can hold anything). */
export function zonesOf(item: LayoutItem): Record<string, LayoutItem[]> {
  const slots = isZonePart(item.type) ? PART_SLOTS[item.type] : [];
  return Object.fromEntries(slots.map((zone) => [zone, layoutItems(item.props?.[zone]).filter((child) => !isPartType(child.type) && !ROW_TYPES.has(child.type))]));
}

let partCounter = 0;
/** A fresh id for a new item (Puck needs one per block; unique across sessions). */
export const newItemId = (type: string) => `${type}-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}-${++partCounter}`;

/** A stable id for a top-level item (older items without an id use their place). */
export const itemId = (item: LayoutItem, index: number) => (typeof item.props?.id === "string" && item.props.id ? item.props.id : `item-${index}`);

export { isHidden };

/** Every id on a page (zones and columns included), so new ones never collide. */
export function pageIds(items: LayoutItem[]): Set<string> {
  return new Set(walkBlocks(items).flatMap(({ item }) => (typeof item.props.id === "string" ? [item.props.id] : [])));
}

/** Ids for a part's blocks, derived from the part's id ("HeaderPart-x-logo") and unique on the page. */
export function childIds(partId: string, taken: Set<string> = new Set()) {
  return (slug: string) => {
    let id = `${partId}-${slug}`;
    for (let n = 2; taken.has(id); n++) id = `${partId}-${slug}-${n}`;
    taken.add(id);
    return id;
  };
}

/** A new part item with its default options (plus any given); a zone part with its standard blocks. */
export function newPart<T extends PartType>(type: T, props: Partial<PartProps[T]> & Record<string, unknown> = {}, hidden = false, taken?: Set<string>): LayoutItem {
  const id = newItemId(type);
  const zones = isZonePart(type) && !PART_SLOTS[type].some((zone) => zone in props) ? defaultZones(type, id, taken) : {};
  return { type, props: { id, ...PART_DEFAULTS[type], ...zones, ...props, ...(hidden ? { hidden: true } : {}) } };
}

/** A readable name for any top-level item (parts by their part name, plain blocks by their kind). */
export function itemLabel(item: LayoutItem): string {
  if (isPartType(item.type)) {
    if (item.type === "SectionsPart") return item.props?.placement === "below" ? "Sections below the lines" : "Sections above the lines";
    return PART_LABELS[item.type];
  }
  const plain: Record<string, string> = {
    Text: "Text",
    Spacer: "Space or line",
    Columns: "Columns",
    HeaderRow: "Header row",
    DetailsRow: "Customer row",
    FooterRow: "Footer row",
    Logo: "Logo",
    CompanyDetails: "Your details",
    CompanyBox: "Your details box",
    DocumentTitle: "Title",
    DocumentDetails: "Number and dates",
    Party: "Customer",
    Subject: "Subject",
    LineItems: "Line items",
    Totals: "Totals",
    Sections: "Sections",
    Terms: "Terms",
    BankDetails: "Bank details",
    CustomFields: "Custom fields",
    Signature: "Signature",
    Notes: "Notes",
  };
  return plain[item.type] ?? item.type;
}

// ---------------------------------------------------------------------------
// Zones: which print, and how the width is split

export type ZoneLayout = {
  /** Zones printed as plain blocks before the row (the footer's text above; a header with only its centre used). */
  before: ZoneName[];
  /** The row of columns, or null when no column zone is used. */
  row: { zones: ZoneName[]; split: "equal" | "wide-middle" } | null;
  /** Zones printed after the row (below). */
  after: ZoneName[];
};

/**
 * The one rule both the PDF and the editors draw zones by (a zone is used
 * when a block in it prints):
 *
 * Header: nothing used, no row; only the centre, no row (its blocks print
 * full width); one side, a single column; left and right, 50/50; the centre
 * with one side, three equal columns (the centre stays centred); all three,
 * a wide middle. Then what is below.
 *
 * Customer and footer: left and right are halves whenever either is used
 * (the customer box stays half width alone). The footer's text above comes
 * first, the customer's below last.
 */
export function zoneLayout(type: ZonePartType, zones: Record<string, LayoutItem[] | undefined>): ZoneLayout {
  const used = (zone: ZoneName) => (zones[zone] ?? []).some((child) => !isHidden(child));
  if (type === "HeaderPart") {
    const columns = (["left", "center", "right"] as const).filter(used);
    const after: ZoneName[] = ["below"];
    if (!columns.length) return { before: [], row: null, after };
    if (columns.length === 1 && columns[0] === "center") return { before: ["center"], row: null, after };
    if (columns.length === 1) return { before: [], row: { zones: columns, split: "equal" }, after };
    if (!columns.includes("center")) return { before: [], row: { zones: ["left", "right"], split: "equal" }, after };
    return { before: [], row: { zones: ["left", "center", "right"], split: columns.length === 3 ? "wide-middle" : "equal" }, after };
  }
  const row = used("left") || used("right") ? { zones: ["left", "right"] as ZoneName[], split: "equal" as const } : null;
  if (type === "FooterPart") return { before: ["above"], row, after: [] };
  return { before: [], row, after: ["below"] };
}

// ---------------------------------------------------------------------------
// Alignment inside zones

/**
 * How a block set to align "auto" lines up in each zone: the left zone left,
 * the centre centred, the right zone right; under the header centred, under
 * the customer and above the footer left. An explicit Left, Centre or Right
 * (Advanced) wins.
 */
export const ZONE_ALIGN: Record<ZonePartType, Partial<Record<ZoneName, Column>>> = {
  HeaderPart: { left: "left", center: "center", right: "right", below: "center" },
  PartiesPart: { left: "left", right: "right", below: "left" },
  FooterPart: { above: "left", left: "left", right: "right" },
};

/** The alignment a zone gives its "auto" blocks (left when unknown). */
export const zoneAlign = (type: ZonePartType, zone: string): Column => ZONE_ALIGN[type][zone as ZoneName] ?? "left";

/** A zone's blocks with "auto" resolved to the zone's alignment (what prints). */
function resolveAuto(type: ZonePartType, zone: ZoneName, blocks: LayoutItem[]): LayoutItem[] {
  return blocks.map((child) => (child.props.align === "auto" ? { ...child, props: { ...child.props, align: zoneAlign(type, zone) } } : child));
}

/** A zone part whose blocks aligned as their zone does now follow it ("auto"); others keep their alignment. */
function autoAlignPart(item: LayoutItem): LayoutItem {
  if (!isZonePart(item.type)) return item;
  const type = item.type;
  let changed = false;
  const zones = Object.fromEntries(
    PART_SLOTS[type].map((zone) => {
      const list = layoutItems(item.props?.[zone]);
      const next = list.map((child) => {
        if (child.props.align === undefined || child.props.align !== ZONE_ALIGN[type][zone]) return child;
        changed = true;
        return { ...child, props: { ...child.props, align: "auto" } };
      });
      return [zone, next];
    }),
  );
  return changed ? { ...item, props: { ...item.props, ...zones } } : item;
}

/** The row a zone part prints (`id` derived from the part's, so it never collides). */
function zoneRow(type: string, id: string, cells: LayoutItem[][], extra: Record<string, unknown> = {}): LayoutItem {
  return block(
    type,
    { columns: cells.length, split: "equal", gap: "medium", verticalAlign: "top", column1: cells[0] ?? [], column2: cells[1] ?? [], column3: cells[2] ?? [], ...extra },
    id,
  );
}

/** A zone part as plain blocks: the zones it uses, as zoneLayout decides, then the header's line. */
function zoneBlocks(item: LayoutItem): LayoutItem[] {
  const type = item.type as ZonePartType;
  const id = typeof item.props.id === "string" ? item.props.id : type;
  const zones = zonesOf(item);
  const shown = (zone: ZoneName) => resolveAuto(type, zone, (zones[zone] ?? []).filter((child) => !isHidden(child)));
  const layout = zoneLayout(type, zones);
  // The footer starts here (it draws nothing; spare space "above the footer" goes there, layout-html.ts).
  const out: LayoutItem[] = [...(type === "FooterPart" ? [block(FOOTER_START, {}, `${id}-start`)] : []), ...layout.before.flatMap(shown)];
  if (layout.row) {
    const header = type === "HeaderPart" ? partProps("HeaderPart", item.props) : null;
    const verticalAlign = type === "FooterPart" ? "bottom" : header?.verticalAlign === "center" ? "center" : "top";
    out.push(zoneRow(ZONE_ROW[type], `${id}-row`, layout.row.zones.map(shown), { verticalAlign, split: layout.row.split }));
  }
  out.push(...layout.after.flatMap(shown));
  const divider = dividerBlock(item);
  if (divider) out.push(divider);
  return out;
}

/** The line under a header (a thin line or a colour band), or null. */
export function dividerBlock(item: LayoutItem): LayoutItem | null {
  if (item.type !== "HeaderPart") return null;
  const { divider } = partProps("HeaderPart", item.props);
  const id = `${typeof item.props.id === "string" ? item.props.id : item.type}-divider`;
  if (divider === "line") return block("Spacer", { size: "small", line: true }, id);
  if (divider === "band") return block("Spacer", { size: "small", line: true, lineColor: "accent", thickness: 4 }, id);
  return null;
}

// ---------------------------------------------------------------------------
// Expanding parts into plain blocks

const tableLook = (look: TableLook) => ({ headerColor: look.headerColor, headerTextColor: look.headerTextColor, borders: look.borders, zebra: look.zebra });

/** A Sections or Terms part's space between its sections, passed to its block (only when set, so it prints as before). */
const between = (item: LayoutItem): { sectionGap?: number } => {
  const gap = sectionGapOf(item.props);
  return gap === null ? {} : { sectionGap: gap };
};

/**
 * The plain blocks one top-level item prints as. `page` is the whole page:
 * line items print the totals inside their table when the Totals part says so.
 */
export function expandItem(item: LayoutItem, page: LayoutItem[]): LayoutItem[] {
  if (!isPartType(item.type)) return [item];
  if (isZonePart(item.type)) return zoneBlocks(item);
  const find = <T extends PartType>(type: T) => {
    const found = page.find((other) => other?.type === type && !isHidden(other));
    return found ? partProps(type, found.props) : null;
  };
  const id = (suffix: string) => `${typeof item.props.id === "string" ? item.props.id : item.type}-${suffix}`;
  switch (item.type) {
    case "SubjectPart":
      return [block("Subject", { style: partProps("SubjectPart", item.props).style }, id("subject"))];
    case "SectionsPart": {
      const s = partProps("SectionsPart", item.props);
      return [block("Sections", { placement: s.placement, headingStyle: s.headingStyle, ...tableLook(s), ...between(item) }, id("sections"))];
    }
    case "LinesPart": {
      const l = partProps("LinesPart", item.props);
      const t = find("TotalsPart");
      return [
        block(
          "LineItems",
          {
            ...tableLook(l),
            numbered: l.numbered,
            showQuantity: l.showQuantity,
            showUnit: l.showUnit,
            showUnitPrice: l.showUnitPrice,
            showTax: l.showTax,
            showDiscount: l.showDiscount,
            showProject: l.showProject,
            showAmount: l.showAmount,
            showLineNotes: l.showLineNotes,
            showLineCustomFields: l.showLineCustomFields,
            showBaseAmount: l.showBaseAmount,
            showReference: l.showReference,
            showAging: l.showAging,
            totalsInTable: t?.placement === "in-table",
            subtotalLabel: t?.subtotalLabel ?? "",
            taxLabel: t?.taxLabel ?? "",
            totalLabel: "",
          },
          id("lines"),
        ),
      ];
    }
    case "TotalsPart": {
      const t = partProps("TotalsPart", item.props);
      return [
        block(
          "Totals",
          {
            inTable: t.placement === "in-table",
            width: t.width,
            title: t.title,
            subtotalLabel: t.subtotalLabel,
            taxLabel: t.taxLabel,
            totalLabel: "",
            showInWords: t.showInWords,
            wordsStyle: t.wordsStyle,
            showPaid: t.showPaid,
            showForeign: t.showForeign,
            showReverseCharge: t.showReverseCharge,
            showAdvances: t.showAdvances,
            showPayments: t.showPayments,
            showYearToDate: t.showYearToDate,
          },
          id("totals"),
        ),
      ];
    }
    case "BankPart": {
      const b = partProps("BankPart", item.props);
      return [block("BankDetails", { title: b.title, headingStyle: b.headingStyle, box: b.box, color: b.color, labelStyle: b.labelStyle }, id("bank"))];
    }
    case "NotesPart": {
      const n = partProps("NotesPart", item.props);
      return [block("Notes", { title: n.title, headingStyle: n.headingStyle }, id("notes"))];
    }
    case "TermsPart": {
      const t = partProps("TermsPart", item.props);
      return [block("Terms", { title: t.title, headingStyle: t.headingStyle, headingColor: t.headingColor, ...between(item) }, id("terms"))];
    }
  }
}

// ---------------------------------------------------------------------------
// Decided once for the whole page: where the totals print

/** A block met while walking a page: whether it prints (itself and what holds it shown), whether what holds it prints, and its path. */
export type BlockVisit = { item: LayoutItem; visible: boolean; holderVisible: boolean; path: BlockPath };
/** Where a block sits: its top-level index, then slot name and index for each level down. */
export type BlockPath = (number | string)[];

/** Every block of a list in print order, those inside columns and zones included (at most MAX_NESTING deep). */
export function walkBlocks(items: unknown, holderVisible = true, depth = 0, path: BlockPath = [], out: BlockVisit[] = []): BlockVisit[] {
  if (depth > MAX_NESTING) return out;
  layoutItems(items).forEach((item, index) => {
    const visible = holderVisible && !isHidden(item);
    const here = [...path, index];
    out.push({ item, visible, holderVisible, path: here });
    for (const slot of slotsOf(item.type)) walkBlocks(item.props[slot], visible, depth + 1, [...here, slot], out);
  });
  return out;
}

/** Every block of a list, those inside columns and zones included (`printed`: hidden ones and what they hold left out). */
export function allBlocks(items: LayoutItem[], printed = false): LayoutItem[] {
  return walkBlocks(items).filter((entry) => !printed || entry.visible).map((entry) => entry.item);
}

/** A page with the block at `path` replaced (null: taken out). Paths come from walkBlocks on the same page. */
export function replaceBlockAt(items: LayoutItem[], path: BlockPath, next: LayoutItem | null): LayoutItem[] {
  const [index, slot, ...rest] = path;
  const list = layoutItems(items);
  if (typeof index !== "number" || index < 0 || index >= list.length) return list;
  if (slot === undefined) return next ? list.map((item, i) => (i === index ? next : item)) : list.filter((_, i) => i !== index);
  const holder = list[index];
  const inner = replaceBlockAt(layoutItems(holder.props[slot as string]), rest, next);
  return list.map((item, i) => (i === index ? { ...holder, props: { ...holder.props, [slot as string]: inner } } : item));
}

/** The same top-level item (by id, or the very object for items without one). */
const sameItem = (a: LayoutItem | null | undefined, b: LayoutItem | null | undefined) =>
  Boolean(a && b) && (a === b || (typeof a!.props?.id === "string" && a!.props.id !== "" && a!.props.id === b!.props?.id));

/** What a page decides once, so every editor and the PDF draw the same thing. */
export type PagePlan = {
  totals: {
    /** The totals print in the first line items table (else in their Totals block's box). */
    inTable: boolean;
    labels: { subtotalLabel: string; taxLabel: string; totalLabel: string } | null;
    /** The top-level item holding the first visible line items table, and that table's id. */
    firstLinesItem: LayoutItem | null;
    firstLinesId: string | null;
    /** The one totals block that prints (the first visible one); every other Totals block prints nothing. */
    firstTotals: LayoutItem | null;
  };
};

/**
 * The page's decision on the totals: with no Totals block on the page
 * (hidden or removed), no totals print; with no line items they are a box;
 * otherwise a Totals block set "in the line table" puts them under the first
 * line items table only.
 *
 * Number and dates need no decision: they are one block in one place.
 */
export function pagePlan(page: LayoutItem[]): PagePlan {
  const items = layoutItems(page);
  const visible = items.filter((item) => !isHidden(item));
  const expanded = visible.map((item) => ({ item, blocks: allBlocks(expandItem(item, items), true) }));
  const withLines = expanded.find((entry) => entry.blocks.some((b) => b.type === "LineItems"));
  const totalsBlocks = expanded.flatMap((entry) => entry.blocks.filter((b) => b.type === "Totals"));
  const inTableBlock = withLines ? totalsBlocks.find((b) => b.props.inTable === true) : undefined;
  const text = (value: unknown) => (typeof value === "string" ? value : "");
  const firstLines = withLines?.blocks.find((b) => b.type === "LineItems");
  return {
    totals: {
      inTable: Boolean(inTableBlock),
      labels: inTableBlock ? { subtotalLabel: text(inTableBlock.props.subtotalLabel), taxLabel: text(inTableBlock.props.taxLabel), totalLabel: text(inTableBlock.props.totalLabel) } : null,
      firstLinesItem: withLines?.item ?? null,
      firstLinesId: typeof firstLines?.props.id === "string" ? firstLines.props.id : null,
      firstTotals: totalsBlocks[0] ?? null,
    },
  };
}

/** Whether a Totals block is the page's one printed totals (by id, or the very object for blocks without one). */
const isFirstTotals = (item: LayoutItem, plan: PagePlan) => sameItem(item, plan.totals.firstTotals);

/** A line items or totals block with the page's totals decision (`first`: the page's first line items table). */
function settleOne(item: LayoutItem, plan: PagePlan, first: boolean): LayoutItem {
  if (item.type === "LineItems") {
    const on = plan.totals.inTable && first;
    return { ...item, props: { ...item.props, totalsInTable: on, ...(on ? (plan.totals.labels ?? {}) : {}) } };
  }
  return { ...item, props: { ...item.props, inTable: plan.totals.inTable } };
}

/**
 * A plain line items or totals block drawn on its own (Advanced): the page's
 * totals decision, by the block's id.
 */
export function settleTotals(item: LayoutItem, plan: PagePlan): LayoutItem {
  if (item.type !== "LineItems" && item.type !== "Totals") return item;
  if (item.type === "Totals" && !isFirstTotals(item, plan)) return hideBlock(item);
  return settleOne(item, plan, item.type === "LineItems" && typeof item.props.id === "string" && item.props.id === plan.totals.firstLinesId);
}

/** One top-level item as it prints on this page (the editors draw items one by one with it). */
export function expandItemOnPage(item: LayoutItem, page: LayoutItem[], plan: PagePlan = pagePlan(page)): LayoutItem[] {
  const blocks = expandItem(item, page);
  // Totals: only the page's first line items table carries them.
  let first = sameItem(item, plan.totals.firstLinesItem);
  const visit = (entry: LayoutItem, depth: number): LayoutItem => {
    if (entry.type === "LineItems") {
      const settled = settleOne(entry, plan, first && !isHidden(entry));
      if (!isHidden(entry)) first = false;
      return settled;
    }
    // Totals print once: a second Totals block (a plain one beside the Totals part) prints nothing.
    if (entry.type === "Totals") return isFirstTotals(entry, plan) ? settleOne(entry, plan, false) : hideBlock(entry);
    if (ROW_TYPES.has(entry.type) && depth < MAX_NESTING) {
      const props = { ...entry.props };
      for (const slot of COLUMN_SLOTS) if (Array.isArray(props[slot])) props[slot] = layoutItems(props[slot]).map((child) => visit(child, depth + 1));
      return { ...entry, props };
    }
    return entry;
  };
  const settled = blocks.map((entry) => visit(entry, 0));
  // Space above the item: carried by every block it prints as, so it goes on the first that prints (layout-html.ts renderBlockList).
  const space = spaceAboveOf(item.props);
  if (!space) return settled;
  const group = typeof item.props.id === "string" && item.props.id ? item.props.id : `${item.type}-space`;
  return settled.map((entry) => ({ ...entry, props: { ...entry.props, spaceAbove: space, spaceGroup: group } }));
}

/** The page as plain blocks, ready for layout-html: hidden items left out, parts expanded. */
export function expandPage(layout: LayoutData): LayoutData {
  const content = layoutItems(layout?.content);
  const plan = pagePlan(content);
  return { root: layout?.root ?? { props: {} }, content: content.filter((item) => !isHidden(item)).flatMap((item) => expandItemOnPage(item, content, plan)) };
}

/** Whether a part is on the page, shown or hidden (Totals: a Totals block anywhere counts). */
export function partOnPage(page: LayoutItem[], type: PartType): number {
  const items = layoutItems(page);
  const parts = items.filter((item) => item.type === type).length;
  if (type !== "TotalsPart") return parts;
  return parts + allBlocks(items).filter((item) => item.type === "Totals").length;
}

// ---------------------------------------------------------------------------
// Zone builders: the header, customer and footer described by options, as
// zones. Presets are written with them, and pages saved before zones are
// converted with them (so they print exactly as before).

export type HeaderOptions = {
  logoPosition: Column | "none";
  logoSize: "small" | "medium" | "large" | "xlarge";
  /** Your name and details: under the logo, on the opposite side, or not shown. */
  companyPosition: "with-logo" | "opposite" | "hidden";
  showName: boolean;
  showAddress: boolean;
  showPhone: boolean;
  showEmail: boolean;
  showWebsite: boolean;
  showTrn: boolean;
  tagline: string;
  titlePosition: Column | "below";
  titleSize: "small" | "medium" | "large";
  titleColor: "accent" | "text";
  detailsPosition: Column | "below" | "parties";
  /** Alignment of what sits under the header (title or number and dates). */
  belowAlign: Column;
  showSellerTrnInDetails: boolean;
  divider: "none" | "line" | "band";
  verticalAlign: "top" | "center";
};

export type PartiesOptions = {
  beside: "nothing" | "company" | "details" | "fields";
  customerSide: "left" | "right";
  headingStyle: HeadingStyle;
  headingColor: string;
  box: "border" | "none";
  labelStyle: "table" | "stacked";
  showAddress: boolean;
  showEmail: boolean;
  showPhone: boolean;
  showTrn: boolean;
  showCustomFields: boolean;
};

export type FooterOptions = {
  arrangement: "signature-right" | "signature-left" | "two-signatures" | "text-only";
  text: string;
  textAlign: Column;
  signatureLabel: string;
  customerLabel: string;
  showSignatureImage: boolean;
};

export const HEADER_OPTIONS: HeaderOptions = {
  logoPosition: "left",
  logoSize: "medium",
  companyPosition: "with-logo",
  showName: true,
  showAddress: true,
  showPhone: true,
  showEmail: true,
  showWebsite: false,
  showTrn: true,
  tagline: "",
  titlePosition: "center",
  titleSize: "medium",
  titleColor: "accent",
  detailsPosition: "right",
  belowAlign: "center",
  showSellerTrnInDetails: false,
  divider: "none",
  verticalAlign: "top",
};
export const PARTIES_OPTIONS: PartiesOptions = {
  beside: "fields",
  customerSide: "left",
  headingStyle: "underline",
  headingColor: "",
  box: "none",
  labelStyle: "table",
  showAddress: true,
  showEmail: true,
  showPhone: true,
  showTrn: true,
  showCustomFields: true,
};
export const FOOTER_OPTIONS: FooterOptions = { arrangement: "signature-right", text: "", textAlign: "left", signatureLabel: "", customerLabel: "For customer (name and mobile)", showSignatureImage: true };

const set = (values: string[]) => new Set<unknown>(values);
const COL = ["left", "center", "right"];
const OPTION_CHOICES: Record<ZonePartType, Allowed> = {
  HeaderPart: new Map([
    ["logoPosition", set([...COL, "none"])],
    ["logoSize", set(["small", "medium", "large", "xlarge"])],
    ["companyPosition", set(["with-logo", "opposite", "hidden"])],
    ["titlePosition", set([...COL, "below"])],
    ["titleSize", set(["small", "medium", "large"])],
    ["titleColor", set(["accent", "text"])],
    ["detailsPosition", set([...COL, "below", "parties"])],
    ["belowAlign", set(COL)],
    ["divider", set(["none", "line", "band"])],
    ["verticalAlign", set(["top", "center"])],
  ]),
  PartiesPart: new Map([
    ["beside", set(["nothing", "company", "details", "fields"])],
    ["customerSide", set(["left", "right"])],
    ["headingStyle", set(["bar", "underline", "plain"])],
    ["box", set(["border", "none"])],
    ["labelStyle", set(["table", "stacked"])],
  ]),
  FooterPart: new Map([
    ["arrangement", set(["signature-right", "signature-left", "two-signatures", "text-only"])],
    ["textAlign", set(COL)],
  ]),
};

export const headerOptions = (props: Record<string, unknown> | undefined) => validOptions<HeaderOptions>(HEADER_OPTIONS, OPTION_CHOICES.HeaderPart, props);
export const partiesOptions = (props: Record<string, unknown> | undefined) => validOptions<PartiesOptions>(PARTIES_OPTIONS, OPTION_CHOICES.PartiesPart, props);
export const footerOptions = (props: Record<string, unknown> | undefined) => validOptions<FooterOptions>(FOOTER_OPTIONS, OPTION_CHOICES.FooterPart, props);

type HeaderZones = { left: LayoutItem[]; center: LayoutItem[]; right: LayoutItem[]; below: LayoutItem[]; divider: HeaderOptions["divider"]; verticalAlign: HeaderOptions["verticalAlign"] };

const hiddenBlock = hideBlock;

/**
 * The header's zones. `details`: where its number and dates print (null:
 * elsewhere). A logo or your details switched off stay as hidden blocks, so
 * turning them back on keeps their options.
 */
export function headerZones(h: HeaderOptions, details: Column | "below" | null, partId: string, taken?: Set<string>): HeaderZones {
  const id = childIds(partId, taken);
  const cols: Record<Column, LayoutItem[]> = { left: [], center: [], right: [] };
  const below: LayoutItem[] = [];
  const logoCol: Column = h.logoPosition === "none" ? "left" : h.logoPosition;
  const companyCol: Column = h.companyPosition === "opposite" ? (logoCol === "left" ? "right" : "left") : logoCol;
  const logo = block("Logo", { size: h.logoSize, align: logoCol }, id("logo"));
  const company = block(
    "CompanyDetails",
    {
      showName: h.showName,
      showAddress: h.showAddress,
      showPhone: h.showPhone,
      showEmail: h.showEmail,
      showWebsite: h.showWebsite,
      showTrn: h.showTrn,
      // The combined switch older blocks read.
      showContact: h.showPhone || h.showEmail,
      tagline: h.tagline,
      align: companyCol,
    },
    id("company"),
  );
  const title = (align: Column) => block("DocumentTitle", { text: "", size: h.titleSize, align, color: h.titleColor }, id("title"));
  const numbers = (align: Column) =>
    block("DocumentDetails", { align, labelStyle: "table", numberLabel: "Number", dateLabel: "Date", revisedLabel: "Revised", dueLabel: "", showSellerTrn: h.showSellerTrnInDetails }, id("details"));

  cols[logoCol].push(h.logoPosition === "none" ? hiddenBlock(logo) : logo);
  cols[companyCol].push(h.companyPosition === "hidden" ? hiddenBlock(company) : company);
  if (h.titlePosition === "below") below.push(title(h.belowAlign));
  else cols[h.titlePosition].push(title(h.titlePosition));
  if (details === "below") below.push(numbers(h.belowAlign));
  else if (details) cols[details].push(numbers(details));
  // Hidden blocks last in their zone, so what prints keeps its order.
  const order = (list: LayoutItem[]) => [...list.filter((b) => !isHidden(b)), ...list.filter(isHidden)];
  return { left: order(cols.left), center: order(cols.center), right: order(cols.right), below, divider: h.divider, verticalAlign: h.verticalAlign };
}

/** The customer part's zones: the customer box, with what sits beside it. `details`: the number and dates print here. */
export function partiesZones(p: PartiesOptions, details: boolean, showSellerTrn: boolean, partId: string, taken?: Set<string>): { left: LayoutItem[]; right: LayoutItem[]; below: LayoutItem[] } {
  const id = childIds(partId, taken);
  const party = block(
    "Party",
    { headingStyle: p.headingStyle, color: p.headingColor, box: p.box, labelStyle: p.labelStyle, showAddress: p.showAddress, showEmail: p.showEmail, showPhone: p.showPhone, showTrn: p.showTrn },
    id("party"),
  );
  const customFields = block("CustomFields", { labelStyle: "table" }, id("fields"));
  const fields = [p.showCustomFields ? customFields : hiddenBlock(customFields)];
  const numbers = block(
    "DocumentDetails",
    { align: p.customerSide === "left" ? "right" : "left", labelStyle: "table", numberLabel: "Number", dateLabel: "Date", revisedLabel: "Revised", dueLabel: "", showSellerTrn },
    id("details"),
  );
  let other: LayoutItem[];
  let below: LayoutItem[] = [];
  if (p.beside === "company") {
    other = [block("CompanyBox", { headingStyle: p.headingStyle === "underline" ? "bar" : p.headingStyle, color: p.headingColor, box: p.box, labelStyle: p.labelStyle }, id("company"))];
    below = details ? [numbers, ...fields] : fields;
  } else if (details) other = [numbers, ...fields];
  else if (p.beside === "fields") other = fields;
  else {
    other = [];
    below = fields;
  }
  return p.customerSide === "left" ? { left: [party], right: other, below } : { left: other, right: [party], below };
}

/** The footer's zones: text above or beside, your signature, the customer's signature (marked `party: "customer"`). */
export function footerZones(f: FooterOptions, partId: string, taken?: Set<string>): { above: LayoutItem[]; left: LayoutItem[]; right: LayoutItem[] } {
  const id = childIds(partId, taken);
  const text = f.text ? [block("Text", { text: f.text, align: f.textAlign }, id("text"))] : [];
  const own = (align: Column) => block("Signature", { label: f.signatureLabel, align, showImage: f.showSignatureImage }, id("signature"));
  const customer = block("Signature", { label: f.customerLabel, align: "left", showImage: false, party: "customer" }, id("customer-signature"));
  switch (f.arrangement) {
    case "text-only":
      return { above: text.length ? text : [block("Spacer", { size: "small" }, id("space"))], left: [hiddenBlock(customer)], right: [hiddenBlock(own("right"))] };
    case "two-signatures":
      return { above: text, left: [customer], right: [own("right")] };
    case "signature-left":
      return { above: [], left: [own("left"), hiddenBlock(customer)], right: text };
    default:
      return { above: [], left: [...text, hiddenBlock(customer)], right: [own("right")] };
  }
}

/** A new zone part's standard blocks (a header with the logo left, title centre and number and dates right; the customer with custom fields; signature right). */
export function defaultZones(type: ZonePartType, partId: string, taken?: Set<string>): Record<string, unknown> {
  const zones =
    type === "HeaderPart"
      ? headerZones(HEADER_OPTIONS, HEADER_OPTIONS.detailsPosition as Column, partId, taken)
      : type === "PartiesPart"
        ? partiesZones(PARTIES_OPTIONS, false, false, partId, taken)
        : footerZones(FOOTER_OPTIONS, partId, taken);
  return autoAlignPart({ type, props: { ...zones } }).props;
}

/** The standard blocks without ids (Puck gives a new part's blocks their ids). */
export function defaultZonesWithoutIds(type: ZonePartType): Record<string, unknown> {
  const zones = defaultZones(type, type);
  for (const zone of PART_SLOTS[type]) {
    zones[zone] = (zones[zone] as LayoutItem[]).map((child) => {
      const props = { ...child.props };
      delete props.id;
      return { ...child, props };
    });
  }
  return zones;
}

// ---------------------------------------------------------------------------
// Pages saved before zones → zones (applying their number-and-dates rules once)

/**
 * Where the number and dates printed on a page saved before zones, so the
 * converted page prints them in the same place: a plain block the user
 * placed wins (the parts printed none); beside the customer wins over the
 * header; a header that is showing printed them when nothing else did (with
 * the customer: on the right). Hidden parts keep them where their options
 * say, as before (nothing printed them while hidden).
 */
function legacyDetails(items: LayoutItem[]): { header: Column | "below" | null; parties: boolean } {
  const H = items.find((item) => item.type === "HeaderPart");
  const P = items.find((item) => item.type === "PartiesPart");
  const h = H ? headerOptions(H.props) : null;
  const p = P ? partiesOptions(P.props) : null;
  const shown = (item: LayoutItem | undefined) => Boolean(item && !isHidden(item));
  const plain = items.some((item) => !isPartType(item.type) && !isHidden(item) && allBlocks([item]).some((b) => b.type === "DocumentDetails"));
  if (plain) return { header: null, parties: false };
  const toCustomer = Boolean(p && (p.beside === "details" || h?.detailsPosition === "parties"));
  if (shown(P) && toCustomer) return { header: null, parties: true };
  if (shown(H) && h) {
    if (h.detailsPosition !== "parties" && !(shown(P) && p?.beside === "details")) return { header: h.detailsPosition, parties: false };
    return { header: "right", parties: false };
  }
  // Nothing printed them: kept where the options say, still printing nothing while the part is hidden.
  if (P && toCustomer) return { header: null, parties: true };
  if (h && h.detailsPosition !== "parties") return { header: h.detailsPosition, parties: false };
  return { header: null, parties: false };
}

/** A page of option-style parts (saved before zones) as zones; anything else stays as it is. */
export function toZonePage(layout: LayoutData): LayoutData {
  const items = layoutItems(layout?.content);
  const taken = pageIds(items);
  // Items without an id get one from their place (the conversion gives the same page every time).
  const withIds = items.map((item, index) => {
    if (typeof item.props.id === "string" && item.props.id) return item;
    let id = `${item.type}-${index}`;
    for (let n = 2; taken.has(id); n++) id = `${item.type}-${index}-${n}`;
    taken.add(id);
    return { ...item, props: { ...item.props, id } };
  });
  const details = legacyDetails(withIds);
  const firstHeader = withIds.find((item) => item.type === "HeaderPart");
  const firstParties = withIds.find((item) => item.type === "PartiesPart");
  const shownParties = withIds.find((item) => item.type === "PartiesPart" && !isHidden(item));
  const anyHeader = withIds.find((item) => item.type === "HeaderPart");
  const keep = (item: LayoutItem) => ({ id: item.props.id as string, ...(isHidden(item) ? { hidden: true } : {}) });
  const content = withIds.map((item): LayoutItem => {
    // A part that already has zones (a page whose model mark was lost) is kept as it is, never rebuilt from defaults.
    if (isZonePart(item.type) && PART_SLOTS[item.type].some((zone) => Array.isArray(item.props[zone]))) return autoAlignPart(item);
    switch (item.type) {
      case "HeaderPart":
        return autoAlignPart({ type: item.type, props: { ...keep(item), ...headerZones(headerOptions(item.props), item === firstHeader ? details.header : null, item.props.id as string, taken) } });
      case "PartiesPart": {
        // Your TRN with the number came from the header's options.
        const showSellerTrn = anyHeader ? headerOptions(anyHeader.props).showSellerTrnInDetails : false;
        return autoAlignPart({ type: item.type, props: { ...keep(item), ...partiesZones(partiesOptions(item.props), item === firstParties && details.parties, showSellerTrn, item.props.id as string, taken) } });
      }
      case "FooterPart":
        return autoAlignPart({ type: item.type, props: { ...keep(item), ...footerZones(footerOptions(item.props), item.props.id as string, taken) } });
      case "BankPart":
        // The bank details' heading took the customer's colour; now their own.
        return typeof item.props.color === "string" ? item : { ...item, props: { ...item.props, color: shownParties ? partiesOptions(shownParties.props).headingColor : "" } };
      default:
        return item;
    }
  });
  const root = layout?.root && typeof layout.root === "object" ? layout.root : {};
  const rootProps = root.props && typeof root.props === "object" && !Array.isArray(root.props) ? root.props : {};
  return { ...layout, root: { ...root, props: { ...rootProps, model: PAGE_MODEL } }, content };
}

/** The page model a stored page says it is in (0: none). */
export const pageModelOf = (layout: LayoutData | null | undefined): number => {
  const props = layout?.root && typeof layout.root === "object" ? layout.root.props : undefined;
  const model = props && typeof props === "object" && !Array.isArray(props) ? (props as Record<string, unknown>).model : undefined;
  return typeof model === "number" && Number.isInteger(model) ? model : 0;
};

/** Whether a stored page is in the current page model. */
export const isZonePage = (layout: LayoutData | null | undefined) => pageModelOf(layout) === PAGE_MODEL;

/** A zone page saved before "auto" alignment: its zone blocks aligned as their zone become "auto" (printing the same). */
function toAutoAlignPage(layout: LayoutData): LayoutData {
  const root = layout.root && typeof layout.root === "object" ? layout.root : {};
  const rootProps = root.props && typeof root.props === "object" && !Array.isArray(root.props) ? root.props : {};
  return { ...layout, root: { ...root, props: { ...rootProps, model: PAGE_MODEL } }, content: layoutItems(layout.content).map(autoAlignPart) };
}

// ---------------------------------------------------------------------------
// Starting designs

/** A preset written with the zone builders' options. */
type PresetOptions = {
  header?: Partial<HeaderOptions>;
  parties?: Partial<PartiesOptions>;
  subject?: Partial<SubjectProps>;
  sections?: Partial<SectionsProps>;
  lines?: Partial<LinesProps>;
  totals?: Partial<TotalsProps>;
  bank?: Partial<BankProps> & { hidden?: boolean };
  notes?: Partial<NotesProps>;
  terms?: Partial<TermsProps>;
  footer?: Partial<FooterOptions>;
};

export type PagePreset = {
  key: string;
  label: string;
  /** Page-level look the preset brings (colour, font; page numbers on Complete). */
  look: Partial<Pick<TemplateSettings, "primaryColor" | "fontName" | "fontSize" | "showPageNumbers">>;
  options: PresetOptions;
  /** The preset's page, in zones. */
  content: () => LayoutItem[];
};

/** A preset's parts with the header, customer and footer described by options (converted to zones by toZonePage). */
function optionParts(o: PresetOptions): LayoutItem[] {
  const { hidden: bankHidden = true, ...bank } = o.bank ?? {};
  const optionPart = (type: string, props: object = {}): LayoutItem => ({ type, props: { id: newItemId(type), ...props } });
  return [
    optionPart("HeaderPart", { ...HEADER_OPTIONS, ...o.header }),
    optionPart("PartiesPart", { ...PARTIES_OPTIONS, ...o.parties }),
    newPart("SubjectPart", o.subject),
    newPart("SectionsPart", { ...o.sections, placement: "above" }),
    newPart("LinesPart", o.lines),
    newPart("TotalsPart", o.totals),
    newPart("SectionsPart", { ...o.sections, placement: "below" }),
    newPart("BankPart", bank, bankHidden),
    newPart("NotesPart", o.notes),
    newPart("TermsPart", o.terms),
    optionPart("FooterPart", { ...FOOTER_OPTIONS, ...o.footer }),
  ];
}

/**
 * Every preset prints what a UAE tax invoice and tax credit note must show
 * (VAT Executive Regulation, Cabinet Decision 52 of 2017 as amended to
 * Decision 149 of 2026, Articles 59(1) and 60(1); checked 2026-12-15 against
 * https://tax.gov.ae/datafolder/Files/Legislation/2026/Law-No-8-of-2017-and-its-amendments--09-2026.pdf),
 * from what is entered on the document: the title (TAX INVOICE / TAX CREDIT
 * NOTE comes from the document type), your name, address and TRN, the
 * customer's name, address and TRN, number, date and the date of supply when
 * it differs, description, quantity, unit price, VAT rate and amount per
 * line, discount, VAT and total, the exchange rate and AED amounts on a
 * foreign-currency document, the reverse-charge statement, and on a credit
 * note the reason, the original invoice and the values it corrects (shown,
 * correct, difference, VAT on the difference in AED). Users may change
 * anything afterwards.
 */
const preset = (key: string, label: string, look: PagePreset["look"], options: PresetOptions): PagePreset => ({
  key,
  label,
  look,
  options,
  content: () => toZonePage({ content: optionParts(options) }).content,
});

export const PAGE_PRESETS: PagePreset[] = [
  preset("modern", "Modern", { primaryColor: "#356fd0" }, {}),
  preset("classic", "Classic", { primaryColor: "#1f2937" }, {
    header: { companyPosition: "opposite", titlePosition: "below", detailsPosition: "parties", verticalAlign: "center", divider: "line" },
    parties: { beside: "details", headingStyle: "plain", box: "border" },
    lines: { borders: "grid", headerColor: "#f3f4f6", headerTextColor: "#111827" },
    terms: { title: "TERMS & CONDITIONS" },
  }),
  preset("two-boxes", "Two boxes", { primaryColor: "#1f5f6b" }, {
    // The company box beside the customer prints the address, phone, e-mail and TRN.
    header: { showAddress: false, showPhone: false, showEmail: false, showTrn: false },
    parties: { beside: "company", headingStyle: "bar", box: "border" },
    subject: { style: "bar" },
    sections: { headingStyle: "bar" },
    lines: { borders: "grid" },
    totals: { wordsStyle: "bar" },
    terms: { title: "TERMS & CONDITIONS", headingStyle: "bar" },
    footer: { arrangement: "text-only", text: "Thank you for your business." },
  }),
  preset("logo-top", "Logo on top", { primaryColor: "#0f766e" }, {
    header: { logoPosition: "center", companyPosition: "with-logo", titlePosition: "below", detailsPosition: "parties", logoSize: "large", divider: "band" },
    parties: { beside: "details" },
    lines: { borders: "grid", headerColor: "#f3f4f6", headerTextColor: "#111827" },
  }),
  preset("totals-in-table", "Totals in table", { primaryColor: "#b91c1c" }, {
    header: { companyPosition: "opposite", titlePosition: "below", detailsPosition: "parties", verticalAlign: "center" },
    parties: { beside: "details", headingStyle: "plain" },
    lines: { borders: "grid", headerColor: "#f3f4f6", headerTextColor: "#111827" },
    totals: { placement: "in-table" },
    footer: { arrangement: "two-signatures" },
  }),
  preset("minimal", "Minimal", { primaryColor: "#111827" }, {
    header: { titlePosition: "right", detailsPosition: "right", titleColor: "text", logoSize: "small" },
    parties: { headingStyle: "plain" },
    lines: { borders: "rows", headerColor: "#ffffff", headerTextColor: "#111827" },
  }),
  preset("compact", "Compact", { primaryColor: "#334155", fontSize: "small" }, {
    header: { logoSize: "small", titleSize: "small", showPhone: false },
    parties: { headingStyle: "plain", labelStyle: "stacked", showPhone: false },
    lines: { borders: "none", zebra: true },
    totals: { showInWords: false },
  }),
  completePreset(),
];

/**
 * Complete: Modern with every print field on (built from the registry, so a
 * field added later is on here too: the bank details, your website, the
 * project column, page numbers…) and both signatures, for checking every
 * document type with everything showing (a delivery note's and goods
 * receipt's amounts still wait to be ticked, print-fields.ts applyTypeFields).
 */
function completePreset(): PagePreset {
  const options: PresetOptions = { footer: { arrangement: "two-signatures" } };
  const content = () => {
    // Read when the page is made (print-fields.ts and this module import each other).
    const everyField = Object.fromEntries(PRINT_FIELDS.map((field) => [field.key, true]));
    const page = toZonePage({ content: optionParts(options) });
    const settings = { templateType: "layout", layout: page } as TemplateSettings;
    return layoutItems(parseLayout(applyFieldChoices(settings, everyField).layout).content);
  };
  return { key: "complete", label: "Complete", look: { primaryColor: "#356fd0", showPageNumbers: true }, options, content };
}

export const DEFAULT_PRESET_KEY = "modern";

export function presetByKey(key: string | undefined): PagePreset {
  return PAGE_PRESETS.find((candidate) => candidate.key === key) ?? PAGE_PRESETS[0];
}

/** A preset as a stored page. */
export function presetPage(key: string): LayoutData {
  return { root: { props: { preset: key, model: PAGE_MODEL } }, content: presetByKey(key).content() };
}

// ---------------------------------------------------------------------------
// Older templates → the one page model (no backward compatibility beyond
// printing as before: the owner treats all current templates as test data, 2026-12-15)

/** Top-level items without their ids: a converted page takes ids from their places (toZonePage), the same every time. */
function placeIds(items: LayoutItem[]): LayoutItem[] {
  return items.map((item) => {
    const props = { ...item.props };
    delete props.id;
    return { ...item, props };
  });
}

/** A Bank part from before it had its own heading colour. */
function withoutColor(item: LayoutItem): LayoutItem {
  const props = { ...item.props };
  delete props.color;
  return { ...item, props };
}

/** An older Designer design as option-style parts. */
function designToParts(value: unknown): LayoutItem[] {
  const d: Design = parseDesign(value);
  const header = d.header;
  const headerProps: Partial<HeaderOptions> =
    header.arrangement === "logo-center"
      ? { logoPosition: "center", companyPosition: "opposite", titlePosition: "center", detailsPosition: "right" }
      : header.arrangement === "logo-right"
        ? { logoPosition: "right", companyPosition: "with-logo", titlePosition: "left", detailsPosition: "left" }
        : header.arrangement === "letterhead"
          ? { logoPosition: "left", companyPosition: "opposite", titlePosition: "below", detailsPosition: d.parties.arrangement === "customer-details" ? "parties" : "below", verticalAlign: "center" }
          : { logoPosition: "left", companyPosition: "with-logo", titlePosition: "center", detailsPosition: "right" };
  const companyOn = header.showCompanyDetails;
  const optionPart = (type: string, props: object): LayoutItem => ({ type, props: { id: newItemId(type), ...props } });
  const items: Record<string, LayoutItem> = {
    header: optionPart("HeaderPart", {
      ...HEADER_OPTIONS,
      ...headerProps,
      logoSize: header.logoSize,
      titleSize: header.titleSize,
      showAddress: companyOn,
      showPhone: companyOn,
      showEmail: companyOn,
      showTrn: companyOn,
    }),
    parties: optionPart("PartiesPart", {
      ...PARTIES_OPTIONS,
      // The designer printed number and dates beside the customer only under its "letterhead" header.
      beside: d.parties.arrangement === "two-boxes" ? "company" : d.parties.arrangement === "customer-details" && header.arrangement === "letterhead" ? "details" : "fields",
      headingStyle: d.parties.headingStyle,
      headingColor: d.parties.headingColor,
      box: d.parties.box,
      labelStyle: d.parties.labelStyle,
      showEmail: d.parties.showEmail,
      showPhone: d.parties.showPhone,
    }),
    subject: newPart("SubjectPart", { style: d.subject.style }),
    sectionsAbove: newPart("SectionsPart", { ...d.sections, placement: "above" }),
    sectionsBelow: newPart("SectionsPart", { ...d.sections, placement: "below" }),
    lines: newPart("LinesPart", { ...d.lines }),
    totals: newPart("TotalsPart", {
      placement: d.totals.placement,
      width: d.totals.width,
      title: d.totals.title,
      subtotalLabel: d.totals.subtotalLabel,
      taxLabel: d.totals.taxLabel,
      showInWords: d.totals.showInWords,
      wordsStyle: d.totals.wordsStyle,
    }),
    // No colour of its own: the bank heading took the customer's (toZonePage gives it its own from there).
    bank: withoutColor(newPart("BankPart", { title: d.bank.title, headingStyle: d.bank.headingStyle, box: d.bank.box })),
    terms: newPart("TermsPart", { ...d.terms }),
    note: block("Text", { text: d.note.text, align: d.note.align, boxed: d.note.boxed, bold: d.note.bold }, newItemId("Text")),
    footer: optionPart("FooterPart", {
      ...FOOTER_OPTIONS,
      arrangement: d.footer.arrangement,
      text: d.footer.text,
      signatureLabel: d.footer.signatureLabel,
      customerLabel: d.footer.customerLabel,
    }),
  };
  const out: LayoutItem[] = [];
  for (const key of d.order) {
    const item = items[key];
    if (!item) continue;
    out.push(d.hidden.includes(key) ? hideBlock(item) : item);
    // Notes did not exist in the designer: printed after the terms.
    if (key === "terms") out.push(newPart("NotesPart"));
  }
  return out;
}

/** A Standard design (Modern, Classic, Minimal) as option-style parts of its preset, keeping what its switches turned off. */
function standardToParts(settings: TemplateSettings): LayoutItem[] {
  const key = settings.templateType === "classic" ? "classic" : settings.templateType === "minimal" ? "minimal" : "modern";
  const content = optionParts(presetByKey(key).options);
  // Pre-printed paper, or the app's header / footer switched off: the old design left out the logo and your
  // details (the title, number and dates still printed), and the footer text (the signatures still printed).
  const preprinted = settings.letterheadMode === "preprinted";
  const noHeader = preprinted || settings.hideDigitalHeader;
  const noFooter = preprinted || settings.hideDigitalFooter;
  return content.map((item) => {
    const p = { ...item.props };
    if (item.type === "HeaderPart") {
      p.logoPosition = settings.logoPosition;
      p.logoSize = settings.logoSize;
      p.showAddress = settings.showCompanyAddress;
      p.showTrn = settings.showCompanyTrn;
      p.tagline = settings.headerText ?? "";
      if (settings.logoPosition === "center") p.companyPosition = "opposite";
      if (settings.logoPosition === "right") Object.assign(p, { titlePosition: "left", detailsPosition: "left" });
      if (noHeader) Object.assign(p, { logoPosition: "none", companyPosition: "hidden", tagline: "" });
    }
    if (item.type === "PartiesPart") Object.assign(p, { showTrn: settings.showCustomerTrn, showCustomFields: settings.showCustomFields });
    if (item.type === "LinesPart") Object.assign(p, { showTax: settings.showTaxColumn, showDiscount: settings.showDiscountColumn, showProject: settings.showProjectColumn });
    if (item.type === "BankPart") {
      p.hidden = !settings.showPaymentInstructions;
      // The bank heading took the customer's colour (toZonePage gives it its own from there).
      delete p.color;
    }
    if (item.type === "NotesPart" && !settings.showNotes) p.hidden = true;
    if (item.type === "TermsPart" && !settings.showPaymentTerms) p.hidden = true;
    if (item.type === "FooterPart") {
      Object.assign(p, {
        arrangement: !settings.showSignatureBlock ? "text-only" : settings.signatureLayout === "dual" ? "two-signatures" : "signature-right",
        text: noFooter ? "" : (settings.footerText ?? ""),
        signatureLabel: settings.signatureLabel ?? "",
      });
      if (noFooter && !settings.showSignatureBlock) p.hidden = true;
    }
    return { ...item, props: p };
  });
}

/**
 * Any stored template as the one page model (zones, `root.props.model` = 2):
 * Designer and the Standard designs become a page of parts; pages saved
 * before zones get zones; custom HTML and pages already in the model are
 * kept as they are (so converting twice changes nothing). The result is
 * what the editor edits and what prints. (A Designer title or total label is
 * not carried over: it retitled every document type.)
 */
export function normalizeTemplateSettings(settings: TemplateSettings): TemplateSettings {
  if (settings.templateType === "custom-html") return settings;
  return withCurrentFields(toCurrentPage(settings));
}

/**
 * The print fields of a template saved before the registry's current
 * version: a field added since takes its `existing` value (print-fields.ts),
 * then the template counts as current, so reading it again changes nothing.
 */
function withCurrentFields(settings: TemplateSettings): TemplateSettings {
  if ((settings.fieldsVersion ?? 0) >= PRINT_FIELDS_VERSION) return settings;
  return { ...applyFieldVersion(settings), fieldsVersion: PRINT_FIELDS_VERSION };
}

function toCurrentPage(settings: TemplateSettings): TemplateSettings {
  if (settings.templateType === "layout") {
    if (!settings.layout) return { ...settings, layout: presetPage(DEFAULT_PRESET_KEY) as TemplateSettings["layout"] };
    const layout = parseLayout(settings.layout);
    if (isZonePage(layout)) return settings;
    // Zones already (model 2): only their alignment is upgraded; anything older is converted to zones.
    if (pageModelOf(layout) >= FIRST_ZONE_MODEL && pageModelOf(layout) < PAGE_MODEL) return { ...settings, layout: toAutoAlignPage(layout) as TemplateSettings["layout"] };
    return { ...settings, layout: toZonePage(layout) as TemplateSettings["layout"] };
  }
  const page = (content: LayoutItem[]) => toZonePage({ root: { props: {} }, content }) as TemplateSettings["layout"];
  // Older designs kept "digital" with a header or footer image set, and printed the images.
  const letterheadMode = settings.letterheadMode === "digital" && (settings.headerImageUrl || settings.footerImageUrl) ? "images" : settings.letterheadMode;
  if (settings.templateType === "designer") {
    return { ...settings, letterheadMode, templateType: "layout", layout: page(placeIds(designToParts(settings.design))), design: null };
  }
  // Standard designs printed page numbers unless they were switched off.
  return { ...settings, letterheadMode, templateType: "layout", layout: page(placeIds(standardToParts(settings))), showPageNumbers: settings.showPageNumbers !== false, design: null };
}

/** The page a template prints, as plain blocks; null for custom HTML. */
export function printedPage(settings: TemplateSettings): LayoutData | null {
  const normal = normalizeTemplateSettings(settings);
  if (normal.templateType !== "layout") return null;
  return expandPage(parseLayout(normal.layout));
}
