import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { dueDateFor } from "../../src/modules/payment-terms/terms";

// Regressions for the production QA run of 7 Dec 2026 (reports/QA findings 2026-12-07 ...).
Object.assign(process.env, {
  ERP_DATA_DIR: mkdtempSync(path.join(tmpdir(), "modern-erp-qa-fixes-")),
  BETTER_AUTH_SECRET: "qa-fixes-2026-12-07-secret",
  NODE_ENV: "test",
});

const { seedDemoData } = await import("../../src/core/db/seed");
const { getBusinessDb } = await import("../../src/core/db/business");
const { createCustomer } = await import("../../src/modules/customers/customer-service");
const { createSupplier, listSuppliersPaginated } = await import("../../src/modules/suppliers/supplier-service");
const { createInvoice, getInvoice } = await import("../../src/modules/sales-invoices/invoice-service");
const { createReceipt } = await import("../../src/modules/receipts/receipt-service");
const { savePurchaseInvoice, getPurchaseInvoice } = await import("../../src/modules/purchase-invoices/purchase-invoice-service");
const { createSupplierPayment } = await import("../../src/modules/supplier-payments/supplier-payment-service");
const { saveCreditNote } = await import("../../src/modules/sales-credit-notes/credit-note-service");
const { saveDebitNote } = await import("../../src/modules/debit-notes/debit-note-service");
const { createSupplierRefund } = await import("../../src/modules/settlement/party-credit-service");
const { getSupplierStatement, getSupplierAccountingSummary } = await import("../../src/modules/reports/supplier-statement-service");
const { getCustomerStatement } = await import("../../src/modules/reports/customer-statement-service");
const { buildDocumentTemplateData } = await import("../../src/modules/document-templates/document-data-extractor");
const { createTermsSectionSetting, deleteTermsSectionSetting, listTermsSectionSettings } = await import("../../src/modules/document-sections/terms-settings-service");
const { getPaymentTermRules } = await import("../../src/modules/payment-terms/payment-terms-service");

const seeded = await seedDemoData();
const businessId = seeded.business.id;
const adminId = seeded.admin.id;
const { sqlite } = getBusinessDb(businessId, adminId);
const settings = sqlite.prepare(`
  SELECT default_sales_account_id AS sales, default_bank_account_id AS bank, default_purchase_expense_account_id AS expense
  FROM business_accounting_settings WHERE id = 'default'
`).get() as { sales: string; bank: string; expense: string };
const vat = (sqlite.prepare("SELECT id FROM tax_codes WHERE rate_basis_points = 500 AND direction IN ('sales','both') AND is_active = 1 LIMIT 1").get() as { id: string }).id;
const pdf = (type: string, id: string) => buildDocumentTemplateData(businessId, adminId, "Biz", "AED", type, id).data;
const date = "2035-05-10";
const newCustomer = (name: string) => createCustomer(businessId, adminId, { name } as never) as unknown as string;
const newSupplier = (name: string) => createSupplier(businessId, adminId, { name } as never) as unknown as string;
const sale = (customerId: string, amount: string, taxCodeId = "tax-out-of-scope") =>
  createInvoice(businessId, adminId, { customerId, invoiceDate: date, taxDate: date, dueDate: date, lines: [{ description: "Work", quantity: "1", unitPrice: amount, salesAccountId: settings.sales, taxCodeId }] } as never, "post");
const bill = (supplierId: string, amount: string, number: string) =>
  savePurchaseInvoice(businessId, adminId, { supplierId, supplierInvoiceNumber: number, invoiceDate: date, taxDate: date, dueDate: date, lines: [{ description: "Goods", quantity: "1", unitPrice: amount, expenseAccountId: settings.expense, taxCodeId: "tax-out-of-scope" }] } as never, "post");
const id = (value: unknown) => (typeof value === "string" ? value : (value as { id: string }).id);

test("a posted invoice keeps 'no TRN' after a TRN is added; TRN invoices are titled TAX INVOICE", () => {
  sqlite.prepare("UPDATE business_tax_settings SET trn = NULL WHERE id = 'default'").run();
  const customerId = newCustomer("QA TRN Customer");
  const before = sale(customerId, "100.00", vat);
  assert.equal(pdf("sales-invoice", before).sellerTrn, undefined);
  assert.equal(pdf("sales-invoice", before).invoiceTitle, "INVOICE");

  sqlite.prepare("UPDATE business_tax_settings SET trn = '100777888999002' WHERE id = 'default'").run();
  assert.equal(pdf("sales-invoice", before).sellerTrn, undefined, "issued without a TRN, printed without one");
  assert.equal(pdf("sales-invoice", before).invoiceTitle, "INVOICE");
  const after = sale(customerId, "100.00", vat);
  assert.equal(pdf("sales-invoice", after).sellerTrn, "100777888999002");
  assert.equal(pdf("sales-invoice", after).invoiceTitle, "TAX INVOICE");
});

test("a credit note prints its invoice and reason; a note alone does not make an invoice 'partially paid'", () => {
  const customerId = newCustomer("QA Credit Customer");
  const invoiceId = sale(customerId, "1000.00");
  const note = id(saveCreditNote(businessId, adminId, {
    customerId, einvoiceReasonCode: "DL8.61.1.D", sourceInvoiceId: invoiceId, date, reason: "One carpet returned",
    lines: [{ description: "Return", quantity: "1", unitPrice: "200.00", salesAccountId: settings.sales, taxCodeId: "tax-out-of-scope" }],
  } as never, "post"));
  const data = pdf("sales-credit-note", note);
  const invoiceNumber = getInvoice(businessId, adminId, invoiceId)!.invoice.invoiceNumber;
  assert.equal(data.dueLabel, "Invoice");
  assert.match(data.dueDate ?? "", new RegExp(`^${invoiceNumber} \\(`));
  assert.equal(data.subject, "One carpet returned");
  assert.equal(data.subjectLabel, "Reason");
  const record = getInvoice(businessId, adminId, invoiceId)!;
  assert.equal(record.balanceMinor, 80_000);
  assert.notEqual(record.paymentStatus, "partially_paid");
  createReceipt(businessId, adminId, { customerId, invoiceId, date, bankAccountId: settings.bank, amount: "100.00" });
  assert.equal(getInvoice(businessId, adminId, invoiceId)!.paymentStatus === "partially_paid" || getInvoice(businessId, adminId, invoiceId)!.paymentStatus === "overdue", true);
});

test("a supplier who owes money: the list, its total and the page show the same figure below zero", async () => {
  const { createElement } = await import("react");
  const { renderToStaticMarkup } = await import("react-dom/server");
  const { AppRouterContext } = await import("next/dist/shared/lib/app-router-context.shared-runtime");
  const { PathnameContext } = await import("next/dist/shared/lib/hooks-client-context.shared-runtime");
  const { NuqsTestingAdapter } = await import("nuqs/adapters/testing");
  const { PermissionsProvider } = await import("../../src/components/permissions-provider");
  const { TooltipProvider } = await import("../../src/components/ui/tooltip");
  const { SupplierTable } = await import("../../src/modules/suppliers/supplier-table");
  const { cancelOrCorrectInvoice } = await import("../../src/modules/documents/engine/cancel-or-correct");

  const [cancelled, owing] = [newSupplier("QA Below Cancelled"), newSupplier("QA Below Owing")];
  const paidBill = id(bill(cancelled, "336.00", "QA-BELOW-1"));
  createSupplierPayment(businessId, adminId, { supplierId: cancelled, purchaseInvoiceId: paidBill, date, bankAccountId: settings.bank, amount: "336.00" } as never);
  cancelOrCorrectInvoice(businessId, adminId, "purchases", paidBill, { choice: "cancel", way: "void", reason: "Bought by mistake" } as never);
  bill(owing, "100.00", "QA-BELOW-2");
  assert.equal(getSupplierAccountingSummary(businessId, adminId, cancelled).outstandingMinor, -33_600);

  const list = listSuppliersPaginated(businessId, adminId, { q: "QA Below", sort: "outstanding", dir: "asc" });
  assert.equal(list.summary.totalOutstandingMinor, -23_600, "the total is what the rows add up to");
  assert.deepEqual(list.rows.map((row) => row.name), ["QA Below Cancelled", "QA Below Owing"], "sorted by the figure shown");
  const node = createElement(NuqsTestingAdapter, null, createElement(SupplierTable, { businessId, currency: "AED", suppliers: list.rows, summary: list.summary }));
  const provider: Parameters<typeof PermissionsProvider>[0] = { capabilities: {} as never, isAdministrator: true, children: createElement(TooltipProvider, null, node) };
  const text = renderToStaticMarkup(createElement(AppRouterContext.Provider, { value: {} as never }, createElement(PathnameContext.Provider, { value: "/" }, createElement(PermissionsProvider, provider))))
    .replaceAll("<!-- -->", "").replace(/<[^>]+>/g, " ").replace(/[\s\u00a0]+/g, " ");
  assert.match(text, /QA Below Cancelled .*?[-−]AED 336\.00/);
  assert.match(text, /Total outstanding: [-−]AED 236\.00/);
});

test("supplier list outstanding, supplier summary and statement agree with debit notes and refunds; payment paper shows the refund", () => {
  const supplierId = newSupplier("QA Outstanding Supplier");
  const b1 = bill(supplierId, "1000.00", "QA-OUT-1");
  bill(supplierId, "500.00", "QA-OUT-2");
  saveDebitNote(businessId, adminId, {
    supplierId, purchaseInvoiceId: b1, date, taxDate: date, currencyCode: "AED",
    lines: [{ description: "Return", quantity: "1", unitPrice: "100.00", expenseAccountId: settings.expense, taxCodeId: "tax-out-of-scope" }],
  } as never, "post");
  assert.notEqual(getPurchaseInvoice(businessId, adminId, b1)!.paymentStatus, "partially_paid", "a debit note alone is not a payment");
  const advance = id(createSupplierPayment(businessId, adminId, { supplierId, date, bankAccountId: settings.bank, amount: "300.00" }));
  createSupplierRefund(businessId, adminId, { sourceKind: "payment", sourceId: advance, date, bankAccountId: settings.bank, amount: "100.00" } as never);

  // 1000 + 500 − 100 (debit note) − 300 (payment) + 100 (refund) = 1,200.00
  const summary = getSupplierAccountingSummary(businessId, adminId, supplierId);
  assert.equal(summary.outstandingMinor, 120_000);
  const row = listSuppliersPaginated(businessId, adminId, { q: "QA Outstanding Supplier" }).rows[0] as unknown as { total_purchased_minor: number; total_paid_minor: number };
  assert.equal(row.total_purchased_minor - row.total_paid_minor, 120_000);
  const lines = getSupplierStatement(businessId, adminId, supplierId) as unknown as { balanceMinor: number; reference: string | null; source_type: string }[];
  assert.deepEqual(lines.slice(0, 2).map((line) => line.source_type), ["purchase_invoice", "purchase_invoice"], "same-day invoices come before what settles them");
  assert.ok(lines.every((line) => line.balanceMinor >= 0), "the running balance never goes negative");
  assert.equal(lines.at(-1)!.balanceMinor, 120_000);
  assert.ok(lines.some((line) => line.reference === "QA-OUT-1"), "the supplier's invoice number is the reference");

  const paper = pdf("supplier-payment", advance);
  const texts = paper.lines.map((line) => `${line.description}|${line.amount}`);
  assert.ok(texts.some((text) => text.startsWith("Refunded ")), "the refund is listed");
  assert.ok(texts.some((text) => text.startsWith("Supplier credit|") && text.includes("200.00")), "credit left = 300 − 100");
});

test("same-day customer statement lists the invoice before its credit note", () => {
  const customerId = newCustomer("QA Statement Order");
  const invoiceId = sale(customerId, "500.00");
  saveCreditNote(businessId, adminId, {
    customerId, einvoiceReasonCode: "DL8.61.1.D", sourceInvoiceId: invoiceId, date, reason: "Discount",
    lines: [{ description: "Discount", quantity: "1", unitPrice: "50.00", salesAccountId: settings.sales, taxCodeId: "tax-out-of-scope" }],
  } as never, "post");
  const rows = getCustomerStatement(businessId, adminId, customerId) as unknown as { source_type: string; balanceMinor: number }[];
  assert.equal(rows[0].source_type, "sales_invoice");
  assert.ok(rows.every((row) => row.balanceMinor >= 0));
});

test("an administrator can delete a terms & conditions section", () => {
  const sectionId = createTermsSectionSetting(businessId, adminId, { name: "QA Delete Me", defaultBody: { type: "doc", content: [] }, defaultOn: false });
  deleteTermsSectionSetting(businessId, adminId, sectionId);
  assert.equal(listTermsSectionSettings(businessId, adminId).some((section) => section.id === sectionId), false);
});

test("the business's default payment term is used for new documents, end-of-month terms included", () => {
  sqlite.prepare("UPDATE payment_terms SET is_default = 0").run();
  const due = () => dueDateFor("2035-05-10", { paymentTermsDays: 0 }, getPaymentTermRules(businessId, adminId, "sales"));
  assert.equal(due(), "2035-06-09", "30 days when nothing is set");
  const now = new Date().toISOString();
  sqlite.prepare("INSERT INTO payment_terms (id, name, days, is_eom, is_default, is_active, created_at, updated_at) VALUES ('qa-term', 'QA Net 15', 15, 0, 1, 1, ?, ?)").run(now, now);
  assert.equal(due(), "2035-05-25");
  sqlite.prepare("UPDATE payment_terms SET is_eom = 1 WHERE id = 'qa-term'").run();
  assert.equal(due(), "2035-06-15", "end of May + 15");
});

