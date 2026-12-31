import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";

// What a part invoice says ("30% of 5 at AED 2,750.00"), on the form, the paper and in Sales by item; what was
// invoiced before as a line of its own; and that the parts of an order come to the order, to the fils, with VAT
// on top or in the price, discounts of both kinds and other currencies. Sales and purchases alike.
Object.assign(process.env, { ERP_DATA_DIR: mkdtempSync(path.join(tmpdir(), "modern-erp-parts-")), BETTER_AUTH_SECRET: "e2e-secret-parts", NODE_ENV: "test" });

const { seedDemoData } = await import("../../src/core/db/seed");
const { getBusinessDb } = await import("../../src/core/db/business");
const { getBusinessTodayIso } = await import("../../src/core/format");
const { addDaysIso } = await import("../../src/core/dates");
const { createCustomer } = await import("../../src/modules/customers/customer-service");
const { createSupplier } = await import("../../src/modules/suppliers/supplier-service");
const { saveCurrency, saveExchangeRate } = await import("../../src/modules/currency/exchange-rate");
const so = await import("../../src/modules/sales-orders/sales-order-service");
const po = await import("../../src/modules/purchase-orders/purchase-order-service");
const si = await import("../../src/modules/sales-invoices/invoice-service");
const pi = await import("../../src/modules/purchase-invoices/purchase-invoice-service");
const { salesInvoicePart, salesInvoiceStart } = await import("../../src/modules/sales-invoices/invoice-start");
const { purchaseInvoicePart, purchaseInvoiceStart } = await import("../../src/modules/purchase-invoices/bill-start");
const { deliveryNoteInvoiceInput } = await import("../../src/modules/sales-invoices/invoice-from-delivery-note");
const { saveDeliveryNote } = await import("../../src/modules/inventory/delivery-note-service");
const { newDeliveryNoteInput } = await import("../../src/modules/inventory/stock-document-form-data");
const { saveInventoryItem } = await import("../../src/modules/inventory/inventory-item-service");
const { getSalesByItem } = await import("../../src/modules/reports/trade-report-service");
const { getDocumentViewData } = await import("../../src/modules/document-templates/document-data-extractor");
const { fieldStates, applyFieldChoices } = await import("../../src/modules/document-templates/print-fields");
const { createReceipt } = await import("../../src/modules/receipts/receipt-service");
const { cancelInvoiceWithCreditNote } = await import("../../src/modules/sales-credit-notes/credit-note-service");
const { printedPage } = await import("../../src/modules/document-templates/layout/parts");
const { renderLayoutDocument } = await import("../../src/modules/document-templates/layout/layout-html");

const seeded = await seedDemoData();
const b = seeded.business.id;
const u = seeded.admin.id;
const { sqlite } = getBusinessDb(b, u);
const today = getBusinessTodayIso();
const VAT = "tax-uae-vat-5";
const NO_VAT = "tax-no-vat";
const SALES = sqlite.prepare("SELECT id FROM accounts WHERE type = 'income' LIMIT 1").pluck().get() as string;
const BANK = sqlite.prepare("SELECT ledger_account_id FROM bank_accounts WHERE is_cash_account = 0 LIMIT 1").pluck().get() as string;
const id = (value: unknown) => (typeof value === "string" ? value : (value as { id: string }).id);
const customerId = createCustomer(b, u, { name: "Parts Customer LLC", isActive: true });
const supplierId = id(createSupplier(b, u, { name: "Parts Supplier LLC" } as never));
for (const [code, minorUnit, rate] of [["USD", 2, "3.6725"], ["KWD", 3, "11.95"], ["JPY", 0, "0.0245"]] as const) {
  saveCurrency(b, u, { code, name: code, symbol: code, minorUnit, isActive: true });
  saveExchangeRate(b, u, { currencyCode: code, rateDate: today, rateToBase: rate, source: "Manual", sourceReference: "test" });
}

type Line = { description?: string; quantity?: string; unitPrice?: string; discountType?: string; discountValue?: string; taxCodeId?: string; itemId?: string };
const line = (l: Line) => ({ itemId: "", description: "Generator 5 kVA", quantity: "5", unitPrice: "2750", discountType: "none", discountValue: "0", projectId: "", taxCodeId: VAT, ...l });
const order = (lines: Line[], extra: object = {}) => id(so.saveSalesOrder(b, u, { customerId, date: today, currencyCode: "AED", reference: "LPO-7781", lines: lines.map(line), ...extra } as never, "issue"));
const purchaseOrder = (lines: Line[], extra: object = {}) => id(po.savePurchaseOrder(b, u, { supplierId, date: today, currencyCode: "AED", lines: lines.map(line), ...extra } as never, "issue"));
type Choice = { mode: "remaining" | "percentage" | "amount"; value: string; amountIncludesVat: boolean };
const rest: Choice = { mode: "remaining", value: "", amountIncludesVat: false };
const percent = (value: string): Choice => ({ mode: "percentage", value, amountIncludesVat: false });
const amount = (value: string, amountIncludesVat = false): Choice => ({ mode: "amount", value, amountIncludesVat });

/** As the form does it: opened from the order, a part chosen on top, posted. */
function invoicePart(orderId: string, choice: Choice, intent: "draft" | "post" = "post") {
  const start = salesInvoiceStart(b, u, { orderId })!;
  const { lines, documentDiscountType, documentDiscountValue } = salesInvoicePart(b, u, { orderId }, choice);
  return id(si.createInvoice(b, u, { ...start.initial, lines, documentDiscountType, documentDiscountValue } as never, intent));
}
let bills = 0;
function billPart(orderId: string, choice: Choice) {
  const start = purchaseInvoiceStart(b, u, { orderId })!;
  const { lines, documentDiscountType, documentDiscountValue } = purchaseInvoicePart(b, u, { orderId }, choice);
  return id(pi.savePurchaseInvoice(b, u, { ...start.initial, supplierInvoiceNumber: `PART-${++bills}`, lines, documentDiscountType, documentDiscountValue } as never, "post"));
}
const paper = (type: string, documentId: string) => getDocumentViewData(b, u, seeded.business.name, "AED", type, documentId);
const plain = (text: string | undefined) => (text ?? "").replace(/\u00a0/g, " ");
const printed = (type: string, documentId: string) => paper(type, documentId).data.lines.map((l) => [l.description, l.quantity, plain(l.unitPrice), plain(l.amount), plain(l.note)]);
const header = (table: string, documentId: string) => sqlite.prepare(`SELECT subtotal_minor AS net, total_minor AS total FROM ${table} WHERE id = ?`).get(documentId) as { net: number; total: number };

test("each line of a part says which part it is, at the agreed price; the last part too", () => {
  const orderId = order([{}, { description: "Installation", quantity: "17.5", unitPrice: "68" }, { description: "Site survey", quantity: "1", unitPrice: "1600" }, { description: "Handbook", quantity: "2", unitPrice: "0" }]);
  const first = invoicePart(orderId, percent("30"));
  assert.deepEqual(printed("sales-invoice", first), [
    ["Generator 5 kVA", "1", "AED 4,125.00", "AED 4,331.25", "30% of 5 at AED 2,750.00"],
    ["Installation", "1", "AED 357.00", "AED 374.85", "30% of 17.5 at AED 68.00"],
    ["Site survey", "1", "AED 480.00", "AED 504.00", "30% of AED 1,600.00"],
    ["Handbook", "2", "AED 0.00", "AED 0.00", ""],
  ]);
  const last = invoicePart(orderId, rest);
  assert.deepEqual(printed("sales-invoice", last).map(([, , , , part]) => part), ["70% of 5 at AED 2,750.00", "70% of 17.5 at AED 68.00", "70% of AED 1,600.00", ""]);
  assert.equal(header("sales_invoices", first).total + header("sales_invoices", last).total, header("sales_orders", orderId).total);
  // The whole order at once is no part of it.
  assert.deepEqual(printed("sales-invoice", invoicePart(order([{}]), rest)), [["Generator 5 kVA", "5", "AED 2,750.00", "AED 14,437.50", ""]]);
});

test("whole pieces stay pieces and still say their part; by an amount the percentage has two decimals at most", () => {
  const orderId = order([{ quantity: "10", unitPrice: "100" }]);
  assert.deepEqual(printed("sales-invoice", invoicePart(orderId, percent("40"))), [["Generator 5 kVA", "4", "AED 100.00", "AED 420.00", "40% of 10 at AED 100.00"]]);
  assert.deepEqual(printed("sales-invoice", invoicePart(orderId, amount("123.45"))), [["Generator 5 kVA", "1", "AED 123.45", "AED 129.62", "12.35% of 10 at AED 100.00"]]);
  // Not in parts before: what is left is simply that many.
  const other = order([{ quantity: "10", unitPrice: "100" }]);
  si.createInvoice(b, u, { customerId, invoiceDate: today, dueDate: today, currencyCode: "AED", salesOrderId: other, lines: [{ ...line({ quantity: "4", unitPrice: "100" }), salesAccountId: SALES }] } as never, "post");
  assert.deepEqual(printed("sales-invoice", invoicePart(other, rest)), [["Generator 5 kVA", "6", "AED 100.00", "AED 630.00", ""]]);
});

test("the part is kept when a draft is posted, edited, copied or corrected, and follows a price changed by hand", () => {
  const orderId = order([{ discountType: "percentage", discountValue: "4" }]);
  const invoiceId = invoicePart(orderId, percent("30"), "draft");
  const part = (documentId: string) => plain(paper("sales-invoice", documentId).data.lines[0].note);
  assert.equal(part(invoiceId), "30% of 5 at AED 2,750.00", "the discount is on top");
  assert.equal(header("sales_invoices", invoiceId).net, 396_000);
  si.postInvoice(b, u, invoiceId);
  assert.equal(part(invoiceId), "30% of 5 at AED 2,750.00");
  assert.equal(part(si.duplicateInvoice(b, u, invoiceId)), "30% of 5 at AED 2,750.00");
  const start = salesInvoiceStart(b, u, { orderId })!;
  const lines = salesInvoicePart(b, u, { orderId }, percent("30")).lines.map((entry) => ({ ...entry, unitPrice: "5500" }));
  assert.equal(part(id(si.createInvoice(b, u, { ...start.initial, lines } as never, "draft"))), "40% of 5 at AED 2,750.00");
});

test("purchases say it the same way", () => {
  const orderId = purchaseOrder([{}]);
  assert.deepEqual(printed("purchase-invoice", billPart(orderId, percent("30"))), [["Generator 5 kVA", "1", "AED 4,125.00", "AED 4,331.25", "30% of 5 at AED 2,750.00"]]);
  billPart(orderId, rest);
  assert.equal(po.getPurchaseOrder(b, u, orderId)!.order.status, "closed");
});

test("parts of an order come to the order to the fils: VAT on top or inside, discounts, several rates, other currencies", () => {
  const lines: Line[] = [
    { description: "A", quantity: "3", unitPrice: "1200", discountType: "percentage", discountValue: "5" },
    { description: "B", quantity: "12.5", unitPrice: "90.07" },
    { description: "C", quantity: "7.35", unitPrice: "35.55", discountType: "fixed", discountValue: "11.11" },
    { description: "D", quantity: "1", unitPrice: "333.33", taxCodeId: NO_VAT },
  ];
  const inCurrency = (code: string) => lines.map((l) => (code === "JPY" ? { ...l, unitPrice: String(Math.round(Number(l.unitPrice))), discountValue: l.discountType === "fixed" ? "11" : l.discountValue } : l));
  const choices: Choice[][] = [
    [percent("30"), amount("1000"), rest],
    [percent("33.33"), percent("33.33"), rest],
    [amount("777.77", true), percent("12.5"), amount("0.01"), rest],
    [percent("50"), percent("50")],
  ];
  for (const amountsIncludeTax of [false, true]) for (const discount of [{}, { documentDiscountType: "percentage", documentDiscountValue: "7.5" }, { documentDiscountType: "fixed", documentDiscountValue: "150" }]) for (const code of ["AED", "USD", "KWD", "JPY"]) {
    for (const parts of choices) {
      const label = JSON.stringify({ amountsIncludeTax, discount, code, parts: parts.map((p) => p.value || "rest") });
      const whole = code === "JPY" ? parts.map((p) => (p.mode === "amount" ? { ...p, value: String(Math.max(1, Math.round(Number(p.value)))) } : p)) : parts;
      const orderId = order(inCurrency(code), { amountsIncludeTax, currencyCode: code, ...discount });
      const made = whole.map((choice) => invoicePart(orderId, choice));
      const agreed = header("sales_orders", orderId);
      const sums = made.map((invoiceId) => header("sales_invoices", invoiceId)).reduce((sum, one) => ({ net: sum.net + one.net, total: sum.total + one.total }), { net: 0, total: 0 });
      assert.equal(amountsIncludeTax ? sums.total : sums.net, amountsIncludeTax ? agreed.total : agreed.net, label);
      assert.ok(Math.abs(sums.total - agreed.total) <= made.length, `${label}: VAT is rounded on each invoice`);
      assert.equal(so.getSalesOrder(b, u, orderId)!.order.documentStatus, "completed", label);
      for (const invoiceId of made) {
        const { data } = paper("sales-invoice", invoiceId);
        for (const row of data.lines) assert.ok(row.note?.includes(" of ") || row.quantity !== "1" || row.description === "D", `${label}: ${JSON.stringify(row)}`);
      }
    }
  }
});

test("goods after an advance keep their price, and what was invoiced before is a line of its own", () => {
  const item = id(saveInventoryItem(b, u, { trackStock: true, sku: "GEN-5", name: "Generator 5 kVA", unitId: sqlite.prepare("SELECT id FROM units_of_measure LIMIT 1").pluck().get(), salesPrice: "2750", purchasePrice: "2000", salesAccountId: "acct-sales-4000", inventoryAssetAccountId: "acct-inventory-1210", costOfSalesAccountId: "acct-cost-sales-5000", isActive: true } as never));
  const orderId = order([{ itemId: item, discountType: "percentage", discountValue: "4" }]);
  const advance = invoicePart(orderId, percent("30"));
  const deliver = (quantity: string) => {
    const input = newDeliveryNoteInput(b, u, { orderId });
    const noteId = id(saveDeliveryNote(b, u, { ...input, updatesStock: false, lines: input.lines.map((l) => ({ ...l, quantity })) } as never, "post"));
    const { initial, lines } = deliveryNoteInvoiceInput(b, u, noteId, { rateBasisPoints: 500 });
    return id(si.createInvoice(b, u, { invoiceDate: today, dueDate: today, ...initial, lines: lines.map((l) => ({ ...l, salesAccountId: SALES })) } as never, "post"));
  };
  const first = deliver("1");
  assert.deepEqual(printed("sales-invoice", first), [["Generator 5 kVA", "1", "AED 2,750.00", "AED 2,772.00", ""]]);
  const second = deliver("4");
  assert.deepEqual(printed("sales-invoice", second), [
    ["Generator 5 kVA", "4", "AED 2,750.00", "AED 11,088.00", ""],
    ["Less: already invoiced", "", "", "-AED 4,158.00", ""],
  ]);
  assert.equal(plain(paper("sales-invoice", second).data.lines[0].discount), "AED 440.00", "only the order's own discount");
  assert.equal([advance, first, second].reduce((sum, invoiceId) => sum + header("sales_invoices", invoiceId).total, 0), header("sales_orders", orderId).total);
  // The five were sold once.
  const row = getSalesByItem(b, u, {} as never).items.find((entry) => entry.id === item)!;
  assert.deepEqual([row.quantityMicros, row.netMinor], [50_000, 1_320_000]);
  // More than the discount can't have been invoiced before.
  const input = { customerId, invoiceDate: today, dueDate: today, currencyCode: "AED", lines: [{ ...line({ discountType: "fixed", discountValue: "10" }), salesAccountId: SALES, alreadyInvoiced: "5000" }, { ...line({}), salesAccountId: SALES, alreadyInvoiced: "5000", partQuantity: "x" }] };
  const odd = id(si.createInvoice(b, u, input as never, "draft"));
  assert.deepEqual(sqlite.prepare("SELECT already_invoiced_minor, part_quantity_micros FROM sales_invoice_lines WHERE invoice_id = ? ORDER BY position").raw().all(odd), [[1000, null], [0, null]]);
});

test("a delivery note made from a part invoice offers the pieces that were agreed, not the one unit", () => {
  const orderId = order([{ description: "Pump" }]);
  const invoiceId = invoicePart(orderId, percent("30"));
  assert.deepEqual(newDeliveryNoteInput(b, u, { invoiceId }).lines.map((l) => l.quantity), ["5"]);
});

test("a tax invoice in dollars shows the same in AED, the line for what was invoiced before too", () => {
  const orderId = order([{ description: "Chiller", quantity: "2", unitPrice: "1000" }], { currencyCode: "USD" });
  invoicePart(orderId, percent("25"));
  const noteId = id(saveDeliveryNote(b, u, { ...newDeliveryNoteInput(b, u, { orderId }), updatesStock: false } as never, "post"));
  const { initial, lines } = deliveryNoteInvoiceInput(b, u, noteId, { rateBasisPoints: 500 });
  const invoiceId = id(si.createInvoice(b, u, { invoiceDate: today, dueDate: today, ...initial, lines: lines.map((l) => ({ ...l, salesAccountId: SALES })) } as never, "post"));
  const { data } = paper("sales-invoice", invoiceId);
  assert.deepEqual(data.lines.map((l) => [plain(l.amount), plain(l.baseAmount)]), [["USD 2,100.00", "AED 7,712.25"], ["-USD 525.00", "-AED 1,928.06"]]);
});

test("Received and Balance due stand on the paper whenever something is paid, with a tick to leave them out", () => {
  const invoiceId = id(si.createInvoice(b, u, { customerId, invoiceDate: addDaysIso(today, -20), dueDate: today, currencyCode: "AED", lines: [{ ...line({ quantity: "1", unitPrice: "1000" }), salesAccountId: SALES }] } as never, "post"));
  const totals = () => (paper("sales-invoice", invoiceId).data.extraTotals ?? []).map((row) => [row.label, plain(row.value)]);
  assert.deepEqual(totals(), []);
  createReceipt(b, u, { customerId, date: today, bankAccountId: BANK, amount: "400", reference: "", allocations: [{ invoiceId, amount: "400" }] } as never);
  assert.deepEqual(totals(), [["Received", "AED 400.00"], ["Balance due", "AED 650.00"]], "received long after the invoice's date");
  const view = paper("sales-invoice", invoiceId);
  const html = (choices: Record<string, boolean>) => {
    const settings = applyFieldChoices(view.settings, choices);
    return renderLayoutDocument(printedPage(settings)!, { settings, data: view.data, variant: view.variant } as never);
  };
  assert.equal(fieldStates(view.settings, "sales-invoice")["totals.paid"].on, true);
  assert.match(html({}), /Balance due/);
  assert.doesNotMatch(html({ "totals.paid": false }), /Balance due|Received/);
  // Cancelled with a credit note: what is left is nothing.
  const cancelled = id(si.createInvoice(b, u, { customerId, invoiceDate: today, dueDate: today, currencyCode: "AED", lines: [{ ...line({ quantity: "1", unitPrice: "1000" }), salesAccountId: SALES }] } as never, "post"));
  cancelInvoiceWithCreditNote(b, u, cancelled);
  assert.deepEqual((paper("sales-invoice", cancelled).data.extraTotals ?? []).map((row) => [row.label, plain(row.value)]), [["Credited", "AED 1,050.00"], ["Balance due", "AED 0.00"]]);
});

test("the customer's PO number prints, our order number only when it is ticked", () => {
  const invoiceId = invoicePart(order([{}]), rest);
  const view = paper("sales-invoice", invoiceId);
  const orderNumber = si.getInvoice(b, u, invoiceId)!.linkedOrder!.order_number;
  const html = (choices: Record<string, boolean>) => {
    const settings = applyFieldChoices(view.settings, choices);
    return renderLayoutDocument(printedPage(settings)!, { settings, data: view.data, variant: view.variant } as never);
  };
  assert.ok(html({}).includes("LPO-7781") && !html({}).includes(orderNumber));
  assert.ok(html({ "details.own-numbers": true }).includes(orderNumber));
  assert.ok(!html({ "details.references": false }).includes("LPO-7781"));
});

test("bank details are on for invoices and pro formas in the built-in design, and only from the chosen account", () => {
  sqlite.prepare("UPDATE bank_accounts SET iban = NULL").run();
  const invoiceId = invoicePart(order([{}]), rest);
  const on = (type: string, documentId: string) => fieldStates(paper(type, documentId).settings, type)["body.bank"].on;
  assert.equal(on("sales-invoice", invoiceId), true);
  assert.equal(on("sales-order", order([{}])), false);
  assert.equal(paper("sales-invoice", invoiceId).data.bank, undefined, "no IBAN: nothing prints");
  const [chosen, other] = sqlite.prepare("SELECT id FROM bank_accounts WHERE is_cash_account = 0 LIMIT 2").pluck().all() as string[];
  sqlite.prepare("UPDATE sales_invoices SET payment_bank_account_id = ? WHERE id = ?").run(chosen, invoiceId);
  if (other) sqlite.prepare("UPDATE bank_accounts SET iban = 'AE070331234567890123456' WHERE id = ?").run(other);
  assert.equal(paper("sales-invoice", invoiceId).data.bank, undefined, "another account's IBAN is not taken instead");
  sqlite.prepare("UPDATE bank_accounts SET iban = 'AE070331234567890123456' WHERE id = ?").run(chosen);
  assert.ok(paper("sales-invoice", invoiceId).data.bank?.iban);
});

const sq = await import("../../src/modules/sales-quotes/quote-service");
const spf = await import("../../src/modules/sales-proformas/proforma-service");
const ppf = await import("../../src/modules/purchase-proformas/proforma-service");
const { outstandingByItem, PURCHASE_FULFILMENT, SALES_FULFILMENT } = await import("../../src/modules/documents/engine/order-fulfilment");
const { openStock } = await import("../../src/modules/inventory/stock-settling");
const { newGoodsReceiptInput } = await import("../../src/modules/inventory/stock-document-form-data");
const { saveGoodsReceipt } = await import("../../src/modules/inventory/goods-receipt-service");

const valve = (name: string) => id(saveInventoryItem(b, u, { trackStock: true, itemType: "G", name, sku: name, description: "", unitId: "", isActive: true, salesPrice: "100", purchasePrice: "80" } as never));
const invoicedFrom = (ids: { quoteId?: string; proformaId?: string }, choice: Choice) => {
  const start = salesInvoiceStart(b, u, ids)!;
  const { lines, documentDiscountType, documentDiscountValue } = salesInvoicePart(b, u, ids, choice);
  return si.createInvoice(b, u, { ...start.initial, lines, documentDiscountType, documentDiscountValue } as never, "post");
};
const sold = (itemId: string) => getSalesByItem(b, u, { dateFrom: today, dateTo: today }).items.find((row) => row.id === itemId)?.quantityMicros;
const toDeliver = (itemId: string) => outstandingByItem(sqlite, SALES_FULFILMENT, itemId).get(itemId) ?? 0;
const deliver = (invoiceId: string, quantity?: string) => {
  const input = newDeliveryNoteInput(b, u, { invoiceId });
  return id(saveDeliveryNote(b, u, { ...input, updatesStock: false, lines: input.lines.map((entry) => ({ ...entry, quantity: quantity ?? entry.quantity })) } as never, "post"));
};
const offered = (invoiceId: string) => newDeliveryNoteInput(b, u, { invoiceId }).lines.filter((entry) => entry.itemId).map((entry) => entry.quantity);

for (const kind of ["quote", "pro forma"] as const) {
  test(`parts of a ${kind} without an order are about the same pieces: delivered once, sold once`, () => {
    const itemId = valve(`Valve ${kind}`);
    const document = { customerId, date: today, currencyCode: "AED", lines: [line({ itemId, description: "Valve", unitPrice: "100" })] } as never;
    const ids = kind === "quote" ? { quoteId: id(sq.saveSalesQuote(b, u, document, "issue")) } : { proformaId: id(spf.saveSalesProforma(b, u, document, "issue")) };
    const first = invoicedFrom(ids, percent("30"));
    assert.deepEqual([toDeliver(itemId), sold(itemId)], [50_000, 15_000]);
    const second = invoicedFrom(ids, rest);
    assert.deepEqual([toDeliver(itemId), sold(itemId), offered(first), offered(second)], [50_000, 50_000, ["5"], ["5"]]);
    deliver(first, "2");
    assert.deepEqual([toDeliver(itemId), offered(first), offered(second)], [30_000, ["3"], ["3"]]);
    deliver(second);
    assert.deepEqual([toDeliver(itemId), offered(first), offered(second)], [0, [], []], "nothing is offered twice");
    // Five more on purpose are five more.
    const more = si.createInvoice(b, u, { ...salesInvoiceStart(b, u, ids)!.initial, lines: [{ ...line({ itemId, description: "Valve", unitPrice: "100" }), salesAccountId: SALES }] } as never, "post");
    assert.deepEqual([toDeliver(itemId), offered(more), sold(itemId)], [50_000, ["5"], 100_000]);
  });
}

test("goods that went out on the quote itself, a void part, and two lines of one item at two prices", () => {
  const itemId = valve("Valve mixed");
  const quoteId = id(sq.saveSalesQuote(b, u, { customerId, date: today, currencyCode: "AED", lines: [line({ itemId, description: "Valve", quantity: "10", unitPrice: "100" }), line({ itemId, description: "Valve", quantity: "5", unitPrice: "77.77" })] } as never, "issue"));
  // 30% is 3 whole pieces of the first line and a part of the second.
  const first = invoicedFrom({ quoteId }, percent("30"));
  const second = invoicedFrom({ quoteId }, rest);
  assert.deepEqual([toDeliver(itemId), sold(itemId)], [150_000, 150_000]);
  saveDeliveryNote(b, u, { ...newDeliveryNoteInput(b, u, { quoteId }), updatesStock: false } as never, "post");
  assert.deepEqual([toDeliver(itemId), offered(first), offered(second)], [0, [], []]);
  const other = valve("Valve void");
  const again = id(sq.saveSalesQuote(b, u, { customerId, date: today, currencyCode: "AED", lines: [line({ itemId: other, description: "Valve", unitPrice: "100" })] } as never, "issue"));
  si.voidInvoice(b, u, invoicedFrom({ quoteId: again }, percent("30")), { reason: "Test" });
  assert.deepEqual([toDeliver(other), sold(other) ?? 0], [0, 0]);
  invoicedFrom({ quoteId: again }, rest);
  assert.deepEqual([toDeliver(other), sold(other)], [50_000, 50_000]);
});

test("a supplier's pro forma billed in parts: the goods come once", () => {
  const itemId = valve("Valve bought");
  const proformaId = id(ppf.savePurchaseProforma(b, u, { supplierId, date: today, currencyCode: "AED", lines: [line({ itemId, description: "Valve", unitPrice: "80", taxCodeId: "tax-uae-vat-5-purchases" })] } as never, "issue"));
  const billOf = (choice: Choice) => {
    const start = purchaseInvoiceStart(b, u, { proformaId })!;
    const { lines } = purchaseInvoicePart(b, u, { proformaId }, choice);
    return id(pi.savePurchaseInvoice(b, u, { ...start.initial, supplierInvoiceNumber: `PF-${++bills}`, lines } as never, "post"));
  };
  const [first, second] = [billOf(percent("30")), billOf(rest)];
  const toReceive = () => outstandingByItem(sqlite, PURCHASE_FULFILMENT, itemId).get(itemId) ?? 0;
  const open = () => openStock(sqlite, itemId, { name: "Valve bought", unit: "pcs" });
  assert.equal(toReceive(), 50_000);
  assert.match(open()!, /^5 pcs of Valve bought on purchase invoice PF-\d+ are still to receive\./);
  saveGoodsReceipt(b, u, { ...newGoodsReceiptInput(b, u, { invoiceId: first }) } as never, "post");
  assert.deepEqual([toReceive(), open()], [0, null]);
  assert.deepEqual(newGoodsReceiptInput(b, u, { invoiceId: second }).lines.filter((entry) => entry.itemId).length, 0);
});
