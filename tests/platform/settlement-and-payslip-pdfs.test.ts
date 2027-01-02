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
const { createCustomerRefund, getCreditActivity } = await import("../../src/modules/settlement/party-credit-service");
const refunds = await import("../../src/modules/settlement/refund-service");
const { getSettlementEmailDefaults } = await import("../../src/modules/settlement/settlement-email");
const { saveCreditNote } = await import("../../src/modules/sales-credit-notes/credit-note-service");
const { saveBankTransaction, voidBankTransaction } = await import("../../src/modules/banking/bank-transaction-service");
const { fieldLabel, PRINT_FIELDS } = await import("../../src/modules/document-templates/print-fields");
const { createAndAddBusinessUser } = await import("../../src/core/permissions/membership-service");
const { saveExchangeRate } = await import("../../src/modules/currency/exchange-rate");
const { saveEmployee } = await import("../../src/modules/payroll/services/employee-service");
const { savePayslip } = await import("../../src/modules/payroll/services/payslip-service");
const { getDocumentViewData } = await import("../../src/modules/document-templates/document-data-extractor");
const { generateDocumentPdf } = await import("../../src/modules/document-templates/pdf-service");
const { renderDocumentPdf } = await import("../../src/modules/document-templates/template-registry");
const { renderLayoutDocument } = await import("../../src/modules/document-templates/layout/layout-html");
const { onPage, pageLayoutOf } = await import("../../src/modules/document-templates/layout/page-layout");
const { composeHtmlTemplate, pdfPageCount } = await import("../../src/modules/document-templates/html-templates/render");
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
const { createDepartment } = await import("../../src/modules/payroll/services/department-service");
const employeeId = saveEmployee(businessId, userId, { name: "Sara <b>Ahmed</b>", code: "EMP-014", designation: "Site engineer", departmentId: createDepartment(businessId, userId, "Projects"), payItems: [{ itemId: "item-basic-salary", amountMinor: 500_000 }] });
const payslip = (lines: object[]) => savePayslip(businessId, userId, { employeeId, date: DATE, period: "2036-05", lines } as never);

const view = (type: string, documentId: string) => getDocumentViewData(businessId, userId, "Biz", "AED", type, documentId, { toDate: "2036-12-31" });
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
  assert.equal(lines[2], "Unused AED 250.00");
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
  assert.ok(!printed.includes("367.25") && !/gain|FX/i.test(printed), "what it is worth in our books is ours to know");

  voidReceipt(businessId, userId, described);
  assert.match(page("sales-receipt", described), /data-watermark[^>]*>.*CANCELLED/s);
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

const recordedTemplate = (type: string, documentId: string) => sqlite.prepare("SELECT template_id FROM document_template_choices WHERE document_type = ? AND document_id = ?").pluck().get(type, documentId);

test("a refund to a customer prints as a payment, one line per credit it pays back", async () => {
  const advance = receipt({ amount: "80.00" });
  const cancelled = sale("200.00");
  receipt({ amount: "200.00", allocations: [{ invoiceId: cancelled, amount: "200.00" }] });
  const noteId = id(saveCreditNote(businessId, userId, { customerId, einvoiceReasonCode: "DL8.61.1.D", sourceInvoiceId: cancelled, date: DATE, reason: "Cancelled", lines: [{ description: "Work", quantity: "1", unitPrice: "200.00", salesAccountId: "acct-sales-4000", taxCodeId: "tax-out-of-scope" }] } as never, "post"));
  const refundId = refunds.createRefund(businessId, userId, "customer", {
    date: DATE, bankAccountId: BANK, reference: "TT-R1", description: "Order cancelled",
    lines: [{ sourceKind: "payment", sourceId: advance, amount: "80.00" }, { sourceKind: "note", sourceId: noteId, amount: "20.50" }],
  } as never).id;
  assert.deepEqual(amounts("customer-refund", refundId), [
    `Overpayment on ${view("sales-receipt", advance).number} AED 80.00`,
    `Credit note ${view("sales-credit-note", noteId).number} AED 20.50`,
  ]);
  const printed = text(page("customer-refund", refundId));
  for (const expected of ["PAYMENT", "PAID TO", "Paid from :", "Reference : TT-R1", "Total paid AED 100.50", "Order cancelled", "ar@sons.example"]) assert.ok(printed.includes(expected), expected);
  assert.ok(!page("customer-refund", refundId).includes("<script"), "names are escaped");
  await print("customer-refund", refundId, "customer-refund");

  // The Payment templates and fields, chosen for this refund alone; no design of its own.
  assert.equal(recordedTemplate("supplier-payment", refundId), templates.BUILTIN_TEMPLATE_ID);
  const payments = templates.createDocumentTemplate(businessId, userId, { name: "Payments only", documentTypes: ["supplier-payment"], preset: "two-boxes" });
  assert.deepEqual(view("customer-refund", refundId).templatePicker.templates.map((template) => template.name), ["Standard", "Payments only"]);
  templates.changeDocumentTemplate(businessId, userId, "customer-refund", refundId, payments);
  templates.setDocumentFieldOverrides(businessId, userId, "customer-refund", refundId, { "details.references": false, "lines.quantity": false });
  const { templatePicker } = view("customer-refund", refundId);
  assert.deepEqual([templatePicker.documentType, templatePicker.module, templatePicker.selectedId, templatePicker.fieldOverrides?.fields], ["customer-refund", "sales", payments, { "details.references": false }]);
  assert.ok(!text(page("customer-refund", refundId)).includes("TT-R1"));
  const address = PRINT_FIELDS.find((field) => field.key === "party.address")!;
  assert.deepEqual(["customer-refund", "supplier-refund"].map((type) => fieldLabel(address, type)), ["Customer address", "Supplier address"]);
  const logged = sqlite.prepare("SELECT summary FROM activity_logs WHERE entity_type = 'customer_refund' AND entity_id = ?").pluck().all(refundId) as string[];
  assert.ok(logged.includes("PDF fields changed: References hidden") && logged.some((line) => line.includes("Payments only")), logged.join(" | "));
  // A template that is deleted, or no longer used for payments, lets it go back to the default.
  templates.deleteDocumentTemplate(businessId, userId, payments);
  assert.equal(view("customer-refund", refundId).templatePicker.selectedId, templates.BUILTIN_TEMPLATE_ID);

  // The credit note names the refund that took from it.
  assert.deepEqual(getCreditActivity(businessId, userId, "customer", "note", noteId).refunds.map(({ id, refundNumber }) => ({ id, refundNumber })), [{ id: refundId, refundNumber: view("customer-refund", refundId).number }]);

  const email = getSettlementEmailDefaults(businessId, userId, "Biz", "customer-refund", { number: "CRF-1", date: DATE, status: "posted", amountMinor: 10_050, currencyCode: "AED", partyId: customerId, partyName: "Sons", partyEmail: "ar@sons.example" })!;
  assert.deepEqual([email.to, email.subject], ["ar@sons.example", "Payment CRF-1 from Biz"]);
  assert.match(email.messageHtml.replace(/&nbsp;|\u00a0/g, " "), /We have paid you AED 100\.50/);

  refunds.voidRefund(businessId, userId, "customer", refundId);
  assert.match(page("customer-refund", refundId), /data-watermark[^>]*>.*CANCELLED/s);
  assert.equal(amounts("customer-refund", refundId).length, 2, "a void refund still says what it paid back");
  // One side's refund is not found on the other.
  assert.throws(() => view("supplier-refund", refundId), /Refund not found/);
});

test("a refund from a supplier prints as a receipt, in its own currency", async () => {
  const advance = id(createSupplierPayment(businessId, userId, { supplierId, date: DATE, bankAccountId: BANK, amount: "100.00", ...usd } as never));
  const refundId = refunds.createRefund(businessId, userId, "supplier", { date: DATE, bankAccountId: BANK, ...usd, lines: [{ sourceKind: "payment", sourceId: advance, amount: "40.00" }] } as never).id;
  assert.deepEqual(amounts("supplier-refund", refundId), [`Overpayment on ${view("supplier-payment", advance).number} USD 40.00`]);
  const printed = text(page("supplier-refund", refundId));
  for (const expected of ["RECEIPT", "RECEIVED FROM", "Gulf Supplies LLC", "Account :", "Total received USD 40.00", "Rate: 1 USD = 3.672500 AED", "+971 4 111 2222"]) assert.ok(printed.includes(expected), expected);
  assert.equal(recordedTemplate("sales-receipt", refundId), templates.BUILTIN_TEMPLATE_ID);
  assert.equal(getSettlementEmailDefaults(businessId, userId, "Biz", "supplier-refund", { number: "SRF-1", date: DATE, status: "posted", amountMinor: 4_000, currencyCode: "USD", partyId: supplierId, partyName: "Gulf", partyEmail: null })!.subject, "Receipt SRF-1 from Biz");
  await print("supplier-refund", refundId, "supplier-refund");
});

test("money in prints as a receipt and money out as a payment, with the name when there is one", async () => {
  const bankAccountId = sqlite.prepare("SELECT id FROM bank_accounts WHERE ledger_account_id = ?").pluck().get(BANK) as string;
  const vat = sqlite.prepare("SELECT id FROM tax_codes WHERE rate_basis_points = 500 AND direction IN ('purchases', 'both') AND vat_category = 'standard' AND is_active = 1").pluck().get() as string;
  const movement = (type: "money_in" | "money_out", description: string, lines: object[], intent: "draft" | "post" = "post") =>
    saveBankTransaction(businessId, userId, { bankAccountId, date: DATE, type, description, reference: "FT-9", lines } as never, intent);
  const paid = movement("money_out", "Office move", [
    { accountId: "acct-purchases-6100", taxCodeId: vat, description: "Transport", amount: "105.00" },
    { accountId: "acct-purchases-6100", taxCodeId: "tax-out-of-scope", description: "Municipality fee", amount: "20.00" },
  ]);
  assert.deepEqual(amounts("money-out", paid), ["Transport AED 105.00", "Municipality fee AED 20.00"], "each line with its VAT");
  let printed = text(page("money-out", paid));
  for (const expected of ["PAYMENT", "Paid from :", "Reference : FT-9", "Total paid AED 125.00", "Office move"]) assert.ok(printed.includes(expected), expected);
  assert.ok(!printed.includes("PAID TO"), "nobody named, no heading for a name");
  sqlite.prepare("UPDATE bank_transactions SET contact_name = ? WHERE id = ?").run(HOSTILE, paid);
  printed = text(page("money-out", paid));
  assert.ok(printed.includes("PAID TO") && printed.includes("&amp; Sons") && !page("money-out", paid).includes("<script"));
  await print("money-out", paid, "money-out");

  // A draft; the description prints once when it is the line.
  const received = movement("money_in", "Bank interest", [{ accountId: "acct-sales-4000", taxCodeId: "tax-out-of-scope", description: "Bank interest", amount: "7.35" }], "draft");
  assert.deepEqual(amounts("money-in", received), ["Bank interest AED 7.35"]);
  assert.equal(view("money-in", received).data.notes, undefined);
  assert.match(text(page("money-in", received)), /RECEIPT.*Total received AED 7\.35/s);
  assert.throws(() => view("money-out", received), /Bank transaction not found/, "money in is no payment");
  await print("money-in", received, "money-in");
  voidBankTransaction(businessId, userId, paid);
  assert.match(page("money-out", paid), /data-watermark[^>]*>.*CANCELLED/s);

  // Nothing is chosen for one of them: the look is the Payment and Receipt default.
  assert.throws(() => templates.changeDocumentTemplate(businessId, userId, "money-out", paid, templates.BUILTIN_TEMPLATE_ID), /default template/);
});

test("printing a refund or bank money needs the export right of its own module", async () => {
  const member = async (capabilities: object) => (await createAndAddBusinessUser(businessId, userId, { name: "Clerk", email: `clerk-${Object.keys(capabilities)[0]}@pdf.example`, password: "Password123!", role: "standard", capabilities } as never)).userId;
  const banker = await member({ banking: ["view", "export"] });
  const refundId = sqlite.prepare("SELECT id FROM customer_refunds LIMIT 1").pluck().get() as string;
  const moneyId = sqlite.prepare("SELECT id FROM bank_transactions WHERE type = 'money_in' LIMIT 1").pluck().get() as string;
  const pdf = (person: string, type: string, documentId: string) => generateDocumentPdf(businessId, person, "Biz", "AED", type, documentId);
  await assert.rejects(pdf(banker, "customer-refund", refundId), /PERMISSION_DENIED(?!: An authorized actor)/);
  assert.ok((await pdf(banker, "money-in", moneyId)).pdf.length > 1000);
  const seller = await member({ sales: ["view", "export"] });
  assert.ok((await pdf(seller, "customer-refund", refundId)).pdf.length > 1000);
  await assert.rejects(pdf(seller, "money-in", moneyId), /PERMISSION_DENIED(?!: An authorized actor)/);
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
  assert.match(printed, /Earnings Amount \(AED\) Deductions Amount \(AED\) Basic salary 5,000\.00 Salary advance 500\.00 Gross earnings 5,000\.00 Total deductions 500\.00/, "side by side, each with its total");
  assert.match(printed, /Net pay AED 4,500\.00 AED Four Thousand Five Hundred Only/);
  for (const expected of ["PAYSLIP", "EMPLOYEE", "Pay period : May 2036", "Employee ID : EMP-014", "Designation : Site engineer", "Department : Projects"]) assert.ok(printed.includes(expected), expected);
  assert.ok(!/thank you for your business/i.test(printed), "that line is for customers");
  assert.ok(!printed.includes("[") && html.includes("Sara &lt;b&gt;Ahmed&lt;/b&gt;"));
  await print("payslip", full, "payslip");

  const gross = payslip([lines[1]]);
  assert.match(text(page("payslip", gross)), /Net pay AED 5,000\.00/);
  assert.ok(!text(page("payslip", gross)).includes("Deductions"));
  // An imported payslip can hold a gross amount without lines.
  sqlite.prepare("DELETE FROM payslip_lines WHERE payslip_id = ?").run(gross);
  assert.deepEqual(amounts("payslip", gross), ["Salary AED 5,000.00"]);
  assert.match(text(page("payslip", gross)), /Earnings Amount \(AED\) Salary 5,000\.00 Gross earnings 5,000\.00/);
});

test("a payslip prints the advance it takes back with what is left, and what was paid of it", async () => {
  const { saveAdvance } = await import("../../src/modules/payroll/services/advance-service");
  const { saveSalaryPayment } = await import("../../src/modules/payroll/services/salary-payment-service");
  const bankAccountId = (sqlite.prepare("SELECT id FROM bank_accounts WHERE ledger_account_id = ?").get(BANK) as { id: string }).id;
  const advance = saveAdvance(businessId, userId, { employeeId, date: "2036-04-20", amountMinor: 50_000, monthlyDeductionMinor: 10_000, deductFrom: "2036-05", bankAccountId }, "post");
  const lines = [
    { type: "earnings", itemId: "item-basic-salary", description: "Basic salary", accountId: "acct-purchases-6100", amountMinor: 500_000 },
    { type: "deduction", itemId: "item-advance-deduction", description: "Advance", accountId: "acct-purchases-6100", amountMinor: 10_000, advanceId: advance },
  ];
  const id = savePayslip(businessId, userId, { employeeId, date: DATE, period: "2036-05", lines, autoPost: true } as never);
  const unpaid = text(page("payslip", id));
  assert.match(unpaid, /Advances Advance Given on Amount \(AED\) Deducted now Balance ADV-\d+ 20 Apr 2036 500\.00 100\.00 400\.00/);
  assert.ok(!unpaid.includes("Paid from") && !unpaid.includes("Year to date"));
  saveSalaryPayment(businessId, userId, { date: "2036-05-31", bankAccountId, lines: [{ payslipId: id, amountMinor: 400_000 }] }, "post");
  assert.match(text(page("payslip", id)), /Payment Date Paid from Amount \(AED\) 31 May 2036 .+ 4,000\.00 Still to pay 900\.00/);
  // The document's own fields: the year so far on, the advances off.
  templates.setDocumentFieldOverrides(businessId, userId, "payslip", id, { "payslip.year-to-date": true, "payslip.advances": false });
  const changed = text(page("payslip", id));
  assert.match(changed, /Year to date Gross earnings \(AED\) Deductions Net pay 5,000\.00 100\.00 4,900\.00/);
  assert.ok(!changed.includes("Given on"));
  await print("payslip", id, "payslip-advance");
  // Partly paid before salary payments were kept here: the printed payments still add up.
  sqlite.prepare("UPDATE payslips SET settled_minor = 40000 WHERE id = ?").run(id);
  assert.match(text(page("payslip", id)), /Paid earlier 400\.00 31 May 2036 .+ 4,000\.00 Still to pay 500\.00/);
  sqlite.prepare("UPDATE payslips SET settled_minor = 0 WHERE id = ?").run(id);
});

test("an advance prints what the employee agrees to, with room to sign", async () => {
  const { saveAdvance } = await import("../../src/modules/payroll/services/advance-service");
  const bankAccountId = (sqlite.prepare("SELECT id FROM bank_accounts WHERE ledger_account_id = ?").get(BANK) as { id: string }).id;
  const advance = (extra: object, intent: "draft" | "post" = "post") => saveAdvance(businessId, userId, { employeeId, date: DATE, amountMinor: 50_000, deductFrom: "2036-06", bankAccountId, ...extra } as never, intent);
  const monthly = advance({ monthlyDeductionMinor: 10_000, reference: "Rent" });
  const html = page("employee-advance", monthly);
  const printed = text(html);
  assert.ok(!html.includes("<b>Ahmed</b>"), "a name never becomes markup");
  for (const expected of ["SALARY ADVANCE", "EMPLOYEE", "Employee ID : EMP-014", "Reference : Rent", "Five Hundred"]) assert.ok(printed.includes(expected), `${expected}: ${printed}`);
  assert.match(printed, /I received this advance and agree that AED 100\.00 is deducted from my salary every month, starting with June 2036, until it is paid back in full\. No interest is charged\./);
  assert.match(printed, /, signature Date/);
  assert.ok(!/thank you for your business/i.test(printed) && !/\bVAT\b/.test(printed) && !printed.includes("Subtotal"));
  // All at once, and a monthly amount as large as the advance, which is the same thing.
  for (const id of [advance({}, "draft"), advance({ monthlyDeductionMinor: 50_000 })]) assert.match(text(page("employee-advance", id)), /agree that it is deducted from my salary, starting with June 2036\. No interest/);
  // Given before the books started here: no account to name.
  assert.ok(!text(page("employee-advance", advance({ bankAccountId: "" }))).includes("Paid from"));
  await print("employee-advance", monthly, "advance");

  // A custom HTML design written before advances existed still says who and what is agreed to; one that places them itself prints them once.
  const { data } = view("employee-advance", monthly);
  const old = text(`<body>${composeHtmlTemplate("<p>{{customerName}} {{customerAddress}}</p><p>{{notes}}</p>", data, {})}`);
  assert.match(old, /Employee ID: EMP-014, Designation: Site engineer.*AED 100\.00 is deducted from my salary.*, signature: _+ Date: _+/);
  const own = text(`<body>${composeHtmlTemplate("{{customerAddress}}|{{#each partyDetails}}{{this.value}};{{/each}}|{{notes}}|{{consent.text}}", data, {})}`);
  assert.match(text(`<body>${composeHtmlTemplate("<p>{{notes}}</p><p>Not to be copied without our consent.</p>", data, {})}`), /AED 100\.00 is deducted/, "the word alone is not the field");
  assert.match(own, /^[^|]*\|EMP-014;Site engineer;Projects;\|\|I received this advance/);

  // No customer signs a payslip or an advance, on any design.
  const { presetPage } = await import("../../src/modules/document-templates/layout/parts");
  const slip = payslip([{ type: "earnings", description: "Basic", accountId: "acct-purchases-6100", amountMinor: 1 }]);
  for (const [type, documentId] of [["payslip", slip], ["employee-advance", monthly]] as const) {
    const { data: shown, settings, variant } = view(type, documentId);
    const complete = { ...settings, templateType: "layout" as const, layout: presetPage("complete") as typeof settings.layout };
    assert.ok(!/For customer/i.test(text(renderLayoutDocument(pageLayoutOf(onPage(complete))!, { data: shown, settings: complete, variant }))), type);
  }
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

const statementRows = Array.from({ length: 60 }, (_, index) => ({
  date: "10 May 2036", transaction: `Invoice INV-${index + 1}`, reference: index % 7 ? undefined : "Second floor partitions, doors and ironmongery", debit: "1,000.00", credit: "", balance: `${index + 1},000.00`,
}));
const currencyStatement = (currencyCode: string) => ({ currencyCode, rows: statementRows, debit: "60,000.00", credit: "0.00", balance: "60,000.00", aging: ["0.00", "60,000.00", "0.00", "0.00", "0.00", "60,000.00"] });

test("a long statement repeats its table header on every page and prints every line", async () => {
  const { data } = view("customer-statement", customerId);
  const pdf = keep("statement", await renderDocumentPdf(businessId, userId, "customer-statement", { ...data, statement: { currencies: [currencyStatement("AED"), currencyStatement("USD")] } }));
  assert.ok(pdfPageCount(pdf) >= 3);
  if (!existsSync("/usr/bin/pdftotext")) return;
  const file = path.join(process.env.ERP_DATA_DIR!, "statement.pdf");
  writeFileSync(file, pdf);
  const printed = execFileSync("pdftotext", ["-layout", file, "-"]).toString();
  assert.ok(printed.split("\f").filter((sheet) => /INV-\d/.test(sheet)).every((sheet) => /Date\s+Transaction\s+Reference/.test(sheet)), "the header repeats");
  assert.equal(printed.match(/INV-\d+/g)?.length, 120, "every line");
  assert.equal(printed.match(/Closing balance/g)?.length, 2);
});

test("a statement is the customer's: real figures, escaped names, the default statement template, the page's look on any template", async () => {
  const { data } = view("customer-statement", customerId);
  const printed = text(page("customer-statement", customerId));
  for (const expected of ["STATEMENT OF ACCOUNT", "CUSTOMER", "Total due", "Closing balance", "&amp; Sons"]) assert.ok(printed.includes(expected), expected);
  for (const absent of ["Subtotal", "Authorized Signatory", "Number", "Aging"]) assert.ok(!printed.includes(absent), absent);
  assert.ok(!page("customer-statement", customerId).includes("<script"));
  assert.ok(data.statement!.currencies.length >= 1 && data.statement!.currencies.every((entry) => entry.rows.length));

  // Its look is the default statement template's: nothing is chosen for one customer.
  assert.throws(() => templates.setDocumentFieldOverrides(businessId, userId, "customer-statement", customerId, { "statement.aging": true }), /default template/);
  assert.throws(() => templates.changeDocumentTemplate(businessId, userId, "customer-statement", customerId, "standard"), /default template/);

  // Custom HTML cannot loop over a statement: it prints on the default page.
  const custom = templates.createDocumentTemplate(businessId, userId, { name: "Statement HTML", preset: "custom-html" });
  templates.setTemplateDefault(businessId, userId, "customer-statement", id(custom));
  const pdf = keep("statement-custom-html", (await generateDocumentPdf(businessId, userId, "Biz", "AED", "customer-statement", customerId)).pdf);
  assert.ok(pdf.length > 1000);
});
