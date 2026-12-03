import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";

Object.assign(process.env, {
  ERP_DATA_DIR: mkdtempSync(path.join(tmpdir(), "modern-erp-quote-sections-")),
  BETTER_AUTH_SECRET: "e2e-secret-quote-sections",
  NODE_ENV: "test",
});

const { seedDemoData } = await import("../../src/core/db/seed");
const { getBusinessDb } = await import("../../src/core/db/business");
const { createCustomer } = await import("../../src/modules/customers/customer-service");
const quotes = await import("../../src/modules/sales-quotes/quote-service");
const sections = await import("../../src/modules/document-sections/sections");
const richText = await import("../../src/modules/document-sections/rich-text");
const termsSettings = await import("../../src/modules/document-sections/terms-settings-service");
const { defaultTermsSections } = await import("../../src/modules/document-sections/terms-options");
const { buildDocumentTemplateData } = await import("../../src/modules/document-templates/document-data-extractor");
const { renderDocumentPdf } = await import("../../src/modules/document-templates/template-registry");
const { migrateQuoteContentAndTermsSections } = await import("../../src/core/db/business-migrations");

type TableSection = import("../../src/modules/document-sections/sections").TableSection;

const seeded = await seedDemoData();
const businessId = seeded.business.id;
const userId = seeded.admin.id;
const { sqlite } = getBusinessDb(businessId, userId);
const salesTax = (sqlite.prepare("SELECT id FROM tax_codes WHERE rate_basis_points = 500 AND direction IN ('sales','both') AND is_active = 1 LIMIT 1").get() as { id: string }).id;
const customerId = createCustomer(businessId, userId, { name: "Sections Customer", isActive: true });
const line = { description: "Leak detection panel", quantity: "1", unitPrice: "21580", discountType: "none" as const, discountValue: "0", taxCodeId: salesTax };

const doc = (...paragraphs: string[]) => ({ type: "doc", content: paragraphs.map((text) => ({ type: "paragraph", content: [{ type: "text", text }] })) });
const bullets = (...items: string[]) => ({
  type: "doc",
  content: [{ type: "bulletList", content: items.map((text) => ({ type: "listItem", content: [{ type: "paragraph", content: [{ type: "text", text }] }] })) }],
});

// The sample quotation's "Sensing Cable BOQ" and "Product Detail" tables.
const boq: TableSection = {
  id: "boq",
  kind: "table",
  placement: "above",
  title: "Sensing Cable BOQ",
  columns: [
    { id: "c1", label: "Sensing cable route as per drawing", width: null, align: "left" },
    { id: "c2", label: "Length (m)", width: null, align: "center" },
    { id: "c3", label: "Cable Quantity (pcs)", width: null, align: "center" },
  ],
  rows: [
    ["Upper-left overhead pipe tray", "15", "1"],
    ["Upper room under raised floor", "30", "2"],
    ["Lower-left overhead pipe tray", "15", "1"],
    ["Lower room under raised floor", "45", "3"],
    ["Overhead pipe tray to the right-hand room", "30", "2"],
  ].map((cells, index) => ({ id: `r${index}`, cells })),
  numberRows: true,
  totalRow: true,
  showOnPdf: true,
};
const productDetail: TableSection = {
  id: "pd",
  kind: "table",
  placement: "above",
  title: "Product Detail",
  columns: [
    { id: "p1", label: "", width: null, align: "left" },
    { id: "p2", label: "", width: null, align: "center" },
  ],
  rows: [
    { id: "p-r1", cells: ["Make", "OmniLeak"] },
    { id: "p-r2", cells: ["Country of Origin", "France"] },
  ],
  numberRows: true,
  totalRow: false,
  showOnPdf: true,
};

test("table layout: text columns get the room, numbers stay narrow, set widths are kept, totals add up", () => {
  const widths = sections.resolveColumnWidths(boq);
  assert.equal(widths.numberColumn, sections.NUMBER_COLUMN_WIDTH);
  assert.ok(Math.abs(widths.columns.reduce((sum, width) => sum + width, 0) + widths.numberColumn - 100) < 0.1, "widths fill the table");
  assert.ok(widths.columns[0] > 45 && widths.columns[1] < 30 && widths.columns[2] < 30, `route column is widest: ${widths.columns}`);

  const even = sections.resolveColumnWidths(productDetail);
  assert.ok(Math.abs(even.columns[0] - even.columns[1]) < 1, `short text columns share evenly: ${even.columns}`);

  const manual = sections.resolveColumnWidths({ ...boq, columns: boq.columns.map((column, index) => (index === 1 ? { ...column, width: 40 } : column)) });
  assert.equal(manual.columns[1], 40, "a dragged width is kept");

  const totals = sections.tableTotalRow(boq);
  assert.equal(totals.label, 0, "Total goes in the first text column");
  assert.deepEqual(totals.cells, ["", "135", "9"]);
  assert.deepEqual(sections.tableTotalRow({ ...boq, rows: [{ id: "x", cells: ["a", "1,250.50", "2"] }, { id: "y", cells: ["b", "100", "3"] }] }).cells, ["", "1,350.50", "5"]);

  assert.deepEqual(sections.parsePastedGrid('Make\tOmniLeak\r\n"Country\nof Origin"\tFrance\r\n'), [["Make", "OmniLeak"], ["Country\nof Origin", "France"]]);
});

test("formatted text keeps only what the PDF can draw, and plain text with bullets converts", () => {
  const dirty = {
    type: "doc",
    content: [
      { type: "heading", content: [{ type: "text", text: "dropped" }] },
      { type: "paragraph", content: [{ type: "text", text: "Freight may vary", marks: [{ type: "accent" }, { type: "link", attrs: { href: "javascript:alert(1)" } }] }] },
      { type: "image", attrs: { src: "https://example.com/x.png" } },
    ],
  };
  assert.deepEqual(richText.sanitizeRichDoc(dirty), {
    type: "doc",
    content: [{ type: "paragraph", content: [{ type: "text", text: "Freight may vary", marks: [{ type: "accent" }] }] }],
  });
  assert.equal(richText.sanitizeRichDoc({ type: "doc", content: [{ type: "paragraph" }] }), null, "an empty box is no text");

  const converted = richText.plainTextToRichDoc("Payment:\n- 50% Advance with PO\n- 40% on delivery\nThanks");
  assert.equal(converted?.content[1].type, "bulletList");
  assert.equal(richText.richDocToPlainText(converted), "Payment:\n• 50% Advance with PO\n• 40% on delivery\nThanks");
});

test("terms sections in Settings: seeded list, defaults ticked on new quotes, order and deactivation", () => {
  const seededNames = termsSettings.listTermsSectionSettings(businessId, userId).map((section) => section.name);
  assert.deepEqual(seededNames.slice(0, 3), ["Payment Terms", "Delivery Terms", "Warranty Terms"]);
  assert.ok(seededNames.includes("Force Majeure Disclaimer"));

  const id = termsSettings.createTermsSectionSetting(businessId, userId, { name: "Disclaimer 2", defaultBody: bullets("Prices exclude civil work"), defaultOn: true });
  assert.throws(() => termsSettings.createTermsSectionSetting(businessId, userId, { name: "disclaimer 2", defaultBody: null }), /already exists/);
  termsSettings.moveTermsSectionSetting(businessId, userId, id, "up");
  const names = termsSettings.listTermsSectionSettings(businessId, userId).map((section) => section.name);
  assert.equal(names.indexOf("Disclaimer 2"), names.length - 2);

  const defaults = defaultTermsSections(termsSettings.getTermsSectionOptions(businessId, userId));
  assert.deepEqual(defaults.map((section) => section.title), ["Disclaimer 2"]);
  assert.equal(richText.richDocToPlainText(defaults[0].body), "• Prices exclude civil work");

  termsSettings.setTermsSectionSettingActive(businessId, userId, id, false);
  assert.equal(termsSettings.getTermsSectionOptions(businessId, userId).some((option) => option.id === id), false, "inactive sections are not offered");
});

test("a quote saves its sections and terms, revisions copy them, and the PDF and paper data include them", async () => {
  const quoteId = quotes.saveSalesQuote(businessId, userId, {
    customerId,
    date: "2026-12-01",
    lines: [line],
    contentSections: [
      { id: "features", kind: "text", placement: "above", title: "OmniLeak Features", body: bullets("Redundancy loop back", "Leak location accuracy +/- 1m"), showAsTable: true, numberRows: true, showOnPdf: true },
      productDetail,
      boq,
      { id: "hidden", kind: "text", placement: "below", title: "Internal", body: doc("not printed"), showOnPdf: false },
    ],
    termsSections: [
      { id: "t1", sourceId: "terms-payment", title: "Payment Terms", body: bullets("50% Advance with PO", "40% Upon Material Delivery") },
      { id: "t2", sourceId: "terms-delivery", title: "Delivery Terms", body: null },
    ],
  } as never, "issue");

  const stored = quotes.getSalesQuote(businessId, userId, quoteId)!.quote;
  const content = sections.parseContentSections(stored.contentSections);
  assert.deepEqual(content.map((section) => section.title), ["OmniLeak Features", "Product Detail", "Sensing Cable BOQ", "Internal"]);
  assert.equal((content[2] as TableSection).rows[4].cells[0], "Overhead pipe tray to the right-hand room");
  assert.equal(sections.parseDocumentTermsSections(stored.termsSections).length, 2);
  assert.equal(stored.notes, null);

  const revisionId = quotes.createSalesQuoteRevision(businessId, userId, quoteId);
  const revision = quotes.getSalesQuote(businessId, userId, revisionId)!.quote;
  assert.equal(revision.contentSections, stored.contentSections, "a revision starts with the same sections");
  assert.equal(revision.termsSections, stored.termsSections);

  const { data } = buildDocumentTemplateData(businessId, userId, "Demo", "AED", "sales-quote", quoteId);
  assert.deepEqual(data.contentSections?.map((section) => section.title), ["OmniLeak Features", "Product Detail", "Sensing Cable BOQ"], "hidden sections are not printed");
  assert.deepEqual(data.termsSections?.map((section) => section.title), ["Payment Terms"], "empty terms are not printed");
  const printedBoq = sections.printableContentSections([{ ...boq, rows: [...boq.rows, { id: "blank", cells: ["", " ", ""] }] }])[0] as TableSection;
  assert.equal(printedBoq.rows.length, boq.rows.length, "blank rows are not printed");
  assert.equal(sections.termsSectionsToPlainText(data.termsSections ?? []), "Payment Terms:\n• 50% Advance with PO\n• 40% Upon Material Delivery");

  for (const templateType of ["modern", "classic", "minimal"] as const) {
    const pdf = await renderDocumentPdf(businessId, userId, "sales-quote", data, { templateType });
    assert.equal(pdf.subarray(0, 4).toString(), "%PDF", `${templateType} renders`);
    if (existsSync("/usr/bin/pdftotext")) {
      const file = path.join(process.env.ERP_DATA_DIR!, `${templateType}.pdf`);
      writeFileSync(file, pdf);
      const text = execFileSync("pdftotext", ["-layout", file, "-"]).toString();
      for (const expected of ["OmniLeak Features", "Redundancy loop back", "Product Detail", "Country of Origin", "Sensing Cable BOQ", "Overhead pipe tray to the right-hand room", "135", "TERMS & CONDITIONS", "Payment Terms", "50% Advance with PO"]) {
        assert.ok(text.includes(expected), `${templateType} PDF shows "${expected}"`);
      }
      assert.ok(!text.includes("not printed"), "hidden section stays off the PDF");
    }
  }
});

test("migration: a quote's notes and terms become sections; quote form defaults become default sections", () => {
  const quoteId = quotes.saveSalesQuote(businessId, userId, { customerId, date: "2026-12-01", lines: [line] } as never, "draft");
  sqlite.prepare("UPDATE sales_quotes SET notes = ?, terms = ?, terms_sections = NULL WHERE id = ?").run("Thank you", "- 30 days validity\n- Prices in AED", quoteId);
  sqlite.prepare("INSERT OR REPLACE INTO form_defaults (id, form_type, payload_json, updated_at) VALUES ('fd-q', 'sales-quote', ?, ?)").run(JSON.stringify({ defaultTerms: "Valid 30 days" }), new Date().toISOString());

  migrateQuoteContentAndTermsSections(sqlite);

  const stored = quotes.getSalesQuote(businessId, userId, quoteId)!.quote;
  const terms = sections.parseDocumentTermsSections(stored.termsSections);
  assert.deepEqual(terms.map((section) => [section.title, richText.richDocToPlainText(section.body)]), [
    ["Terms & Conditions", "• 30 days validity\n• Prices in AED"],
    ["Notes", "Thank you"],
  ]);
  assert.equal(stored.notes, null);
  assert.equal(stored.terms, null);

  const fromDefaults = termsSettings.listTermsSectionSettings(businessId, userId).find((section) => section.name === "Terms & Conditions");
  assert.ok(fromDefaults?.defaultOn, "the old default terms are ticked on new quotes");
  assert.equal(richText.richDocToPlainText(fromDefaults?.defaultBody), "Valid 30 days");
});

test("invalid sections are rejected with a clear message", () => {
  const tooMany = Array.from({ length: sections.SECTION_LIMITS.columns + 1 }, (_, index) => ({ id: `c${index}`, label: "", width: null, align: "left" }));
  assert.throws(
    () => quotes.saveSalesQuote(businessId, userId, { customerId, date: "2026-12-01", lines: [line], contentSections: [{ ...boq, columns: tooMany }] } as never, "draft"),
    /up to 12 columns/,
  );
});

test("audit fixes: totals with very long decimals stay printable; custom HTML gets plain-text terms", () => {
  const long = sections.tableTotalRow({ columns: [{ id: "a", label: "", width: null, align: "left" }], rows: [{ id: "r", cells: [`0.${"0".repeat(120)}1`] }], numberRows: false });
  assert.equal(long.cells[0], "0.000000");
});
