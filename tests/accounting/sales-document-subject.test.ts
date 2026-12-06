import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";

Object.assign(process.env, {
  ERP_DATA_DIR: mkdtempSync(path.join(tmpdir(), "modern-erp-subject-")),
  BETTER_AUTH_SECRET: "sales-document-subject-secret",
  NODE_ENV: "test",
});

const { seedDemoData } = await import("../../src/core/db/seed");
const { getBusinessDb } = await import("../../src/core/db/business");
const { createCustomer } = await import("../../src/modules/customers/customer-service");
const quotes = await import("../../src/modules/sales-quotes/quote-service");
const orders = await import("../../src/modules/sales-orders/sales-order-service");
const invoices = await import("../../src/modules/sales-invoices/invoice-service");
const { createReceipt } = await import("../../src/modules/receipts/receipt-service");
const { documentSectionsInputOf } = await import("../../src/modules/document-sections/sections");
const { buildDocumentTemplateData } = await import("../../src/modules/document-templates/document-data-extractor");
const { getBusinessTodayIso } = await import("../../src/core/format");

const seeded = await seedDemoData();
const businessId = seeded.business.id;
const userId = seeded.admin.id;
const { sqlite } = getBusinessDb(businessId, userId);
const salesTax = (sqlite.prepare("SELECT id FROM tax_codes WHERE rate_basis_points = 500 AND direction IN ('sales','both') AND is_active = 1 LIMIT 1").get() as { id: string }).id;
const incomeAccount = (sqlite.prepare("SELECT id FROM accounts WHERE type = 'income' LIMIT 1").get() as { id: string }).id;
const bank = (sqlite.prepare("SELECT default_bank_account_id AS id FROM business_accounting_settings WHERE id = 'default'").get() as { id: string }).id;
const customerId = createCustomer(businessId, userId, { name: "Subject Customer", isActive: true });
const today = getBusinessTodayIso();
const line = { description: "Work", quantity: "1", unitPrice: "100", discountType: "none" as const, discountValue: "0", taxCodeId: salesTax };
const pdf = (type: string, id: string) => buildDocumentTemplateData(businessId, userId, "Biz", "AED", type, id).data;

test("the subject carries from quote to order to invoice, prints under the party, and names the invoice on its receipt", () => {
  const subject = "Supply and installation of CCTV, Block B";
  const quoteId = quotes.saveSalesQuote(businessId, userId, { customerId, date: today, subject, lines: [line] } as never, "issue");
  const quote = quotes.getSalesQuote(businessId, userId, quoteId)!.quote;
  assert.equal(quote.subject, subject);
  assert.equal(pdf("sales-quote", quoteId).subject, subject);

  // A revision copies the header, subject included.
  const revisionId = quotes.createSalesQuoteRevision(businessId, userId, quoteId);
  assert.equal(quotes.getSalesQuote(businessId, userId, revisionId)!.quote.subject, subject);
  quotes.deleteSalesQuote(businessId, userId, revisionId);

  // Converting (as the convert action does) keeps it.
  const orderId = orders.saveSalesOrder(businessId, userId, {
    customerId, date: today, salesQuoteId: quoteId, ...documentSectionsInputOf(quote), lines: [line],
  } as never, "issue");
  const order = orders.getSalesOrder(businessId, userId, orderId)!.order;
  assert.equal(order.subject, subject);
  assert.equal(pdf("sales-order", orderId).subject, subject);

  const invoiceId = invoices.createInvoice(businessId, userId, {
    customerId, invoiceDate: today, dueDate: today, currencyCode: "AED", salesOrderId: orderId, ...documentSectionsInputOf(order),
    lines: [{ description: "Work", quantity: "1", unitPrice: "100", salesAccountId: incomeAccount, taxCodeId: salesTax }],
  } as never, "post");
  assert.equal(invoices.getInvoice(businessId, userId, invoiceId)!.invoice.subject, subject);
  assert.equal(pdf("sales-invoice", invoiceId).subject, subject);

  const receipt = createReceipt(businessId, userId, { customerId, invoiceId, date: today, bankAccountId: bank, amount: "105.00" }) as { id: string } | string;
  const receiptId = typeof receipt === "string" ? receipt : receipt.id;
  const receiptPdf = pdf("sales-receipt", receiptId);
  assert.equal(receiptPdf.invoiceTitle, "RECEIPT");
  assert.match(receiptPdf.lines[0].description, /^Settlement toward Invoice /);
  assert.equal(receiptPdf.lines[0].note, subject);
});

test("an invoice without its own subject shows its order's subject on the receipt", () => {
  const orderId = orders.saveSalesOrder(businessId, userId, { customerId, date: today, subject: "Annual maintenance 2027", lines: [line] } as never, "issue");
  const invoiceId = invoices.createInvoice(businessId, userId, {
    customerId, invoiceDate: today, dueDate: today, currencyCode: "AED", salesOrderId: orderId,
    lines: [{ description: "Work", quantity: "1", unitPrice: "100", salesAccountId: incomeAccount, taxCodeId: salesTax }],
  } as never, "post");
  assert.equal(invoices.getInvoice(businessId, userId, invoiceId)!.invoice.subject, null);
  const receipt = createReceipt(businessId, userId, { customerId, invoiceId, date: today, bankAccountId: bank, amount: "105.00" }) as { id: string } | string;
  const receiptId = typeof receipt === "string" ? receipt : receipt.id;
  assert.equal(pdf("sales-receipt", receiptId).lines[0].note, "Annual maintenance 2027");
});
