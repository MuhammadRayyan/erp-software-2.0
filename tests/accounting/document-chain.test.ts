import assert from "node:assert/strict";
import { AsyncLocalStorage } from "node:async_hooks";
import { randomUUID } from "node:crypto";
import test from "node:test";
import type { ReactNode } from "react";

// A job followed through its documents: quote, order, pro forma, delivery note,
// invoice, corrected copy. It is invoiced once, and every page and PDF says the
// same about it. Most rules hold on both sides, so those tests run twice.

// Pages read the session through next/headers (as note-approval does).
(globalThis as { AsyncLocalStorage?: unknown }).AsyncLocalStorage = AsyncLocalStorage;
const { workAsyncStorage } = await import("next/dist/server/app-render/work-async-storage.external.js");
const { workUnitAsyncStorage } = await import("next/dist/server/app-render/work-unit-async-storage.external.js");
const { auth } = await import("../../src/core/auth/auth");
const { getTrustedOrigins } = await import("../../src/core/config/app-url");
const { seedDemoData } = await import("../../src/core/db/seed");
const { getBusinessDb } = await import("../../src/core/db/business");
const { reconcileBusinessDatabase } = await import("../../src/core/db/reconciliation");
const { getBusinessTodayIso } = await import("../../src/core/format");
const { addDaysIso } = await import("../../src/core/dates");
const { createCustomer } = await import("../../src/modules/customers/customer-service");
const { createSupplier } = await import("../../src/modules/suppliers/supplier-service");
const { saveInventoryItem } = await import("../../src/modules/inventory/inventory-item-service");
const { saveCurrency, saveExchangeRate } = await import("../../src/modules/currency/exchange-rate");
const quotes = await import("../../src/modules/sales-quotes/quote-service");
const orders = await import("../../src/modules/sales-orders/sales-order-service");
const invoices = await import("../../src/modules/sales-invoices/invoice-service");
const creditNotes = await import("../../src/modules/sales-credit-notes/credit-note-service");
const proformas = await import("../../src/modules/sales-proformas/proforma-service");
const deliveries = await import("../../src/modules/inventory/delivery-note-service");
const purchaseQuotes = await import("../../src/modules/purchase-quotes/purchase-quote-service");
const purchaseOrders = await import("../../src/modules/purchase-orders/purchase-order-service");
const bills = await import("../../src/modules/purchase-invoices/purchase-invoice-service");
const debitNotes = await import("../../src/modules/debit-notes/debit-note-service");
const supplierProformas = await import("../../src/modules/purchase-proformas/proforma-service");
const goodsReceipts = await import("../../src/modules/inventory/goods-receipt-service");
const formData = await import("../../src/modules/inventory/stock-document-form-data");
const { deliveryNoteInvoiceInput } = await import("../../src/modules/sales-invoices/invoice-from-delivery-note");
const { goodsReceiptBillInput } = await import("../../src/modules/purchase-invoices/bill-from-receipt");
const { createReceipt } = await import("../../src/modules/receipts/receipt-service");
const { createSupplierPayment } = await import("../../src/modules/supplier-payments/supplier-payment-service");
const { applyPartyCredit } = await import("../../src/modules/settlement/party-credit-service");
const { getCustomerStatement } = await import("../../src/modules/reports/customer-statement-service");
const { cancelOrCorrectInvoice } = await import("../../src/modules/documents/engine/cancel-or-correct");
const { saveEmailTemplate } = await import("../../src/modules/email/email-template-service");
const { createCustomFieldDefinition, customFieldValuesForEntitiesInDb } = await import("../../src/modules/custom-fields/custom-field-service");
const { getDocumentViewData } = await import("../../src/modules/document-templates/document-data-extractor");
const PAGES = {
  newInvoice: (await import("../../src/app/b/[businessId]/sales/invoices/new/page")).default,
  newBill: (await import("../../src/app/b/[businessId]/purchases/invoices/new/page")).default,
  newOrder: (await import("../../src/app/b/[businessId]/sales/orders/new/page")).default,
  newPurchaseOrder: (await import("../../src/app/b/[businessId]/purchases/orders/new/page")).default,
  newProforma: (await import("../../src/app/b/[businessId]/sales/proformas/new/page")).default,
  newSupplierProforma: (await import("../../src/app/b/[businessId]/purchases/proformas/new/page")).default,
  newCreditNote: (await import("../../src/app/b/[businessId]/sales/credit-notes/new/page")).default,
  newDebitNote: (await import("../../src/app/b/[businessId]/purchases/debit-notes/new/page")).default,
  newDelivery: (await import("../../src/app/b/[businessId]/sales/delivery-notes/new/page")).default,
  newGoodsReceipt: (await import("../../src/app/b/[businessId]/purchases/goods-receipts/new/page")).default,
  invoice: (await import("../../src/app/b/[businessId]/sales/invoices/[invoiceId]/page")).default,
  order: (await import("../../src/app/b/[businessId]/sales/orders/[orderId]/page")).default,
  purchaseOrder: (await import("../../src/app/b/[businessId]/purchases/orders/[orderId]/page")).default,
  quote: (await import("../../src/app/b/[businessId]/sales/quotes/[quoteId]/page")).default,
  purchaseQuote: (await import("../../src/app/b/[businessId]/purchases/quotes/[quoteId]/page")).default,
};

const seeded = await seedDemoData();
const b = seeded.business.id;
const u = seeded.admin.id;
const { sqlite } = getBusinessDb(b, u);
const pluck = <T>(sql: string, ...params: unknown[]) => sqlite.prepare(sql).pluck().get(...params) as T;
const idOf = (value: unknown) => (typeof value === "string" ? value : (value as { id: string }).id);
const today = getBusinessTodayIso();
const earlier = addDaysIso(today, -20);
const INCOME = "acct-sales-4000";
const EXPENSE = "acct-purchases-6100";
const VAT = "tax-uae-vat-5";
const VAT_IN = "tax-uae-vat-5-purchases";
const BANK = pluck<string>("SELECT ledger_account_id FROM bank_accounts WHERE is_cash_account = 0 LIMIT 1");
sqlite.prepare("UPDATE business_tax_settings SET vat_registered = 1").run();
saveCurrency(b, u, { code: "USD", name: "US Dollar", symbol: "$", minorUnit: 2, isActive: true } as never);
for (const [rateDate, rateToBase] of [[earlier, "3.700000"], [today, "3.672500"]]) saveExchangeRate(b, u, { currencyCode: "USD", rateDate, rateToBase, source: "CBUAE", sourceReference: "chain" } as never);
const EARLIER_USD = { currencyCode: "USD", exchangeRateToBase: "3.700000", exchangeRateDate: earlier, exchangeRateSource: "CBUAE" };

type Extra = Record<string, unknown>;
const customer = (extra: Extra = {}) => idOf(createCustomer(b, u, { name: `Chain ${randomUUID().slice(0, 6)}`, isActive: true, ...extra } as never));
const supplier = (extra: Extra = {}) => idOf(createSupplier(b, u, { name: `Chain ${randomUUID().slice(0, 6)}`, ...extra } as never));
const line = (extra: Extra = {}) => ({ itemId: "", description: "Work", quantity: "1", unitPrice: "1000", discountType: "none", discountValue: "0", projectId: "", ...extra });
const sell = (extra: Extra = {}) => line({ salesAccountId: INCOME, taxCodeId: VAT, ...extra });
const buy = (extra: Extra = {}) => line({ expenseAccountId: EXPENSE, taxCodeId: VAT_IN, ...extra });
const ask = { requestMode: "full", requestValue: "", requestIncludesVat: false, showFullValue: true };
const plain = (text: string) => text.replaceAll("\u00a0", " ");

/** The same steps on either side. */
const books = {
  sales: {
    line: sell,
    party: customer,
    quote: (partyId: string, extra: Extra = {}) => idOf(quotes.saveSalesQuote(b, u, { customerId: partyId, date: today, lines: [sell()], ...extra } as never, "issue")),
    revise: (quoteId: string) => { const id = quotes.createSalesQuoteRevision(b, u, quoteId); quotes.issueSalesQuote(b, u, id); return id; },
    order: (partyId: string, quoteId: string, extra: Extra = {}) => orders.saveSalesOrder(b, u, { customerId: partyId, date: today, salesQuoteId: quoteId, lines: [sell()], ...extra } as never, "issue"),
    invoicing: (orderId: string) => orders.getSalesOrder(b, u, orderId)!.invoicing,
    proforma: (partyId: string, quoteId: string, extra: Extra = {}) => idOf(proformas.saveSalesProforma(b, u, { customerId: partyId, date: today, salesQuoteId: quoteId, salesOrderId: "", ...ask, lines: [sell()], ...extra } as never, "issue")),
    /** The order the pro forma's invoice goes on, what it comes to before VAT, and the notice. */
    fromProforma: (id: string, percentage = "") => {
      const basis = proformas.salesProformaInvoicingBasis(b, u, proformas.getSalesProforma(b, u, id)!);
      const invoiceId = proformas.createInvoiceFromSalesProforma(b, u, id, percentage ? { mode: "percentage", value: percentage } : { mode: "remaining" });
      invoices.postInvoice(b, u, invoiceId);
      const { invoice } = invoices.getInvoice(b, u, invoiceId)!;
      return { orderId: invoice.salesOrderId, net: invoice.subtotalMinor, total: invoice.totalMinor, noun: basis.noun, notice: basis.notice, invoice };
    },
    deliver: (quoteId: string, extra: Extra = {}) => deliveries.saveDeliveryNote(b, u, { ...formData.newDeliveryNoteInput(b, u, { quoteId }), updatesStock: false, ...extra } as never, "post"),
    /** The invoice form as it opens from the note, and saved so. */
    fromDelivery: (id: string) => {
      const { initial, lines, notice } = deliveryNoteInvoiceInput(b, u, id, { rateBasisPoints: 500 });
      const save = () => invoices.createInvoice(b, u, { ...initial, invoiceDate: today, dueDate: today, lines: lines.map((entry) => ({ ...entry, salesAccountId: INCOME, taxCodeId: entry.taxCodeId || VAT })) } as never, "post");
      return { orderId: initial.salesOrderId, notice, lines, save };
    },
    noteInput: (id: string) => deliveries.deliveryNoteToInput(deliveries.getDeliveryNote(b, u, id)!),
    saveNote: (id: string, extra: Extra = {}, intent: "draft" | "post" = "post") => deliveries.saveDeliveryNote(b, u, { ...books.sales.noteInput(id), ...extra } as never, intent, id),
    invoice: (partyId: string, extra: Extra = {}) => invoices.createInvoice(b, u, { customerId: partyId, invoiceDate: today, dueDate: today, lines: [sell()], ...extra } as never, "post"),
    invoiceOrder: (orderId: string) => { const id = orders.createInvoiceFromSalesOrder(b, u, orderId); invoices.postInvoice(b, u, id); return id; },
    post: (id: string) => { invoices.postInvoice(b, u, id); },
    duplicate: (id: string) => idOf(invoices.duplicateInvoice(b, u, id)),
    row: (id: string) => sqlite.prepare("SELECT currency_code AS currency, exchange_rate_to_base AS rate, exchange_rate_date AS rateDate, invoice_date AS date, due_date AS due FROM sales_invoices WHERE id = ?").get(id) as { currency: string; rate: string; rateDate: string; date: string; due: string },
    pay: (partyId: string, id: string, amount: string) => { createReceipt(b, u, { customerId: partyId, date: today, bankAccountId: BANK, amount, allocations: [{ invoiceId: id, amount }] } as never); },
    credit: (noteId: string, documentId: string, amount: string) => { applyPartyCredit(b, u, "customer", { sourceKind: "note", sourceId: noteId, documentId, amount }); },
    partNote: (partyId: string, invoiceId: string, unitPrice: string) => { creditNotes.saveCreditNote(b, u, { customerId: partyId, einvoiceReasonCode: "DL8.61.1.D", sourceInvoiceId: invoiceId, date: today, reason: "Returned", lines: [sell({ unitPrice })] } as never, "post"); },
    related: (orderId: string) => orders.getSalesOrder(b, u, orderId)!.relatedInvoices.map((row) => row.payment_status),
    orderPage: () => PAGES.order, quotePage: () => PAGES.quote, cancelled: "credited",
    reviseOrder: (orderId: string) => orders.createSalesOrderRevision(b, u, orderId),
    deliverOrder: (orderId: string) => deliveries.saveDeliveryNote(b, u, { ...formData.newDeliveryNoteInput(b, u, { orderId }), updatesStock: false } as never, "post"),
    voidNote: (id: string) => deliveries.voidDeliveryNote(b, u, id),
    cancelQuote: (id: string) => quotes.cancelSalesQuote(b, u, id),
    quoteOfNote: (id: string) => pluck<string>("SELECT sales_quote_id FROM delivery_notes WHERE id = ?", id),
    quoteField: "salesQuoteId",
  },
  purchases: {
    line: buy,
    party: supplier,
    quote: (partyId: string, extra: Extra = {}) => idOf(purchaseQuotes.savePurchaseQuote(b, u, { supplierId: partyId, date: today, lines: [buy()], ...extra } as never, "issue")),
    revise: (quoteId: string) => { const id = purchaseQuotes.createPurchaseQuoteRevision(b, u, quoteId); purchaseQuotes.issuePurchaseQuote(b, u, id); return id; },
    order: (partyId: string, quoteId: string, extra: Extra = {}) => idOf(purchaseOrders.savePurchaseOrder(b, u, { supplierId: partyId, date: today, purchaseQuoteId: quoteId, lines: [buy()], ...extra } as never, "issue")),
    invoicing: (orderId: string) => purchaseOrders.getPurchaseOrder(b, u, orderId)!.invoicing,
    proforma: (partyId: string, quoteId: string, extra: Extra = {}) => idOf(supplierProformas.savePurchaseProforma(b, u, { supplierId: partyId, date: today, purchaseQuoteId: quoteId, purchaseOrderId: "", ...ask, lines: [buy()], ...extra } as never, "issue")),
    fromProforma: (id: string, percentage = "") => {
      const { record, orderId, part, notice, amountsIncludeTax } = supplierProformas.purchaseProformaBillInput(b, u, id, percentage ? { mode: "percentage", value: percentage } : { mode: "remaining" });
      const { supplierId, currencyCode } = record.proforma;
      const billId = books.purchases.invoice(supplierId, { currencyCode, purchaseOrderId: orderId ?? "", amountsIncludeTax, documentDiscountType: part.documentDiscountType, documentDiscountValue: part.documentDiscountValue, lines: part.lines.map((entry) => ({ ...entry, expenseAccountId: EXPENSE })) });
      const { invoice } = bills.getPurchaseInvoice(b, u, billId)!;
      return { orderId: invoice.purchaseOrderId, net: invoice.subtotalMinor, total: invoice.totalMinor, noun: supplierProformas.purchaseProformaInvoicingBasis(b, u, record).noun, notice, invoice };
    },
    deliver: (quoteId: string, extra: Extra = {}) => goodsReceipts.saveGoodsReceipt(b, u, { ...formData.newGoodsReceiptInput(b, u, { quoteId }), updatesStock: false, ...extra } as never, "post"),
    fromDelivery: (id: string) => {
      const { initial, lines, notice } = goodsReceiptBillInput(b, u, id);
      const save = () => books.purchases.invoice(initial.supplierId, { ...initial, lines: lines.map((entry) => ({ ...entry, expenseAccountId: EXPENSE, taxCodeId: entry.taxCodeId || VAT_IN })) });
      return { orderId: initial.purchaseOrderId, notice, lines, save };
    },
    noteInput: (id: string) => goodsReceipts.goodsReceiptToInput(goodsReceipts.getGoodsReceipt(b, u, id)!),
    saveNote: (id: string, extra: Extra = {}, intent: "draft" | "post" = "post") => goodsReceipts.saveGoodsReceipt(b, u, { ...books.purchases.noteInput(id), ...extra } as never, intent, id),
    invoice: (partyId: string, extra: Extra = {}) => idOf(bills.savePurchaseInvoice(b, u, { supplierId: partyId, supplierInvoiceNumber: randomUUID().slice(0, 8), invoiceDate: today, dueDate: today, lines: [buy()], ...extra } as never, "post")),
    invoiceOrder: (orderId: string) => {
      const { order } = purchaseOrders.getPurchaseOrder(b, u, orderId)!;
      const part = purchaseOrders.purchaseOrderBillInput(b, u, orderId, { mode: "remaining" });
      return books.purchases.invoice(order.supplierId, { currencyCode: order.currencyCode, purchaseOrderId: orderId, lines: part.lines.map((entry) => ({ ...entry, expenseAccountId: EXPENSE })) });
    },
    post: (id: string) => { bills.postPurchaseInvoiceDoc(b, u, id); },
    duplicate: (id: string) => idOf(bills.duplicatePurchaseInvoice(b, u, id)),
    row: (id: string) => sqlite.prepare("SELECT currency_code AS currency, exchange_rate_to_base AS rate, exchange_rate_date AS rateDate, invoice_date AS date, due_date AS due FROM purchase_invoices WHERE id = ?").get(id) as { currency: string; rate: string; rateDate: string; date: string; due: string },
    pay: (partyId: string, id: string, amount: string) => { createSupplierPayment(b, u, { supplierId: partyId, date: today, bankAccountId: BANK, amount, allocations: [{ invoiceId: id, amount }] } as never); },
    credit: (noteId: string, documentId: string, amount: string) => { applyPartyCredit(b, u, "supplier", { sourceKind: "note", sourceId: noteId, documentId, amount }); },
    partNote: (partyId: string, invoiceId: string, unitPrice: string) => { debitNotes.saveDebitNote(b, u, { supplierId: partyId, purchaseInvoiceId: invoiceId, date: today, lines: [buy({ unitPrice })] } as never, "post"); },
    related: (orderId: string) => purchaseOrders.getPurchaseOrder(b, u, orderId)!.relatedInvoices.map((row) => row.payment_status),
    orderPage: () => PAGES.purchaseOrder, quotePage: () => PAGES.purchaseQuote, cancelled: "debited",
    reviseOrder: (orderId: string) => purchaseOrders.createPurchaseOrderRevision(b, u, orderId),
    deliverOrder: (orderId: string) => goodsReceipts.saveGoodsReceipt(b, u, { ...formData.newGoodsReceiptInput(b, u, { orderId }), updatesStock: false } as never, "post"),
    voidNote: (id: string) => goodsReceipts.voidGoodsReceipt(b, u, id),
    cancelQuote: (id: string) => purchaseQuotes.cancelPurchaseQuote(b, u, id),
    quoteOfNote: (id: string) => pluck<string>("SELECT purchase_quote_id FROM goods_receipts WHERE id = ?", id),
    quoteField: "purchaseQuoteId",
  },
};
const SIDES = ["sales", "purchases"] as const;
const numberOf = (table: string, id: string, column = "order_number") => pluck<string>(`SELECT ${column} FROM ${table} WHERE id = ?`, id);
const orderNumber = (side: (typeof SIDES)[number], id: string) => numberOf(side === "sales" ? "sales_orders" : "purchase_orders", id);

/** A page as the administrator opens it, before it is drawn. */
const open = (page: unknown, params: Extra, query: Extra = {}): Promise<ReactNode> => {
  (auth.api as unknown as { getSession: () => Promise<unknown> }).getSession = async () => ({ user: { id: u, name: "x", email: "x@chain.test", status: "active" }, session: { id: "s", userId: u } });
  return workAsyncStorage.run({ route: "/test", incrementalCache: {}, forceStatic: false, dynamicShouldError: false, pendingRevalidatedTags: [] } as never, () =>
    workUnitAsyncStorage.run({ type: "request", phase: "render", headers: new Headers(), cookies: new Map(), implicitTags: { tags: [] } } as never, () =>
      (page as (props: unknown) => Promise<ReactNode>)({ params: Promise.resolve({ businessId: b, ...params }), searchParams: Promise.resolve(query) })));
};
/** A server action as the administrator calls it. */
const act = <T>(work: () => Promise<T>): Promise<T> => {
  (auth.api as unknown as { getSession: () => Promise<unknown> }).getSession = async () => ({ user: { id: u, name: "x", email: "x@chain.test", status: "active" }, session: { id: "s", userId: u } });
  return workAsyncStorage.run({ route: "/test", incrementalCache: {}, forceStatic: false, dynamicShouldError: false, pendingRevalidatedTags: [] } as never, () =>
    workUnitAsyncStorage.run({ type: "request", phase: "action", headers: new Headers({ origin: getTrustedOrigins()[0] ?? "http://localhost:3000" }) } as never, work));
};
/** What the page passes on under this name (the first of them). */
const passed = <T>(node: ReactNode, name: string): T => {
  let found: unknown;
  const walk = (value: unknown): boolean => {
    if (Array.isArray(value)) return value.some(walk);
    const props = (value as { props?: Record<string, unknown> } | null)?.props;
    if (typeof value !== "object" || !props) return false;
    if (name in props) { found = props[name]; return true; }
    return Object.values(props).some(walk);
  };
  walk(node);
  return found as T;
};
const shows = (node: ReactNode, text: string) => {
  const walk = (value: unknown): boolean => {
    if (typeof value === "string") return plain(value).includes(text);
    if (Array.isArray(value)) return value.some(walk);
    const props = (value as { props?: Record<string, unknown> } | null)?.props;
    return Boolean(props) && walk(props!.children);
  };
  return walk(node);
};
type Step = { key: string; statusLabel?: string; documentNumber?: string; documents?: { number: string; status: string; amount: string }[] };

test.afterEach(() => {
  reconcileBusinessDatabase(sqlite);
  assert.deepEqual(sqlite.pragma("foreign_key_check"), []);
});

test("a pro forma of a quote is invoiced on the order made later from it, and the rest of the order is what is left", () => {
  for (const side of SIDES) {
    const s = books[side];
    const partyId = s.party();
    const quoteId = s.quote(partyId);
    const proformaId = s.proforma(partyId, quoteId);
    const orderId = s.order(partyId, quoteId);
    const first = s.fromProforma(proformaId, "40");
    assert.deepEqual([first.orderId, first.net, first.noun, first.notice], [orderId, 40_000, "order", ""], side);
    assert.deepEqual([s.invoicing(orderId).status, s.invoicing(orderId).amounts.remaining.net], ["partly_invoiced", 60_000]);
    // Copied again: what is left of the order, not the whole pro forma.
    assert.equal(s.fromProforma(proformaId).net, 60_000);
    assert.throws(() => s.fromProforma(proformaId), /nothing|invoiced/i);
  }
});

test("without a live order a pro forma keeps to its own lines; with several, or one in another currency, it says so", () => {
  for (const side of SIDES) {
    const s = books[side];
    const partyId = s.party();
    const quoteId = s.quote(partyId);
    const proformaId = s.proforma(partyId, quoteId);
    const alone = s.fromProforma(proformaId, "10");
    assert.deepEqual([alone.orderId, alone.net, alone.noun, alone.notice], [null, 10_000, "pro forma", ""], side);

    // Its only order takes a pro forma along; one asked for once there are two is on neither.
    const two = [s.order(partyId, quoteId), s.order(partyId, quoteId)];
    assert.equal(s.fromProforma(proformaId, "10").orderId, two[0]);
    const unsure = s.fromProforma(s.proforma(partyId, quoteId), "10");
    assert.deepEqual([unsure.orderId, unsure.net, unsure.noun], [null, 10_000, "pro forma"]);
    assert.equal(unsure.notice, `This quote has several orders: ${two.map((id) => orderNumber(side, id)).join(", ")}. Choose the one this invoice is for.`);

    const dollarQuote = s.quote(partyId);
    const dollarProforma = s.proforma(partyId, dollarQuote);
    const dollarOrder = s.order(partyId, dollarQuote, { currencyCode: "USD" });
    const other = s.fromProforma(dollarProforma);
    assert.deepEqual([other.orderId, other.invoice.currencyCode, other.net], [null, "AED", 100_000]);
    assert.equal(other.notice, `Order ${orderNumber(side, dollarOrder)} of this quote is in USD, so this invoice does not count on it.`);
  }
});

test("the order a pro forma names comes first: not another one while it is a draft, but the quote's new one once it is cancelled", () => {
  const s = books.sales;
  const partyId = s.party();
  const quoteId = s.quote(partyId);
  const named = orders.saveSalesOrder(b, u, { customerId: partyId, date: today, salesQuoteId: quoteId, lines: [sell()] } as never, "draft");
  const proformaId = s.proforma(partyId, quoteId, { salesOrderId: named });
  const other = s.order(partyId, quoteId);
  assert.deepEqual([s.fromProforma(proformaId, "10").orderId, s.fromProforma(proformaId, "10").notice], [null, ""]);
  orders.cancelSalesOrder(b, u, named);
  assert.equal(s.fromProforma(proformaId, "10").orderId, other);
});

test("prices of the order decide whether the invoice of a pro forma includes VAT, and the order brings its PO number", () => {
  for (const side of SIDES) {
    const s = books[side];
    const partyId = s.party();
    const quoteId = s.quote(partyId);
    const proformaId = s.proforma(partyId, quoteId);
    s.order(partyId, quoteId, { amountsIncludeTax: true, reference: "PO-900", lines: [s.line({ unitPrice: "1050" })] });
    const made = s.fromProforma(proformaId);
    assert.deepEqual([made.net, made.total], [100_000, 105_000], side);
    if (side === "sales") assert.equal(made.invoice.reference, "PO-900");
  }
});

test("a delivery note or goods receipt of a quote is invoiced on the order made later from it, also from a revision of the quote", () => {
  for (const side of SIDES) {
    for (const revised of [false, true]) {
      const s = books[side];
      const partyId = s.party();
      const quoteId = s.quote(partyId, { lines: [s.line({ quantity: "10", unitPrice: "100" })] });
      const note = s.deliver(quoteId);
      const orderId = s.order(partyId, revised ? s.revise(quoteId) : quoteId, { lines: [s.line({ quantity: "10", unitPrice: "100" })] });
      const form = s.fromDelivery(note);
      assert.deepEqual([form.orderId, form.notice, form.lines.map((entry) => [entry.quantity, entry.unitPrice])], [orderId, "", [["10", "100.00"]]], `${side} ${revised}`);
      form.save();
      assert.deepEqual([s.invoicing(orderId).status, s.invoicing(orderId).amounts.remaining.net], ["invoiced", 0]);
      assert.throws(() => s.invoiceOrder(orderId), /nothing|invoiced/i);
    }
  }
});

test("what the order has invoiced already comes off the invoice of a note that names only the quote", () => {
  for (const side of SIDES) {
    const s = books[side];
    const partyId = s.party();
    const lines = [s.line({ quantity: "10", unitPrice: "100" })];
    const quoteId = s.quote(partyId, { lines });
    const note = s.deliver(quoteId);
    const orderId = s.order(partyId, quoteId, { lines });
    s.invoiceOrder(orderId);
    const form = s.fromDelivery(note);
    assert.equal(form.orderId, orderId);
    assert.match(form.notice, new RegExp(`^${orderNumber(side, orderId)}: fully invoiced`), side);
    assert.deepEqual(form.lines, [], "nothing of it is left to invoice");
  }
});

test("an item at two prices: notes of the quote are priced the same whichever is invoiced first", () => {
  const itemId = idOf(saveInventoryItem(b, u, { sku: `CH-${randomUUID().slice(0, 6)}`, name: "Valve", unitId: pluck<string>("SELECT id FROM units_of_measure LIMIT 1"), salesPrice: "20", purchasePrice: "8", salesAccountId: INCOME, inventoryAssetAccountId: "acct-inventory-1210", costOfSalesAccountId: "acct-cost-sales-5000", isActive: true } as never));
  const lines = [sell({ itemId, description: "Valve", quantity: "5", unitPrice: "10" }), sell({ itemId, description: "Valve", quantity: "5", unitPrice: "8" })];
  const partyId = customer();
  const quoteId = books.sales.quote(partyId, { lines });
  const [first, second] = [0, 1].map((day) => books.sales.deliver(quoteId, { date: addDaysIso(today, day - 1), lines: [{ itemId, description: "Valve", quantity: "5" }] }));
  const orderId = books.sales.order(partyId, quoteId, { lines });
  const later = books.sales.fromDelivery(second);
  assert.deepEqual(later.lines.map((entry) => [entry.quantity, entry.unitPrice]), [["5", "8.00"]]);
  later.save();
  const before = books.sales.fromDelivery(first);
  assert.deepEqual(before.lines.map((entry) => [entry.quantity, entry.unitPrice]), [["5", "10.00"]]);
  before.save();
  assert.deepEqual([books.sales.invoicing(orderId).status, books.sales.invoicing(orderId).invoicedMinor], ["invoiced", 9_000]);
});

test("a note of a quote with several orders goes on none, and the notice names them; a cancelled order doesn't count", () => {
  for (const side of SIDES) {
    const s = books[side];
    const partyId = s.party();
    const quoteId = s.quote(partyId);
    const [first, second] = [s.order(partyId, quoteId), s.order(partyId, quoteId)];
    const note = s.deliver(quoteId);
    assert.deepEqual([s.fromDelivery(note).orderId, s.fromDelivery(note).notice], ["", `This quote has several orders: ${orderNumber(side, first)}, ${orderNumber(side, second)}. Choose the one this invoice is for.`]);
    if (side === "sales") orders.cancelSalesOrder(b, u, first);
    else purchaseOrders.cancelPurchaseOrder(b, u, first);
    assert.deepEqual([s.fromDelivery(note).orderId, s.fromDelivery(note).notice], [second, ""]);
  }
});

test("\"Convert to invoice\" in the quote list goes through the quote's order too", async () => {
  const partyId = customer();
  const quoteId = books.sales.quote(partyId);
  const orderId = books.sales.order(partyId, quoteId);
  const initial = passed<Extra>(await open(PAGES.newInvoice, {}, { quoteId }), "initial");
  assert.deepEqual([initial.salesOrderId, initial.quoteId], [orderId, quoteId]);
  const second = books.sales.order(partyId, quoteId);
  const page = await open(PAGES.newInvoice, {}, { quoteId });
  assert.deepEqual([passed<Extra>(page, "initial").salesOrderId, passed<Extra>(page, "initial").quoteId], ["", quoteId]);
  assert.ok(shows(page, `This quote has several orders: ${orderNumber("sales", orderId)}, ${orderNumber("sales", second)}. Choose the one this invoice is for.`));
});

test("the corrected copy of a paid invoice: page, PDF, email, statement and order agree on what was paid and what is due", async () => {
  saveEmailTemplate(b, u, "sales-invoice", { subject: "Invoice {{document_number}}", body: "Left: {{balance_due}}" });
  for (const [paid, due] of [["1050.00", "0.00"], ["400.00", "650.00"]]) {
    const partyId = customer({ email: "paid@chain.test" });
    const orderId = books.sales.order(partyId, "");
    const original = books.sales.invoiceOrder(orderId);
    books.sales.pay(partyId, original, paid);
    const { noteId, copyId } = cancelOrCorrectInvoice(b, u, "sales", original, { choice: "copy", way: "note", reason: "Address" });
    const totals = () => getDocumentViewData(b, u, "Chain", "AED", "sales-invoice", copyId!).data.extraTotals?.map((row) => [row.label, row.value.replace(/[^\d.-]/g, "")]);
    invoices.postInvoice(b, u, copyId!);
    assert.equal(totals(), undefined, "until the credit is used on it, the whole amount is due");
    books.sales.credit(noteId!, copyId!, paid);

    assert.deepEqual(totals(), [["Credited", paid], ["Balance due", due]]);
    const page = await open(PAGES.invoice, { invoiceId: copyId });
    assert.match(plain(passed<{ messageHtml: string }>(page, "emailDefaults").messageHtml), new RegExp(`Left: AED ${due.replace(".", "\\.")}`));
    const statement = getCustomerStatement(b, u, partyId);
    assert.equal(statement.at(-1)!.balanceMinor, Math.round(Number(due) * 100));

    const payments = passed<{ receivedMinor: number; creditedMinor: number; dueMinor: number }>(await open(PAGES.order, { orderId }), "payments");
    assert.deepEqual([payments.receivedMinor, payments.creditedMinor, payments.dueMinor], [Math.round(Number(paid) * 100), 0, Math.round(Number(due) * 100)]);

    // Dated back to the original's day (before its credit note), the money was still received.
    sqlite.prepare("UPDATE sales_invoices SET invoice_date = ? WHERE id = ?").run(addDaysIso(today, -1), copyId);
    assert.equal(totals()?.[1][1], due);
    sqlite.prepare("UPDATE sales_invoices SET invoice_date = ? WHERE id = ?").run(today, copyId);
  }
});

test("Credited on an order is what its own credit or debit notes took off; credit from elsewhere was paid", async () => {
  for (const side of SIDES) {
    const s = books[side];
    const partyId = s.party();
    const orderId = s.order(partyId, "");
    const elsewhere = s.invoice(partyId);
    s.pay(partyId, elsewhere, "1050.00");
    const { noteId } = cancelOrCorrectInvoice(b, u, "sales" === side ? "sales" : "purchases", elsewhere, { choice: "cancel", way: side === "sales" ? "note" : "void", reason: "Not theirs" });
    const invoiceId = s.invoiceOrder(orderId);
    s.partNote(partyId, invoiceId, "100");
    if (noteId) s.credit(noteId, invoiceId, "300.00");
    const payments = passed<{ receivedMinor: number; creditedMinor: number; dueMinor: number }>(await open(s.orderPage(), { orderId }), "payments");
    assert.deepEqual([payments.receivedMinor, payments.creditedMinor, payments.dueMinor], noteId ? [30_000, 10_500, 64_500] : [0, 10_500, 94_500], side);
  }
  // A bill cancelled by a debit note (its period is closed) leaves its payment as credit on the note.
  const { setFinancialLockDate } = await import("../../src/modules/accounting/services/financial-lock-service");
  const partyId = supplier();
  const orderId = books.purchases.order(partyId, "");
  const original = books.purchases.invoice(partyId, { purchaseOrderId: orderId, invoiceDate: earlier, taxDate: earlier, dueDate: today });
  books.purchases.pay(partyId, original, "1050.00");
  setFinancialLockDate(b, u, earlier);
  try {
    const { noteId, copyId } = cancelOrCorrectInvoice(b, u, "purchases", original, { choice: "copy", way: "note", reason: "Wrong account" });
    books.purchases.post(copyId!);
    books.purchases.credit(noteId!, copyId!, "1050.00");
    const payments = passed<{ receivedMinor: number; creditedMinor: number; dueMinor: number }>(await open(PAGES.purchaseOrder, { orderId }), "payments");
    assert.deepEqual([payments.receivedMinor, payments.creditedMinor, payments.dueMinor], [105_000, 0, 0]);
  } finally {
    setFinancialLockDate(b, u, null);
  }
});

test("the flow strip of an order and its quote shows a cancelled invoice as cancelled, and says how the others are", async () => {
  for (const side of SIDES) {
    const s = books[side];
    const partyId = s.party();
    const quoteId = s.quote(partyId);
    const orderId = s.order(partyId, quoteId);
    const original = s.invoiceOrder(orderId);
    if (side === "sales") {
      const { copyId } = cancelOrCorrectInvoice(b, u, side, original, { choice: "copy", way: "note", reason: "Typing error" });
      s.post(copyId!);
    } else {
      s.partNote(partyId, original, "1000");
      s.invoiceOrder(orderId);
    }
    assert.deepEqual(s.related(orderId).sort(), [s.cancelled, "unpaid"].sort());
    for (const [page, params] of [[s.orderPage(), { orderId }], [s.quotePage(), { quoteId }]] as const) {
      const step = passed<(Step | null)[]>(await open(page, params), "flow").find((entry) => entry?.key === "invoice")!;
      assert.deepEqual([step.statusLabel, step.documents!.map((entry) => entry.status)], ["unpaid", [s.cancelled, "unpaid"]], side);
    }
  }
});

test("a copy of a dollar invoice or bill from an earlier day takes today's rate", () => {
  for (const side of SIDES) {
    const s = books[side];
    const partyId = s.party();
    const original = s.invoice(partyId, { ...EARLIER_USD, invoiceDate: earlier, taxDate: earlier });
    const copy = s.row(s.duplicate(original));
    assert.deepEqual([copy.currency, Number(copy.rate), copy.rateDate, copy.date], ["USD", 3.6725, today, today], side);
    const dirhams = s.row(s.duplicate(s.invoice(partyId, { currencyCode: "AED" })));
    assert.deepEqual([dirhams.currency, Number(dirhams.rate)], ["AED", 1]);
  }
});

test("forms filled in from a dollar quote, order or goods receipt of an earlier day start without its rate", async () => {
  const [customerId, supplierId] = [customer(), supplier()];
  const dated = { ...EARLIER_USD, date: earlier };
  const quoteId = books.sales.quote(customerId, dated);
  const purchaseQuoteId = books.purchases.quote(supplierId, dated);
  const orderId = books.sales.order(customerId, "", dated);
  const purchaseOrderId = books.purchases.order(supplierId, "", dated);
  const receiptId = books.purchases.deliverOrder(purchaseOrderId);
  const proformaId = books.purchases.proforma(supplierId, "", dated);
  for (const [page, query] of [
    [PAGES.newInvoice, { quoteId }], [PAGES.newInvoice, { orderId }],
    [PAGES.newOrder, { quoteId }], [PAGES.newProforma, { quoteId }], [PAGES.newProforma, { orderId }],
    [PAGES.newBill, { orderId: purchaseOrderId }], [PAGES.newBill, { receiptId }], [PAGES.newBill, { proformaId }],
    [PAGES.newPurchaseOrder, { quoteId: purchaseQuoteId }], [PAGES.newSupplierProforma, { quoteId: purchaseQuoteId }], [PAGES.newSupplierProforma, { orderId: purchaseOrderId }],
  ] as const) {
    const initial = passed<Extra>(await open(page, {}, query), "initial");
    assert.deepEqual([initial.currencyCode, initial.exchangeRateToBase, initial.exchangeRateDate, initial.exchangeRateSource], ["USD", "", "", ""], JSON.stringify(query));
  }
  // Saved as it opens (the form fills in the rate of the day; the server does the same).
  const initial = passed<Extra>(await open(PAGES.newInvoice, {}, { quoteId }), "initial");
  const saved = books.sales.row(invoices.createInvoice(b, u, initial as never, "draft"));
  assert.deepEqual([Number(saved.rate), saved.rateDate], [3.6725, today]);
  const base = passed<Extra>(await open(PAGES.newInvoice, {}, { quoteId: books.sales.quote(customer()) }), "initial");
  assert.deepEqual([base.exchangeRateToBase, base.exchangeRateDate, base.exchangeRateSource], ["1", today, "Base"]);
});

test("a corrected copy falls due after as many days as its original, never before its own date", () => {
  for (const side of SIDES) {
    const s = books[side];
    const partyId = s.party();
    const copyOf = (id: string, way: "void" | "note") => s.row(cancelOrCorrectInvoice(b, u, side, id, { choice: "copy", way, reason: "Address" }).copyId!);
    assert.equal(copyOf(s.invoice(partyId, { dueDate: addDaysIso(today, 60) }), "void").due, addDaysIso(today, 60), side);
    assert.equal(copyOf(s.invoice(partyId), "void").due, today, "due on its own day");
  }
  // Dated today although the original was not: the days are kept, not the date.
  const old = books.sales.invoice(customer(), { invoiceDate: earlier, taxDate: earlier, dueDate: addDaysIso(earlier, 45) });
  const { copyId } = cancelOrCorrectInvoice(b, u, "sales", old, { choice: "copy", way: "note", reason: "Address" });
  assert.deepEqual([books.sales.row(copyId!).date, books.sales.row(copyId!).due], [today, addDaysIso(today, 45)]);
  // A due date before the invoice date (imported) is no reason for one before the copy's.
  const odd = books.sales.invoice(customer());
  sqlite.prepare("UPDATE sales_invoices SET due_date = ? WHERE id = ?").run(addDaysIso(today, -5), odd);
  assert.equal(books.sales.row(cancelOrCorrectInvoice(b, u, "sales", odd, { choice: "copy", way: "void", reason: "Address" }).copyId!).due, today);
  // A plain duplicate is a new sale: the customer's own terms.
  assert.equal(books.sales.row(books.sales.duplicate(books.sales.invoice(customer({ paymentTermsDays: 15 }), { dueDate: addDaysIso(today, 60) }))).due, addDaysIso(today, 15));
});

test("a new credit note carries the customer's PO number, not our invoice number", async () => {
  const partyId = customer();
  const reference = async (extra: Extra) => passed<Extra>(await open(PAGES.newCreditNote, {}, { invoiceId: books.sales.invoice(partyId, extra) }), "initial").reference;
  assert.equal(await reference({ reference: "PO-777" }), "PO-777");
  assert.equal(await reference({}), "");
});

test("a note keeps the quote it was made from, whatever became of the quote; a new link needs a live one", () => {
  for (const side of SIDES) {
    const s = books[side];
    const partyId = s.party();
    for (const change of ["revise", "cancelQuote"] as const) {
      const quoteId = s.quote(partyId);
      // The first took half of it: the second is offered the rest.
      const [posted, draft] = [s.deliver(quoteId, { lines: [{ description: "Work", quantity: "0.5", unitCost: "1" }] }), s.deliver(quoteId)];
      sqlite.prepare(`UPDATE ${side === "sales" ? "delivery_notes" : "goods_receipts"} SET document_status = 'draft' WHERE id = ?`).run(draft);
      s[change](quoteId);
      s.saveNote(posted, { reference: "Gate 4" });
      s.saveNote(draft);
      assert.deepEqual([s.quoteOfNote(posted), s.quoteOfNote(draft)], [quoteId, quoteId], `${side} ${change}`);
      assert.throws(() => s.deliver(quoteId, { lines: [{ description: "Work", quantity: "1", unitCost: "1" }] }), /can't be linked/, "not for a new note");
      const other = s.deliver(s.quote(partyId));
      assert.throws(() => s.saveNote(other, { [s.quoteField]: quoteId }), /can't be linked/, "nor for another one");
      assert.throws(() => s.saveNote(posted, side === "sales" ? { customerId: customer() } : { supplierId: supplier() }), /for the selected/, "the quote stays with its own customer or supplier");
    }
  }
});

test("New revision is not offered on an order with a delivery note or goods receipt, and the refusal says to edit the order", async () => {
  for (const side of SIDES) {
    const s = books[side];
    const orderId = s.order(s.party(), "");
    const state = async () => passed<{ revisable: boolean; revisionWaiting: boolean }>(await open(s.orderPage(), { orderId }), "state");
    const revisable = async () => (await state()).revisable;
    assert.equal(await revisable(), true, side);
    const note = s.deliverOrder(orderId);
    assert.equal(await revisable(), false);
    assert.equal((await state()).revisionWaiting, false, "Edit doesn't send you to a revision for another currency");
    assert.throws(() => s.reviseOrder(orderId), /is linked to (delivery note|goods receipt) \S+\. Edit the order instead\.$/);
    s.voidNote(note);
    assert.equal(await revisable(), true);
    s.reviseOrder(orderId);
    // Another currency goes into the draft that waits, until something is made from the order: then that draft can't replace it.
    assert.deepEqual([await revisable(), (await state()).revisionWaiting], [false, true]);
    s.deliverOrder(orderId);
    assert.equal((await state()).revisionWaiting, false);
  }
});

test("a quote's validity is not the order's delivery date", async () => {
  const quoteId = books.sales.quote(customer(), { expectedDate: addDaysIso(today, 30) });
  assert.equal(passed<Extra>(await open(PAGES.newOrder, {}, { quoteId }), "initial").expectedDate, "");
});

test("custom fields go into the field of the same name and type of the next document, on both sides", async () => {
  // "Site contact" stands on every document, "Room" on every line; the invoice spells them its own way.
  const field = (entityType: string, name: string, extra: Extra = {}) => createCustomFieldDefinition(b, u, { entityType, name, fieldType: "text", ...extra } as never);
  const KINDS = {
    sales: { quote: "sales_quote", order: "sales_order", proforma: "sales_proforma", delivery: "delivery_note", invoice: "sales_invoice", note: "sales_credit_note" },
    purchases: { quote: "purchase_quote", order: "purchase_order", proforma: "purchase_proforma", delivery: "goods_receipt", invoice: "purchase_invoice", note: "debit_note" },
  };
  const NEW = {
    sales: { order: PAGES.newOrder, proforma: PAGES.newProforma, delivery: PAGES.newDelivery, invoice: PAGES.newInvoice, note: PAGES.newCreditNote },
    purchases: { order: PAGES.newPurchaseOrder, proforma: PAGES.newSupplierProforma, delivery: PAGES.newGoodsReceipt, invoice: PAGES.newBill, note: PAGES.newDebitNote },
  };
  for (const side of SIDES) {
    const s = books[side];
    const kinds = KINDS[side];
    const ids = Object.fromEntries(Object.entries(kinds).map(([kind, entity]) => [kind, {
      head: field(entity, kind === "invoice" ? "  site CONTACT" : "Site contact"), line: field(`${entity}_line`, kind === "invoice" ? "room" : "Room"),
      // Same name, another type; a choice only the quote's list has; and a field of the quote alone.
      type: field(entity, "Floor", { fieldType: kind === "quote" ? "number" : "text" }),
      choice: field(entity, "Shift", { fieldType: "select", selectOptions: kind === "quote" ? ["Day", "Night"] : ["Day"] }),
      ...(kind === "quote" ? { alone: field(entity, "Only here") } : {}),
    }])) as Record<keyof typeof kinds, { head: string; line: string; type: string; choice: string; alone?: string }>;
    /** The two fields as they stand on a saved document and its first line. */
    const saved = (kind: keyof typeof kinds, id: string) => {
      const [table, parent] = { sales: { quote: ["sales_quote_lines", "quote_id"], order: ["sales_order_lines", "order_id"], proforma: ["", ""], delivery: ["", ""], invoice: ["sales_invoice_lines", "invoice_id"], note: ["sales_credit_note_lines", "credit_note_id"] }, purchases: { quote: ["", ""], order: ["purchase_order_lines", "purchase_order_id"], proforma: ["", ""], delivery: ["", ""], invoice: ["", ""], note: ["debit_note_lines", "debit_note_id"] } }[side][kind];
      const lineId = pluck<string>(`SELECT id FROM ${table} WHERE ${parent} = ? ORDER BY position LIMIT 1`, id);
      const head = customFieldValuesForEntitiesInDb(sqlite, kinds[kind] as never, [id]).get(id) ?? {};
      return [head[ids[kind].head] || "", customFieldValuesForEntitiesInDb(sqlite, `${kinds[kind]}_line` as never, [lineId]).get(lineId)?.[ids[kind].line] || "", head[ids[kind].type] || "", head[ids[kind].choice] || ""];
    };
    /** The same in a form that was not saved yet. */
    const inForm = async (kind: "order" | "proforma" | "delivery" | "invoice" | "note", query: Extra) => {
      const page = await open(NEW[side][kind], {}, query);
      const head = passed<{ customFieldValues: Extra } | undefined>(page, "formExtras")?.customFieldValues ?? passed<Extra>(page, "customFieldValues");
      const lines = passed<{ lines: { customFields?: Extra }[] }>(page, "initial").lines;
      return [head[ids[kind].head] ?? "", lines[0].customFields?.[ids[kind].line] ?? "", head[ids[kind].type] ?? "", head[ids[kind].choice] ?? ""];
    };
    const values = (kind: keyof typeof kinds, who: string, room: string) => ({
      customFields: { [ids[kind].head]: who, ...(kind === "quote" ? { [ids.quote.type]: "3", [ids.quote.choice]: "Night", [ids.quote.alone!]: "x" } : {}) },
      lines: [s.line({ customFields: { [ids[kind].line]: room } })],
    });
    const party = s.party();
    const quote = s.quote(party, values("quote", "Eng. Hassan", "Majlis"));
    const expected = ["Eng. Hassan", "Majlis", "", ""];

    for (const kind of ["order", "proforma", "delivery"] as const) assert.deepEqual(await inForm(kind, { quoteId: quote }), expected, `${side}: quote to ${kind}, form`);
    if (side === "sales") {
      assert.deepEqual(await inForm("invoice", { quoteId: quote }), expected, "quote to invoice, form");
      const asked = books.sales.proforma(party, quote, values("proforma", "Pro", "Forma"));
      const copied = proformas.createInvoiceFromSalesProforma(b, u, asked, { mode: "percentage", value: "10" });
      assert.deepEqual(saved("invoice", copied), ["Pro", "Forma", "", ""], "pro forma to invoice");
      invoices.deleteInvoice(b, u, copied);
    } else {
      assert.deepEqual(await inForm("invoice", { proformaId: books.purchases.proforma(party, quote, values("proforma", "Pro", "Forma")) }), ["Pro", "Forma", "", ""], "pro forma to bill, form");
    }

    // On from what the order says now.
    const own = s.order(party, "", values("order", "Eng. Omar", "Kitchen"));
    for (const kind of ["proforma", "delivery", "invoice"] as const) assert.deepEqual(await inForm(kind, { orderId: own }), ["Eng. Omar", "Kitchen", "", ""], `${side}: order to ${kind}, form`);

    // A delivery that says something else, or nothing: its own words count on the invoice, else the order's.
    const receipt = side === "sales" ? { deliveryId: s.deliverOrder(own) } : { receiptId: s.deliverOrder(own) };
    const invoiceForm = await inForm("invoice", receipt);
    assert.equal(invoiceForm[1], "Kitchen", `${side}: delivery to invoice, form`);

    const invoice = side === "sales" ? orders.createInvoiceFromSalesOrder(b, u, own) : s.invoice(party, values("invoice", "Eng. Omar", "Kitchen"));
    if (side === "sales") {
      assert.deepEqual(saved("invoice", invoice), ["Eng. Omar", "Kitchen", "", ""], "order to invoice");
      invoices.postInvoice(b, u, invoice);
    }
    assert.deepEqual(await inForm("note", side === "sales" ? { invoiceId: invoice } : { billId: invoice, invoiceId: invoice, purchaseInvoiceId: invoice }), ["Eng. Omar", "Kitchen", "", ""], `${side}: invoice to note, form`);
    const noteId = side === "sales" ? creditNotes.cancelInvoiceWithCreditNote(b, u, invoice) : debitNotes.cancelPurchaseInvoiceWithDebitNote(b, u, invoice);
    assert.deepEqual(saved("note", noteId), ["Eng. Omar", "Kitchen", "", ""], `${side}: cancelled with a note`);
  }
  sqlite.prepare("DELETE FROM custom_field_definitions").run();
});

test("an order's form takes the quote's sections, terms and notes from before there were sections; nothing is stored yet", async () => {
  for (const side of SIDES) {
    const s = books[side];
    const termsSections = [{ id: "t1", title: "Payment", body: { type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: "50% upfront" }] }] } }];
    const quoteId = s.quote(s.party(), { termsSections });
    sqlite.prepare(`UPDATE ${side === "sales" ? "sales" : "purchase"}_quotes SET notes = 'Deliver after 5pm' WHERE id = ?`).run(quoteId);
    const count = () => pluck<number>(`SELECT COUNT(*) FROM ${side === "sales" ? "sales" : "purchase"}_orders`);
    const before = count();
    const initial = passed<Extra & { termsSections: unknown[] }>(await open(side === "sales" ? PAGES.newOrder : PAGES.newPurchaseOrder, {}, { quoteId }), "initial");
    assert.deepEqual([initial.notes, initial.termsSections.length, JSON.stringify(initial.termsSections).includes("50% upfront"), count() - before], ["Deliver after 5pm", 1, true, 0], side);
  }
});

const { documentFacts } = await import("../../src/modules/documents/document-facts");
const { listQuoteDeliveries } = await import("../../src/modules/documents/quote-deliveries");
const { deleteSalesQuoteAction } = await import("../../src/modules/sales-quotes/actions");
const { customerOwesAction } = await import("../../src/modules/customers/credit-actions");
const { createProject } = await import("../../src/modules/projects/project-service");

test("every kind of document says its reference, its project and who made it", async () => {
  const kinds = ["sales-quote", "sales-order", "sales-proforma", "sales-invoice", "sales-credit-note", "delivery-note", "sales-receipt", "customer-refund", "purchase-quote", "purchase-order", "purchase-proforma", "purchase-invoice", "debit-note", "goods-receipt", "supplier-payment", "supplier-refund"] as const;
  for (const kind of kinds) assert.deepEqual(documentFacts(b, u, kind, "nobody"), { reference: null, ourNumber: null, projects: [], madeBy: null }, kind);
  const name = `Tower ${randomUUID().slice(0, 6)}`;
  const projectId = idOf(createProject(b, u, { code: name.slice(-6), name, status: "active", customerId: "" } as never));
  for (const side of SIDES) {
    const s = books[side];
    const partyId = s.party();
    const quoteId = s.quote(partyId, { reference: " LPO-7781 ", projectId });
    const facts = documentFacts(b, u, side === "sales" ? "sales-quote" : "purchase-quote", quoteId);
    // The number of a supplier's quote is its title; ours stands in the line instead.
    assert.deepEqual([facts.reference, facts.ourNumber?.slice(0, 3) ?? null, facts.projects.map((project) => project.name), Boolean(facts.madeBy)], [side === "sales" ? "LPO-7781" : null, side === "sales" ? null : "PQ-", [name], true], side);
    assert.deepEqual(documentFacts(b, u, side === "sales" ? "sales-quote" : "purchase-quote", s.quote(partyId)).projects, []);
    assert.equal(passed<string>(await open(s.quotePage(), { quoteId }), "madeBy"), facts.madeBy);
  }
});

test("a quote lists the goods delivered on it and on its orders, in any version of it", () => {
  for (const side of SIDES) {
    const s = books[side];
    const partyId = s.party();
    const quoteId = s.quote(partyId, { lines: [s.line({ quantity: "10", unitPrice: "100" })] });
    assert.deepEqual(listQuoteDeliveries(b, u, side, quoteId), []);
    const note = s.deliver(quoteId);
    const revised = s.revise(quoteId);
    for (const id of [quoteId, revised]) assert.deepEqual(listQuoteDeliveries(b, u, side, id).map((row) => [row.id, row.status]), [[note, "posted"]], side);
    assert.deepEqual(listQuoteDeliveries(b, u, side, s.quote(partyId)), [], "another quote of the same party has none");
  }
  const partyId = books.sales.party();
  const quoteId = books.sales.quote(partyId, { lines: [sell({ quantity: "2" })] });
  const orderId = books.sales.order(partyId, quoteId, { lines: [sell({ quantity: "2" })] });
  const { id } = idOfDelivery(orderId);
  assert.deepEqual(listQuoteDeliveries(b, u, "sales", quoteId).map((row) => row.id), [id]);
});

/** A posted delivery note of everything on a sales order. */
function idOfDelivery(orderId: string) {
  const input = formData.newDeliveryNoteInput(b, u, { orderId });
  return { id: idOf(deliveries.saveDeliveryNote(b, u, input, "post")) };
}

test("deleting a draft revision leads to the version in force; deleting a draft leads nowhere", async () => {
  const partyId = books.sales.party();
  const quoteId = books.sales.quote(partyId);
  const draftId = quotes.createSalesQuoteRevision(b, u, quoteId);
  assert.deepEqual(await act(() => deleteSalesQuoteAction(b, draftId)), { currentId: quoteId });
  const alone = quotes.saveSalesQuote(b, u, { customerId: partyId, date: today, lines: [sell()] } as never, "draft");
  assert.deepEqual(await act(() => deleteSalesQuoteAction(b, idOf(alone))), { currentId: undefined });
});

test("what a customer owes for the credit limit is the figure of their page, drafts left out", async () => {
  const partyId = customer();
  assert.equal(await act(() => customerOwesAction(b, partyId)), 0);
  books.sales.invoice(partyId);
  assert.equal(await act(() => customerOwesAction(b, partyId)), 105_000);
});
