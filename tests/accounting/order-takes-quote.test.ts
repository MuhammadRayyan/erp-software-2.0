import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";

// An order made after its quote was already invoiced or delivered: it takes that along when it is issued, says
// so, and gives it back when it is cancelled. Nothing is billed twice and no amount changes. Both sides.
Object.assign(process.env, { ERP_DATA_DIR: mkdtempSync(path.join(tmpdir(), "modern-erp-takes-")), BETTER_AUTH_SECRET: "e2e-secret-takes", NODE_ENV: "test" });

const { seedDemoData } = await import("../../src/core/db/seed");
const { getBusinessDb } = await import("../../src/core/db/business");
const { getBusinessTodayIso } = await import("../../src/core/format");
const { createCustomer } = await import("../../src/modules/customers/customer-service");
const { createSupplier } = await import("../../src/modules/suppliers/supplier-service");
const sq = await import("../../src/modules/sales-quotes/quote-service");
const { createInvoiceFromSalesQuote } = await import("../../src/modules/sales-quotes/quote-invoicing");
const so = await import("../../src/modules/sales-orders/sales-order-service");
const si = await import("../../src/modules/sales-invoices/invoice-service");
const spf = await import("../../src/modules/sales-proformas/proforma-service");
const pq = await import("../../src/modules/purchase-quotes/purchase-quote-service");
const po = await import("../../src/modules/purchase-orders/purchase-order-service");
const pi = await import("../../src/modules/purchase-invoices/purchase-invoice-service");
const ppf = await import("../../src/modules/purchase-proformas/proforma-service");
const { saveDeliveryNote } = await import("../../src/modules/inventory/delivery-note-service");
const { saveGoodsReceipt } = await import("../../src/modules/inventory/goods-receipt-service");
const { sayingWhatItTook } = await import("../../src/modules/documents/engine/order-takes-quote");
const { salesInvoiceStart } = await import("../../src/modules/sales-invoices/invoice-start");
const { purchaseInvoiceStart } = await import("../../src/modules/purchase-invoices/bill-start");

const seeded = await seedDemoData();
const b = seeded.business.id;
const u = seeded.admin.id;
const { sqlite } = getBusinessDb(b, u);
const today = getBusinessTodayIso();
const id = (value: unknown) => (typeof value === "string" ? value : (value as { id: string }).id);
const customerId = createCustomer(b, u, { name: "Takes Customer LLC", isActive: true });
const supplierId = id(createSupplier(b, u, { name: "Takes Supplier LLC" } as never));
const line = (taxCodeId: string) => ({ itemId: "", description: "Work", quantity: "1", unitPrice: "10000", discountType: "none", discountValue: "0", projectId: "", taxCodeId });
const VAT = "tax-uae-vat-5";
const VAT_IN = "tax-uae-vat-5-purchases";
const quote = () => id(sq.saveSalesQuote(b, u, { customerId, date: today, lines: [line(VAT)] } as never, "issue"));
const order = (salesQuoteId: string, intent: "draft" | "issue" = "issue", extra: object = {}) => id(so.saveSalesOrder(b, u, { customerId, date: today, salesQuoteId, lines: [line(VAT)], ...extra } as never, intent));
const O = (orderId: string) => so.getSalesOrder(b, u, orderId)!;
const orderOf = (table: string, documentId: string, column = "sales_order_id") => sqlite.prepare(`SELECT ${column} FROM ${table} WHERE id = ?`).pluck().get(documentId);
const number = (table: string, column: string, documentId: string) => sqlite.prepare(`SELECT ${column} FROM ${table} WHERE id = ?`).pluck().get(documentId) as string;
const invoiced = (quoteId: string, value: string, post = true) => { const invoiceId = createInvoiceFromSalesQuote(b, u, quoteId, { mode: "percentage", value }); if (post) si.postInvoice(b, u, invoiceId); return invoiceId; };
const books = () => JSON.stringify([sqlite.prepare("SELECT * FROM journal_lines ORDER BY id").all(), sqlite.prepare("SELECT * FROM tax_entries ORDER BY id").all()]);

test("the quote's only order takes its invoice, pro forma and delivery note when it is issued, and says so", () => {
  const quoteId = quote();
  const invoiceId = invoiced(quoteId, "40");
  const proformaId = id(spf.saveSalesProforma(b, u, { customerId, date: today, salesQuoteId: quoteId, lines: [line(VAT)] } as never, "issue"));
  const noteId = id(saveDeliveryNote(b, u, { customerId, date: today, salesQuoteId: quoteId, updatesStock: false, lines: [{ description: "Work", quantity: "0.4" }] } as never, "post"));
  const before = books();
  const orderId = order(quoteId, "draft");
  assert.deepEqual([orderOf("sales_invoices", invoiceId), O(orderId).quoteDocuments.takes.length, O(orderId).quoteDocuments.stays.length], [null, 3, 0], "a draft binds nobody, and names them");
  const { taken } = sayingWhatItTook(b, u, "sales", orderId, () => (so.issueSalesOrder(b, u, orderId), orderId));
  assert.equal(taken, `${number("sales_invoices", "invoice_number", invoiceId)}, ${number("sales_proformas", "proforma_number", proformaId)} and ${number("delivery_notes", "delivery_number", noteId)} are on this order now`);
  assert.deepEqual([orderOf("sales_invoices", invoiceId), orderOf("sales_proformas", proformaId), orderOf("delivery_notes", noteId)], [orderId, orderId, orderId]);
  assert.deepEqual([O(orderId).invoicing.amounts.invoiced.total, O(orderId).invoicing.amounts.remaining.total, O(orderId).fulfilment.documents.length], [420_000, 630_000, 1]);
  assert.equal(salesInvoiceStart(b, u, { orderId })!.partOf!.remaining.total, 630_000, "Convert offers the rest");
  assert.equal(books(), before, "only the links change");
  assert.ok(sqlite.prepare("SELECT 1 FROM document_history WHERE document_id = ?").get(invoiceId) && sqlite.prepare("SELECT 1 FROM activity_logs WHERE entity_id = ? AND summary LIKE 'Put % on order %'").get(invoiceId));

  // Cancelling gives everything back; the quote stays accepted, because its invoice still stands.
  const state = O(orderId).state;
  assert.deepEqual([state.cancelBlock, state.returnsToQuote.length], [null, 3]);
  so.cancelSalesOrder(b, u, orderId);
  assert.deepEqual([orderOf("sales_invoices", invoiceId), orderOf("sales_proformas", proformaId), orderOf("delivery_notes", noteId)], [null, null, null]);
  assert.deepEqual([number("sales_orders", "document_status", orderId), number("sales_quotes", "document_status", quoteId)], ["cancelled", "accepted"]);
  assert.equal(books(), before);
  // Reopened, it has them again.
  so.reopenSalesOrder(b, u, orderId);
  assert.deepEqual([orderOf("sales_invoices", invoiceId), O(orderId).order.documentStatus], [orderId, "active"]);
});

test("an invoice for the whole quote completes the order made after it; cancelled, reopened, the same again", () => {
  const quoteId = quote();
  const invoiceId = invoiced(quoteId, "100");
  const orderId = order(quoteId);
  assert.equal(O(orderId).order.documentStatus, "completed");
  assert.equal(O(orderId).state.cancelBlock, null);
  so.cancelSalesOrder(b, u, orderId);
  assert.deepEqual([O(orderId).order.documentStatus, orderOf("sales_invoices", invoiceId)], ["cancelled", null]);
  so.reopenSalesOrder(b, u, orderId);
  assert.deepEqual([O(orderId).order.documentStatus, orderOf("sales_invoices", invoiceId)], ["completed", orderId]);
});

test("what was made from the order itself still holds it, and nothing went back when it can't be cancelled", () => {
  const quoteId = quote();
  const invoiceId = invoiced(quoteId, "40");
  const orderId = order(quoteId);
  const own = so.createInvoiceFromSalesOrder(b, u, orderId, { mode: "percentage", value: "10" });
  assert.throws(() => so.cancelSalesOrder(b, u, orderId), new RegExp(`${number("sales_invoices", "invoice_number", own)} is a draft made from this order`));
  assert.equal(orderOf("sales_invoices", invoiceId), orderId);
});

test("what was made between drafting and issuing the order goes back too: a draft invoice, a pro forma, a delivery note", () => {
  const quoteId = quote();
  const start = salesInvoiceStart(b, u, { quoteId })!;
  const orderId = order(quoteId, "draft");
  const draftId = si.createInvoice(b, u, start.initial as never, "draft");
  const proformaId = id(spf.saveSalesProforma(b, u, { customerId, date: today, salesQuoteId: quoteId, lines: [line(VAT)] } as never, "issue"));
  const noteId = id(saveDeliveryNote(b, u, { customerId, date: today, salesQuoteId: quoteId, updatesStock: false, lines: [{ description: "Work", quantity: "0.4" }] } as never, "post"));
  so.issueSalesOrder(b, u, orderId);
  const linked = () => [orderOf("sales_invoices", draftId), orderOf("sales_proformas", proformaId), orderOf("delivery_notes", noteId)];
  assert.deepEqual(linked(), [orderId, orderId, orderId]);
  assert.deepEqual([O(orderId).state.cancelBlock, O(orderId).state.returnsToQuote.length], [null, 3]);
  // One that is made from the order itself stays with it.
  const own = id(spf.saveSalesProforma(b, u, { customerId, date: today, salesQuoteId: quoteId, salesOrderId: orderId, lines: [line(VAT)] } as never, "issue"));
  so.cancelSalesOrder(b, u, orderId);
  assert.deepEqual([...linked(), orderOf("sales_proformas", own)], [null, null, null, orderId]);
});

test("an invoice the provider refused is taken over and given back; one the tax authority refused stays where it is", () => {
  const eInvoice = (invoiceId: string, status: string, stage: string | null) => {
    sqlite.prepare("DELETE FROM einvoice_documents WHERE source_id = ?").run(invoiceId);
    sqlite.prepare("INSERT INTO einvoice_documents (id, source_type, source_id, document_type, uuid, specification_version, status, rejection_stage, environment, validation_json, attempt_count, created_at, updated_at) VALUES (?, 'sales_invoice', ?, 'invoice', ?, '1', ?, ?, 'sandbox', '{}', 1, 'x', 'x')")
      .run(`e-${invoiceId}`, invoiceId, `e-${invoiceId}`, status, stage);
  };
  const refused = quote();
  const invoiceId = invoiced(refused, "40");
  eInvoice(invoiceId, "Rejected", "provider");
  const orderId = order(refused);
  assert.equal(orderOf("sales_invoices", invoiceId), orderId);
  assert.equal(O(orderId).state.cancelBlock, null);
  so.cancelSalesOrder(b, u, orderId);
  assert.equal(orderOf("sales_invoices", invoiceId), null);

  // It went out after the order took it: it can't change, so it holds the order.
  const sent = quote();
  const gone = invoiced(sent, "40");
  const holding = order(sent);
  eInvoice(gone, "Rejected", "exchange");
  assert.match(O(holding).state.cancelBlock!.text, /invoiced on this order/);
  assert.throws(() => so.cancelSalesOrder(b, u, holding));
});

test("not with a second order, for another customer, in another currency, or once it is sent as an e-invoice", () => {
  const two = quote();
  const loose = invoiced(two, "40");
  sqlite.prepare("UPDATE sales_invoices SET sales_order_id = NULL WHERE id = ?").run(loose);
  const first = order(two);
  sqlite.prepare("UPDATE sales_invoices SET sales_order_id = NULL WHERE id = ?").run(loose);
  const second = order(two);
  assert.deepEqual([orderOf("sales_invoices", loose), O(second).quoteDocuments.stays.length], [null, 1], "two orders: it is not guessed");
  assert.ok(first);

  const dollars = quote();
  const inDirhams = invoiced(dollars, "40");
  sqlite.prepare("INSERT OR IGNORE INTO currencies (code, name, symbol, minor_unit, is_active, created_at, updated_at) VALUES ('USD', 'US Dollar', '$', 2, 1, 'x', 'x')").run();
  const foreign = order(dollars, "issue", { currencyCode: "USD", exchangeRateToBase: "3.6725", exchangeRateDate: today, exchangeRateSource: "Manual" });
  assert.deepEqual([orderOf("sales_invoices", inDirhams), O(foreign).quoteDocuments.stays.length], [null, 1]);

  const sent = quote();
  const accepted = invoiced(sent, "40");
  sqlite.prepare("DELETE FROM einvoice_documents WHERE source_id = ?").run(accepted);
  sqlite.prepare("INSERT INTO einvoice_documents (id, source_type, source_id, document_type, uuid, specification_version, status, environment, validation_json, attempt_count, created_at, updated_at) VALUES ('sent-1', 'sales_invoice', ?, 'invoice', 'sent-1', '1.0.5', 'Accepted', 'mock', '{}', 1, 'x', 'x')").run(accepted);
  const after = order(sent);
  assert.deepEqual([orderOf("sales_invoices", accepted), O(after).quoteDocuments.stays[0]?.number], [null, number("sales_invoices", "invoice_number", accepted)], "it can't change any more, and the order names it");
});

test("a supplier's quote: the purchase order takes the goods receipt, the pro forma and the bill made from it", () => {
  const quoteId = id(pq.savePurchaseQuote(b, u, { supplierId, date: today, lines: [line(VAT_IN)] } as never, "issue"));
  const receiptId = id(saveGoodsReceipt(b, u, { supplierId, date: today, purchaseQuoteId: quoteId, updatesStock: false, lines: [{ description: "Work", quantity: "0.4", unitCost: "10000" }] } as never, "post"));
  const proformaId = id(ppf.savePurchaseProforma(b, u, { supplierId, date: today, purchaseQuoteId: quoteId, requestMode: "percentage", requestValue: "40", lines: [line(VAT_IN)] } as never, "issue"));
  const start = purchaseInvoiceStart(b, u, { proformaId })!;
  assert.deepEqual([start.partOf!.start.mode, start.partOf!.start.value, start.initial.lines[0].partQuantity], ["percentage", "40", "1"]);
  const billId = id(pi.savePurchaseInvoice(b, u, { ...start.initial, supplierInvoiceNumber: "TAKES-1" } as never, "post"));
  const orderId = id(po.savePurchaseOrder(b, u, { supplierId, date: today, purchaseQuoteId: quoteId, lines: [line(VAT_IN)] } as never, "issue"));
  const linked = () => [orderOf("purchase_invoices", billId, "purchase_order_id"), orderOf("purchase_proformas", proformaId, "purchase_order_id"), orderOf("goods_receipts", receiptId, "purchase_order_id")];
  assert.deepEqual(linked(), [orderId, orderId, orderId]);
  assert.equal(po.getPurchaseOrder(b, u, orderId)!.invoicing.amounts.remaining.total, 630_000);
  po.cancelPurchaseOrder(b, u, orderId);
  assert.deepEqual(linked(), [null, null, null]);
});

test("a sales invoice from a pro forma opens with the advance it asks for and is remembered as its copy", () => {
  const proformaId = id(spf.saveSalesProforma(b, u, { customerId, date: today, requestMode: "percentage", requestValue: "40", lines: [line(VAT)] } as never, "issue"));
  const start = salesInvoiceStart(b, u, { proformaId })!;
  assert.deepEqual([start.partOf!.start, start.initial.lines[0].unitPrice, start.partOf!.noun], [{ mode: "percentage", value: "40", amountIncludesVat: false }, "4000.00", "pro forma"]);
  const invoiceId = si.createInvoice(b, u, start.initial as never, "post");
  assert.equal(orderOf("sales_proformas", proformaId, "sales_invoice_id"), invoiceId);
  const again = salesInvoiceStart(b, u, { proformaId })!;
  assert.deepEqual([again.partOf!.start.mode, again.initial.lines[0].partQuantity, again.made.length], ["remaining", "1", 1]);
});
