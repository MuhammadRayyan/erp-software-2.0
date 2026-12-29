import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { deflateSync } from "node:zlib";
import { test } from "node:test";

// Row height, filling the page and the space between parts (template
// settings rowPadding / pageFill, props spaceAbove / sectionGap / Spacer
// height, and a document's own choice of them): what the page HTML gains,
// that absent values print exactly as before, that the fill is taken out
// again exactly, and in real Chromium that a short document fills its one
// page while a longer one prints exactly as it does without, and that a gap
// is exactly its size and is cut at a page break.

Object.assign(process.env, {
  ERP_DATA_DIR: mkdtempSync(path.join(tmpdir(), "modern-erp-pdf-page-fill-")),
  BETTER_AUTH_SECRET: "pdf-page-fill-test-secret",
  NODE_ENV: "test",
});

const parts = await import("../../src/modules/document-templates/layout/parts");
const { renderLayoutDocument, parseLayout, layoutCss } = await import("../../src/modules/document-templates/layout/layout-html");
const { hasPageFill, withoutPageFill } = await import("../../src/modules/document-templates/layout/page-frame");
const { resolveDocumentVariant } = await import("../../src/modules/document-templates/document-variant");
const { defaultSettings, templateSettingsSchema, withLegacyRowHeight } = await import("../../src/modules/document-templates/template-settings");
const { getSampleData } = await import("../../src/modules/document-templates/sample-data");
const F = await import("../../src/modules/document-templates/print-fields");
const O = await import("../../src/modules/document-templates/field-overrides");
const spacing = await import("../../src/modules/document-templates/layout/spacing");

type Settings = import("../../src/modules/document-templates/template-settings").TemplateSettings;
type Data = import("../../src/modules/document-templates/types").DocumentTemplateData;
type Item = { type: string; props: Record<string, unknown> };

const profile = { tradingName: "Fill Trading", legalName: "Fill Trading LLC", taxId: "100123456700003", addressLine1: "Office 4", city: "Dubai", country: "UAE" } as never;
const sample = { ...getSampleData("sales-invoice", "Fill", profile, "AED"), contentSections: undefined };
/** A short invoice (no terms) with `n` lines. */
const invoice = (n: number): Data => ({
  ...sample,
  termsSections: undefined,
  terms: undefined,
  lines: Array.from({ length: n }, (_, i) => ({ ...sample.lines[1], description: `Line ${i + 1}` })),
});
const template = (extra: Partial<Settings> = {}, preset = "modern"): Settings =>
  parts.normalizeTemplateSettings({ ...defaultSettings, templateType: "layout", layout: parts.presetPage(preset), ...extra } as Settings);
const withContent = (content: unknown[], extra: Partial<Settings> = {}): Settings =>
  ({ ...defaultSettings, templateType: "layout", fieldsVersion: F.PRINT_FIELDS_VERSION, layout: { root: { props: { model: parts.PAGE_MODEL } }, content }, ...extra }) as Settings;
const html = (settings: Settings, data: Data = invoice(1), pagePadding = false) =>
  renderLayoutDocument(parts.expandPage(parseLayout(settings.layout)), { data, variant: resolveDocumentVariant("sales-invoice", settings, data), settings }, pagePadding ? { pagePadding: true } : {});

// A solid PNG of any size (header and footer images).
const crcTable = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
const crc = (buf: Buffer) => { let c = 0xffffffff; for (const b of buf) c = crcTable[(c ^ b) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
const chunk = (type: string, data: Buffer) => { const len = Buffer.alloc(4); len.writeUInt32BE(data.length); const body = Buffer.concat([Buffer.from(type), data]); const sum = Buffer.alloc(4); sum.writeUInt32BE(crc(body)); return Buffer.concat([len, body, sum]); };
const png = (w: number, h: number) => {
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 2;
  const row = Buffer.concat([Buffer.from([0]), Buffer.alloc(w * 3, 200)]);
  return `data:image/png;base64,${Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk("IHDR", ihdr), chunk("IDAT", deflateSync(Buffer.concat(Array.from({ length: h }, () => row)))), chunk("IEND", Buffer.alloc(0))]).toString("base64")}`;
};
/** 595.28 pt wide, 59.53 pt tall. */
const BAND = png(400, 40);

// ---------------------------------------------------------------- the page HTML

test("unset, 5 and Off print exactly as before; each option changes the page", () => {
  for (const preset of parts.PAGE_PRESETS.map((entry) => entry.key)) {
    const before = html(template({}, preset));
    assert.equal(html(template({ rowPadding: 5, pageFill: "none" }, preset)), before, `${preset}: 5 / none`);
    assert.ok(!hasPageFill(before) && !before.includes("l-fill"), preset);
    for (const pageFill of ["lines", "footer"] as const) {
      for (const pagePadding of [false, true]) {
        const filled = html(template({ pageFill }, preset), invoice(1), pagePadding);
        assert.ok(hasPageFill(filled), `${preset} / ${pageFill}: fills`);
        // Taken out again, the page is exactly what prints without it (what a page longer than one prints).
        assert.equal(withoutPageFill(filled), html(template({}, preset), invoice(1), pagePadding), `${preset} / ${pageFill} / ${pagePadding ? "paper" : "print"}: strips exactly`);
      }
    }
  }
  const css = (rowPadding?: unknown) => layoutCss({ ...defaultSettings, rowPadding } as Settings);
  assert.match(css(), /\.l-table td\{padding:5px 6px;vertical-align:top\}/);
  assert.equal(css(5), css());
  // What Compact and Roomy printed.
  assert.match(css(2), /\.l-table td\{padding:2px 6px;/);
  assert.match(css(9), /\.l-table td\{padding:9px 6px;/);
  assert.match(css(0), /\.l-table td\{padding:0px 6px;/);
  assert.match(css(24), /\.l-table td\{padding:24px 6px;/);
  // The header row keeps its own.
  for (const value of [0, 9, 24]) assert.match(css(value), /\.l-table th\{padding:5px 6px;/);
  // Unusable values: within range, or the default.
  assert.match(css(99), /\.l-table td\{padding:24px 6px;/);
  assert.match(css(-4), /\.l-table td\{padding:0px 6px;/);
  assert.match(css(8.6), /\.l-table td\{padding:9px 6px;/);
  for (const bad of ["9", null, Number.NaN, {}]) assert.equal(css(bad), css(), String(bad));
});

test("row alignment: the middle unless the template or the document says top or bottom", () => {
  const css = (rowAlign?: unknown) => layoutCss({ ...defaultSettings, rowAlign } as Settings);
  for (const value of ["top", "middle", "bottom"]) assert.match(css(value), new RegExp(`\\.l-items>tbody>tr>td\\{vertical-align:${value}\\}`));
  for (const bad of ["sideways", 3, null, "top;color:red"]) assert.equal(css(bad), css(), String(bad));
  assert.equal(css("middle"), css());
  const top = F.withPrintOption(template(), "rowAlign", "top");
  assert.equal(top.rowAlign, "top");
  assert.equal(Object.hasOwn(F.withPrintOption(top, "rowAlign", "middle"), "rowAlign"), false, "the default is stored as unset");
  assert.equal(O.applyOverrides(top, { v: 1, fields: {}, options: { rowAlign: "bottom" }, base: null }).rowAlign, "bottom", "a document's own choice");
  assert.deepEqual(O.prunePrintOptions({ rowAlign: "top" }, { settings: top }), {});
});

test("spare space in the line table: an empty row of the table's own columns, before the totals in the table", () => {
  const filled = html(template({ pageFill: "lines" }));
  assert.equal(filled.split('<tr class="l-fill">').length - 1, 1, "one filler row, in the first line table");
  assert.match(filled, /<l-fill-grow><div class="l-block"><table class="l-table[^"]*"><thead>.*?<\/thead><tbody>.*?<tr class="l-fill">(<td><\/td>)+<\/tr><\/tbody><\/table><\/div><\/l-fill-grow>/);
  // Totals inside the line table: the filler comes before them, so they sit at the bottom of the table.
  const content = parseLayout(template().layout).content as Item[];
  const totalsIn = withContent(content.map((item) => (item.type === "TotalsPart" ? { ...item, props: { ...item.props, placement: "in-table" } } : item)), { pageFill: "lines" });
  assert.match(html(totalsIn), /<tr class="l-fill">(<td><\/td>)+<\/tr><\/tbody><tfoot>/);
  // No lines at all: still a page that fills.
  assert.match(html(template({ pageFill: "lines" }), invoice(0)), /<tbody><tr class="l-fill">/);
});

test("spare space falls back above the footer when the line table sits in columns, and does nothing without a footer", () => {
  const lines = { type: "LineItems", props: { id: "l", borders: "grid" } };
  const footer = { type: "FooterRow", props: { id: "f", columns: 2, column2: [{ type: "Signature", props: { id: "s" } }] } };
  const nested = withContent([{ type: "Columns", props: { id: "c", columns: 1, column1: [lines] } }, { type: "Totals", props: { id: "t" } }, footer], { pageFill: "lines" });
  const filled = html(nested);
  assert.ok(!filled.includes('<tr class="l-fill">') && filled.includes("<l-fill-gap></l-fill-gap><l-fill-bottom><table class=\"l-columns\">"), "the gap goes before the footer row");
  // A plain line table on top: it stretches.
  assert.ok(html(withContent([lines, footer], { pageFill: "lines" })).includes('<tr class="l-fill">'));
  // The footer part hidden: nowhere to put it, so the page is as without.
  const modern = parseLayout(template().layout).content as Item[];
  const noFooter = modern.map((item) => (item.type === "FooterPart" ? { ...item, props: { ...item.props, hidden: true } } : item));
  assert.equal(html(withContent(noFooter, { pageFill: "footer" })), html(withContent(noFooter)));
  // Only blocks, the last one not a footer: nothing either.
  assert.equal(html(withContent([lines], { pageFill: "footer" })), html(withContent([lines])));
  // The footer part: the gap goes before everything it prints (its text above the signatures too).
  const both = template({ pageFill: "footer" }, "classic");
  const page = html(both);
  const gap = page.indexOf("<l-fill-gap>");
  assert.ok(gap > 0 && page.indexOf("Authorized Signatory") > gap);
});

test("stored and chosen values: unknown ones read as unset and never throw; a document's options apply over its template", () => {
  for (const bad of [25, -1, 2.5, "9", null]) {
    const parsed = templateSettingsSchema.parse({ ...defaultSettings, rowPadding: bad, pageFill: 3, rowAlign: bad });
    assert.deepEqual([parsed.rowPadding, parsed.pageFill, parsed.rowAlign], [undefined, undefined, undefined], String(bad));
  }
  assert.equal(templateSettingsSchema.parse({ ...defaultSettings, rowPadding: 9 }).rowPadding, 9);
  // Row height as it was first saved (Compact / Normal / Roomy) reads as its padding.
  assert.equal(templateSettingsSchema.parse(withLegacyRowHeight({ ...defaultSettings, rowHeight: "roomy" })).rowPadding, 9);
  assert.equal(templateSettingsSchema.parse(withLegacyRowHeight({ ...defaultSettings, rowHeight: "compact" })).rowPadding, 2);
  assert.equal(templateSettingsSchema.parse(withLegacyRowHeight({ ...defaultSettings, rowHeight: "normal" })).rowPadding, undefined);
  assert.equal(templateSettingsSchema.parse(withLegacyRowHeight({ ...defaultSettings, rowHeight: "giant" })).rowPadding, undefined);
  assert.equal(templateSettingsSchema.parse(withLegacyRowHeight({ ...defaultSettings, rowHeight: "roomy", rowPadding: 1 })).rowPadding, 1);
  assert.equal(withLegacyRowHeight("x"), "x");
  // Options alone survive reading and writing; fields alone are as before; junk is dropped.
  const base = { templateId: "t", templateStamp: "s", fieldsVersion: F.PRINT_FIELDS_VERSION };
  const json = O.serializeFieldOverrides({}, base, { pageFill: "lines" })!;
  assert.deepEqual(O.parseFieldOverrides(json), { v: 1, fields: {}, options: { pageFill: "lines" }, base });
  assert.equal(O.serializeFieldOverrides({}, base, {}), null);
  assert.equal(O.serializeFieldOverrides({}, base, {}, {}), null);
  assert.equal(JSON.parse(O.serializeFieldOverrides({ "party.trn": false }, base)!).options, undefined, "no options key when there are none");
  assert.equal(JSON.parse(O.serializeFieldOverrides({ "party.trn": false }, base)!).gaps, undefined, "no gaps key when there are none");
  assert.deepEqual(O.parseFieldOverrides(JSON.stringify({ v: 1, options: { rowPadding: 9, pageFill: "everywhere", margin: 4 } })), { v: 1, fields: {}, options: { rowPadding: 9 }, base: null });
  assert.deepEqual(O.parseFieldOverrides(JSON.stringify({ v: 1, options: { rowPadding: 40 } }))!.options, { rowPadding: 24 }, "kept within range");
  // Gaps alone survive reading and writing; junk is dropped.
  const gapJson = O.serializeFieldOverrides({}, base, {}, { a: 40, "b:between": 12 })!;
  assert.deepEqual(O.parseFieldOverrides(gapJson), { v: 1, fields: {}, gaps: { a: 40, "b:between": 12 }, base });
  assert.deepEqual(O.parseFieldOverrides(JSON.stringify({ v: 1, gaps: { a: "4", "b c": 3, d: 999, "e:between": 999, f: -2, g: Number.NaN } }))!.gaps, { d: 300, "e:between": 100, f: 0 });
  for (const bad of ['{"v":1,"options":{"rowPadding":"giant"}}', '{"v":1,"options":[]}', '{"v":1,"options":"roomy"}', '{"v":1,"fields":{},"options":null}', '{"v":1,"gaps":[4]}', '{"v":1,"gaps":{"x":"4"}}']) assert.equal(O.parseFieldOverrides(bad), null, bad);
  // Pruning: only values that differ from the template's.
  const roomy = template({ rowPadding: 9 });
  assert.deepEqual(O.prunePrintOptions({ rowPadding: 9, pageFill: "none" }, { settings: roomy }), {});
  assert.deepEqual(O.prunePrintOptions({ rowPadding: 5, pageFill: "footer", x: "y" }, { settings: roomy }), { rowPadding: 5, pageFill: "footer" });
  assert.deepEqual(O.prunePrintOptions({ rowPadding: 2 }, { settings: { ...roomy, templateType: "custom-html" } }), {});
  assert.deepEqual(O.prunePrintOptions(null, { settings: roomy }), {});
  // Applied over the template (unknown values ignored; custom HTML as it is).
  const applied = O.applyOverrides(roomy, { v: 1, fields: {}, options: { rowPadding: 5, pageFill: "lines" }, base: null });
  assert.deepEqual([applied.rowPadding, applied.pageFill], [undefined, "lines"]);
  assert.equal(O.applyOverrides(roomy, { v: 1, fields: {}, options: { rowPadding: "giant" } as never, base: null }).rowPadding, 9);
  const custom = { ...roomy, templateType: "custom-html" } as Settings;
  assert.equal(O.applyOverrides(custom, { v: 1, fields: {}, options: { pageFill: "lines" }, gaps: { a: 4 }, base: null }), custom);
  assert.doesNotThrow(() => F.applyPrintOptions(roomy, "nonsense"));
  // The template's own setting writes the default as unset.
  assert.equal(Object.hasOwn(F.withPrintOption(roomy, "rowPadding", 5), "rowPadding"), false);
  assert.equal(F.withPrintOption(roomy, "rowPadding", "huge"), roomy);
  assert.equal(F.withPrintOption(roomy, "rowPadding", 30).rowPadding, 24);
});

// ---------------------------------------------------------------- space between parts (HTML)

const itemsOf = (settings: Settings) => parseLayout(settings.layout).content as Item[];
/** A template with props set on its first top-level item of each type. */
const withProps = (settings: Settings, patch: Record<string, Record<string, unknown>>): Settings => ({
  ...settings,
  layout: { ...parseLayout(settings.layout), content: itemsOf(settings).map((item) => (patch[item.type] ? { ...item, props: { ...item.props, ...patch[item.type] } } : item)) },
} as Settings);
/** The style of the first .l-block (or row) whose HTML holds `marker`. */
const styleBefore = (page: string, marker: string) => {
  const at = page.indexOf(marker);
  assert.ok(at > 0, `${marker} prints`);
  const open = Math.max(page.lastIndexOf('<div class="l-block"', at), page.lastIndexOf('<table class="l-columns"', at));
  return /^<[^>]*?(?: style="([^"]*)")?>/.exec(page.slice(open))![1] ?? "";
};

test("space above: on the part's first block that prints, adding to the margin before it; nothing when absent", () => {
  const base = template();
  // Absent and 0: exactly as before (also covered by the golden pages).
  assert.equal(html(withProps(base, { TotalsPart: { spaceAbove: 0 }, NotesPart: { spaceAbove: undefined } })), html(base));
  const doc = { ...invoice(2), notes: "Deliver to gate 3." };
  const page = html(withProps(base, { TotalsPart: { spaceAbove: 40 }, NotesPart: { spaceAbove: 60 } }), doc);
  assert.equal(styleBefore(page, "Total before VAT"), "margin-top:calc(10px + 40pt)");
  assert.equal(styleBefore(page, "Deliver to gate 3."), "margin-top:calc(10px + 60pt)");
  assert.equal(page.split(' style="margin-top:').length - 1, 2, "once per part");
  // Under a row (the customer part prints as a row of columns, 4px under it).
  const subject = html(withProps(base, { SubjectPart: { spaceAbove: 12 } }), { ...doc, subject: "Fit-out" });
  assert.equal(styleBefore(subject, "Fit-out"), "margin-top:calc(4px + 12pt)");
  // A row itself carries it (the customer part).
  assert.match(html(withProps(base, { PartiesPart: { spaceAbove: 20 } }), doc), /<table class="l-columns" style="margin-top:calc\(\d+px \+ 20pt\)">/);
  // The first thing on the page: the gap alone.
  const first = html(withContent([{ type: "Text", props: { id: "t", text: "Hello", spaceAbove: 30 } }, { type: "Text", props: { id: "u", text: "World" } }]));
  assert.ok(first.includes('<div class="l-block" style="margin-top:30pt"><div style="text-align:start;">Hello'));
  // Unusable values: within range, or nothing.
  assert.ok(html(withContent([{ type: "Text", props: { id: "t", text: "Hi", spaceAbove: 1e6 } }])).includes("margin-top:300pt"));
  assert.ok(html(withContent([{ type: "Text", props: { id: "t", text: "Hi", spaceAbove: 7.6 } }])).includes("margin-top:8pt"));
  for (const bad of ["40", -10, null, Number.NaN, { pt: 4 }]) {
    assert.ok(!html(withContent([{ type: "Text", props: { id: "t", text: "Hi", spaceAbove: bad } }])).includes(' style="margin-top:'), String(bad));
  }
});

test("space above: a part that prints nothing drops it; an empty first block passes it on; the footer's marker never takes it", () => {
  const base = template();
  // Notes and the sections print nothing on this invoice (their placeholders are hidden in print): no gap anywhere for them.
  const noNotes = { ...invoice(1), notes: undefined, contentSections: [] };
  const plain = html(base, noNotes);
  assert.equal(html(withProps(base, { NotesPart: { spaceAbove: 80 }, SectionsPart: { spaceAbove: 50 } }), noNotes), plain);
  // On the editor canvas (not print) the placeholder shows, and takes it.
  const canvas = renderLayoutDocument(parts.expandPage(parseLayout(withProps(base, { NotesPart: { spaceAbove: 80 } }).layout)), { data: noNotes, variant: resolveDocumentVariant("sales-invoice", base, noNotes), settings: base }, { forPrint: false });
  assert.ok(canvas.includes('<div class="l-block" style="margin-top:calc(10px + 80pt)"><div class="l-empty">Notes'));
  // A hidden part: nothing.
  assert.equal(html(withProps(base, { NotesPart: { spaceAbove: 80, hidden: true } }), { ...invoice(1), notes: "N" }), html(withProps(base, { NotesPart: { hidden: true } }), { ...invoice(1), notes: "N" }));
  // A header whose first block prints nothing (a logo with no image, centre only): the next block takes the gap.
  const centred = withContent([
    { type: "Text", props: { id: "top", text: "Top" } },
    { type: "HeaderPart", props: { id: "h", spaceAbove: 25, left: [], center: [{ type: "Logo", props: { id: "logo" } }, { type: "DocumentTitle", props: { id: "title" } }], right: [], below: [] } },
  ]);
  const header = html(centred);
  assert.equal(styleBefore(header, 'class="l-title"'), "margin-top:calc(10px + 25pt)");
  assert.equal(header.split(' style="margin-top:').length - 1, 1);
  // The footer: on its first block that prints (its marker draws nothing).
  const footer = html(withProps(base, { FooterPart: { spaceAbove: 33 } }));
  const row = footer.indexOf('<table class="l-columns" style="margin-top:calc(10px + 33pt)">');
  assert.ok(row > 0 && footer.indexOf("Authorized Signatory") > row && footer.split(' style="margin-top:').length - 1 === 1, "on the footer's row of signatures");
});

test("space above inside columns, between sections, a Spacer's own height", () => {
  // A block inside a column (Advanced) carries its own gap; first in its cell it stands alone.
  const columns = html(withContent([{ type: "Columns", props: { id: "c", columns: 2, column1: [{ type: "Text", props: { id: "a", text: "Alpha" } }, { type: "Text", props: { id: "b", text: "Beta", spaceAbove: 14 } }], column2: [{ type: "Text", props: { id: "g", text: "Gamma", spaceAbove: 9 } }] } }]));
  assert.equal(styleBefore(columns, "Beta"), "margin-top:calc(10px + 14pt)");
  assert.equal(styleBefore(columns, "Gamma"), "margin-top:9pt");
  // Between sections: each section but the last; absent prints as before.
  const doc = {
    ...invoice(1),
    contentSections: [1, 2, 3].map((n) => ({ id: `s${n}`, title: `Part ${n}`, kind: "text", placement: "below", body: { type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: `Body ${n}` }] }] } })),
    termsSections: [1, 2].map((n) => ({ id: `t${n}`, title: `Term ${n}`, body: { type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: `Clause ${n}` }] }] } })),
  } as unknown as Data;
  const base = template();
  const below = itemsOf(base).find((item) => item.type === "SectionsPart" && item.props.placement === "below")!;
  const spaced = { ...base, layout: { ...parseLayout(base.layout), content: itemsOf(base).map((item) => (item === below ? { ...item, props: { ...item.props, sectionGap: 20 } } : item.type === "TermsPart" ? { ...item, props: { ...item.props, sectionGap: 0 } } : item)) } } as Settings;
  const page = html(spaced, doc);
  assert.equal((page.match(/<div class="l-section" style="margin-bottom:20pt" data-section="Part \d">/g) ?? []).length, 2);
  assert.ok(page.includes('<div class="l-section" data-section="Part 3">'), "the last keeps the block's own");
  assert.equal((page.match(/<div class="l-section" style="margin-bottom:0pt">/g) ?? []).length, 1, "terms: 0 between");
  assert.ok(!html(base, doc).includes('l-section" style'));
  // A Spacer: its own height in pt, else its size as before.
  const spacer = (props: Record<string, unknown>) => html(withContent([{ type: "Spacer", props: { id: "s", ...props } }]));
  assert.ok(spacer({ size: "large" }).includes('<div style="height:32px"></div>'));
  assert.ok(spacer({ size: "large", height: 50 }).includes('<div style="height:50pt"></div>'));
  assert.ok(spacer({ height: 30, line: true }).includes('<div style="height:15pt"></div><hr'));
  assert.ok(spacer({ size: "small", height: "40" }).includes('<div style="height:8px"></div>'), "not a number: its size");
  assert.ok(spacer({ height: 5000 }).includes('<div style="height:300pt"></div>'));
});

test("space above with the page fill: the fill taken out leaves exactly the page with its gaps", () => {
  for (const pageFill of ["lines", "footer"] as const) {
    for (const pagePadding of [false, true]) {
      const gaps = { TotalsPart: { spaceAbove: 40 }, FooterPart: { spaceAbove: 30 }, LinesPart: { spaceAbove: 12 } };
      const filled = html(withProps(template({ pageFill }), gaps), invoice(2), pagePadding);
      assert.ok(hasPageFill(filled));
      assert.equal(withoutPageFill(filled), html(withProps(template(), gaps), invoice(2), pagePadding), `${pageFill} / ${pagePadding}`);
      assert.equal(filled.split(' style="margin-top:').length - 1, 3);
    }
  }
});

test("the editors list the parts whose space can be set; with a document, only those that print on it", () => {
  const S = spacing;
  const base = template();
  const all = S.pageSections(base).map((entry) => entry.label);
  assert.equal(all[0], "Customer and details", "after the first (the header: its space is the top margin)");
  assert.ok(!all.includes("Bank details"), "hidden parts are not listed");
  const doc = { ...invoice(1), notes: undefined, contentSections: [], termsSections: [{ id: "t", title: "A", body: null }, { id: "u", title: "B", body: null }] } as unknown as Data;
  const ctx = { data: doc, variant: resolveDocumentVariant("sales-invoice", base, doc), settings: base };
  const printing = S.pageSections(base, ctx);
  assert.deepEqual(printing.map((entry) => entry.label), ["Customer and details", "Subject", "Line items", "Totals", "Terms and conditions", "Signature and footer"]);
  assert.ok(!S.pageSections(base, { ...ctx, data: { ...doc, subject: undefined } }).some((entry) => entry.label === "Subject"), "no subject on the document: not listed");
  assert.deepEqual(printing.filter((entry) => entry.between !== null).map((entry) => [entry.label, entry.between]), [["Terms and conditions", 8]]);
  // One terms section: nothing between.
  const one = { ...doc, termsSections: [{ id: "t", title: "A", body: null }] } as unknown as Data;
  assert.equal(S.pageSections(base, { ...ctx, data: one }).find((entry) => entry.label === "Terms and conditions")!.between, null);
  // A document's values over the template's.
  const totals = String(itemsOf(base).find((item) => item.type === "TotalsPart")!.props.id);
  const terms = String(itemsOf(base).find((item) => item.type === "TermsPart")!.props.id);
  const mine = S.applyGaps(base, { [totals]: 44, [S.betweenKey(terms)]: 16, nope: 3 });
  const listed = S.pageSections(mine, { ...ctx, settings: mine });
  assert.deepEqual([listed.find((entry) => entry.id === totals)!.spaceAbove, listed.find((entry) => entry.id === terms)!.between], [44, 16]);
  assert.deepEqual(S.applyGaps(base, { nope: 3 }), base, "nothing it knows: the same template");
  assert.equal(S.applyGaps({ ...base, templateType: "custom-html" } as Settings, { [totals]: 4 }).templateType, "custom-html");
});

// ---------------------------------------------------------------- real Chromium

const pdftotext = ["/usr/bin/pdftotext", "/usr/local/bin/pdftotext"].find((candidate) => existsSync(candidate));

test("Chromium: a short document fills its one page; one longer than a page prints exactly as without spare space", { skip: !pdftotext }, async () => {
  const { renderHtmlPage, pdfPageCount } = await import("../../src/modules/document-templates/html-templates/render");
  const { preloadHtmlPdfRenderer, closeHtmlPdfBrowser } = await import("../../src/modules/document-templates/html-templates/browser-pool");
  await preloadHtmlPdfRenderer();
  const dir = mkdtempSync(path.join(process.env.ERP_DATA_DIR!, "pdfs-"));
  let n = 0;
  /** The printed PDF's pages and the words with their boxes (pdftotext -bbox), in points from the top. */
  const print = async (settings: Settings, data: Data) => {
    const pdf = await renderHtmlPage(html(settings, data));
    const file = path.join(dir, `${++n}.pdf`);
    writeFileSync(file, pdf);
    const bbox = execFileSync(pdftotext!, ["-bbox", file, "-"]).toString();
    const words = [...bbox.matchAll(/<word xMin="([\d.]+)" yMin="([\d.]+)" xMax="([\d.]+)" yMax="([\d.]+)">([^<]*)<\/word>/g)].map((m) => ({ text: m[5], top: Number(m[2]), bottom: Number(m[4]) }));
    const pages = pdfPageCount(pdf);
    return { pages, words, layout: bbox.replace(/<meta[^>]*>|<title>[^<]*<\/title>/g, "") };
  };
  const bottomOf = (words: { text: string; bottom: number }[], text: string) => Math.max(...words.filter((word) => word.text === text).map((word) => word.bottom));
  const topOf = (words: { text: string; top: number }[], text: string) => Math.min(...words.filter((word) => word.text === text).map((word) => word.top));
  const A4 = 841.89;
  try {
    for (const pageFill of ["lines", "footer"] as const) {
      for (const lines of [1, 2]) {
        const plain = await print(template(), invoice(lines));
        const filled = await print(template({ pageFill }), invoice(lines));
        assert.deepEqual([plain.pages, filled.pages], [1, 1], `${pageFill} / ${lines}`);
        // The signature sits on the bottom margin (40 pt, less the blocks' own spacing under it): the footer at the page bottom, well below where it was.
        const signature = bottomOf(filled.words, "Signatory");
        assert.ok(signature > A4 - 40 - 20 && signature <= A4 - 40 + 1, `${pageFill} / ${lines}: footer at the bottom (${signature})`);
        assert.ok(bottomOf(plain.words, "Signatory") < signature - 120, `${pageFill} / ${lines}: it moved down (${bottomOf(plain.words, "Signatory")} → ${signature})`);
        // The lines stay where they were; in the line table the totals go down with the footer, above it they stay.
        assert.equal(topOf(filled.words, "Line"), topOf(plain.words, "Line"));
        const totals = topOf(filled.words, "before") - topOf(plain.words, "before");
        assert.ok(pageFill === "lines" ? totals > 120 : totals === 0, `${pageFill} / ${lines}: totals moved ${totals}`);
      }
    }

    // A page that only just fits: the most lines that fit with no top margin, then the largest top margin with which they still do.
    let most = 1;
    while ((await print(template({ marginTop: 0 }), invoice(most + 1))).pages === 1) most += 1;
    const doc = invoice(most);
    const pagesAt = async (marginTop: number, pageFill?: Settings["pageFill"]) => (await print(template({ marginTop, pageFill }), doc)).pages;
    assert.equal(await pagesAt(0), 1, `${most} lines fit with no top margin`);
    assert.equal(await pagesAt(300), 2, "and not with 300 pt");
    let fits = 0;
    let over = 300;
    while (over - fits > 1) {
      const middle = Math.floor((fits + over) / 2);
      if ((await pagesAt(middle)) === 1) fits = middle;
      else over = middle;
    }
    for (const pageFill of ["lines", "footer"] as const) {
      const exact = await print(template({ marginTop: fits, pageFill }), doc);
      assert.equal(exact.pages, 1, `${pageFill}: just fits, still one page (margin ${fits})`);
      const signature = bottomOf(exact.words, "Signatory");
      assert.ok(signature > A4 - 40 - 20 && signature <= A4 - 40 + 1, `${pageFill}: just fits, footer at the bottom (${signature})`);
      // One point more and it takes two pages: exactly as without spare space.
      const longer = await print(template({ marginTop: over, pageFill }), doc);
      const without = await print(template({ marginTop: over }), doc);
      assert.equal(longer.pages, 2);
      assert.equal(longer.layout, without.layout, `${pageFill}: a page longer than one prints as without`);
    }
    // 45 lines: as without.
    for (const pageFill of ["lines", "footer"] as const) {
      const long = await print(template({ pageFill }), invoice(45));
      const without = await print(template(), invoice(45));
      assert.ok(long.pages >= 2);
      assert.equal(long.layout, without.layout, `${pageFill}: 45 lines`);
    }

    // Letterheads: header and footer images on every page or first and last; text clear of them or running over.
    for (const imagesRepeat of ["every-page", "first-last"] as const) {
      for (const imagesSpace of ["reserve", "overlap"] as const) {
        for (const pageFill of ["lines", "footer"] as const) {
          const look = { letterheadMode: "images", headerImageUrl: BAND, footerImageUrl: BAND, imagesRepeat, imagesSpace, pageFill } as Partial<Settings>;
          const printed = await print(template(look), invoice(1));
          const label = `${imagesRepeat} / ${imagesSpace} / ${pageFill}`;
          assert.equal(printed.pages, 1, label);
          // Clear of the footer image (59.53 pt) and its margin, or down to the bottom margin when text runs over it.
          const floor = A4 - 40 - (imagesSpace === "reserve" ? 59.53 : 0);
          const signature = bottomOf(printed.words, "Signatory");
          assert.ok(signature > floor - 20 && signature <= floor + 1, `${label}: footer at ${signature}, floor ${floor}`);
        }
      }
    }
    // Page numbers: the page is the strip shorter, and it still says page 1 of 1.
    const numbered = await print(template({ showPageNumbers: true, pageFill: "footer" }), invoice(2));
    assert.equal(numbered.pages, 1);
    const signature = bottomOf(numbered.words, "Signatory");
    assert.ok(signature > A4 - 16 - 40 - 20 && signature <= A4 - 16 - 40 + 1, `page numbers: ${signature}`);
    assert.ok(numbered.words.some((word) => word.text === "Page") && numbered.words.filter((word) => word.text === "1").length >= 2);
  } finally {
    await closeHtmlPdfBrowser();
  }
});

test("Chromium: the number and dates of a document stay on one line, and a long number never makes the page wider", { skip: !pdftotext }, async () => {
  const { renderHtmlPage, pdfPageCount } = await import("../../src/modules/document-templates/html-templates/render");
  const { preloadHtmlPdfRenderer, closeHtmlPdfBrowser } = await import("../../src/modules/document-templates/html-templates/browser-pool");
  await preloadHtmlPdfRenderer();
  const file = path.join(mkdtempSync(path.join(process.env.ERP_DATA_DIR!, "pdfs-")), "details.pdf");
  /** The lines of the printed page as pdftotext lays them out, and the right edge of its last word (points). */
  const print = async (preset: string, number: string, extra: Partial<Settings> = {}) => {
    const data = { ...invoice(1), invoiceNumber: number, invoiceDate: "12 Dec 2026", dueDate: "11 Jan 2027", supplyDate: "10 Dec 2026", supplyEmirate: "Ras Al Khaimah", references: [{ label: "Supplier invoice no.", value: "SI-5521" }] } as Data;
    const pdf = await renderHtmlPage(html(template(extra, preset), data));
    writeFileSync(file, pdf);
    assert.equal(pdfPageCount(pdf), 1);
    const right = Math.max(...[...execFileSync(pdftotext!, ["-bbox", file, "-"]).toString().matchAll(/xMax="([\d.]+)"/g)].map((match) => Number(match[1])));
    return { text: execFileSync(pdftotext!, ["-layout", file, "-"]).toString().replaceAll("\u00a0", " "), right };
  };
  const A4_WIDTH = 595.28;
  try {
    // The tightest places: a third of the header, and beside the customer's box.
    for (const key of ["modern", "classic"]) {
      const kept = "PI-2026-DXB-000054";
      const { text } = await print(key, kept);
      for (const value of [kept, "12 Dec 2026", "11 Jan 2027", "10 Dec 2026", "SI-5521"]) assert.ok(text.includes(value), `${key}: ${value} is broken\n${text}`);
      // 25 characters: broken once, at a hyphen or where the column ends, and nothing leaves the page.
      for (const [number, pieces] of [["PI-2026-DXB-000000000054X", /PI-2026-DXB-/], ["ABCDEFGHIJKLMNOPQRSTUVWXY", /ABCDEFGHIJK/]] as const) {
        const { text, right } = await print(key, number, { fontSize: "large" });
        assert.match(text, pieces, key);
        assert.ok(right <= A4_WIDTH - 20, `${key}: ${number} reaches ${right}`);
      }
    }
  } finally {
    await closeHtmlPdfBrowser();
  }
});

test("Chromium: a gap moves what follows down by exactly its size, is cut at a page break, and fits with the page fill", { skip: !pdftotext }, async () => {
  const { renderHtmlPage, pdfPageCount } = await import("../../src/modules/document-templates/html-templates/render");
  const { preloadHtmlPdfRenderer, closeHtmlPdfBrowser } = await import("../../src/modules/document-templates/html-templates/browser-pool");
  await preloadHtmlPdfRenderer();
  const dir = mkdtempSync(path.join(process.env.ERP_DATA_DIR!, "gaps-"));
  let n = 0;
  /** The printed pages, each with its words (pdftotext -bbox, points from the page top). */
  const print = async (settings: Settings, data: Data) => {
    const pdf = await renderHtmlPage(html(settings, data));
    const file = path.join(dir, `${++n}.pdf`);
    writeFileSync(file, pdf);
    const bbox = execFileSync(pdftotext!, ["-bbox", file, "-"]).toString();
    const pages = bbox.split("<page ").slice(1).map((page) => [...page.matchAll(/<word xMin="[\d.]+" yMin="([\d.]+)" xMax="[\d.]+" yMax="([\d.]+)">([^<]*)<\/word>/g)].map((m) => ({ text: m[3], top: Number(m[1]), bottom: Number(m[2]) })));
    assert.equal(pages.length, pdfPageCount(pdf));
    return pages;
  };
  const top = (words: { text: string; top: number }[], text: string) => {
    const found = words.filter((word) => word.text === text);
    assert.ok(found.length, `${text} printed`);
    return Math.min(...found.map((word) => word.top));
  };
  const doc = { ...invoice(2), notes: "Deliver to gate 3." };
  try {
    const plain = await print(template(), doc);
    const spaced = await print(withProps(template(), { TotalsPart: { spaceAbove: 40 }, NotesPart: { spaceAbove: 60 } }), doc);
    assert.deepEqual([plain.length, spaced.length], [1, 1]);
    const near = (actual: number, expected: number, label: string) => assert.ok(Math.abs(actual - expected) < 0.6, `${label}: ${actual} (expected ${expected})`);
    near(top(spaced[0], "Line") - top(plain[0], "Line"), 0, "above the gaps nothing moves");
    near(top(spaced[0], "before") - top(plain[0], "before"), 40, "totals");
    near(top(spaced[0], "Deliver") - top(plain[0], "Deliver"), 100, "notes (both gaps)");
    // The totals, the amount in words and what explains them share a page, under the lines and in their table.
    for (const placement of ["box", "in-table"]) {
      let moved = 0;
      for (const lines of [16, 18, 20, 22, 24, 26]) {
        const pages = await print(withProps(template(), { TotalsPart: { placement } }), { ...invoice(lines), foreignDetail: "Rate: 1 USD" });
        const holding = ["before", "Only", "Rate:"].map((word) => pages.findIndex((words) => words.some((entry) => entry.text === word)));
        assert.ok(holding[0] >= 0 && holding.every((page) => page === holding[0]), `${placement}, ${lines} lines: pages ${holding}`);
        assert.ok(pages[0].some((entry) => entry.text === "Line"), `${placement}, ${lines} lines: the table starts on the first page`);
        if (holding[0] > 0) moved += 1;
      }
      assert.ok(moved > 0, "some of them reach the next page");
    }
    // Under a row of columns (the customer part) the same.
    const subject = await print(withProps(template(), { SubjectPart: { spaceAbove: 12 } }), { ...doc, subject: "Fit-out works" });
    const subjectPlain = await print(template(), { ...doc, subject: "Fit-out works" });
    near(top(subject[0], "Fit-out") - top(subjectPlain[0], "Fit-out"), 12, "subject under the customer row");
    // Row padding: each line row grows by twice the change (above and below its text).
    const rows = await print(template({ rowPadding: 14 }), doc);
    near(top(rows[0], "before") - top(plain[0], "before"), 2 * 2 * (14 - 5) * 0.75, "two rows at 14 px");

    // A gap that does not fit the page: what follows starts at the top of the next page, the gap cut there.
    const long = { ...invoice(5), notes: "Deliver to gate 3." };
    const longPlain = await print(template(), long);
    assert.equal(longPlain.length, 1);
    // 60 pt more than the room under where the notes start: they cannot start on page 1.
    const gap = Math.round(A4_HEIGHT - 40 - top(longPlain[0], "Notes")) + 60;
    const cut = await print(withProps(template(), { NotesPart: { spaceAbove: gap } }), long);
    assert.equal(cut.length, 2, "a gap always prints, onto a second page");
    assert.ok(!cut[0].some((word) => word.text === "Deliver"));
    const notesTop = top(cut[1], "Notes");
    assert.ok(notesTop < 40 + 20, `the notes start at the top of page 2 (${notesTop}), not 60 pt down`);
    // With the fill on as well: two pages, so it prints as without the fill.
    const cutFilled = await print(withProps(template({ pageFill: "footer" }), { NotesPart: { spaceAbove: gap } }), long);
    assert.deepEqual(cutFilled, cut);

    // A gap and the fill on one page: the footer at the bottom, the totals the gap lower than with the fill alone.
    for (const pageFill of ["footer", "lines"] as const) {
      const filled = await print(template({ pageFill }), doc);
      const both = await print(withProps(template({ pageFill }), { TotalsPart: { spaceAbove: 40 } }), doc);
      assert.equal(both.length, 1);
      const signature = Math.max(...both[0].filter((word) => word.text === "Signatory").map((word) => word.bottom));
      assert.ok(signature > A4_HEIGHT - 40 - 20 && signature <= A4_HEIGHT - 40 + 1, `${pageFill}: footer at the bottom (${signature})`);
      if (pageFill === "footer") near(top(both[0], "before") - top(filled[0], "before"), 40, "footer fill: totals the gap lower");
    }
  } finally {
    await closeHtmlPdfBrowser();
  }
});

const A4_HEIGHT = 841.89;
