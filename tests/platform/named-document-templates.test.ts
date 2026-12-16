import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import Database from "better-sqlite3";

Object.assign(process.env, {
  ERP_DATA_DIR: mkdtempSync(path.join(tmpdir(), "modern-erp-named-templates-")),
  BETTER_AUTH_SECRET: "named-templates-test-secret",
  NODE_ENV: "test",
});

const { seedDemoData } = await import("../../src/core/db/seed");
const { getBusinessDb } = await import("../../src/core/db/business");
const { migrateNamedDocumentTemplates } = await import("../../src/core/db/business-migrations");
const templates = await import("../../src/modules/document-templates/template-service");
const { getDocumentViewData } = await import("../../src/modules/document-templates/document-data-extractor");
const { generateDocumentPdf } = await import("../../src/modules/document-templates/pdf-service");
const { createCustomFieldDefinition } = await import("../../src/modules/custom-fields/custom-field-service");
const { saveSalesQuote } = await import("../../src/modules/sales-quotes/quote-service");

const seeded = await seedDemoData();
const businessId = seeded.business.id;
const adminId = seeded.admin.id;
const { sqlite } = getBusinessDb(businessId, adminId);
const today = new Date().toISOString().slice(0, 10);

function newQuote(extra: Record<string, unknown> = {}) {
  const customer = sqlite.prepare("SELECT id FROM customers WHERE is_active = 1 LIMIT 1").get() as { id: string };
  const tax = sqlite.prepare("SELECT id FROM tax_codes WHERE direction IN ('sales', 'both') AND is_active = 1 LIMIT 1").get() as { id: string };
  return saveSalesQuote(
    businessId,
    adminId,
    {
      customerId: customer.id,
      currencyCode: "AED",
      exchangeRateToBase: "1",
      exchangeRateDate: today,
      exchangeRateSource: "Base",
      date: today,
      lines: [{ description: "Site survey", quantity: "1", unitPrice: "1200.00", taxCodeId: tax.id }],
      ...extra,
    } as never,
    "draft",
  );
}

const choiceOf = (type: string, id: string) =>
  (sqlite.prepare("SELECT template_id FROM document_template_choices WHERE document_type = ? AND document_id = ?").get(type, id) as { template_id: string } | undefined)?.template_id ?? null;

test("v67 keeps each existing design as a template: the invoice design for all documents, a type's own design for that type", () => {
  const legacy = new Database(":memory:");
  legacy.exec(`
    CREATE TABLE document_templates (id TEXT PRIMARY KEY NOT NULL, document_type TEXT NOT NULL UNIQUE, name TEXT NOT NULL,
      updated_at TEXT NOT NULL, settings_json TEXT, custom_html TEXT);
    INSERT INTO document_templates VALUES ('a', 'sales-invoice', 'sales-invoice', '2026-11-01T00:00:00.000Z', '{"primaryColor":"#123456","customDocumentTitle":"TAX INVOICE"}', NULL);
    INSERT INTO document_templates VALUES ('b', 'sales-quote', 'sales-quote', '2026-11-02T00:00:00.000Z', '{"primaryColor":"#654321"}', NULL);
  `);
  migrateNamedDocumentTemplates(legacy);
  migrateNamedDocumentTemplates(legacy); // idempotent
  const rows = legacy.prepare("SELECT id, name, is_builtin, document_types, settings_json FROM document_templates ORDER BY id").all() as {
    id: string; name: string; is_builtin: number; document_types: string; settings_json: string | null;
  }[];
  assert.deepEqual(rows.map((r) => [r.id, r.name, r.is_builtin, r.document_types]), [
    ["a", "My design", 0, "[]"],
    ["b", "Sales quote design", 0, '["sales-quote"]'],
    ["standard", "Standard", 1, "[]"],
  ]);
  // The invoice's own title moves into its wording, so other documents keep their standard titles.
  const invoiceDesign = JSON.parse(rows[0].settings_json!);
  assert.equal(invoiceDesign.customDocumentTitle, undefined);
  assert.deepEqual(invoiceDesign.typeWording, { "sales-invoice": { customDocumentTitle: "TAX INVOICE" } });
  assert.deepEqual(legacy.prepare("SELECT document_type, template_id FROM document_template_defaults ORDER BY document_type").all(), [
    { document_type: "*", template_id: "a" },
    { document_type: "sales-quote", template_id: "b" },
  ]);
  assert.throws(() => legacy.prepare("DELETE FROM document_templates WHERE id = 'standard'").run(), /built-in template/);
  legacy.close();
});

test("shared templates: built-in Standard, clones, defaults per type, and documents keep the template they were created with", async () => {
  const listed = () => templates.listTemplates(businessId, adminId);
  assert.deepEqual(listed().map((t) => [t.name, t.isBuiltin, t.defaultFor]), [["Standard", true, ["*"]]]);
  assert.throws(() => templates.saveDocumentTemplateSettings(businessId, adminId, templates.BUILTIN_TEMPLATE_ID, {}), /built-in template cannot be changed/);
  assert.throws(() => templates.deleteDocumentTemplate(businessId, adminId, templates.BUILTIN_TEMPLATE_ID), /built-in template cannot be changed/);

  const plainQuote = newQuote();
  assert.equal(choiceOf("sales-quote", plainQuote), templates.BUILTIN_TEMPLATE_ID);

  const house = templates.createDocumentTemplate(businessId, adminId, { name: "House style" });
  templates.saveDocumentTemplateSettings(businessId, adminId, house, {
    primaryColor: "#0f766e",
    typeWording: { "sales-quote": { customDocumentTitle: "QUOTATION" } },
  });
  const invoiceOnly = templates.createDocumentTemplate(businessId, adminId, { name: "Tax invoice style", copyFromId: house, documentTypes: ["sales-invoice", "sales-credit-note"] });
  templates.saveDocumentTemplateSettings(businessId, adminId, invoiceOnly, { primaryColor: "#b91c1c" });
  templates.setTemplateDefault(businessId, adminId, "*", house);
  templates.setTemplateDefault(businessId, adminId, "sales-invoice", invoiceOnly);
  assert.throws(() => templates.setTemplateDefault(businessId, adminId, "*", invoiceOnly), /not used for all documents/);
  assert.throws(() => templates.setTemplateDefault(businessId, adminId, "sales-quote", invoiceOnly), /not used for sales quotes/);

  // Wording is per document type; the look is shared.
  assert.equal(templates.getTemplateSettings(businessId, adminId, "sales-quote").customDocumentTitle, "QUOTATION");
  assert.equal(templates.getTemplateSettings(businessId, adminId, "sales-order").customDocumentTitle, "");
  assert.equal(templates.getTemplateSettings(businessId, adminId, "sales-order").primaryColor, "#0f766e");
  assert.equal(templates.getTemplateSettings(businessId, adminId, "sales-invoice").primaryColor, "#b91c1c");

  // The quote made before the default changed still prints with Standard.
  assert.equal(getDocumentViewData(businessId, adminId, "Demo", "AED", "sales-quote", plainQuote).settings.primaryColor, "#356fd0");
  const houseQuote = newQuote();
  const view = getDocumentViewData(businessId, adminId, "Demo", "AED", "sales-quote", houseQuote);
  assert.equal(view.settings.primaryColor, "#0f766e");
  assert.equal(view.templatePicker.selectedId, house);
  // Offered on a quote: Standard and House style, not the invoice-only template.
  assert.deepEqual(view.templatePicker.templates.map((t) => t.name), ["Standard", "House style"]);
  const { pdf } = await generateDocumentPdf(businessId, adminId, "Demo", "AED", "sales-quote", houseQuote);
  assert.equal(Buffer.from(pdf).subarray(0, 5).toString(), "%PDF-");

  // Changing a document's template from its page, recorded in the activity log.
  templates.changeDocumentTemplate(businessId, adminId, "sales-quote", plainQuote, house);
  assert.equal(choiceOf("sales-quote", plainQuote), house);
  const logged = sqlite.prepare("SELECT summary FROM activity_logs WHERE entity_id = ?").all(plainQuote) as { summary: string }[];
  assert.ok(logged.some((row) => row.summary === 'PDF template changed to "House style"'));
  assert.throws(() => templates.changeDocumentTemplate(businessId, adminId, "sales-quote", plainQuote, invoiceOnly), /not available for this document/);

  // A sales order made from the quote keeps the quote's template.
  const { saveSalesOrder } = await import("../../src/modules/sales-orders/sales-order-service");
  const quoted = sqlite.prepare("SELECT customer_id FROM sales_quotes WHERE id = ?").get(houseQuote) as { customer_id: string };
  const tax = sqlite.prepare("SELECT id FROM tax_codes WHERE direction IN ('sales', 'both') AND is_active = 1 LIMIT 1").get() as { id: string };
  templates.setTemplateDefault(businessId, adminId, "sales-order", templates.BUILTIN_TEMPLATE_ID);
  const orderId = saveSalesOrder(businessId, adminId, {
    customerId: quoted.customer_id, salesQuoteId: houseQuote, currencyCode: "AED", exchangeRateToBase: "1", exchangeRateDate: today, exchangeRateSource: "Base", date: today,
    lines: [{ description: "Site survey", quantity: "1", unitPrice: "1200.00", taxCodeId: tax.id }],
  } as never, "draft");
  assert.equal(choiceOf("sales-order", orderId), house);
  // Without a source it takes the order default.
  const plainOrder = saveSalesOrder(businessId, adminId, {
    customerId: quoted.customer_id, currencyCode: "AED", exchangeRateToBase: "1", exchangeRateDate: today, exchangeRateSource: "Base", date: today,
    lines: [{ description: "Site survey", quantity: "1", unitPrice: "1200.00", taxCodeId: tax.id }],
  } as never, "draft");
  assert.equal(choiceOf("sales-order", plainOrder), templates.BUILTIN_TEMPLATE_ID);
  templates.setTemplateDefault(businessId, adminId, "sales-order", null);

  // A revision keeps the template of the quote it replaces.
  const { issueSalesQuote, createSalesQuoteRevision } = await import("../../src/modules/sales-quotes/quote-service");
  const revisedQuote = newQuote();
  templates.changeDocumentTemplate(businessId, adminId, "sales-quote", revisedQuote, house);
  templates.setTemplateDefault(businessId, adminId, "*", templates.BUILTIN_TEMPLATE_ID);
  issueSalesQuote(businessId, adminId, revisedQuote);
  const revisionId = createSalesQuoteRevision(businessId, adminId, revisedQuote);
  assert.equal(choiceOf("sales-quote", revisionId), house);
  templates.setTemplateDefault(businessId, adminId, "*", house);

  // Limiting a template to some documents sends other documents back to their default.
  templates.setTemplateDocumentTypes(businessId, adminId, house, ["sales-quote"]);
  assert.equal(choiceOf("sales-order", orderId), templates.BUILTIN_TEMPLATE_ID);
  assert.equal(templates.getTemplateDefaults(businessId, adminId)["*"], templates.BUILTIN_TEMPLATE_ID);
  templates.setTemplateDocumentTypes(businessId, adminId, house, []);

  // Deleting a template moves its documents to the default.
  const { documentsReset } = templates.deleteDocumentTemplate(businessId, adminId, house);
  assert.equal(documentsReset, 4);
  assert.equal(choiceOf("sales-quote", houseQuote), templates.BUILTIN_TEMPLATE_ID);
  templates.deleteDocumentTemplate(businessId, adminId, invoiceOnly);
  assert.deepEqual(listed().map((t) => t.name), ["Standard"]);
});

test("the per-type save keeps the old behaviour: invoice design shared, another type's own design for that type", () => {
  templates.saveTemplateSettings(businessId, adminId, "sales-invoice", { primaryColor: "#7c3aed", customDocumentTitle: "TAX INVOICE" });
  assert.equal(templates.getTemplateSettings(businessId, adminId, "sales-quote").primaryColor, "#7c3aed");
  assert.equal(templates.getTemplateSettings(businessId, adminId, "sales-quote").customDocumentTitle, "");
  assert.equal(templates.getTemplateSettings(businessId, adminId, "sales-invoice").customDocumentTitle, "TAX INVOICE");
  templates.saveTemplateSettings(businessId, adminId, "delivery-note", { primaryColor: "#991b1b" });
  assert.equal(templates.getTemplateSettings(businessId, adminId, "delivery-note").primaryColor, "#991b1b");
  assert.equal(templates.getTemplateSettings(businessId, adminId, "sales-order").primaryColor, "#7c3aed");
  assert.deepEqual(
    templates.listTemplates(businessId, adminId).map((t) => [t.name, t.documentTypes]),
    [["Standard", []], ["Delivery note design", ["delivery-note"]], ["My design", []]],
  );
  assert.throws(() => templates.createDocumentTemplate(businessId, adminId, { name: "   " }), /Enter a name/);
  assert.throws(() => templates.createDocumentTemplate(businessId, adminId, { name: "Pay", documentTypes: ["payslip"] }), /Unknown document type/);
  for (const t of templates.listTemplates(businessId, adminId)) if (!t.isBuiltin) templates.deleteDocumentTemplate(businessId, adminId, t.id);
});

test("header custom fields on quotes are saved and printed", () => {
  const visible = createCustomFieldDefinition(businessId, adminId, { entityType: "sales_quote", name: "Site", fieldType: "text", showOnPdf: true });
  const hidden = createCustomFieldDefinition(businessId, adminId, { entityType: "sales_quote", name: "Margin", fieldType: "text", showOnPdf: false });
  const quoteId = newQuote({ customFields: { [visible]: "Dubai Marina", [hidden]: "22%" } });
  const view = getDocumentViewData(businessId, adminId, "Demo", "AED", "sales-quote", quoteId);
  assert.deepEqual(view.data.customFields, [{ name: "Site", value: "Dubai Marina" }]);
  // A save without custom fields (e.g. from a conversion) leaves them alone.
  saveSalesQuote(businessId, adminId, {
    customerId: (sqlite.prepare("SELECT customer_id FROM sales_quotes WHERE id = ?").get(quoteId) as { customer_id: string }).customer_id,
    currencyCode: "AED", exchangeRateToBase: "1", exchangeRateDate: today, exchangeRateSource: "Base", date: today,
    lines: [{ description: "Site survey", quantity: "2", unitPrice: "1200.00", salesAccountId: (sqlite.prepare("SELECT id FROM accounts WHERE type = 'income' AND is_active = 1 LIMIT 1").get() as { id: string }).id, taxCodeId: (sqlite.prepare("SELECT id FROM tax_codes WHERE direction IN ('sales', 'both') AND is_active = 1 LIMIT 1").get() as { id: string }).id }],
  } as never, "draft", quoteId);
  assert.deepEqual(getDocumentViewData(businessId, adminId, "Demo", "AED", "sales-quote", quoteId).data.customFields, [{ name: "Site", value: "Dubai Marina" }]);
});

test("debit notes save and print header and line custom fields; edits replace line values", async () => {
  const { saveDebitNote } = await import("../../src/modules/debit-notes/debit-note-service");
  const header = createCustomFieldDefinition(businessId, adminId, { entityType: "debit_note", name: "Return ref", fieldType: "text", showOnPdf: true });
  const line = createCustomFieldDefinition(businessId, adminId, { entityType: "debit_note_line", name: "Batch", fieldType: "text", showOnPdf: true });
  const supplier = sqlite.prepare("SELECT id FROM suppliers WHERE is_active = 1 LIMIT 1").get() as { id: string };
  const expense = sqlite.prepare("SELECT id FROM accounts WHERE type = 'expense' AND is_active = 1 LIMIT 1").get() as { id: string };
  const tax = sqlite.prepare("SELECT id FROM tax_codes WHERE direction IN ('purchases', 'both') AND is_active = 1 LIMIT 1").get() as { id: string };
  const input = (batch: string) => ({
    supplierId: supplier.id, currencyCode: "AED", exchangeRateToBase: "1", exchangeRateDate: today, exchangeRateSource: "Base", date: today,
    customFields: { [header]: "RMA-77" },
    lines: [{ description: "Damaged boxes", quantity: "2", unitPrice: "50.00", expenseAccountId: expense.id, taxCodeId: tax.id, customFields: { [line]: batch } }],
  });
  const noteId = saveDebitNote(businessId, adminId, input("B-1") as never, "draft");
  let view = getDocumentViewData(businessId, adminId, "Demo", "AED", "debit-note", noteId);
  assert.deepEqual(view.data.customFields, [{ name: "Return ref", value: "RMA-77" }]);
  assert.deepEqual(view.data.lines[0].customFields?.map(({ name, value }) => ({ name, value })), [{ name: "Batch", value: "B-1" }]);
  saveDebitNote(businessId, adminId, input("B-2") as never, "draft", noteId);
  view = getDocumentViewData(businessId, adminId, "Demo", "AED", "debit-note", noteId);
  assert.deepEqual(view.data.lines[0].customFields?.map(({ name, value }) => ({ name, value })), [{ name: "Batch", value: "B-2" }]);
  const orphaned = sqlite.prepare(
    "SELECT COUNT(*) AS n FROM custom_field_values WHERE definition_id = ? AND entity_id NOT IN (SELECT id FROM debit_note_lines)",
  ).get(line) as { n: number };
  assert.equal(orphaned.n, 0);
});

test("people change only their own templates; administrators change any; defaults stay with administrators", async () => {
  const { getSystemDb } = await import("../../src/core/db/system");
  const system = getSystemDb().$client;
  const standardId = seeded.standard.id;
  const membership = system.prepare("SELECT modules_json FROM business_memberships WHERE business_id = ? AND user_id = ?").get(businessId, standardId) as { modules_json: string };
  // Without Settings access a person cannot make templates.
  const withoutSettings = JSON.parse(membership.modules_json || "{}");
  delete withoutSettings.settings;
  system.prepare("UPDATE business_memberships SET modules_json = ? WHERE business_id = ? AND user_id = ?").run(JSON.stringify(withoutSettings), businessId, standardId);
  assert.throws(() => templates.createDocumentTemplate(businessId, standardId, { name: "Nope" }), /PERMISSION_DENIED/);
  system.prepare("UPDATE business_memberships SET modules_json = ? WHERE business_id = ? AND user_id = ?").run(JSON.stringify({ ...withoutSettings, settings: ["view"] }), businessId, standardId);

  const own = templates.createDocumentTemplate(businessId, standardId, { name: "My quotes" });
  templates.renameDocumentTemplate(businessId, standardId, own, "My quote style");
  templates.saveDocumentTemplateSettings(businessId, standardId, own, { primaryColor: "#0f766e" });

  const adminTemplate = templates.createDocumentTemplate(businessId, adminId, { name: "Company style" });
  assert.throws(() => templates.saveDocumentTemplateSettings(businessId, standardId, adminTemplate, {}), /Only the person who created Company style/);
  assert.throws(() => templates.deleteDocumentTemplate(businessId, standardId, adminTemplate), /Only the person who created/);
  assert.throws(() => templates.renameDocumentTemplate(businessId, standardId, adminTemplate, "Mine now"), /Only the person who created/);
  // Others' templates can still be cloned.
  const copy = templates.createDocumentTemplate(businessId, standardId, { name: "Company style copy", copyFromId: adminTemplate });

  const asStandard = templates.listTemplates(businessId, standardId);
  assert.deepEqual(Object.fromEntries(asStandard.filter((t) => !t.isBuiltin).map((t) => [t.name, t.canChange])), {
    "Company style": false,
    "Company style copy": true,
    "My quote style": true,
  });
  assert.throws(() => templates.setTemplateDefault(businessId, standardId, "*", own), /PERMISSION_DENIED/);

  // An administrator can change anyone's template.
  templates.renameDocumentTemplate(businessId, adminId, own, "Reviewed style");
  for (const id of [own, adminTemplate, copy]) templates.deleteDocumentTemplate(businessId, adminId, id);
});

test("pages of plain blocks print the document through Chromium, with document text escaped", async () => {
  const { STARTING_LAYOUT, renderLayoutDocument } = await import("../../src/modules/document-templates/layout/layout-html");
  const layoutTemplate = templates.createDocumentTemplate(businessId, adminId, { name: "Blocks" });
  templates.saveDocumentTemplateSettings(businessId, adminId, layoutTemplate, { templateType: "layout", layout: STARTING_LAYOUT, primaryColor: "#0f766e" });
  const quoteId = newQuote({ subject: "Supply of <bollards> & fittings" });
  templates.changeDocumentTemplate(businessId, adminId, "sales-quote", quoteId, layoutTemplate);

  const view = getDocumentViewData(businessId, adminId, "Demo", "AED", "sales-quote", quoteId);
  assert.equal(view.settings.templateType, "layout");
  const html = renderLayoutDocument(STARTING_LAYOUT, { data: view.data, variant: view.variant, settings: view.settings });
  assert.match(html, /Supply of &lt;bollards&gt; &amp; fittings/);
  assert.ok(html.includes(view.data.customerName));
  assert.ok(html.includes(view.data.invoiceNumber));
  assert.doesNotMatch(html, /<script/i);

  // Image settings print only as a whole base64 data URL: anything after it is dropped, not injected.
  const pixel = "data:image/png;base64,iVBORw0KGgo=";
  const withImages = (logoUrl: string) => renderLayoutDocument(STARTING_LAYOUT, { data: view.data, variant: view.variant, settings: { ...view.settings, logoUrl, signatureImageUrl: logoUrl } });
  assert.ok(withImages(pixel).includes(`src="${pixel}"`));
  const hostile = withImages('data:image/png;base64,x" onerror="alert(1)');
  assert.doesNotMatch(hostile, /onerror/);
  // A stored block without props still prints.
  assert.doesNotThrow(() => renderLayoutDocument({ root: { props: {} }, content: [{ type: "Text" } as never, { type: "Columns" } as never] }, { data: view.data, variant: view.variant, settings: view.settings }));

  // Receipts and other types without blocks print with the standard layout under a Blocks "all documents" default.
  templates.setTemplateDefault(businessId, adminId, "*", layoutTemplate);
  assert.equal(templates.getTemplateSettings(businessId, adminId, "customer-receipt").templateType, "modern");
  assert.equal(templates.getTemplateSettings(businessId, adminId, "sales-quote").templateType, "layout");
  templates.setTemplateDefault(businessId, adminId, "*", templates.BUILTIN_TEMPLATE_ID);

  const { pdf } = await generateDocumentPdf(businessId, adminId, "Demo", "AED", "sales-quote", quoteId);
  assert.equal(Buffer.from(pdf).subarray(0, 5).toString(), "%PDF-");
  templates.deleteDocumentTemplate(businessId, adminId, layoutTemplate);
});

test("one page model: every preset prints what a UAE tax invoice needs, with no placeholders in print", async () => {
  const { PAGE_PRESETS, expandPage, presetPage } = await import("../../src/modules/document-templates/layout/parts");
  const { renderLayoutDocument } = await import("../../src/modules/document-templates/layout/layout-html");
  const invoice = sqlite.prepare("SELECT id FROM sales_invoices WHERE document_status = 'posted' LIMIT 1").get() as { id: string } | undefined;
  assert.ok(invoice, "the demo data has a posted sales invoice");
  const view = getDocumentViewData(businessId, adminId, "Demo", "AED", "sales-invoice", invoice.id);
  // What prints: the page without the editor's placeholders (hidden in print by .l-print .l-empty).
  const printed = (html: string) => html.split("<body")[1].replace(/<div class="l-empty"[^>]*>[^<]*<\/div>/g, "");
  for (const preset of PAGE_PRESETS) {
    const html = renderLayoutDocument(expandPage(presetPage(preset.key)), { data: view.data, variant: view.variant, settings: { ...view.settings, ...preset.look } });
    assert.match(html, /class="l-page l-print"/, `${preset.key}: printed as print`);
    assert.match(html, /\.l-print \.l-empty\{display:none\}/, `${preset.key}: placeholders hidden in print`);
    const page = printed(html);
    assert.doesNotMatch(page, /none on this document/, `${preset.key}: no placeholder text left`);
    // VAT Executive Regulation Art. 59(1): title, supplier and recipient, number, date, lines, VAT, total.
    for (const required of [view.variant.title, view.data.companyName, view.data.customerName, view.data.invoiceNumber, view.data.invoiceDate, view.data.total, view.data.tax]) {
      assert.ok(required && page.includes(required.replace(/&/g, "&amp;")), `${preset.key}: prints ${required}`);
    }
    if (view.data.sellerTrn) assert.ok(page.includes(view.data.sellerTrn), `${preset.key}: prints our TRN`);
    for (const line of view.data.lines) assert.ok(page.includes(line.unitPrice) && page.includes(line.amount), `${preset.key}: prints each line's price and amount`);
  }
});

test("one page model: hidden items do not print, totals can sit in the line table, parts can be reordered", async () => {
  const { expandPage, presetPage } = await import("../../src/modules/document-templates/layout/parts");
  const { renderLayoutDocument } = await import("../../src/modules/document-templates/layout/layout-html");
  const quoteId = newQuote({ subject: "Leak detection" });
  const view = getDocumentViewData(businessId, adminId, "Demo", "AED", "sales-quote", quoteId);
  const ctx = { data: view.data, variant: view.variant, settings: view.settings };
  const body = (layout: Parameters<typeof expandPage>[0]) => renderLayoutDocument(expandPage(layout), ctx).split("<body")[1];

  const page = presetPage("modern");
  assert.ok(body(page).includes("Leak detection"), "the subject prints");
  const hidden = { ...page, content: page.content.map((item) => (item.type === "SubjectPart" ? { ...item, props: { ...item.props, hidden: true } } : item)) };
  assert.ok(!body(hidden).includes("Leak detection"), "a hidden subject does not print");
  assert.ok(!body(page).includes("Bank details"), "bank details start hidden");

  // Totals inside the line items table (the "Totals in table" design), and nowhere else.
  const inTable = body(presetPage("totals-in-table"));
  assert.match(inTable, /<tfoot>.*?Total/s);
  assert.doesNotMatch(inTable, /class="l-totals"/);
  assert.doesNotMatch(body(page), /<tfoot>/);

  // Reordering: line items before the header.
  const reordered = { ...page, content: [page.content.find((item) => item.type === "LinesPart")!, ...page.content.filter((item) => item.type !== "LinesPart")] };
  const moved = body(reordered);
  assert.ok(moved.indexOf('class="l-table') < moved.indexOf('class="l-title'), "line items print before the header");
});

test("one page model: older templates become a page of parts", async () => {
  const { normalizeTemplateSettings, partProps } = await import("../../src/modules/document-templates/layout/parts");
  const { elementPosition, footerArrangementOf, partBlock } = await import("../../src/modules/document-templates/layout/parts-view");
  const { defaultSettings } = await import("../../src/modules/document-templates/template-settings");
  type Item = { type: string; props: Record<string, unknown> };
  const items = (settings: ReturnType<typeof normalizeTemplateSettings>) => (settings.layout as unknown as { content: Item[] }).content;
  const find = (list: Item[], type: string) => list.find((item) => item.type === type)!;

  // A Designer (beta) design: order, hidden parts and options carry over; notes follow the terms.
  const designer = normalizeTemplateSettings({
    ...defaultSettings,
    templateType: "designer",
    design: {
      order: ["lines", "header", "parties", "subject", "sectionsAbove", "totals", "sectionsBelow", "bank", "terms", "note", "footer"],
      hidden: ["subject", "note"],
      header: { arrangement: "logo-right", logoSize: "large", titleSize: "small", showCompanyDetails: false },
      totals: { placement: "in-table", showInWords: false },
      footer: { arrangement: "two-signatures", signatureLabel: "Manager" },
    },
  });
  assert.equal(designer.templateType, "layout");
  assert.equal(designer.design, null);
  const designed = items(designer);
  assert.deepEqual(designed.slice(0, 3).map((item) => item.type), ["LinesPart", "HeaderPart", "PartiesPart"]);
  assert.equal(find(designed, "SubjectPart").props.hidden, true);
  assert.equal(designed.find((item) => item.type === "Text")?.props.hidden, true, "the note is a hidden text block");
  assert.equal(designed[designed.findIndex((item) => item.type === "TermsPart") + 1].type, "NotesPart");
  assert.equal(find(designed, "BankPart").props.hidden, undefined, "bank shown when the design showed it");
  const header = find(designed, "HeaderPart") as never;
  const company = partBlock(header, "CompanyDetails")!.props;
  assert.deepEqual([elementPosition(designed as never, "logo"), partBlock(header, "Logo")!.props.size, partBlock(header, "DocumentTitle")!.props.size, company.showAddress, company.showTrn], ["right", "large", "small", false, false]);
  assert.equal(partProps("TotalsPart", find(designed, "TotalsPart").props).placement, "in-table");
  assert.deepEqual([footerArrangementOf(find(designed, "FooterPart") as never), partBlock(find(designed, "FooterPart") as never, "Signature")!.props.label], ["two-signatures", "Manager"]);

  // Standard designs: the matching preset, keeping what the switches turned off.
  for (const [templateType, preset] of [["modern", "modern"], ["classic", "classic"], ["minimal", "minimal"]] as const) {
    const standard = normalizeTemplateSettings({
      ...defaultSettings,
      templateType,
      logoPosition: "center",
      showCompanyTrn: false,
      showCustomerTrn: false,
      showTaxColumn: false,
      showDiscountColumn: false,
      showProjectColumn: true,
      showPaymentInstructions: false,
      showNotes: false,
      showPaymentTerms: false,
      showCustomFields: false,
      showSignatureBlock: false,
      footerText: "With thanks",
    });
    const list = items(standard);
    assert.equal(standard.templateType, "layout", templateType);
    const expected = (await import("../../src/modules/document-templates/layout/parts")).presetByKey(preset).content().map((item) => item.type);
    assert.deepEqual(list.map((item) => item.type), expected, `${templateType}: the ${preset} design`);
    assert.equal(elementPosition(list as never, "logo"), "center");
    assert.equal(partBlock(find(list, "HeaderPart") as never, "CompanyDetails")!.props.showTrn, false);
    assert.equal(partBlock(find(list, "PartiesPart") as never, "Party")!.props.showTrn, false);
    assert.equal(partBlock(find(list, "PartiesPart") as never, "CustomFields")!.props.hidden, true);
    const lines = partProps("LinesPart", find(list, "LinesPart").props);
    assert.deepEqual([lines.showTax, lines.showDiscount, lines.showProject], [false, false, true]);
    for (const type of ["BankPart", "NotesPart", "TermsPart"]) assert.equal(find(list, type).props.hidden, true, `${templateType}: ${type} hidden`);
    const footer = find(list, "FooterPart") as never;
    assert.deepEqual([footerArrangementOf(footer), partBlock(footer, "Text")!.props.text], ["text-only", "With thanks"]);
  }

  // A page-model template with no page yet starts from the default design; custom HTML is left alone.
  const empty = normalizeTemplateSettings({ ...defaultSettings, templateType: "layout", layout: null });
  assert.equal((empty.layout as unknown as { root: { props: { preset: string } } }).root.props.preset, "modern");
  assert.ok(items(empty).some((item) => item.type === "HeaderPart"));
  const html = { ...defaultSettings, templateType: "custom-html" as const, customHtml: "<p>x</p>" };
  assert.equal(normalizeTemplateSettings(html), html);
});

test("new templates start from the chosen design, or as custom HTML, and print", async () => {
  const { presetByKey } = await import("../../src/modules/document-templates/layout/parts");
  const quoteId = newQuote();
  for (const preset of ["classic", "compact", "custom-html", "no-such-design"]) {
    const id = templates.createDocumentTemplate(businessId, adminId, { name: `New ${preset}`, preset });
    const settings = templates.getDocumentTemplate(businessId, adminId, id)!.settings;
    if (preset === "custom-html") assert.equal(settings.templateType, "custom-html");
    else {
      const used = presetByKey(preset);
      assert.equal(settings.templateType, "layout", preset);
      if (preset !== "no-such-design") assert.equal((settings.layout as unknown as { root: { props: { preset: string } } }).root.props.preset, used.key);
      assert.equal(settings.primaryColor, used.look.primaryColor, `${preset}: the design's colour`);
    }
    templates.changeDocumentTemplate(businessId, adminId, "sales-quote", quoteId, id);
    const made = await generateDocumentPdf(businessId, adminId, "Demo", "AED", "sales-quote", quoteId);
    assert.equal(Buffer.from(made.pdf).subarray(0, 5).toString(), "%PDF-", preset);
    templates.deleteDocumentTemplate(businessId, adminId, id);
  }
});

// ---------------------------------------------------------------------------
// Review fixes 2026-12-15

type PageItem = { type: string; props: Record<string, unknown> };

test("totals print exactly once whatever is placed as plain blocks (Advanced) or hidden", async () => {
  const { expandItem, expandItemOnPage, expandPage, newItemId, pagePlan, partOnPage, presetPage } = await import("../../src/modules/document-templates/layout/parts");
  const { addChoices } = await import("../../src/modules/document-templates/layout/simple-canvas");
  const { renderBlockHtml, renderLayoutDocument } = await import("../../src/modules/document-templates/layout/layout-html");
  const quoteId = newQuote();
  const view = getDocumentViewData(businessId, adminId, "Demo", "AED", "sales-quote", quoteId);
  const ctx = { data: view.data, variant: view.variant, settings: view.settings };
  const body = (content: PageItem[]) => renderLayoutDocument(expandPage({ root: { props: {} }, content } as never), ctx).split("<body")[1];
  // The grand total row: once in the line table's foot or once in the totals box.
  const grandTotals = (html: string) => (html.match(/class="l-grand"/g) ?? []).length;
  const page = (key: string) => presetPage(key).content as PageItem[];
  // A part replaced by its plain blocks, as a user can build it in Advanced.
  const broken = (content: PageItem[], type: string) =>
    content.flatMap((item) => (item.type === type ? (expandItem(item as never, content as never).map((plain) => ({ ...plain, props: { ...plain.props, id: newItemId(plain.type) } })) as PageItem[]) : [item]));
  const set = (content: PageItem[], type: string, props: Record<string, unknown>) =>
    content.map((item) => (item.type === type ? { ...item, props: { ...item.props, ...props } } : item));
  const setBlock = (content: PageItem[], type: string, props: Record<string, unknown>) => set(content, type, props);
  const hide = (content: PageItem[], type: string) => set(content, type, { hidden: true });

  const cases: [string, PageItem[], "table" | "box" | "none"][] = [
    ["Totals in table, as designed", page("totals-in-table"), "table"],
    ["Totals in table, Totals broken into blocks", broken(page("totals-in-table"), "TotalsPart"), "table"],
    ["Line items broken, then Totals set in the table", set(broken(page("modern"), "LinesPart"), "TotalsPart", { placement: "in-table" }), "table"],
    ["Totals in table, Line items broken, Totals set back to a box", set(broken(page("totals-in-table"), "LinesPart"), "TotalsPart", { placement: "box" }), "box"],
    ["Totals in table with Line items hidden", hide(page("totals-in-table"), "LinesPart"), "box"],
    ["Both broken, Totals block set to a box", setBlock(broken(broken(page("totals-in-table"), "LinesPart"), "TotalsPart"), "Totals", { inTable: false }), "box"],
    // With Totals hidden, broken line items behave like the part: no totals anywhere.
    ["Line items broken in the table, Totals hidden", hide(broken(page("totals-in-table"), "LinesPart"), "TotalsPart"), "none"],
    ["Modern", page("modern"), "box"],
    ["Totals hidden by the user", hide(page("modern"), "TotalsPart"), "none"],
    ["Totals removed by the user", page("totals-in-table").filter((item) => item.type !== "TotalsPart"), "none"],
  ];
  for (const [label, content, where] of cases) {
    const html = body(content);
    assert.equal(grandTotals(html), where === "none" ? 0 : 1, `${label}: the total prints ${where === "none" ? "nowhere" : "once"}`);
    assert.equal(/<tfoot>/.test(html), where === "table", `${label}: in the line table`);
    assert.equal(html.includes('class="l-totals"'), where === "box", `${label}: in a box`);
    // The editors draw item by item with the same decision.
    const visible = content.filter((item) => item.props.hidden !== true);
    const plan = pagePlan(content as never);
    const editor = visible.flatMap((item) => expandItemOnPage(item as never, content as never, plan)).map((block) => renderBlockHtml(block, ctx)).join("");
    assert.equal(editor, expandPage({ content } as never).content.map((block) => renderBlockHtml(block, ctx)).join(""), `${label}: editors draw what prints`);
  }

  // Labels typed on an in-table Totals block reach the line table; line items nested in columns follow too.
  const labelled = set(page("totals-in-table"), "TotalsPart", { subtotalLabel: "Net amount", taxLabel: "VAT 5%" });
  assert.match(body(labelled), /<tfoot>.*Net amount.*VAT 5%/s);
  const lines = broken(page("modern"), "LinesPart").find((item) => item.type === "LineItems")!;
  const nested = [...page("modern").filter((item) => item.type !== "LinesPart"), { type: "Columns", props: { columns: 1, column1: [lines] } }];
  assert.equal(grandTotals(body(set(nested, "TotalsPart", { placement: "in-table" }))), 1);
  assert.match(body(set(nested, "TotalsPart", { placement: "in-table" })), /<tfoot>/);

  // Two line tables: the totals sit under the first visible one only.
  const twoTables = page("totals-in-table").flatMap((item) => (item.type === "LinesPart" ? [item, { ...item, props: { ...item.props, id: "lines-2" } }] : [item]));
  assert.equal((body(twoTables).match(/<tfoot>/g) ?? []).length, 1);
  assert.equal((body(hide(twoTables, "LinesPart").map((item) => (item.props.id === "lines-2" ? { ...item, props: { ...item.props, hidden: false } } : item))).match(/<tfoot>/g) ?? []).length, 1, "the first visible one");
  // A plain Totals block counts as the totals: no second Totals offered.
  const brokenTotals = broken(page("modern"), "TotalsPart");
  assert.equal(partOnPage(brokenTotals as never, "TotalsPart"), 1);
  assert.ok(!addChoices(brokenTotals as never).some((choice) => choice.type === "TotalsPart"));
  assert.ok(addChoices(page("modern").filter((item) => item.type !== "TotalsPart") as never).some((choice) => choice.type === "TotalsPart"));
});

test("UAE tax invoice content: date of supply, the rate on each line, foreign currency and a tax credit note's values print on every design", async () => {
  const { PAGE_PRESETS, expandPage, presetPage } = await import("../../src/modules/document-templates/layout/parts");
  const { renderLayoutDocument } = await import("../../src/modules/document-templates/layout/layout-html");
  const { lineTaxLabel } = await import("../../src/modules/document-templates/document-data-extractor");
  const { createInvoice } = await import("../../src/modules/sales-invoices/invoice-service");
  const { saveCreditNote } = await import("../../src/modules/sales-credit-notes/credit-note-service");
  const { saveExchangeRate } = await import("../../src/modules/currency/exchange-rate");
  const { getSampleData } = await import("../../src/modules/document-templates/sample-data");

  // The rate on each line: added when the name lacks it.
  assert.equal(lineTaxLabel({ name: "Standard", rate_basis_points: 500, vat_category: "standard" }), "Standard 5%");
  assert.equal(lineTaxLabel({ name: "VAT 5%", rate_basis_points: 500, vat_category: "standard" }), "VAT 5%");
  assert.equal(lineTaxLabel({ name: "VAT 15%", rate_basis_points: 500, vat_category: "standard" }), "VAT 15% 5%", "15% is not 5%");
  assert.equal(lineTaxLabel({ name: "Zero rated", rate_basis_points: 0, vat_category: "zero_rated" }), "Zero rated 0%");
  assert.equal(lineTaxLabel({ name: "Exempt", rate_basis_points: 0, vat_category: "exempt" }), "Exempt");
  assert.equal(lineTaxLabel({ name: "Residential", rate_basis_points: 0, vat_category: "exempt" }), "Residential Exempt");
  assert.equal(lineTaxLabel({ name: "Reduced", rate_basis_points: 250, vat_category: null }), "Reduced 2.5%");

  const customer = sqlite.prepare("SELECT id FROM customers WHERE is_active = 1 LIMIT 1").get() as { id: string };
  const income = sqlite.prepare("SELECT id FROM accounts WHERE type = 'income' AND is_active = 1 LIMIT 1").get() as { id: string };
  const standard = sqlite.prepare("SELECT id FROM tax_codes WHERE vat_category = 'standard' AND rate_basis_points = 500 AND direction IN ('sales', 'both') AND is_active = 1 LIMIT 1").get() as { id: string };
  let zero = sqlite.prepare("SELECT id FROM tax_codes WHERE vat_category = 'zero_rated' AND direction IN ('sales', 'both') AND is_active = 1 LIMIT 1").get() as { id: string } | undefined;
  if (!zero) {
    const now = new Date().toISOString();
    sqlite.prepare("INSERT INTO tax_codes (id, name, rate_basis_points, direction, vat_category, is_recoverable, is_active, created_at, updated_at) VALUES ('tax-zero-uae', 'Zero rated', 0, 'both', 'zero_rated', 0, 1, ?, ?)").run(now, now);
    zero = { id: "tax-zero-uae" };
  }
  // UAE VAT converts at the CBUAE rate for the tax date (the date of supply).
  saveExchangeRate(businessId, adminId, { currencyCode: "USD", rateDate: "2026-10-12", rateToBase: "3.672500", source: "CBUAE", sourceReference: "uae ready test" });
  const invoiceId = createInvoice(businessId, adminId, {
    customerId: customer.id, invoiceDate: "2026-10-18", taxDate: "2026-10-12", dueDate: "2026-11-17", currencyCode: "USD", exchangeRateToBase: "3.672500", exchangeRateDate: "2026-10-12", exchangeRateSource: "CBUAE",
    lines: [
      { description: "Export freight (zero rated)", quantity: "2", unitPrice: "400", salesAccountId: income.id, taxCodeId: zero.id },
      { description: "Local handling", quantity: "1", unitPrice: "1000", salesAccountId: income.id, taxCodeId: standard.id },
    ],
  } as never, "post") as unknown as string;
  const invoice = getDocumentViewData(businessId, adminId, "Demo", "AED", "sales-invoice", invoiceId);
  assert.equal(invoice.data.supplyDate, "12 Oct 2026");
  assert.deepEqual(invoice.data.lines.map((line) => /\b0%|Exempt/.test(line.tax ?? "") ? "zero" : /\b5%/.test(line.tax ?? "") ? "five" : line.tax), ["zero", "five"]);
  assert.match(invoice.data.foreignDetail ?? "", /Rate: 1 USD = 3\.6725.*Base VAT/);
  // Same issue and supply date: no supply date line.
  const sameDay = createInvoice(businessId, adminId, { customerId: customer.id, invoiceDate: "2026-10-18", dueDate: "2026-11-17", currencyCode: "AED", lines: [{ description: "Same day", quantity: "1", unitPrice: "100", salesAccountId: income.id, taxCodeId: standard.id }] } as never, "post") as unknown as string;
  assert.equal(getDocumentViewData(businessId, adminId, "Demo", "AED", "sales-invoice", sameDay).data.supplyDate, undefined);

  // A credit note on it, then a second one: the values the regulation asks for, the second after the first.
  const credit = (description: string, unitPrice: string) => {
    const saved: unknown = saveCreditNote(businessId, adminId, { customerId: customer.id, sourceInvoiceId: invoiceId, date: "2026-10-20", reason: "Handling over-billed", lines: [{ description, quantity: "1", unitPrice, salesAccountId: income.id, taxCodeId: standard.id }] } as never, "post");
    return typeof saved === "string" ? saved : (saved as { id: string }).id;
  };
  const firstId = credit("Handling credit", "200");
  const secondId = credit("Handling credit 2", "100");
  const first = getDocumentViewData(businessId, adminId, "Demo", "AED", "sales-credit-note", firstId);
  const second = getDocumentViewData(businessId, adminId, "Demo", "AED", "sales-credit-note", secondId);
  const values = (data: typeof first.data) => Object.fromEntries((data.creditNoteValues ?? []).map((row) => [row.label, row.value.replace(/[^\d.-]/g, "")]));
  // A USD note shows the values in AED (rate 3.6725): invoice USD 1,800.00 (800 zero rated + 1,000) = AED 6,610.50;
  // the first note credits USD 200.00 = AED 734.50 (VAT USD 10.00 = AED 36.73).
  assert.deepEqual(values(first.data), { "Value on the tax invoice (AED)": "6610.50", "Correct value (AED)": "5876.00", "Difference (AED)": "734.50", "VAT on the difference (AED)": "36.73" });
  assert.deepEqual(values(second.data), { "Value on the tax invoice after earlier credit notes (AED)": "5876.00", "Correct value (AED)": "5508.75", "Difference (AED)": "367.25", "VAT on the difference (AED)": "18.36" });
  assert.match(first.data.creditNoteValues!.at(-1)!.value, /^AED\s/, "the VAT on the difference is in AED");
  assert.equal(invoice.data.creditNoteValues, undefined, "invoices carry no credit note values");

  // What prints, on every design.
  const printed = (view: typeof first, key: string) =>
    renderLayoutDocument(expandPage(presetPage(key)), { data: view.data, variant: view.variant, settings: { ...view.settings, templateType: "layout" } }).split("<body")[1].replace(/<div class="l-empty"[^>]*>[^<]*<\/div>/g, "");
  const plain = (html: string) => html.replace(/<[^>]+>/g, " ").replace(/&amp;/g, "&").replace(/\s+/g, " ");
  for (const preset of PAGE_PRESETS) {
    const page = plain(printed(invoice, preset.key));
    assert.match(page, /Date of supply : 12 Oct 2026/, `${preset.key}: date of supply`);
    for (const line of invoice.data.lines) assert.ok(page.includes(line.tax!), `${preset.key}: the line's rate ${line.tax}`);
    assert.ok(page.includes("Base VAT"), `${preset.key}: VAT in AED with the rate`);
    const note = plain(printed(second, preset.key));
    for (const row of second.data.creditNoteValues!) assert.ok(note.includes(`${row.label} ${row.value}`.replace(/\s+/g, " ")), `${preset.key}: ${row.label}`);
    assert.ok(note.includes("Handling over-billed"), `${preset.key}: the reason`);
    assert.ok(note.includes(invoice.data.invoiceNumber), `${preset.key}: the original invoice`);
  }

  // The preview's sample credit note shows the values too.
  assert.equal(getSampleData("sales-credit-note", "X", { tradingName: "X", legalName: "X LLC", taxId: "100000000000003" } as never).creditNoteValues?.length, 4);
  assert.equal(getSampleData("sales-credit-note", "X", null as never).creditNoteValues, undefined, "no TRN: not a tax credit note");
  assert.equal(getSampleData("sales-quote", "X", null as never).subjectLabel, "Subject");
  // {{subjectLabel}} is never empty when there is a subject.
  const subjectQuote = getDocumentViewData(businessId, adminId, "Demo", "AED", "sales-quote", newQuote({ subject: "Survey" }));
  assert.equal(subjectQuote.data.subjectLabel, "Subject");
});

test("stored pages with unexpected values print without throwing", async () => {
  const { headerOptions, partiesOptions, partProps, printedPage, standardLookFromPage } = await import("../../src/modules/document-templates/layout/parts");
  const { renderLayoutDocument } = await import("../../src/modules/document-templates/layout/layout-html");
  const { defaultSettings, templateSettingsSchema } = await import("../../src/modules/document-templates/template-settings");
  const quoteId = newQuote();
  const view = getDocumentViewData(businessId, adminId, "Demo", "AED", "sales-quote", quoteId);
  const ctx = { data: view.data, variant: view.variant, settings: view.settings };

  // Options of pages saved before zones (read once, when they are converted).
  const header = headerOptions({ titlePosition: "weird", logoPosition: "top", detailsPosition: "nowhere", logoSize: "huge", divider: 3, showTrn: "no" } as never);
  assert.deepEqual([header.titlePosition, header.logoPosition, header.detailsPosition, header.logoSize, header.divider, header.showTrn], ["center", "left", "right", "medium", "none", true]);
  assert.equal(partiesOptions({ box: "dotted", beside: "details" }).box, "none");
  assert.equal(partiesOptions({ box: "border" }).box, "border");
  assert.equal(partiesOptions({ beside: "details" }).beside, "details");
  assert.deepEqual(partProps("HeaderPart", { divider: "zigzag", verticalAlign: "center" }), { divider: "none", verticalAlign: "center" });
  assert.equal(partProps("TotalsPart", null as never).placement, "box");

  let deep: unknown = { type: "Text", props: { text: "Too deep" } };
  for (let i = 0; i < 10; i++) deep = { type: "Columns", props: { columns: 1, column1: [deep] } };
  const content = [
    null,
    "text",
    42,
    { props: {} },
    { type: "Text", props: null },
    { type: "toString", props: {} },
    { type: "HeaderPart", props: { titlePosition: "weird", logoPosition: "top", detailsPosition: "nowhere" } },
    { type: "PartiesPart", props: null },
    { type: "LinesPart", props: { borders: "dashed" } },
    { type: "TotalsPart", props: { placement: "floating" } },
    { type: "Columns", props: { columns: 2, column1: [null, { type: "Text", props: { text: "In a column" } }], column2: "nope" } },
    deep,
  ];
  let html = "";
  assert.doesNotThrow(() => {
    // Stored without the zone model: converted first, as every print path does.
    html = renderLayoutDocument(printedPage({ ...defaultSettings, templateType: "layout", layout: { root: { props: {} }, content } } as never)!, ctx);
  });
  assert.ok(html.includes("In a column"));
  assert.ok(html.includes(view.data.invoiceNumber), "the header still prints the number");
  assert.ok(!html.includes("Too deep"), "columns nest at most four deep");
  assert.doesNotThrow(() => renderLayoutDocument({ content: [null, { type: "Columns", props: { column1: [null] } }] } as never, ctx));
  assert.doesNotThrow(() => printedPage({ ...defaultSettings, templateType: "layout", layout: { content: [null, { type: "FooterPart" }] } } as never));
  assert.doesNotThrow(() => standardLookFromPage({ ...defaultSettings, templateType: "layout", layout: { content: [null, { type: "HeaderPart", props: { companyPosition: 7 } }] } } as never));
  // A stored page is capped in size.
  const huge = { content: [{ type: "Text", props: { text: "x".repeat(600_000) } }] };
  assert.equal(templateSettingsSchema.safeParse({ templateType: "layout", layout: huge }).success, false);
  assert.equal(templateSettingsSchema.safeParse({ templateType: "layout", layout: { content: [] } }).success, true);
});

test("letterhead None keeps the images; custom HTML and new templates; activity log names the template", async () => {
  const { defaultSettings } = await import("../../src/modules/document-templates/template-settings");
  const { normalizeTemplateSettings, presetPage } = await import("../../src/modules/document-templates/layout/parts");
  const { pageFrame } = await import("../../src/modules/document-templates/layout/layout-html");
  const { renderDocumentPdf } = await import("../../src/modules/document-templates/template-registry");
  const pixel = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";
  // A page with None prints no images, but keeps them for when "Header and footer images" is chosen again.
  const page = { ...defaultSettings, templateType: "layout" as const, layout: presetPage("modern") as never, letterheadMode: "digital" as const, headerImageUrl: pixel, footerImageUrl: pixel };
  assert.equal(normalizeTemplateSettings(page).letterheadMode, "digital", "pages are not inferred");
  assert.equal(pageFrame(page).header, null);
  assert.equal(normalizeTemplateSettings(page).headerImageUrl, pixel, "the images stay stored");
  assert.ok(pageFrame({ ...page, letterheadMode: "images" }).header, "and print again with images chosen");
  // Older Standard and Designer templates kept "digital" with images and printed them: converted to "images".
  for (const templateType of ["modern", "classic", "minimal", "designer"] as const) {
    assert.equal(normalizeTemplateSettings({ ...defaultSettings, templateType, letterheadMode: "digital", footerImageUrl: pixel }).letterheadMode, "images", templateType);
    assert.equal(normalizeTemplateSettings({ ...defaultSettings, templateType, letterheadMode: "digital" }).letterheadMode, "digital", `${templateType} without images`);
  }

  // An override naming an old Standard design prints the page for a trade document (never the old react-pdf design).
  const quoteView = getDocumentViewData(businessId, adminId, "Demo", "AED", "sales-quote", newQuote());
  for (const templateType of ["modern", "classic", "minimal"] as const) {
    const pdf = await renderDocumentPdf(businessId, adminId, "sales-quote", quoteView.data, { templateType });
    assert.ok(pdf.toString("latin1").includes("+Inter-"), `${templateType}: printed as a page by Chromium`);
  }

  // An empty custom HTML template prints the default page, not the old Standard design.
  const quoteId = newQuote();
  const view = getDocumentViewData(businessId, adminId, "Demo", "AED", "sales-quote", quoteId);
  const htmlRender = await import("../../src/modules/document-templates/html-templates/render");
  const pdf = await renderDocumentPdf(businessId, adminId, "sales-quote", view.data, { ...defaultSettings, templateType: "custom-html", customHtml: "   " });
  assert.equal(pdf.subarray(0, 4).toString(), "%PDF");
  // Chromium (the page) prints it: its PDFs name the embedded template font; react-pdf's do not use Inter.
  assert.ok(pdf.toString("latin1").includes("+Inter-"), "printed as the default page");
  assert.ok(htmlRender.pdfPageCount(pdf) >= 1);

  // An unknown design name is stored as the design actually used.
  const id = templates.createDocumentTemplate(businessId, adminId, { name: "Unknown design", preset: "no-such-design" });
  const stored = templates.getDocumentTemplate(businessId, adminId, id)!.settings.layout as unknown as { root: { props: { preset: string } } };
  assert.equal(stored.root.props.preset, "modern");
  templates.setTemplateDocumentTypes(businessId, adminId, id, ["sales-quote"]);
  const logged = sqlite.prepare("SELECT summary, details_json AS details FROM activity_logs WHERE entity_id = ? ORDER BY rowid").all(id) as { summary: string; details: string }[];
  assert.ok(logged.some((row) => row.summary === 'PDF template "Unknown design" used for sales quotes'), JSON.stringify(logged));
  assert.ok(logged.some((row) => row.summary === 'PDF template "Unknown design" created' && row.details.includes('"preset":"modern"')));
  templates.deleteDocumentTemplate(businessId, adminId, id);
});

test("older Standard templates keep what pre-printed paper and hidden header / footer still printed, and their page numbers", async () => {
  const { normalizeTemplateSettings, presetPage, expandPage } = await import("../../src/modules/document-templates/layout/parts");
  const { elementPosition, footerArrangementOf, partBlock } = await import("../../src/modules/document-templates/layout/parts-view");
  const { renderLayoutDocument } = await import("../../src/modules/document-templates/layout/layout-html");
  const { defaultSettings, settingsForDocumentType } = await import("../../src/modules/document-templates/template-settings");
  const items = (settings: ReturnType<typeof normalizeTemplateSettings>) => (settings.layout as unknown as { content: PageItem[] }).content;
  const find = (list: PageItem[], type: string) => list.find((item) => item.type === type)!;

  // Pre-printed paper or the header switched off: the logo and your details go, the title, number and dates stay.
  for (const extra of [{ letterheadMode: "preprinted" as const }, { hideDigitalHeader: true }]) {
    const converted = normalizeTemplateSettings({ ...defaultSettings, templateType: "modern", headerText: "Tagline", ...extra });
    const header = find(items(converted), "HeaderPart");
    assert.equal(header.props.hidden, undefined, "the header part stays");
    assert.deepEqual([elementPosition(items(converted) as never, "logo"), elementPosition(items(converted) as never, "company"), partBlock(header as never, "CompanyDetails")!.props.tagline], ["none", "none", ""]);
  }
  assert.equal(normalizeTemplateSettings({ ...defaultSettings, templateType: "modern", letterheadMode: "preprinted" }).letterheadMode, "preprinted");
  // The footer switched off: its text goes; the signatures stay when they printed, else nothing is left.
  const signed = normalizeTemplateSettings({ ...defaultSettings, templateType: "minimal", hideDigitalFooter: true, showSignatureBlock: true, footerText: "Thanks" });
  const signedFooter = find(items(signed), "FooterPart");
  assert.deepEqual([signedFooter.props.hidden, partBlock(signedFooter as never, "Text"), footerArrangementOf(signedFooter as never)], [undefined, null, "signature-right"]);
  const unsigned = normalizeTemplateSettings({ ...defaultSettings, templateType: "minimal", hideDigitalFooter: true, showSignatureBlock: false });
  assert.equal(find(items(unsigned), "FooterPart").props.hidden, true);

  // A converted pre-printed Modern / Classic / Minimal tax invoice still prints the title, number and dates.
  const invoice = sqlite.prepare("SELECT id FROM sales_invoices WHERE document_status = 'posted' LIMIT 1").get() as { id: string };
  const view = getDocumentViewData(businessId, adminId, "Demo", "AED", "sales-invoice", invoice.id);
  assert.ok(view.data.sellerTrn, "the demo business has a TRN");
  for (const templateType of ["modern", "classic", "minimal"] as const) {
    const settings = settingsForDocumentType(normalizeTemplateSettings({ ...defaultSettings, templateType, letterheadMode: "preprinted", marginTop: 160 }), "sales-invoice");
    const html = renderLayoutDocument(expandPage(settings.layout as never), { data: view.data, variant: view.variant, settings }).split("<body")[1];
    const text = html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");
    for (const required of ["TAX INVOICE", view.data.invoiceNumber, `Date : ${view.data.invoiceDate}`, `Due date : ${view.data.dueDate}`]) {
      assert.ok(text.includes(required), `${templateType}: prints ${required}`);
    }
    assert.ok(!html.includes('class="l-company"'), `${templateType}: your name and details are left to the paper`);
  }

  // Standard templates printed page numbers unless switched off.
  assert.equal(normalizeTemplateSettings({ ...defaultSettings, templateType: "modern" }).showPageNumbers, true);
  assert.equal(normalizeTemplateSettings({ ...defaultSettings, templateType: "modern", showPageNumbers: true }).showPageNumbers, true);
  assert.equal(normalizeTemplateSettings({ ...defaultSettings, templateType: "modern", showPageNumbers: false }).showPageNumbers, false);
  // A Designer title is not carried over (it used to retitle every document type).
  const designer = normalizeTemplateSettings({ ...defaultSettings, templateType: "designer", design: { header: { titleText: "QUOTATION" }, totals: { totalLabel: "Grand total" } } });
  assert.deepEqual(designer.typeWording, {});
  assert.equal(settingsForDocumentType(designer, "sales-invoice").customDocumentTitle, "");
  // Two boxes: the company box carries the TRN, the header does not repeat it.
  assert.equal(partBlock(find(presetPage("two-boxes").content as PageItem[], "HeaderPart") as never, "CompanyDetails")!.props.showTrn, false);
});

test("number and dates are one block in one place: printed once whatever the Simple editor moves or hides", async () => {
  const { expandItemOnPage, expandPage, pagePlan, presetPage } = await import("../../src/modules/document-templates/layout/parts");
  const { applyHeaderArrangement, hidePart, moveElement } = await import("../../src/modules/document-templates/layout/parts-view");
  const { renderBlockHtml, renderLayoutDocument } = await import("../../src/modules/document-templates/layout/layout-html");
  const quoteId = newQuote();
  const view = getDocumentViewData(businessId, adminId, "Demo", "AED", "sales-quote", quoteId);
  const ctx = { data: view.data, variant: view.variant, settings: view.settings };
  const body = (content: PageItem[]) => renderLayoutDocument(expandPage({ content } as never), ctx).split("<body")[1];
  // The number row prints once per DocumentDetails block.
  const count = (html: string) => html.split(`>${view.data.invoiceNumber}<`).length - 1;
  const page = (key: string) => presetPage(key).content as PageItem[];
  const set = (content: PageItem[], type: string, props: Record<string, unknown>) => content.map((item) => (item.type === type ? { ...item, props: { ...item.props, ...props } } : item));
  const idOf = (content: PageItem[], type: string) => String(content.find((item) => item.type === type)!.props.id);
  const where = (html: string) => {
    const at = html.indexOf(`>${view.data.invoiceNumber}<`);
    const party = html.indexOf(view.data.customerName);
    return at < 0 ? "none" : at < party ? "header" : "parties";
  };

  const classic = page("classic");
  const cases: [string, PageItem[], "header" | "parties"][] = [
    ["Modern", page("modern"), "header"],
    ["Classic", classic, "parties"],
    ["Two boxes", page("two-boxes"), "header"],
    ["Logo on top", page("logo-top"), "parties"],
    // Hiding the customer hands its number and dates to the header (one edit).
    ["Classic, customer hidden", hidePart(classic as never, idOf(classic, "PartiesPart")) as PageItem[], "header"],
    ["Modern, number and dates moved to the customer", moveElement(page("modern") as never, "details", "parties") as PageItem[], "parties"],
    ["Modern, Logo on top arrangement", applyHeaderArrangement(page("modern") as never, "logo-top") as PageItem[], "parties"],
    ["Classic, number and dates moved below the header", moveElement(classic as never, "details", "below") as PageItem[], "header"],
  ];
  for (const [label, content, expected] of cases) {
    const html = body(content);
    assert.equal(count(html), 1, `${label}: number and dates print once`);
    // With the customer hidden there is no customer to compare with.
    if (!label.includes("customer hidden")) assert.equal(where(html), expected, `${label}: printed ${expected === "header" ? "in or after the header" : "beside the customer"}`);
    else assert.ok(html.indexOf(`>${view.data.invoiceNumber}<`) < html.indexOf("l-table"), `${label}: in the header, above the lines`);
    // The editors draw the same, item by item.
    const plan = pagePlan(content as never);
    const editor = content.filter((item) => item.props.hidden !== true).flatMap((item) => expandItemOnPage(item as never, content as never, plan)).map((block) => renderBlockHtml(block, ctx)).join("");
    assert.equal(count(editor), 1, `${label}: editors too`);
  }
  // A page of plain blocks only (no parts) is left as the user built it.
  assert.equal(count(body([{ type: "Text", props: { text: "Plain" } }])), 0);
  // Nothing is forced onto the page: parts the user hid are respected (owner, 2026-12-15).
  assert.equal(count(body(set(set(page("logo-top"), "HeaderPart", { hidden: true }), "PartiesPart", { hidden: true }))), 0, "header and customer hidden: no number and dates added");
  assert.equal(count(body(moveElement(page("modern") as never, "details", "none") as PageItem[])), 0, "number and dates set to None");
});

test("tax credit notes: values follow posting order, only with a TRN, in AED on a foreign-currency note", async () => {
  const { createInvoice } = await import("../../src/modules/sales-invoices/invoice-service");
  const { saveCreditNote, voidCreditNote } = await import("../../src/modules/sales-credit-notes/credit-note-service");
  const { saveExchangeRate } = await import("../../src/modules/currency/exchange-rate");
  const customer = sqlite.prepare("SELECT id FROM customers WHERE is_active = 1 LIMIT 1").get() as { id: string };
  const income = sqlite.prepare("SELECT id FROM accounts WHERE type = 'income' AND is_active = 1 LIMIT 1").get() as { id: string };
  const standard = sqlite.prepare("SELECT id FROM tax_codes WHERE vat_category = 'standard' AND rate_basis_points = 500 AND direction IN ('sales', 'both') AND is_active = 1 LIMIT 1").get() as { id: string };
  const invoiceId = createInvoice(businessId, adminId, { customerId: customer.id, invoiceDate: "2026-10-18", dueDate: "2026-11-17", currencyCode: "AED", lines: [{ description: "Fit-out", quantity: "1", unitPrice: "1000", salesAccountId: income.id, taxCodeId: standard.id }] } as never, "post") as unknown as string;
  const note = (date: string, price: string, intent: "post" | "draft", id?: string) => {
    const saved: unknown = saveCreditNote(businessId, adminId, { customerId: customer.id, sourceInvoiceId: invoiceId, date, reason: "Adjustment", lines: [{ description: "Credit", quantity: "1", unitPrice: price, salesAccountId: income.id, taxCodeId: standard.id }] } as never, intent, id);
    return typeof saved === "string" ? saved : (saved as { id: string }).id;
  };
  const values = (id: string) => Object.fromEntries((getDocumentViewData(businessId, adminId, "Demo", "AED", "sales-credit-note", id).data.creditNoteValues ?? []).map((row) => [row.label, row.value.replace(/[^\d.-]/g, "")]));
  const shownOf = (id: string) => Object.entries(values(id)).find(([label]) => label.startsWith("Value on the tax invoice"))!;

  // A draft made first, posted last: earlier notes are those posted before it.
  const draft = note("2026-10-19", "100", "draft");
  assert.deepEqual(shownOf(draft), ["Value on the tax invoice", "1000.00"], "a draft counts every posted note (none yet)");
  const first = note("2026-10-25", "50", "post");
  assert.deepEqual(shownOf(draft), ["Value on the tax invoice after earlier credit notes", "950.00"], "the draft now sees the posted note");
  // A backdated note posted second counts after the first, whatever its date.
  const backdated = note("2026-10-18", "30", "post");
  assert.deepEqual(shownOf(first), ["Value on the tax invoice", "1000.00"]);
  assert.deepEqual(shownOf(backdated), ["Value on the tax invoice after earlier credit notes", "950.00"]);
  note("2026-10-19", "100", "post", draft);
  assert.deepEqual(values(draft), { "Value on the tax invoice after earlier credit notes": "920.00", "Correct value": "820.00", Difference: "100.00", "VAT on the difference (AED)": "5.00" });
  // A voided earlier note never counts.
  voidCreditNote(businessId, adminId, first);
  assert.deepEqual(shownOf(draft), ["Value on the tax invoice after earlier credit notes", "970.00"]);
  assert.deepEqual(shownOf(backdated), ["Value on the tax invoice", "1000.00"]);

  // A negative correct value (stored figures that no longer agree) prints as it is, without failing.
  sqlite.prepare("UPDATE sales_credit_notes SET subtotal_minor = 150000 WHERE id = ?").run(backdated);
  assert.equal(values(backdated)["Correct value"], "-500.00");

  // Foreign currency: all four in AED, from the stored base amounts.
  saveExchangeRate(businessId, adminId, { currencyCode: "USD", rateDate: "2026-10-18", rateToBase: "3.672500", source: "CBUAE", sourceReference: "credit values" });
  const usdInvoice = createInvoice(businessId, adminId, { customerId: customer.id, invoiceDate: "2026-10-18", dueDate: "2026-11-17", currencyCode: "USD", exchangeRateToBase: "3.672500", exchangeRateDate: "2026-10-18", exchangeRateSource: "CBUAE", lines: [{ description: "Export", quantity: "1", unitPrice: "1000", salesAccountId: income.id, taxCodeId: standard.id }] } as never, "post") as unknown as string;
  const saved: unknown = saveCreditNote(businessId, adminId, { customerId: customer.id, sourceInvoiceId: usdInvoice, date: "2026-10-20", reason: "Price", lines: [{ description: "Credit", quantity: "1", unitPrice: "100", salesAccountId: income.id, taxCodeId: standard.id }] } as never, "post");
  const usdNote = typeof saved === "string" ? saved : (saved as { id: string }).id;
  const usdValues = getDocumentViewData(businessId, adminId, "Demo", "AED", "sales-credit-note", usdNote).data.creditNoteValues!;
  assert.deepEqual(usdValues.map((row) => row.label), ["Value on the tax invoice (AED)", "Correct value (AED)", "Difference (AED)", "VAT on the difference (AED)"]);
  for (const row of usdValues) assert.match(row.value, /^AED\s/, row.label);
  const base = (table: string, id: string) => sqlite.prepare(`SELECT base_subtotal_minor AS net, base_tax_minor AS tax FROM ${table} WHERE id = ?`).get(id) as { net: number; tax: number };
  const fils = (value: string) => Math.round(Number(value.replace(/[^\d.-]/g, "")) * 100);
  assert.deepEqual(usdValues.map((row) => fils(row.value)), [base("sales_invoices", usdInvoice).net, base("sales_invoices", usdInvoice).net - base("sales_credit_notes", usdNote).net, base("sales_credit_notes", usdNote).net, base("sales_credit_notes", usdNote).tax]);
  assert.equal(fils(usdValues[2].value), 36725, "USD 100.00 at 3.6725 = AED 367.25");

  // No TRN: a credit note, not a tax credit note, and no values.
  const trn = (sqlite.prepare("SELECT trn FROM business_tax_settings").get() as { trn: string }).trn;
  sqlite.prepare("UPDATE business_tax_settings SET trn = NULL").run();
  sqlite.prepare("UPDATE sales_credit_notes SET seller_trn = NULL WHERE id = ?").run(usdNote);
  const plain = getDocumentViewData(businessId, adminId, "Demo", "AED", "sales-credit-note", usdNote);
  sqlite.prepare("UPDATE business_tax_settings SET trn = ?").run(trn);
  assert.equal(plain.data.invoiceTitle, "CREDIT NOTE");
  assert.equal(plain.data.creditNoteValues, undefined);
});

test("receipts and other Standard-layout documents: your details beside the customer count too; the VAT column on every document type", async () => {
  const { standardLookFromPage, presetPage } = await import("../../src/modules/document-templates/layout/parts");
  const { applyBeside } = await import("../../src/modules/document-templates/layout/parts-view");
  const { defaultSettings } = await import("../../src/modules/document-templates/template-settings");
  // Two boxes: the header shows neither address nor TRN, the company box beside the customer does.
  const twoBoxes = standardLookFromPage({ ...defaultSettings, templateType: "layout", layout: presetPage("two-boxes") as never });
  assert.deepEqual([twoBoxes.showCompanyAddress, twoBoxes.showCompanyTrn], [true, true]);
  const noBox = presetPage("two-boxes");
  const plainParties = { ...noBox, content: applyBeside(noBox.content, "fields") };
  const header = standardLookFromPage({ ...defaultSettings, templateType: "layout", layout: plainParties as never });
  assert.deepEqual([header.showCompanyAddress, header.showCompanyTrn], [false, false]);

  // Every document type's lines carry the VAT rate (the column never vanishes).
  const { saveSalesOrder } = await import("../../src/modules/sales-orders/sales-order-service");
  const { savePurchaseQuote } = await import("../../src/modules/purchase-quotes/purchase-quote-service");
  const { savePurchaseOrder } = await import("../../src/modules/purchase-orders/purchase-order-service");
  const { saveDebitNote } = await import("../../src/modules/debit-notes/debit-note-service");
  const customer = sqlite.prepare("SELECT id FROM customers WHERE is_active = 1 LIMIT 1").get() as { id: string };
  const supplier = sqlite.prepare("SELECT id FROM suppliers WHERE is_active = 1 LIMIT 1").get() as { id: string };
  const salesTax = sqlite.prepare("SELECT id FROM tax_codes WHERE direction IN ('sales', 'both') AND vat_category = 'standard' AND is_active = 1 LIMIT 1").get() as { id: string };
  const purchaseTax = sqlite.prepare("SELECT id FROM tax_codes WHERE direction IN ('purchases', 'both') AND vat_category = 'standard' AND is_active = 1 LIMIT 1").get() as { id: string };
  const expense = sqlite.prepare("SELECT id FROM accounts WHERE type = 'expense' AND is_active = 1 LIMIT 1").get() as { id: string };
  const common = { currencyCode: "AED", exchangeRateToBase: "1", exchangeRateDate: today, exchangeRateSource: "Base", date: today };
  const ids: Record<string, string> = {
    "sales-quote": newQuote(),
    "sales-order": saveSalesOrder(businessId, adminId, { ...common, customerId: customer.id, lines: [{ description: "Supply", quantity: "1", unitPrice: "100", taxCodeId: salesTax.id }] } as never, "draft"),
    "purchase-quote": savePurchaseQuote(businessId, adminId, { ...common, supplierId: supplier.id, lines: [{ description: "Supply", quantity: "1", unitPrice: "100", taxCodeId: purchaseTax.id }] } as never, "draft") as unknown as string,
    "purchase-order": savePurchaseOrder(businessId, adminId, { ...common, supplierId: supplier.id, lines: [{ description: "Supply", quantity: "1", unitPrice: "100", taxCodeId: purchaseTax.id }] } as never, "draft") as unknown as string,
    "debit-note": saveDebitNote(businessId, adminId, { ...common, supplierId: supplier.id, lines: [{ description: "Return", quantity: "1", unitPrice: "100", expenseAccountId: expense.id, taxCodeId: purchaseTax.id }] } as never, "draft"),
  };
  for (const [type, table] of [["sales-invoice", "sales_invoices"], ["purchase-invoice", "purchase_invoices"], ["sales-proforma", "sales_proformas"], ["purchase-proforma", "purchase_proformas"]] as const) {
    const row = sqlite.prepare(`SELECT id FROM ${table} LIMIT 1`).get() as { id: string } | undefined;
    if (row) ids[type] = row.id;
  }
  assert.ok(Object.keys(ids).length >= 7, Object.keys(ids).join(", "));
  for (const [type, id] of Object.entries(ids)) {
    const lines = getDocumentViewData(businessId, adminId, "Demo", "AED", type, typeof id === "string" ? id : (id as { id: string }).id).data.lines;
    const taxed = lines.filter((line) => line.tax);
    assert.ok(taxed.length > 0, `${type}: lines print their tax code`);
    for (const line of taxed) assert.match(line.tax!, /\d%|Exempt|Out of scope/, `${type}: ${line.tax} shows the rate`);
  }
});

test("a hidden header stays hidden on receipts (settings are converted once), and number and dates survive hiding the header", async () => {
  const { standardLookFromPage, presetPage, expandPage } = await import("../../src/modules/document-templates/layout/parts");
  const { moveElement } = await import("../../src/modules/document-templates/layout/parts-view");
  const { defaultSettings, templateSettingsSchema } = await import("../../src/modules/document-templates/template-settings");
  const { renderLayoutDocument } = await import("../../src/modules/document-templates/layout/layout-html");
  type Item = { type: string; props: Record<string, unknown> };
  const withHeader = (props: Record<string, unknown>, key = "modern") => {
    const page = presetPage(key);
    return { ...page, content: (page.content as Item[]).map((item) => (item.type === "HeaderPart" ? { ...item, props: { ...item.props, ...props } } : item)) };
  };
  const look = (layout: unknown) => standardLookFromPage({ ...defaultSettings, templateType: "layout", layout: layout as never });

  // Header hidden, or no logo and your details hidden: the Standard layout hides its header.
  assert.equal(look(withHeader({ hidden: true })).hideDigitalHeader, true);
  const bare = presetPage("modern");
  assert.equal(look({ ...bare, content: moveElement(moveElement(bare.content, "logo", "none"), "company", "none") }).hideDigitalHeader, true);
  assert.equal(look(presetPage("modern")).hideDigitalHeader, false);
  // What settingsOf hands to the PDF is already the Standard layout: parsed again it is unchanged
  // (template-registry uses "modern" settings as they are instead of converting them a second time).
  const first = look(withHeader({ hidden: true }));
  const reparsed = templateSettingsSchema.parse({ ...defaultSettings, ...first });
  assert.equal(reparsed.templateType, "modern");
  assert.equal(reparsed.hideDigitalHeader, true);

  // Number and dates sent to the customer by the header keep printing when the header is hidden or broken.
  const quoteId = newQuote();
  const view = getDocumentViewData(businessId, adminId, "Demo", "AED", "sales-quote", quoteId);
  const ctx = { data: view.data, variant: view.variant, settings: view.settings };
  const count = (content: Item[]) => renderLayoutDocument(expandPage({ content } as never), ctx).split("<body")[1].split(`>${view.data.invoiceNumber}<`).length - 1;
  for (const key of ["logo-top", "classic"]) {
    const page = presetPage(key).content as Item[];
    assert.equal(count(page), 1, `${key}: once`);
    assert.equal(count(page.map((item) => (item.type === "HeaderPart" ? { ...item, props: { ...item.props, hidden: true } } : item))), 1, `${key}: header hidden, still once`);
  }
});
