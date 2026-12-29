import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";

Object.assign(process.env, {
  ERP_DATA_DIR: mkdtempSync(path.join(tmpdir(), "modern-erp-invoice-fields-")),
  BETTER_AUTH_SECRET: "e2e-secret-invoice-fields-attachments",
  NODE_ENV: "test",
});
delete process.env.SMTP_HOST;

const { seedDemoData } = await import("../../src/core/db/seed");
const { getBusinessDb } = await import("../../src/core/db/business");
const { createCustomer } = await import("../../src/modules/customers/customer-service");
const quotes = await import("../../src/modules/sales-quotes/quote-service");
const orders = await import("../../src/modules/sales-orders/sales-order-service");
const invoices = await import("../../src/modules/sales-invoices/invoice-service");
const creditNotes = await import("../../src/modules/sales-credit-notes/credit-note-service");
const { sendDocumentEmail } = await import("../../src/modules/email/document-email-send");
const { getEmailAttachmentLimit } = await import("../../src/modules/email/attachment-limit-service");

const seeded = await seedDemoData();
const businessId = seeded.business.id;
const userId = seeded.admin.id;
const { sqlite } = getBusinessDb(businessId, userId);
const vat5 = (sqlite.prepare("SELECT id FROM tax_codes WHERE rate_basis_points = 500 AND direction IN ('sales','both') AND vat_category = 'standard' AND is_active = 1 LIMIT 1").get() as { id: string }).id;
const income = (sqlite.prepare("SELECT id FROM accounts WHERE type = 'income' AND is_active = 1 LIMIT 1").get() as { id: string }).id;
const customerId = createCustomer(businessId, userId, { name: "Fields Customer", email: "buyer@example.com", isActive: true });
const line = { description: "Work", quantity: "1", unitPrice: "100", discountType: "none", discountValue: "", taxCodeId: vat5 };
const invoiceLine = { ...line, salesAccountId: income };
const row = (table: string, id: string) => sqlite.prepare(`SELECT * FROM ${table} WHERE id = ?`).get(id) as Record<string, any>;

test("an invoice made from an order also links the order's quote, on create and on edit", () => {
  const quoteId = quotes.saveSalesQuote(businessId, userId, { customerId, date: "2026-12-01", lines: [line] } as never, "issue");
  const orderId = orders.saveSalesOrder(businessId, userId, { customerId, date: "2026-12-02", salesQuoteId: quoteId, lines: [line] } as never, "issue");
  const invoiceId = invoices.createInvoice(businessId, userId, { customerId, invoiceDate: "2026-12-03", dueDate: "2026-12-31", currencyCode: "AED", salesOrderId: orderId, lines: [invoiceLine] } as never, "draft");
  assert.equal(row("sales_invoices", invoiceId).quote_id, quoteId);
  assert.equal(invoices.getInvoice(businessId, userId, invoiceId)!.invoice.quoteId, quoteId);

  // Saved from the edit form with the quote field empty: still the order's quote.
  invoices.updateInvoice(businessId, userId, invoiceId, { customerId, invoiceDate: "2026-12-04", dueDate: "2026-12-31", currencyCode: "AED", salesOrderId: orderId, quoteId: "", lines: [invoiceLine] } as never, "draft");
  assert.equal(row("sales_invoices", invoiceId).quote_id, quoteId);
  // The quote lists the invoice once.
  assert.deepEqual(quotes.getSalesQuote(businessId, userId, quoteId)!.linkedInvoices.map((invoice: { id: string }) => invoice.id), [invoiceId]);
});

test("without a VAT date the invoice's VAT date is its date; a credit note follows its own date and the invoice's emirate", () => {
  const invoiceId = invoices.createInvoice(businessId, userId, { customerId, invoiceDate: "2026-12-03", dueDate: "2026-12-31", currencyCode: "AED", supplyEmirate: "sharjah", lines: [invoiceLine] } as never, "post");
  const invoice = row("sales_invoices", invoiceId);
  assert.deepEqual([invoice.tax_date, invoice.supply_emirate, invoice.payment_means_code], ["2026-12-03", "sharjah", null]);

  const noteId = creditNotes.saveCreditNote(businessId, userId, { customerId, einvoiceReasonCode: "DL8.61.1.D", sourceInvoiceId: invoiceId, date: "2026-12-04", reason: "Return", lines: [invoiceLine] } as never, "post");
  const note = row("sales_credit_notes", noteId);
  assert.deepEqual([note.tax_date, note.supply_emirate], ["2026-12-04", "sharjah"]);
});

test("files added to a document email are sent with it, logged by name only, and refused over the limit", async () => {
  const limit = await getEmailAttachmentLimit(businessId, userId);
  assert.deepEqual(limit, { maxBytes: 20 * 1024 * 1024, source: "default" });

  const invoiceId = invoices.createInvoice(businessId, userId, { customerId, invoiceDate: "2026-12-03", dueDate: "2026-12-31", currencyCode: "AED", lines: [invoiceLine] } as never, "post");
  const number = row("sales_invoices", invoiceId).invoice_number as string;
  const context = { userId, userEmail: "admin@example.com", businessName: "Biz", businessCurrency: "AED" };
  const input = { to: "buyer@example.com", subject: `Invoice ${number}`, messageHtml: "<p>Please find attached.</p>", attachPdf: true };
  const small = [{ filename: "drawing.zip", data: Buffer.alloc(300_000, 1), contentType: "application/zip" }];
  const sent = await sendDocumentEmail(context, businessId, "sales-invoice", invoiceId, number, input, small);
  assert.equal(sent.error, undefined);
  const logged = row("sent_emails", (sent as { emailId: string }).emailId);
  assert.equal(logged.attachment_filename, `${number}.pdf\ndrawing.zip`);
  assert.ok(logged.attachment_size_bytes > 300_000);
  // Nothing of the file is kept beyond its name and size.
  assert.equal(JSON.stringify(logged).includes("AQEBAQ"), false);

  const big = [{ filename: "survey.zip", data: Buffer.alloc(21 * 1024 * 1024, 1), contentType: "application/zip" }];
  const refused = await sendDocumentEmail(context, businessId, "sales-invoice", invoiceId, number, input, big);
  assert.ok(refused.error);
  assert.match((refused as { error: string }).error, /mail server accepts up to 20 MB/);
});
