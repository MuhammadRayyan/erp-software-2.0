import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";

// Receipts, payments, payslips and statements on the business's PDF templates:
// what each prints, the template and fields chosen per document, and the
// statement's table across pages. ERP_PDF_OUT=<dir> keeps the PDFs to look at.

Object.assign(process.env, {
  ERP_DATA_DIR: mkdtempSync(path.join(tmpdir(), "modern-erp-settlement-pdfs-")),
  BETTER_AUTH_SECRET: "settlement-pdfs-test-secret",
  NODE_ENV: "test",
});

const { seedDemoData } = await import("../../src/core/db/seed");
const { getBusinessDb } = await import("../../src/core/db/business");
const { createCustomer } = await import("../../src/modules/customers/customer-service");
const { createSupplier } = await import("../../src/modules/suppliers/supplier-service");
const { createInvoice } = await import("../../src/modules/sales-invoices/invoice-service");
const { savePurchaseInvoice } = await import("../../src/modules/purchase-invoices/purchase-invoice-service");
const { createReceipt, voidReceipt } = await import("../../src/modules/receipts/receipt-service");
const { createSupplierPayment } = await import("../../src/modules/supplier-payments/supplier-payment-service");
const { createCustomerRefund } = await import("../../src/modules/settlement/party-credit-service");
const { saveExchangeRate } = await import("../../src/modules/currency/exchange-rate");
const payroll = await import("../../src/modules/payroll/services/payroll-service");
const { getDocumentViewData } = await import("../../src/modules/document-templates/document-data-extractor");
const { generateDocumentPdf } = await import("../../src/modules/document-templates/pdf-service");
const { renderStatementPdf } = await import("../../src/modules/document-templates/template-registry");
const { renderStatementHtml } = await import("../../src/modules/document-templates/layout/statement-page");
const { renderLayoutDocument } = await import("../../src/modules/document-templates/layout/layout-html");
const { onPage, pageLayoutOf } = await import("../../src/modules/document-templates/layout/page-layout");
const { composeHtmlTemplate, pdfPageCount } = await import("../../src/modules/document-templates/html-templates/render");
const { applyFieldChoices } = await import("../../src/modules/document-templates/print-fields");
const { defaultSettings } = await import("../../src/modules/document-templates/template-settings");
const templates = await import("../../src/modules/document-templates/template-service");

const seeded = await seedDemoData();
const businessId = seeded.business.id;
const userId = seeded.admin.id;
const { sqlite } = getBusinessDb(businessId, userId);
const BANK = "acct-bank-1010";
const DATE = "2036-05-10";
const HOSTILE = `<script>alert("x")</script> & Sons`;
const id = (value: unknown) => (typeof value === "string" ? value : (value as { id: string }).id);
saveExchangeRate(businessId, userId, { currencyCode: "USD", rateDate: "2036-05-08", rateToBase: "3.672500", source: "CBUAE", sourceReference: "settlement pdfs" });
const usd = { currencyCode: "USD", exchangeRateToBase: "3.672500", exchangeRateDate: "2036-05-08", exchangeRateSource: "CBUAE" };

const customerId = id(createCustomer(businessId, userId, { name: HOSTILE, email: "ar@sons.example", isActive: true } as never));
const supplierId = id(createSupplier(businessId, userId, { name: "Gulf Supplies LLC", phone: "+971 4 111 2222" } as never));
const sale = (amount: string, extra: object = {}) =>
  id(createInvoice(businessId, userId, { customerId, invoiceDate: DATE, dueDate: DATE, subject: "Fit-out works", lines: [{ description: "Work", quantity: "1", unitPrice: amount, salesAccountId: "acct-sales-4000", taxCodeId: "tax-out-of-scope" }], ...extra } as never, "post"));
const bill = (amount: string, supplierInvoiceNumber: string) =>
  id(savePurchaseInvoice(businessId, userId, { supplierId, supplierInvoiceNumber, invoiceDate: DATE, dueDate: DATE, lines: [{ description: "Goods", quantity: "1", unitPrice: amount, expenseAccountId: "acct-purchases-6100", taxCodeId: "tax-out-of-scope" }] } as never, "post"));
const receipt = (input: object) => id(createReceipt(businessId, userId, { customerId, date: DATE, bankAccountId: BANK, ...input } as never));
const employeeId = payroll.saveEmployee(businessId, userId, { name: "Sara <b>Ahmed</b>", code: "EMP-014", designation: "Site engineer", basicSalaryMinor: 500_000, isActive: true } as never);
const payslip = (lines: object[]) => payroll.savePayslip(businessId, userId, { employeeId, date: DATE, periodDescription: "May 2036", lines } as never);

const view = (type: string, documentId: string) => getDocumentViewData(businessId, userId, "Biz", "AED", type, documentId);
/** The HTML a document prints, as the paper view and Chromium get it. */
const page = (type: string, documentId: string) => {
  const { data, settings, variant } = view(type, documentId);
  return renderLayoutDocument(pageLayoutOf(onPage(settings))!, { data, settings, variant });
};
const body = (html: string) => html.slice(html.indexOf("<body"));
const text = (html: string) => body(html).replace(/<div class="l-empty"[^>]*>[^<]*<\/div>/g, " ").replace(/<[^>]+>/g, " ").replace(/&nbsp;/g, " ").replace(/[\s\u00a0]+/g, " ");
const headers = (html: string) => [...html.matchAll(/<th[^>]*>([^<]*)<\/th>/g)].map((match) => match[1]);
const amounts = (type: string, documentId: string) => view(type, documentId).data.lines.map((line) => `${line.description} ${line.amount}`.replace(/\u00a0/g, " "));
function keep(name: string, pdf: Buffer) {
  assert.equal(pdf.subarray(0, 4).toString(), "%PDF", name);
  const out = process.env.ERP_PDF_OUT;
  if (out) {
    mkdirSync(out, { recursive: true });
    writeFileSync(path.join(out, `${name}.pdf`), pdf);
  }
  return pdf;
}
const print = async (type: string, documentId: string, name: string) => keep(name, (await generateDocumentPdf(businessId, userId, "Biz", "AED", type, documentId)).pdf);

const invoiceId = sale("1000.00");
const settled = receipt({ allocations: [{ invoiceId, amount: "600.00" }], amount: "1000.00", reference: "TT-1", description: "Part payment" });
createCustomerRefund(businessId, userId, { sourceKind: "payment", sourceId: settled, date: DATE, bankAccountId: BANK, amount: "150.00" } as never);

test("a receipt prints what it settled, the refund and the credit left, as amounts only", async () => {
  const html = page("sales-receipt", settled);
  const number = view("sales-invoice", invoiceId).number;
  const lines = amounts("sales-receipt", settled);
  assert.equal(lines[0], `Invoice ${number} AED 600.00`);
  assert.match(lines[1], /^Refunded .* AED 150\.00$/);
  assert.equal(lines[2], "Customer credit AED 250.00");
  assert.deepEqual(headers(html), ["#", "Description", "Amount"], "no quantity, unit price or VAT");
  const printed = text(html);
  for (const expected of ["RECEIPT", "RECEIVED FROM", "Fit-out works", "Account :", "Reference : TT-1", "Total received AED 1,000.00", "Part payment", "ar@sons.example"]) assert.ok(printed.includes(expected), expected);
  assert.ok(!printed.includes("Subtotal") && !/\bVAT\b/.test(printed));
  assert.ok(!html.includes("<script") && html.includes("&lt;script&gt;"), "names are escaped");
  await print("sales-receipt", settled, "receipt");
});

test("a receipt with nothing settled, in a foreign currency, and voided", async () => {
  const plain = receipt({ amount: "75.00" });
  assert.deepEqual(amounts("sales-receipt", plain), ["Payment received AED 75.00"]);
  const described = receipt({ amount: "75.00", description: "Deposit for unit 4" });
  assert.deepEqual(amounts("sales-receipt", described), ["Deposit for unit 4 AED 75.00"]);
  assert.equal(view("sales-receipt", described).data.notes, undefined, "the description prints once");

  const dollars = receipt({ ...usd, amount: "100.00" });
  const printed = text(page("sales-receipt", dollars));
  assert.match(printed, /Total received USD 100\.00/);
  assert.match(printed, /Rate: 1 USD = 3\.672500 AED/);
  assert.match(printed, /AED 367\.25/);

  voidReceipt(businessId, userId, described);
  assert.match(page("sales-receipt", described), /data-watermark[^>]*>.*VOID/s);
  await print("sales-receipt", dollars, "receipt-usd");
});

const bills = [bill("300.00", "SI-5521"), bill("200.00", "GS/77")];
const paymentId = id(createSupplierPayment(businessId, userId, { supplierId, date: DATE, bankAccountId: BANK, amount: "500.00", reference: "CHQ 12", allocations: [{ invoiceId: bills[0], amount: "300.00" }, { invoiceId: bills[1], amount: "200.00" }] } as never));

test("a payment names the supplier's own invoice numbers, ours under them", async () => {
  assert.deepEqual(amounts("supplier-payment", paymentId).sort(), ["Invoice GS/77 AED 200.00", "Invoice SI-5521 AED 300.00"]);
  const ours = view("purchase-invoice", bills[0]).number;
  assert.ok(view("supplier-payment", paymentId).data.lines.some((line) => line.description === "Invoice SI-5521" && line.note === `Our no. ${ours}`));
  const printed = text(page("supplier-payment", paymentId));
  for (const expected of ["PAYMENT", "PAID TO", "Paid from :", "Reference : CHQ 12", "Total paid AED 500.00", "+971 4 111 2222"]) assert.ok(printed.includes(expected), expected);
  // Older names of the type in links reach the same document, template and fields.
  for (const alias of ["purchase-payment", "payment"]) {
    assert.equal(view(alias, paymentId).documentType, "supplier-payment");
    assert.equal(view(alias, paymentId).templatePicker.selectedId, templates.BUILTIN_TEMPLATE_ID);
  }
  await print("purchase-payment", paymentId, "payment");
});

test("a payslip prints earnings, deductions and net pay", async () => {
  const lines = [
    { type: "deduction", description: "Salary advance", accountId: "acct-purchases-6100", amountMinor: 50_000 },
    { type: "earnings", description: "Basic salary", accountId: "acct-purchases-6100", amountMinor: 500_000 },
  ];
  const full = payslip(lines);
  assert.deepEqual(amounts("payslip", full), ["Basic salary AED 5,000.00", "Salary advance -AED 500.00"], "earnings first");
  const html = page("payslip", full);
  const printed = text(html);
  assert.match(printed, /Gross earnings AED 5,000\.00 Deductions -AED 500\.00 Net pay AED 4,500\.00/);
  for (const expected of ["PAYSLIP", "EMPLOYEE", "Pay period : May 2036", "Employee ID : EMP-014", "Site engineer"]) assert.ok(printed.includes(expected), expected);
  assert.ok(!printed.includes("[") && html.includes("Sara &lt;b&gt;Ahmed&lt;/b&gt;"));
  await print("payslip", full, "payslip");

  const gross = payslip([lines[1]]);
  assert.match(text(page("payslip", gross)), /Net pay AED 5,000\.00/);
  assert.ok(!text(page("payslip", gross)).includes("Deductions"));
  // An imported payslip can hold a gross amount without lines.
  sqlite.prepare("DELETE FROM payslip_lines WHERE payslip_id = ?").run(gross);
  assert.deepEqual(amounts("payslip", gross), ["Salary AED 5,000.00"]);
});

test("each records its template, offers the ones used for it, and keeps its own fields", async () => {
  const recorded = (type: string, documentId: string) => sqlite.prepare("SELECT template_id FROM document_template_choices WHERE document_type = ? AND document_id = ?").pluck().get(type, documentId);
  const slip = payslip([{ type: "earnings", description: "Basic", accountId: "acct-purchases-6100", amountMinor: 1 }]);
  for (const [type, documentId] of [["sales-receipt", settled], ["supplier-payment", paymentId], ["payslip", slip]] as const) assert.equal(recorded(type, documentId), templates.BUILTIN_TEMPLATE_ID, type);

  const invoices = templates.createDocumentTemplate(businessId, userId, { name: "Invoices only", documentTypes: ["sales-invoice"] });
  const everywhere = templates.createDocumentTemplate(businessId, userId, { name: "Everywhere", preset: "two-boxes" });
  const offered = view("sales-receipt", settled).templatePicker.templates.map((template) => template.name);
  assert.deepEqual(offered, ["Standard", "Everywhere"]);
  assert.throws(() => templates.changeDocumentTemplate(businessId, userId, "sales-receipt", settled, invoices), /not available for this document/);

  // A new all-documents default covers new documents; those made before keep theirs.
  templates.setTemplateDefault(businessId, userId, "*", everywhere);
  const after = receipt({ amount: "10.00" });
  assert.equal(recorded("sales-receipt", after), everywhere);
  assert.equal(view("sales-receipt", settled).templatePicker.selectedId, templates.BUILTIN_TEMPLATE_ID);
  // One saved before receipts had templates follows the default.
  sqlite.prepare("DELETE FROM document_template_choices WHERE document_id = ?").run(after);
  assert.equal(view("sales-receipt", after).templatePicker.selectedId, everywhere);
  await print("sales-receipt", after, "receipt-two-boxes");
  templates.setTemplateDefault(businessId, userId, "*", templates.BUILTIN_TEMPLATE_ID);

  // Fields of its own: saved, printed, logged; those the type cannot print are not kept.
  templates.setDocumentFieldOverrides(businessId, userId, "sales-receipt", settled, { "details.references": false, "lines.quantity": false });
  assert.deepEqual(view("sales-receipt", settled).templatePicker.fieldOverrides?.fields, { "details.references": false });
  assert.ok(!page("sales-receipt", settled).includes("TT-1"));
  const logged = sqlite.prepare("SELECT summary FROM activity_logs WHERE entity_type = 'receipt' AND entity_id = ?").pluck().all(settled) as string[];
  assert.ok(logged.includes("PDF fields changed: References hidden"), logged.join(" | "));
  templates.setDocumentFieldOverrides(businessId, userId, "sales-receipt", settled, null);
  for (const [type, documentId] of [["supplier-payment", paymentId], ["payslip", slip]] as const) {
    templates.setDocumentFieldOverrides(businessId, userId, type, documentId, { "footer.signature": false });
    templates.changeDocumentTemplate(businessId, userId, type, documentId, everywhere);
    assert.equal(recorded(type, documentId), everywhere, type);
  }

  // A custom HTML template: its own page as the PDF, the default page on screen.
  const html = templates.createDocumentTemplate(businessId, userId, { name: "Own HTML", preset: "custom-html" });
  templates.saveDocumentTemplateSettings(businessId, userId, html, { templateType: "custom-html", customHtml: "<html><body><h1>{{invoiceTitle}} {{customerName}}</h1>{{#each lines}}<p>{{this.description}}</p>{{/each}}</body></html>" });
  templates.changeDocumentTemplate(businessId, userId, "sales-receipt", settled, html);
  const { data, settings } = view("sales-receipt", settled);
  const composed = composeHtmlTemplate(settings.customHtml, data, settings);
  assert.ok(composed.includes("RECEIPT &lt;script&gt;") && !composed.includes("<script"));
  await print("sales-receipt", settled, "receipt-custom-html");
  assert.ok(text(page("sales-receipt", settled)).includes("Total received"));
});

const statementLines = Array.from({ length: 60 }, (_, index) => ({
  date: "10 May 2036", type: "Sales invoice", reference: `INV-${index + 1}`, description: index % 7 ? "Works" : "Supply and installation of the second floor partitions, doors and ironmongery", debit: "AED 1,000.00", credit: "", balance: `AED ${(index + 1).toLocaleString("en")},000.00`,
}));
const aging = (currencyCode: string) => ({ currencyCode, current: `${currencyCode} 0.00`, days30: `${currencyCode} 60,000.00`, days60: `${currencyCode} 0.00`, days90: `${currencyCode} 0.00`, days90Plus: `${currencyCode} 0.00`, total: `${currencyCode} 60,000.00` });
const statement = { companyName: "Biz", partyName: HOSTILE, partyTrn: "100000000000003", statementDate: "31 May 2036", periodLabel: "1 May 2036 – 31 May 2036", lines: statementLines, totalOutstanding: ["AED 60,000.00", "USD 60,000.00"], aging: [aging("AED"), aging("USD")] };

test("a statement prints on the template's look, its table repeating its header on every page", async () => {
  const pdf = keep("statement", await renderStatementPdf(businessId, userId, statement));
  const pages = pdfPageCount(pdf);
  assert.ok(pages >= 2, `${pages} pages`);
  if (!existsSync("/usr/bin/pdftotext")) return;
  const file = path.join(process.env.ERP_DATA_DIR!, "statement.pdf");
  writeFileSync(file, pdf);
  const printed = execFileSync("pdftotext", ["-layout", file, "-"]).toString();
  assert.equal(printed.match(/Date\s+Type\s+Reference\s+Description/g)?.length, printed.split("\f").filter((sheet) => /INV-\d/.test(sheet)).length, "the header repeats");
  assert.equal(new Set(printed.match(/INV-\d+/g)).size, 60, "every line");
  assert.match(printed, /Aging analysis \(USD\)/);
});

test("a statement says whose it is and what is due whatever the template hides, and leaves out what belongs to a document", () => {
  const modern = templates.getTemplateSettings(businessId, userId, "sales-invoice");
  const everything = { ...modern, paymentInstructions: "Quote the number.", watermarkText: "COPY" };
  const printed = text(renderStatementHtml(statement, everything));
  for (const expected of ["STATEMENT OF ACCOUNT", "Customer", "TRN", "Date : 31 May 2036", "Period : 1 May 2036", "Total due : AED 60,000.00 USD 60,000.00", "Aging analysis (AED)"]) assert.ok(printed.includes(expected), expected);
  for (const absent of ["Subtotal", "Authorized Signatory", "Quote the number", "COPY"]) assert.ok(!printed.includes(absent), absent);
  assert.ok(!renderStatementHtml(statement, modern).includes("<script"));

  const bare = applyFieldChoices(modern, { "header.title": false, "details.references": false, "details.date": false });
  const noParts = { ...modern, layout: { ...modern.layout!, content: [] } };
  for (const template of [bare, noParts, { ...defaultSettings, templateType: "custom-html" as const, customHtml: "<p>x</p>" }]) {
    const html = text(renderStatementHtml(statement, template));
    for (const expected of ["STATEMENT OF ACCOUNT", "Total due", "&amp; Sons", "INV-60", "Aging analysis (USD)"]) assert.ok(html.includes(expected), expected);
  }
  assert.match(renderStatementHtml({ ...statement, trial: true }, modern), /data-watermark[^>]*>.*TRIAL/s);
  assert.doesNotMatch(renderStatementHtml(statement, modern), /data-watermark/);
});
