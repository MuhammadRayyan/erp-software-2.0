/**
 * The Simple editor's view of the zone parts (header, customer, footer):
 * where each element sits (its Position), the arrangement pictures as
 * presets over the zones, and the inner block options its panels edit.
 *
 * Plain functions from a page to a page. Elements are the first block of
 * their type: Logo, Your details, Title, Number and dates. Moving one takes
 * it out of wherever it is and puts it in a zone (or hides it for None), so
 * nothing ever prints twice. Presets move only these elements; blocks the
 * user added (in Advanced) stay where they are. When no preset matches,
 * the picture reads "Custom" (null).
 */
import { hideBlock, layoutItems, parseLayout, showBlock, type LayoutItem } from "./layout-html";
import { BLOCK_SPECS, targetTypes, type BlockTarget } from "./part-fields";
import { PART_SLOTS, childIds, isHidden, isPartType, isZonePart, itemId, normalizeTemplateSettings, pageIds, partProps, replaceBlockAt, walkBlocks, zonesOf, type BlockPath, type ZoneName, type ZonePartType } from "./parts";
import type { TemplateSettings } from "../template-settings";
import { fieldStates } from "../print-fields";

type Props = Record<string, unknown>;
type Page = LayoutItem[];
type Zones = Record<string, LayoutItem[]>;
type Column = "left" | "center" | "right";

// ---------------------------------------------------------------------------
// Finding and changing blocks inside zone parts

/** Whether a block is the target named ("Signature": your own signature; "Signature:customer": the customer's). */
export function matches(block: LayoutItem, target: string): boolean {
  if (target === "Signature:customer") return block.type === "Signature" && block.props.party === "customer";
  if (target === "Signature") return block.type === "Signature" && block.props.party !== "customer";
  return block.type === target;
}

type Spot = { zone: string; index: number; block: LayoutItem };

/** The first block of a target in a zone part, and where it sits. */
export function locate(part: LayoutItem | null | undefined, target: string): Spot | null {
  if (!part || !isZonePart(part.type)) return null;
  const zones = zonesOf(part);
  for (const zone of PART_SLOTS[part.type]) {
    const index = zones[zone].findIndex((block) => matches(block, target));
    if (index >= 0) return { zone, index, block: zones[zone][index] };
  }
  return null;
}

/** The first block of a target in a zone part that is not switched off. */
function locateShown(part: LayoutItem, target: string): Spot | null {
  if (!isZonePart(part.type)) return null;
  const zones = zonesOf(part);
  for (const zone of PART_SLOTS[part.type]) {
    const index = zones[zone].findIndex((block) => matches(block, target) && !isHidden(block));
    if (index >= 0) return { zone, index, block: zones[zone][index] };
  }
  return null;
}

/** The first block of a target in a zone part (null when there is none). */
export const partBlock = (part: LayoutItem | null | undefined, target: string) => locate(part, target)?.block ?? null;

/** The props a spec reads: the first of its targets found in the part. */
export function targetProps(part: LayoutItem, target: BlockTarget): Props | null {
  for (const type of targetTypes(target)) {
    const found = partBlock(part, type);
    if (found) return found.props;
  }
  return null;
}

const withZones = (part: LayoutItem, zones: Zones): LayoutItem => ({ ...part, props: { ...part.props, ...zones } });
const shown = showBlock;
const hidden = hideBlock;
const aligned = (block: LayoutItem, align: Column | "auto"): LayoutItem => ({ ...block, props: { ...block.props, align } });
/** Follows the zone it sits in (parts.ts ZONE_ALIGN): what Simple's positions and arrangements set. */
const auto = (block: LayoutItem): LayoutItem => aligned(block, "auto");
const replaceAt = (page: Page, index: number, item: LayoutItem) => page.map((other, i) => (i === index ? item : other));

/** A zone part's place on the page: by id, else the first of its type. */
function partIndex(page: Page, type: ZonePartType, id?: string | null): number {
  if (id) {
    const at = page.findIndex((item, index) => item.type === type && itemId(item, index) === id);
    if (at >= 0) return at;
  }
  return page.findIndex((item) => item.type === type);
}

/** A new block with its standard options and an id derived from its part's. */
function newBlock(page: Page, partId: string, type: string, slug: string, props: Props = {}): LayoutItem {
  return { type, props: { id: childIds(partId, pageIds(page))(slug), ...(BLOCK_SPECS[type]?.defaults ?? {}), ...props } };
}

/** Sets options on every block of the targets in a zone part (e.g. the heading style on the customer box and your details box). */
export function patchTargets(page: Page, partId: string, target: BlockTarget, patch: Props): Page {
  const at = page.findIndex((item, index) => itemId(item, index) === partId);
  const part = page[at];
  if (!part || !isZonePart(part.type)) return page;
  const zones = zonesOf(part);
  const types = targetTypes(target);
  const done = new Set<string>();
  for (const zone of PART_SLOTS[part.type]) {
    zones[zone] = zones[zone].map((block) => {
      const type = types.find((candidate) => matches(block, candidate));
      if (!type || done.has(type)) return block;
      done.add(type);
      return { ...block, props: { ...block.props, ...patch } };
    });
  }
  return replaceAt(page, at, withZones(part, zones));
}

// ---------------------------------------------------------------------------
// Header elements and their positions

export type ElementKey = "logo" | "company" | "title" | "details";
export const ELEMENT_BLOCKS: Record<ElementKey, string> = { logo: "Logo", company: "CompanyDetails", title: "DocumentTitle", details: "DocumentDetails" };
const ELEMENT_ORDER = ["Logo", "CompanyDetails", "DocumentTitle", "DocumentDetails"];
/** Where an element sits: a header zone, with the customer (number and dates), or not shown. */
export type Position = "left" | "center" | "right" | "below" | "parties" | "none";

/**
 * Every copy of an element's block on the page, in print order: in a zone
 * part's zone, or anywhere else Advanced put it (a row of columns, the page
 * itself). `shown`: it prints, counting a hidden header or customer part as
 * shown (positions describe the part's own layout).
 */
type Copy = { path: BlockPath; block: LayoutItem; part: LayoutItem | null; zone: string | null; shown: boolean };

function copiesOf(page: Page, type: string): Copy[] {
  return walkBlocks(page)
    .filter((visit) => !isPartType(visit.item.type) && matches(visit.item, type))
    .map((visit) => {
      const top = page[visit.path[0] as number];
      const inZone = visit.path.length === 3 && isZonePart(top.type);
      const shown = visit.visible || (inZone && isHidden(top) && !isHidden(visit.item));
      return { path: visit.path, block: visit.item, part: inZone ? top : null, zone: inZone ? String(visit.path[1]) : null, shown };
    });
}

/** The copy Simple moves: the first that prints in the header, else the first that prints anywhere, else the first. */
function copyToMove(page: Page, type: string, header: LayoutItem | undefined): Copy | null {
  const copies = copiesOf(page, type);
  return copies.find((copy) => copy.shown && copy.part && copy.part === header) ?? copies.find((copy) => copy.shown) ?? copies[0] ?? null;
}

/** Takes an element's block out of wherever it is on the page (see copyToMove), returning the page without it. */
function takeOut(page: Page, type: string, header: LayoutItem | undefined): { page: Page; block: LayoutItem | null } {
  const copy = copyToMove(page, type, header);
  return copy ? { page: replaceBlockAt(page, copy.path, null), block: copy.block } : { page, block: null };
}

/** Puts an element block in a zone list, before the elements that come after it (logo, your details, title, number and dates). */
export function insertOrdered(list: LayoutItem[], block: LayoutItem): LayoutItem[] {
  const rank = ELEMENT_ORDER.indexOf(block.type);
  const at = list.findIndex((other) => ELEMENT_ORDER.indexOf(other.type) > rank);
  return at < 0 ? [...list, block] : [...list.slice(0, at), block, ...list.slice(at)];
}

/** The side the customer box is on (null: below, or no customer box). */
export function customerSideOf(part: LayoutItem | null | undefined): "left" | "right" | null {
  const zone = locate(part, "Party")?.zone;
  return zone === "left" || zone === "right" ? zone : null;
}

/**
 * Number and dates beside the customer: opposite the customer box, first
 * (following that zone); under your details box when that is beside it
 * (aligned to the far side from the customer).
 */
function placeWithCustomer(page: Page, block: LayoutItem): Page | null {
  const at = page.findIndex((item) => item.type === "PartiesPart" && !isHidden(item));
  if (at < 0) return null;
  const part = page[at];
  const zones = zonesOf(part);
  const side = customerSideOf(part) ?? "left";
  const other = side === "left" ? "right" : "left";
  if (zones[other].some((child) => child.type === "CompanyBox" && !isHidden(child))) zones.below = [aligned(shown(block), other), ...zones.below];
  else zones[other] = [auto(shown(block)), ...zones[other]];
  return replaceAt(page, at, withZones(part, zones));
}

/** Puts an element block in a header zone (unhidden; following its column, kept as it is below). */
function placeInHeader(page: Page, headerAt: number, block: LayoutItem, zone: "left" | "center" | "right" | "below"): Page {
  const part = page[headerAt];
  const zones = zonesOf(part);
  const placed = zone === "below" ? shown(block) : auto(shown(block));
  zones[zone] = insertOrdered(zones[zone], placed);
  return replaceAt(page, headerAt, withZones(part, zones));
}

/**
 * Where an element sits now: the header zone of a copy that prints there,
 * "parties" for number and dates printing beside the customer, None when no
 * copy prints, and null (Custom) when it prints only somewhere Simple has no
 * name for (moved in Advanced into another part, a row or onto the page).
 */
export function elementPosition(page: Page, key: ElementKey, headerId?: string | null): Position | null {
  const items = layoutItems(page);
  const header = items[partIndex(items, "HeaderPart", headerId)];
  const printing = copiesOf(items, ELEMENT_BLOCKS[key]).filter((copy) => copy.shown);
  if (!printing.length) return "none";
  const inHeader = printing.find((copy) => copy.part && copy.part === header);
  if (inHeader) return inHeader.zone as Position;
  if (key === "details" && printing.some((copy) => copy.part?.type === "PartiesPart")) return "parties";
  return null;
}

/**
 * Moves an element wherever its block is: to a header zone, beside the
 * customer (number and dates only; the header's right when the customer part
 * is hidden or missing), or None (every copy hidden where it is, so their
 * options are kept). A missing element is added with its standard options.
 */
export function moveElement(page: Page, key: ElementKey, position: Position, headerId?: string | null): Page {
  const items = layoutItems(page);
  const headerAt = partIndex(items, "HeaderPart", headerId);
  if (headerAt < 0) return page;
  const type = ELEMENT_BLOCKS[key];
  if (position === "none") {
    // Hidden one by one; paths stay valid since nothing is taken out.
    return copiesOf(items, type).reduce((next, copy) => replaceBlockAt(next, copy.path, hidden(copy.block)), items);
  }
  const taken = takeOut(items, type, items[headerAt]);
  const element = taken.block ?? newBlock(items, itemId(items[headerAt], headerAt), type, key);
  // Taking a block out of a row before the header leaves the header where it was (rows are not removed).
  const at = partIndex(taken.page, "HeaderPart", headerId);
  if (position === "parties") {
    const placed = placeWithCustomer(taken.page, element);
    if (placed) return placed;
    return placeInHeader(taken.page, at, element, "right");
  }
  return placeInHeader(taken.page, at, element, position);
}

// ---------------------------------------------------------------------------
// Header arrangements (pictures in part-panels.tsx; Arrangement select in Advanced)

export type HeaderArrangement = { key: string; label: string; positions: Record<ElementKey, Position>; verticalAlign?: "top" | "center" };

export const HEADER_ARRANGEMENTS: HeaderArrangement[] = [
  { key: "logo-left", label: "Logo left", positions: { logo: "left", company: "left", title: "center", details: "right" } },
  { key: "logo-center", label: "Logo centre", positions: { logo: "center", company: "left", title: "right", details: "right" } },
  { key: "logo-right", label: "Logo right", positions: { logo: "right", company: "right", title: "left", details: "left" } },
  { key: "logo-top", label: "Logo on top", positions: { logo: "center", company: "center", title: "below", details: "parties" } },
  { key: "side-by-side", label: "Side by side", positions: { logo: "left", company: "right", title: "below", details: "parties" }, verticalAlign: "center" },
  { key: "no-logo", label: "No logo", positions: { logo: "none", company: "left", title: "right", details: "right" } },
];

const ELEMENTS: ElementKey[] = ["logo", "company", "title", "details"];

/** The header arrangement the page matches (null: Custom). */
export function headerArrangementOf(page: Page, headerId?: string | null): string | null {
  const header = page[partIndex(page, "HeaderPart", headerId)];
  if (!header) return null;
  const positions = Object.fromEntries(ELEMENTS.map((key) => [key, elementPosition(page, key, headerId)]));
  const valign = partProps("HeaderPart", header.props).verticalAlign;
  return HEADER_ARRANGEMENTS.find((option) => ELEMENTS.every((key) => positions[key] === option.positions[key]) && (!option.verticalAlign || option.verticalAlign === valign))?.key ?? null;
}

/** Redistributes the four elements as an arrangement says (what sits below follows the zone: centred); other blocks stay put. */
export function applyHeaderArrangement(page: Page, key: string, headerId?: string | null): Page {
  const option = HEADER_ARRANGEMENTS.find((candidate) => candidate.key === key);
  const headerAt = partIndex(page, "HeaderPart", headerId);
  if (!option || headerAt < 0) return page;
  const id = itemId(page[headerAt], headerAt);
  let next = page;
  for (const element of ELEMENTS) {
    const position = option.positions[element];
    next = moveElement(next, element, position, id);
    if (position === "below") next = patchTargets(next, id, ELEMENT_BLOCKS[element], { align: "auto" });
  }
  if (option.verticalAlign) {
    const at = partIndex(next, "HeaderPart", id);
    next = replaceAt(next, at, { ...next[at], props: { ...next[at].props, verticalAlign: option.verticalAlign } });
  }
  return next;
}

// ---------------------------------------------------------------------------
// Customer part: what sits beside the customer, and which side it is on

export type Beside = "nothing" | "company" | "details" | "fields";
export const BESIDE_OPTIONS: { value: Beside; label: string }[] = [
  { value: "nothing", label: "Nothing" },
  { value: "company", label: "Your details" },
  { value: "details", label: "Number and dates" },
  { value: "fields", label: "Custom fields" },
];

/** What sits beside the customer box (null: Custom). */
export function besideOf(part: LayoutItem | null | undefined): Beside | null {
  const side = customerSideOf(part);
  if (!part || !side) return null;
  const other = zonesOf(part)[side === "left" ? "right" : "left"].filter((block) => !isHidden(block));
  if (other.some((block) => block.type === "CompanyBox")) return "company";
  if (other[0]?.type === "DocumentDetails") return "details";
  if (!other.length) return "nothing";
  if (other.every((block) => block.type === "CustomFields")) return "fields";
  return null;
}

/**
 * What sits beside the customer: your details box (number and dates and
 * custom fields go below), number and dates (taken from the header, custom
 * fields after them), custom fields, or nothing (custom fields below).
 * Number and dates leaving the customer go to the header's right.
 */
export function applyBeside(page: Page, key: Beside, partiesId?: string | null): Page {
  const at = partIndex(page, "PartiesPart", partiesId);
  if (at < 0) return page;
  const part = page[at];
  const id = itemId(part, at);
  const zones = zonesOf(part);
  const side = customerSideOf(part) ?? "left";
  const other = side === "left" ? "right" : "left";
  const take = (type: string, printingOnly = false) => {
    for (const zone of PART_SLOTS.PartiesPart) {
      const index = zones[zone].findIndex((block) => block.type === type && (!printingOnly || !isHidden(block)));
      if (index >= 0) return zones[zone].splice(index, 1)[0];
    }
    return null;
  };
  const box = take("CompanyBox");
  const fields = take("CustomFields");
  // Only number and dates that print move; a hidden copy stays hidden where it is, so nothing ever prints twice.
  const details = take("DocumentDetails", true);
  const party = partBlock(part, "Party")?.props ?? {};
  let toHeader: LayoutItem | null = null;
  let needDetails = false;
  if (key === "company") {
    const style = party.headingStyle === "underline" ? "bar" : party.headingStyle;
    zones[other] = [shown(box ?? newBlock(page, id, "CompanyBox", "company", { headingStyle: style ?? "bar", color: party.color ?? "", box: party.box ?? "border", labelStyle: party.labelStyle ?? "table" })), ...zones[other]];
    zones.below = [...(details ? [details] : []), ...(fields ? [fields] : []), ...zones.below];
  } else if (key === "details") {
    zones[other] = [...(details ? [auto(shown(details))] : []), ...(fields ? [fields] : []), ...zones[other]];
    needDetails = !details;
  } else if (key === "fields") {
    zones[other] = [shown(fields ?? newBlock(page, id, "CustomFields", "fields")), ...zones[other]];
    toHeader = details;
  } else {
    zones.below = [...(fields ? [fields] : []), ...zones.below];
    toHeader = details;
  }
  let next = replaceAt(page, at, withZones(part, zones));
  if (needDetails) next = moveElement(next, "details", "parties");
  if (toHeader) {
    const headerAt = partIndex(next, "HeaderPart");
    // No header to take them: they stay below the customer (they always print once).
    if (headerAt >= 0) next = placeInHeader(next, headerAt, toHeader, "right");
    else {
      const p = next[at];
      next = replaceAt(next, at, withZones(p, { ...zonesOf(p), below: [...zonesOf(p).below, toHeader] }));
    }
  }
  return next;
}

/** Puts the customer box on the left or the right: the two zones swap (number and dates keep to the far side). */
export function setCustomerSide(page: Page, side: "left" | "right", partiesId?: string | null): Page {
  const at = partIndex(page, "PartiesPart", partiesId);
  const part = page[at];
  if (!part || customerSideOf(part) === side || !customerSideOf(part)) return page;
  const zones = zonesOf(part);
  // Number and dates keep to the far side ("auto" follows its new zone by itself).
  const realign = (list: LayoutItem[]) => list.map((block) => (block.type === "DocumentDetails" && block.props.align !== "auto" ? aligned(block, side === "left" ? "right" : "left") : block));
  return replaceAt(page, at, withZones(part, { ...zones, left: realign(zones.right), right: realign(zones.left) }));
}

/** Shows or hides a block of a zone part; a missing custom fields block is added beside the customer (or below your details box). */
export function setBlockShown(page: Page, partId: string, type: string, on: boolean): Page {
  const at = page.findIndex((item, index) => itemId(item, index) === partId);
  const part = page[at];
  if (!part || !isZonePart(part.type)) return page;
  const spot = locate(part, type);
  const zones = zonesOf(part);
  if (spot) {
    zones[spot.zone] = zones[spot.zone].map((block, i) => (i === spot.index ? (on ? shown(block) : hidden(block)) : block));
    return replaceAt(page, at, withZones(part, zones));
  }
  if (!on || part.type !== "PartiesPart") return page;
  const created = newBlock(page, partId, type, "fields");
  const side = customerSideOf(part) ?? "left";
  const other = side === "left" ? "right" : "left";
  if (zones[other].some((block) => block.type === "CompanyBox")) zones.below = [...zones.below, created];
  else zones[other] = [...zones[other], created];
  return replaceAt(page, at, withZones(part, zones));
}

// ---------------------------------------------------------------------------
// Footer arrangements

export type FooterArrangement = "signature-right" | "signature-left" | "two-signatures" | "text-only";
export const FOOTER_ARRANGEMENTS: { value: FooterArrangement; label: string }[] = [
  { value: "signature-right", label: "Signature right" },
  { value: "signature-left", label: "Signature left" },
  { value: "two-signatures", label: "Two signatures" },
  { value: "text-only", label: "Text only" },
];

/** The footer arrangement the signatures match (null: Custom). */
export function footerArrangementOf(part: LayoutItem | null | undefined): FooterArrangement | null {
  if (!part || part.type !== "FooterPart") return null;
  const own = locate(part, "Signature");
  const customer = locate(part, "Signature:customer");
  const ownShown = own && !isHidden(own.block) ? own : null;
  const customerShown = customer && !isHidden(customer.block) ? customer : null;
  if (ownShown && customerShown) return ownShown.zone === "right" && customerShown.zone === "left" ? "two-signatures" : null;
  if (customerShown) return null;
  if (!ownShown) return "text-only";
  return ownShown.zone === "left" ? "signature-left" : ownShown.zone === "right" ? "signature-right" : null;
}

/** Where the footer's text goes in an arrangement. */
const textZone = (arrangement: FooterArrangement | null): ZoneName =>
  arrangement === "two-signatures" || arrangement === "text-only" ? "above" : arrangement === "signature-left" ? "right" : "left";

/** Arranges your signature, the customer's and the footer text (signatures not printed are hidden, keeping their labels); other blocks stay put. */
export function applyFooterArrangement(page: Page, key: FooterArrangement, footerId?: string | null): Page {
  const at = partIndex(page, "FooterPart", footerId);
  if (at < 0) return page;
  const part = page[at];
  const id = itemId(part, at);
  const zones = zonesOf(part);
  const take = (target: string) => {
    for (const zone of PART_SLOTS.FooterPart) {
      const index = zones[zone].findIndex((block) => matches(block, target));
      if (index >= 0) return zones[zone].splice(index, 1)[0];
    }
    return null;
  };
  const own = take("Signature") ?? newBlock(page, id, "Signature", "signature", { label: "", showImage: true, align: "auto" });
  const customer = take("Signature:customer") ?? newBlock(page, id, "Signature", "customer-signature", { label: "For customer (name and mobile)", showImage: false, align: "auto", party: "customer" });
  const text = take("Text");
  const textList = text ? [text] : [];
  if (key === "two-signatures") {
    zones.above = [...textList, ...zones.above];
    zones.left = [auto(shown(customer)), ...zones.left];
    zones.right = [auto(shown(own)), ...zones.right];
  } else if (key === "signature-left") {
    zones.left = [auto(shown(own)), ...zones.left, hidden(customer)];
    zones.right = [...textList, ...zones.right];
  } else if (key === "text-only") {
    zones.above = [...textList, ...zones.above];
    zones.left = [...zones.left, hidden(customer)];
    zones.right = [...zones.right, hidden(own)];
  } else {
    zones.left = [...textList, ...zones.left, hidden(customer)];
    zones.right = [auto(shown(own)), ...zones.right];
  }
  return replaceAt(page, at, withZones(part, zones));
}

/** Sets the footer text's options, adding the text where the arrangement puts it when there is none yet. */
export function setFooterText(page: Page, footerId: string, patch: Props): Page {
  const at = page.findIndex((item, index) => itemId(item, index) === footerId);
  const part = page[at];
  if (!part || part.type !== "FooterPart") return page;
  if (partBlock(part, "Text")) return patchTargets(page, footerId, "Text", patch);
  const zones = zonesOf(part);
  const zone = textZone(footerArrangementOf(part));
  zones[zone] = [newBlock(page, footerId, "Text", "text", { text: "", align: "auto", bold: false, boxed: false, ...patch }), ...zones[zone]];
  return replaceAt(page, at, withZones(part, zones));
}

// ---------------------------------------------------------------------------
// Hiding a part

/**
 * Hides a top-level item. The customer part holding the number and dates
 * hands them to the header's right zone first, so they keep printing (one
 * edit, undone in one step).
 */
export function hidePart(page: Page, id: string): Page {
  const at = page.findIndex((item, index) => itemId(item, index) === id);
  if (at < 0) return page;
  let next = page;
  const item = page[at];
  // The copy that prints (a hidden copy stays where it is).
  const details = item.type === "PartiesPart" ? locateShown(item, "DocumentDetails") : null;
  const headerAt = page.findIndex((other) => other.type === "HeaderPart");
  if (details && headerAt >= 0) {
    const zones = zonesOf(item);
    zones[details.zone] = zones[details.zone].filter((_, i) => i !== details.index);
    next = placeInHeader(replaceAt(page, at, withZones(item, zones)), headerAt, details.block, "right");
  }
  return replaceAt(next, at, hidden(next[at]));
}

/**
 * A page changed in Advanced, where a part can be hidden with its "On the
 * page" field: a customer part that went from shown to hidden hands its
 * number and dates to the header first, as hiding it in Simple does.
 */
export function handOverHiddenParts(before: Page, after: Page): Page {
  const wasShown = new Set(layoutItems(before).flatMap((item, index) => (item.type === "PartiesPart" && !isHidden(item) ? [itemId(item, index)] : [])));
  const items = layoutItems(after);
  const turned = items.flatMap((item, index) => (item.type === "PartiesPart" && isHidden(item) && wasShown.has(itemId(item, index)) ? [itemId(item, index)] : []));
  // Nothing hidden just now: the very same page (the editor keeps its state).
  if (!turned.length) return after;
  return turned.reduce((next, id) => hidePart(next, id), items);
}

/** What Advanced's "On the page" choice shows for a stored `hidden` (anything but true reads as Show)... */
export const onPageShown = (stored: unknown) => stored === true;
/** ...and what a choice stores (Show removes the flag instead of storing false). */
export const onPageStored = (hide: unknown) => (hide === true ? true : undefined);

// ---------------------------------------------------------------------------
// The flat settings the fixed Standard layout reads

const str = (value: unknown) => (typeof value === "string" ? value : "");

/**
 * The flat settings the fixed Standard layout reads (receipts, supplier
 * payments, payslips and statements, which have no page of their own),
 * read from the template's page through this view: what the header,
 * customer, line items, bank, notes, terms and footer show, and the
 * letterhead the page prints with. Custom HTML templates are returned as
 * they are.
 */
export function standardLookFromPage(settings: TemplateSettings): TemplateSettings {
  const normal = normalizeTemplateSettings(settings);
  if (normal.templateType !== "layout") return normal;
  const content = layoutItems(parseLayout(normal.layout).content);
  const visiblePart = (type: string) => content.find((item) => item.type === type && !isHidden(item)) ?? null;
  const shownBlock = (part: LayoutItem | null, target: string) => {
    const found = partBlock(part, target);
    return found && !isHidden(found) ? found.props : null;
  };
  const header = visiblePart("HeaderPart");
  const footer = visiblePart("FooterPart");
  const logoSpot = locate(header, "Logo");
  const logo = logoSpot && !isHidden(logoSpot.block) ? logoSpot : null;
  const company = shownBlock(header, "CompanyDetails");
  // What prints, as the print fields read it (your details box beside the customer included, with its own switches).
  const fields = fieldStates(normal, null);
  const printsField = (key: string, fallback: boolean) => (fields[key]?.available ? fields[key].on : fallback);
  const own = partBlock(footer, "Signature")?.props ?? null;
  const ownShown = shownBlock(footer, "Signature");
  const customer = shownBlock(footer, "Signature:customer");
  const text = shownBlock(footer, "Text");
  const mode = normal.letterheadMode;
  const logoZone = logo?.zone === "center" || logo?.zone === "right" ? logo.zone : logo?.zone === "below" ? "center" : "left";
  const logoSize = logo?.block.props.size;
  return {
    ...normal,
    templateType: "modern",
    design: null,
    letterheadMode: mode,
    headerImageUrl: mode === "images" ? (normal.headerImageUrl ?? null) : null,
    footerImageUrl: mode === "images" ? (normal.footerImageUrl ?? null) : null,
    letterheadBackgroundUrl: mode === "background" ? (normal.letterheadBackgroundUrl ?? null) : null,
    // A header with no logo and your details hidden is what the Standard layout's "hide header" draws.
    hideDigitalHeader: mode === "preprinted" || header === null || (!logo && !company),
    hideDigitalFooter: mode === "preprinted" || footer === null,
    showPageNumbers: normal.showPageNumbers === true,
    // The Standard layout has no "no logo", no logo below and no extra-large logo.
    logoPosition: logoZone,
    logoSize: logoSize === "small" || logoSize === "large" ? logoSize : logoSize === "xlarge" ? "large" : "medium",
    showCompanyAddress: printsField("company.address", false),
    showCompanyTrn: printsField("company.trn", false),
    headerText: company ? str(company.tagline) : "",
    showCustomerTrn: printsField("party.trn", false),
    showCustomFields: printsField("party.custom-fields", false),
    showTaxColumn: printsField("lines.vat", true),
    showDiscountColumn: printsField("lines.discount", true),
    showProjectColumn: printsField("lines.project", false),
    showPaymentInstructions: printsField("body.bank", false),
    showNotes: printsField("body.notes", false),
    showPaymentTerms: printsField("body.terms", false),
    showReferences: printsField("details.references", true),
    showForeign: printsField("totals.foreign", true),
    footerText: text ? str(text.text) : "",
    showSignatureBlock: footer !== null && (ownShown !== null || customer !== null),
    signatureLayout: ownShown && customer ? "dual" : "single",
    signatureLabel: str(own?.label) || normal.signatureLabel || "Authorized Signatory",
    // The page's second signature is the customer's: a label, never the company's image.
    secondarySignatureLabel: str(partBlock(footer, "Signature:customer")?.props.label) || normal.secondarySignatureLabel,
    secondarySignatureImageUrl: null,
    signatureImageUrl: own?.showImage === false ? null : normal.signatureImageUrl,
  };
}
