import assert from "node:assert/strict";
import { AsyncLocalStorage } from "node:async_hooks";
import { createHash, randomUUID } from "node:crypto";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";

// Per-document PDF field overrides (business schema v78): storage, service,
// server action, copies versus conversions, permissions, e-invoice safety.

Object.assign(process.env, {
  ERP_DATA_DIR: mkdtempSync(path.join(tmpdir(), "modern-erp-field-overrides-")),
  BETTER_AUTH_SECRET: "field-overrides-test-secret",
  NODE_ENV: "test",
});

// The server action reads the session through next/headers: run it inside a
// minimal request scope with a stubbed session (as read-only-account-actions does).
(globalThis as { AsyncLocalStorage?: unknown }).AsyncLocalStorage = AsyncLocalStorage;
const { workAsyncStorage } = await import("next/dist/server/app-render/work-async-storage.external.js");
const { workUnitAsyncStorage } = await import("next/dist/server/app-render/work-unit-async-storage.external.js");
const { auth } = await import("../../src/core/auth/auth");
const { getTrustedOrigins } = await import("../../src/core/config/app-url");

const { seedDemoData } = await import("../../src/core/db/seed");
const { getBusinessDb } = await import("../../src/core/db/business");
const { getSystemDb, getSystemSqlite } = await import("../../src/core/db/system");
const { users } = await import("../../src/core/db/system-schema");
const T = await import("../../src/core/admin/tenant-service");
const M = await import("../../src/core/permissions/membership-service");
const templates = await import("../../src/modules/document-templates/template-service");
const overrides = await import("../../src/modules/document-templates/field-overrides");
const { PRINT_FIELDS_VERSION } = await import("../../src/modules/document-templates/print-fields");
const { setDocumentFieldOverridesAction } = await import("../../src/modules/document-templates/actions");
const { getDocumentViewData } = await import("../../src/modules/document-templates/document-data-extractor");
const quotes = await import("../../src/modules/sales-quotes/quote-service");
const orders = await import("../../src/modules/sales-orders/sales-order-service");
const invoices = await import("../../src/modules/sales-invoices/invoice-service");
const reissue = await import("../../src/modules/sales-invoices/reissue-service");
const { createCustomer } = await import("../../src/modules/customers/customer-service");
const { getBusinessTodayIso } = await import("../../src/core/format");

const seeded = await seedDemoData();
const businessId = seeded.business.id;
const adminId = seeded.admin.id;
const { sqlite } = getBusinessDb(businessId, adminId);
const today = getBusinessTodayIso();
const vat5 = (sqlite.prepare("SELECT id FROM tax_codes WHERE rate_basis_points = 500 AND direction IN ('sales','both') AND is_active = 1 LIMIT 1").get() as { id: string }).id;
const incomeAccount = (sqlite.prepare("SELECT id FROM accounts WHERE type = 'income' LIMIT 1").get() as { id: string }).id;
const customerId = createCustomer(businessId, adminId, { name: "Field Overrides LLC", isActive: true }) as unknown as string;

const line = { description: "Fit-out", quantity: "2", unitPrice: "1500", discountType: "none", discountValue: "0", taxCodeId: vat5 };
const newQuote = (intent: "draft" | "issue" = "draft") => quotes.saveSalesQuote(businessId, adminId, { customerId, date: today, lines: [line] } as never, intent);
const newOrder = (extra: Record<string, unknown> = {}) => orders.saveSalesOrder(businessId, adminId, { customerId, date: today, lines: [line], ...extra } as never, "issue");
const plainInvoice = (extra: Record<string, unknown> = {}) =>
  ({ customerId, invoiceDate: today, dueDate: today, currencyCode: "AED", lines: [{ description: "Work", quantity: "1", unitPrice: "100", salesAccountId: incomeAccount, taxCodeId: vat5 }], ...extra }) as never;

type ChoiceRow = { template_id: string; overrides_json: string | null };
const choice = (type: string, id: string) =>
  sqlite.prepare("SELECT template_id, overrides_json FROM document_template_choices WHERE document_type = ? AND document_id = ?").get(type, id) as ChoiceRow | undefined;
const fieldsOf = (type: string, id: string) => templates.getDocumentFieldOverrides(businessId, adminId, type, id).overrides?.fields ?? null;
/** Settings without generated block ids (they change on every read until stored blocks get stable ids). */
const withoutIds = (settings: unknown) => JSON.parse(JSON.stringify(settings, (key, value) => (key === "id" ? undefined : value)));
const activity = (id: string) => (sqlite.prepare("SELECT summary FROM activity_logs WHERE entity_id = ? ORDER BY rowid").all(id) as { summary: string }[]).map((r) => r.summary);

// ---------------------------------------------------------------- users and the action scope

const origin = getTrustedOrigins()[0] ?? "http://localhost:3000";
let signedIn: string | null = null;
(auth.api as unknown as { getSession: () => Promise<unknown> }).getSession = async () =>
  signedIn ? { user: { id: signedIn, name: signedIn, email: `${signedIn}@overrides.test`, status: "active" }, session: { id: "s", userId: signedIn } } : null;
function as<T>(userId: string, fn: () => Promise<T>): Promise<T> {
  signedIn = userId;
  const workStore = { route: "/test", incrementalCache: {}, forceStatic: false, dynamicShouldError: false };
  const requestStore = { type: "request", phase: "action", headers: new Headers({ origin }) };
  return workAsyncStorage.run(workStore as never, () => workUnitAsyncStorage.run(requestStore as never, fn));
}

async function memberWith(label: string, modules: Record<string, string[]>) {
  const added = await M.createAndAddBusinessUser(businessId, adminId, {
    name: label,
    email: `${label.toLowerCase().replace(/\s+/g, "-")}-${randomUUID().slice(0, 6)}@overrides.test`,
    password: "password123",
    modules: ["sales"],
  });
  getSystemSqlite().prepare("UPDATE business_memberships SET modules_json = ? WHERE business_id = ? AND user_id = ?").run(JSON.stringify(modules), businessId, added.userId);
  return added.userId;
}
const ALL = ["view", "create", "edit", "delete", "post", "approve", "export"];
const viewer = await memberWith("Sales viewer", { sales: ["view", "export"] });
const salesEditor = await memberWith("Sales editor", { sales: ALL });

// ---------------------------------------------------------------- the JSON shape

test("parsing never throws: bad, foreign, oversized JSON is ignored; malformed keys and values are dropped", () => {
  for (const bad of [null, "", "{", "[]", "42", '"x"', '{"v":2,"fields":{"a":true}}', '{"v":1}', '{"v":1,"fields":[]}', '{"v":1,"fields":{}}', `{"v":1,"fields":{"a":true},"pad":"${"x".repeat(overrides.FIELD_OVERRIDES_MAX_JSON_LENGTH)}"}`]) {
    assert.equal(overrides.parseFieldOverrides(bad), null, String(bad).slice(0, 40));
  }
  const parsed = overrides.parseFieldOverrides(JSON.stringify({ v: 1, fields: { "lines.discount": false, "party.trn": true, "Bad Key": true, "x.y": "yes", "1abc": false }, base: { templateId: "" } }));
  assert.deepEqual(parsed, { v: 1, fields: { "lines.discount": false, "party.trn": true }, base: null });
  const many = Object.fromEntries(Array.from({ length: 250 }, (_, i) => [`f.k${i}`, i % 2 === 0]));
  assert.equal(Object.keys(overrides.parseFieldOverrides(JSON.stringify({ v: 1, fields: many }))!.fields).length, overrides.FIELD_OVERRIDES_MAX_KEYS);
  assert.equal(overrides.describeFieldChoiceChanges({ a: true, b: false }, { a: false, c: true }), "a hidden; c shown; b as template", "unknown keys read as themselves");
  assert.equal(overrides.describeFieldChoiceChanges({ "lines.discount": true }, { "lines.discount": false, "party.trn": true }), "Discount column hidden; Customer TRN shown");
  assert.equal(overrides.describeFieldChoiceChanges({ "party.trn": false }, {}, "purchase-order"), "Supplier TRN as template");
  assert.equal(overrides.describeFieldChoiceChanges({ a: true }, { a: true }), "");
});

// ---------------------------------------------------------------- set, reset, prune, template change

test("set and reset: a document with no choice row gets one (the default template), base is stamped, activity is logged", () => {
  const quoteId = newQuote();
  sqlite.prepare("DELETE FROM document_template_choices WHERE document_type = 'sales-quote' AND document_id = ?").run(quoteId);
  assert.equal(choice("sales-quote", quoteId), undefined);

  // Resetting a document that has nothing recorded changes nothing.
  templates.setDocumentFieldOverrides(businessId, adminId, "sales-quote", quoteId, null);
  assert.equal(choice("sales-quote", quoteId), undefined);
  assert.deepEqual(activity(quoteId).filter((s) => s.startsWith("PDF fields")), []);

  templates.setDocumentFieldOverrides(businessId, adminId, "sales-quote", quoteId, {
    "lines.discount": false,
    "party.trn": false,
    "party.email": true, // the template already shows it: not a difference
    "lines.nope": false, // not a field
    "details.supply-date": false, // not a field of a quote
    "Bad Key": true,
    "x.y": "yes" as never,
  });
  const row = choice("sales-quote", quoteId)!;
  assert.equal(row.template_id, templates.BUILTIN_TEMPLATE_ID, "pins the current default template");
  const stored = JSON.parse(row.overrides_json!);
  assert.deepEqual(stored.fields, { "lines.discount": false, "party.trn": false }, "malformed, unknown, other types' and unchanged keys are pruned on save");
  assert.equal(stored.v, 1);
  assert.equal(stored.base.templateId, templates.BUILTIN_TEMPLATE_ID);
  assert.equal(stored.base.fieldsVersion, PRINT_FIELDS_VERSION);
  const standardStamp = templates.getDocumentFieldOverrides(businessId, adminId, "sales-quote", quoteId).templateStamp;
  assert.match(String(standardStamp), /^[0-9a-f]{16}$/);
  assert.equal(stored.base.templateStamp, standardStamp);

  // The document page gets the choices and the template's last change.
  const view = getDocumentViewData(businessId, adminId, "Demo", "AED", "sales-quote", quoteId);
  assert.deepEqual(view.templatePicker.fieldOverrides?.fields, { "lines.discount": false, "party.trn": false });
  assert.equal(view.templatePicker.templateStamp, standardStamp);
  // The settings it prints with have them applied.
  const parties = JSON.stringify(view.settings.layout);
  assert.ok(parties.includes('"showTrn":false') && parties.includes('"showDiscount":false'));

  // Saved again unchanged: no new activity entry.
  const before = activity(quoteId).length;
  templates.setDocumentFieldOverrides(businessId, adminId, "sales-quote", quoteId, { "lines.discount": false, "party.trn": false });
  assert.equal(activity(quoteId).length, before);

  // A tick set back to the template's value removes its key.
  templates.setDocumentFieldOverrides(businessId, adminId, "sales-quote", quoteId, { "lines.discount": true, "party.trn": false, "page.numbers": false });
  assert.deepEqual(fieldsOf("sales-quote", quoteId), { "party.trn": false, "page.numbers": false });
  templates.setDocumentFieldOverrides(businessId, adminId, "sales-quote", quoteId, null);
  assert.equal(choice("sales-quote", quoteId)!.overrides_json, null);
  assert.equal(choice("sales-quote", quoteId)!.template_id, templates.BUILTIN_TEMPLATE_ID, "reset keeps the template");
  assert.deepEqual(activity(quoteId).filter((s) => s.startsWith("PDF fields")), [
    "PDF fields changed: Discount column hidden; Customer TRN hidden",
    "PDF fields changed: Page numbers hidden; Discount column as template",
    "PDF fields reset to template",
  ]);

  // Empty choices are a reset too.
  templates.setDocumentFieldOverrides(businessId, adminId, "sales-quote", quoteId, { "party.trn": false });
  templates.setDocumentFieldOverrides(businessId, adminId, "sales-quote", quoteId, {});
  assert.equal(choice("sales-quote", quoteId)!.overrides_json, null);
  assert.equal(activity(quoteId).at(-1), "PDF fields reset to template");
});

test("bad JSON in the column never throws and prints as the template", async () => {
  const quoteId = newQuote();
  const asTemplate = withoutIds(templates.getDocumentTemplateSettings(businessId, adminId, "sales-quote", quoteId));
  for (const bad of ["{not json", '{"v":1,"fields":"nope"}', "null", `{"v":1,"fields":{"a":true},"x":"${"y".repeat(30_000)}"}`]) {
    sqlite.prepare("UPDATE document_template_choices SET overrides_json = ? WHERE document_type = 'sales-quote' AND document_id = ?").run(bad, quoteId);
    assert.deepEqual(withoutIds(templates.getDocumentTemplateSettings(businessId, adminId, "sales-quote", quoteId)), asTemplate);
    assert.equal(templates.getDocumentFieldOverrides(businessId, adminId, "sales-quote", quoteId).overrides, null);
    assert.equal(getDocumentViewData(businessId, adminId, "Demo", "AED", "sales-quote", quoteId).templatePicker.fieldOverrides, null);
  }
  // Saving over bad JSON works and logs only the new choices.
  templates.setDocumentFieldOverrides(businessId, adminId, "sales-quote", quoteId, { "party.trn": false });
  assert.deepEqual(fieldsOf("sales-quote", quoteId), { "party.trn": false });
  const { generateDocumentPdf } = await import("../../src/modules/document-templates/pdf-service");
  const { pdf } = await generateDocumentPdf(businessId, adminId, "Demo", "AED", "sales-quote", quoteId);
  assert.equal(Buffer.from(pdf).subarray(0, 5).toString(), "%PDF-");
});

test("over 200 keys are refused by the service and the action; malformed keys are refused by the action", async () => {
  const quoteId = newQuote();
  const of = (n: number) => Object.fromEntries(Array.from({ length: n }, (_, i) => [`f.k${i}`, true]));
  assert.throws(() => templates.setDocumentFieldOverrides(businessId, adminId, "sales-quote", quoteId, of(201)), /up to 200 fields/);
  assert.equal(choice("sales-quote", quoteId)!.overrides_json, null);
  // 200 keys the registry does not know are accepted and pruned: nothing is stored.
  templates.setDocumentFieldOverrides(businessId, adminId, "sales-quote", quoteId, of(200));
  assert.equal(choice("sales-quote", quoteId)!.overrides_json, null);
  templates.setDocumentFieldOverrides(businessId, adminId, "sales-quote", quoteId, { "lines.quantity": false });

  assert.ok((await as(adminId, () => setDocumentFieldOverridesAction(businessId, "sales-quote", quoteId, of(201)))).error);
  for (const bad of [{ "Bad Key": true }, { ["a".repeat(62)]: true }, { "f.k": "yes" }] as unknown as Record<string, boolean>[]) {
    assert.ok((await as(adminId, () => setDocumentFieldOverridesAction(businessId, "sales-quote", quoteId, bad))).error, JSON.stringify(bad).slice(0, 30));
  }
  assert.deepEqual(fieldsOf("sales-quote", quoteId), { "lines.quantity": false }, "refused calls change nothing");
  assert.deepEqual(await as(adminId, () => setDocumentFieldOverridesAction(businessId, "sales-quote", quoteId, { "lines.unit-price": false })), {});
  assert.deepEqual(fieldsOf("sales-quote", quoteId), { "lines.unit-price": false });
  assert.deepEqual(await as(adminId, () => setDocumentFieldOverridesAction(businessId, "sales-quote", quoteId, null)), {});
  assert.equal(choice("sales-quote", quoteId)!.overrides_json, null);
});

test("changing the template keeps the overrides and their base", () => {
  const quoteId = newQuote();
  templates.setDocumentFieldOverrides(businessId, adminId, "sales-quote", quoteId, { "lines.discount": false });
  const house = templates.createDocumentTemplate(businessId, adminId, { name: "Overrides house" });
  templates.changeDocumentTemplate(businessId, adminId, "sales-quote", quoteId, house);
  const row = choice("sales-quote", quoteId)!;
  assert.equal(row.template_id, house);
  const stored = JSON.parse(row.overrides_json!);
  assert.deepEqual(stored.fields, { "lines.discount": false });
  assert.equal(stored.base.templateId, templates.BUILTIN_TEMPLATE_ID, "base still names the template the choices were made on");
  assert.equal(templates.getDocumentFieldOverrides(businessId, adminId, "sales-quote", quoteId).templateId, house);

  // Deleting the template moves the document to the default and keeps its choices.
  templates.deleteDocumentTemplate(businessId, adminId, house);
  assert.equal(choice("sales-quote", quoteId)!.template_id, templates.BUILTIN_TEMPLATE_ID);
  assert.deepEqual(fieldsOf("sales-quote", quoteId), { "lines.discount": false });
});

// ---------------------------------------------------------------- permissions and validation

test("permissions: view-only refused, sales editor without Settings allowed, read-only account refused, purchases need purchases", async () => {
  const quoteId = newQuote();
  assert.throws(() => templates.setDocumentFieldOverrides(businessId, viewer, "sales-quote", quoteId, { "party.trn": false }), /PERMISSION_DENIED/);
  assert.match(String((await as(viewer, () => setDocumentFieldOverridesAction(businessId, "sales-quote", quoteId, { "party.trn": false }))).error), /not permitted/);
  assert.equal(choice("sales-quote", quoteId)!.overrides_json, null);

  // Edit on Sales is enough: no Settings access needed.
  templates.setDocumentFieldOverrides(businessId, salesEditor, "sales-quote", quoteId, { "party.trn": false });
  assert.deepEqual(await as(salesEditor, () => setDocumentFieldOverridesAction(businessId, "sales-quote", quoteId, { "party.trn": false, "lines.vat": false })), {});
  assert.deepEqual(fieldsOf("sales-quote", quoteId), { "party.trn": false, "lines.vat": false });

  // A purchase document needs the purchases module (and has no customer TRN to hide).
  const purchaseOrderId = (sqlite.prepare("SELECT id FROM purchase_orders LIMIT 1").get() as { id: string }).id;
  assert.throws(() => templates.setDocumentFieldOverrides(businessId, salesEditor, "purchase-order", purchaseOrderId, { "party.address": false }), /PERMISSION_DENIED.*purchases/);
  templates.setDocumentFieldOverrides(businessId, adminId, "purchase-order", purchaseOrderId, { "party.address": false, "party.trn": false });
  assert.deepEqual(fieldsOf("purchase-order", purchaseOrderId), { "party.address": false });

  // Types without templates, unknown ids, and an id of another type.
  assert.throws(() => templates.setDocumentFieldOverrides(businessId, adminId, "receipt", quoteId, { a: true }), /no templates/);
  assert.throws(() => templates.setDocumentFieldOverrides(businessId, adminId, "sales-quote", "missing", { a: true }), /Document not found/);
  assert.throws(() => templates.setDocumentFieldOverrides(businessId, adminId, "sales-order", quoteId, { a: true }), /Document not found/);
  assert.equal(choice("sales-order", quoteId), undefined);
  assert.equal((await as(adminId, () => setDocumentFieldOverridesAction(businessId, "payslip-x", quoteId, { a: true }))).error, "This document type has no templates.");

  // Read-only account: refused for everyone in the business, administrators included.
  const root = `root-${randomUUID().slice(0, 8)}`;
  const now = new Date();
  getSystemDb().insert(users).values({ id: root, name: root, email: `${root}@overrides.test`, emailVerified: true, createdAt: now, updatedAt: now, isSuperAdmin: true, status: "active", maxBusinesses: 1, maxUsers: 1, isTenantAdmin: false }).run();
  T.setAccountReadOnly(adminId, true, root);
  try {
    assert.throws(() => templates.setDocumentFieldOverrides(businessId, adminId, "sales-quote", quoteId, { "party.trn": false }), /read-only/);
    assert.throws(() => templates.setDocumentFieldOverrides(businessId, salesEditor, "sales-quote", quoteId, null), /read-only/);
    assert.match(String((await as(adminId, () => setDocumentFieldOverridesAction(businessId, "sales-quote", quoteId, null))).error), /read-only/);
    assert.deepEqual(fieldsOf("sales-quote", quoteId), { "party.trn": false, "lines.vat": false });
  } finally {
    T.setAccountReadOnly(adminId, false, root);
  }
});

// ---------------------------------------------------------------- copies and conversions

test("copies carry the overrides (duplicate, revision, re-issue); conversions (quote → order → invoice) do not", () => {
  const choices = { "lines.discount": false, "party.phone": false };

  // Revision of a quote.
  const quoteId = newQuote("issue");
  templates.setDocumentFieldOverrides(businessId, adminId, "sales-quote", quoteId, choices);
  const revisionId = quotes.createSalesQuoteRevision(businessId, adminId, quoteId);
  assert.deepEqual(fieldsOf("sales-quote", revisionId), choices, "a revision keeps them");

  // Quote → order, order → invoice: the template carries, the choices do not.
  const house = templates.createDocumentTemplate(businessId, adminId, { name: "Carried house" });
  templates.changeDocumentTemplate(businessId, adminId, "sales-quote", revisionId, house);
  const orderId = newOrder({ salesQuoteId: revisionId });
  assert.equal(choice("sales-order", orderId)!.template_id, house);
  assert.equal(choice("sales-order", orderId)!.overrides_json, null);
  templates.setDocumentFieldOverrides(businessId, adminId, "sales-order", orderId, choices);
  const fromOrder = orders.createInvoiceFromSalesOrder(businessId, adminId, orderId, { mode: "remaining" });
  assert.equal(choice("sales-invoice", fromOrder)!.template_id, house);
  assert.equal(choice("sales-invoice", fromOrder)!.overrides_json, null);

  // Duplicate (the action's own steps) and re-issue of an invoice.
  templates.setDocumentFieldOverrides(businessId, adminId, "sales-invoice", fromOrder, { "party.trn": false });
  const duplicateId = invoices.duplicateInvoice(businessId, adminId, fromOrder);
  templates.copyDocumentTemplate(businessId, adminId, "sales-invoice", fromOrder, duplicateId);
  assert.deepEqual(fieldsOf("sales-invoice", duplicateId), { "party.trn": false });
  assert.equal(choice("sales-invoice", duplicateId)!.template_id, house);

  invoices.postInvoice(businessId, adminId, fromOrder);
  const { newInvoiceId } = reissue.reissueInvoice(businessId, adminId, fromOrder, "Wrong address") as { newInvoiceId: string };
  assert.deepEqual(fieldsOf("sales-invoice", newInvoiceId), { "party.trn": false }, "a re-issue keeps them");

  // A copy of a document without choices gets none (and unreadable ones are not copied).
  const plain = invoices.createInvoice(businessId, adminId, plainInvoice(), "draft");
  sqlite.prepare("UPDATE document_template_choices SET overrides_json = '{broken' WHERE document_type = 'sales-invoice' AND document_id = ?").run(plain);
  const plainCopy = invoices.duplicateInvoice(businessId, adminId, plain);
  templates.copyDocumentTemplate(businessId, adminId, "sales-invoice", plain, plainCopy);
  assert.equal(choice("sales-invoice", plainCopy)!.overrides_json, null);
});

// ---------------------------------------------------------------- e-invoice safety

test("a posted invoice with a submitted e-invoice: overrides are saved, and the invoice, its e-invoice and its ledger do not change", () => {
  const invoiceId = invoices.createInvoice(businessId, adminId, plainInvoice(), "post");
  sqlite
    .prepare(`INSERT INTO einvoice_documents (id, source_type, source_id, document_type, uuid, specification_version, status, canonical_json, created_at, updated_at)
      VALUES (?, 'sales_invoice', ?, 'invoice', ?, 'PINT AE 1.0.5', 'Submitted', '{"canonical":true}', ?, ?)`)
    .run(randomUUID(), invoiceId, randomUUID(), today, today);
  const snapshot = () => {
    const hash = (rows: unknown) => createHash("sha1").update(JSON.stringify(rows)).digest("hex");
    return {
      invoice: hash(sqlite.prepare("SELECT * FROM sales_invoices WHERE id = ?").get(invoiceId)),
      lines: hash(sqlite.prepare("SELECT * FROM sales_invoice_lines WHERE invoice_id = ? ORDER BY rowid").all(invoiceId)),
      einvoice: hash(sqlite.prepare("SELECT * FROM einvoice_documents WHERE source_id = ?").all(invoiceId)),
      journal: hash(sqlite.prepare("SELECT * FROM journal_entries ORDER BY rowid").all()),
      journalLines: hash(sqlite.prepare("SELECT * FROM journal_lines ORDER BY rowid").all()),
    };
  };
  const before = snapshot();
  // The lock is real: the invoice row itself cannot be changed.
  assert.throws(() => sqlite.prepare("UPDATE sales_invoices SET reference = 'X' WHERE id = ?").run(invoiceId));

  templates.setDocumentFieldOverrides(businessId, adminId, "sales-invoice", invoiceId, { "party.trn": false, "lines.discount": false });
  assert.deepEqual(fieldsOf("sales-invoice", invoiceId), { "party.trn": false, "lines.discount": false });
  templates.setDocumentFieldOverrides(businessId, adminId, "sales-invoice", invoiceId, null);
  assert.equal(choice("sales-invoice", invoiceId)!.overrides_json, null);
  assert.deepEqual(snapshot(), before);
  assert.deepEqual(activity(invoiceId).filter((s) => s.startsWith("PDF fields")), ["PDF fields changed: Customer TRN hidden; Discount column hidden", "PDF fields reset to template"]);
});

// ---------------------------------------------------------------- the template stamp, and custom HTML templates

test("the base stamp follows the template's settings only: renaming or changing where it is used is not a change", () => {
  const quoteId = newQuote();
  const house = templates.createDocumentTemplate(businessId, adminId, { name: "Stamped house" });
  templates.changeDocumentTemplate(businessId, adminId, "sales-quote", quoteId, house);
  templates.setDocumentFieldOverrides(businessId, adminId, "sales-quote", quoteId, { "lines.discount": false });
  const stamp = () => templates.getDocumentFieldOverrides(businessId, adminId, "sales-quote", quoteId).templateStamp;
  const base = () => JSON.parse(choice("sales-quote", quoteId)!.overrides_json!).base.templateStamp;
  assert.equal(base(), stamp());
  templates.renameDocumentTemplate(businessId, adminId, house, "Stamped house renamed");
  templates.setTemplateDocumentTypes(businessId, adminId, house, ["sales-quote", "sales-order"]);
  assert.equal(stamp(), base(), "rename and Used for leave it");
  const settings = templates.getDocumentTemplate(businessId, adminId, house)!.settings;
  templates.saveDocumentTemplateSettings(businessId, adminId, house, { ...settings, primaryColor: "#123456" });
  assert.notEqual(stamp(), base(), "a saved change is a change");
});

test("a custom HTML template has no fields: setting choices is refused and keeps the stored ones; a reset still clears them", async () => {
  const quoteId = newQuote();
  templates.setDocumentFieldOverrides(businessId, adminId, "sales-quote", quoteId, { "party.trn": false });
  const html = templates.createDocumentTemplate(businessId, adminId, { name: "Field-less HTML", preset: "custom-html" });
  templates.changeDocumentTemplate(businessId, adminId, "sales-quote", quoteId, html);
  assert.throws(() => templates.setDocumentFieldOverrides(businessId, adminId, "sales-quote", quoteId, { "party.trn": true }), /custom HTML/);
  assert.match(String((await as(adminId, () => setDocumentFieldOverridesAction(businessId, "sales-quote", quoteId, { "lines.vat": false }))).error), /custom HTML/);
  assert.deepEqual(fieldsOf("sales-quote", quoteId), { "party.trn": false }, "kept for when another template is chosen");
  // Back on a page template they apply again.
  templates.changeDocumentTemplate(businessId, adminId, "sales-quote", quoteId, templates.BUILTIN_TEMPLATE_ID);
  assert.ok(JSON.stringify(templates.getDocumentTemplateSettings(businessId, adminId, "sales-quote", quoteId).layout).includes('"showTrn":false'));
  templates.changeDocumentTemplate(businessId, adminId, "sales-quote", quoteId, html);
  templates.setDocumentFieldOverrides(businessId, adminId, "sales-quote", quoteId, null);
  assert.equal(choice("sales-quote", quoteId)!.overrides_json, null);
});

// ---------------------------------------------------------------- print options (row height, spare space)

test("print options per document: stored alone, pruned against the template, logged, kept when fields change, copied with copies only", async () => {
  const optionsOf = (type: string, id: string) => templates.getDocumentFieldOverrides(businessId, adminId, type, id).overrides?.options ?? null;
  const quoteId = newQuote("issue");
  // The template's own values, for the popover.
  assert.deepEqual(templates.getDocumentFieldOverrides(businessId, adminId, "sales-quote", quoteId).templateOptions, { rowHeight: "normal", pageFill: "none" });
  templates.setDocumentFieldOverrides(businessId, adminId, "sales-quote", quoteId, null, { rowHeight: "roomy", pageFill: "lines" });
  assert.deepEqual(optionsOf("sales-quote", quoteId), { rowHeight: "roomy", pageFill: "lines" });
  assert.deepEqual(fieldsOf("sales-quote", quoteId), {}, "options alone: no fields");
  const printing = templates.getDocumentTemplateSettings(businessId, adminId, "sales-quote", quoteId);
  assert.deepEqual([printing.rowHeight, printing.pageFill], ["roomy", "lines"]);
  assert.equal(activity(quoteId).at(-1), "PDF fields changed: Row height: Roomy; Spare space: In the line table");

  // Fields changed without options (older callers): the stored options stay.
  templates.setDocumentFieldOverrides(businessId, adminId, "sales-quote", quoteId, { "party.phone": false });
  assert.deepEqual([fieldsOf("sales-quote", quoteId), optionsOf("sales-quote", quoteId)], [{ "party.phone": false }, { rowHeight: "roomy", pageFill: "lines" }]);
  // Values equal to the template's are not stored; unknown options and values are dropped (never thrown).
  templates.setDocumentFieldOverrides(businessId, adminId, "sales-quote", quoteId, { "party.phone": false }, { rowHeight: "normal", pageFill: "footer", giant: "yes" } as never);
  assert.deepEqual(optionsOf("sales-quote", quoteId), { pageFill: "footer" });
  assert.equal(activity(quoteId).at(-1), "PDF fields changed: Row height as template; Spare space: Above the footer");
  templates.setDocumentFieldOverrides(businessId, adminId, "sales-quote", quoteId, { "party.phone": false }, { rowHeight: "giant" } as never);
  assert.equal(optionsOf("sales-quote", quoteId), null, "a bad value is no choice");
  // The action refuses what the form cannot send.
  assert.match(String((await as(adminId, () => setDocumentFieldOverridesAction(businessId, "sales-quote", quoteId, null, { rowHeight: "giant" } as never))).error), /./);
  assert.match(String((await as(adminId, () => setDocumentFieldOverridesAction(businessId, "sales-quote", quoteId, null, { margin: "10" } as never))).error), /./);
  assert.equal((await as(adminId, () => setDocumentFieldOverridesAction(businessId, "sales-quote", quoteId, null, { pageFill: "lines" }))).error, undefined);
  assert.deepEqual([fieldsOf("sales-quote", quoteId), optionsOf("sales-quote", quoteId)], [{}, { pageFill: "lines" }], "the action sends the whole state");

  // A template with roomy rows: a document's "normal" is a difference and is stored.
  const roomy = templates.createDocumentTemplate(businessId, adminId, { name: "Roomy rows" });
  const roomySettings = templates.getDocumentTemplate(businessId, adminId, roomy)!.settings;
  templates.saveDocumentTemplateSettings(businessId, adminId, roomy, { ...roomySettings, rowHeight: "roomy" });
  const other = newQuote("issue");
  templates.changeDocumentTemplate(businessId, adminId, "sales-quote", other, roomy);
  assert.deepEqual(templates.getDocumentFieldOverrides(businessId, adminId, "sales-quote", other).templateOptions, { rowHeight: "roomy", pageFill: "none" });
  templates.setDocumentFieldOverrides(businessId, adminId, "sales-quote", other, null, { rowHeight: "normal" });
  assert.deepEqual(optionsOf("sales-quote", other), { rowHeight: "normal" });
  assert.equal(templates.getDocumentTemplateSettings(businessId, adminId, "sales-quote", other).rowHeight, undefined, "normal prints as unset");

  // A revision copies them; an order made from the quote does not.
  const revisionId = quotes.createSalesQuoteRevision(businessId, adminId, quoteId);
  assert.deepEqual(optionsOf("sales-quote", revisionId), { pageFill: "lines" });
  const orderId = newOrder({ salesQuoteId: revisionId });
  assert.equal(choice("sales-order", orderId)!.overrides_json, null);
  // Duplicate of an invoice copies them too.
  const invoiceId = invoices.createInvoice(businessId, adminId, plainInvoice(), "draft");
  templates.setDocumentFieldOverrides(businessId, adminId, "sales-invoice", invoiceId, null, { rowHeight: "compact" });
  const duplicateId = invoices.duplicateInvoice(businessId, adminId, invoiceId);
  templates.copyDocumentTemplate(businessId, adminId, "sales-invoice", invoiceId, duplicateId);
  assert.deepEqual(optionsOf("sales-invoice", duplicateId), { rowHeight: "compact" });

  // Reset clears fields and options.
  templates.setDocumentFieldOverrides(businessId, adminId, "sales-quote", quoteId, null, null);
  assert.equal(choice("sales-quote", quoteId)!.overrides_json, null);
  assert.equal(activity(quoteId).at(-1), "PDF fields reset to template");

  // Custom HTML: no options either.
  const html = templates.createDocumentTemplate(businessId, adminId, { name: "Option-less HTML", preset: "custom-html" });
  templates.changeDocumentTemplate(businessId, adminId, "sales-quote", quoteId, html);
  assert.throws(() => templates.setDocumentFieldOverrides(businessId, adminId, "sales-quote", quoteId, null, { pageFill: "lines" }), /custom HTML/);
  assert.deepEqual(templates.getDocumentFieldOverrides(businessId, adminId, "sales-quote", quoteId).templateOptions, {});
});
