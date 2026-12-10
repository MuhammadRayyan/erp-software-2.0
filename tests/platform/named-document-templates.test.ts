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

test("layout (beta) templates print the document through Chromium, with document text escaped", async () => {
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

test("designer (beta): presets print, parts follow the chosen order, hidden parts are left out, totals can sit in the table", async () => {
  const { DESIGN_PRESETS, designToLayout, parseDesign } = await import("../../src/modules/document-templates/layout/design");
  const { renderLayoutDocument } = await import("../../src/modules/document-templates/layout/layout-html");
  const quoteId = newQuote({ subject: "Leak detection" });
  const view = getDocumentViewData(businessId, adminId, "Demo", "AED", "sales-quote", quoteId);
  const html = (design: unknown) => renderLayoutDocument(designToLayout(design), { data: view.data, variant: view.variant, settings: view.settings });

  for (const preset of DESIGN_PRESETS) {
    const page = html(preset.design);
    assert.ok(page.includes(view.data.customerName), preset.key);
    assert.ok(page.includes(view.data.total), preset.key);
  }
  // Totals inside the line items table.
  assert.match(html(DESIGN_PRESETS.find((p) => p.key === "totals-in-table")!.design), /<tfoot>.*Total/s);
  // Order and hidden parts.
  const design = parseDesign({ ...DESIGN_PRESETS[0].design, order: ["lines", "header"], hidden: ["subject"] });
  assert.equal(design.order.length, 11);
  assert.ok(design.hidden.includes("bank"), "bank details start hidden in designs saved before them");
  assert.ok(design.hidden.includes("note"), "a design saved before the note part keeps it hidden");
  // The note: free text the user shows and places anywhere.
  const withNote = parseDesign({ ...DESIGN_PRESETS[0].design, order: ["note", ...DESIGN_PRESETS[0].design.order.filter((k) => k !== "note")], hidden: [], note: { text: "Valid for <30> days", boxed: true } });
  const notePage = html(withNote).split("<body")[1];
  assert.ok(notePage.indexOf("Valid for &lt;30&gt; days") >= 0 && notePage.indexOf("Valid for") < notePage.indexOf('class="l-title'), "the note prints first, escaped");
  assert.ok(!html(DESIGN_PRESETS[0].design).includes('class="l-empty">Text'), "a hidden or empty note prints nothing");
  const page = html(design).split("<body")[1];
  assert.ok(page.indexOf('class="l-table') < page.indexOf('class="l-title'), "line items print before the header");
  assert.ok(!page.includes("Leak detection"), "the hidden subject is left out");

  const designer = templates.createDocumentTemplate(businessId, adminId, { name: "Designed" });
  templates.saveDocumentTemplateSettings(businessId, adminId, designer, { templateType: "designer", design: DESIGN_PRESETS[1].design, primaryColor: "#1f5f6b" });
  templates.changeDocumentTemplate(businessId, adminId, "sales-quote", quoteId, designer);
  const { pdf } = await generateDocumentPdf(businessId, adminId, "Demo", "AED", "sales-quote", quoteId);
  assert.equal(Buffer.from(pdf).subarray(0, 5).toString(), "%PDF-");
  templates.deleteDocumentTemplate(businessId, adminId, designer);

  // New templates start in the design type picked in the New template dialog.
  for (const [designType, templateType] of [["standard", "modern"], ["designer", "designer"], ["blocks", "layout"]] as const) {
    const id = templates.createDocumentTemplate(businessId, adminId, { name: `New ${designType}`, designType });
    assert.equal(templates.getDocumentTemplate(businessId, adminId, id)?.settings.templateType, templateType);
    templates.changeDocumentTemplate(businessId, adminId, "sales-quote", quoteId, id);
    const made = await generateDocumentPdf(businessId, adminId, "Demo", "AED", "sales-quote", quoteId);
    assert.equal(Buffer.from(made.pdf).subarray(0, 5).toString(), "%PDF-", designType);
    templates.deleteDocumentTemplate(businessId, adminId, id);
  }
});
