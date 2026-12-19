/**
 * Space between the parts of a page, set on the template and per document.
 *
 * - Space above: any top-level item (a part or a plain block) may carry
 *   `props.spaceAbove`, in pt. It prints on the first block of the item that
 *   prints (layout-html.ts renderBlockList); an item that prints nothing on a
 *   document drops it.
 * - Between sections: a Sections or Terms part (or the plain block) may carry
 *   `props.sectionGap`, in pt: the space between the document's own sections.
 *
 * A document's own values (field-overrides.ts `gaps`) are keyed by the item's
 * id, and `<id>:between` for the space between its sections. Absent values
 * print exactly as before. Browser-safe.
 */
import { SECTION_GAP_MAX, SPACE_ABOVE_MAX, isHidden, layoutItems, parseLayout, printsSomething, renderBlockHtml, sectionGapOf, spaceAboveOf, type LayoutContext, type LayoutItem } from "./layout-html";
import { expandItemOnPage, itemId, itemLabel, pagePlan } from "./parts";
import type { TemplateSettings } from "../template-settings";

export { SECTION_GAP_MAX, SPACE_ABOVE_MAX, sectionGapOf, spaceAboveOf };

/** What "between sections" shows while unset: the stylesheet's 10px (7.5 pt), rounded. Choosing it stores nothing. */
export const SECTION_GAP_DEFAULT = 8;

/** A document's own spacing: item id → space above, `<id>:between` → space between its sections (pt). */
export type GapChoices = Record<string, number>;

/** Most spacing values one document can hold. */
export const GAP_CHOICES_MAX_KEYS = 100;
/** A gap key: an item id, or an item id and ":between". */
export const GAP_KEY_PATTERN = /^[A-Za-z0-9_-]{1,100}(:between)?$/;

const BETWEEN = ":between";

/** Whether an item prints a document's sections (or terms), so it has a space between them. */
export function holdsSections(item: LayoutItem): boolean {
  return item.type === "SectionsPart" || item.type === "TermsPart" || item.type === "Sections" || item.type === "Terms";
}

/** How many sections an item prints on a document. */
function sectionCount(item: LayoutItem, data: LayoutContext["data"]): number {
  if (item.type === "TermsPart" || item.type === "Terms") return (data.termsSections ?? []).length;
  if (item.type !== "SectionsPart" && item.type !== "Sections") return 0;
  const placement = item.props.placement === "below" ? "below" : "above";
  return (data.contentSections ?? []).filter((section) => section.placement === placement).length;
}

/** The name of the space between an item's sections ("Between sections above the lines", "Between terms"). */
export function betweenLabel(item: LayoutItem): string {
  if (item.type === "TermsPart" || item.type === "Terms") return "Between terms";
  return item.props.placement === "below" ? "Between sections below the lines" : "Between sections above the lines";
}

/** The space between an item's sections as it shows (unset: the default). */
export const sectionGapShown = (props: Record<string, unknown> | undefined) => sectionGapOf(props) ?? SECTION_GAP_DEFAULT;

export type PageSection = {
  id: string;
  label: string;
  spaceAbove: number;
  /** The space between its sections, for an item that prints sections (with a document: two or more of them); else null. */
  between: number | null;
};

const pageOf = (settings: TemplateSettings): LayoutItem[] => (settings.templateType === "layout" ? layoutItems(parseLayout(settings.layout).content) : []);

/** An item without its space above (the editors draw the space themselves). */
export function withoutSpaceAbove(item: LayoutItem): LayoutItem {
  if (!("spaceAbove" in (item.props ?? {}))) return item;
  const props = { ...item.props };
  delete props.spaceAbove;
  return { ...item, props };
}

/**
 * The page's items whose space can be set, in page order, after the first
 * (the space above the first is the top margin): every item that is shown,
 * or with a document (`ctx`), every item that prints something on it.
 */
export function pageSections(settings: TemplateSettings, ctx?: LayoutContext): PageSection[] {
  const page = pageOf(settings);
  const plan = pagePlan(page);
  const printed = ctx ? { ...ctx, print: true } : null;
  const prints = (item: LayoutItem) =>
    !printed || expandItemOnPage(withoutSpaceAbove(item), page, plan).some((block) => printsSomething(renderBlockHtml(block, printed), printed));
  const shown = page.map((item, index) => ({ item, id: itemId(item, index) })).filter(({ item }) => !isHidden(item) && prints(item));
  return shown.slice(1).map(({ item, id }) => ({
    id,
    label: itemLabel(item),
    spaceAbove: spaceAboveOf(item.props),
    between: holdsSections(item) && (!ctx || sectionCount(item, ctx.data) >= 2) ? sectionGapShown(item.props) : null,
  }));
}

/** The template's own spacing for every shown item: id → space above, `<id>:between` → space between sections. */
export function templateGaps(settings: TemplateSettings): GapChoices {
  const gaps: GapChoices = {};
  pageOf(settings).forEach((item, index) => {
    if (isHidden(item)) return;
    const id = itemId(item, index);
    gaps[id] = spaceAboveOf(item.props);
    if (holdsSections(item)) gaps[`${id}${BETWEEN}`] = sectionGapShown(item.props);
  });
  return gaps;
}

/** The activity log's name for each gap key ("Space above Totals", "Between terms"). */
export function gapLabels(settings: TemplateSettings): Record<string, string> {
  const labels: Record<string, string> = {};
  pageOf(settings).forEach((item, index) => {
    const id = itemId(item, index);
    labels[id] = `Space above ${itemLabel(item)}`;
    if (holdsSections(item)) labels[`${id}${BETWEEN}`] = betweenLabel(item);
  });
  return labels;
}

/** A gap value as it is used: a whole number of points within its range, or undefined when it is not a number. */
function cleanGap(key: string, value: unknown): number | undefined {
  if (typeof value !== "number" || !Number.isFinite(value)) return undefined;
  return Math.min(key.endsWith(BETWEEN) ? SECTION_GAP_MAX : SPACE_ABOVE_MAX, Math.max(0, Math.round(value)));
}

/** Well-formed gap choices only (a gap key, a number), at most GAP_CHOICES_MAX_KEYS. Never throws. */
export function wellFormedGaps(gaps: unknown): GapChoices {
  if (!gaps || typeof gaps !== "object" || Array.isArray(gaps)) return {};
  const clean: GapChoices = {};
  for (const [key, value] of Object.entries(gaps as Record<string, unknown>)) {
    if (Object.keys(clean).length >= GAP_CHOICES_MAX_KEYS) break;
    const gap = GAP_KEY_PATTERN.test(key) ? cleanGap(key, value) : undefined;
    if (gap !== undefined) clean[key] = gap;
  }
  return clean;
}

/**
 * Gap choices as they are saved: only keys of items shown on the template,
 * and only values that differ from the template's own (0 takes a template's
 * space away). Never throws.
 */
export function pruneGaps(gaps: unknown, context: { settings: TemplateSettings }): GapChoices {
  const template = templateGaps(context.settings);
  const clean: GapChoices = {};
  for (const [key, value] of Object.entries(wellFormedGaps(gaps))) {
    if (Object.hasOwn(template, key) && template[key] !== value) clean[key] = value;
  }
  return clean;
}

/** An item with a space set (0, or the default between sections, stored as unset so it prints as before). */
function withGap(item: LayoutItem, prop: "spaceAbove" | "sectionGap", value: number): LayoutItem {
  const props = { ...item.props };
  if (value === 0 && prop === "spaceAbove") delete props.spaceAbove;
  else if (value === SECTION_GAP_DEFAULT && prop === "sectionGap") delete props.sectionGap;
  else props[prop] = value;
  return { ...item, props };
}

/**
 * A template with a document's gap choices applied. Unknown keys and values
 * are ignored (stored choices can hold anything); custom HTML templates have
 * no gaps. Never throws.
 */
export function applyGaps(settings: TemplateSettings, gaps: unknown): TemplateSettings {
  const choices = wellFormedGaps(gaps);
  if (settings.templateType !== "layout" || !Object.keys(choices).length) return settings;
  const layout = parseLayout(settings.layout);
  const content = layoutItems(layout.content).map((item, index) => {
    const id = itemId(item, index);
    let next = item;
    if (Object.hasOwn(choices, id)) next = withGap(next, "spaceAbove", choices[id]);
    if (holdsSections(item) && Object.hasOwn(choices, `${id}${BETWEEN}`)) next = withGap(next, "sectionGap", choices[`${id}${BETWEEN}`]);
    return next;
  });
  return { ...settings, layout: { ...layout, content } as TemplateSettings["layout"] };
}

/** A template with one item's space above or between its sections set (the template editor). */
export function setItemGap(items: LayoutItem[], id: string, prop: "spaceAbove" | "sectionGap", value: number): LayoutItem[] {
  const clean = cleanGap(prop === "sectionGap" ? `x${BETWEEN}` : "x", value);
  if (clean === undefined) return items;
  return items.map((item, index) => (itemId(item, index) === id ? withGap(item, prop, clean) : item));
}

/** The key of the space between an item's sections. */
export const betweenKey = (id: string) => `${id}${BETWEEN}`;
