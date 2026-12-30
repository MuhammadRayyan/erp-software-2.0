import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";

// What was made from a quote is counted once: its own invoices and deliveries,
// its revisions (one is in force at every moment), the way back (Reopen), and
// one word for how far an invoice is paid. Sales and purchases alike.
Object.assign(process.env, {
  ERP_DATA_DIR: mkdtempSync(path.join(tmpdir(), "modern-erp-counted-once-")),
  BETTER_AUTH_SECRET: "e2e-secret-counted-once",
  NODE_ENV: "test",
});

const { seedDemoData } = await import("../../src/core/db/seed");
const { getBusinessDb } = await import("../../src/core/db/business");
const { createAndAddBusinessUser } = await import("../../src/core/permissions/membership-service");
const { createCustomer } = await import("../../src/modules/customers/customer-service");
const { createSupplier } = await import("../../src/modules/suppliers/supplier-service");
const sq = await import("../../src/modules/sales-quotes/quote-service");
const { createInvoiceFromSalesQuote, quoteInvoicePart } = await import("../../src/modules/sales-quotes/quote-invoicing");
const so = await import("../../src/modules/sales-orders/sales-order-service");
const si = await import("../../src/modules/sales-invoices/invoice-service");
const spf = await import("../../src/modules/sales-proformas/proforma-service");
const cn = await import("../../src/modules/sales-credit-notes/credit-note-service");
const pq = await import("../../src/modules/purchase-quotes/purchase-quote-service");
const po = await import("../../src/modules/purchase-orders/purchase-order-service");
const pi = await import("../../src/modules/purchase-invoices/purchase-invoice-service");
const ppf = await import("../../src/modules/purchase-proformas/proforma-service");
const dn = await import("../../src/modules/debit-notes/debit-note-service");
const { saveDeliveryNote, voidDeliveryNote } = await import("../../src/modules/inventory/delivery-note-service");
const { saveGoodsReceipt } = await import("../../src/modules/inventory/goods-receipt-service");
const { saveInventoryItem, getInventoryItem } = await import("../../src/modules/inventory/inventory-item-service");
const { getDefaultInventoryLocation } = await import("../../src/modules/inventory/inventory-location-service");
const { newDeliveryNoteInput, newGoodsReceiptInput } = await import("../../src/modules/inventory/stock-document-form-data");
const { cancelOrCorrectInvoice } = await import("../../src/modules/documents/engine/cancel-or-correct");
const { SourceAlreadyUsedError } = await import("../../src/modules/documents/engine/trade-document-engine");
const { ordersOfQuotes } = await import("../../src/modules/documents/engine/made-from-quote");
const { listDocuments } = await import("../../src/modules/documents/lists/document-list-sources");
const { createReceipt } = await import("../../src/modules/receipts/receipt-service");
const { createSupplierPayment } = await import("../../src/modules/supplier-payments/supplier-payment-service");
const { applyPartyCredit } = await import("../../src/modules/settlement/party-credit-service");
const { quoteStatus } = await import("../../src/modules/documents/quote-status");
const { fulfillmentFlowStep } = await import("../../src/components/documents/flow-steps");
const { getBusinessTodayIso } = await import("../../src/core/format");
const { addDaysIso } = await import("../../src/core/dates");

const seeded = await seedDemoData();
const b = seeded.business.id;
const u = seeded.admin.id;
const { sqlite } = getBusinessDb(b, u);
const VAT = sqlite.prepare("SELECT id FROM tax_codes WHERE rate_basis_points = 500 AND direction IN ('sales','both') AND is_active = 1 LIMIT 1").pluck().get() as string;
const VAT_IN = "tax-uae-vat-5-purchases";
const INCOME = sqlite.prepare("SELECT id FROM accounts WHERE type = 'income' LIMIT 1").pluck().get() as string;
const EXPENSE = sqlite.prepare("SELECT id FROM accounts WHERE type = 'expense' LIMIT 1").pluck().get() as string;
const BANK = sqlite.prepare("SELECT ledger_account_id FROM bank_accounts WHERE is_cash_account = 0 LIMIT 1").pluck().get() as string;
const id = (value: unknown) => (typeof value === "string" ? value : (value as { id: string }).id);
const customerId = createCustomer(b, u, { name: "Counted Once Customer LLC", isActive: true });
const supplierId = id(createSupplier(b, u, { name: "Counted Once Supplier LLC" } as never));
const locationId = getDefaultInventoryLocation(b, u)!.id;
const today = getBusinessTodayIso();

type Line = { itemId?: string; description?: string; quantity?: string; unitPrice?: string };
const line = (taxCodeId: string) => (l: Line) => ({ itemId: "", description: "Work", quantity: "1", unitPrice: "10000", discountType: "none", discountValue: "0", projectId: "", taxCodeId, ...l });
const quote = (lines: Line[] = [{}], extra: object = {}, intent: "draft" | "issue" = "issue", quoteId?: string) => sq.saveSalesQuote(b, u, { customerId, date: today, lines: lines.map(line(VAT)), ...extra } as never, intent, quoteId);
const order = (lines: Line[] = [{}], extra: object = {}, intent: "draft" | "issue" = "issue", options?: { ordersKnown?: string[] }) => so.saveSalesOrder(b, u, { customerId, date: today, lines: lines.map(line(VAT)), ...extra } as never, intent, undefined, options);
const supplierQuote = (lines: Line[] = [{}], extra: object = {}, intent: "draft" | "issue" = "issue") => pq.savePurchaseQuote(b, u, { supplierId, date: today, lines: lines.map(line(VAT_IN)), ...extra } as never, intent);
const purchaseOrder = (lines: Line[] = [{}], extra: object = {}, intent: "draft" | "issue" = "issue", options?: { ordersKnown?: string[] }) => po.savePurchaseOrder(b, u, { supplierId, date: today, lines: lines.map(line(VAT_IN)), ...extra } as never, intent, undefined, options);
const invoice = (price: string, extra: object = {}, intent: "draft" | "post" = "post") => id(si.createInvoice(b, u, { customerId, invoiceDate: today, dueDate: today, currencyCode: "AED", lines: [{ ...line(VAT)({ unitPrice: price }), salesAccountId: INCOME }], ...extra } as never, intent));
let bills = 0;
const bill = (price: string, extra: object = {}) => id(pi.savePurchaseInvoice(b, u, { supplierId, supplierInvoiceNumber: `ONCE-${++bills}`, invoiceDate: today, dueDate: today, currencyCode: "AED", lines: [{ ...line(VAT_IN)({ unitPrice: price }), expenseAccountId: EXPENSE }], ...extra } as never, "post"));
const Q = (quoteId: string) => sq.getSalesQuote(b, u, quoteId)!;
const total = (invoiceId: string) => sqlite.prepare("SELECT total_minor FROM sales_invoices WHERE id = ?").pluck().get(invoiceId) as number;
const amounts = (quoteId: string) => { const { invoiced, inDraft, remaining } = Q(quoteId).invoicing.invoicing.amounts; return [invoiced.total, inDraft.total, remaining.total]; };
const row = (table: string, documentId: string) => sqlite.prepare(`SELECT * FROM ${table} WHERE id = ?`).get(documentId) as Record<string, unknown>;
/** Everything the books hold: nothing here may change by looking at, revising or reopening a quote. */
const books = () => ["journal_lines", "tax_entries", "receipt_allocations", "sales_credit_note_allocations", "supplier_payment_allocations", "debit_note_allocations"].map((table) => JSON.stringify(sqlite.prepare(`SELECT * FROM ${table} ORDER BY id`).all()));

// ---------------------------------------------------------------- what a quote was invoiced

test("a quote of 10,500 invoiced for 40% offers the other 6,300, and the last part closes it to the fil", () => {
  const quoteId = quote();
  assert.deepEqual(amounts(quoteId), [0, 0, 1_050_000]);
  const first = createInvoiceFromSalesQuote(b, u, quoteId, { mode: "percentage", value: "40" });
  assert.equal(total(first), 420_000);
  assert.equal(row("sales_quotes", quoteId).document_status, "accepted");
  assert.deepEqual(amounts(quoteId), [0, 420_000, 630_000], "a draft is never invoiced twice");
  si.postInvoice(b, u, first);
  assert.deepEqual(amounts(quoteId), [420_000, 0, 630_000]);
  assert.deepEqual(Q(quoteId).invoicing.invoices.map((entry) => entry.number), [row("sales_invoices", first).invoice_number]);
  const listed = () => (listDocuments("sales-quote", b, u, { q: String(row("sales_quotes", quoteId).quote_number) }).rows[0] as unknown as { convertible: boolean }).convertible;
  assert.equal(listed(), true, "the row menu still offers it");
  const rest = createInvoiceFromSalesQuote(b, u, quoteId, { mode: "remaining" });
  assert.equal(total(first) + total(rest), 1_050_000);
  assert.throws(() => quoteInvoicePart(b, u, quoteId, { mode: "remaining" }), /Nothing is left/);
  assert.equal(listed(), false);
  si.deleteInvoice(b, u, rest);
  assert.deepEqual(amounts(quoteId), [420_000, 0, 630_000]);
});

test("the quotes list offers Convert as each quote's own page does: currencies, orders, pro formas, revisions, credit", () => {
  const usd = { currencyCode: "USD", exchangeRateToBase: "3.6725", exchangeRateDate: today, exchangeRateSource: "Manual" };
  const foreign = quote([{ unitPrice: "1000" }], usd);
  // 40% of it, invoiced in AED (older data): 1,469 is more than 1,000, but not of it.
  const inAed = invoice("1469", { quoteId: foreign });
  sqlite.prepare("UPDATE sales_invoices SET sales_order_id = NULL WHERE id = ?").run(inAed);
  assert.equal(row("sales_invoices", inAed).currency_code, "AED");
  assert.deepEqual([Q(foreign).invoicing.invoicing.amounts.invoiced.total, Q(foreign).invoicing.invoicing.amounts.remaining.total], [42_000, 63_000]);
  const free = quote();
  const nothing = quote([{ unitPrice: "0" }]);
  const ordered = quote();
  const orderId = order([{}], { salesQuoteId: ordered }, "draft");
  const full = quote();
  const whole = createInvoiceFromSalesQuote(b, u, full, { mode: "remaining" });
  const credited = quote();
  const back = createInvoiceFromSalesQuote(b, u, credited, { mode: "remaining" });
  si.postInvoice(b, u, back);
  cn.cancelInvoiceWithCreditNote(b, u, back);
  // Through a pro forma, on a quote that was revised since.
  const first = quote();
  const proforma = spf.saveSalesProforma(b, u, { customerId, date: today, salesQuoteId: first, lines: [{}].map(line(VAT)) } as never, "issue");
  const revised = sq.createSalesQuoteRevision(b, u, first);
  sq.issueSalesQuote(b, u, revised);
  spf.createInvoiceFromSalesProforma(b, u, proforma, { mode: "remaining" });
  const declined = quote();
  sq.declineSalesQuote(b, u, declined);
  const listed = () => new Map(listDocuments("sales-quote", b, u, { pageSize: "200" } as never).rows.map((entry) => [entry.id, entry.convertible]));
  const now = listed();
  assert.deepEqual([foreign, free, nothing, ordered, full, credited, revised, declined].map((quoteId) => now.get(quoteId)), [true, true, true, false, false, true, false, false]);
  for (const [quoteId, convertible] of now) {
    const { quote: { documentStatus }, linkedOrders, invoicing: { invoicing } } = Q(quoteId);
    assert.equal(convertible, ["sent", "accepted"].includes(documentStatus) && !linkedOrders.length && (!invoicing.invoiceCount || invoicing.amounts.remaining.net > 0), String(row("sales_quotes", quoteId).quote_number));
  }
  so.deleteSalesOrder(b, u, orderId);
  si.deleteInvoice(b, u, whole);
  assert.deepEqual([ordered, full].map((quoteId) => listed().get(quoteId)), [true, true]);
  // Purchases: until an order is made from it.
  const theirs = [supplierQuote(), supplierQuote()];
  purchaseOrder([{}], { purchaseQuoteId: theirs[0] }, "draft");
  const purchases = new Map(listDocuments("purchase-quote", b, u, {}).rows.map((entry) => [entry.id, entry.convertible]));
  assert.deepEqual(theirs.map((quoteId) => purchases.get(quoteId)), [false, true]);
});

test("the quotes list reads the same number of times however many quotes it shows", () => {
  const prepare = sqlite.prepare.bind(sqlite);
  const reads = (pageSize: string) => {
    let count = 0;
    sqlite.prepare = ((sql: string) => { count += 1; return prepare(sql); }) as never;
    try { listDocuments("sales-quote", b, u, { pageSize } as never); } finally { sqlite.prepare = prepare as never; }
    return count;
  };
  for (let n = 0; n < 12; n += 1) quote();
  assert.ok(listDocuments("sales-quote", b, u, {}).rows.length > 10);
  assert.equal(reads("50"), reads("10"));
});

test("a void, a credit note and a corrected copy: the quote counts what still stands, by SQL too", () => {
  const quoteId = quote();
  const post = (percentage: string) => { const made = createInvoiceFromSalesQuote(b, u, quoteId, { mode: "percentage", value: percentage }); si.postInvoice(b, u, made); return made; };
  si.voidInvoice(b, u, post("30"));
  assert.deepEqual(amounts(quoteId), [0, 0, 1_050_000]);
  const credited = post("20");
  cn.cancelInvoiceWithCreditNote(b, u, credited);
  assert.deepEqual(amounts(quoteId), [0, 0, 1_050_000], "credited in full");
  const wrong = post("50");
  const { copyId } = cancelOrCorrectInvoice(b, u, "sales", wrong, { choice: "copy", way: "note", reason: "Wrong text" });
  assert.deepEqual(amounts(quoteId), [0, 525_000, 525_000], "the copy stands in for it");
  si.postInvoice(b, u, copyId!);
  assert.deepEqual(amounts(quoteId), [525_000, 0, 525_000]);
  const standing = sqlite.prepare(`SELECT (SELECT SUM(total_minor) FROM sales_invoices WHERE quote_id = @q AND document_status = 'posted')
    - (SELECT SUM(n.total_minor) FROM sales_credit_notes n INNER JOIN sales_invoices i ON i.id = n.source_invoice_id WHERE i.quote_id = @q AND n.document_status = 'posted')`).pluck().get({ q: quoteId });
  assert.equal(standing, 525_000);
});

test("a pro forma shows what its quote was invoiced and starts on the rest; it can be copied again", () => {
  const quoteId = quote();
  const proforma = (extra: object, lines: Line[] = [{}]) => spf.saveSalesProforma(b, u, { customerId, date: today, salesQuoteId: quoteId, lines: lines.map(line(VAT)), ...extra } as never, "issue");
  const basis = (proformaId: string) => spf.salesProformaInvoicingBasis(b, u, spf.getSalesProforma(b, u, proformaId)!);
  const advance = proforma({ requestMode: "percentage", requestValue: "40" });
  const later = proforma({ requestMode: "percentage", requestValue: "30" });
  assert.deepEqual([basis(advance).start.mode, basis(advance).amounts.invoiced.total, basis(advance).invoices.length], ["percentage", 0, 0]);
  const made = spf.createInvoiceFromSalesProforma(b, u, advance, { mode: "percentage", value: "40" });
  si.postInvoice(b, u, made);
  const after = basis(advance);
  assert.deepEqual([after.amounts.invoiced.total, after.amounts.remaining.total, after.copied, after.start.mode, after.invoices.map((entry) => entry.id)], [420_000, 630_000, true, "remaining", [made]]);
  assert.deepEqual([basis(later).amounts.remaining.total, basis(later).copied, basis(later).start.mode], [630_000, false, "percentage"], "another pro forma still asks for its own part");
  // The quote's own page says the same.
  assert.deepEqual(amounts(quoteId), [420_000, 0, 630_000]);
  // Never locked (owner, 18 December): the same 40% again, and the rest after it.
  const again = spf.createInvoiceFromSalesProforma(b, u, advance, { mode: "percentage", value: "40" });
  assert.equal(total(again), 420_000);
  assert.equal(basis(later).start.mode, "remaining", "it asks for 30%, only 20% is left");
  assert.equal(total(spf.createInvoiceFromSalesProforma(b, u, later, { mode: "remaining" })), 210_000);
  // A pro forma for a part of its quote: the quote's other invoices fall on the rest of the quote first.
  const big = quote();
  const part = spf.saveSalesProforma(b, u, { customerId, date: today, salesQuoteId: big, lines: [{ quantity: "0.6" }].map(line(VAT)) } as never, "issue");
  createInvoiceFromSalesQuote(b, u, big, { mode: "percentage", value: "40" });
  assert.deepEqual([basis(part).amounts.ordered.net, basis(part).amounts.inDraft.net, basis(part).amounts.remaining.net], [600_000, 0, 600_000]);
  createInvoiceFromSalesQuote(b, u, big, { mode: "percentage", value: "10" });
  assert.deepEqual([basis(part).amounts.inDraft.net, basis(part).amounts.remaining.net], [100_000, 500_000]);
  // Without a quote it knows the invoice it was copied to, and that one's corrected copy.
  const alone = spf.saveSalesProforma(b, u, { customerId, date: today, lines: [{}].map(line(VAT)) } as never, "issue");
  const wrong = spf.createInvoiceFromSalesProforma(b, u, alone, { mode: "remaining" });
  si.postInvoice(b, u, wrong);
  assert.equal(basis(alone).amounts.remaining.total, 0);
  const { copyId } = cancelOrCorrectInvoice(b, u, "sales", wrong, { choice: "copy", way: "note", reason: "Wrong text" });
  assert.deepEqual([basis(alone).invoices.map((entry) => entry.id), basis(alone).amounts.inDraft.total], [[copyId], 1_050_000]);
});

test("a supplier's pro forma without an order: what was billed counts, through its quote too", () => {
  const quoteId = supplierQuote();
  const proforma = (extra: object = {}) => ppf.savePurchaseProforma(b, u, { supplierId, date: today, lines: [{}].map(line(VAT_IN)), ...extra } as never, "issue");
  const basis = (proformaId: string) => ppf.purchaseProformaInvoicingBasis(b, u, ppf.getPurchaseProforma(b, u, proformaId)!);
  const alone = proforma();
  bill("10000", { purchaseProformaId: alone });
  assert.deepEqual([basis(alone).amounts.invoiced.total, basis(alone).amounts.remaining.total, basis(alone).copied], [1_050_000, 0, true]);
  const [first, second] = [proforma({ purchaseQuoteId: quoteId }), proforma({ purchaseQuoteId: quoteId })];
  const billId = bill("4000", { purchaseProformaId: first });
  assert.deepEqual([basis(second).amounts.invoiced.total, basis(second).amounts.remaining.total, basis(second).copied, basis(second).invoices.length], [420_000, 630_000, false, 1]);
  assert.equal(ppf.purchaseProformaBillInput(b, u, second, { mode: "remaining" }).part.preview.total, 630_000);
  pi.voidPurchaseInvoice(b, u, billId);
  assert.equal(basis(first).amounts.remaining.total, 1_050_000);
});

test("parts of an order whose prices include VAT add up to its total, whatever each invoice rounds", () => {
  // The two orders of the walk-through, then every price in a stretch, in uneven parts.
  const partsOf = (price: string, choices: Parameters<typeof so.createInvoiceFromSalesOrder>[3][], lines: Line[] = [{ unitPrice: price }]) => {
    const orderId = order(lines, { amountsIncludeTax: true });
    const made = choices.map((choice) => { const invoiceId = id(so.createInvoiceFromSalesOrder(b, u, orderId, choice)); si.postInvoice(b, u, invoiceId); return invoiceId; });
    const { order: header, invoicing } = so.getSalesOrder(b, u, orderId)!;
    assert.equal(made.reduce((sum, invoiceId) => sum + total(invoiceId), 0), header.totalMinor, price);
    assert.deepEqual([invoicing.status, invoicing.amounts.remaining.total, header.documentStatus], ["invoiced", 0, "completed"], price);
  };
  partsOf("2275.66", [{ mode: "percentage", value: "33.33" }, { mode: "amount", value: "777.77", amountIncludesVat: true }, { mode: "percentage", value: "17" }, { mode: "remaining" }]);
  partsOf("4656.29", [{ mode: "percentage", value: "30" }, { mode: "amount", value: "1000", amountIncludesVat: true }, { mode: "amount", value: "1621.31", amountIncludesVat: true }, { mode: "remaining" }]);
  for (let fils = 0; fils < 12; fils += 1) partsOf(`100.${String(fils * 7).padStart(2, "0")}`, [{ mode: "percentage", value: "50" }, { mode: "percentage", value: "50" }]);
  partsOf("lines", [{ mode: "percentage", value: "33" }, { mode: "percentage", value: "33" }, { mode: "remaining" }], [{ unitPrice: "19.99", quantity: "3" }, { description: "Other", unitPrice: "0.35", quantity: "7" }]);
});

// ---------------------------------------------------------------- orders and quotes know of each other

test("an order made later names what its quote made without it; the order counts only its own", () => {
  const quoteId = quote();
  const invoiceId = createInvoiceFromSalesQuote(b, u, quoteId, { mode: "percentage", value: "40" });
  const proformaId = spf.saveSalesProforma(b, u, { customerId, date: today, salesQuoteId: quoteId, lines: [{}].map(line(VAT)) } as never, "issue");
  const noteId = saveDeliveryNote(b, u, { customerId, date: today, salesQuoteId: quoteId, updatesStock: false, lines: [{ description: "Work", quantity: "0.4" }] } as never, "post");
  const orderId = order([{}], { salesQuoteId: quoteId });
  const record = () => so.getSalesOrder(b, u, orderId)!;
  assert.deepEqual(record().notOnOrder.map((entry) => entry.path), [`/sales/invoices/${invoiceId}`, `/sales/proformas/${proformaId}`, `/sales/delivery-notes/${noteId}`]);
  assert.equal(record().invoicing.amounts.remaining.total, 1_050_000);
  assert.throws(() => quoteInvoicePart(b, u, quoteId, { mode: "remaining" }), /was already made from this quote. Invoice that order/);
  // Void, cancelled and put on the order: no longer named.
  si.deleteInvoice(b, u, invoiceId);
  spf.cancelSalesProforma(b, u, proformaId);
  voidDeliveryNote(b, u, noteId);
  assert.deepEqual(record().notOnOrder, []);
  assert.deepEqual(so.getSalesOrder(b, u, order())!.notOnOrder, [], "an order without a quote has nothing to say");
});

test("a second tab makes no second order without a word, on either side", () => {
  const sides = [
    { side: "sales", quoteId: quote(), make: (quoteId: string, ordersKnown?: string[]) => order([{}], { salesQuoteId: quoteId }, "draft", { ordersKnown }) },
    { side: "purchases", quoteId: supplierQuote(), make: (quoteId: string, ordersKnown?: string[]) => purchaseOrder([{}], { purchaseQuoteId: quoteId }, "draft", { ordersKnown }) },
  ] as const;
  for (const { side, quoteId, make } of sides) {
    const first = make(quoteId, []);
    const [made] = ordersOfQuotes(sqlite, side, quoteId);
    assert.throws(() => make(quoteId, []), (error: unknown) => error instanceof SourceAlreadyUsedError && error.message === `${made!.number} was already made from this quote.` && error.orders[0]!.id === first);
    assert.equal(ordersOfQuotes(sqlite, side, quoteId).length, 1);
    // Said once, a second one can be made on purpose.
    make(quoteId, [first]);
    assert.equal(ordersOfQuotes(sqlite, side, quoteId).length, 2);
  }
});

// ---------------------------------------------------------------- revisions

const FAMILIES = {
  "sales quote": { table: "sales_quotes", root: "root_quote_id", status: "document_status", dead: "superseded", make: () => quote(), revise: sq.createSalesQuoteRevision, issue: sq.issueSalesQuote, cancel: sq.cancelSalesQuote, remove: sq.deleteSalesQuote, reopen: sq.reopenSalesQuote, current: sq.makeSalesQuoteRevisionCurrent, close: sq.closeSalesQuote },
  "purchase quote": { table: "purchase_quotes", root: "root_quote_id", status: "document_status", dead: "superseded", make: () => supplierQuote(), revise: pq.createPurchaseQuoteRevision, issue: pq.issuePurchaseQuote, cancel: pq.cancelPurchaseQuote, remove: pq.deletePurchaseQuote, reopen: pq.reopenPurchaseQuote, current: pq.makePurchaseQuoteRevisionCurrent, close: pq.closePurchaseQuote },
  "sales order": { table: "sales_orders", root: "root_order_id", status: "document_status", dead: "superseded", make: () => order(), revise: so.createSalesOrderRevision, issue: so.issueSalesOrder, cancel: so.cancelSalesOrder, remove: so.deleteSalesOrder, reopen: so.reopenSalesOrder, current: so.makeSalesOrderRevisionCurrent, close: so.closeSalesOrder },
  "purchase order": { table: "purchase_orders", root: "root_order_id", status: "status", dead: "superseded", make: () => purchaseOrder(), revise: po.createPurchaseOrderRevision, issue: po.issuePurchaseOrder, cancel: po.cancelPurchaseOrder, remove: po.deletePurchaseOrder, reopen: po.reopenPurchaseOrder, current: po.makePurchaseOrderRevisionCurrent, close: po.closePurchaseOrder },
} as const;

for (const [name, f] of Object.entries(FAMILIES)) {
  test(`${name}: one version is in force at every moment, whatever is pressed, twice and in two tabs`, () => {
    const rootId = id(f.make());
    const open = row(f.table, rootId)[f.status];
    const family = () => sqlite.prepare(`SELECT id, ${f.status} AS status, is_latest_revision AS latest, superseded_from_status AS was FROM ${f.table} WHERE id = ? OR ${f.root} = ? ORDER BY revision_number`).all(rootId, rootId) as { id: string; status: string; latest: number; was: string | null }[];
    const check = (label: string) => {
      const versions = family();
      const inForce = versions.filter((version) => version.latest);
      assert.equal(inForce.length, 1, `${label}: one in force`);
      assert.ok(!["draft", f.dead].includes(inForce[0]!.status), `${label}: it is no draft and not replaced (${inForce[0]!.status})`);
      for (const version of versions) if (!version.latest) assert.ok(["draft", f.dead, "cancelled"].includes(version.status), `${label}: ${version.status}`);
      assert.ok(versions.filter((version) => version.status === "draft").length <= 1, `${label}: one draft at most`);
      return inForce[0]!;
    };
    const tries = (label: string, run: () => unknown) => { try { run(); } catch (error) { assert.doesNotMatch(String(error), /SQLITE|constraint|undefined/, label); } check(label); };

    // The steps of the finding.
    const draft = f.revise(b, u, rootId);
    assert.deepEqual([check("New revision").id, row(f.table, rootId)[f.status]], [rootId, open], "the customer's document stays in force");
    assert.throws(() => f.revise(b, u, rootId), /already a draft/, "a second tab");
    assert.throws(() => f.cancel(b, u, draft), /is a draft revision: delete it instead/);
    f.remove(b, u, draft);
    assert.deepEqual([check("draft deleted").id, row(f.table, rootId)[f.status]], [rootId, open]);
    const r1 = f.revise(b, u, rootId);
    f.issue(b, u, r1);
    assert.equal(check("issued").id, r1);
    assert.throws(() => f.issue(b, u, r1), /Only a draft/, "issued twice");
    assert.equal(row(f.table, rootId).superseded_from_status, open);
    f.cancel(b, u, r1);
    assert.throws(() => f.cancel(b, u, r1), /already been cancelled/);
    check("cancelled");
    f.reopen(b, u, r1);
    assert.deepEqual([check("reopened").id, row(f.table, r1)[f.status]], [r1, open]);
    assert.throws(() => f.reopen(b, u, r1), /open already|cancelled or closed by hand/);
    // Cancelled with a draft beside it: the draft goes first, or takes its place.
    const r2 = f.revise(b, u, r1);
    f.cancel(b, u, r1);
    assert.throws(() => f.remove(b, u, r1), /is a draft revision of it. Delete that first/);
    f.issue(b, u, r2);
    assert.deepEqual([check("issued over a cancelled one").id, row(f.table, r1)[f.status]], [r2, "cancelled"]);

    // Anything, in any order.
    let seed = 7;
    const pick = <T,>(list: readonly T[]) => list[(seed = (seed * 48271) % 2147483647) % list.length]!;
    const steps = ["revise", "issue", "cancel", "reopen", "current", "close", "remove"] as const;
    for (let n = 0; n < 150 && family().length; n += 1) {
      const step = pick(steps);
      const target = pick(family()).id;
      // Deleting a cancelled document takes the family with it: that ends the walk.
      if (step === "remove" && row(f.table, target)[f.status] === "cancelled") continue;
      tries(`${step} (${n})`, () => f[step](b, u, target));
    }
  });
}

test("New revision by somebody who may not issue changes nothing for the customer; issuing needs the right to", async () => {
  const { userId } = await createAndAddBusinessUser(b, u, { name: "Writer", email: "writer@once.test", password: "password123", role: "standard", capabilities: { sales: ["view", "create", "edit"] } } as never);
  const quoteId = quote();
  const draft = sq.createSalesQuoteRevision(b, userId, quoteId);
  assert.throws(() => sq.issueSalesQuote(b, userId, draft), /PERMISSION_DENIED/);
  assert.deepEqual([row("sales_quotes", quoteId).document_status, row("sales_quotes", quoteId).is_latest_revision], ["sent", 1]);
  assert.ok(so.saveSalesOrder(b, userId, { customerId, date: today, salesQuoteId: quoteId, lines: [{}].map(line(VAT)) } as never, "draft"), "and it can still be ordered");
  // Bringing a cancelled quote back in force is like issuing it; taking back an acceptance is like accepting.
  const other = quote();
  sq.closeSalesQuote(b, userId, other);
  sq.reopenSalesQuote(b, userId, other);
  sq.cancelSalesQuote(b, u, other);
  assert.throws(() => sq.reopenSalesQuote(b, userId, other), /PERMISSION_DENIED/);
  const never = quote([{}], {}, "draft");
  sq.cancelSalesQuote(b, u, never);
  sq.reopenSalesQuote(b, userId, never);
  assert.equal(row("sales_quotes", never).document_status, "draft", "never issued: a draft again");
});

test("drafts made from a quote follow it to its new revision; an issued order stops the revision", () => {
  const quoteId = quote();
  const orderId = order([{}], { salesQuoteId: quoteId }, "draft");
  const revision = sq.createSalesQuoteRevision(b, u, quoteId);
  assert.equal(row("sales_orders", orderId).sales_quote_id, quoteId);
  const before = String(row("sales_orders", orderId).updated_at);
  sq.issueSalesQuote(b, u, revision);
  assert.deepEqual([row("sales_orders", orderId).sales_quote_id, row("sales_quotes", revision).document_status], [revision, "accepted"], "a quote with an order is accepted");
  assert.notEqual(String(row("sales_orders", orderId).updated_at), before, "a form opened before can't put the old quote back");
  assert.throws(() => so.saveSalesOrder(b, u, { customerId, date: today, salesQuoteId: revision, version: before, lines: [{}].map(line(VAT)) } as never, "draft", orderId), /changed/);
  // Issued while a draft revision waits: the revision can't take the quote's place any more.
  const next = sq.createSalesQuoteRevision(b, u, revision);
  so.issueSalesOrder(b, u, orderId);
  assert.throws(() => sq.issueSalesQuote(b, u, next), /linked to order SO-.* Changes are made there/);
  assert.deepEqual([row("sales_quotes", next).document_status, row("sales_quotes", revision).is_latest_revision], ["draft", 1]);
  assert.throws(() => sq.createSalesQuoteRevision(b, u, revision), /linked to order/);
});

const SIDES = {
  sales: { quotes: "sales_quotes", orders: "sales_orders", party: "customer_id", orderStatus: "document_status", link: "sales_quote_id", active: "active", ...FAMILIES["sales quote"], order: FAMILIES["sales order"],
    makeOrder: (quoteId: string, intent: "draft" | "issue" = "draft") => order([{}], { salesQuoteId: quoteId }, intent), decline: sq.declineSalesQuote,
    save: (quoteId: string, partyId: string) => quote([{}], { customerId: partyId }, "draft", quoteId), other: () => createCustomer(b, u, { name: "Another Customer LLC", isActive: true }),
    deliver: (quoteId: string) => id(saveDeliveryNote(b, u, { customerId, date: today, salesQuoteId: quoteId, updatesStock: false, lines: [{ description: "Work", quantity: "0.4" }] } as never, "post")), state: (quoteId: string) => Q(quoteId).state },
  purchases: { quotes: "purchase_quotes", orders: "purchase_orders", party: "supplier_id", orderStatus: "status", link: "purchase_quote_id", active: "issued", ...FAMILIES["purchase quote"], order: FAMILIES["purchase order"],
    makeOrder: (quoteId: string, intent: "draft" | "issue" = "draft") => purchaseOrder([{}], { purchaseQuoteId: quoteId }, intent), decline: pq.declinePurchaseQuote,
    save: (quoteId: string, partyId: string) => pq.savePurchaseQuote(b, u, { supplierId: partyId, date: today, lines: [{}].map(line(VAT_IN)) } as never, "draft", quoteId), other: () => id(createSupplier(b, u, { name: "Another Supplier LLC" } as never)),
    deliver: (quoteId: string) => id(saveGoodsReceipt(b, u, { supplierId, date: today, purchaseQuoteId: quoteId, updatesStock: false, lines: [{ description: "Work", quantity: "0.4", unitCost: "1" }] } as never, "post")), state: (quoteId: string) => pq.getPurchaseQuote(b, u, quoteId)!.state },
} as const;

for (const [name, s] of Object.entries(SIDES)) {
  const statusOf = (quoteId: string) => row(s.quotes, quoteId).document_status;

  test(`${name}: Make current takes the draft order along, and the quote is accepted`, () => {
    const quoteId = id(s.make());
    const revision = s.revise(b, u, quoteId);
    s.issue(b, u, revision);
    const orderId = id(s.makeOrder(revision));
    assert.equal(s.current(b, u, quoteId), "accepted");
    assert.deepEqual([row(s.orders, orderId)[s.link], statusOf(quoteId), statusOf(revision)], [quoteId, "accepted", "superseded"]);
    assert.match(JSON.stringify(sqlite.prepare("SELECT * FROM activity_logs WHERE entity_id = ? AND summary LIKE 'Made revision%'").get(quoteId)), /newStatus[\\":]+accepted/);
    s.order.issue(b, u, orderId);
    assert.throws(() => s.current(b, u, revision), /linked to order .* Changes are made there/);
    // Nothing made from it: the status it had.
    const free = id(s.make());
    s.issue(b, u, s.revise(b, u, free));
    assert.equal(s.current(b, u, free), "sent");
  });

  test(`${name}: a draft revision of an order needs its quote alive when it is issued`, () => {
    const quoteId = id(s.make());
    const orderId = id(s.makeOrder(quoteId, "issue"));
    const revision = s.order.revise(b, u, orderId);
    s.order.cancel(b, u, orderId);
    s.cancel(b, u, quoteId);
    const refused = (reason: RegExp) => {
      assert.throws(() => s.order.issue(b, u, revision), reason);
      assert.deepEqual([row(s.orders, revision)[s.orderStatus], row(s.orders, revision).is_latest_revision, row(s.orders, orderId).is_latest_revision], ["draft", 0, 1], "nothing half done");
    };
    refused(/Its quote .* is cancelled. Reopen the quote first/);
    s.reopen(b, u, quoteId);
    s.decline(b, u, quoteId);
    refused(/Its quote .* is declined. Reopen the quote first/);
    s.reopen(b, u, quoteId);
    // Revised meanwhile: the draft came along to the new revision.
    const next = s.revise(b, u, quoteId);
    s.issue(b, u, next);
    s.order.issue(b, u, revision);
    assert.deepEqual([row(s.orders, revision)[s.orderStatus], row(s.orders, revision)[s.link], statusOf(next)], [s.active, next, "accepted"]);
  });

  test(`${name}: a revision for somebody else can't take what was made for the first one`, () => {
    const quoteId = id(s.make());
    const orderId = id(s.makeOrder(quoteId));
    const revision = s.revise(b, u, quoteId);
    const other = s.other();
    s.save(revision, other);
    assert.throws(() => s.issue(b, u, revision), new RegExp(`is for another (customer|supplier), but ${row(s.orders, orderId).order_number} was made from .* Make a new (sales|purchase) quote instead, or delete`));
    assert.deepEqual([row(s.orders, orderId)[s.link], statusOf(quoteId), statusOf(revision)], [quoteId, "accepted", "draft"]);
    s.order.remove(b, u, orderId);
    const note = s.deliver(quoteId);
    assert.throws(() => s.issue(b, u, revision), /or void .* first/);
    sqlite.prepare(`UPDATE ${name === "sales" ? "delivery_notes" : "goods_receipts"} SET document_status = 'void' WHERE id = ?`).run(note);
    s.issue(b, u, revision);
    assert.deepEqual([statusOf(revision), row(s.quotes, revision)[s.party]], ["sent", other]);
    // And back: an order for the other one stops Make current.
    if (name === "sales") {
      order([{}], { customerId: other, salesQuoteId: revision }, "draft");
      assert.throws(() => s.current(b, u, quoteId), /is for another customer, but/);
    } else s.current(b, u, quoteId);
  });

  test(`${name}: an accepted quote that only a delivery holds says so, and can be cancelled or revised`, () => {
    const quoteId = id(s.make());
    s.deliver(quoteId);
    assert.equal(s.state(quoteId).heldByDeliveries, false, "issued: it can be edited");
    s.close(b, u, quoteId);
    assert.deepEqual([s.state(quoteId).reopen, s.state(quoteId).heldByDeliveries, s.state(quoteId).revisable], [null, true, true]);
    assert.throws(() => s.reopen(b, u, quoteId), /was (delivered|received) on this quote. Change it in a new revision, or void it first/);
    s.cancel(b, u, quoteId);
    assert.equal(statusOf(quoteId), "cancelled");
    s.reopen(b, u, quoteId);
    assert.equal(statusOf(quoteId), "sent");
    s.close(b, u, quoteId);
    s.issue(b, u, s.revise(b, u, quoteId));
    // Without a delivery it is reopened, not cancelled; with an order neither.
    const plain = id(s.make());
    s.close(b, u, plain);
    assert.throws(() => s.cancel(b, u, plain), /Reopen it first/);
    const both = id(s.make());
    s.deliver(both);
    s.makeOrder(both);
    assert.equal(s.state(both).heldByDeliveries, false);
    assert.throws(() => s.cancel(b, u, both), /is linked to order/);
  });
}

test("a cancelled pro forma of the first customer stays with the version it was made from; an issued one stops the change", () => {
  const quoteId = quote();
  const proforma = spf.saveSalesProforma(b, u, { customerId, date: today, salesQuoteId: quoteId, lines: [{}].map(line(VAT)) } as never, "issue");
  const revision = sq.createSalesQuoteRevision(b, u, quoteId);
  quote([{}], { customerId: createCustomer(b, u, { name: "Third Customer LLC", isActive: true }) }, "draft", revision);
  assert.throws(() => sq.issueSalesQuote(b, u, revision), /or cancel .* first/);
  spf.cancelSalesProforma(b, u, proforma);
  sq.issueSalesQuote(b, u, revision);
  assert.equal(row("sales_proformas", proforma).sales_quote_id, quoteId);
});

test("a draft that replaced its document at once (older data) is issued or deleted as before", () => {
  const old = () => {
    const quoteId = quote();
    const draft = sq.createSalesQuoteRevision(b, u, quoteId);
    sqlite.prepare("UPDATE sales_quotes SET is_latest_revision = 0, superseded_from_status = 'sent', document_status = 'superseded' WHERE id = ?").run(quoteId);
    sqlite.prepare("UPDATE sales_quotes SET is_latest_revision = 1 WHERE id = ?").run(draft);
    return [quoteId, draft] as const;
  };
  const state = (quoteId: string) => { const { document_status: status, is_latest_revision: latest } = row("sales_quotes", quoteId); return [status, latest]; };
  const [first, issued] = old();
  sq.issueSalesQuote(b, u, issued);
  assert.deepEqual([state(first), state(issued)], [["superseded", 0], ["sent", 1]]);
  const [second, deleted] = old();
  sq.deleteSalesQuote(b, u, deleted);
  assert.deepEqual(state(second), ["sent", 1]);
});

// ---------------------------------------------------------------- the way back

test("Reopen: accepted by mistake, declined, cancelled; not once something is made from it", () => {
  const status = (quoteId: string) => row("sales_quotes", quoteId).document_status;
  const quoteId = quote();
  sq.closeSalesQuote(b, u, quoteId);
  assert.equal(Q(quoteId).state.reopen, "issued");
  sq.reopenSalesQuote(b, u, quoteId);
  sq.declineSalesQuote(b, u, quoteId);
  assert.equal(status(quoteId), "rejected");
  assert.throws(() => quote([{ unitPrice: "9" }], {}, "issue", quoteId), /Reopen it to change/);
  assert.throws(() => order([{}], { salesQuoteId: quoteId }), /is declined/);
  assert.throws(() => sq.declineSalesQuote(b, u, quoteId), /Only an issued sales quote can be declined/);
  sq.reopenSalesQuote(b, u, quoteId);
  assert.equal(status(quoteId), "sent");
  const orderId = order([{}], { salesQuoteId: quoteId }, "draft");
  assert.equal(Q(quoteId).state.reopen, null);
  assert.throws(() => sq.reopenSalesQuote(b, u, quoteId), /linked to order DRAFT-/);
  // The order is cancelled, then the quote too: the order needs its quote back first.
  so.issueSalesOrder(b, u, orderId);
  so.cancelSalesOrder(b, u, orderId);
  assert.equal(status(quoteId), "sent");
  sq.cancelSalesQuote(b, u, quoteId);
  assert.throws(() => so.reopenSalesOrder(b, u, orderId), /Reopen the quote first/);
  sq.reopenSalesQuote(b, u, quoteId);
  so.reopenSalesOrder(b, u, orderId);
  assert.deepEqual([row("sales_orders", orderId).document_status, status(quoteId)], ["active", "accepted"], "the order takes its quote again");
  assert.match(String(sqlite.prepare("SELECT summary FROM activity_logs WHERE entity_id = ? AND summary LIKE 'Reopened%' LIMIT 1").pluck().get(orderId)), /^Reopened sales order SO-/);
});

test("Reopen on cancelled orders and pro formas of both sides: issued again, or the draft it was", () => {
  const p = purchaseOrder();
  po.cancelPurchaseOrder(b, u, p);
  po.reopenPurchaseOrder(b, u, p);
  assert.deepEqual([row("purchase_orders", p).status, row("purchase_orders", p).cancelled_at], ["issued", null]);
  const draftOrder = purchaseOrder([{}], {}, "draft");
  po.cancelPurchaseOrder(b, u, draftOrder);
  po.reopenPurchaseOrder(b, u, draftOrder);
  assert.equal(row("purchase_orders", draftOrder).status, "draft");
  for (const intent of ["issue", "draft"] as const) {
    const sales = spf.saveSalesProforma(b, u, { customerId, date: today, lines: [{}].map(line(VAT)) } as never, intent);
    spf.cancelSalesProforma(b, u, sales);
    assert.equal(spf.getSalesProforma(b, u, sales)!.state.reopen, intent === "issue" ? "issued" : "draft");
    spf.reopenSalesProforma(b, u, sales);
    const purchase = ppf.savePurchaseProforma(b, u, { supplierId, date: today, lines: [{}].map(line(VAT_IN)) } as never, intent);
    ppf.cancelPurchaseProforma(b, u, purchase);
    ppf.reopenPurchaseProforma(b, u, purchase);
    assert.deepEqual([row("sales_proformas", sales).document_status, row("purchase_proformas", purchase).document_status], intent === "issue" ? ["sent", "sent"] : ["draft", "draft"]);
    assert.throws(() => spf.reopenSalesProforma(b, u, sales), /is open already/);
  }
});

test("a quote goods were delivered (received) on can't be deleted, only cancelled, and reopened", () => {
  const quoteId = quote();
  const noteId = saveDeliveryNote(b, u, { customerId, date: today, salesQuoteId: quoteId, updatesStock: false, lines: [{ description: "Work", quantity: "1" }] } as never, "post");
  assert.deepEqual(Q(quoteId).state.delivered.map((note) => note.id), [noteId]);
  sq.cancelSalesQuote(b, u, quoteId);
  assert.throws(() => sq.deleteSalesQuote(b, u, quoteId), /is referred to by delivery note DEL-/);
  assert.equal(row("delivery_notes", noteId).sales_quote_id, quoteId);
  sq.reopenSalesQuote(b, u, quoteId);
  // The note keeps the version it was made from, and holds the whole family.
  const revision = sq.createSalesQuoteRevision(b, u, quoteId);
  sq.issueSalesQuote(b, u, revision);
  assert.equal(row("delivery_notes", noteId).sales_quote_id, quoteId);
  assert.deepEqual(Q(revision).state.delivered.map((note) => note.id), [noteId]);
  sq.cancelSalesQuote(b, u, revision);
  assert.throws(() => sq.deleteSalesQuote(b, u, revision), /is referred to by delivery note DEL-/);
  const purchase = supplierQuote();
  const receiptId = id(saveGoodsReceipt(b, u, { supplierId, date: today, purchaseQuoteId: purchase, updatesStock: false, lines: [{ description: "Work", quantity: "1", unitCost: "1" }] } as never, "post"));
  pq.cancelPurchaseQuote(b, u, purchase);
  assert.throws(() => pq.deletePurchaseQuote(b, u, purchase), /is referred to by goods receipt/);
  assert.equal(row("goods_receipts", receiptId).purchase_quote_id, purchase);
});

test("an accepted quote: its reference, validity and wording stay free, its prices don't", () => {
  const quoteId = quote();
  order([{}], { salesQuoteId: quoteId });
  const save = (extra: object, lines: Line[] = [{}]) => quote(lines, { ...extra }, "draft", quoteId);
  save({ reference: "RFQ-77", expectedDate: "2027-01-31", termsSections: [{ id: "t1", sourceId: null, title: "Notes", body: null }] });
  const after = row("sales_quotes", quoteId);
  assert.deepEqual([after.document_status, after.reference, after.expiry_date, after.total_minor], ["accepted", "RFQ-77", "2027-01-31", 1_050_000]);
  assert.match(String(after.terms_sections), /Notes/);
  assert.throws(() => save({}, [{ unitPrice: "9999" }]), /Reopen it, or make a new revision, to change more/);
  assert.throws(() => save({}, [{}, {}]), /Reopen it, or make a new revision, to change more/);
  assert.throws(() => save({ date: "2026-01-01" }), /Reopen it, or make a new revision, to change more/);
  assert.equal(row("sales_quotes", quoteId).reference, "RFQ-77");
  assert.throws(() => save({ version: "2020-01-01T00:00:00.000Z" }), /changed/, "two people on one quote");
  const purchase = supplierQuote();
  pq.closePurchaseQuote(b, u, purchase);
  pq.savePurchaseQuote(b, u, { supplierId, date: today, reference: "THEIRS-1", lines: [{}].map(line(VAT_IN)) } as never, "draft", purchase);
  assert.deepEqual([row("purchase_quotes", purchase).reference, row("purchase_quotes", purchase).document_status], ["THEIRS-1", "accepted"]);
});

test("Expired is worked out from Valid until: on the badge, in the filter and the sorting, never stored", () => {
  const yesterday = addDaysIso(today, -1);
  assert.deepEqual([quoteStatus("sent", yesterday), quoteStatus("sent", today), quoteStatus("sent", ""), quoteStatus("accepted", yesterday), quoteStatus("draft", yesterday)], ["expired", "sent", "sent", "accepted", "draft"]);
  const lapsed = quote([{}], { date: "2026-01-01", expectedDate: yesterday });
  const valid = quote([{}], { expectedDate: today });
  const ids = (status: string) => listDocuments("sales-quote", b, u, { status }, { all: true }).rows.map((entry) => entry.id);
  assert.deepEqual([ids("expired").includes(lapsed), ids("sent").includes(lapsed), ids("sent").includes(valid), ids("expired").includes(valid)], [true, false, true, false]);
  assert.equal(row("sales_quotes", lapsed).document_status, "sent");
  assert.ok(order([{}], { salesQuoteId: lapsed }), "it can still be ordered");
});

// ---------------------------------------------------------------- goods typed as text

let skus = 0;
const item = () => id(saveInventoryItem(b, u, { trackStock: true, sku: `ONCE-${++skus}`, name: `Item ${skus}`, unitId: sqlite.prepare("SELECT id FROM units_of_measure LIMIT 1").pluck().get(), salesPrice: "20", purchasePrice: "10", salesAccountId: "acct-sales-4000", inventoryAssetAccountId: "acct-inventory-1210", costOfSalesAccountId: "acct-cost-sales-5000", isActive: true } as never));
const deliver = (source: object, change: (lines: { description: string; quantity: string }[]) => unknown[] = (lines) => lines) => {
  const input = newDeliveryNoteInput(b, u, source);
  return saveDeliveryNote(b, u, { ...input, locationId, updatesStock: false, lines: change(input.lines as never) } as never, "post");
};
const offered = (source: object) => newDeliveryNoteInput(b, u, source).lines.map((entry) => entry.quantity);
const receive = (source: object, change: (lines: { description: string; quantity: string }[]) => unknown[] = (lines) => lines) => {
  const input = newGoodsReceiptInput(b, u, source);
  return id(saveGoodsReceipt(b, u, { ...input, locationId, updatesStock: false, lines: change(input.lines as never) } as never, "post"));
};
const withQuantity = (...quantities: string[]) => (lines: { quantity: string }[]) => lines.map((entry, index) => ({ ...entry, quantity: quantities[index] ?? entry.quantity }));

test("a second delivery note offers only what is left of typed lines too; 6 of 5 shows as 6", () => {
  const goods = item();
  const orderId = order([{ itemId: goods, description: "Generator", quantity: "5" }, { description: "Installation hours", quantity: "17.5", unitPrice: "80" }, { description: "Site survey", unitPrice: "500" }]);
  const lines = () => so.getSalesOrder(b, u, orderId)!.lines.map((entry) => [entry.receivedMicros, entry.overMicros, entry.remainingMicros]);
  deliver({ orderId }, (all) => withQuantity("3", "6")(all).slice(0, 2));
  assert.deepEqual(offered({ orderId }), ["2", "11.5", "1"]);
  const step = () => { const { lines: all, fulfilment } = so.getSalesOrder(b, u, orderId)!; return fulfillmentFlowStep(all, { kind: "delivery", surplusMicros: fulfilment.surplusMicros, documents: fulfilment.documents.map((d) => ({ ...d, href: "" })) })!.statusLabel; };
  assert.equal(step(), "Partially delivered");
  // The wording changed on the note: it can't be matched, and is offered in full as before.
  deliver({ orderId }, (all) => [{ ...all[1]!, description: "Extra hours", quantity: "2" }]);
  assert.deepEqual(offered({ orderId }), ["2", "11.5", "1"]);
  deliver({ orderId }, (all) => withQuantity("3", "11.5")(all).slice(0, 2));
  assert.deepEqual(lines(), [[60_000, 10_000, 0], [175_000, 0, 0], [0, 0, 10_000]]);
  assert.equal(step(), "Over-delivered", "the survey nobody ever delivers doesn't hold the order open");
  assert.equal(so.getSalesOrder(b, u, orderId)!.fulfilment.surplusMicros, 10_000);
});

test("goods receipts the same, by the order line they name; an edited order keeps them on their line", () => {
  const goods = item();
  const orderId = purchaseOrder([{ itemId: goods, description: "Cable", quantity: "100", unitPrice: "3" }, { description: "Panel", quantity: "2", unitPrice: "900" }, { description: "Panel door", quantity: "4", unitPrice: "90" }]);
  const left = () => newGoodsReceiptInput(b, u, { orderId }).lines.map((entry) => entry.quantity);
  receive({ orderId }, withQuantity("40", "1", "4"));
  assert.deepEqual(left(), ["60", "1"]);
  // Reworded on the receipt: it still names its line.
  receive({ orderId }, (all) => [{ ...all[1]!, description: "Panel, grey", quantity: "3" }]);
  assert.deepEqual(po.getPurchaseOrder(b, u, orderId)!.lines.map((entry) => [entry.receivedMicros, entry.overMicros, entry.remainingMicros]), [[400_000, 0, 600_000], [40_000, 20_000, 0], [40_000, 0, 0]]);
  // A line added above: what was received stays on the line with the same text.
  po.savePurchaseOrder(b, u, { supplierId, date: today, lines: [{ description: "Freight", unitPrice: "50" }, { itemId: goods, description: "Cable", quantity: "100", unitPrice: "3" }, { description: "Panel", quantity: "2", unitPrice: "900" }, { description: "Panel door", quantity: "4", unitPrice: "90" }].map(line(VAT_IN)) } as never, "issue", orderId);
  assert.deepEqual(po.getPurchaseOrder(b, u, orderId)!.lines.map((entry) => entry.receivedMicros), [0, 400_000, 40_000, 40_000]);
});

test("notes made straight from a quote: the next one offers the rest, void ones and other revisions rightly counted", () => {
  const quoteId = quote([{ description: "Fan coil unit", quantity: "6" }, { description: "Duct", quantity: "10" }]);
  const first = deliver({ quoteId }, withQuantity("2", "10"));
  assert.deepEqual(offered({ quoteId }), ["4"]);
  voidDeliveryNote(b, u, first);
  assert.deepEqual(offered({ quoteId }), ["6", "10"]);
  const purchase = supplierQuote([{ description: "Pump", quantity: "3" }]);
  receive({ quoteId: purchase }, withQuantity("1"));
  assert.deepEqual(newGoodsReceiptInput(b, u, { quoteId: purchase }).lines.map((entry) => entry.quantity), ["2"]);
});

test("an item's page: an invoice of an order counts what was delivered on the order", () => {
  const goods = item();
  const orderId = order([{ itemId: goods, description: "Door", quantity: "20", unitPrice: "10" }]);
  deliver({ orderId }, withQuantity("8"));
  const invoiceId = id(so.createInvoiceFromSalesOrder(b, u, orderId, { mode: "remaining" }));
  si.postInvoice(b, u, invoiceId);
  const page = getInventoryItem(b, u, goods)!;
  assert.deepEqual([page.toDeliverMicros, page.sales.map((entry) => [entry.required_micros, entry.delivered_micros])], [120_000, [[200_000, 80_000]]]);
  assert.deepEqual(offered({ invoiceId }), ["12"]);
});

// ---------------------------------------------------------------- one word for the payment state

test("credit from another invoice pays, a note on the invoice itself doesn't: badge, list, filter and tables agree", () => {
  const due = addDaysIso(today, 30);
  const statusOf = (invoiceId: string) => {
    const { paymentStatus } = si.getInvoice(b, u, invoiceId)!;
    const [listed] = si.listInvoicesPaginated(b, u, { q: String(row("sales_invoices", invoiceId).invoice_number) }).rows;
    assert.equal(listed!.paymentStatus, paymentStatus, "list");
    for (const status of ["unpaid", "partially_paid", "paid", "overdue"]) {
      const found = si.listInvoicesPaginated(b, u, { status: `payment:${status}`, pageSize: 200 }).rows.some((entry) => entry.id === invoiceId);
      assert.equal(found, status === paymentStatus, `filter ${status}`);
    }
    return paymentStatus;
  };
  const creditNote = (invoiceId: string, price: string) => id(cn.saveCreditNote(b, u, { customerId, einvoiceReasonCode: "DL8.61.1.D", sourceInvoiceId: invoiceId, date: today, reason: "Returned", currencyCode: "AED", lines: [{ ...line(VAT)({ unitPrice: price }), salesAccountId: INCOME }] } as never, "post"));
  const orderId = order([{ unitPrice: "2000" }]);
  const target = invoice("1000", { dueDate: due, salesOrderId: orderId });
  assert.equal(statusOf(target), "unpaid");
  // Its own note: still unpaid, named beside the balance.
  creditNote(target, "100");
  const record = si.getInvoice(b, u, target)!;
  assert.deepEqual([statusOf(target), record.balanceMinor, record.lessNotes!.totalMinor, record.lessNotes!.numbers.length], ["unpaid", 94_500, 10_500, 1]);
  // Credited in full it keeps "Paid" (owner, 14 December), and says elsewhere that it is cancelled.
  const other = invoice("500", { dueDate: due });
  createReceipt(b, u, { customerId, date: today, bankAccountId: BANK, amount: "525.00", allocations: [{ invoiceId: other, amount: "525.00" }] } as never);
  const note = creditNote(other, "500");
  assert.deepEqual([statusOf(other), si.getInvoice(b, u, other)!.lessNotes], ["paid", null]);
  // The menu of its row then offers no Edit, Email or credit note, as its page; one credited in part keeps them.
  const cancelled = () => { const rows = si.listInvoicesPaginated(b, u, { pageSize: 200 }).rows; return [target, other].map((entry) => rows.find((row) => row.id === entry)!.cancelledWithNote); };
  assert.deepEqual(cancelled(), [false, true]);
  // Its money is credit now: used on the first invoice it pays, part by part.
  applyPartyCredit(b, u, "customer", { sourceKind: "note", sourceId: note, documentId: target, amount: "325.00" });
  assert.deepEqual([statusOf(target), si.getInvoice(b, u, target)!.balanceMinor, si.getInvoice(b, u, target)!.lessNotes!.totalMinor], ["partially_paid", 62_000, 10_500]);
  const [related] = so.getSalesOrder(b, u, orderId)!.relatedInvoices;
  assert.deepEqual([related!.payment_status, related!.paid_minor, related!.credited_minor], ["partially_paid", 32_500, 10_500], "the order's table");
  // Overdue goes before partly paid, everywhere.
  sqlite.prepare("UPDATE sales_invoices SET due_date = ? WHERE id = ?").run(addDaysIso(today, -1), target);
  assert.equal(statusOf(target), "overdue");
});

test("bills the same: a debit note on the bill leaves it Unpaid, another bill's note pays", () => {
  const due = addDaysIso(today, 30);
  const statusOf = (billId: string) => {
    const { paymentStatus, invoice: { internalNumber } } = pi.getPurchaseInvoice(b, u, billId)!;
    assert.equal(pi.listPurchaseInvoicesPaginated(b, u, { q: internalNumber }).rows[0]!.paymentStatus, paymentStatus, "list");
    for (const status of ["unpaid", "partially_paid", "paid", "overdue"]) {
      assert.equal(pi.listPurchaseInvoicesPaginated(b, u, { status: `payment:${status}`, pageSize: 200 }).rows.some((entry) => entry.id === billId), status === paymentStatus, `filter ${status}`);
    }
    return paymentStatus;
  };
  const debitNote = (billId: string, price: string) => id(dn.saveDebitNote(b, u, { supplierId, purchaseInvoiceId: billId, date: today, currencyCode: "AED", lines: [{ ...line(VAT_IN)({ unitPrice: price }), expenseAccountId: EXPENSE }] } as never, "post"));
  const target = bill("800", { dueDate: due });
  debitNote(target, "160");
  const record = pi.getPurchaseInvoice(b, u, target)!;
  assert.deepEqual([statusOf(target), record.balanceMinor, record.lessNotes!.totalMinor], ["unpaid", 67_200, 16_800]);
  const other = bill("100", { dueDate: due });
  createSupplierPayment(b, u, { supplierId, date: today, bankAccountId: BANK, amount: "105.00", allocations: [{ invoiceId: other, amount: "105.00" }] } as never);
  applyPartyCredit(b, u, "supplier", { sourceKind: "note", sourceId: debitNote(other, "100"), documentId: target, amount: "105.00" });
  assert.deepEqual([statusOf(target), statusOf(other)], ["partially_paid", "paid"]);
  const rows = pi.listPurchaseInvoicesPaginated(b, u, { pageSize: 200 }).rows;
  assert.deepEqual([target, other].map((entry) => rows.find((row) => row.id === entry)!.cancelledWithNote), [false, true]);
});

test("'Total invoiced' counts posted invoices; a list of drafts or void ones counts those", () => {
  const customer = createCustomer(b, u, { name: "Totals LLC", isActive: true });
  invoice("100", { customerId: customer });
  invoice("200", { customerId: customer }, "draft");
  si.voidInvoice(b, u, invoice("400", { customerId: customer }));
  const sum = (status = "") => { const { summary } = si.listInvoicesPaginated(b, u, { customerId: customer, status }); return [summary.currencyTotals[0]?.totalMinor, summary.unposted]; };
  assert.deepEqual([sum(), sum("document:draft"), sum("document:void"), sum("document:posted"), sum("payment:open")], [[10_500, false], [21_000, true], [42_000, true], [10_500, false], [10_500, false]]);
});

test("nothing here touches the books: revising, reopening, declining and looking", () => {
  const quoteId = quote();
  si.postInvoice(b, u, createInvoiceFromSalesQuote(b, u, quoteId, { mode: "percentage", value: "40" }));
  const before = books();
  const other = quote();
  sq.issueSalesQuote(b, u, sq.createSalesQuoteRevision(b, u, other));
  const orderId = order([{}], { salesQuoteId: quoteId });
  so.cancelSalesOrder(b, u, orderId);
  so.reopenSalesOrder(b, u, orderId);
  Q(quoteId);
  so.getSalesOrder(b, u, orderId);
  listDocuments("sales-quote", b, u, {});
  assert.deepEqual(books(), before);
});
