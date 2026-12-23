import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";

Object.assign(process.env, {
  ERP_DATA_DIR: mkdtempSync(path.join(tmpdir(), "modern-erp-purchase-subject-")),
  BETTER_AUTH_SECRET: "purchase-document-subject-secret",
  NODE_ENV: "test",
});

const { seedDemoData } = await import("../../src/core/db/seed");
const { getBusinessDb } = await import("../../src/core/db/business");
const { createSupplier } = await import("../../src/modules/suppliers/supplier-service");
const quotes = await import("../../src/modules/purchase-quotes/purchase-quote-service");
const orders = await import("../../src/modules/purchase-orders/purchase-order-service");
const invoices = await import("../../src/modules/purchase-invoices/purchase-invoice-service");
const { createSupplierPayment } = await import("../../src/modules/supplier-payments/supplier-payment-service");
const { documentSectionsInputOf } = await import("../../src/modules/document-sections/sections");
const { buildDocumentTemplateData } = await import("../../src/modules/document-templates/document-data-extractor");
const { getBusinessTodayIso } = await import("../../src/core/format");

const seeded = await seedDemoData();
const businessId = seeded.business.id;
const userId = seeded.admin.id;
const { sqlite } = getBusinessDb(businessId, userId);
const purchaseTax = (sqlite.prepare("SELECT id FROM tax_codes WHERE rate_basis_points = 500 AND vat_category = 'standard' AND direction IN ('purchases','both') AND is_active = 1 LIMIT 1").get() as { id: string }).id;
const expenseAccount = (sqlite.prepare("SELECT id FROM accounts WHERE type = 'expense' AND is_active = 1 LIMIT 1").get() as { id: string }).id;
const bank = (sqlite.prepare("SELECT default_bank_account_id AS id FROM business_accounting_settings WHERE id = 'default'").get() as { id: string }).id;
const supplierId = createSupplier(businessId, userId, { name: "Subject Supplier", isActive: true } as never);
const today = getBusinessTodayIso();
const line = { description: "Cable", quantity: "1", unitPrice: "100", discountType: "none" as const, discountValue: "0", taxCodeId: purchaseTax };
const billLine = { ...line, expenseAccountId: expenseAccount };
const pdf = (type: string, id: string) => buildDocumentTemplateData(businessId, userId, "Biz", "AED", type, id).data;

test("the subject carries from purchase quote to order to invoice, prints, and names the bill on its payment", () => {
  const subject = "Lighting for warehouse 4 <phase 2> & yard";
  const quoteId = quotes.savePurchaseQuote(businessId, userId, { supplierId, date: today, subject, lines: [line] } as never, "issue");
  const quote = quotes.getPurchaseQuote(businessId, userId, quoteId)!.quote;
  assert.equal(quote.subject, subject);
  assert.equal(pdf("purchase-quote", quoteId).subject, subject);

  const revisionId = quotes.createPurchaseQuoteRevision(businessId, userId, quoteId);
  assert.equal(quotes.getPurchaseQuote(businessId, userId, revisionId)!.quote.subject, subject, "a revision keeps it");
  quotes.deletePurchaseQuote(businessId, userId, revisionId);

  const orderId = orders.savePurchaseOrder(businessId, userId, { supplierId, date: today, purchaseQuoteId: quoteId, ...documentSectionsInputOf(quote), lines: [line] } as never, "issue");
  const order = orders.getPurchaseOrder(businessId, userId, orderId)!.order;
  assert.equal(order.subject, subject);
  assert.equal(pdf("purchase-order", orderId).subject, subject);

  const invoiceId = invoices.savePurchaseInvoice(businessId, userId, {
    supplierId, supplierInvoiceNumber: "SUBJ-1", invoiceDate: today, dueDate: today, currencyCode: "AED", purchaseOrderId: orderId,
    ...documentSectionsInputOf(order), lines: [billLine],
  } as never, "post");
  assert.equal(invoices.getPurchaseInvoice(businessId, userId, invoiceId)!.invoice.subject, subject);
  assert.equal(pdf("purchase-invoice", invoiceId).subject, subject);

  const copy = invoices.duplicatePurchaseInvoice(businessId, userId, invoiceId);
  assert.equal(invoices.getPurchaseInvoice(businessId, userId, copy)!.invoice.subject, subject, "a duplicate keeps it");

  const payment = createSupplierPayment(businessId, userId, { supplierId, purchaseInvoiceId: invoiceId, date: today, bankAccountId: bank, amount: "105.00" } as never) as { id: string } | string;
  const paymentId = typeof payment === "string" ? payment : payment.id;
  assert.equal(pdf("supplier-payment", paymentId).lines[0].note?.split("\n").at(-1), subject);
});

test("a bill without its own subject shows its order's on the payment; clearing a subject stores nothing", () => {
  const orderId = orders.savePurchaseOrder(businessId, userId, { supplierId, date: today, subject: "Annual AMC 2027", lines: [line] } as never, "issue");
  const invoiceId = invoices.savePurchaseInvoice(businessId, userId, {
    supplierId, supplierInvoiceNumber: "SUBJ-2", invoiceDate: today, dueDate: today, currencyCode: "AED", purchaseOrderId: orderId, lines: [billLine],
  } as never, "post");
  assert.equal(invoices.getPurchaseInvoice(businessId, userId, invoiceId)!.invoice.subject, null);
  const payment = createSupplierPayment(businessId, userId, { supplierId, purchaseInvoiceId: invoiceId, date: today, bankAccountId: bank, amount: "105.00" } as never) as { id: string } | string;
  assert.equal(pdf("supplier-payment", typeof payment === "string" ? payment : payment.id).lines[0].note?.split("\n").at(-1), "Annual AMC 2027");

  const draftId = invoices.savePurchaseInvoice(businessId, userId, { supplierId, supplierInvoiceNumber: "SUBJ-3", invoiceDate: today, dueDate: today, currencyCode: "AED", subject: "Temporary", lines: [billLine] } as never, "draft");
  invoices.savePurchaseInvoice(businessId, userId, { supplierId, supplierInvoiceNumber: "SUBJ-3", invoiceDate: today, dueDate: today, currencyCode: "AED", subject: "   ", lines: [billLine] } as never, "draft", draftId);
  assert.equal(invoices.getPurchaseInvoice(businessId, userId, draftId)!.invoice.subject, null);
  assert.throws(() => invoices.savePurchaseInvoice(businessId, userId, { supplierId, supplierInvoiceNumber: "SUBJ-4", invoiceDate: today, dueDate: today, currencyCode: "AED", subject: "x".repeat(201), lines: [billLine] } as never, "draft"), /subject under 200/);
});

test("the VAT date follows the invoice date when none is given", () => {
  const invoiceId = invoices.savePurchaseInvoice(businessId, userId, { supplierId, supplierInvoiceNumber: "TAXDATE-1", invoiceDate: "2026-11-20", dueDate: "2026-12-20", currencyCode: "AED", taxDate: "", lines: [billLine] } as never, "draft");
  assert.equal(invoices.getPurchaseInvoice(businessId, userId, invoiceId)!.invoice.taxDate, "2026-11-20");
  invoices.savePurchaseInvoice(businessId, userId, { supplierId, supplierInvoiceNumber: "TAXDATE-1", invoiceDate: "2026-11-25", dueDate: "2026-12-20", currencyCode: "AED", taxDate: "", lines: [billLine] } as never, "draft", invoiceId);
  assert.equal(invoices.getPurchaseInvoice(businessId, userId, invoiceId)!.invoice.taxDate, "2026-11-25", "moving the invoice date moves the VAT date");
});

test("the purchase quote's Invoices list every live bill made through its orders, with the order", () => {
  const quoteId = quotes.savePurchaseQuote(businessId, userId, { supplierId, date: today, lines: [line] } as never, "issue");
  const orderA = orders.savePurchaseOrder(businessId, userId, { supplierId, date: today, purchaseQuoteId: quoteId, lines: [line] } as never, "issue");
  const orderB = orders.savePurchaseOrder(businessId, userId, { supplierId, date: today, purchaseQuoteId: quoteId, lines: [line] } as never, "issue");
  const bill = (orderId: string, number: string) => invoices.savePurchaseInvoice(businessId, userId, {
    supplierId, supplierInvoiceNumber: number, invoiceDate: today, dueDate: today, currencyCode: "AED", purchaseOrderId: orderId, lines: [billLine],
  } as never, "post");
  const billA = bill(orderA, "PQI-A");
  const billB = bill(orderB, "PQI-B");
  const voided = bill(orderB, "PQI-VOID");
  invoices.voidPurchaseInvoice(businessId, userId, voided);
  // A bill of an unrelated order stays out.
  const elsewhere = orders.savePurchaseOrder(businessId, userId, { supplierId, date: today, lines: [line] } as never, "issue");
  bill(elsewhere, "PQI-OTHER");

  const rows = quotes.listPurchaseQuoteInvoices(businessId, userId, quoteId);
  assert.deepEqual(rows.map((row) => row.id).sort(), [billA, billB].sort(), "live bills through the quote's orders only");
  const orderNumber = (id: string) => orders.getPurchaseOrder(businessId, userId, id)!.order.orderNumber;
  assert.deepEqual(rows.map((row) => [row.id, row.order_id, row.order_number]).sort(), [[billA, orderA, orderNumber(orderA)], [billB, orderB, orderNumber(orderB)]].sort());
  assert.deepEqual(rows.map((row) => row.supplier_invoice_number).sort(), ["PQI-A", "PQI-B"]);
  // The order page's list is the same rows for that order.
  assert.deepEqual(orders.getPurchaseOrder(businessId, userId, orderA)!.relatedInvoices.map((row) => row.id), [billA]);
});
