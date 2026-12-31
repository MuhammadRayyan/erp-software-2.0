import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test, { afterEach } from "node:test";
import { approvalTest } from "../support/approvals";

// A sales invoice made from a delivery note: delivered quantities at the
// order's prices, one note on one invoice. The note alone moves stock and cost,
// so whatever happens to the invoice, what was delivered stays delivered.

const { seedDemoData } = await import("../../src/core/db/seed");
const { getBusinessDb } = await import("../../src/core/db/business");
const { getSystemDb } = await import("../../src/core/db/system");
const { memberships, users } = await import("../../src/core/db/system-schema");
const { getBusinessTodayIso } = await import("../../src/core/format");
const { addDaysIso } = await import("../../src/core/dates");
const { createSupplier } = await import("../../src/modules/suppliers/supplier-service");
const { createProject } = await import("../../src/modules/projects/project-service");
const { createCustomer } = await import("../../src/modules/customers/customer-service");
const { saveInventoryItem, getInventoryItem } = await import("../../src/modules/inventory/inventory-item-service");
const { saveCurrency, saveExchangeRate } = await import("../../src/modules/currency/exchange-rate");
const { setFinancialLockDate } = await import("../../src/modules/accounting/services/financial-lock-service");
const approvals = await import("../../src/modules/approvals/approval-service");
const quotes = await import("../../src/modules/sales-quotes/quote-service");
const orders = await import("../../src/modules/sales-orders/sales-order-service");
const { orderInvoiceLinesInput } = await import("../../src/modules/sales-orders/order-invoicing");
const invoices = await import("../../src/modules/sales-invoices/invoice-service");
const reissue = await import("../support/reissue");
const { deliveryNoteInvoiceInput } = await import("../../src/modules/sales-invoices/invoice-from-delivery-note");
const { invoiceInputSchema } = await import("../../src/modules/sales-invoices/invoice-input");
const creditNotes = await import("../../src/modules/sales-credit-notes/credit-note-service");
const receipts = await import("../../src/modules/inventory/goods-receipt-service");
const deliveries = await import("../../src/modules/inventory/delivery-note-service");
const formData = await import("../../src/modules/inventory/stock-document-form-data");
const { priceBeforeDiscount } = await import("../../src/modules/documents/engine/order-invoicing-math");
const { getSalesByItem } = await import("../../src/modules/reports/trade-report-service");
const { listDocuments } = await import("../../src/modules/documents/lists/document-list-sources");
const { getDocumentViewData } = await import("../../src/modules/document-templates/document-data-extractor");

const seeded = await seedDemoData();
const businessId = seeded.business.id;
const userId = seeded.admin.id;
const { sqlite } = getBusinessDb(businessId, userId);
const pluck = <T>(sql: string, ...params: unknown[]) => sqlite.prepare(sql).pluck().get(...params) as T;
const idOf = (value: unknown) => (typeof value === "string" ? value : (value as { id: string }).id);
const today = getBusinessTodayIso();
const yesterday = addDaysIso(today, -1);
const INCOME = "acct-sales-4000";
const COGS = "acct-cost-sales-5000";
const INVENTORY = "acct-inventory-1210";
const VAT = pluck<string>("SELECT id FROM tax_codes WHERE rate_basis_points = 500 AND direction IN ('sales','both') AND is_active = 1 LIMIT 1");
const location = pluck<string>("SELECT id FROM inventory_locations WHERE is_active = 1 LIMIT 1");
const newCustomer = (name: string, currency = "AED") => {
  const id = createCustomer(businessId, userId, { name, isActive: true });
  sqlite.prepare("UPDATE customers SET default_currency_code = ? WHERE id = ?").run(currency, id);
  return id;
};
const customerId = newCustomer("Delivery Customer LLC");
const supplierId = idOf(createSupplier(businessId, userId, { name: "Stock Supplier" } as never));
const newProject = (name: string) => idOf(createProject(businessId, userId, { name, code: randomUUID().slice(0, 6), customerId, status: "active" } as never));
const projectId = newProject("Tower");
/** An item with `stock` pieces at 8.00. */
const newItem = (name: string, stock = "100") => {
  const itemId = idOf(saveInventoryItem(businessId, userId, {
    trackStock: true,
    sku: `IFD-${randomUUID().slice(0, 6)}`, name, unitId: pluck<string>("SELECT id FROM units_of_measure LIMIT 1"), salesPrice: "20", purchasePrice: "8",
    salesAccountId: INCOME, inventoryAssetAccountId: INVENTORY, costOfSalesAccountId: COGS, isActive: true,
  } as never));
  receipts.saveGoodsReceipt(businessId, userId, { supplierId, date: addDaysIso(today, -10), locationId: location, lines: [{ itemId, description: "Opening", quantity: stock, unitCost: "8" }] } as never, "post");
  return itemId;
};
saveCurrency(businessId, userId, { code: "USD", name: "US Dollar", symbol: "$", minorUnit: 2, isActive: true } as never);
for (const [rateDate, rateToBase] of [[today, "3.672500"], [yesterday, "3.700000"]]) saveExchangeRate(businessId, userId, { currencyCode: "USD", rateDate, rateToBase, source: "CBUAE", sourceReference: "delivery test" } as never);

type Line = { itemId?: string; description: string; quantity: string; unitPrice?: string; [key: string]: unknown };
const priced = (line: Line) => ({ discountType: "none", discountValue: "0", unitPrice: "12.50", taxCodeId: VAT, ...line });
const newOrder = (lines: Line[], extra: object = {}) => orders.saveSalesOrder(businessId, userId, { customerId, date: today, lines: lines.map(priced), ...extra } as never, "issue");
const newQuote = (lines: Line[], extra: object = {}) => idOf(quotes.saveSalesQuote(businessId, userId, { customerId, date: today, lines: lines.map(priced), ...extra } as never, "issue"));
let clock = Date.parse("2026-01-01T00:00:00.000Z");
/** Two saves can share a millisecond here, never in use: a note is older than its invoice, and than the next note. */
const back = (deliveryId: string) => sqlite.prepare("UPDATE delivery_notes SET created_at = ? WHERE id = ?").run(new Date((clock += 1_000)).toISOString(), deliveryId);
/** Delivers as the form does; `quantities` per offered line, null leaves a line out. */
const deliver = (source: { orderId?: string; quoteId?: string }, quantities: (string | null | undefined)[], extra: object = {}, intent: "draft" | "post" = "post") => {
  const input = formData.newDeliveryNoteInput(businessId, userId, source);
  const deliveryId = deliveries.saveDeliveryNote(businessId, userId, { ...input, locationId: location, lines: input.lines.flatMap((line, index) => (quantities[index] === null ? [] : [{ ...line, quantity: quantities[index] ?? line.quantity }])), ...extra } as never, intent);
  back(deliveryId);
  return deliveryId;
};
const deliverFree = (lines: Line[], extra: object = {}) => {
  const deliveryId = deliveries.saveDeliveryNote(businessId, userId, { customerId, date: today, locationId: location, lines, ...extra } as never, "post");
  back(deliveryId);
  return deliveryId;
};
const prefillOf = (deliveryId: string) => deliveryNoteInvoiceInput(businessId, userId, deliveryId, { rateBasisPoints: 500 });
/** The invoice form as it opens from the note (the page adds the accounts, the default tax code and today's rate). */
const formOf = (deliveryId: string, extra: object = {}) => {
  const { initial, lines } = prefillOf(deliveryId);
  return { ...initial, invoiceDate: today, dueDate: today, lines: lines.map((line) => ({ ...line, salesAccountId: INCOME, taxCodeId: line.taxCodeId || VAT })), ...extra };
};
type Intent = "draft" | "post" | "submit_approval";
const invoiceNote = (deliveryId: string, intent: Intent = "post", extra: object = {}) => invoices.createInvoice(businessId, userId, formOf(deliveryId, extra) as never, intent);
const invoiceOrder = (orderId: string, percentage: string) => {
  const part = orderInvoiceLinesInput(sqlite, orders.getSalesOrder(businessId, userId, orderId)!, { mode: "percentage", value: percentage });
  return invoices.createInvoice(businessId, userId, { customerId, salesOrderId: orderId, invoiceDate: today, dueDate: today, currencyCode: "AED",
    documentDiscountType: part.documentDiscountType, documentDiscountValue: part.documentDiscountValue, lines: part.lines.map((line) => ({ ...line, salesAccountId: INCOME })) } as never, "post");
};
/** A saved invoice edited as its form would save it. */
const inputOf = (invoiceId: string, extra: object = {}) => {
  const { invoice, lines } = invoices.getInvoice(businessId, userId, invoiceId)!;
  return { customerId: invoice.customerId, salesOrderId: invoice.salesOrderId ?? "", quoteId: "", invoiceDate: invoice.invoiceDate, dueDate: invoice.dueDate, currencyCode: invoice.currencyCode,
    lines: lines.map((line) => ({ itemId: line.itemId ?? "", description: line.description, quantity: String(line.quantityMicros / 10_000), unitPrice: (line.unitPriceMinor / 100).toFixed(2), discountType: line.discountType, discountValue: line.discountValue, salesAccountId: INCOME, taxCodeId: line.taxCodeId })), ...extra } as never;
};
const order = (orderId: string) => orders.getSalesOrder(businessId, userId, orderId)!;
const status = (orderId: string) => { const { order: header, invoicing } = order(orderId); return [header.documentStatus, invoicing.status, invoicing.invoicedMinor, invoicing.orderedMinor]; };
const deliveredOn = (orderId: string) => order(orderId).lines.map((line) => line.receivedMicros / 10_000);
const invoiceOf = (invoiceId: string) => invoices.getInvoice(businessId, userId, invoiceId)!;
const amounts = (invoiceId: string) => { const { subtotalMinor, taxMinor, totalMinor } = invoiceOf(invoiceId).invoice; return [subtotalMinor, taxMinor, totalMinor]; };
const linesOf = (deliveryId: string) => prefillOf(deliveryId).lines.map((line) => [line.quantity, line.unitPrice]);
const noticeOf = (deliveryId: string) => prefillOf(deliveryId).notice.replaceAll("\u00a0", " ");
const numberOf = (deliveryId: string) => pluck<string>("SELECT delivery_number FROM delivery_notes WHERE id = ?", deliveryId);
const invoiceNumber = (invoiceId: string) => pluck<string>("SELECT invoice_number FROM sales_invoices WHERE id = ?", invoiceId);
const invoiceOn = (deliveryId: string) => pluck<string | null>("SELECT sales_invoice_id FROM delivery_notes WHERE id = ?", deliveryId);
const orderOf = (deliveryId: string) => pluck<string | null>("SELECT sales_order_id FROM delivery_notes WHERE id = ?", deliveryId);
/** The place on its invoice of the line each note line is linked to. */
const linkedLines = (deliveryId: string) => sqlite.prepare("SELECT il.position FROM delivery_note_lines dl LEFT JOIN sales_invoice_lines il ON il.id = dl.sales_invoice_line_id WHERE dl.delivery_note_id = ? ORDER BY dl.position").pluck().all(deliveryId);
const stockValue = (itemId: string) => pluck<number>("SELECT COALESCE(SUM(value_delta_minor), 0) FROM inventory_movements WHERE item_id = ?", itemId);
const balance = (accountId: string) => pluck<number>("SELECT COALESCE(SUM(debit_minor - credit_minor), 0) FROM journal_lines WHERE account_id = ?", accountId);
const lastActivity = (entityId: string) => pluck<string>("SELECT summary FROM activity_logs WHERE entity_id = ? ORDER BY created_at DESC, rowid DESC LIMIT 1", entityId);
const toDeliver = (itemId: string) => getInventoryItem(businessId, userId, itemId)!.toDeliverMicros / 10_000;
const offered = (deliveryId: string) => {
  const onPage = Boolean(deliveries.getDeliveryNote(businessId, userId, deliveryId)!.delivery.can_be_invoiced);
  assert.equal(Boolean(listDocuments("delivery-note", businessId, userId, { q: numberOf(deliveryId) } as never).rows[0].canBeInvoiced), onPage, "the list and the page agree");
  return onPage;
};
const resave = (deliveryId: string, extra: object = {}) => deliveries.saveDeliveryNote(businessId, userId, { ...deliveries.deliveryNoteToInput(deliveries.getDeliveryNote(businessId, userId, deliveryId)!), ...extra } as never, "post", deliveryId);

afterEach(() => {
  assert.deepEqual(sqlite.pragma("foreign_key_check"), []);
  assert.equal(pluck("SELECT COUNT(*) FROM (SELECT 1 FROM journal_lines GROUP BY journal_entry_id HAVING SUM(debit_minor) <> SUM(credit_minor))"), 0, "every journal balances");
});

test("6 of 10 delivered and invoiced, then the other 4: partly invoiced, then completed; cost comes from the notes only", () => {
  const item = newItem("Valve");
  const [revenue, cost] = [balance(INCOME), balance(COGS)];
  const orderId = newOrder([{ itemId: item, description: "Valve", quantity: "10" }]);
  const first = deliver({ orderId }, ["6"]);
  assert.deepEqual([linesOf(first), noticeOf(first)], [[["6", "12.50"]], ""]);
  const costAfterNote = balance(COGS);
  const before = toDeliver(item);
  const invoiceId = invoiceNote(first);
  assert.deepEqual(amounts(invoiceId), [7_500, 375, 7_875]);
  assert.deepEqual([balance(COGS), stockValue(item), toDeliver(item)], [costAfterNote, 75_200, before], "invoicing moves no stock and delivers nothing");
  assert.deepEqual(status(orderId), ["active", "partly_invoiced", 7_500, 12_500]);
  assert.deepEqual([linkedLines(first), deliveredOn(orderId)], [[0], [6]]);
  assert.deepEqual(invoiceOf(invoiceId).lines.map((line) => line.remainingToDeliverMicros), [0]);
  assert.deepEqual(formData.deliverableLines(businessId, userId, { invoiceId }), [], "New delivery note has nothing to offer");
  assert.equal(lastActivity(first), `Added delivery note ${numberOf(first)} to sales invoice ${invoiceNumber(invoiceId)}`);

  const second = deliver({ orderId }, []);
  assert.deepEqual(linesOf(second), [["4", "12.50"]]);
  assert.deepEqual(amounts(invoiceNote(second)), [5_000, 250, 5_250]);
  assert.deepEqual(status(orderId), ["completed", "invoiced", 12_500, 12_500]);
  assert.deepEqual([revenue - balance(INCOME), balance(COGS) - cost, stockValue(item)], [12_500, 8_000, 72_000]);
});

test("an advance invoice first: the agreed price less what is invoiced, also when that advance was re-issued", () => {
  const item = newItem("Pump");
  const orderId = newOrder([{ itemId: item, description: "Pump", quantity: "10", unitPrice: "100" }]);
  const advance = invoiceOrder(orderId, "50");
  const all = deliver({ orderId }, []);
  assert.deepEqual([linesOf(all), noticeOf(all)], [[["10", "100.00"]], `${order(orderId).order.orderNumber}: AED 500.00 of these goods is already invoiced on ${invoiceNumber(advance)}.`]);
  invoiceNote(all);
  assert.deepEqual(status(orderId), ["completed", "invoiced", 100_000, 100_000]);

  // In parts, the advance comes off the last goods.
  const parts = newOrder([{ itemId: item, description: "Pump", quantity: "10", unitPrice: "100" }]);
  const partsAdvance = invoiceOrder(parts, "50");
  const first = deliver({ orderId: parts }, ["4"]);
  assert.deepEqual([linesOf(first), noticeOf(first)], [[["4", "100.00"]], ""]);
  invoiceNote(first);
  const last = deliver({ orderId: parts }, []);
  assert.equal(noticeOf(last), `${order(parts).order.orderNumber}: AED 500.00 of these goods is already invoiced on ${invoiceNumber(partsAdvance)}.`, "the advance, not the first note's own invoice");
  assert.equal(amounts(invoiceNote(last))[0], 10_000);
  assert.deepEqual(status(parts), ["completed", "invoiced", 100_000, 100_000]);
  // Two orders of 10, each invoiced as an advance and the goods: 20 pumps, not 30.
  const sold = getSalesByItem(businessId, userId, { itemId: item }).items[0];
  assert.deepEqual([sold.quantityMicros, sold.netMinor, sold.averageMinor], [200_000, 200_000, 10_000]);

  // Credited in full and re-issued, it counts once.
  const again = newOrder([{ itemId: item, description: "Pump", quantity: "10", unitPrice: "100" }]);
  const original = invoiceOrder(again, "50");
  setFinancialLockDate(businessId, userId, yesterday);
  try {
    sqlite.prepare("UPDATE sales_invoices SET invoice_date = ? WHERE id = ?").run(yesterday, original);
    const { newInvoiceId, method } = reissue.reissueInvoice(businessId, userId, original, "Wrong PO");
    assert.equal(method, "credit_note");
    invoices.postInvoice(businessId, userId, newInvoiceId);
  } finally {
    setFinancialLockDate(businessId, userId, null);
  }
  assert.deepEqual(linesOf(deliver({ orderId: again }, [])), [["10", "100.00"]]);
});

test("above the order: 12 of 10 are invoiced as 12", () => {
  const item = newItem("Bolt");
  const orderId = newOrder([{ itemId: item, description: "Bolt", quantity: "10" }]);
  const deliveryId = deliver({ orderId }, ["12"]);
  assert.equal(amounts(invoiceNote(deliveryId))[0], 15_000);
  assert.deepEqual([order(orderId).invoicing.aboveOrderMinor, order(orderId).fulfilment.surplusMicros], [2_500, 20_000]);
});

test("one item at two prices: each note its own price whichever is invoiced first, and a line over both is split", () => {
  const item = newItem("Cable");
  const twoPrices = () => newOrder([{ itemId: item, description: "Cable", quantity: "5", unitPrice: "10" }, { itemId: item, description: "Cable", quantity: "5", unitPrice: "12" }]);
  const notes = (orderId: string) => ["5", "5"].map((quantity) => deliverFree([{ itemId: item, description: "Cable", quantity }], { salesOrderId: orderId }));
  for (const firstInvoiced of [0, 1]) {
    const orderId = twoPrices();
    const both = notes(orderId);
    const prices = [["5", "10.00"], ["5", "12.00"]];
    for (const index of [firstInvoiced, 1 - firstInvoiced]) {
      assert.deepEqual(linesOf(both[index]), [prices[index]]);
      invoiceNote(both[index]);
    }
    assert.deepEqual(status(orderId), ["completed", "invoiced", 11_000, 11_000]);
  }

  // One note line of 7: 5 at 10.00 and 2 at 12.00.
  const orderId = twoPrices();
  const seven = deliverFree([{ itemId: item, description: "Cable", quantity: "7" }], { salesOrderId: orderId });
  assert.deepEqual(linesOf(seven), [["5", "10.00"], ["2", "12.00"]]);
  const invoiceId = invoiceNote(seven);
  assert.equal(amounts(invoiceId)[0], 7_400);
  assert.deepEqual(invoiceOf(invoiceId).lines.map((line) => line.remainingToDeliverMicros), [0, 0]);
  assert.deepEqual(getInventoryItem(businessId, userId, item)!.sales.filter((row) => row.id === invoiceId).map((row) => row.delivered_micros), [50_000, 20_000], "the item page too");
  const rest = deliverFree([{ itemId: item, description: "Cable", quantity: "4" }], { salesOrderId: orderId });
  assert.deepEqual(linesOf(rest), [["4", "12.00"]], "one more than ordered stays at the last price");
  // The date decides, not when a note was entered.
  const dated = twoPrices();
  const [last, first] = [today, yesterday].map((date) => deliverFree([{ itemId: item, description: "Cable", quantity: "5" }], { salesOrderId: dated, date, updatesStock: false }));
  assert.deepEqual([linesOf(last), linesOf(first)], [[["5", "12.00"]], [["5", "10.00"]]]);

  // The wording tells the lines apart where it can.
  const worded = newOrder([{ itemId: item, description: "Cable, red", quantity: "5", unitPrice: "10" }, { itemId: item, description: "Cable, blue", quantity: "5", unitPrice: "12" }]);
  assert.deepEqual(linesOf(deliverFree([{ itemId: item, description: "Cable, blue", quantity: "5" }], { salesOrderId: worded })), [["5", "12.00"]]);
  assert.deepEqual(linesOf(deliverFree([{ itemId: item, description: "Cable, any", quantity: "5" }], { salesOrderId: worded })), [["5", "10.00"]], "blue is taken");
});

test("one item at two prices after an advance: the invoices end on the order's amount, and no fil is invoiced on its own", () => {
  const item = newItem("Two prices", "1000");
  const run = (lines: Line[], advance: string, quantities: (string | null)[][], extra: object = {}, order_ = [0, 1, 2]) => {
    const orderId = newOrder(lines.map((line) => ({ itemId: item, ...line })), extra);
    invoiceOrder(orderId, advance);
    const notes = quantities.map((part) => deliver({ orderId }, part));
    for (const index of order_) if (notes[index] && prefillOf(notes[index]).lines.length) invoiceNote(notes[index]);
    const [state, , invoiced, ordered] = status(orderId);
    assert.deepEqual([state, invoiced], ["completed", ordered], JSON.stringify([lines, quantities, order_]));
  };
  const [dear, cheap] = [{ description: "Dear", quantity: "3", unitPrice: "99.99" }, { description: "Cheap", quantity: "10", unitPrice: "7.35", discountType: "percentage", discountValue: "7.5" }];
  // It ended 71.69 above, and 7.95 below.
  run([dear, cheap], "50", [["1", null], []]);
  run([{ description: "A", quantity: "5", unitPrice: "12" }, { description: "B", quantity: "10", unitPrice: "7.35" }], "50", [[null, "8"], ["3"], []]);
  // Whichever is invoiced first: goods an advance covers in full are off their invoice, and still came.
  run([{ description: "A", quantity: "5", unitPrice: "10" }, { description: "B", quantity: "10", unitPrice: "33.33" }], "50", [["2", "4"], []], { documentDiscountType: "fixed", documentDiscountValue: "2" }, [1, 0]);
  // One line, where rounding left 0.01 for the last unit.
  run([{ description: "A", quantity: "3", unitPrice: "10", discountType: "percentage", discountValue: "7.5" }], "50", [["1"], ["1"], []], { documentDiscountType: "percentage", documentDiscountValue: "5" });
});

test("thirds land on the order's amount to the fil; prices including VAT and discounts follow the order", () => {
  const item = newItem("Panel");
  const orderId = newOrder([{ itemId: item, description: "Panel", quantity: "3", unitPrice: "33.33" }], { documentDiscountType: "fixed", documentDiscountValue: "10" });
  assert.deepEqual([1, 2, 3].map(() => amounts(invoiceNote(deliver({ orderId }, ["1"])))[0]), [3_000, 3_000, 2_999]);
  assert.deepEqual(status(orderId), ["completed", "invoiced", 8_999, 8_999]);

  const inclusive = newOrder([{ itemId: item, description: "Panel", quantity: "2", unitPrice: "105" }], { amountsIncludeTax: true });
  const half = deliver({ orderId: inclusive }, ["1"]);
  assert.equal(formOf(half).amountsIncludeTax, true);
  assert.deepEqual(amounts(invoiceNote(half)), [10_000, 500, 10_500]);

  // Free text at a fraction of a unit, at a price per unit.
  const hours = newOrder([{ description: "Fitting", quantity: "10", unitPrice: "80", discountType: "percentage", discountValue: "12.5" }]);
  const fraction = deliver({ orderId: hours }, ["2.5"]);
  assert.deepEqual(linesOf(fraction), [["2.5", "80.00"]]);
  assert.equal(amounts(invoiceNote(fraction))[0], 17_500);
});

test("without an order: the note's price, else the item's, else 0.00 in another currency", () => {
  const item = newItem("Loose");
  const deliveryId = deliverFree([{ itemId: item, description: "Loose", quantity: "2", unitPrice: "11.40" }, { itemId: item, description: "", quantity: "1" }, { description: "Pallet", quantity: "1" }], { subject: "Site B", projectId, reference: "PO-9" });
  const prefill = prefillOf(deliveryId);
  assert.deepEqual(prefill.lines.map((line) => [line.description, line.quantity, line.unitPrice, line.taxCodeId]), [["Loose", "2", "11.40", ""], ["Loose", "1", "20.00", ""], ["Pallet", "1", "0.00", ""]], "a line without a text takes the item's name");
  const { initial } = prefill;
  assert.deepEqual([initial.amountsIncludeTax, initial.currencyCode, initial.salesOrderId, initial.quoteId, initial.subject, initial.projectId, initial.reference], [false, "AED", "", "", "Site B", projectId, "PO-9"]);
  assert.equal("termsSections" in initial, false, "the form's own terms");
  assert.equal(amounts(invoiceNote(deliveryId))[0], 4_280);

  // No price anywhere: whether prices include VAT is the form's default.
  assert.equal("amountsIncludeTax" in prefillOf(deliverFree([{ itemId: item, description: "Loose", quantity: "1" }])).initial, false);
  const dollars = deliverFree([{ itemId: item, description: "Loose", quantity: "1" }], { customerId: newCustomer("Dollar Customer Inc", "USD") });
  assert.deepEqual([linesOf(dollars), prefillOf(dollars).initial.currencyCode], [[["1", "0.00"]], "USD"]);
});

test("a USD order: its prices, never its rate", () => {
  const usd = newCustomer("Export Buyer Inc", "USD");
  const item = newItem("Export");
  const orderId = newOrder([{ itemId: item, description: "Export", quantity: "2", unitPrice: "10" }], { customerId: usd, currencyCode: "USD", exchangeRateToBase: "3.700000", exchangeRateDate: yesterday, exchangeRateSource: "CBUAE" });
  const deliveryId = deliver({ orderId }, []);
  const form = formOf(deliveryId);
  assert.deepEqual([form.currencyCode, form.exchangeRateToBase, form.exchangeRateDate, form.lines[0].unitPrice], ["USD", "", "", "10.00"]);
  const invoiceId = invoiceNote(deliveryId, "post", { exchangeRateToBase: "3.672500", exchangeRateDate: today, exchangeRateSource: "CBUAE" });
  assert.equal(invoiceOf(invoiceId).invoice.baseSubtotalMinor, 7_345);
});

test("a line that is not on the order, at the note's own price, is not discounted twice", () => {
  const item = newItem("Discounted");
  const extra = newItem("Extra");
  const orderId = newOrder([{ itemId: item, description: "Discounted", quantity: "2", unitPrice: "100" }], { documentDiscountType: "percentage", documentDiscountValue: "10" });
  const deliveryId = deliverFree([{ itemId: item, description: "Discounted", quantity: "2" }, { itemId: extra, description: "Extra", quantity: "3", unitPrice: "11.40" }], { salesOrderId: orderId });
  assert.deepEqual(linesOf(deliveryId)[0], ["2", "100.00"]);
  // 180.00 for the order's line, and 3 x 11.40.
  assert.equal(amounts(invoiceNote(deliveryId))[0], 18_000 + 3_420);

  // The item's sales price is a list price: the order's discount applies.
  const listed = deliverFree([{ itemId: item, description: "Discounted", quantity: "1" }, { itemId: extra, description: "Extra", quantity: "1" }], { salesOrderId: newOrder([{ itemId: item, description: "Discounted", quantity: "1", unitPrice: "100" }], { documentDiscountType: "percentage", documentDiscountValue: "10" }) });
  assert.equal(amounts(invoiceNote(listed))[0], 9_000 + 1_800);

  // Whatever the quantity, price and percentage, the line comes to the same amount after the discount.
  for (const [quantityMicros, price, percentage] of [[30_000, 1_140, "10"], [70_000, 333, "12.5"], [12_345, 9_999, "7"], [10_000, 1, "50"], [30_000, 0, "10"], [10_000, 500, "0"], [10_000, 500, "100"]] as const) {
    const choice = priceBeforeDiscount(quantityMicros, price, percentage, 2);
    const base = Math.round((choice.unitPriceMinor * quantityMicros) / 10_000) - Math.round(Number(choice.discountType === "fixed" ? choice.discountValue : 0) * 100);
    const kept = Number(percentage) === 100 ? 1 : 1 - Number(percentage) / 100;
    assert.equal(Math.round(base * kept), Math.round((price * quantityMicros) / 10_000), `${quantityMicros} x ${price} less ${percentage}%`);
  }
});

test("an order with prices including VAT: a line that is not on it takes the note's price with VAT", () => {
  const item = newItem("Inclusive");
  const extra = newItem("Extra inclusive");
  const lines = [{ itemId: item, description: "Inclusive", quantity: "1" }, { itemId: extra, description: "Extra", quantity: "7", unitPrice: "3.33" }, { description: "Pallet", quantity: "1", unitPrice: "4" }];
  const orderOf_ = (discount: object) => newOrder([{ itemId: item, description: "Inclusive", quantity: "1", unitPrice: "105" }], { amountsIncludeTax: true, ...discount });
  const deliveryId = deliverFree(lines, { salesOrderId: orderOf_({}) });
  assert.deepEqual([linesOf(deliveryId)[0], linesOf(deliveryId)[2]], [["1", "105.00"], ["1", "4.20"]]);
  // 100.00, 23.31 and 4.00 before VAT.
  assert.equal(amounts(invoiceNote(deliveryId))[0], 12_731);
  const discounted = deliverFree(lines, { salesOrderId: orderOf_({ documentDiscountType: "percentage", documentDiscountValue: "10" }) });
  assert.equal(amounts(invoiceNote(discounted))[0], 9_000 + 2_331 + 400);
});

test("a quote's prices, and a notice when it is already invoiced, also through an order", () => {
  const item = newItem("Quoted");
  const line = { itemId: item, description: "Quoted", quantity: "4", unitPrice: "25", discountType: "percentage", discountValue: "10" };
  const quoteId = newQuote([line], { subject: "Offer" });
  const deliveryId = deliver({ quoteId }, ["1"]);
  const prefill = prefillOf(deliveryId);
  assert.deepEqual([prefill.lines[0].unitPrice, prefill.lines[0].discountValue, prefill.initial.quoteId, prefill.initial.subject, prefill.notice], ["25.00", "10", quoteId, "Offer", ""]);
  const direct = invoiceNote(deliveryId);
  const next = deliver({ quoteId }, ["1"]);
  assert.equal(noticeOf(next), `${pluck("SELECT quote_number FROM sales_quotes WHERE id = ?", quoteId)} is already on sales invoice ${invoiceNumber(direct)}.`);

  const converted = newQuote([line]);
  const loose = deliver({ quoteId: converted }, ["1"]);
  const orderId = newOrder([line], { salesQuoteId: converted });
  const throughOrder = invoiceOrder(orderId, "100");
  assert.deepEqual([noticeOf(loose), formOf(loose).salesOrderId], [`${order(orderId).order.orderNumber}: fully invoiced on ${invoiceNumber(throughOrder)}, so this invoice is above the order.`, orderId], "it belongs to the quote's order");

  // Replaced by a revision, the quote keeps its prices but can't be linked any more.
  const old = newQuote([line]);
  const fromOld = deliver({ quoteId: old }, ["1"]);
  sqlite.prepare("UPDATE sales_quotes SET document_status = 'superseded', is_latest_revision = 0 WHERE id = ?").run(old);
  assert.deepEqual([linesOf(fromOld), formOf(fromOld).quoteId], [[["1", "25.00"]], ""]);
  invoiceNote(fromOld);
});

test("an order invoiced before its goods went out: nothing is offered twice, and the invoice is named", () => {
  const item = newItem("Invoiced first");
  const orderId = newOrder([{ itemId: item, description: "Invoiced first", quantity: "2" }]);
  const invoiceId = invoiceOrder(orderId, "100");
  const prefill = prefillOf(deliver({ orderId }, []));
  assert.deepEqual([prefill.lines, prefill.notice], [[], `${order(orderId).order.orderNumber}: fully invoiced on ${invoiceNumber(invoiceId)}, so this invoice is above the order.`]);

  // Only this line is invoiced: the other one is still open on the order.
  const other = newItem("Not invoiced");
  const half = newOrder([{ itemId: item, description: "Invoiced first", quantity: "2" }, { itemId: other, description: "Not invoiced", quantity: "2" }]);
  const first = invoices.createInvoice(businessId, userId, { customerId, salesOrderId: half, invoiceDate: today, dueDate: today, currencyCode: "AED", lines: [{ ...priced({ itemId: item, description: "Invoiced first", quantity: "2" }), salesAccountId: INCOME }] } as never, "post");
  assert.equal(noticeOf(deliver({ orderId: half }, [undefined, null])), `${order(half).order.orderNumber}: these goods are already invoiced on ${invoiceNumber(first)}.`);
});

test("free text and 'Update stock' off: links only, no journal from the note", () => {
  const item = newItem("Unstocked");
  const orderId = newOrder([{ description: "Scaffold", quantity: "4", unitPrice: "50" }, { itemId: item, description: "Unstocked", quantity: "2" }]);
  const deliveryId = deliver({ orderId }, ["1", "2"], { updatesStock: false });
  invoiceNote(deliveryId);
  assert.deepEqual([linkedLines(deliveryId), stockValue(item), pluck("SELECT COUNT(*) FROM journal_entries WHERE source_id = ?", deliveryId)], [[0, 1], 80_000, 0]);
});

test("a draft: edited, the note saved again, deleted, posted, and its number stays off the note's PDF until then", () => {
  const item = newItem("Fan");
  const orderId = newOrder([{ itemId: item, description: "Fan", quantity: "2" }]);
  const deliveryId = deliver({ orderId }, []);
  const draft = invoiceNote(deliveryId, "draft");
  assert.deepEqual([invoiceOn(deliveryId), offered(deliveryId)], [draft, false]);
  invoices.updateInvoice(businessId, userId, draft, inputOf(draft, { reference: "Again" }), "draft");
  resave(deliveryId, { notes: "Signed by the guard" });
  assert.deepEqual([invoiceOn(deliveryId), linkedLines(deliveryId), stockValue(item)], [draft, [0], 78_400]);

  const number = invoiceNumber(draft);
  invoices.deleteInvoice(businessId, userId, draft);
  assert.deepEqual([invoiceOn(deliveryId), linkedLines(deliveryId), stockValue(item), offered(deliveryId)], [null, [null], 78_400, true]);
  assert.equal(lastActivity(deliveryId), `Took delivery note ${numberOf(deliveryId)} off deleted draft sales invoice ${number}`);

  const printed = (text: string) => JSON.stringify(getDocumentViewData(businessId, userId, "Demo", "AED", "delivery-note", deliveryId).data).includes(text);
  const invoiceId = invoiceNote(deliveryId, "draft");
  assert.equal(printed(invoiceNumber(invoiceId)), false);
  assert.deepEqual(invoices.batchPostInvoices(businessId, userId, [invoiceId]).errors, []);
  assert.equal(printed(invoiceNumber(invoiceId)), true);
  assert.deepEqual([linkedLines(deliveryId), status(orderId)[0]], [[0], "completed"]);
});

approvalTest("approval: the link waits with the invoice; approved it posts, returned to draft and deleted it frees the note", () => {
  const item = newItem("Approved");
  const submit = () => {
    const deliveryId = deliver({ orderId: newOrder([{ itemId: item, description: "Approved", quantity: "1" }]) }, []);
    const invoiceId = invoiceNote(deliveryId, "submit_approval");
    return { deliveryId, invoiceId, request: approvals.getLatestApprovalForEntity(businessId, userId, "sales_invoice", invoiceId)! };
  };
  const first = submit();
  assert.throws(() => prefillOf(first.deliveryId), { message: `Delivery note ${numberOf(first.deliveryId)} is already on sales invoice ${invoiceNumber(first.invoiceId)}.` });
  resave(first.deliveryId);
  sqlite.prepare("UPDATE approval_requests SET requested_by = 'someone-else' WHERE id = ?").run(first.request.id);
  approvals.approveDocumentRequest(businessId, userId, first.request.id);
  assert.deepEqual([invoiceOf(first.invoiceId).invoice.documentStatus, invoiceOn(first.deliveryId), linkedLines(first.deliveryId)], ["posted", first.invoiceId, [0]]);

  const second = submit();
  invoices.revertSalesInvoiceToDraft(businessId, userId, second.invoiceId);
  invoices.deleteInvoice(businessId, userId, second.invoiceId);
  assert.equal(invoiceOn(second.deliveryId), null);
});

test("posted: its price can be corrected, cost and stock stay, and a split line is delivered as a whole", () => {
  const item = newItem("Repriced");
  const deliveryId = deliver({ orderId: newOrder([{ itemId: item, description: "Repriced", quantity: "6" }]) }, []);
  const invoiceId = invoiceNote(deliveryId);
  const [revenue, cost, stock] = [balance(INCOME), balance(COGS), stockValue(item)];
  assert.equal(invoiceOf(invoiceId).editLock, null);
  const [line] = formOf(deliver({ orderId: newOrder([{ itemId: item, description: "Repriced", quantity: "6", unitPrice: "13" }]) }, [], { updatesStock: false })).lines;
  invoices.updateInvoice(businessId, userId, invoiceId, inputOf(invoiceId, { lines: [line] }), "post");
  assert.deepEqual([revenue - balance(INCOME), balance(COGS), stockValue(item), linkedLines(deliveryId)], [300, cost, stock, [0]]);

  invoices.updateInvoice(businessId, userId, invoiceId, inputOf(invoiceId, { lines: [{ ...line, quantity: "4" }, { ...line, quantity: "2" }] }), "post");
  assert.deepEqual(invoiceOf(invoiceId).lines.map((entry) => entry.deliveredMicros), [40_000, 20_000]);
  assert.deepEqual(formData.deliverableLines(businessId, userId, { invoiceId }), []);
});

test("voided: the goods stay delivered, on the order too, and can be invoiced again", () => {
  const item = newItem("Voided");
  const orderId = newOrder([{ itemId: item, description: "Voided", quantity: "3" }]);
  const deliveryId = deliver({ orderId }, []);
  const [cost, stock] = [balance(COGS), stockValue(item)];
  const invoiceId = invoiceNote(deliveryId);
  assert.equal(reissue.canVoidInvoice(businessId, userId, invoiceId), true);
  invoices.voidInvoice(businessId, userId, invoiceId);
  assert.equal(lastActivity(deliveryId), `Took delivery note ${numberOf(deliveryId)} off cancelled sales invoice ${invoiceNumber(invoiceId)}`);
  assert.deepEqual([balance(COGS), stockValue(item), status(orderId)[0], deliveredOn(orderId), offered(deliveryId)], [cost, stock, "active", [3], true]);
  invoiceNote(deliveryId);
  assert.equal(status(orderId)[0], "completed");

  // A note without an order of its own counted on the invoice's order. It stays there, voided or deleted.
  for (const intent of ["post", "draft"] as const) {
    const other = newOrder([{ itemId: item, description: "Voided", quantity: "3" }]);
    const loose = deliverFree([{ itemId: item, description: "Voided", quantity: "3" }]);
    const itsInvoice = invoiceNote(loose, intent, { salesOrderId: other });
    assert.deepEqual([orderOf(loose), deliveredOn(other)], [null, [3]]);
    if (intent === "post") invoices.voidInvoice(businessId, userId, itsInvoice);
    else invoices.deleteInvoice(businessId, userId, itsInvoice);
    assert.deepEqual([orderOf(loose), deliveredOn(other)], [other, [3]]);
  }
});

test("a note made from the invoice still locks its edit and blocks its void", () => {
  const item = newItem("Lamp");
  const invoiceId = invoiceOrder(newOrder([{ itemId: item, description: "Lamp", quantity: "1" }]), "100");
  const input = formData.newDeliveryNoteInput(businessId, userId, { invoiceId });
  const deliveryId = deliveries.saveDeliveryNote(businessId, userId, { ...input, locationId: location }, "post");
  assert.match(invoiceOf(invoiceId).editLock!.text, /cancel the delivery note first/);
  assert.throws(() => invoices.voidInvoice(businessId, userId, invoiceId), { message: `Delivery note ${numberOf(deliveryId)} moved stock for this sales invoice. Cancel the delivery note first.` });
  assert.equal(reissue.canVoidInvoice(businessId, userId, invoiceId), false);

  // Re-issued with a credit note, the copy takes it, line for line.
  const { newInvoiceId, method } = reissue.reissueInvoice(businessId, userId, invoiceId, "Wrong address");
  assert.deepEqual([method, invoiceOn(deliveryId), linkedLines(deliveryId)], ["credit_note", newInvoiceId, [0]]);
  assert.equal(lastActivity(deliveryId), `Moved delivery note ${numberOf(deliveryId)} from sales invoice ${invoiceNumber(invoiceId)} to its corrected copy ${invoiceNumber(newInvoiceId)}`);
});

test("re-issued: every note goes to the copy, drafts too, and what is to deliver stays the same", () => {
  const [a, b] = [newItem("First"), newItem("Second")];
  const lines = [{ itemId: a, description: "First", quantity: "5" }, { itemId: b, description: "Second", quantity: "2" }];
  const deliveryId = deliverFree([{ itemId: b, description: "Second", quantity: "2", unitPrice: "3" }, { itemId: a, description: "First", quantity: "5", unitPrice: "4" }]);
  const invoiceId = invoiceNote(deliveryId, "post", { lines: lines.map((line) => ({ ...priced({ ...line, quantity: line.itemId === a ? "8" : "2" }), salesAccountId: INCOME })) });
  const draftNote = deliveries.saveDeliveryNote(businessId, userId, { ...formData.newDeliveryNoteInput(businessId, userId, { invoiceId }), locationId: location }, "draft");
  back(draftNote);
  const voided = deliverFree([{ itemId: a, description: "First", quantity: "1" }]);
  sqlite.prepare("UPDATE delivery_notes SET sales_invoice_id = ? WHERE id = ?").run(invoiceId, voided);
  deliveries.voidDeliveryNote(businessId, userId, voided);
  const before = [toDeliver(a), toDeliver(b)];
  assert.deepEqual([linkedLines(deliveryId), before], [[1, 0], [3, 0]]);

  const { newInvoiceId, method } = reissue.reissueInvoice(businessId, userId, invoiceId, "New PO number");
  assert.equal(method, "void", "older notes are no reason for a credit note");
  assert.deepEqual([invoiceOn(deliveryId), invoiceOn(draftNote), invoiceOn(voided)], [newInvoiceId, newInvoiceId, invoiceId]);
  assert.deepEqual([linkedLines(deliveryId), linkedLines(draftNote), offered(deliveryId)], [[1, 0], [0], false]);
  invoices.postInvoice(businessId, userId, newInvoiceId);
  assert.deepEqual([toDeliver(a), toDeliver(b)], before);
  resave(draftNote);
  assert.deepEqual([toDeliver(a), toDeliver(b)], [0, 0]);

  // The copy of a note's invoice deleted: the note is free again.
  const single = deliverFree([{ itemId: a, description: "First", quantity: "1" }]);
  const copy = reissue.reissueInvoice(businessId, userId, invoiceNote(single), "Again").newInvoiceId;
  invoices.deleteInvoice(businessId, userId, copy);
  assert.deepEqual([invoiceOn(single), offered(single)], [null, true]);

  // Without an order of its own, on an invoice that had one.
  const orderId = newOrder([{ itemId: a, description: "First", quantity: "2" }]);
  const loose = deliverFree([{ itemId: a, description: "First", quantity: "2" }]);
  reissue.reissueInvoice(businessId, userId, invoiceNote(loose, "post", { salesOrderId: orderId }), "Again");
  assert.deepEqual([orderOf(loose), deliveredOn(orderId)], [orderId, [2]]);
});

/** Re-issues with a credit note: the original's date is in a closed period. */
const reissueWithCreditNote = (invoiceId: string) => {
  setFinancialLockDate(businessId, userId, yesterday);
  try {
    sqlite.prepare("UPDATE sales_invoices SET invoice_date = ? WHERE id = ?").run(yesterday, invoiceId);
    const { newInvoiceId, creditNoteId } = reissue.reissueInvoice(businessId, userId, invoiceId, "Wrong details");
    return { copy: newInvoiceId, creditNoteId: creditNoteId! };
  } finally {
    setFinancialLockDate(businessId, userId, null);
  }
};

test("a credit-note re-issue undone: the original has its notes again, so the goods can't be invoiced twice", () => {
  const [a, b] = [newItem("Undone"), newItem("Undone too")];
  for (const undo of ["delete", "void", "void a second copy"] as const) {
    const deliveryId = deliverFree([{ itemId: b, description: "Undone too", quantity: "2", unitPrice: "3" }, { itemId: a, description: "Undone", quantity: "1", unitPrice: "100" }]);
    const original = invoiceNote(deliveryId);
    const { copy, creditNoteId } = reissueWithCreditNote(original);
    assert.equal(invoiceOn(deliveryId), copy);
    let last = copy;
    if (undo !== "delete") invoices.postInvoice(businessId, userId, copy);
    if (undo === "void a second copy") {
      last = reissue.reissueInvoice(businessId, userId, copy, "Again").newInvoiceId;
      assert.equal(pluck("SELECT document_status FROM sales_invoices WHERE id = ?", copy), "void");
      invoices.postInvoice(businessId, userId, last);
    }
    const lastNumber = invoiceNumber(last);
    if (undo === "delete") invoices.deleteInvoice(businessId, userId, last);
    else invoices.voidInvoice(businessId, userId, last);
    assert.equal(lastActivity(deliveryId), `Moved delivery note ${numberOf(deliveryId)} back to sales invoice ${invoiceNumber(original)} from its ${undo === "delete" ? "deleted" : "cancelled"} corrected copy ${lastNumber}`);
    assert.deepEqual([invoiceOn(deliveryId), linkedLines(deliveryId), offered(deliveryId)], [original, [0, 1], false]);
    creditNotes.voidCreditNote(businessId, userId, creditNoteId);
    assert.deepEqual([offered(deliveryId), toDeliver(a), toDeliver(b)], [false, 0, 0]);
    assert.throws(() => prefillOf(deliveryId), /already on sales invoice/);
    // It can be re-issued again, and the note goes along again.
    assert.equal(invoiceOn(deliveryId), original);
    assert.equal(reissueWithCreditNote(original).copy, invoiceOn(deliveryId));
  }

  // A note made from the invoice locks it again.
  const orderId = newOrder([{ itemId: a, description: "Undone", quantity: "2" }]);
  const original = invoiceOrder(orderId, "100");
  const deliveryId = deliveries.saveDeliveryNote(businessId, userId, { ...formData.newDeliveryNoteInput(businessId, userId, { invoiceId: original }), locationId: location }, "post");
  const { newInvoiceId, creditNoteId } = reissue.reissueInvoice(businessId, userId, original, "Again");
  sqlite.prepare("UPDATE delivery_notes SET created_at = (SELECT created_at FROM sales_invoices WHERE id = ?) WHERE id = ?").run(original, deliveryId);
  sqlite.prepare("UPDATE sales_invoices SET created_at = '2999-01-01' WHERE id = ?").run(newInvoiceId);
  invoices.deleteInvoice(businessId, userId, newInvoiceId);
  creditNotes.voidCreditNote(businessId, userId, creditNoteId!);
  assert.deepEqual([invoiceOn(deliveryId), deliveredOn(orderId), toDeliver(a), reissue.canVoidInvoice(businessId, userId, original)], [original, [2], 0, false]);
  assert.match(invoiceOf(original).editLock!.text, /cancel the delivery note first/);
});

test("a re-issue for another customer or order: its notes go back to the credited original", () => {
  const item = newItem("Wrong party");
  const other = newCustomer("The right customer");
  const orderId = newOrder([{ itemId: item, description: "Wrong party", quantity: "2" }]);
  const otherOrder = newOrder([{ itemId: item, description: "Wrong party", quantity: "2" }]);
  for (const [change, moves] of [[{ customerId: other, salesOrderId: "" }, true], [{ salesOrderId: otherOrder }, true], [{ salesOrderId: "" }, false], [{ reference: "PO-1" }, false]] as const) {
    const deliveryId = deliver({ orderId }, ["1"]);
    const original = invoiceNote(deliveryId);
    const { copy } = reissueWithCreditNote(original);
    invoices.updateInvoice(businessId, userId, copy, inputOf(copy, change), "draft");
    assert.deepEqual([invoiceOn(deliveryId), linkedLines(deliveryId), orderOf(deliveryId), offered(deliveryId)], [moves ? original : copy, [0], orderId, false]);
    if (moves) assert.equal(lastActivity(deliveryId), `Moved delivery note ${numberOf(deliveryId)} back to sales invoice ${invoiceNumber(original)}: its corrected copy ${invoiceNumber(copy)} is for another customer or order`);
    invoices.deleteInvoice(businessId, userId, copy);
    assert.equal(invoiceOn(deliveryId), original);
    deliveries.voidDeliveryNote(businessId, userId, deliveryId);
  }

  // The original is void: nothing has the note but the copy, so it stays refused.
  const deliveryId = deliver({ orderId }, ["1"]);
  const copy = reissue.reissueInvoice(businessId, userId, invoiceNote(deliveryId), "Wrong customer").newInvoiceId;
  assert.throws(() => invoices.updateInvoice(businessId, userId, copy, inputOf(copy, { customerId: other, salesOrderId: "" }), "draft"), /Cannot change the customer/);
  assert.equal(invoiceOn(deliveryId), copy);
});

test("credited in full or in part, or re-issued before notes went along: not offered", () => {
  const item = newItem("Credited");
  const deliveryId = deliver({ orderId: newOrder([{ itemId: item, description: "Credited", quantity: "1", unitPrice: "100" }]) }, []);
  const invoiceId = invoiceNote(deliveryId);
  creditNotes.cancelInvoiceWithCreditNote(businessId, userId, invoiceId);
  assert.equal(offered(deliveryId), false);
  const refusal = `Delivery note ${numberOf(deliveryId)} is already on sales invoice ${invoiceNumber(invoiceId)}`;
  assert.throws(() => prefillOf(deliveryId), { message: `${refusal}. That invoice is cancelled: make a corrected copy of it with Refund or cancel.` });

  // As re-issues left it until now: the note on the credited original, the copy without it.
  const copy = invoices.duplicateInvoice(businessId, userId, invoiceId, { replacesInvoiceId: invoiceId });
  assert.equal(offered(deliveryId), false);
  assert.throws(() => prefillOf(deliveryId), { message: `${refusal}, which has a corrected copy, ${invoiceNumber(copy)}.` });
});

test("refusals: draft, void, other customer, other order, two tabs, inactive records", () => {
  const item = newItem("Refused");
  const open = (deliveryId: string) => () => prefillOf(deliveryId);
  const orderId = newOrder([{ itemId: item, description: "Refused", quantity: "5" }]);
  const draft = deliver({ orderId }, ["1"], {}, "draft");
  assert.throws(open(draft), { message: `Post delivery note ${numberOf(draft)} first.` });
  const voided = deliver({ orderId }, ["1"]);
  deliveries.voidDeliveryNote(businessId, userId, voided);
  assert.throws(open(voided), { message: `Delivery note ${numberOf(voided)} is cancelled.` });
  assert.throws(open(randomUUID()), { message: "Delivery note not found." });

  const deliveryId = deliver({ orderId }, ["1"]);
  const inTwoTabs = formOf(deliveryId);
  const elsewhere = `Delivery note ${numberOf(deliveryId)} on this invoice belongs to order ${order(orderId).order.orderNumber}. Keep that order, or leave the order empty.`;
  const otherOrder = newOrder([{ itemId: item, description: "Refused", quantity: "1" }]);
  const count = () => pluck<number>("SELECT COUNT(*) FROM sales_invoices");
  const before = count();
  assert.throws(() => invoiceNote(deliveryId, "draft", { customerId: newCustomer("Somebody else"), salesOrderId: "" }), { message: `Delivery note ${numberOf(deliveryId)} is from another customer.` });
  assert.throws(() => invoiceNote(deliveryId, "draft", { salesOrderId: otherOrder }), { message: elsewhere });
  assert.equal(count(), before, "nothing was saved");
  const invoiceId = invoiceNote(deliveryId, "draft");
  const taken = `Delivery note ${numberOf(deliveryId)} is already on sales invoice ${invoiceNumber(invoiceId)}. Delete that draft to invoice it again.`;
  assert.throws(open(deliveryId), { message: taken });
  assert.throws(() => invoices.createInvoice(businessId, userId, inTwoTabs as never, "post"), { message: taken });
  assert.equal(count(), before + 1);
  assert.throws(() => invoices.updateInvoice(businessId, userId, invoiceId, inputOf(invoiceId, { salesOrderId: otherOrder }), "draft"), { message: elsewhere });
  invoices.updateInvoice(businessId, userId, invoiceId, inputOf(invoiceId, { salesOrderId: "" }), "draft");
  assert.equal(orderOf(deliveryId), orderId, "its goods went out on their own order");

  const gone = newCustomer("Gone");
  const last = deliverFree([{ description: "Paper", quantity: "1" }], { customerId: gone });
  sqlite.prepare("UPDATE customers SET is_active = 0 WHERE id = ?").run(gone);
  invoiceNote(last, "draft");

  const stopped = deliver({ orderId }, ["1"], { projectId: newProject("Stopped") });
  sqlite.prepare("UPDATE projects SET is_active = 0, status = 'cancelled' WHERE name = 'Stopped'").run();
  invoiceNote(stopped);
  // A tax code that is no longer active: the form's default takes its place.
  const code = "vat5-retired";
  const columns = (sqlite.pragma("table_info(tax_codes)") as { name: string }[]).map((column) => column.name);
  sqlite.prepare(`INSERT INTO tax_codes (${columns.join(", ")}) SELECT ${columns.map((name) => (name === "id" ? "?" : name === "name" ? "'Retired 5%'" : name)).join(", ")} FROM tax_codes WHERE id = ?`).run(code, VAT);
  const retired = deliver({ orderId: newOrder([{ itemId: item, description: "Refused", quantity: "1", taxCodeId: code }]) }, []);
  sqlite.prepare("UPDATE tax_codes SET is_active = 0 WHERE id = ?").run(code);
  assert.equal(prefillOf(retired).lines[0].taxCodeId, "");
  sqlite.prepare("UPDATE inventory_items SET is_active = 0 WHERE id = ?").run(item);
  assert.throws(open(retired), { message: "Item Refused is inactive. Activate it first." });

  // The order was cancelled since: its prices still say what was agreed, but it takes no invoice.
  const cancelled = newOrder([{ description: "Works", quantity: "1", unitPrice: "70" }]);
  const onCancelled = deliver({ orderId: cancelled }, []);
  sqlite.prepare("UPDATE sales_orders SET document_status = 'cancelled' WHERE id = ?").run(cancelled);
  assert.deepEqual([linesOf(onCancelled), formOf(onCancelled).salesOrderId], [[["1", "70.00"]], ""]);
  invoiceNote(onCancelled);
});

test("a note in a closed period can be invoiced; its stock is untouched", () => {
  const item = newItem("Closed period");
  const deliveryId = deliverFree([{ itemId: item, description: "Closed period", quantity: "1", unitPrice: "30" }], { date: addDaysIso(today, -2) });
  setFinancialLockDate(businessId, userId, yesterday);
  try {
    const invoiceId = invoiceNote(deliveryId);
    assert.deepEqual([amounts(invoiceId)[0], stockValue(item), invoiceOf(invoiceId).invoice.taxDate], [3_000, 79_200, today]);
  } finally {
    setFinancialLockDate(businessId, userId, null);
  }
});

test("formatting, sections, terms, reference and projects come along", () => {
  const rich = (text: string) => ({ type: "doc", content: [{ type: "paragraph", content: [{ type: "text", marks: [{ type: "bold" }], text }] }] });
  const section = { id: "s1", kind: "text", placement: "above", title: "Scope", body: rich("Level 2") };
  const terms = [{ id: "t1", title: "Payment", body: rich("30 days") }];
  const orderId = newOrder([{ description: "Duct work", descriptionRich: rich("Duct work"), quantity: "2", unitPrice: "80", projectId }], { subject: "Phase 1", reference: "PO-55", contentSections: [section], termsSections: terms });
  const deliveryId = deliverFree([{ description: "Duct work", quantity: "1" }, { description: "Extra bracket", descriptionRich: rich("Extra bracket"), quantity: "3", unitPrice: "4" }], { salesOrderId: orderId });
  const form = formOf(deliveryId);
  assert.deepEqual(form.lines.map((line) => [line.description, line.quantity, line.unitPrice, line.projectId]), [["Duct work", "1", "80.00", projectId], ["Extra bracket", "3", "4.00", ""]]);
  const parsed = invoiceInputSchema.parse(form);
  assert.deepEqual([parsed.subject, parsed.reference, (parsed.contentSections as { title: string }[])[0].title, (parsed.termsSections as { title: string }[])[0].title], ["Phase 1", "PO-55", "Scope", "Payment"]);
  const { lines } = invoiceOf(invoiceNote(deliveryId, "draft"));
  for (const [index, text] of ["Duct work", "Extra bracket"].entries()) assert.ok(lines[index].descriptionRich?.includes("bold") && lines[index].descriptionRich.includes(text), `${text} is still bold`);
});

test("permissions: Inventory alone can't invoice a note; Sales alone can", () => {
  const member = (modules: Record<string, string[]>) => {
    const id = randomUUID();
    getSystemDb().insert(users).values({ id, name: "Member", email: `${id}@example.test`, emailVerified: true, createdAt: new Date(), updatedAt: new Date(), isSuperAdmin: false, status: "active", maxBusinesses: 0, maxUsers: 0, isTenantAdmin: false }).run();
    getSystemDb().insert(memberships).values({ id: randomUUID(), businessId, userId: id, role: "standard", modulesJson: JSON.stringify(modules), createdAt: new Date().toISOString() }).run();
    return id;
  };
  const all = ["view", "create", "edit", "post", "delete"];
  const [storekeeper, seller] = [member({ inventory: all }), member({ sales: all })];
  const item = newItem("Shared");
  const deliveryId = deliverFree([{ itemId: item, description: "Shared", quantity: "1", unitPrice: "9" }]);
  const form = formOf(deliveryId);
  assert.throws(() => invoices.createInvoice(businessId, storekeeper, form as never, "draft"), /PERMISSION_DENIED/);
  assert.equal(invoiceOn(deliveryId), null);
  const invoiceId = invoices.createInvoice(businessId, seller, form as never, "post");
  assert.deepEqual([invoiceOn(deliveryId), stockValue(item)], [invoiceId, 79_200]);
});
