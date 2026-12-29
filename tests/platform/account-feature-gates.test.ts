import test from "node:test";
import assert from "node:assert/strict";
import { AsyncLocalStorage } from "node:async_hooks";
import { randomUUID } from "node:crypto";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

// Account features (system v13) switched off by the platform admin: each gate
// refuses on the server, for everyone in the account, while what was already
// made keeps working (stored print fields, HTML templates, sent emails).

Object.assign(process.env, {
  ERP_DATA_DIR: mkdtempSync(path.join(tmpdir(), "account-feature-gates-")),
  BETTER_AUTH_SECRET: "account-feature-gates-secret-account-feature-gates-0123456789",
  NODE_ENV: "test",
  GEMINI_API_KEY: "test-key",
  GEMINI_MODEL: "gemini-test-main",
});
// Business emails go to the development log driver: never a real mail server.
for (const key of ["SMTP_HOST", "SMTP_PORT", "SMTP_USER", "SMTP_PASS", "SMTP_FROM", "SMTP_SECURE"]) delete process.env[key];

// Server actions and page guards read the session through next/headers: run them inside a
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
const B = await import("../../src/core/businesses/business-service");
const M = await import("../../src/core/permissions/membership-service");
const P = await import("../../src/core/permissions/permissions");
const { requireAccountFeature } = await import("../../src/core/permissions/require-module");
const templates = await import("../../src/modules/document-templates/template-service");
const { getDocumentViewData } = await import("../../src/modules/document-templates/document-data-extractor");
const { composeHtmlTemplate } = await import("../../src/modules/document-templates/html-templates/render");
const quotes = await import("../../src/modules/sales-quotes/quote-service");
const { createCustomer } = await import("../../src/modules/customers/customer-service");
const { sendEmail, listSentEmails } = await import("../../src/modules/email/email-service");
const { sendDocumentEmail } = await import("../../src/modules/email/document-email-send");
const { verifyAndSendTestEmail } = await import("../../src/modules/email/email-settings-service");
const EmailActions = await import("../../src/modules/email/actions");
const { sendTestEmailAction } = await import("../../src/modules/email/email-settings-actions");
const scans = await import("../../src/modules/bill-scans/bill-scan-service");
const { getSetupChecklist } = await import("../../src/modules/onboarding/setup-checklist-service");
const { getBusinessTodayIso } = await import("../../src/core/format");
const { ACCOUNT_FEATURE_OFF_MESSAGE, allAccountFeatures, resolveAccountFeatures } = await import("../../src/core/permissions/account-features");
const ForbiddenPage = (await import("../../src/app/b/[businessId]/forbidden/page")).default;
const { PermissionDenied } = await import("../../src/components/permission-denied");
const { getVisibleSettingsGroups, getFlatSettingsItems } = await import("../../src/modules/settings/settings-registry");
const { isNavItemAllowed, primaryNav } = await import("../../src/components/app-shell/nav-items");
const { resolveDefaultLandingPath } = await import("../../src/components/app-shell/nav-customization");

const seeded = await seedDemoData();
const businessId = seeded.business.id;
const ownerId = seeded.admin.id;
const { sqlite } = getBusinessDb(businessId, ownerId);
// A platform admin (setup is already complete once the demo seed has made users).
const sa = { userId: `root-${randomUUID().slice(0, 8)}` };
{
  const now = new Date();
  getSystemDb().insert(users).values({ id: sa.userId, name: "Root", email: "root@gates.test", emailVerified: true, createdAt: now, updatedAt: now, isSuperAdmin: true, status: "active" }).run();
}

const ALL = ["view", "create", "edit", "delete", "post", "approve", "export"];
const admin = await M.createAndAddBusinessUser(businessId, ownerId, { name: "Admin", email: "admin@gates.test", password: "password123", role: "administrator" });
const staff = await M.createAndAddBusinessUser(businessId, ownerId, { name: "Staff", email: "staff@gates.test", password: "password123", modules: ["sales"] });
getSystemSqlite().prepare("UPDATE business_memberships SET modules_json = ? WHERE business_id = ? AND user_id = ?").run(JSON.stringify({ sales: ALL }), businessId, staff.userId);
const team = [["owner", ownerId], ["administrator", admin.userId], ["staff", staff.userId]] as const;

/** The account holder's stored overrides, as the platform admin saves them. */
const setFeatures = (features: Record<string, boolean> | null) =>
  getSystemSqlite().prepare(`UPDATE "user" SET account_features_json = ? WHERE id = ?`).run(features ? JSON.stringify(features) : null, ownerId);
const off = (key: string) => setFeatures({ [key]: false });
const FEATURE_OFF = /FEATURE_NOT_ENABLED/;

const today = getBusinessTodayIso();
const vat5 = (sqlite.prepare("SELECT id FROM tax_codes WHERE rate_basis_points = 500 AND direction IN ('sales','both') AND is_active = 1 LIMIT 1").get() as { id: string }).id;
const customerId = createCustomer(businessId, ownerId, { name: "Feature Gates LLC", email: "customer@gates.test", isActive: true }) as unknown as string;
const newQuote = () =>
  quotes.saveSalesQuote(businessId, ownerId, { customerId, date: today, lines: [{ description: "Fit-out", quantity: "2", unitPrice: "1500", discountType: "none", discountValue: "0", taxCodeId: vat5 }] } as never, "draft");

const origin = getTrustedOrigins()[0] ?? "http://localhost:3000";
let signedIn: string | null = null;
(auth.api as unknown as { getSession: () => Promise<unknown> }).getSession = async () =>
  signedIn ? { user: { id: signedIn, name: signedIn, email: `${signedIn}@gates.test`, status: "active" }, session: { id: "s", userId: signedIn } } : null;
function as<T>(userId: string, fn: () => Promise<T>): Promise<T> {
  signedIn = userId;
  const workStore = { route: "/test", incrementalCache: {}, forceStatic: false, dynamicShouldError: false };
  const requestStore = { type: "request", phase: "action", headers: new Headers({ origin }) };
  return workAsyncStorage.run(workStore as never, () => workUnitAsyncStorage.run(requestStore as never, fn));
}
/** Where a page guard sends the person (the redirect's URL), or null when it lets them in. */
async function guardRedirect(userId: string, key: Parameters<typeof requireAccountFeature>[1]) {
  try {
    await as(userId, () => requireAccountFeature(businessId, key));
    return null;
  } catch (error) {
    const digest = String((error as { digest?: unknown }).digest ?? "");
    if (!digest.startsWith("NEXT_REDIRECT")) throw error;
    return digest.split(";")[2] ?? digest;
  }
}

test.afterEach(() => setFeatures(null));

// ---------------------------------------------------------------- menus and the plan page

test("settings and menus leave out what a feature that is off covers; unknown or absent features count as on", () => {
  const ids = (features?: Parameters<typeof getFlatSettingsItems>[0]["features"]) =>
    getFlatSettingsItems({ businessId: "b", isAdmin: true, features }).map((item) => item.id);
  for (const features of [undefined, allAccountFeatures()]) {
    assert.ok(ids(features).includes("email") && ids(features).includes("email-templates") && ids(features).includes("bill-reading"));
  }
  const without = ids(resolveAccountFeatures(JSON.stringify({ "email.send_documents": false, "purchases.bill_scanning": false })));
  for (const id of ["email-connection", "email-signature", "email-templates", "bill-reading"]) assert.ok(!without.includes(id), id);
  assert.ok(without.includes("email") && without.includes("sent-emails"), "Email stays for its Sent emails tab");
  // The rest of those pages stays: Document defaults keeps its other tabs.
  for (const id of ["form-defaults", "numbering", "document-templates", "profile"]) assert.ok(without.includes(id), id);
  // With emailing off, Email stays in Settings for its Sent emails history; the other email tabs go.
  const documents = getVisibleSettingsGroups({ businessId: "b", features: { "email.send_documents": false } }).find((group) => group.id === "documents")!;
  assert.ok(documents.items.some((item) => item.id === "email"), "Email stays listed");
  // An account without purchases has bill scanning off through its modules.
  assert.ok(!ids(resolveAccountFeatures(null, ["sales", "settings"])).includes("bill-reading"));

  // Menu items: an item with a feature is left out only while that feature is off.
  const item = { label: "Scan", path: "/purchases/scan", icon: primaryNav[0]!.items[0]!.icon, module: "purchases" as const, feature: "purchases.bill_scanning" as const };
  assert.equal(isNavItemAllowed(item, ["purchases"], allAccountFeatures()), true);
  assert.equal(isNavItemAllowed(item, ["purchases"], undefined), true);
  assert.equal(isNavItemAllowed(item, ["purchases"], { "purchases.bill_scanning": false }), false);
  assert.equal(isNavItemAllowed(item, ["sales"], allAccountFeatures()), false, "the module still counts");
  // Sent emails moved out of the menu into Settings › Email; the landing page is unchanged.
  assert.ok(!primaryNav.flatMap((group) => group.items).some((entry) => entry.path === "/emails"));
  assert.equal(resolveDefaultLandingPath([], new Set(["sales"]), { "email.send_documents": false }), "/overview");
});

/** The text of a rendered element tree (PermissionDenied rendered in place). */
function textOf(node: unknown): string {
  if (node === null || node === undefined || typeof node === "boolean") return "";
  if (typeof node === "string" || typeof node === "number") return String(node);
  if (Array.isArray(node)) return node.map(textOf).join("");
  const element = node as { type?: unknown; props?: { children?: unknown } };
  if (element.type === PermissionDenied) return textOf((element.type as (props: unknown) => unknown)(element.props));
  return textOf(element.props?.children);
}

test("the plan page names a feature that is off, and does not claim one that is on", async () => {
  const page = (feature: string) =>
    as(staff.userId, () => ForbiddenPage({ params: Promise.resolve({ businessId }), searchParams: Promise.resolve({ feature }) }));
  off("email.send_documents");
  const text = textOf(await page("email.send_documents"));
  assert.match(text, /isn't turned on for your account/);
  assert.match(text, /Email documents isn't turned on for your account\./);
  assert.doesNotMatch(text, /have the right/);
  // A feature that is on, or a made-up one, is not called "not in your plan".
  assert.doesNotMatch(textOf(await page("pdf.print_fields")), /isn't turned on for your account/);
  assert.doesNotMatch(textOf(await page("made.up")), /isn't turned on for your account/);
});

// ---------------------------------------------------------------- page guard

test("the page guard lets everyone in while a feature is on and sends them to the plan page while it is off", async () => {
  for (const [, userId] of team) assert.equal(await guardRedirect(userId, "email.send_documents"), null);
  off("email.send_documents");
  for (const [label, userId] of [...team, ["platform admin", sa.userId] as const]) {
    assert.equal(await guardRedirect(userId, "email.send_documents"), `/b/${businessId}/forbidden?feature=email.send_documents`, label);
    assert.equal(await guardRedirect(userId, "pdf.print_fields"), null, `${label}: other features stay on`);
  }
});

// ---------------------------------------------------------------- pdf.print_fields

test("print fields: setting a document's fields is refused while off, a reset is allowed and stored choices keep printing", () => {
  const kept = newQuote();
  const reset = newQuote();
  templates.setDocumentFieldOverrides(businessId, ownerId, "sales-quote", kept, { "party.trn": false, "lines.discount": false });
  templates.setDocumentFieldOverrides(businessId, ownerId, "sales-quote", reset, { "party.trn": false });

  off("pdf.print_fields");
  for (const [label, userId] of team) {
    assert.throws(() => templates.setDocumentFieldOverrides(businessId, userId, "sales-quote", kept, { "party.trn": true }), FEATURE_OFF, label);
  }
  // A choice equal to the template is still a choice: refused, nothing changes.
  assert.throws(() => templates.setDocumentFieldOverrides(businessId, ownerId, "sales-quote", kept, { "party.trn": false }), FEATURE_OFF);
  assert.deepEqual(templates.getDocumentFieldOverrides(businessId, ownerId, "sales-quote", kept).overrides?.fields, { "party.trn": false, "lines.discount": false });

  // What was stored still prints: the document's settings have the choices applied.
  const view = getDocumentViewData(businessId, ownerId, "Demo", "AED", "sales-quote", kept);
  const layout = JSON.stringify(view.settings.layout);
  assert.ok(layout.includes('"showTrn":false') && layout.includes('"showDiscount":false'), "stored choices still applied");

  // Back to the template: null and "no choices" are both allowed.
  templates.setDocumentFieldOverrides(businessId, staff.userId, "sales-quote", reset, null);
  assert.equal(templates.getDocumentFieldOverrides(businessId, ownerId, "sales-quote", reset).overrides, null);
  templates.setDocumentFieldOverrides(businessId, ownerId, "sales-quote", kept, {});
  assert.equal(templates.getDocumentFieldOverrides(businessId, ownerId, "sales-quote", kept).overrides, null);
  // A document with nothing recorded: a reset is a no-op, not a refusal.
  assert.doesNotThrow(() => templates.setDocumentFieldOverrides(businessId, ownerId, "sales-quote", newQuote(), null));
});

// ---------------------------------------------------------------- pdf.advanced_editor

test("advanced editor: no new or copied HTML templates and no saving HTML while off; existing ones keep printing", async () => {
  const htmlId = templates.createDocumentTemplate(businessId, ownerId, { name: "Gate HTML", preset: "custom-html" });
  const marker = "GATE-HTML-MARKER";
  const html = { ...templates.getDocumentTemplate(businessId, ownerId, htmlId)!.settings, customHtml: `<html><body><h1>${marker} {{invoiceNumber}}</h1></body></html>` };
  templates.saveDocumentTemplateSettings(businessId, ownerId, htmlId, html);
  const layoutId = templates.createDocumentTemplate(businessId, ownerId, { name: "Gate layout", preset: "modern" });
  const quoteId = newQuote();
  templates.changeDocumentTemplate(businessId, ownerId, "sales-quote", quoteId, htmlId);

  off("pdf.advanced_editor");
  for (const [label, userId] of [["owner", ownerId], ["administrator", admin.userId]] as const) {
    assert.throws(() => templates.createDocumentTemplate(businessId, userId, { name: "New HTML", preset: "custom-html" }), FEATURE_OFF, `${label}: new HTML template`);
    assert.throws(() => templates.createDocumentTemplate(businessId, userId, { name: "HTML copy", copyFromId: htmlId }), FEATURE_OFF, `${label}: copy of an HTML template`);
    assert.throws(() => templates.saveDocumentTemplateSettings(businessId, userId, htmlId, html), FEATURE_OFF, `${label}: saving HTML`);
  }
  // Turning a page template into HTML is refused too; nothing was stored.
  const page = templates.getDocumentTemplate(businessId, ownerId, layoutId)!.settings;
  assert.throws(() => templates.saveDocumentTemplateSettings(businessId, ownerId, layoutId, { ...page, templateType: "custom-html", customHtml: "<p>x</p>" }), FEATURE_OFF);
  assert.equal(templates.getDocumentTemplate(businessId, ownerId, layoutId)!.settings.templateType, "layout");
  assert.equal(templates.listTemplates(businessId, ownerId).filter((t) => t.layout === "custom-html").length, 1, "no HTML template was added");

  // Page templates (Advanced layouts included) stay editable in Simple, and new page templates can be made.
  assert.doesNotThrow(() => templates.saveDocumentTemplateSettings(businessId, ownerId, layoutId, page));
  const fresh = templates.createDocumentTemplate(businessId, ownerId, { name: "Fresh page", preset: "classic" });
  assert.doesNotThrow(() => templates.createDocumentTemplate(businessId, ownerId, { name: "Fresh copy", copyFromId: fresh }));
  // Managing the HTML template is not editing its code: renaming it still works.
  assert.doesNotThrow(() => templates.renameDocumentTemplate(businessId, ownerId, htmlId, "Gate HTML (kept)"));

  // The HTML template still prints its stored code.
  const settings = templates.getDocumentTemplateSettings(businessId, ownerId, "sales-quote", quoteId);
  assert.equal(settings.templateType, "custom-html");
  const view = getDocumentViewData(businessId, ownerId, "Demo", "AED", "sales-quote", quoteId);
  assert.match(composeHtmlTemplate(settings.customHtml ?? "", view.data, settings), new RegExp(marker));
  const { generateDocumentPdf } = await import("../../src/modules/document-templates/pdf-service");
  const { pdf } = await generateDocumentPdf(businessId, ownerId, "Demo", "AED", "sales-quote", quoteId);
  assert.equal(Buffer.from(pdf).subarray(0, 5).toString(), "%PDF-");

  // Switched back on: editing HTML works again.
  setFeatures(null);
  assert.doesNotThrow(() => templates.saveDocumentTemplateSettings(businessId, ownerId, htmlId, html));
});

// ---------------------------------------------------------------- email.send_documents

const mail = (subject: string) => ({
  from: { name: "Gates", email: "gates@local.test" },
  to: [{ name: "Client", email: "client@gates.test" }],
  subject,
  bodyHtml: "<p>Invoice attached.</p>",
  relatedEntityType: "sales_invoice" as const,
  relatedDocumentNumber: "INV-GATE",
});
const sentCount = (id: string, user: string) => listSentEmails(id, user).length;

test("email: business emails are refused for the owner, an administrator and staff while off; another account still sends", async () => {
  // On: the log driver accepts it.
  assert.equal((await sendEmail(businessId, ownerId, mail("Before"))).status, "sent");

  const other = await T.createTenantAccount({ name: "Other", email: "other@gates.test", password: "password123", maxBusinesses: 2, maxUsers: 5 }, sa.userId);
  const otherBusiness = B.createBusiness({ name: "Other Co", country: "AE", currency: "AED", financialYearStartMonth: 1 } as never, other.id);

  off("email.send_documents");
  const before = sentCount(businessId, ownerId);
  for (const [label, userId] of team) {
    await assert.rejects(sendEmail(businessId, userId, mail(`Refused ${label}`)), FEATURE_OFF, label);
  }
  // A test message from Settings → Email is a business email too (service and action).
  await assert.rejects(verifyAndSendTestEmail(businessId, ownerId, { recipient: "test@gates.test", smtpHost: "127.0.0.1", smtpPort: 19999 }), FEATURE_OFF);
  const action = await as(ownerId, () => sendTestEmailAction(businessId, { recipient: "test@gates.test", smtpHost: "127.0.0.1", smtpPort: 19999 }));
  assert.equal((action as { error?: string }).error, ACCOUNT_FEATURE_OFF_MESSAGE, "plain message, no internal code");
  // The compose window's send path answers with the plan message before making any PDF.
  const quoteId = newQuote();
  const composed = await sendDocumentEmail(
    { userId: staff.userId, userEmail: "staff@gates.test", businessName: "Demo", businessCurrency: "AED" },
    businessId, "sales-quote", quoteId, "QUO-GATE", { to: "client@gates.test", subject: "Quote", messageHtml: "<p>Hello</p>", attachPdf: true },
  );
  assert.equal(composed.error, ACCOUNT_FEATURE_OFF_MESSAGE);
  assert.equal(sentCount(businessId, ownerId), before, "nothing was recorded as sent");

  // Nobody in another account is affected.
  assert.equal((await sendEmail(otherBusiness.id, other.id, mail("Other account"))).status, "sent");

  // The Sent emails history stays readable.
  assert.ok(listSentEmails(businessId, ownerId).some((row) => row.subject === "Before"));
});

test("email: a batch of invoices (mixed: with and without an email address) sends nothing while off, with one plain reason", async () => {
  const invoices = (sqlite.prepare("SELECT id FROM sales_invoices LIMIT 3").all() as { id: string }[]).map((row) => row.id);
  assert.ok(invoices.length > 0, "the demo business has invoices");
  const mixed = [...invoices, randomUUID()];
  off("email.send_documents");
  const before = sentCount(businessId, ownerId);
  const result = await as(ownerId, () => EmailActions.batchSendDocumentEmailsAction(businessId, "sales-invoice", mixed));
  assert.equal(result.sentCount, 0);
  assert.equal(result.failedCount, mixed.length);
  assert.ok(result.errors.every((error) => error.error === ACCOUNT_FEATURE_OFF_MESSAGE));
  assert.equal(sentCount(businessId, ownerId), before);
});

test("email: the setup checklist drops 'Connect your email' while off", () => {
  assert.ok(getSetupChecklist(businessId, ownerId).steps.some((step) => step.key === "email"));
  off("email.send_documents");
  const checklist = getSetupChecklist(businessId, ownerId);
  assert.ok(!checklist.steps.some((step) => step.key === "email"));
  assert.equal(checklist.requiredCount, checklist.steps.filter((step) => !step.optional).length);
});

// ---------------------------------------------------------------- purchases.bill_scanning

const realFetch = globalThis.fetch;
const pdfFile = () => new File([Buffer.from("%PDF-1.4\n% test bill\n")], "bill.pdf", { type: "application/pdf" });

test("bill scanning: Upload bill is not offered and is refused before Gemini is called; turning the setting on is refused, off is allowed", async (t) => {
  const calls: string[] = [];
  globalThis.fetch = (async (url: string | URL) => {
    calls.push(String(url));
    return new Response("{}", { status: 500 });
  }) as typeof fetch;
  t.after(() => { globalThis.fetch = realFetch; });

  scans.setBillReadingEnabled(businessId, ownerId, true);
  assert.equal(scans.getBillReadingSettings(businessId, ownerId).available, true);

  off("purchases.bill_scanning");
  const settings = scans.getBillReadingSettings(businessId, ownerId);
  assert.equal(settings.available, false, "no Upload bill button");
  assert.equal(settings.enabled, true, "the business's own setting is kept");
  for (const [label, userId] of [["owner", ownerId], ["administrator", admin.userId]] as const) {
    await assert.rejects(scans.uploadAndReadBill(businessId, userId, pdfFile()), FEATURE_OFF, label);
    assert.throws(() => scans.setBillReadingEnabled(businessId, userId, true), FEATURE_OFF, `${label}: turning it on`);
  }
  assert.equal(calls.length, 0, "Gemini was never called");
  scans.setBillReadingEnabled(businessId, ownerId, false);
  assert.equal(scans.getBillReadingSettings(businessId, ownerId).enabled, false);
});

test("bill scanning: an account without the purchases module has it off even with no stored override", async () => {
  scans.setBillReadingEnabled(businessId, ownerId, true);
  T.updateTenantModules(ownerId, P.moduleKeys.filter((key) => key !== "purchases"), sa.userId);
  try {
    assert.equal(P.hasAccountFeature(businessId, ownerId, "purchases.bill_scanning"), false);
    assert.equal(scans.getBillReadingSettings(businessId, ownerId).available, false);
    await assert.rejects(scans.uploadAndReadBill(businessId, ownerId, pdfFile()), /FEATURE_NOT_ENABLED|PERMISSION_DENIED/);
    assert.equal(await guardRedirect(ownerId, "purchases.bill_scanning"), `/b/${businessId}/forbidden?feature=purchases.bill_scanning`);
  } finally {
    T.updateTenantModules(ownerId, [...P.moduleKeys], sa.userId);
    scans.setBillReadingEnabled(businessId, ownerId, false);
  }
});
