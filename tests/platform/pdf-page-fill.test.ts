import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { deflateSync } from "node:zlib";
import { test } from "node:test";

// Row height and spare space (template settings rowHeight / pageFill, and a
// document's own choice of them): what the page HTML gains, that it is taken
// out again exactly, and in real Chromium that a short document fills its one
// page while a longer one prints exactly as it does without.

Object.assign(process.env, {
  ERP_DATA_DIR: mkdtempSync(path.join(tmpdir(), "modern-erp-pdf-page-fill-")),
  BETTER_AUTH_SECRET: "pdf-page-fill-test-secret",
  NODE_ENV: "test",
});

const parts = await import("../../src/modules/document-templates/layout/parts");
const { renderLayoutDocument, parseLayout, layoutCss } = await import("../../src/modules/document-templates/layout/layout-html");
const { hasPageFill, withoutPageFill } = await import("../../src/modules/document-templates/layout/page-frame");
const { resolveDocumentVariant } = await import("../../src/modules/document-templates/document-variant");
const { defaultSettings, templateSettingsSchema } = await import("../../src/modules/document-templates/template-settings");
const { getSampleData } = await import("../../src/modules/document-templates/sample-data");
const F = await import("../../src/modules/document-templates/print-fields");
const O = await import("../../src/modules/document-templates/field-overrides");

type Settings = import("../../src/modules/document-templates/template-settings").TemplateSettings;
type Data = import("../../src/modules/document-templates/types").DocumentTemplateData;
type Item = { type: string; props: Record<string, unknown> };

const profile = { tradingName: "Fill Trading", legalName: "Fill Trading LLC", taxId: "100123456700003", addressLine1: "Office 4", city: "Dubai", country: "UAE" } as never;
const sample = getSampleData("sales-invoice", "Fill", profile, "AED");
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

test("unset, Normal and None print exactly as before; each option changes the page", () => {
  for (const preset of parts.PAGE_PRESETS.map((entry) => entry.key)) {
    const before = html(template({}, preset));
    assert.equal(html(template({ rowHeight: "normal", pageFill: "none" }, preset)), before, `${preset}: normal / none`);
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
  const css = (rowHeight?: Settings["rowHeight"]) => layoutCss({ ...defaultSettings, rowHeight });
  assert.match(css(), /\.l-table td\{padding:5px 6px;vertical-align:top\}/);
  assert.equal(css("normal"), css());
  assert.match(css("compact"), /\.l-table td\{padding:2px 6px;/);
  assert.match(css("roomy"), /\.l-table td\{padding:9px 6px;/);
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
  const parsed = templateSettingsSchema.parse({ ...defaultSettings, rowHeight: "giant", pageFill: 3 });
  assert.deepEqual([parsed.rowHeight, parsed.pageFill], [undefined, undefined]);
  assert.equal(templateSettingsSchema.parse({ ...defaultSettings, rowHeight: "roomy" }).rowHeight, "roomy");
  // Options alone survive reading and writing; fields alone are as before; junk is dropped.
  const base = { templateId: "t", templateStamp: "s", fieldsVersion: F.PRINT_FIELDS_VERSION };
  const json = O.serializeFieldOverrides({}, base, { pageFill: "lines" })!;
  assert.deepEqual(O.parseFieldOverrides(json), { v: 1, fields: {}, options: { pageFill: "lines" }, base });
  assert.equal(O.serializeFieldOverrides({}, base, {}), null);
  assert.equal(JSON.parse(O.serializeFieldOverrides({ "party.trn": false }, base)!).options, undefined, "no options key when there are none");
  assert.deepEqual(O.parseFieldOverrides(JSON.stringify({ v: 1, options: { rowHeight: "roomy", pageFill: "everywhere", margin: 4 } })), { v: 1, fields: {}, options: { rowHeight: "roomy" }, base: null });
  for (const bad of ['{"v":1,"options":{"rowHeight":"giant"}}', '{"v":1,"options":[]}', '{"v":1,"options":"roomy"}', '{"v":1,"fields":{},"options":null}']) assert.equal(O.parseFieldOverrides(bad), null, bad);
  // Pruning: only values that differ from the template's.
  const roomy = template({ rowHeight: "roomy" });
  assert.deepEqual(O.prunePrintOptions({ rowHeight: "roomy", pageFill: "none" }, { settings: roomy }), {});
  assert.deepEqual(O.prunePrintOptions({ rowHeight: "normal", pageFill: "footer", x: "y" }, { settings: roomy }), { rowHeight: "normal", pageFill: "footer" });
  assert.deepEqual(O.prunePrintOptions({ rowHeight: "compact" }, { settings: { ...roomy, templateType: "custom-html" } }), {});
  assert.deepEqual(O.prunePrintOptions(null, { settings: roomy }), {});
  // Applied over the template (unknown values ignored; custom HTML as it is).
  const applied = O.applyOverrides(roomy, { v: 1, fields: {}, options: { rowHeight: "normal", pageFill: "lines" }, base: null });
  assert.deepEqual([applied.rowHeight, applied.pageFill], [undefined, "lines"]);
  assert.equal(O.applyOverrides(roomy, { v: 1, fields: {}, options: { rowHeight: "giant" } as never, base: null }).rowHeight, "roomy");
  const custom = { ...roomy, templateType: "custom-html" } as Settings;
  assert.equal(O.applyOverrides(custom, { v: 1, fields: {}, options: { pageFill: "lines" }, base: null }), custom);
  assert.doesNotThrow(() => F.applyPrintOptions(roomy, "nonsense"));
  // The template's own setting writes the default as unset.
  assert.equal(Object.hasOwn(F.withPrintOption(roomy, "rowHeight", "normal"), "rowHeight"), false);
  assert.equal(F.withPrintOption(roomy, "rowHeight", "huge"), roomy);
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
        const totals = topOf(filled.words, "Subtotal") - topOf(plain.words, "Subtotal");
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
