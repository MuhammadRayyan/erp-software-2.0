/**
 * Zone parts (header, customer, footer hold real blocks in zones; page model 2, 3 with "auto" alignment):
 * pages saved before zones print exactly as before, conversion is stable,
 * hostile stored JSON never throws, and the Simple view layer (positions,
 * arrangements) keeps the number and dates printing once.
 */
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { goldenContext, goldenDocuments } from "./fixtures/pdf-zone-golden-data";

const parts = await import("../../src/modules/document-templates/layout/parts");
const view = await import("../../src/modules/document-templates/layout/parts-view");
const { DETAIL_ROWS_CSS, DIRECTION_CSS, TOGETHER_CSS, IMAGES_CSS, NO_SPACE_AFTER_LAST_CSS, RICH_TEXT_CSS, renderLayoutDocument, renderBlockHtml, parseLayout } = await import("../../src/modules/document-templates/layout/layout-html");
const { defaultSettings } = await import("../../src/modules/document-templates/template-settings");

type Item = { type: string; props: Record<string, unknown> };
type Page = Item[];
const sha = (html: string) => createHash("sha256").update(html).digest("hex");
const golden = JSON.parse(readFileSync(path.join(import.meta.dirname, "fixtures/pdf-zone-golden.json"), "utf8")) as {
  cases: { name: string; kind: "page" | "settings"; look: Record<string, unknown>; input: unknown; hashes: Record<string, string> }[];
};

/** Intended differences from the option-style output (each documented in the report and the changelog). */
const KNOWN: Record<string, (html: string) => string> = {
  // All header zones empty now prints nothing; before, an empty two-column table.
  "standard classic preprinted": (html) =>
    html.replace(
      '<div class="l-page l-print">',
      '<div class="l-page l-print"><table class="l-columns"><tr><td style="width:50%;vertical-align:middle;padding:0 6px 0 0px"></td><td style="width:50%;vertical-align:middle;padding:0 0px 0 6px"></td></tr></table>',
    ),
  // A plain number-and-dates block the user placed wins (once, as before); the header's columns were sized
  // before its own number and dates were dropped (28/44/28 with an empty right column), now equal thirds.
  "plain number and dates win": (html) => {
    let n = 0;
    return html.replace(/width:33\.333333333333336%/g, (match) => (++n <= 3 ? `width:${n === 2 ? 44 : 28}%` : match));
  },
};

/** As captured: the bank details block drew on every type (which types print it is tested in print-fields.test.ts). */
const { getSampleData } = await import("../../src/modules/document-templates/sample-data");
const asCaptured = <T extends { variant: object }>(ctx: T): T => ({ ...ctx, variant: { ...ctx.variant, showBank: true } });

/**
 * The hashes were captured before sections and terms carried their (print-neutral) data-section / data-terms markers,
 * before the rules for headings and tables in formatted text (none here), before numbers and dates stayed on one line, and when row values sat at the top (now the middle).
 */
function withoutMarkers(html: string): string {
  // The captured pages had no name for the PDF yet.
  html = html.replace(/<title>[^<]*<\/title>/, "");
  let out = html.replace(/ data-section="[^"]*"/g, "").replace(RICH_TEXT_CSS, "").replace(IMAGES_CSS, "").replace(NO_SPACE_AFTER_LAST_CSS, "").replace(DETAIL_ROWS_CSS, "").replace(/<tr class="l-(keep|break)">/g, "<tr>").replace(/"l-stack l-(keep|break)"/g, '"l-stack"').replace(/\n\.l-items>tbody>tr>td\{vertical-align:middle\}/, "").replaceAll(' l-items"', '"');
  // Before Arabic ran from the right, the totals kept together and the plainer words.
  out = out.replace(DIRECTION_CSS, "").replace(TOGETHER_CSS, "").replaceAll("text-align:start", "text-align:left").replaceAll('class="l-li" dir="auto"', 'class="l-li"').replace(/<\/?bdi>/g, "");
  out = out.includes("Total before discount") ? out.replaceAll("Total before discount", "Subtotal").replaceAll("Total before VAT", "Taxable amount") : out.replaceAll("Total before VAT", "Subtotal");
  for (const wrapper of ["<div data-terms>", '<div class="l-together">', '<div class="l-together l-with-table">']) out = unwrapped(out, wrapper);
  return out;
}

/** The page without a wrapper and its closing tag. */
function unwrapped(out: string, open: string): string {
  for (let at = out.indexOf(open); at >= 0; at = out.indexOf(open)) {
    // Remove the wrapper and its own closing tag (the matching </div>, counting nested divs).
    let depth = 1;
    let i = at + open.length;
    while (depth > 0 && i < out.length) {
      const nextOpen = out.indexOf("<div", i);
      const nextClose = out.indexOf("</div>", i);
      if (nextClose < 0) break;
      if (nextOpen >= 0 && nextOpen < nextClose) { depth += 1; i = nextOpen + 4; }
      else { depth -= 1; i = nextClose + 6; }
    }
    out = out.slice(0, at) + out.slice(at + open.length, i - 6) + out.slice(i);
  }
  return out;
}

const settingsOf = (c: (typeof golden.cases)[number]) =>
  ({ ...defaultSettings, ...(c.kind === "page" ? { ...c.look, templateType: "layout", layout: c.input } : (c.input as object)) }) as never;

test("golden: every page saved before zones (7 presets, edge cases, Standard and Designer designs) prints the same HTML after conversion", () => {
  assert.ok(golden.cases.length >= 40);
  for (const c of golden.cases) {
    const normal = parts.normalizeTemplateSettings(settingsOf(c));
    assert.equal(normal.templateType, "layout", c.name);
    assert.ok(parts.isZonePage(parseLayout(normal.layout)), `${c.name}: current page model`);
    for (const doc of goldenDocuments()) {
      const look = c.kind === "page" ? c.look : normal;
      let html = renderLayoutDocument(parts.expandPage(parseLayout(normal.layout)), asCaptured(goldenContext(doc.type, doc.data, look)));
      if (KNOWN[c.name]) html = KNOWN[c.name](html);
      assert.equal(sha(withoutMarkers(html)), c.hashes[doc.name], `${c.name} / ${doc.name}`);
    }
    // Presets are zone pages now, and print what the option-style presets printed.
    if (c.name.startsWith("preset:")) {
      const key = c.name.slice("preset:".length);
      for (const doc of goldenDocuments()) {
        const html = renderLayoutDocument(parts.expandPage(parts.presetPage(key)), asCaptured(goldenContext(doc.type, doc.data, c.look)));
        assert.equal(sha(withoutMarkers(html)), c.hashes[doc.name], `preset ${key} as zones / ${doc.name}`);
      }
    }
  }
});

test("conversion is stable: twice changes nothing, the same input gives the same page, ids are unique and derived from the part", () => {
  // Standard and Designer designs too: their converted pages take ids from their places, the same every read.
  for (const c of golden.cases.filter((entry) => entry.kind === "settings")) {
    const once = parts.normalizeTemplateSettings(settingsOf(c));
    assert.deepEqual(parts.normalizeTemplateSettings(settingsOf(c)), once, `${c.name}: deterministic`);
    assert.equal(parts.normalizeTemplateSettings(once), once, `${c.name}: converted once`);
    const ids = (parseLayout(once.layout).content as Page).map((item) => item.props.id);
    assert.ok(ids.every((id) => typeof id === "string" && id), `${c.name}: every item has an id`);
    assert.equal(new Set(ids).size, ids.length, `${c.name}: unique`);
  }
  for (const c of golden.cases.filter((entry) => entry.kind === "page")) {
    const once = parts.normalizeTemplateSettings(settingsOf(c));
    const twice = parts.normalizeTemplateSettings(once);
    assert.equal(twice, once, `${c.name}: a zone page is returned as it is`);
    assert.deepEqual(parts.normalizeTemplateSettings(settingsOf(c)), once, `${c.name}: deterministic`);
    const content = parseLayout(once.layout).content as Page;
    const ids = [...parts.pageIds(content as never)];
    const all: string[] = [];
    const walk = (items: Page) => items.forEach((item) => {
      all.push(item.props.id as string);
      for (const slot of parts.slotsOf(item.type)) walk((item.props[slot] as Page) ?? []);
    });
    walk(content);
    assert.equal(new Set(all).size, all.length, `${c.name}: no duplicate ids`);
    assert.equal(ids.length, all.length);
    for (const part of content.filter((item) => parts.isZonePart(item.type))) {
      for (const zone of parts.PART_SLOTS[part.type as "HeaderPart"]) {
        for (const child of (part.props[zone] as Page) ?? []) assert.ok(String(child.props.id).startsWith(`${part.props.id}-`), `${c.name}: ${child.props.id} derives from ${part.props.id}`);
      }
    }
  }
  // A zone page that lost its model mark keeps its zones (nothing is rebuilt from defaults).
  const custom = view.moveElement(parts.presetPage("modern").content as never, "logo", "right");
  const unmarked = parts.normalizeTemplateSettings({ ...defaultSettings, templateType: "layout", layout: { root: { props: {} }, content: custom } } as never);
  assert.equal(view.elementPosition(parseLayout(unmarked.layout).content as never, "logo"), "right");
  // Presets carry the model and their name.
  for (const preset of parts.PAGE_PRESETS) {
    const page = parts.presetPage(preset.key);
    assert.deepEqual(page.root?.props, { preset: preset.key, model: parts.PAGE_MODEL });
    assert.ok(page.content.every((item) => !parts.isZonePart(item.type) || parts.PART_SLOTS[item.type as "HeaderPart"].every((zone) => Array.isArray(item.props[zone]))));
  }
});

test("zone layout: one rule for the PDF and the editors", () => {
  const b = (type: string, hidden = false) => ({ type, props: hidden ? { hidden: true } : {} });
  const L = parts.zoneLayout;
  assert.deepEqual(L("HeaderPart", {}), { before: [], row: null, after: ["below"] }, "nothing used: no row");
  assert.deepEqual(L("HeaderPart", { center: [b("Logo")] }), { before: ["center"], row: null, after: ["below"] }, "centre only: no row");
  assert.deepEqual(L("HeaderPart", { left: [b("Logo")] }).row, { zones: ["left"], split: "equal" });
  assert.deepEqual(L("HeaderPart", { left: [b("Logo")], right: [b("DocumentTitle")] }).row, { zones: ["left", "right"], split: "equal" }, "50/50");
  assert.deepEqual(L("HeaderPart", { left: [b("Logo")], center: [b("DocumentTitle")], right: [b("DocumentDetails")] }).row, { zones: ["left", "center", "right"], split: "wide-middle" });
  assert.deepEqual(L("HeaderPart", { left: [b("Logo")], center: [b("DocumentTitle")] }).row, { zones: ["left", "center", "right"], split: "equal" }, "the centre stays centred");
  assert.deepEqual(L("HeaderPart", { left: [b("Logo", true)], right: [b("DocumentTitle")] }).row, { zones: ["right"], split: "equal" }, "a zone with only hidden blocks is not used");
  assert.deepEqual(L("PartiesPart", { left: [b("Party")] }), { before: [], row: { zones: ["left", "right"], split: "equal" }, after: ["below"] }, "the customer box stays half width");
  assert.deepEqual(L("PartiesPart", { below: [b("CustomFields")] }), { before: [], row: null, after: ["below"] });
  assert.deepEqual(L("FooterPart", { above: [b("Text")] }), { before: ["above"], row: null, after: [] });
  assert.deepEqual(L("FooterPart", { right: [b("Signature")] }).row, { zones: ["left", "right"], split: "equal" });
});

test("a nested hidden block stays in place but does not print; totals and line items inside zones follow the page plan", () => {
  const [doc] = goldenDocuments();
  const ctx = goldenContext(doc.type, doc.data);
  assert.equal(renderBlockHtml({ type: "Text", props: { text: "Gone", hidden: true } }, ctx), "");
  const columns = { type: "Columns", props: { columns: 2, column1: [{ type: "Text", props: { text: "Kept" } }], column2: [{ type: "Text", props: { text: "Gone", hidden: true } }] } };
  const html = renderBlockHtml(columns, ctx);
  assert.ok(html.includes("Kept") && !html.includes("Gone"));
  // A line items table dragged into the customer part's zone, totals set in the table: once, under it.
  const page = parts.presetPage("totals-in-table").content as Page;
  const lines = page.find((item) => item.type === "LinesPart")!;
  const lineBlock = parts.expandItem(lines as never, page as never)[0];
  const moved = page.filter((item) => item.type !== "LinesPart").map((item) => (item.type === "PartiesPart" ? { ...item, props: { ...item.props, below: [...(item.props.below as Page), { ...lineBlock, props: { ...lineBlock.props, id: "zone-lines" } }] } } : item));
  const body = renderLayoutDocument(parts.expandPage({ content: moved as never }), ctx);
  assert.equal((body.match(/<tfoot>/g) ?? []).length, 1);
  assert.equal(parts.pagePlan(moved as never).totals.firstLinesId, "zone-lines");
  assert.equal(parts.allBlocks(moved as never).filter((item) => item.type === "LineItems").length, 1, "allBlocks looks inside zones");
  // A hidden totals block inside a zone does not decide anything.
  const hiddenTotals = parts.presetPage("modern").content.filter((item) => item.type !== "TotalsPart").map((item) =>
    item.type === "FooterPart" ? { ...item, props: { ...item.props, above: [{ type: "Totals", props: { id: "t", inTable: true, hidden: true } }] } } : item,
  );
  assert.equal(parts.pagePlan(hiddenTotals as never).totals.inTable, false);
});

test("hostile stored JSON: zones of the wrong shape, parts inside zones, deep nesting, duplicate and missing ids, unknown blocks never throw", () => {
  const [doc] = goldenDocuments();
  const ctx = goldenContext(doc.type, doc.data);
  let deep: unknown = { type: "Text", props: { text: "Too deep" } };
  for (let i = 0; i < 12; i++) deep = { type: "Columns", props: { columns: 1, column1: [deep] } };
  const hostileZones = [
    { type: "HeaderPart", props: { id: "h", left: "logo", center: null, right: { type: "Logo" }, below: 42 } },
    { type: "PartiesPart", props: { id: "p", left: [{ type: "HeaderPart", props: { id: "nested", left: [{ type: "Text", props: { text: "Part in a zone" } }] } }, null, "x", { type: "Nope", props: {} }], right: [deep], below: [{ type: "Party", props: null }] } },
    { type: "FooterPart", props: { id: "dup", above: [{ type: "Text", props: { id: "dup", text: "Dup" } }, { type: "Text", props: { text: "No id" } }], left: [{ type: "toString", props: {} }], right: [{ type: "Signature" }] } },
    { type: "FooterPart", props: null },
    { type: "HeaderPart" },
    { type: "LinesPart", props: { id: "dup" } },
  ];
  const pages: unknown[] = [
    { root: { props: { model: 2 } }, content: hostileZones },
    { root: "nope", content: hostileZones },
    { root: { props: [] }, content: hostileZones },
    { root: { props: { model: 2 } }, content: [{ type: "HeaderPart", props: { logoPosition: "left", titlePosition: "below" } }] },
    { content: [null, 7, "x", { type: "HeaderPart", props: { titlePosition: "weird", detailsPosition: 5, companyPosition: {} } }, { type: "PartiesPart", props: { beside: [], customerSide: "up" } }, { type: "FooterPart", props: { arrangement: "dance" } }, { type: "BankPart", props: { color: 5 } }] },
    { content: "not a list" },
    "not a page",
  ];
  for (const layout of pages) {
    let html = "";
    assert.doesNotThrow(() => {
      const normal = parts.normalizeTemplateSettings({ ...defaultSettings, templateType: "layout", layout } as never);
      assert.equal(parts.normalizeTemplateSettings(normal), normal);
      const printed = parts.printedPage(normal)!;
      html = renderLayoutDocument(printed, ctx);
      renderLayoutDocument(printed, { ...ctx, data: getSampleData("customer-statement", "Hostile", null as never) });
      const content = parseLayout(normal.layout).content as Page;
      for (const key of ["logo", "company", "title", "details"] as const) {
        for (const position of ["left", "center", "right", "below", "parties", "none"] as const) view.moveElement(content as never, key, position);
        view.elementPosition(content as never, key);
      }
      for (const option of view.HEADER_ARRANGEMENTS) view.applyHeaderArrangement(content as never, option.key);
      for (const option of view.BESIDE_OPTIONS) view.applyBeside(content as never, option.value);
      for (const option of view.FOOTER_ARRANGEMENTS) view.applyFooterArrangement(content as never, option.value);
      view.setCustomerSide(content as never, "right");
      view.headerArrangementOf(content as never);
      for (const item of content) {
        view.besideOf(item as never);
        view.footerArrangementOf(item as never);
        view.hidePart(content as never, String(item?.props?.id ?? ""));
      }
    }, JSON.stringify(layout).slice(0, 120));
    assert.ok(!html.includes("Too deep"), "nesting is capped");
    assert.ok(!html.includes("Part in a zone"), "a part inside a zone prints nothing");
  }
  // An option-style page converts: its options become blocks (bad values fall back to the defaults).
  const converted = parts.normalizeTemplateSettings({ ...defaultSettings, templateType: "layout", layout: pages[4] } as never);
  const header = (parseLayout(converted.layout).content as Page).find((item) => item.type === "HeaderPart")!;
  assert.equal(view.elementPosition(parseLayout(converted.layout).content as never, "title"), "center");
  assert.ok(Array.isArray(header.props.left));
  assert.equal((parseLayout(converted.layout).content as Page).find((item) => item.type === "BankPart")!.props.color, "", "an unusable colour takes the customer's heading colour (none here)");
  assert.equal(parts.partProps("BankPart", { color: 5 }).color, "", "and reads as the default anyway");
});

// ---------------------------------------------------------------------------
// The Simple view layer

const page = (key: string) => parts.presetPage(key).content as Page;
const header = (content: Page) => content.find((item) => item.type === "HeaderPart")!;
const zoneOf = (content: Page, type: string) => {
  for (const item of content) {
    if (!parts.isZonePart(item.type)) continue;
    for (const zone of parts.PART_SLOTS[item.type as "HeaderPart"]) if (((item.props[zone] as Page) ?? []).some((child) => child.type === type)) return `${item.type}.${zone}`;
  }
  return null;
};
/** How many number-and-dates blocks print (and where). */
const printedDetails = (content: Page) => parts.allBlocks(parts.expandPage({ content: content as never }).content, true).filter((item) => item.type === "DocumentDetails").length;

test("positions: read and move each element; number and dates also with the customer; None hides in place", () => {
  let content = page("modern");
  assert.deepEqual(["logo", "company", "title", "details"].map((key) => view.elementPosition(content as never, key as never)), ["left", "left", "center", "right"]);
  content = view.moveElement(content as never, "logo", "right") as Page;
  assert.equal(view.elementPosition(content as never, "logo"), "right");
  assert.equal(zoneOf(content, "Logo"), "HeaderPart.right");
  const right = header(content).props.right as Page;
  assert.deepEqual(right.map((item) => item.type), ["Logo", "DocumentDetails"], "elements keep their order in a zone");
  assert.equal(right[0].props.align, "auto", "follows its column");
  assert.match(renderBlockHtml(parts.expandItem(header(content) as never, content as never)[0] as never, goldenContext(goldenDocuments()[0].type, goldenDocuments()[0].data)), /text-align:right"><img|text-align:right">.*Logo/, "and prints right-aligned");
  content = view.moveElement(content as never, "title", "below") as Page;
  assert.equal(view.elementPosition(content as never, "title"), "below");
  content = view.moveElement(content as never, "details", "parties") as Page;
  assert.equal(view.elementPosition(content as never, "details"), "parties");
  assert.equal(zoneOf(content, "DocumentDetails"), "PartiesPart.right");
  assert.equal(printedDetails(content), 1);
  content = view.moveElement(content as never, "logo", "none") as Page;
  assert.equal(view.elementPosition(content as never, "logo"), "none");
  assert.equal(zoneOf(content, "Logo"), "HeaderPart.right", "hidden where it was");
  content = view.moveElement(content as never, "logo", "center") as Page;
  assert.equal(header(content).props.center && (header(content).props.center as Page)[0].props.hidden, undefined, "shown again");
  // A missing element is added; with no customer part number and dates go to the header's right.
  const noLogo = page("modern").map((item) => (item.type === "HeaderPart" ? { ...item, props: { ...item.props, left: (item.props.left as Page).filter((child) => child.type !== "Logo") } } : item));
  assert.equal(view.elementPosition(noLogo as never, "logo"), "none");
  const added = view.moveElement(noLogo as never, "logo", "left") as Page;
  assert.equal(zoneOf(added, "Logo"), "HeaderPart.left");
  assert.ok(String((header(added).props.left as Page)[0].props.id).startsWith(String(header(added).props.id)));
  const noParties = page("modern").filter((item) => item.type !== "PartiesPart");
  assert.equal(zoneOf(view.moveElement(noParties as never, "details", "parties") as Page, "DocumentDetails"), "HeaderPart.right");
  // No header: nothing to move into.
  const noHeader = page("modern").filter((item) => item.type !== "HeaderPart");
  assert.deepEqual(view.moveElement(noHeader as never, "logo", "left"), noHeader);
  // Something moved into the footer in Advanced: Simple has no name for it.
  const inFooter = view.moveElement(page("modern") as never, "title", "none") as Page;
  const footerTitle = inFooter.map((item) => {
    if (item.type === "HeaderPart") return { ...item, props: { ...item.props, center: [] } };
    if (item.type === "FooterPart") return { ...item, props: { ...item.props, above: [{ type: "DocumentTitle", props: { id: "t2" } }] } };
    return item;
  });
  assert.equal(view.elementPosition(footerTitle as never, "title"), null);
  assert.equal(zoneOf(view.moveElement(footerTitle as never, "title", "left") as Page, "DocumentTitle"), "HeaderPart.left", "moved back into the header");
});

test("header arrangements: presets read back, extra blocks stay put, Custom when nothing matches", () => {
  const expected: Record<string, string | null> = { modern: "logo-left", classic: "side-by-side", "two-boxes": "logo-left", "logo-top": "logo-top", "totals-in-table": "side-by-side", minimal: null, compact: "logo-left", complete: "logo-left" };
  for (const preset of parts.PAGE_PRESETS) assert.equal(view.headerArrangementOf(page(preset.key) as never), expected[preset.key], preset.key);
  for (const preset of parts.PAGE_PRESETS) {
    for (const option of view.HEADER_ARRANGEMENTS) {
      // A block the user added to the header's left stays there.
      const withExtra = page(preset.key).map((item) => (item.type === "HeaderPart" ? { ...item, props: { ...item.props, left: [{ type: "Text", props: { id: "mine", text: "Mine" } }, ...(item.props.left as Page)] } } : item));
      const applied = view.applyHeaderArrangement(withExtra as never, option.key) as Page;
      assert.equal(view.headerArrangementOf(applied as never), option.key, `${preset.key} → ${option.key}`);
      assert.ok((header(applied).props.left as Page).some((child) => child.props.id === "mine"), `${preset.key} → ${option.key}: extra block kept`);
      assert.equal(printedDetails(applied), 1, `${preset.key} → ${option.key}: number and dates once`);
    }
  }
  const custom = view.moveElement(page("modern") as never, "logo", "right");
  assert.equal(view.headerArrangementOf(custom as never), null);
  // Logo on top with the customer hidden: number and dates go to the header's right instead.
  const hidden = page("modern").map((item) => (item.type === "PartiesPart" ? { ...item, props: { ...item.props, hidden: true } } : item));
  assert.equal(zoneOf(view.applyHeaderArrangement(hidden as never, "logo-top") as Page, "DocumentDetails"), "HeaderPart.right");
});

test("customer: beside pictures, side swap, hiding hands number and dates to the header", () => {
  const expected: Record<string, string | null> = { modern: "fields", classic: "details", "two-boxes": "company", "logo-top": "details", "totals-in-table": "details", minimal: "fields", compact: "fields", complete: "fields" };
  for (const preset of parts.PAGE_PRESETS) {
    const parties = page(preset.key).find((item) => item.type === "PartiesPart")!;
    assert.equal(view.besideOf(parties as never), expected[preset.key], preset.key);
    for (const option of view.BESIDE_OPTIONS) {
      const applied = view.applyBeside(page(preset.key) as never, option.value) as Page;
      assert.equal(view.besideOf(applied.find((item) => item.type === "PartiesPart") as never), option.value, `${preset.key} → ${option.value}`);
      assert.equal(printedDetails(applied), 1, `${preset.key} → ${option.value}: number and dates once`);
      for (const side of ["right", "left"] as const) {
        const swapped = view.setCustomerSide(applied as never, side) as Page;
        const parties2 = swapped.find((item) => item.type === "PartiesPart")!;
        assert.equal(view.customerSideOf(parties2 as never), side);
        assert.equal(view.besideOf(parties2 as never), option.value, "what is beside stays beside");
      }
    }
  }
  // Two boxes: the company box takes the customer's heading look (underline reads as a bar).
  const company = view.applyBeside(page("modern") as never, "company") as Page;
  assert.equal(view.partBlock(company.find((item) => item.type === "PartiesPart") as never, "CompanyBox")!.props.headingStyle, "bar");
  // Hiding the customer while it holds the number and dates moves them to the header's right.
  for (const key of ["classic", "logo-top", "totals-in-table"]) {
    const content = page(key);
    const id = String(content.find((item) => item.type === "PartiesPart")!.props.id);
    const hidden = view.hidePart(content as never, id) as Page;
    assert.equal(zoneOf(hidden, "DocumentDetails"), "HeaderPart.right", key);
    assert.equal(hidden.find((item) => item.type === "PartiesPart")!.props.hidden, true);
    assert.equal(printedDetails(hidden), 1, `${key}: still once`);
  }
  // Hiding anything else just hides it.
  const modern = page("modern");
  const hiddenHeader = view.hidePart(modern as never, String(header(modern).props.id)) as Page;
  assert.equal(header(hiddenHeader).props.hidden, true);
  assert.equal(printedDetails(hiddenHeader), 0, "the header the user hid is respected");
  // Custom fields switched off and on again.
  const pid = String(modern.find((item) => item.type === "PartiesPart")!.props.id);
  const off = view.setBlockShown(modern as never, pid, "CustomFields", false) as Page;
  assert.equal(view.besideOf(off.find((item) => item.type === "PartiesPart") as never), "nothing");
  const noFields = modern.map((item) => (item.type === "PartiesPart" ? { ...item, props: { ...item.props, right: [] } } : item));
  assert.equal(zoneOf(view.setBlockShown(noFields as never, pid, "CustomFields", true) as Page, "CustomFields"), "PartiesPart.right", "added when missing");
});

test("footer: arrangements read back, hidden signatures keep their labels, the text is added where the arrangement puts it", () => {
  const expected: Record<string, string> = { modern: "signature-right", "two-boxes": "text-only", "totals-in-table": "two-signatures" };
  for (const [key, arrangement] of Object.entries(expected)) assert.equal(view.footerArrangementOf(page(key).find((item) => item.type === "FooterPart") as never), arrangement, key);
  for (const option of view.FOOTER_ARRANGEMENTS) {
    const applied = view.applyFooterArrangement(page("modern") as never, option.value) as Page;
    const footer = applied.find((item) => item.type === "FooterPart")!;
    assert.equal(view.footerArrangementOf(footer as never), option.value);
    assert.equal(view.partBlock(footer as never, "Signature:customer")!.props.label, "For customer (name and mobile)", "the customer's label is kept");
  }
  const modern = page("modern");
  const footerId = String(modern.find((item) => item.type === "FooterPart")!.props.id);
  const withText = view.setFooterText(view.applyFooterArrangement(modern as never, "two-signatures") as never, footerId, { text: "Thanks" }) as Page;
  assert.equal(zoneOf(withText, "Text"), "FooterPart.above");
  const again = view.setFooterText(withText as never, footerId, { text: "Thank you" }) as Page;
  assert.equal(view.partBlock(again.find((item) => item.type === "FooterPart") as never, "Text")!.props.text, "Thank you", "the existing text is edited");
});

test("number and dates print once through any sequence of Simple choices", () => {
  const steps: ((content: Page) => Page)[] = [
    ...view.HEADER_ARRANGEMENTS.map((option) => (content: Page) => view.applyHeaderArrangement(content as never, option.key) as Page),
    ...view.BESIDE_OPTIONS.map((option) => (content: Page) => view.applyBeside(content as never, option.value) as Page),
    ...(["left", "center", "right", "below", "parties"] as const).map((position) => (content: Page) => view.moveElement(content as never, "details", position) as Page),
    (content: Page) => view.setCustomerSide(content as never, "right") as Page,
  ];
  let seed = 7;
  const random = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  for (const preset of parts.PAGE_PRESETS) {
    let content = page(preset.key);
    for (let i = 0; i < 60; i++) {
      content = steps[Math.floor(random() * steps.length)](content);
      assert.equal(printedDetails(content), 1, `${preset.key}, step ${i}`);
    }
  }
});

test("Simple finds an element wherever Advanced put it: no second copy, Custom outside the zones, None hides every copy", () => {
  const printedOf = (content: Page, type: string) => parts.allBlocks(parts.expandPage({ content: content as never }).content, true).filter((item) => item.type === type).length;
  const modern = page("modern");
  // The title dragged out of the header into a row of columns; number and dates onto the page itself.
  const title = (header(modern).props.center as Page).find((child) => child.type === "DocumentTitle")!;
  const details = (header(modern).props.right as Page).find((child) => child.type === "DocumentDetails")!;
  const moved: Page = [
    { type: "Columns", props: { id: "row", columns: 2, column1: [title], column2: [] } },
    details,
    ...modern.map((item) => (item.type === "HeaderPart" ? { ...item, props: { ...item.props, center: [], right: [] } } : item)),
  ];
  assert.equal(printedOf(moved, "DocumentTitle"), 1);
  assert.equal(view.elementPosition(moved as never, "title"), null, "Custom: outside the zones");
  assert.equal(view.elementPosition(moved as never, "details"), null);
  assert.equal(view.headerArrangementOf(moved as never), null);
  for (const option of view.HEADER_ARRANGEMENTS) {
    const applied = view.applyHeaderArrangement(moved as never, option.key) as Page;
    assert.equal(printedOf(applied, "DocumentTitle"), option.positions.title === "none" ? 0 : 1, `${option.key}: title once`);
    assert.equal(printedOf(applied, "DocumentDetails"), 1, `${option.key}: number and dates once`);
    assert.equal(view.headerArrangementOf(applied as never), option.key);
  }
  for (const position of ["left", "center", "right", "below"] as const) {
    const placed = view.moveElement(moved as never, "title", position) as Page;
    assert.equal(printedOf(placed, "DocumentTitle"), 1, position);
    assert.equal(view.elementPosition(placed as never, "title"), position);
    assert.equal(zoneOf(placed, "DocumentTitle"), `HeaderPart.${position}`);
  }
  const beside = view.applyBeside(moved as never, "details") as Page;
  assert.equal(printedOf(beside, "DocumentDetails"), 1, "beside the customer: the one block moved");
  assert.equal(view.elementPosition(beside as never, "details"), "parties");
  // None hides it where it is (in the row).
  const none = view.moveElement(moved as never, "title", "none") as Page;
  assert.equal(printedOf(none, "DocumentTitle"), 0);
  assert.equal(view.elementPosition(none as never, "title"), "none");
  // Two copies in the header: None hides both; Position reads a copy that prints.
  const twice = modern.map((item) => (item.type === "HeaderPart" ? { ...item, props: { ...item.props, right: [...(item.props.right as Page), { ...title, props: { ...title.props, id: "title-2", hidden: false } }] } } : item));
  assert.equal(printedOf(twice, "DocumentTitle"), 2);
  assert.equal(printedOf(view.moveElement(twice as never, "title", "none") as Page, "DocumentTitle"), 0);
  const firstHidden = twice.map((item) => (item.type === "HeaderPart" ? { ...item, props: { ...item.props, center: (item.props.center as Page).map((child) => ({ ...child, props: { ...child.props, hidden: true } })) } } : item));
  assert.equal(view.elementPosition(firstHidden as never, "title"), "right");
  // A hidden header keeps its positions (they describe the part).
  const hiddenHeader = modern.map((item) => (item.type === "HeaderPart" ? { ...item, props: { ...item.props, hidden: true } } : item));
  assert.equal(view.elementPosition(hiddenHeader as never, "logo"), "left");
});

test("beside the customer moves only number and dates that print: a hidden copy stays hidden, so they never print twice", () => {
  const printedOf = (content: Page) => parts.allBlocks(parts.expandPage({ content: content as never }).content, true).filter((item) => item.type === "DocumentDetails").length;
  // Advanced added a second number-and-dates block in the customer's right zone; then Position None, then Position Right.
  let content = page("modern").map((item) =>
    item.type === "PartiesPart" ? { ...item, props: { ...item.props, right: [{ type: "DocumentDetails", props: { id: "second-details", align: "auto" } }, ...(item.props.right as Page)] } } : item,
  );
  assert.equal(printedOf(content), 2);
  content = view.moveElement(content as never, "details", "none") as Page;
  assert.equal(printedOf(content), 0);
  content = view.moveElement(content as never, "details", "right") as Page;
  assert.equal(printedOf(content), 1);
  const hiddenCopy = () => content.find((item) => item.type === "PartiesPart")!;
  assert.equal((hiddenCopy().props.right as Page).find((child) => child.props.id === "second-details")?.props.hidden, true, "the copy in the customer part is still hidden");
  for (const option of view.BESIDE_OPTIONS) {
    const applied = view.applyBeside(content as never, option.value) as Page;
    assert.equal(printedOf(applied), 1, `${option.value}: once`);
    assert.equal(view.besideOf(applied.find((item) => item.type === "PartiesPart") as never), option.value);
    if (option.value === "details") assert.equal(view.elementPosition(applied as never, "details"), "parties");
  }
  // Hiding the customer part hands over the copy that prints, not the hidden one.
  const beside = view.applyBeside(content as never, "details") as Page;
  const hidden = view.hidePart(beside as never, String(beside.find((item) => item.type === "PartiesPart")!.props.id)) as Page;
  assert.equal(printedOf(hidden), 1);
});

test("hiding the customer part in Advanced hands its number and dates to the header, as Simple does", async () => {
  const printedOf = (content: Page) => parts.allBlocks(parts.expandPage({ content: content as never }).content, true).filter((item) => item.type === "DocumentDetails").length;
  for (const key of ["classic", "logo-top", "totals-in-table"]) {
    const before = page(key);
    assert.equal(zoneOf(before, "DocumentDetails"), "PartiesPart.right", key);
    // What Puck sends after "On the page: Hide" on the customer part.
    const after = before.map((item) => (item.type === "PartiesPart" ? { ...item, props: { ...item.props, hidden: true } } : item));
    assert.equal(printedOf(after), 0, `${key}: without the hand-over nothing would print`);
    const handed = view.handOverHiddenParts(before as never, after as never) as Page;
    assert.equal(printedOf(handed), 1, `${key}: once`);
    assert.equal(zoneOf(handed, "DocumentDetails"), "HeaderPart.right");
    // Nothing hidden just now: the very same page.
    assert.equal(view.handOverHiddenParts(after as never, after as never), after);
    assert.equal(view.handOverHiddenParts(before as never, before as never), before);
  }
  // The "On the page" choice: anything not hidden reads as Show, and Show stores no flag.
  const { onPageShown, onPageStored } = view;
  assert.deepEqual([undefined, false, null, "true", true].map(onPageShown), [false, false, false, false, true]);
  assert.deepEqual([false, true, undefined].map(onPageStored), [undefined, true, undefined]);
});
