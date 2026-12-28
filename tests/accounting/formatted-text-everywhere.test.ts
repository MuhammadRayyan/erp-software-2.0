import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";

// Formatted text on every document with line items: a formatted description, a
// section with a table and formatted terms go through every copy, conversion,
// revision and posting as they were typed, a plain line stays plain, and every
// document prints them.

Object.assign(process.env, {
  ERP_DATA_DIR: mkdtempSync(path.join(tmpdir(), "modern-erp-formatted-everywhere-")),
  BETTER_AUTH_SECRET: "formatted-everywhere-test-secret",
  NODE_ENV: "test",
});

const { seedDemoData } = await import("../../src/core/db/seed");
const { getBusinessDb } = await import("../../src/core/db/business");
const { createCustomer } = await import("../../src/modules/customers/customer-service");
const { createSupplier } = await import("../../src/modules/suppliers/supplier-service");
const salesQuotes = await import("../../src/modules/sales-quotes/quote-service");
const salesOrders = await import("../../src/modules/sales-orders/sales-order-service");
const salesProformas = await import("../../src/modules/sales-proformas/proforma-service");
const invoices = await import("../../src/modules/sales-invoices/invoice-service");
const creditNotes = await import("../../src/modules/sales-credit-notes/credit-note-service");
const deliveryNotes = await import("../../src/modules/inventory/delivery-note-service");
const purchaseQuotes = await import("../../src/modules/purchase-quotes/purchase-quote-service");
const purchaseOrders = await import("../../src/modules/purchase-orders/purchase-order-service");
const purchaseProformas = await import("../../src/modules/purchase-proformas/proforma-service");
const bills = await import("../../src/modules/purchase-invoices/purchase-invoice-service");
const debitNotes = await import("../../src/modules/debit-notes/debit-note-service");
const goodsReceipts = await import("../../src/modules/inventory/goods-receipt-service");
const stockForms = await import("../../src/modules/inventory/stock-document-form-data");
const prefill = await import("../../src/modules/documents/engine/document-prefill");
const { withLineAccount } = await import("../../src/modules/documents/engine/document-input-helpers");
const { documentSectionsInputOf } = await import("../../src/modules/document-sections/sections");
const { buildDocumentTemplateData } = await import("../../src/modules/document-templates/document-data-extractor");
const { renderLayoutDocument, parseLayout } = await import("../../src/modules/document-templates/layout/layout-html");
const parts = await import("../../src/modules/document-templates/layout/parts");
const { resolveDocumentVariant } = await import("../../src/modules/document-templates/document-variant");
const { defaultSettings } = await import("../../src/modules/document-templates/template-settings");

const seeded = await seedDemoData();
const businessId = seeded.business.id;
const userId = seeded.admin.id;
const { sqlite } = getBusinessDb(businessId, userId);
const SALES = "acct-sales-4000";
const EXPENSE = "acct-purchases-6100";
const VAT = "tax-uae-vat-5";
const PVAT = "tax-uae-vat-5-purchases";
const today = "2026-12-10";
const id = (value: unknown) => (typeof value === "string" ? value : (value as { id: string }).id);
const customerId = createCustomer(businessId, userId, { name: "Everywhere Customer LLC", isActive: true } as never) as unknown as string;
const supplierId = createSupplier(businessId, userId, { name: "Everywhere Supplier LLC", isActive: true } as never) as unknown as string;

const text = (value: string, ...marks: unknown[]) => (marks.length ? { type: "text", text: value, marks } : { type: "text", text: value });
const p = (...content: unknown[]) => ({ type: "paragraph", content });
const RICH = { type: "doc", content: [p(text("Butterfly valve", { type: "bold" }), text(" DN100", { type: "accent" })), { type: "bulletList", content: ["Body: ductile iron", "Seat: EPDM"].map((item) => ({ type: "listItem", content: [p(text(item))] })) }] };
const WORDS = "Butterfly valve DN100\n• Body: ductile iron\n• Seat: EPDM";
const PLAIN = "Delivery to site";
const cell = (value: string, type = "tableCell") => ({ type, content: [p(text(value))] });
const SECTIONS = [{
  id: "scope", kind: "text", placement: "above", title: "Scope of supply", showAsTable: true, numberRows: false, showOnPdf: true,
  body: { type: "doc", content: [p(text("As agreed on site:")), { type: "table", attrs: { numberRows: true }, content: [{ type: "tableRow", content: [cell("Area", "tableHeader"), cell("Work", "tableHeader")] }, { type: "tableRow", content: [cell("Roof"), cell("Pipework")] }] }] },
}];
const TERMS = [{ id: "pay", sourceId: null, title: "Payment", body: { type: "doc", content: [p(text("50% advance", { type: "underline" }))] } }];
const line = (taxCodeId: string, extra: object = {}) => [
  { itemId: "", description: WORDS, descriptionRich: RICH, quantity: "4", unitPrice: "150", discountType: "none", discountValue: "0", taxCodeId, projectId: "", ...extra },
  { itemId: "", description: PLAIN, quantity: "1", unitPrice: "100", discountType: "none", discountValue: "0", taxCodeId, projectId: "", ...extra },
];
const head = { currencyCode: "AED", exchangeRateToBase: "1", exchangeRateDate: today, exchangeRateSource: "Base", contentSections: SECTIONS, termsSections: TERMS };

/** Asserts that a stored document still says and looks what the first one did: its lines, and (unless `sections` is false) its section. */
function same(what: string, table: string, linesTable: string, parent: string, documentId: string, options: { sections?: boolean; terms?: boolean } = {}) {
  const { sections = true, terms = sections } = options;
  const rows = sqlite.prepare(`SELECT description, description_rich FROM ${linesTable} WHERE ${parent} = ? ORDER BY position`).all(documentId) as { description: string; description_rich: string | null }[];
  assert.deepEqual(rows.map((row) => row.description), [WORDS, PLAIN], `${what}: wording`);
  assert.deepEqual(rows.map((row) => row.description_rich && JSON.parse(row.description_rich)), [RICH, null], `${what}: formatting`);
  const header = sqlite.prepare(`SELECT * FROM ${table} WHERE id = ?`).get(documentId) as Record<string, string | null>;
  if (sections) assert.deepEqual(JSON.parse(header.content_sections!), SECTIONS, `${what}: sections`);
  if (terms) assert.deepEqual(JSON.parse(header.terms_sections!), TERMS, `${what}: terms`);
}
function prints(type: string, documentId: string) {
  const { data } = buildDocumentTemplateData(businessId, userId, "Everywhere", "AED", type as never, documentId);
  const look = parts.normalizeTemplateSettings({ ...defaultSettings, templateType: "layout", layout: parts.presetPage("modern") } as never);
  const html = renderLayoutDocument(parts.expandPage(parseLayout(look.layout)), { data, variant: resolveDocumentVariant(type as never, look, data), settings: look } as never);
  assert.match(html, /<strong>Butterfly valve<\/strong><span style="color:#dc2626"> DN100<\/span>/, `${type}: prints the formatting`);
  assert.match(html, /<span class="l-marker">•<\/span><div><p>Body: ductile iron<\/p>/, `${type}: prints the list`);
}
const check = {
  quote: (what: string, documentId: string) => same(what, "sales_quotes", "sales_quote_lines", "quote_id", documentId),
  order: (what: string, documentId: string) => same(what, "sales_orders", "sales_order_lines", "order_id", documentId),
  proforma: (what: string, documentId: string) => same(what, "sales_proformas", "sales_proforma_lines", "proforma_id", documentId),
  invoice: (what: string, documentId: string) => same(what, "sales_invoices", "sales_invoice_lines", "invoice_id", documentId),
  credit: (what: string, documentId: string, options?: object) => same(what, "sales_credit_notes", "sales_credit_note_lines", "credit_note_id", documentId, options),
  // Commercial terms are not copied to delivery papers.
  delivery: (what: string, documentId: string) => same(what, "delivery_notes", "delivery_note_lines", "delivery_note_id", documentId, { terms: false }),
  purchaseQuote: (what: string, documentId: string) => same(what, "purchase_quotes", "purchase_quote_lines", "quote_id", documentId),
  purchaseOrder: (what: string, documentId: string) => same(what, "purchase_orders", "purchase_order_lines", "purchase_order_id", documentId),
  purchaseProforma: (what: string, documentId: string) => same(what, "purchase_proformas", "purchase_proforma_lines", "proforma_id", documentId),
  bill: (what: string, documentId: string) => same(what, "purchase_invoices", "purchase_invoice_lines", "purchase_invoice_id", documentId),
  debit: (what: string, documentId: string, options?: object) => same(what, "debit_notes", "debit_note_lines", "debit_note_id", documentId, options),
  receipt: (what: string, documentId: string) => same(what, "goods_receipts", "goods_receipt_lines", "goods_receipt_id", documentId, { terms: false }),
};

test("sales: quote, revision, order, pro forma, invoice, credit note and delivery note", () => {
  const quoteId = id(salesQuotes.saveSalesQuote(businessId, userId, { ...head, customerId, date: today, lines: line(VAT) } as never, "issue"));
  check.quote("quote", quoteId);
  const quote = salesQuotes.getSalesQuote(businessId, userId, quoteId)!;
  const fromQuote = { ...head, ...documentSectionsInputOf(quote.quote), customerId };

  const orderId = id(salesOrders.saveSalesOrder(businessId, userId, { ...fromQuote, date: today, lines: prefill.orderLinesFromQuote(quote.lines, "AED", 2, VAT) } as never, "issue"));
  check.order("order from a quote", orderId);
  prints("sales-order", orderId);
  check.order("revision of an order", id(salesOrders.createSalesOrderRevision(businessId, userId, orderId)));

  const proformaId = id(salesProformas.saveSalesProforma(businessId, userId, { ...fromQuote, date: today, lines: prefill.orderLinesFromQuote(quote.lines, "AED", 2, VAT) } as never, "issue"));
  check.proforma("pro forma from a quote", proformaId);
  prints("sales-proforma", proformaId);
  check.invoice("invoice from a pro forma", id(salesProformas.createInvoiceFromSalesProforma(businessId, userId, proformaId, { mode: "remaining" })));

  const second = id(salesOrders.saveSalesOrder(businessId, userId, { ...fromQuote, date: today, lines: prefill.orderLinesFromQuote(quote.lines, "AED", 2, VAT) } as never, "issue"));
  const part = id(salesOrders.createInvoiceFromSalesOrder(businessId, userId, second, { mode: "percentage", value: "40" }));
  check.invoice("40% invoice from an order", part);
  invoices.postInvoice(businessId, userId, part);
  check.invoice("the same, posted from its page", part);
  check.invoice("the rest of the order", id(salesOrders.createInvoiceFromSalesOrder(businessId, userId, second, { mode: "remaining" })));

  const invoiceId = id(invoices.createInvoice(businessId, userId, { ...fromQuote, invoiceDate: today, dueDate: today, lines: prefill.invoiceLinesFromOrder(quote.lines, "AED", 2, { field: "salesAccountId", id: SALES }, VAT) } as never, "post"));
  check.invoice("invoice from a quote", invoiceId);
  prints("sales-invoice", invoiceId);
  check.invoice("copy of an invoice", id(invoices.duplicateInvoice(businessId, userId, invoiceId)));

  for (const [source, sourceId] of [["quoteId", quoteId], ["orderId", second], ["invoiceId", invoiceId]] as const) {
    const input = stockForms.newDeliveryNoteInput(businessId, userId, { [source]: sourceId });
    const deliveryId = id(deliveryNotes.saveDeliveryNote(businessId, userId, { ...input, updatesStock: false }, "draft"));
    check.delivery(`delivery note from ${source}`, deliveryId);
    deliveryNotes.saveDeliveryNote(businessId, userId, deliveryNotes.deliveryNoteToInput(deliveryNotes.getDeliveryNote(businessId, userId, deliveryId)!), "draft", deliveryId);
    check.delivery("the same, edited and saved", deliveryId);
    prints("delivery-note", deliveryId);
  }

  // A credit note starts without the invoice's sections: it may credit only a part of them.
  const source = creditNotes.creditableSourceInvoice(businessId, userId, invoiceId)!;
  const noteId = id(creditNotes.saveCreditNote(businessId, userId, { ...head, customerId, sourceInvoiceId: invoiceId, date: today, reason: "Returned", lines: prefill.creditNoteLinesFromInvoice(source.lines, "AED", 2) } as never, "draft"));
  check.credit("credit note from an invoice", noteId);
  check.credit("copy of a credit note", id(creditNotes.duplicateCreditNote(businessId, userId, noteId)));
  creditNotes.postDraftCreditNote(businessId, userId, noteId);
  check.credit("the same, posted from its page", noteId);
  prints("sales-credit-note", noteId);

  const cancelled = id(invoices.createInvoice(businessId, userId, { ...head, customerId, invoiceDate: today, dueDate: today, lines: line(VAT, { salesAccountId: SALES }) } as never, "post"));
  const cancelling = creditNotes.cancelInvoiceWithCreditNote(businessId, userId, cancelled) as unknown;
  check.credit("credit note that cancels an invoice", (sqlite.prepare("SELECT id FROM sales_credit_notes WHERE source_invoice_id = ?").pluck().get(cancelled) as string) ?? id(cancelling), { sections: false });
  // Last: a revision replaces the quote the documents above were made from.
  check.quote("revision of a quote", id(salesQuotes.createSalesQuoteRevision(businessId, userId, quoteId)));
});

test("purchases: quote, order, supplier pro forma, bill, debit note and goods receipt", () => {
  const quoteId = id(purchaseQuotes.savePurchaseQuote(businessId, userId, { ...head, supplierId, date: today, lines: line(PVAT) } as never, "issue"));
  check.purchaseQuote("purchase quote", quoteId);
  prints("purchase-quote", quoteId);
  const quote = purchaseQuotes.getPurchaseQuote(businessId, userId, quoteId)!;
  const fromQuote = { ...head, ...documentSectionsInputOf(quote.quote), supplierId };

  const saveOrder = () => id(purchaseOrders.savePurchaseOrder(businessId, userId, { ...fromQuote, date: today, lines: prefill.orderLinesFromQuote(quote.lines, "AED", 2, PVAT) } as never, "issue"));
  const orderId = saveOrder();
  check.purchaseOrder("purchase order from a quote", orderId);
  prints("purchase-order", orderId);
  check.purchaseOrder("revision of a purchase order", id(purchaseOrders.createPurchaseOrderRevision(businessId, userId, orderId)));

  const proformaId = id(purchaseProformas.savePurchaseProforma(businessId, userId, { ...fromQuote, date: today, supplierProformaNumber: "PF-1", lines: prefill.orderLinesFromQuote(quote.lines, "AED", 2, PVAT) } as never, "issue"));
  check.purchaseProforma("supplier pro forma from a quote", proformaId);
  prints("purchase-proforma", proformaId);

  let number = 0;
  const saveBill = (part: { lines: object[] }, extra: object = {}) =>
    id(bills.savePurchaseInvoice(businessId, userId, { ...fromQuote, supplierInvoiceNumber: `EVERY-${++number}`, invoiceDate: today, dueDate: today, lines: withLineAccount(part.lines as never, "expenseAccountId", EXPENSE), ...extra } as never, "draft"));
  check.bill("bill from a supplier pro forma", saveBill(purchaseProformas.purchaseProformaBillInput(businessId, userId, proformaId, { mode: "remaining" }).part));

  const second = saveOrder();
  const billId = saveBill(purchaseOrders.purchaseOrderBillInput(businessId, userId, second, { mode: "percentage", value: "30" }), { purchaseOrderId: second });
  check.bill("30% bill from an order", billId);
  bills.postPurchaseInvoiceDoc(businessId, userId, billId);
  check.bill("the same, posted from its page", billId);
  prints("purchase-invoice", billId);
  check.bill("copy of a bill", id(bills.duplicatePurchaseInvoice(businessId, userId, billId)));

  const third = saveOrder();
  for (const [source, sourceId] of [["quoteId", quoteId], ["orderId", third], ["invoiceId", billId]] as const) {
    const input = stockForms.newGoodsReceiptInput(businessId, userId, { [source]: sourceId });
    const receiptId = id(goodsReceipts.saveGoodsReceipt(businessId, userId, { ...input, updatesStock: false }, "draft"));
    check.receipt(`goods receipt from ${source}`, receiptId);
    goodsReceipts.saveGoodsReceipt(businessId, userId, goodsReceipts.goodsReceiptToInput(goodsReceipts.getGoodsReceipt(businessId, userId, receiptId)!), "draft", receiptId);
    check.receipt("the same, edited and saved", receiptId);
    prints("goods-receipt", receiptId);
  }

  const source = debitNotes.debitableSourceBill(businessId, userId, billId)!;
  const noteId = id(debitNotes.saveDebitNote(businessId, userId, { ...head, supplierId, purchaseInvoiceId: billId, date: today, lines: prefill.debitNoteLinesFromBill(source.lines as never, "AED", 2, EXPENSE, PVAT) } as never, "draft"));
  check.debit("debit note from a bill", noteId);
  check.debit("copy of a debit note", id(debitNotes.duplicateDebitNote(businessId, userId, noteId)));
  debitNotes.postDraftDebitNote(businessId, userId, noteId);
  check.debit("the same, posted from its page", noteId);
  prints("debit-note", noteId);
  check.purchaseQuote("revision of a purchase quote", id(purchaseQuotes.createPurchaseQuoteRevision(businessId, userId, quoteId)));
});

test("bold words alone are a changed line in the activity log; saving the same again is not", () => {
  const save = (descriptionRich: unknown, invoiceId?: string) => {
    const input = {
      customerId, invoiceDate: today, dueDate: today, currencyCode: "AED", exchangeRateToBase: "1", exchangeRateDate: today, exchangeRateSource: "Base", amountsIncludeTax: false,
      lines: [{ itemId: "", description: "Valve", descriptionRich, quantity: "1", unitPrice: "100", discountType: "none", discountValue: "", salesAccountId: SALES, taxCodeId: VAT, projectId: "" }],
    } as never;
    return invoiceId ? invoices.updateInvoice(businessId, userId, invoiceId, input, "post") : id(invoices.createInvoice(businessId, userId, input, "post"));
  };
  const invoiceId = save(undefined) as string;
  const summary = () => sqlite.prepare("SELECT summary FROM activity_logs WHERE entity_id = ? ORDER BY rowid DESC LIMIT 1").pluck().get(invoiceId) as string;
  const bold = { type: "doc", content: [p(text("Valve", { type: "bold" }))] };
  save(bold, invoiceId);
  assert.match(summary(), /1 line changed/);
  save(bold, invoiceId);
  assert.match(summary(), /no line changes/);
});

test("an e-invoice line without an item is named after the first line that says something, without its bullet", async () => {
  const { draftLineFacts } = await import("../../src/modules/einvoicing/mapping/build-canonical");
  const name = (description: string) => {
    const facts = draftLineFacts(sqlite, [{ description, itemId: "", quantity: "1", unitPrice: "1", taxCodeId: VAT }] as never, true) as { item: { name: string } }[];
    return facts[0].item.name;
  };
  for (const [description, expected] of [["• Supply valve\n• DN100", "Supply valve"], ["\u200B\nValve", "Valve"], ["\u0002\nValve", "Valve"], ["• \u200B\n– Valve", "Valve"], ["2. Floor tiles", "2. Floor tiles"]]) assert.equal(name(description), expected, JSON.stringify(description));
});
