import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";

Object.assign(process.env, {
  ERP_DATA_DIR: mkdtempSync(path.join(tmpdir(), "modern-erp-partial-orders-")),
  BETTER_AUTH_SECRET: "e2e-secret-partial-orders",
  NODE_ENV: "test",
});

const { seedDemoData } = await import("../../src/core/db/seed");
const { getBusinessDb } = await import("../../src/core/db/business");
const { createCustomer } = await import("../../src/modules/customers/customer-service");
const quotes = await import("../../src/modules/sales-quotes/quote-service");
const orders = await import("../../src/modules/sales-orders/sales-order-service");
const { salesInvoicePart, salesInvoiceStart } = await import("../../src/modules/sales-invoices/invoice-start");
const invoices = await import("../../src/modules/sales-invoices/invoice-service");
const reissue = await import("../support/reissue");
const { saveDeliveryNote, getDeliveryNote } = await import("../../src/modules/inventory/delivery-note-service");
const { saveGoodsReceipt } = await import("../../src/modules/inventory/goods-receipt-service");
const { saveExchangeRate } = await import("../../src/modules/currency/exchange-rate");
const { migratePartialOrderInvoicing } = await import("../../src/core/db/business-migrations");
const { buildDocumentTemplateData: getDocumentData } = await import("../../src/modules/document-templates/document-data-extractor");
const { getBusinessTodayIso } = await import("../../src/core/format");

const seeded = await seedDemoData();
const businessId = seeded.business.id;
const userId = seeded.admin.id;
const { sqlite } = getBusinessDb(businessId, userId);
const vat5 = (sqlite.prepare("SELECT id FROM tax_codes WHERE rate_basis_points = 500 AND direction IN ('sales','both') AND is_active = 1 LIMIT 1").get() as { id: string }).id;
const vat0 = (sqlite.prepare("SELECT id FROM tax_codes WHERE rate_basis_points = 0 AND vat_category = 'zero_rated' AND direction IN ('sales','both') AND is_active = 1 LIMIT 1").get() as { id: string } | undefined)?.id ?? vat5;
const incomeAccount = (sqlite.prepare("SELECT id FROM accounts WHERE type = 'income' LIMIT 1").get() as { id: string }).id;
const customerId = createCustomer(businessId, userId, { name: "Partial Orders LLC", isActive: true });
const otherCustomer = createCustomer(businessId, userId, { name: "Someone Else LLC", isActive: true });
const today = getBusinessTodayIso();

type Line = { description: string; quantity: string; unitPrice: string; discountType?: string; discountValue?: string; taxCodeId?: string; itemId?: string };
const orderLine = (l: Line) => ({ discountType: "none", discountValue: "0", taxCodeId: vat5, ...l });
const newOrder = (lines: Line[], extra: Record<string, unknown> = {}) =>
  orders.saveSalesOrder(businessId, userId, { customerId, date: today, lines: lines.map(orderLine), ...extra } as never, "issue");
const order = (id: string) => orders.getSalesOrder(businessId, userId, id)!;
const invoice = (id: string) => invoices.getInvoice(businessId, userId, id)!;
const convert = (orderId: string, mode: "remaining" | "percentage" | "amount", value?: string, amountIncludesVat = false) =>
  orders.createInvoiceFromSalesOrder(businessId, userId, orderId, { mode, value, amountIncludesVat });
const post = (id: string) => invoices.postInvoice(businessId, userId, id);
const invoiceLine = (unitPrice: string, description = "Work", quantity = "1") => ({ description, quantity, unitPrice, salesAccountId: incomeAccount, taxCodeId: vat5 });
const plainInvoice = (extra: Record<string, unknown> = {}, lines?: unknown[]) =>
  ({ customerId, invoiceDate: today, dueDate: today, currencyCode: "AED", lines: lines ?? [invoiceLine("100")], ...extra }) as never;
/** Rewrites an invoice's lines by hand, as the person would on the edit form. */
const relines = (invoiceId: string, lines: unknown[]) => {
  const record = invoice(invoiceId).invoice;
  invoices.updateInvoice(businessId, userId, invoiceId, plainInvoice({ salesOrderId: record.salesOrderId ?? "", reference: record.reference ?? "" }, lines), "draft");
};

test("50% advance, 40% midway, 10% on completion: drafts never complete the order, posted invoices do", () => {
  const orderId = newOrder([{ description: "Fit-out works", quantity: "1", unitPrice: "50000" }], { reference: "LPO-4471" });
  assert.equal(order(orderId).invoicing.status, "not_invoiced");

  const first = convert(orderId, "percentage", "50");
  const one = invoice(first);
  assert.equal(one.invoice.documentStatus, "draft");
  assert.deepEqual([one.invoice.subtotalMinor, one.invoice.taxMinor, one.invoice.totalMinor], [2_500_000, 125_000, 2_625_000], "AED 25,000 + 1,250 VAT");
  assert.equal(one.invoice.reference, "LPO-4471", "the customer's PO number is carried, not our order number");
  assert.deepEqual([one.lines[0].quantityMicros, one.lines[0].unitPriceMinor], [10_000, 2_500_000], "a lump sum stays 1 unit, at half the price");
  let inv = order(orderId).invoicing;
  assert.deepEqual([inv.status, inv.invoicedMinor, inv.inDraftMinor, inv.remainingMinor], ["not_invoiced", 0, 2_500_000, 2_500_000], "a draft is held back, not invoiced");

  post(first);
  inv = order(orderId).invoicing;
  assert.deepEqual([inv.status, inv.invoicedMinor, inv.inDraftMinor], ["partly_invoiced", 2_500_000, 0]);
  assert.equal(order(orderId).order.documentStatus, "active");

  const second = convert(orderId, "percentage", "40");
  post(second);
  const third = convert(orderId, "remaining");
  assert.deepEqual([invoice(third).invoice.subtotalMinor, invoice(third).invoice.taxMinor], [500_000, 25_000], "AED 5,000 + 250 VAT");
  assert.equal(order(orderId).order.documentStatus, "active", "the last part as a draft does not complete the order");
  assert.equal(order(orderId).invoicing.remainingMinor, 0, "but nothing is left to convert");
  assert.throws(() => convert(orderId, "remaining"), /Nothing is left/);

  post(third);
  assert.equal(order(orderId).order.documentStatus, "completed");
  assert.equal(order(orderId).invoicing.status, "invoiced");
  assert.deepEqual(order(orderId).relatedInvoices.map((i) => i.subtotal_minor), [2_500_000, 2_000_000, 500_000]);
  assert.equal(order(orderId).relatedInvoices[0].payment_status, "unpaid");
  assert.throws(() => convert(orderId, "remaining"), /Nothing is left/, "a completed order has nothing left; an amount can still go above it");

  // Voiding the last part reopens the order with exactly that part left.
  invoices.voidInvoice(businessId, userId, third);
  assert.equal(order(orderId).order.documentStatus, "active");
  assert.equal(order(orderId).invoicing.remainingMinor, 500_000);
});

test("SO-0004: three parts excluding VAT each charge VAT, so together they invoice the whole 10,500", () => {
  const orderId = newOrder([
    { description: "Item 1", quantity: "1", unitPrice: "5000" },
    { description: "Item 2", quantity: "1", unitPrice: "1000" },
    { description: "Item 3", quantity: "1", unitPrice: "2000" },
    { description: "Item 4", quantity: "1", unitPrice: "2000" },
  ]);
  assert.deepEqual(salesInvoicePart(businessId, userId, { orderId }, { mode: "percentage", value: "40", amountIncludesVat: false }).preview, { net: 400_000, vat: 20_000, total: 420_000 });
  for (const value of ["40", "50", "10"]) post(convert(orderId, "percentage", value));
  const { amounts, status } = order(orderId).invoicing;
  assert.equal(status, "invoiced");
  assert.deepEqual(amounts.ordered, { net: 1_000_000, vat: 50_000, total: 1_050_000 });
  assert.deepEqual(amounts.invoiced, { net: 1_000_000, vat: 50_000, total: 1_050_000 }, "the 500 VAT is on the three invoices (200 + 250 + 50)");
  assert.deepEqual(amounts.remaining, { net: 0, vat: 0, total: 0 });
  assert.equal(order(orderId).relatedInvoices.reduce((sum, i) => sum + (i.balance_minor ?? 0), 0), 1_050_000, "the customer owes 10,500 on them");
  assert.throws(() => salesInvoicePart(businessId, userId, { orderId }, { mode: "remaining", value: "", amountIncludesVat: false }), /Nothing is left/);
  const start = salesInvoiceStart(businessId, userId, { orderId })!;
  assert.deepEqual([start.initial.lines.length, start.notice], [0, `${start.partOf!.number}: fully invoiced, so this invoice is above the order.`]);
});

test("a completed order can be invoiced above its amount (as in Manager) and stays linked", () => {
  const orderId = newOrder([{ description: "Work", quantity: "1", unitPrice: "5000" }]);
  post(convert(orderId, "remaining"));
  assert.equal(order(orderId).order.documentStatus, "completed");
  const extra = convert(orderId, "amount", "3000");
  assert.equal(invoice(extra).invoice.salesOrderId, orderId);
  post(extra);
  const after = order(orderId);
  assert.equal(after.order.documentStatus, "completed");
  assert.deepEqual([after.invoicing.invoicedMinor, after.invoicing.aboveOrderMinor, after.relatedInvoices.length], [800_000, 300_000, 2]);
  // Also when picked on a new invoice by hand.
  const byHand = invoices.createInvoice(businessId, userId, plainInvoice({ salesOrderId: orderId }), "draft");
  assert.equal(invoice(byHand).invoice.salesOrderId, orderId);
  // Voiding the extra leaves it completed (still covered).
  invoices.voidInvoice(businessId, userId, extra);
  assert.equal(order(orderId).order.documentStatus, "completed");
});

test("lines of a converted invoice can be changed freely: the order counts the invoice's total", () => {
  const orderId = newOrder([
    { description: "Steel", quantity: "10", unitPrice: "3000" },
    { description: "Labour", quantity: "1", unitPrice: "20000" },
  ]);
  const part = convert(orderId, "amount", "20000");
  assert.equal(invoice(part).invoice.subtotalMinor, 2_000_000);
  // Replaced by two lines of 10,000 that are not the order's lines at all.
  relines(part, [invoiceLine("10000", "Stage 1 – part A"), invoiceLine("10000", "Stage 1 – part B")]);
  assert.equal(order(orderId).invoicing.inDraftMinor, 2_000_000);
  post(part);
  assert.deepEqual([order(orderId).invoicing.invoicedMinor, order(orderId).invoicing.remainingMinor], [2_000_000, 3_000_000]);
  // One line of 20,000 (duplicated twice to 2 × 10,000 the other way round) works the same.
  const second = convert(orderId, "remaining");
  relines(second, [invoiceLine("15000", "Balance"), invoiceLine("15000", "Balance")]);
  post(second);
  assert.equal(order(orderId).order.documentStatus, "completed");
  assert.equal(order(orderId).invoicing.aboveOrderMinor, 0);
});

test("an amount including VAT gives that total exactly", () => {
  const orderId = newOrder([{ description: "Fit-out works", quantity: "1", unitPrice: "50000" }]);
  const gross = invoice(convert(orderId, "amount", "21000", true));
  assert.deepEqual([gross.invoice.subtotalMinor, gross.invoice.taxMinor, gross.invoice.totalMinor], [2_000_000, 100_000, 2_100_000]);
  const odd = invoice(convert(orderId, "amount", "10,000.01", true));
  assert.equal(odd.invoice.totalMinor, 1_000_001);
});

test("prices including VAT: percentage, amount and the rest add up to the order", () => {
  const orderId = newOrder([{ description: "Fit-out works", quantity: "1", unitPrice: "52500" }], { amountsIncludeTax: true });
  assert.equal(order(orderId).order.subtotalMinor, 5_000_000);
  const half = invoice(convert(orderId, "percentage", "50"));
  assert.equal(half.invoice.amountsIncludeTax, true);
  assert.deepEqual([half.invoice.subtotalMinor, half.invoice.totalMinor], [2_500_000, 2_625_000]);
  const tenK = invoice(convert(orderId, "amount", "10000"));
  assert.equal(tenK.invoice.subtotalMinor, 1_000_000, "an amount without the tick is net of VAT");
  const withVat = invoice(convert(orderId, "amount", "5250", true));
  assert.equal(withVat.invoice.totalMinor, 525_000);
  const rest = invoice(convert(orderId, "remaining"));
  for (const id of [half, tenK, withVat, rest].map((r) => r.invoice.id)) post(id);
  assert.equal([half, tenK, withVat, rest].reduce((sum, r) => sum + r.invoice.totalMinor, 0), 5_250_000, "the parts add up to the order's total");
  assert.equal(order(orderId).order.documentStatus, "completed");
});

test("mixed VAT and discounts: an amount comes out exact", () => {
  const orderId = newOrder([
    { description: "Steel", quantity: "10", unitPrice: "3000", discountType: "fixed", discountValue: "1000" },
    { description: "Export freight", quantity: "1", unitPrice: "21000", taxCodeId: vat0 },
  ], { documentDiscountType: "fixed", documentDiscountValue: "500" });
  const part = invoice(convert(orderId, "amount", "12,345.67"));
  assert.equal(part.invoice.subtotalMinor, 1_234_567);
  assert.equal(part.lines[1].taxCodeId, vat0, "each line keeps its VAT treatment");
});

test("extra work on a linked invoice counts towards the order; the excess is shown", () => {
  const orderId = newOrder([{ description: "Fit-out works", quantity: "1", unitPrice: "50000" }]);
  post(convert(orderId, "percentage", "90"));
  const last = convert(orderId, "remaining");
  relines(last, [invoiceLine("5000", "Fit-out works – balance"), invoiceLine("5000", "Variation: extra partitions")]);
  post(last);
  const after = order(orderId);
  assert.deepEqual([after.invoicing.invoicedMinor, after.invoicing.aboveOrderMinor, after.invoicing.remainingMinor], [5_500_000, 500_000, 0]);
  assert.equal(after.order.documentStatus, "completed");
});

test("voiding reopens; an order closed by hand stays closed", () => {
  const orderId = newOrder([{ description: "Supply", quantity: "10", unitPrice: "1000" }]);
  const a = convert(orderId, "percentage", "60");
  post(a);
  const b = convert(orderId, "remaining");
  post(b);
  assert.equal(order(orderId).order.documentStatus, "completed");
  invoices.voidInvoice(businessId, userId, b);
  assert.equal(order(orderId).order.documentStatus, "active");
  assert.equal(order(orderId).invoicing.remainingMinor, 400_000);

  orders.closeSalesOrder(businessId, userId, orderId);
  const other = invoices.createInvoice(businessId, userId, plainInvoice(), "post");
  invoices.voidInvoice(businessId, userId, other);
  assert.equal(order(orderId).order.documentStatus, "completed", "unrelated changes leave it closed");
  // Closed by hand, it can still take an invoice (as in Manager); it stays closed.
  const late = invoices.createInvoice(businessId, userId, plainInvoice({ salesOrderId: orderId }), "post");
  assert.equal(order(orderId).order.documentStatus, "completed");
  invoices.voidInvoice(businessId, userId, late);
  invoices.voidInvoice(businessId, userId, a);
  assert.equal(order(orderId).order.documentStatus, "active", "with its last invoice voided the order is open again");
});

test("editing an active order changes what remains", () => {
  const orderId = newOrder([{ description: "Design", quantity: "1", unitPrice: "10000" }]);
  post(convert(orderId, "percentage", "50"));
  orders.saveSalesOrder(businessId, userId, {
    customerId, date: today,
    lines: [orderLine({ description: "Design", quantity: "1", unitPrice: "10000" }), orderLine({ description: "Change order: extra room", quantity: "1", unitPrice: "2000" })],
  } as never, "issue", orderId);
  assert.equal(order(orderId).invoicing.remainingMinor, 700_000);
  const rest = invoice(convert(orderId, "remaining"));
  assert.deepEqual(rest.lines.map((l) => [l.description, l.unitPriceMinor]), [["Design", 500_000], ["Change order: extra room", 200_000]], "the rest of each line: half the design, all of the change order");
  post(rest.invoice.id);
  assert.equal(order(orderId).order.documentStatus, "completed");
});

test("a variation added to an invoiced order is invoiced on its own line; renamed lines fall back to an even share", () => {
  const lines = [{ description: "Fit-out phase 1", quantity: "1", unitPrice: "60000" }];
  const orderId = newOrder(lines, { reference: "LPO-111" });
  post(convert(orderId, "percentage", "50"));
  post(convert(orderId, "amount", "21000", true));
  post(convert(orderId, "remaining"));
  assert.equal(order(orderId).order.documentStatus, "completed");
  const withVariation = [...lines, { description: "Variation: extra partition", quantity: "1", unitPrice: "5000" }];
  orders.saveSalesOrder(businessId, userId, { customerId, date: today, reference: "LPO-111", lines: withVariation.map(orderLine) } as never, "issue", orderId);
  assert.equal(order(orderId).order.documentStatus, "active", "more work reopens the order");
  const variation = invoice(convert(orderId, "remaining"));
  assert.deepEqual(variation.lines.map((l) => [l.description, l.quantityMicros, l.unitPriceMinor]), [["Variation: extra partition", 10_000, 500_000]], "only the new line");
  assert.deepEqual([variation.invoice.subtotalMinor, variation.invoice.totalMinor], [500_000, 525_000]);
  // A part of the variation is a part of the new line, not of phase 1.
  invoices.deleteInvoice(businessId, userId, variation.invoice.id);
  const part = invoice(convert(orderId, "amount", "2000"));
  assert.deepEqual(part.lines.map((l) => [l.description, l.unitPriceMinor]), [["Variation: extra partition", 200_000]]);
  // 10% of the whole order is more than is left on the lines: shared over every line as before.
  const tenPercent = invoice(convert(orderId, "percentage", "10"));
  assert.equal(tenPercent.lines.length, 2);
  assert.equal(tenPercent.invoice.subtotalMinor, 650_000);

  // The same order whose first invoice was rewritten by hand: its lines no longer match, so the rest is shared evenly.
  const other = newOrder(lines);
  const first = convert(other, "percentage", "50");
  relines(first, [invoiceLine("30000", "Advance payment")]);
  post(first);
  orders.saveSalesOrder(businessId, userId, { customerId, date: today, lines: withVariation.map(orderLine) } as never, "issue", other);
  const even = invoice(convert(other, "remaining"));
  assert.equal(even.invoice.subtotalMinor, 3_500_000);
  assert.equal(even.lines.length, 2, "both lines take a share");
});

test("bad choices and wrong orders are refused", () => {
  const orderId = newOrder([{ description: "Work", quantity: "1", unitPrice: "1000" }]);
  for (const value of ["0", "101", "abc", "", "-10", "1e2", "50%"]) assert.throws(() => convert(orderId, "percentage", value), /percentage between/, value);
  for (const value of ["0", "", "x", "1e3", "<script>alert(1)</script>", "5000 AED"]) assert.throws(() => convert(orderId, "amount", value), /above zero/, value);
  // Over-invoicing by amount is allowed (extra work) and shown above the order.
  const big = convert(orderId, "amount", "1,500");
  assert.equal(invoice(big).invoice.subtotalMinor, 150_000);
  assert.equal(order(orderId).invoicing.aboveOrderMinor, 50_000);
  invoices.deleteInvoice(businessId, userId, big);

  assert.throws(() => invoices.createInvoice(businessId, userId, plainInvoice({ salesOrderId: orderId, customerId: otherCustomer }), "draft"), /another customer/);
  const draftOrder = orders.saveSalesOrder(businessId, userId, { customerId, date: today, lines: [orderLine({ description: "x", quantity: "1", unitPrice: "1" })] } as never, "draft");
  assert.throws(() => invoices.createInvoice(businessId, userId, plainInvoice({ salesOrderId: draftOrder }), "draft"), /is a draft/);
  assert.throws(() => convert(draftOrder, "remaining"), /Only an active or completed order/);
  // An invoice already linked to a draft order (allowed before v75) can still be edited and posted.
  const legacy = invoices.createInvoice(businessId, userId, plainInvoice(), "draft");
  sqlite.prepare("UPDATE sales_invoices SET sales_order_id = ? WHERE id = ?").run(draftOrder, legacy);
  post(legacy);
  assert.equal(invoice(legacy).invoice.salesOrderId, draftOrder);
  const cancelled = newOrder([{ description: "x", quantity: "1", unitPrice: "1" }]);
  orders.cancelSalesOrder(businessId, userId, cancelled);
  assert.throws(() => invoices.createInvoice(businessId, userId, plainInvoice({ salesOrderId: cancelled }), "draft"), /is cancelled/);
  const usd = sqlite.prepare("SELECT code FROM currencies WHERE code = 'USD' AND is_active = 1").get();
  if (usd) {
    saveExchangeRate(businessId, userId, { currencyCode: "USD", rateDate: today, rateToBase: "3.672500", source: "CBUAE", sourceReference: "partial orders" });
    assert.throws(() => invoices.createInvoice(businessId, userId, plainInvoice({ salesOrderId: orderId, currencyCode: "USD", exchangeRateToBase: "3.672500", exchangeRateDate: today, exchangeRateSource: "CBUAE" }), "draft"), /order's currency \(AED\)/);
  }
});

test("an invoice linked by hand counts by its total", () => {
  const orderId = newOrder([{ description: "A", quantity: "4", unitPrice: "500" }, { description: "B", quantity: "1", unitPrice: "2000" }]);
  invoices.createInvoice(businessId, userId, plainInvoice({ salesOrderId: orderId }, [invoiceLine("1000", "Advance")]), "post");
  assert.deepEqual([order(orderId).invoicing.status, order(orderId).invoicing.remainingMinor], ["partly_invoiced", 300_000]);
  const rest = invoice(convert(orderId, "remaining"));
  assert.equal(rest.invoice.subtotalMinor, 300_000);
  assert.deepEqual(rest.lines.map((l) => [l.quantityMicros, l.unitPriceMinor]), [[30_000, 50_000], [10_000, 150_000]], "three quarters of each line: 3 of 4 units; the single unit at three quarters of its price");
});

test("re-issue keeps the order; a credit-noted original stops counting once replaced", () => {
  const orderId = newOrder([{ description: "Work", quantity: "1", unitPrice: "10000" }]);
  const half = convert(orderId, "percentage", "50");
  post(half);
  const { newInvoiceId } = reissue.reissueInvoice(businessId, userId, half, "Wrong TRN on the portal");
  assert.equal(invoice(newInvoiceId).invoice.salesOrderId, orderId);
  assert.deepEqual([order(orderId).invoicing.invoicedMinor, order(orderId).invoicing.inDraftMinor], [0, 500_000], "the void original no longer counts; its replacement is a draft");
  post(newInvoiceId);

  const rest = convert(orderId, "remaining");
  // Dated in a period that is then locked, so it can only be cancelled by credit note.
  sqlite.prepare("UPDATE sales_invoices SET invoice_date = '2026-01-15', tax_date = '2026-01-15', due_date = '2026-02-15' WHERE id = ?").run(rest);
  post(rest);
  assert.equal(order(orderId).order.documentStatus, "completed");
  sqlite.prepare("UPDATE business_accounting_settings SET financial_lock_date = '2026-01-31' WHERE id = 'default'").run();
  try {
    assert.equal(reissue.getReissuePlan(businessId, userId, rest).method, "credit_note");
    const replaced = reissue.reissueInvoice(businessId, userId, rest, "Price corrected");
    assert.equal(invoice(replaced.newInvoiceId).invoice.salesOrderId, orderId, "the replacement keeps the completed order");
    assert.deepEqual([order(orderId).invoicing.invoicedMinor, order(orderId).invoicing.inDraftMinor], [500_000, 500_000], "the credit-noted original is replaced by the draft");
    assert.equal(order(orderId).order.documentStatus, "active", "until the replacement is posted");
    post(replaced.newInvoiceId);
    assert.equal(order(orderId).order.documentStatus, "completed");
  } finally {
    sqlite.prepare("UPDATE business_accounting_settings SET financial_lock_date = NULL WHERE id = 'default'").run();
  }
});

test("credit notes: a full one cancels the invoice for the order (it reopens); a partial one is only credited", async () => {
  const creditNotes = await import("../../src/modules/sales-credit-notes/credit-note-service");
  const orderId = newOrder([{ description: "Work", quantity: "1", unitPrice: "40000" }]);
  const full = convert(orderId, "remaining");
  post(full);
  assert.equal(order(orderId).order.documentStatus, "completed");
  // A discount of 2,000: still invoiced in full, and shown as credited.
  const discount = creditNotes.saveCreditNote(businessId, userId, {
    customerId, einvoiceReasonCode: "DL8.61.1.D", sourceInvoiceId: full, date: today, currencyCode: "AED",
    lines: [{ description: "Discount", quantity: "1", unitPrice: "2000", salesAccountId: incomeAccount, taxCodeId: vat5 }],
  } as never, "post");
  let record = order(orderId);
  assert.deepEqual([record.order.documentStatus, record.invoicing.invoicedMinor], ["completed", 4_000_000]);
  assert.equal(record.relatedInvoices[0].credited_minor, 210_000);
  creditNotes.voidCreditNote(businessId, userId, discount);
  // Cancelled with a full credit note (supply cancelled): it no longer counts, the order reopens to be invoiced again.
  creditNotes.cancelInvoiceWithCreditNote(businessId, userId, full);
  record = order(orderId);
  assert.deepEqual([record.order.documentStatus, record.invoicing.invoicedMinor, record.invoicing.remainingMinor], ["active", 0, 4_000_000]);
  assert.equal(record.relatedInvoices[0].payment_status, "credited", "listed as credited, not paid");
  const again = invoice(convert(orderId, "remaining"));
  assert.equal(again.invoice.subtotalMinor, 4_000_000, "the whole order again, on its line");
  post(again.invoice.id);
  assert.equal(order(orderId).order.documentStatus, "completed");
});

test("references: the customer's numbers are copied, our own numbers never link by text", () => {
  const quoteId = quotes.saveSalesQuote(businessId, userId, { customerId, date: today, reference: "RFQ-88", lines: [orderLine({ description: "Work", quantity: "1", unitPrice: "100" })] } as never, "issue");
  const quoteNumber = quotes.getSalesQuote(businessId, userId, quoteId)!.quote.quoteNumber;
  const orderId = newOrder([{ description: "Work", quantity: "1", unitPrice: "100" }], { reference: quoteNumber });
  assert.equal(order(orderId).order.salesQuoteId, null, "a quote number typed as the customer's PO does not link the quote");
  const orderNumber = order(orderId).order.orderNumber;
  const typed = invoices.createInvoice(businessId, userId, plainInvoice({ reference: orderNumber }), "draft");
  assert.equal(invoice(typed).invoice.salesOrderId, null, "nor does an order number typed as the PO");

  const withPo = newOrder([{ description: "Work", quantity: "1", unitPrice: "100" }], { reference: "LPO-1" });
  const part = convert(withPo, "percentage", "50");
  const copy = invoices.duplicateInvoice(businessId, userId, part);
  assert.equal(invoice(copy).invoice.reference, null, "a plain duplicate waits for its own PO number");
  assert.equal(invoice(copy).invoice.salesOrderId, null);

  const data = getDocumentData(businessId, userId, seeded.business.name, "AED", "sales-invoice", part).data;
  assert.deepEqual(data.references, [{ label: "PO no.", value: "LPO-1" }, { label: "Our order no.", value: order(withPo).order.orderNumber, own: true }]);
});

test("delivery notes made from an order are linked to it, not matched by reference", () => {
  const location = (sqlite.prepare("SELECT id FROM inventory_locations WHERE is_default = 1 LIMIT 1").get() as { id: string }).id;
  const item = sqlite.prepare("SELECT id, name FROM inventory_items WHERE sku = 'COPPER-CABLE'").get() as { id: string; name: string };
  const supplierId = (sqlite.prepare("SELECT id FROM suppliers LIMIT 1").get() as { id: string }).id;
  saveGoodsReceipt(businessId, userId, {
    supplierId, purchaseOrderId: "", purchaseInvoiceId: "", date: today, locationId: location, reference: "PARTIAL-STOCK", projectId: "", notes: "",
    lines: [{ itemId: item.id, description: item.name, quantity: "20", unitCost: "2.00", projectId: "", purchaseOrderLineId: "", purchaseInvoiceLineId: "" }],
  }, "post");
  const orderId = newOrder([{ description: item.name, quantity: "5", unitPrice: "10", itemId: item.id }], { reference: "LPO-DN" });
  saveDeliveryNote(businessId, userId, {
    customerId, salesInvoiceId: "", salesOrderId: orderId, date: today, locationId: location, reference: "LPO-DN", projectId: "", notes: "",
    lines: [{ itemId: item.id, description: item.name, quantity: "2", projectId: "", salesInvoiceLineId: "" }],
  }, "post");
  assert.equal(order(orderId).lines[0].receivedMicros, 20_000);
  assert.throws(() => orders.createSalesOrderRevision(businessId, userId, orderId), /delivery note/);
  const id = (sqlite.prepare("SELECT id FROM delivery_notes WHERE reference = 'LPO-DN' ORDER BY created_at DESC LIMIT 1").get() as { id: string }).id;
  assert.equal(getDeliveryNote(businessId, userId, id)!.delivery.sales_order_id, orderId);

  saveDeliveryNote(businessId, userId, {
    customerId, salesInvoiceId: "", date: today, locationId: location, reference: order(orderId).order.orderNumber, projectId: "", notes: "",
    lines: [{ itemId: item.id, description: item.name, quantity: "1", projectId: "", salesInvoiceLineId: "" }],
  }, "post");
  assert.equal(order(orderId).lines[0].receivedMicros, 20_000, "typing the order number no longer counts as a delivery against it");
  assert.throws(() => saveDeliveryNote(businessId, userId, {
    customerId: otherCustomer, salesInvoiceId: "", salesOrderId: orderId, date: today, locationId: location, reference: "", projectId: "", notes: "",
    lines: [{ itemId: item.id, description: item.name, quantity: "1", projectId: "", salesInvoiceLineId: "" }],
  }, "post"), /for the selected customer/);
});

test("the order list shows each order's invoicing status (posted invoices only)", () => {
  const none = newOrder([{ description: "x", quantity: "1", unitPrice: "100" }]);
  convert(none, "remaining"); // a draft only
  const partly = newOrder([{ description: "x", quantity: "1", unitPrice: "100" }]);
  post(convert(partly, "percentage", "25"));
  const full = newOrder([{ description: "x", quantity: "1", unitPrice: "100" }]);
  post(convert(full, "remaining"));
  const rows = new Map(orders.listSalesOrders(businessId, userId).map((row) => [row.id, row.invoicing_status]));
  assert.deepEqual([rows.get(none), rows.get(partly), rows.get(full)], ["not_invoiced", "partly_invoiced", "invoiced"]);
});

test("the order list shows what is invoiced, with VAT, in the order's currency (posted invoices only)", async () => {
  const creditNotes = await import("../../src/modules/sales-credit-notes/credit-note-service");
  const listed = () => new Map(orders.listSalesOrders(businessId, userId).map((row) => [row.id, [row.invoicing_status, row.invoiced_minor] as const]));
  const noInvoices = newOrder([{ description: "x", quantity: "1", unitPrice: "100" }]);
  const draftOrder = orders.saveSalesOrder(businessId, userId, { customerId, date: today, lines: [orderLine({ description: "x", quantity: "1", unitPrice: "100" })] } as never, "draft");

  // Posted 25% + a draft for the rest + a posted invoice then voided: only the posted 25% counts.
  const mixed = newOrder([{ description: "Mixed", quantity: "1", unitPrice: "1000" }]);
  post(convert(mixed, "percentage", "25"));
  const voided = convert(mixed, "percentage", "10");
  post(voided);
  invoices.voidInvoice(businessId, userId, voided);
  convert(mixed, "remaining");

  // Invoiced above the order: counts in full.
  const above = newOrder([{ description: "Above", quantity: "1", unitPrice: "100" }]);
  post(convert(above, "remaining"));
  post(convert(above, "amount", "30"));

  // A full credit note takes the invoice out; a partial one leaves it.
  const fullCredit = newOrder([{ description: "Cancelled supply", quantity: "1", unitPrice: "400" }]);
  const fullCreditInvoice = convert(fullCredit, "remaining");
  post(fullCreditInvoice);
  creditNotes.cancelInvoiceWithCreditNote(businessId, userId, fullCreditInvoice);
  const partCredit = newOrder([{ description: "Discounted", quantity: "1", unitPrice: "400" }]);
  const partCreditInvoice = convert(partCredit, "remaining");
  post(partCreditInvoice);
  creditNotes.saveCreditNote(businessId, userId, {
    customerId, einvoiceReasonCode: "DL8.61.1.D", sourceInvoiceId: partCreditInvoice, date: today, currencyCode: "AED",
    lines: [{ description: "Discount", quantity: "1", unitPrice: "40", salesAccountId: incomeAccount, taxCodeId: vat5 }],
  } as never, "post");

  // Re-issued: the void original and its posted replacement are counted once.
  const reissued = newOrder([{ description: "Re-issued", quantity: "1", unitPrice: "200" }]);
  const original = convert(reissued, "percentage", "50");
  post(original);
  const { newInvoiceId } = reissue.reissueInvoice(businessId, userId, original, "Wrong TRN");
  post(newInvoiceId);

  let rows = listed();
  assert.deepEqual(rows.get(noInvoices), ["not_invoiced", 0]);
  assert.deepEqual(rows.get(draftOrder), ["not_invoiced", 0], "a draft order has nothing invoiced (the list shows —)");
  assert.deepEqual(rows.get(mixed), ["partly_invoiced", 26_250], "250 + 12.50 VAT; the draft and the void invoice do not count");
  assert.deepEqual(rows.get(above), ["invoiced", 13_650], "105 + 31.50: the part above the order counts in full");
  assert.deepEqual(rows.get(fullCredit), ["not_invoiced", 0], "credited in full: out of the order");
  assert.deepEqual(rows.get(partCredit), ["invoiced", 42_000], "a partial credit note leaves the invoiced figure as it was");
  assert.deepEqual(rows.get(reissued), ["partly_invoiced", 10_500], "not counted twice");
  for (const id of [mixed, above, partCredit, reissued]) {
    assert.equal(rows.get(id)![1], order(id).invoicing.amounts.invoiced.total, "the same figure as the order page");
  }

  // An invoice moved from order A to order B changes both rows.
  const orderA = newOrder([{ description: "A", quantity: "1", unitPrice: "1000" }]);
  const orderB = newOrder([{ description: "B", quantity: "1", unitPrice: "1000" }]);
  const moved = invoices.createInvoice(businessId, userId, plainInvoice({ salesOrderId: orderA }, [invoiceLine("300", "Advance")]), "post");
  rows = listed();
  assert.deepEqual([rows.get(orderA), rows.get(orderB)], [["partly_invoiced", 31_500], ["not_invoiced", 0]]);
  invoices.updateInvoice(businessId, userId, moved, plainInvoice({ salesOrderId: orderB }, [invoiceLine("300", "Advance")]), "post");
  rows = listed();
  assert.deepEqual([rows.get(orderA), rows.get(orderB)], [["not_invoiced", 0], ["partly_invoiced", 31_500]]);

  // A USD order shows its figure in USD (not converted to AED).
  assert.ok(sqlite.prepare("SELECT 1 FROM currencies WHERE code = 'USD' AND is_active = 1").get(), "the demo data has USD");
  saveExchangeRate(businessId, userId, { currencyCode: "USD", rateDate: today, rateToBase: "3.672500", source: "CBUAE", sourceReference: "order list" });
  // (Its own customer: a party's currency follows its latest document.)
  const usdCustomer = createCustomer(businessId, userId, { name: "Overseas Buyer Inc", isActive: true });
  const usdOrder = newOrder([{ description: "Export", quantity: "1", unitPrice: "1000" }], { customerId: usdCustomer, currencyCode: "USD", exchangeRateToBase: "3.672500", exchangeRateDate: today, exchangeRateSource: "CBUAE" });
  assert.equal(order(usdOrder).order.currencyCode, "USD");
  post(convert(usdOrder, "percentage", "40"));
  const usdRow = orders.listSalesOrders(businessId, userId).find((r) => r.id === usdOrder)!;
  assert.deepEqual([usdRow.currency_code, usdRow.invoicing_status, usdRow.invoiced_minor], ["USD", "partly_invoiced", 42_000], "USD 400 + 20 VAT");

  // Pickers skip the invoicing work: nothing invoiced is reported.
  const picker = orders.listSalesOrders(businessId, userId, { withInvoicing: false }).find((r) => r.id === mixed)!;
  assert.deepEqual([picker.invoicing_status, picker.invoiced_minor], ["not_invoiced", 0]);
});

test("the quote page lists its orders with their invoicing, and invoices made straight from it", async () => {
  const creditNotes = await import("../../src/modules/sales-credit-notes/credit-note-service");
  const quoteId = quotes.saveSalesQuote(businessId, userId, { customerId, date: today, lines: [orderLine({ description: "Phases", quantity: "1", unitPrice: "3000" })] } as never, "issue");
  const phase1 = newOrder([{ description: "Phase 1", quantity: "1", unitPrice: "1000" }], { salesQuoteId: quoteId });
  const phase2 = newOrder([{ description: "Phase 2", quantity: "1", unitPrice: "1000" }], { salesQuoteId: quoteId });
  const draftPhase = orders.saveSalesOrder(businessId, userId, { customerId, date: today, salesQuoteId: quoteId, lines: [orderLine({ description: "Phase 3", quantity: "1", unitPrice: "1000" })] } as never, "draft");
  const cancelledPhase = newOrder([{ description: "Dropped", quantity: "1", unitPrice: "1000" }], { salesQuoteId: quoteId });
  orders.cancelSalesOrder(businessId, userId, cancelledPhase);
  post(convert(phase1, "percentage", "50"));
  convert(phase2, "remaining"); // a draft: nothing invoiced yet

  // Straight from the quote: a posted one, a draft, a void one and one credited in full.
  const direct = invoices.createInvoice(businessId, userId, plainInvoice({ quoteId }, [invoiceLine("200", "Survey")]), "post");
  const directDraft = invoices.createInvoice(businessId, userId, plainInvoice({ quoteId }, [invoiceLine("50", "Extra")]), "draft");
  const directVoid = invoices.createInvoice(businessId, userId, plainInvoice({ quoteId }, [invoiceLine("10", "Mistake")]), "post");
  invoices.voidInvoice(businessId, userId, directVoid);
  const directCredited = invoices.createInvoice(businessId, userId, plainInvoice({ quoteId }, [invoiceLine("20", "Cancelled")]), "post");
  creditNotes.cancelInvoiceWithCreditNote(businessId, userId, directCredited);

  const record = quotes.getSalesQuote(businessId, userId, quoteId)!;
  assert.deepEqual(
    record.linkedOrders.map((o) => [o.id, o.date, o.document_status, o.invoicing_status, o.total_minor, o.invoiced_minor]),
    [
      [phase1, today, "active", "partly_invoiced", 105_000, 52_500],
      [phase2, today, "active", "not_invoiced", 105_000, 0],
      [draftPhase, today, "draft", "not_invoiced", 105_000, 0],
    ],
    "oldest first; the cancelled order is left out; a draft invoice invoices nothing",
  );
  assert.equal(record.linkedOrders[0].invoiced_minor, order(phase1).invoicing.amounts.invoiced.total, "the same figure as the order page");
  assert.deepEqual(
    record.directInvoices.map((i) => [i.id, i.document_status, i.payment_status, i.total_minor, i.balance_minor]),
    [
      [direct, "posted", "unpaid", 21_000, 21_000],
      [directDraft, "draft", null, 5_250, null],
      [directCredited, "posted", "credited", 2_100, 0],
    ],
    "not the order's invoices, nor the void one",
  );
  assert.ok(record.linkedInvoices.some((i) => i.id === direct) && record.linkedInvoices.length === record.directInvoices.length + 2, "the flow strip still counts every invoice (direct and through orders)");

  // The quote page's "Invoices": every live invoice, direct or through an order, with that order's number.
  const all = quotes.listSalesQuoteInvoices(businessId, userId, quoteId);
  assert.deepEqual(new Set(all.map((i) => i.id)), new Set(record.linkedInvoices.map((i) => i.id)), "the same invoices as the flow strip");
  assert.ok(!all.some((i) => i.id === directVoid), "not the void one");
  const phase1Invoice = all.find((i) => i.order_id === phase1)!;
  assert.equal(phase1Invoice.order_number, order(phase1).order.orderNumber, "an order's invoice names its order");
  assert.ok(all.filter((i) => ([direct, directDraft, directCredited] as string[]).includes(i.id)).every((i) => i.order_id === null && i.order_number === null), "direct invoices have no order");
  assert.deepEqual(quotes.listSalesQuoteInvoices(businessId, userId, "no-such-quote"), []);

  // A quote with no orders and no direct invoices has neither.
  const bare = quotes.saveSalesQuote(businessId, userId, { customerId, date: today, lines: [orderLine({ description: "Bare", quantity: "1", unitPrice: "1" })] } as never, "issue");
  assert.deepEqual([quotes.getSalesQuote(businessId, userId, bare)!.linkedOrders, quotes.getSalesQuote(businessId, userId, bare)!.directInvoices], [[], []]);
});

test("the invoice list shows each invoice's order, finds invoices by order number and sorts by it", () => {
  const orderId = newOrder([{ description: "Listed", quantity: "1", unitPrice: "100" }]);
  const orderNumber = order(orderId).order.orderNumber;
  const part = convert(orderId, "percentage", "50");
  const loose = invoices.createInvoice(businessId, userId, plainInvoice(), "draft");
  const rows = invoices.listInvoices(businessId, userId);
  const row = rows.find((r) => r.id === part)!;
  assert.deepEqual([row.orderId, row.orderNumber], [orderId, orderNumber]);
  assert.deepEqual([rows.find((r) => r.id === loose)!.orderId, rows.find((r) => r.id === loose)!.orderNumber], [null, null]);
  assert.deepEqual(invoices.listInvoices(businessId, userId, { q: orderNumber }).map((r) => r.id), [part], "search by the order number");
  const sorted = invoices.listInvoices(businessId, userId, { sort: "orderNumber", dir: "desc" });
  assert.equal(sorted[0].orderNumber !== null, true, "sorted by order: invoices with an order first (descending)");
});

test("v75 data fix: copied numbers leave the references; orders completed by a part or a draft reopen", () => {
  const quoteId = quotes.saveSalesQuote(businessId, userId, { customerId, date: today, lines: [orderLine({ description: "Old", quantity: "1", unitPrice: "1000" })] } as never, "issue");
  const quoteNumber = quotes.getSalesQuote(businessId, userId, quoteId)!.quote.quoteNumber;
  const orderId = newOrder([{ description: "Old", quantity: "1", unitPrice: "1000" }], { salesQuoteId: quoteId });
  const orderNumber = order(orderId).order.orderNumber;
  const old = invoices.createInvoice(businessId, userId, plainInvoice({ salesOrderId: orderId }, [invoiceLine("500", "Old half")]), "post");
  const fullOrder = newOrder([{ description: "Old full", quantity: "1", unitPrice: "300" }], { reference: "LPO-OLD" });
  const fullInvoice = invoices.createInvoice(businessId, userId, plainInvoice({ salesOrderId: fullOrder }, [invoiceLine("300", "All")]), "post");
  const draftOnly = newOrder([{ description: "Draft only", quantity: "1", unitPrice: "300" }]);
  invoices.createInvoice(businessId, userId, plainInvoice({ salesOrderId: draftOnly }, [invoiceLine("300", "All")]), "draft");
  const closedByHand = newOrder([{ description: "Closed", quantity: "1", unitPrice: "300" }]);
  orders.closeSalesOrder(businessId, userId, closedByHand);
  // How v74 left them: completed by the first invoice (even a draft), our numbers in the references.
  sqlite.prepare("UPDATE sales_orders SET document_status = 'completed', completed_by_invoicing = 0, reference = ? WHERE id = ?").run(`Quote ${quoteNumber}`, orderId);
  sqlite.prepare("UPDATE sales_orders SET document_status = 'completed', completed_by_invoicing = 0 WHERE id IN (?, ?, ?)").run(fullOrder, draftOnly, closedByHand);
  sqlite.prepare("UPDATE sales_invoices SET reference = ? WHERE id = ?").run(orderNumber, old);
  sqlite.prepare("UPDATE sales_invoices SET reference = ? WHERE id = ?").run(`Order ${order(fullOrder).order.orderNumber}`, fullInvoice);
  // An invoice already submitted as an e-invoice: its reference was sent and stays as it is.
  const sentOrder = newOrder([{ description: "Sent", quantity: "1", unitPrice: "100" }]);
  const sentOrderNumber = order(sentOrder).order.orderNumber;
  const sent = invoices.createInvoice(businessId, userId, plainInvoice({ salesOrderId: sentOrder, reference: sentOrderNumber }), "post");
  sqlite.prepare(`INSERT INTO einvoice_documents (id, source_type, source_id, document_type, uuid, specification_version, status, created_at, updated_at)
    VALUES ('ed-partial', 'sales_invoice', ?, 'invoice', 'uuid-partial', 'PINT AE 1.0.5', 'Submitted', ?, ?)`).run(sent, today, today);

  migratePartialOrderInvoicing(sqlite);
  migratePartialOrderInvoicing(sqlite); // runs twice safely

  assert.equal(order(orderId).order.reference, null);
  assert.equal(order(orderId).order.documentStatus, "active", "half invoiced: open again");
  assert.equal(invoice(old).invoice.reference, null);
  assert.equal(order(fullOrder).order.documentStatus, "completed");
  assert.equal(order(fullOrder).order.completedByInvoicing, true);
  assert.equal(invoice(fullInvoice).invoice.reference, "LPO-OLD", "the order's PO takes the place of the copied order number");
  assert.equal(order(draftOnly).order.documentStatus, "active", "a draft no longer completes an order");
  assert.equal(order(closedByHand).order.documentStatus, "completed", "an order with no invoice keeps its status");
  assert.equal(invoice(sent).invoice.reference, sentOrderNumber, "a submitted e-invoice is never changed");
});

test("a quote's Invoices follow every revision and leave out invoices of a cancelled order", async () => {
  const creditNotes = await import("../../src/modules/sales-credit-notes/credit-note-service");
  // Order → invoice credited in full → order cancelled: the order and its invoice both leave the quote.
  const quoteA = quotes.saveSalesQuote(businessId, userId, { customerId, date: today, lines: [orderLine({ description: "A", quantity: "1", unitPrice: "100" })] } as never, "issue");
  const orderA = newOrder([{ description: "A", quantity: "1", unitPrice: "100" }], { salesQuoteId: quoteA });
  const invoiceA = convert(orderA, "remaining");
  post(invoiceA);
  creditNotes.cancelInvoiceWithCreditNote(businessId, userId, invoiceA);
  orders.cancelSalesOrder(businessId, userId, orderA);
  assert.deepEqual(quotes.listSalesQuoteInvoices(businessId, userId, quoteA), [], "like its cancelled order");

  // A direct invoice credited in full lets the quote be revised; the revision still lists it.
  const quoteB = quotes.saveSalesQuote(businessId, userId, { customerId, date: today, lines: [orderLine({ description: "B", quantity: "1", unitPrice: "100" })] } as never, "issue");
  const direct = invoices.createInvoice(businessId, userId, plainInvoice({ quoteId: quoteB }, [invoiceLine("100", "B")]), "post");
  creditNotes.cancelInvoiceWithCreditNote(businessId, userId, direct);
  const revision = quotes.createSalesQuoteRevision(businessId, userId, quoteB);
  assert.deepEqual(quotes.listSalesQuoteInvoices(businessId, userId, revision).map((row) => row.id), [direct], "the revision lists the earlier revision's invoice");
  assert.deepEqual(quotes.listSalesQuoteInvoices(businessId, userId, quoteB).map((row) => row.id), [direct], "and the earlier revision still does");
});
