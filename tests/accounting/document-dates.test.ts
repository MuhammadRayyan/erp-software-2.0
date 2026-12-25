import assert from "node:assert/strict";
import test from "node:test";
import Database from "better-sqlite3";

// "Dates on documents" (Settings → Business profile) decides how documents,
// statements and emails write a date. Screens keep "23 Dec 2026".

const { seedDemoData } = await import("../../src/core/db/seed");
const { getBusinessDb } = await import("../../src/core/db/business");
const { businessMigrations } = await import("../../src/core/db/business-migrations");
const { formatDate } = await import("../../src/core/format");
const { updateLocalization } = await import("../../src/modules/business-profile/business-profile-service");
const { getDocumentViewData } = await import("../../src/modules/document-templates/document-data-extractor");
const { buildDocumentEmailContext, buildDocumentEmailDefaults } = await import("../../src/modules/email/email-defaults");

const seeded = await seedDemoData();
const b = seeded.business.id;
const u = seeded.admin.id;
const { sqlite } = getBusinessDb(b, u);
const invoice = sqlite.prepare("SELECT id, customer_id, invoice_date, due_date FROM sales_invoices WHERE document_status = 'posted' LIMIT 1").get() as { id: string; customer_id: string; invoice_date: string; due_date: string };
const printed = () => getDocumentViewData(b, u, "Demo", "AED", "sales-invoice", invoice.id).data;
const mailed = () => {
  const source = { currencyCode: "AED", documentNumber: "INV-1", documentDate: "2026-12-05", dueDate: "2026-12-31", partyName: "Ann", totalMinor: 100, balanceMinor: 100, documentStatus: "posted" };
  return buildDocumentEmailDefaults(buildDocumentEmailContext("Demo", "Invoice", source, "a@example.com"), "a@example.com", { businessId: b, userId: u }).messageHtml;
};

test("documents look as before until another format is chosen, then everything sent follows it", () => {
  assert.equal(printed().invoiceDate, formatDate(invoice.invoice_date));
  assert.match(mailed(), /31 Dec 2026/);
  updateLocalization(b, u, { dateFormat: "DD/MM/YYYY", financialYearStartMonth: 1 });
  const slashes = (iso: string) => iso.split("-").reverse().join("/");
  assert.equal(printed().invoiceDate, slashes(invoice.invoice_date));
  assert.equal(printed().dueDate, slashes(invoice.due_date));
  assert.match(mailed(), /31\/12\/2026/);
  const statement = getDocumentViewData(b, u, "Demo", "AED", "customer-statement", invoice.customer_id, { fromDate: "2026-01-01", toDate: "2026-12-31" }).data;
  assert.equal(statement.references?.find((row) => row.label === "Period")?.value, "01/01/2026 – 31/12/2026");
  assert.ok(statement.statement!.currencies[0].rows.every((row) => /^\d\d\/\d\d\/\d{4}$/.test(row.date)));
});

test("every format, and the UAE day of a time late in the evening", () => {
  const written = (["DD MMM YYYY", "DD/MM/YYYY", "YYYY-MM-DD", "MM/DD/YYYY"] as const).map((format) => formatDate("2026-12-31T20:30:00.000Z", format));
  assert.deepEqual(written, ["01 Jan 2027", "01/01/2027", "2027-01-01", "01/01/2027"]);
  assert.equal(formatDate(null, "DD/MM/YYYY"), "—");
});

test("v90 keeps the look of documents: only the old default, which did nothing, is replaced", () => {
  const db = new Database(":memory:");
  db.exec("CREATE TABLE business_profile (id TEXT, date_format TEXT); INSERT INTO business_profile VALUES ('a', 'DD/MM/YYYY'), ('b', 'YYYY-MM-DD')");
  businessMigrations.find((migration) => migration.version === 90)!.up(db);
  assert.deepEqual(db.prepare("SELECT date_format FROM business_profile ORDER BY id").pluck().all(), ["DD MMM YYYY", "YYYY-MM-DD"]);
});
