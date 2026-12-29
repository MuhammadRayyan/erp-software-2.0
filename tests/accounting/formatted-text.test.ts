import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";

// Formatted text: headings, colours, numbering and tables in
// sections and terms, and lists and bold text in line descriptions. What is
// kept, what everything that reads plain text gets, that older table sections
// open as tables in the text without losing anything, and what prints.

Object.assign(process.env, {
  ERP_DATA_DIR: mkdtempSync(path.join(tmpdir(), "modern-erp-formatted-text-")),
  BETTER_AUTH_SECRET: "formatted-text-test-secret",
  NODE_ENV: "test",
});

const { seedDemoData } = await import("../../src/core/db/seed");
const { getBusinessDb } = await import("../../src/core/db/business");
const { businessMigrations, migrateBusinessDatabase } = await import("../../src/core/db/business-migrations");
const { createCustomer } = await import("../../src/modules/customers/customer-service");
const quotes = await import("../../src/modules/sales-quotes/quote-service");
const orders = await import("../../src/modules/sales-orders/sales-order-service");
const { pricedLinesToInput } = await import("../../src/modules/documents/engine/document-prefill");
const { buildDocumentTemplateData } = await import("../../src/modules/document-templates/document-data-extractor");
const { renderLayoutDocument, parseLayout } = await import("../../src/modules/document-templates/layout/layout-html");
const parts = await import("../../src/modules/document-templates/layout/parts");
const { resolveDocumentVariant } = await import("../../src/modules/document-templates/document-variant");
const { defaultSettings } = await import("../../src/modules/document-templates/template-settings");
const { createTermsSectionSetting } = await import("../../src/modules/document-sections/terms-settings-service");
const S = await import("../../src/modules/document-sections/sections");
const { resolveColumnWidths, tableTotalRow } = await import("../../src/modules/document-sections/table-layout");
const R = await import("../../src/modules/document-sections/rich-text");
type RichDoc = import("../../src/modules/document-sections/rich-text").RichDoc;

const seeded = await seedDemoData();
const businessId = seeded.business.id;
const userId = seeded.admin.id;
const { sqlite } = getBusinessDb(businessId, userId);
const customerId = createCustomer(businessId, userId, { name: "Formatted Customer", isActive: true });
const taxCodeId = sqlite.prepare("SELECT id FROM tax_codes WHERE rate_basis_points = 500 AND direction <> 'purchases' AND vat_category = 'standard' LIMIT 1").pluck().get() as string;

const text = (value: string, ...marks: unknown[]) => (marks.length ? { type: "text", text: value, marks } : { type: "text", text: value });
const p = (value: string, attrs?: unknown) => ({ type: "paragraph", ...(attrs ? { attrs } : {}), ...(value ? { content: [text(value)] } : {}) });
const list = (type: string, items: unknown[], attrs?: unknown) => ({ type, ...(attrs ? { attrs } : {}), content: items.map((item) => ({ type: "listItem", content: Array.isArray(item) ? item : [p(item as string)] })) });
const doc = (...content: unknown[]) => ({ type: "doc", content }) as RichDoc;
const cell = (value: string, attrs?: unknown, type = "tableCell") => ({ type, ...(attrs ? { attrs } : {}), content: [p(value)] });
const row = (...cells: unknown[]) => ({ type: "tableRow", content: cells });
const table = (rows: unknown[], attrs?: unknown) => ({ type: "table", ...(attrs ? { attrs } : {}), content: rows });

const valve = doc(
  { type: "paragraph", content: [text("Butterfly valve DN100", { type: "bold" })] },
  list("bulletList", ["Body: ductile iron", "Seat: EPDM"]),
);
const line = (description: string, descriptionRich?: unknown) => ({ itemId: "", description, descriptionRich, quantity: "2", unitPrice: "150", discountType: "none", discountValue: "0", taxCodeId, projectId: "", customFields: {} });
const saveQuote = (lines: unknown[], extra: Record<string, unknown> = {}, id?: string) =>
  quotes.saveSalesQuote(businessId, userId, { customerId, date: "2026-12-27", currencyCode: "AED", exchangeRateToBase: "1", exchangeRateDate: "2026-12-27", exchangeRateSource: "Base", lines, ...extra } as never, "issue", id);
const linesOf = (id: string) => quotes.getSalesQuote(businessId, userId, id)!.lines;
/** The page a quote prints, without its stylesheet. */
const printed = (id: string, settings: Record<string, unknown> = {}) => {
  const { data } = buildDocumentTemplateData(businessId, userId, "Formatted Text", "AED", "sales-quote", id);
  const look = parts.normalizeTemplateSettings({ ...defaultSettings, templateType: "layout", layout: parts.presetPage("modern"), ...settings } as never);
  return renderLayoutDocument(parts.expandPage(parseLayout(look.layout)), { data, variant: resolveDocumentVariant("sales-quote", look, data), settings: look }).replace(/<style>[\s\S]*?<\/style>/g, "");
};

test("only what the PDF can draw is kept: unknown nodes, attributes, colours and values are dropped", () => {
  const dirty = doc(
    { type: "heading", attrs: { level: 9, textAlign: "center", indent: 99, style: "color:red" }, content: [text("Scope")] },
    { type: "paragraph", attrs: { textAlign: "left", indent: 2 }, content: [
      text("a", { type: "accent", attrs: { color: "red" } }),
      text("b", { type: "accent", attrs: { color: "blue" } }),
      text("c", { type: "accent", attrs: { color: "url(javascript:alert(1))" } }),
      text("d", { type: "highlight", attrs: { color: "yellow" } }, { type: "strike" }, { type: "italic" }, { type: "link", attrs: { href: "https://x.test" } }),
    ] },
    { type: "image", attrs: { src: "https://x.test/a.png" } },
    list("orderedList", ["one"], { type: "a", start: 3 }),
    list("orderedList", ["one"], { type: "1", start: 1 }),
    table([row(cell("x", { colspan: 1, rowspan: 1, colwidth: ["1px;background:url(x)"], align: "middle", background: "#fff" }))], { numberRows: "yes", totalRow: true }),
  );
  assert.deepEqual(R.sanitizeRichDoc(dirty)!.content, [
    { type: "heading", attrs: { level: 2, textAlign: "center" }, content: [text("Scope")] },
    { type: "paragraph", attrs: { indent: 2 }, content: [
      text("a", { type: "accent" }),
      text("b", { type: "accent", attrs: { color: "blue" } }),
      text("c", { type: "accent" }),
      text("d", { type: "highlight" }, { type: "strike" }, { type: "italic" }),
    ] },
    list("orderedList", ["one"], { type: "a", start: 3 }),
    list("orderedList", ["one"]),
    table([row(cell("x"))], { totalRow: true }),
  ]);
  // Cleaning a clean value changes nothing: it is saved as it was opened.
  const clean = R.sanitizeRichDoc(dirty);
  assert.deepEqual(R.sanitizeRichDoc(JSON.stringify(clean)), clean);
  // A table inside a list or a cell is not a table.
  assert.deepEqual(R.sanitizeRichDoc(doc(table([row({ type: "tableCell", content: [p("in"), table([row(cell("deep"))])] })])))!.content, [table([row(cell("in"))])]);
  for (const damaged of [null, undefined, 7, "", "{", "[]", { type: "doc" }, { type: "doc", content: "x" }, doc({ type: "table" }), doc(null)]) assert.equal(R.sanitizeRichDoc(damaged), null, JSON.stringify(damaged));
});

test("an empty table is kept to fill in later but is not text; the line the editor keeps after a last table is not stored", () => {
  const empty = doc(table([row(cell("", undefined, "tableHeader")), row(cell(""))]), p(""), p(""));
  assert.deepEqual(R.sanitizeRichDoc(empty)!.content.length, 1);
  assert.equal(R.isRichDocEmpty(R.sanitizeRichDoc(empty)), true);
  assert.equal(R.sanitizeRichDoc(doc(p("a"), p("")))!.content.length, 2, "an empty line after text stays");
});

test("tables too large are refused with a message, never cut", () => {
  const wide = (columns: number, rows = 1) => doc(table(Array.from({ length: rows }, () => row(...Array.from({ length: columns }, () => cell("x"))))));
  assert.equal(R.richDocProblem(R.sanitizeRichDoc(wide(12, 200))), null);
  const refused = (body: unknown, message: RegExp) =>
    assert.throws(() => saveQuote([line("x")], { contentSections: [{ id: "s", kind: "text", title: "Big", body }] }), message);
  refused(wide(13), /up to 12 columns/);
  refused(wide(1, 201), /up to 200 rows/);
  refused(doc(p("y".repeat(400_001))), /too long/);
  assert.throws(() => saveQuote([line("x")], { termsSections: [{ id: "t", title: "Big", body: wide(13) }] }), /up to 12 columns/);
  // A default in Settings is refused at once, not on every document that carries it.
  assert.throws(() => createTermsSectionSetting(businessId, userId, { name: "Too wide", defaultBody: wide(13), defaultOn: ["quotes", "orders", "invoices"] }), /up to 12 columns/);
  // The largest older table (200 rows and its column names, long cells) still saves once it opens as text.
  const [largest] = S.tablesAsFormattedText([{
    id: "s", kind: "table", placement: "above", title: "Largest", numberRows: true, totalRow: false, showOnPdf: true,
    columns: Array.from({ length: 6 }, (_, index) => ({ id: `c${index}`, label: `Column ${index}`, width: null, align: "left" as const })),
    rows: Array.from({ length: 200 }, (_, index) => ({ id: `r${index}`, cells: Array.from({ length: 6 }, () => "z".repeat(120)) })),
  }]);
  assert.ok(saveQuote([line("x")], { contentSections: [largest] }));
});

test("lists as deep as the editor lets them go are kept, in a cell too", () => {
  const nested = (depth: number): unknown => list("bulletList", [[p(`L${depth}`), ...(depth < 10 ? [nested(depth + 1)] : [])]]);
  assert.match(R.richDocToPlainText(R.sanitizeRichDoc(doc(nested(1)))), /L10$/);
  assert.match(R.richDocToPlainText(R.sanitizeRichDoc(doc(table([row({ type: "tableCell", content: [nested(1)] })])))), /L10$/);
  assert.match(R.richDocToPlainText(R.sanitizeLineRichDoc(doc(nested(1)))), /L10$/);
});

test("numbering styles and merged cells read right in plain text and in the layout", () => {
  const marker = (type: string, index: number) => R.listMarker({ type: "orderedList", attrs: { type: type as never }, content: [] }, index);
  assert.deepEqual([marker("a", 0), marker("a", 25), marker("a", 26), marker("A", 27), marker("i", 3), marker("I", 8), marker("1", 11)], ["a.", "z.", "aa.", "AB.", "iv.", "IX.", "12."]);
  const merged = table([
    row(cell("Item", undefined, "tableHeader"), cell("Qty", { colspan: 2 }, "tableHeader")),
    row(cell("Pipes", { rowspan: 2 }), cell("Site A"), cell("10", { align: "right" })),
    row(cell("Site B"), cell("5.5", { align: "right" })),
  ], { numberRows: true, totalRow: true });
  const grid = R.richTablePrint(merged as never);
  assert.deepEqual(grid.rows.map((entry) => entry.cells), [["Pipes", "Site A", "10"], ["", "Site B", "5.5"]]);
  assert.deepEqual([grid.header, grid.aligns[2], grid.total?.cells], [["Item", "Qty", ""], "right", ["Total", "", "15.5"]]);
  // Every cell merged into one: the row below has none left, as the editor hands it over.
  const whole = { type: "table", content: [row(cell("All", { rowspan: 2, colspan: 2 })), { type: "tableRow" }] };
  assert.deepEqual(R.richTablePrint(whole as never).rows.map((entry) => entry.cells), [["All", ""], ["", ""]]);
  assert.equal((R.sanitizeRichDoc(doc(whole))!.content[0] as { content: unknown[] }).content.length, 2);
  assert.equal(R.richDocToPlainText(doc(p("Before"), merged)), "Before\n# | Item | Qty | \n1 | Pipes | Site A | 10\n2 |  | Site B | 5.5\n | Total |  | 15.5");
});

test("an older table section opens as a table in the text with nothing lost, and prints the same cells", () => {
  const boq = {
    id: "boq", kind: "table" as const, placement: "below" as const, title: "Cable BOQ", numberRows: true, totalRow: true, showOnPdf: false,
    columns: [{ id: "a", label: "Route", width: 55.5, align: "left" as const }, { id: "b", label: "Length (m)", width: null, align: "right" as const }, { id: "c", label: "", width: null, align: "center" as const }],
    rows: [{ id: "1", cells: ["Upper tray\nleft side", "1,015.50", "x"] }, { id: "2", cells: ["", "30", ""] }],
  };
  const [section] = S.tablesAsFormattedText([boq]);
  assert.ok(section.kind === "text" && section.body);
  assert.deepEqual([section.id, section.placement, section.title, section.showOnPdf], ["boq", "below", "Cable BOQ", false]);
  const print = R.richTablePrint(section.body!.content[0] as never);
  assert.deepEqual(print.rows.map((entry) => entry.cells), boq.rows.map((entry) => entry.cells));
  assert.deepEqual(print.widths, resolveColumnWidths(boq));
  assert.deepEqual(print.total!.cells[1], tableTotalRow(boq).cells[1]);
  assert.deepEqual(print.aligns, [undefined, "right", "center"]);
  // Already formatted sections are left alone; a table without column names gets no heading row.
  assert.deepEqual(S.tablesAsFormattedText([section]), [section]);
  const [plain] = S.tablesAsFormattedText([{ ...boq, columns: boq.columns.map((column) => ({ ...column, label: "" })) }]);
  assert.equal(R.richTablePrint((plain as { body: RichDoc }).body.content[0] as never).header, null);

  // Saved as it opened, the PDF shows the same text.
  const cellsOf = (html: string) => [...html.replace(/SQ-\d+/g, "SQ").matchAll(/<t[dh][^>]*>([\s\S]*?)<\/t[dh]>/g)].map((match) => match[1].replace(/<br>/g, " ").replace(/<[^>]*>/g, "").replace(/&nbsp;/g, "").trim());
  const before = saveQuote([line("x")], { contentSections: [{ ...boq, showOnPdf: true }] });
  const after = saveQuote([line("x")], { contentSections: S.tablesAsFormattedText([{ ...boq, showOnPdf: true }]) });
  assert.deepEqual(cellsOf(printed(after)), cellsOf(printed(before)));
});

test("a formatted description is stored beside its plain text, prints formatted, and survives saving, revising and duplicating", () => {
  const plain = "Butterfly valve DN100\n• Body: ductile iron\n• Seat: EPDM";
  const id = saveQuote([line(plain, valve), line("Delivery"), line("", null)]);
  const stored = linesOf(id);
  assert.deepEqual(stored.map((entry) => entry.description), [plain, "Delivery", ""]);
  assert.deepEqual(R.sanitizeLineRichDoc(stored[0].descriptionRich), R.sanitizeRichDoc(valve));
  assert.deepEqual(stored.slice(1).map((entry) => entry.descriptionRich), [null, null], "plain lines store nothing more");

  const html = printed(id);
  assert.match(html, /<strong>Butterfly valve DN100<\/strong>/);
  assert.match(html, /<span class="l-marker">•<\/span><div><p>Body: ductile iron<\/p>/);
  assert.ok(!html.includes("• Body"), "not the plain text as well");

  // Opened and saved again: the same.
  const again = pricedLinesToInput(stored, "AED", { customFields: true });
  saveQuote(again, {}, id);
  assert.deepEqual(linesOf(id).map((entry) => [entry.description, entry.descriptionRich]), stored.map((entry) => [entry.description, entry.descriptionRich]));
  const revision = quotes.createSalesQuoteRevision(businessId, userId, id);
  assert.equal(linesOf(revision)[0].descriptionRich, stored[0].descriptionRich);

  // On an order, for now, the text with its bullets.
  const orderId = orders.saveSalesOrder(businessId, userId, { customerId, date: "2026-12-27", currencyCode: "AED", exchangeRateToBase: "1", exchangeRateDate: "2026-12-27", exchangeRateSource: "Base", lines: again } as never, "draft");
  assert.equal(orders.getSalesOrder(businessId, userId, orderId)!.lines[0].description, plain);
});

test("formatting that no longer says what the description says is dropped, and never replaces it", () => {
  const cases: [string, string, unknown][] = [
    ["an item was picked", "Gate valve", valve],
    ["damaged", "Pump", "{"],
    ["no formatting at all", "Pump", doc(p("Pump"))],
    ["empty", "", doc(p(""))],
  ];
  for (const [why, description, rich] of cases) {
    const stored = linesOf(saveQuote([line(description, rich), line("Labour")]))[0];
    assert.deepEqual([stored.description, stored.descriptionRich], [description, null], why);
  }
  // Changed behind its back: the plain text prints.
  const id = saveQuote([line("Butterfly valve DN100\n• Body: ductile iron\n• Seat: EPDM", valve)]);
  sqlite.prepare("UPDATE sales_quote_lines SET description = 'Changed' WHERE quote_id = ?").run(id);
  const html = printed(id);
  assert.ok(html.includes("Changed") && !html.includes("Butterfly"));
});

test("a description takes lists, indents and marks; tables and headings become lines; the length limit is on the text", () => {
  const rich = R.sanitizeLineRichDoc(doc({ type: "heading", attrs: { level: 1, indent: 1 }, content: [text("Pump")] }, table([row(cell("a"), cell("b"))])))!;
  assert.deepEqual(rich.content, [{ type: "paragraph", attrs: { indent: 1 }, content: [text("Pump")] }, p("a b")]);
  const long = doc(list("bulletList", ["x".repeat(2_100)]));
  assert.throws(() => saveQuote([line(R.richDocToPlainText(long), long)]), /Keep the description under/);
  // Every line as typed, so what is selected stays selected when the formatting starts.
  assert.deepEqual(R.linesToRichDoc("a\r\n\n  b").content, [p("a"), p(""), p("  b")]);
});

test("printing: escaped text, repeated heading rows, blank rows left out, numbers in order, the template's colours", () => {
  const body = doc(
    { type: "heading", attrs: { level: 1 }, content: [text("<b>Scope</b>")] },
    { type: "paragraph", attrs: { textAlign: "right", indent: 2 }, content: [text("{n} & $&", { type: "highlight", attrs: { color: "green" } })] },
    table([row(cell("Part", undefined, "tableHeader"), cell("Qty", { align: "right" }, "tableHeader")), row(cell("{n}"), cell("4", { align: "right", background: "pink" })), row(cell(""), cell("")), row(cell("Bolt"), cell("6", { align: "right" }))], { numberRows: true, totalRow: true }),
  );
  const id = saveQuote([line("x")], { contentSections: [{ id: "s", kind: "text", title: "Works", body }], termsSections: [{ id: "t", title: "Payment", body: doc(table([row(cell("Advance"), cell("50%"))])) }] });
  const html = printed(id, { primaryColor: "#123456" });
  assert.match(html, /<p class="l-h1">&lt;b&gt;Scope&lt;\/b&gt;<\/p>/);
  assert.match(html, /<p style="text-align:right;margin-left:36px"><span style="background:#bbf7d0">\{n\} &amp; \$&amp;<\/span><\/p>/);
  assert.match(html, /<thead><tr><th style="background:#123456;color:#ffffff;text-align:center">#<\/th><th style="background:#123456/);
  assert.match(html, /<td style="text-align:center">1<\/td><td style="text-align:start"><p>\{n\}<\/p><\/td><td style="background:#fbcfe8;color:#111827;text-align:right"><p>4<\/p>/);
  assert.match(html, /<td style="text-align:center">2<\/td><td style="text-align:start"><p>Bolt<\/p>/, "the blank row neither prints nor counts");
  assert.match(html, /<tr class="l-grand"><td><\/td><td style="text-align:start">Total<\/td><td style="text-align:right">10<\/td>/);
  assert.match(html, /data-terms[\s\S]*<table class="l-table l-grid l-rich-table">[\s\S]*Advance/);
  // A heading merged with the cell under it stays in one part of the table, or its neighbours would slide under it.
  const merged = saveQuote([line("x")], { contentSections: [{ id: "s", kind: "text", title: "Merged", body: doc(table([row(cell("Item", { rowspan: 2 }, "tableHeader"), cell("Qty", undefined, "tableHeader")), row(cell("5"))])) }] });
  assert.match(printed(merged), /<\/colgroup><tbody><tr><th rowspan="2"[^>]*><p>Item<\/p><\/th><th[^>]*><p>Qty<\/p><\/th><\/tr><tr><td/);
  // A table nobody filled in prints nothing, and adds nothing to the text.
  const blank = table([row(cell("", undefined, "tableHeader")), row(cell(""))]);
  const waiting = saveQuote([line("x")], { termsSections: [{ id: "t", title: "Later", body: doc(p("See below"), blank) }] });
  assert.ok(!printed(waiting).includes("l-rich-table"));
  assert.equal(quotes.getSalesQuote(businessId, userId, waiting)!.quote.terms, "Later:\nSee below");
  // Everything that reads the terms as text gets the table's rows, numbered as printed.
  assert.equal(R.richDocToPlainText(R.sanitizeRichDoc(body)).split("\n").slice(2).join("\n"), "# | Part | Qty\n1 | {n} | 4\n2 | Bolt | 6\n | Total | 10");
  assert.equal(quotes.getSalesQuote(businessId, userId, id)!.quote.terms, "Payment:\nAdvance | 50%");
});

test("a text shown as a table is one frame: its title, each run of text and its tables, without blank lines", () => {
  const areas = table([row(cell("Area", undefined, "tableHeader"), cell("Work", undefined, "tableHeader")), row(cell("Roof"), cell("Pipes"))]);
  const show = (title: string, content: unknown[], extra: object = {}) => {
    const id = saveQuote([line("x")], { contentSections: [{ id: "s", kind: "text", title, body: content.length ? doc(...content) : null, showAsTable: true, ...extra }] });
    const html = printed(id);
const start = html.indexOf('data-section="');
    return html.slice(start, html.indexOf('class="l-block', start));
  };
  const rowsOf = (html: string) => Array.from(html.matchAll(/<tr[^>]*>(.*?)<\/tr>/g), (match) => match[1].replace(/<[^>]+>/g, " ").replace(/&nbsp;/g, "").replace(/\s+/g, " ").trim());

  // No table in it: the title row and one row of text, as it was, with its number.
  const plain = show("Scope", [p("Supply only")], { numberRows: true });
  assert.deepEqual(rowsOf(plain), ["Scope", "1 Supply only"]);
  assert.match(plain, /<div class="l-merged l-rich"><table class="l-table l-grid l-merged-title">/);
  // A table with text around it: the runs of text are rows of their own; blank lines beside the table and tables nobody filled in print nothing.
  const around = show("Scope", [p("Above"), p(""), areas, p(""), p("Below"), list("bulletList", ["a", "b"]), table([row(cell(""))]), p("")], { numberRows: true });
  assert.deepEqual(rowsOf(around), ["Scope", "Above", "Area Work", "Roof Pipes", "Below • a • b"]);
  assert.match(around, /<td><div class="l-rich"><p>Below<\/p><div class="l-list">/, "no number beside the text: the table has its own");
  // Only a table: nothing but its title above it. Without a title: no title row.
  assert.deepEqual(rowsOf(show("Areas", [areas])), ["Areas", "Area Work", "Roof Pipes"]);
  assert.deepEqual(rowsOf(show("", [p("Above"), areas])), ["Above", "Area Work", "Roof Pipes"]);
  assert.deepEqual(R.framedParts(null), []);
  assert.deepEqual(R.framedParts(doc(p(""), p(""))), []);
});

test("a business from before the update gets the column, its quotes unchanged", () => {
  const id = saveQuote([line("Before the update")]);
  sqlite.exec("ALTER TABLE sales_quote_lines DROP COLUMN description_rich");
  sqlite.exec("ALTER TABLE goods_receipt_lines DROP COLUMN description_rich");
  // The lock on a submitted e-invoice's lines, as it was before.
  const lock = () => sqlite.prepare("SELECT sql FROM sqlite_master WHERE name = 'sales_invoice_lines_einvoice_locked_update'").pluck().get() as string;
  const locked = lock();
  assert.match(locked, /BEFORE UPDATE OF description_rich, /, "a submitted e-invoice keeps the formatting it was sent with");
  sqlite.exec(`DROP TRIGGER sales_invoice_lines_einvoice_locked_update; ${locked.replace("description_rich, ", "")}`);
  assert.ok(!lock().includes("description_rich"));
  sqlite.prepare("DELETE FROM schema_migrations WHERE version >= 91").run();
  migrateBusinessDatabase(sqlite, `upgrade ${randomUUID()}`);
  assert.equal(sqlite.prepare("SELECT MAX(version) FROM schema_migrations").pluck().get(), businessMigrations.at(-1)!.version);
  assert.deepEqual(sqlite.prepare("SELECT description, description_rich FROM sales_quote_lines WHERE quote_id = ?").get(id), { description: "Before the update", description_rich: null });
  assert.equal(sqlite.prepare("SELECT COUNT(*) FROM pragma_table_info('goods_receipt_lines') WHERE name = 'description_rich'").pluck().get(), 1);
  assert.equal(lock(), locked);
});
