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
const invoices = await import("../../src/modules/sales-invoices/invoice-service");
const reissue = await import("../../src/modules/sales-invoices/reissue-service");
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
const convert = (orderId: string, mode: "remaining" | "percentage" | "amount", value?: string) => orders.createInvoiceFromSalesOrder(businessId, userId, orderId, { mode, value });
const plainInvoice = (extra: Record<string, unknown> = {}, lines?: unknown[]) =>
  ({ customerId, invoiceDate: today, dueDate: today, currencyCode: "AED", lines: lines ?? [{ description: "Work", quantity: "1", unitPrice: "100", salesAccountId: incomeAccount, taxCodeId: vat5 }], ...extra }) as never;

test("50% advance, 40% midway, 10% on completion: three ordinary tax invoices, the order completes only at the end", () => {
  const orderId = newOrder([{ description: "Fit-out works", quantity: "1", unitPrice: "50000" }], { reference: "LPO-4471" });
  assert.equal(order(orderId).invoicing.status, "not_invoiced");

  const first = convert(orderId, "percentage", "50");
  const one = invoice(first);
  assert.equal(one.invoice.documentStatus, "draft");
  assert.deepEqual([one.invoice.subtotalMinor, one.invoice.taxMinor, one.invoice.totalMinor], [2_500_000, 125_000, 2_625_000], "AED 25,000 + 1,250 VAT");
  assert.equal(one.invoice.reference, "LPO-4471", "the customer's PO number is carried, not our order number");
  assert.equal(one.invoice.salesOrderId, orderId);
  assert.equal(one.lines[0].quantityMicros, 5_000, "half the quantity (0.5) at the full unit price");
  assert.equal(one.lines[0].salesOrderLineId, order(orderId).lines[0].id);
  assert.equal(order(orderId).order.documentStatus, "active", "one partial invoice no longer completes the order");
  assert.equal(order(orderId).invoicing.status, "partly_invoiced");
  assert.equal(order(orderId).invoicing.remainingMinor, 2_500_000);

  invoices.postInvoice(businessId, userId, first);
  assert.equal(invoice(first).lines[0].salesOrderLineId, order(orderId).lines[0].id, "posting a draft keeps the line link");

  const second = convert(orderId, "percentage", "40");
  assert.equal(invoice(second).invoice.subtotalMinor, 2_000_000);
  assert.equal(order(orderId).invoicing.remainingMinor, 500_000);

  const third = convert(orderId, "remaining");
  assert.deepEqual([invoice(third).invoice.subtotalMinor, invoice(third).invoice.taxMinor], [500_000, 25_000], "AED 5,000 + 250 VAT");
  assert.equal(order(orderId).order.documentStatus, "completed");
  assert.equal(order(orderId).invoicing.status, "invoiced");
  assert.equal(order(orderId).relatedInvoices.length, 3);
  assert.deepEqual(order(orderId).relatedInvoices.map((i) => i.subtotal_minor), [2_500_000, 2_000_000, 500_000]);
  assert.equal(order(orderId).relatedInvoices[0].payment_status, "unpaid");
  assert.equal(order(orderId).relatedInvoices[1].payment_status, null, "a draft has no payment status");

  assert.throws(() => convert(orderId, "remaining"), /Only active orders/, "a completed order takes no new invoice");

  // Deleting the last draft reopens the order with exactly that part left.
  invoices.deleteInvoice(businessId, userId, third);
  assert.equal(order(orderId).order.documentStatus, "active");
  assert.equal(order(orderId).invoicing.remainingMinor, 500_000);
});

test("voiding a posted part reopens a completed order; an order closed by hand stays closed", () => {
  const orderId = newOrder([{ description: "Supply", quantity: "10", unitPrice: "1000" }]);
  const a = convert(orderId, "percentage", "60");
  invoices.postInvoice(businessId, userId, a);
  const b = convert(orderId, "remaining");
  invoices.postInvoice(businessId, userId, b);
  assert.equal(order(orderId).order.documentStatus, "completed");
  invoices.voidInvoice(businessId, userId, b);
  assert.equal(order(orderId).order.documentStatus, "active");
  assert.equal(order(orderId).invoicing.remainingMinor, 400_000);

  // Closed by hand while 60% invoiced (the rest will not be invoiced).
  orders.closeSalesOrder(businessId, userId, orderId);
  assert.equal(order(orderId).order.documentStatus, "completed");
  assert.equal(order(orderId).invoicing.status, "partly_invoiced");
  const c = invoices.createInvoice(businessId, userId, plainInvoice(), "draft");
  invoices.deleteInvoice(businessId, userId, c);
  assert.equal(order(orderId).order.documentStatus, "completed", "unrelated changes leave it closed");
  assert.throws(() => invoices.createInvoice(businessId, userId, plainInvoice({ salesOrderId: orderId }), "draft"), /completed or cancelled/);
  // Its last invoice voided, the order is open again (as before).
  invoices.voidInvoice(businessId, userId, a);
  assert.equal(order(orderId).order.documentStatus, "active");
});

test("amount mode on a multi-line order with mixed VAT and fixed discounts", () => {
  const orderId = newOrder([
    { description: "Steel", quantity: "10", unitPrice: "3000", discountType: "fixed", discountValue: "1000" },
    { description: "Export freight", quantity: "1", unitPrice: "21000", taxCodeId: vat0 },
  ], { documentDiscountType: "fixed", documentDiscountValue: "500" });
  const ordered = order(orderId).order.subtotalMinor;
  assert.equal(ordered, 4_950_000, "30,000 − 1,000 + 21,000 − 500");

  const id = convert(orderId, "amount", "9,900");
  const part = invoice(id);
  assert.equal(part.invoice.subtotalMinor, 990_000, "exactly the amount asked for (20% of the order)");
  assert.deepEqual(part.lines.map((l) => l.quantityMicros), [20_000, 2_000]);
  assert.equal(part.lines[0].discountValue, "200.00", "the fixed line discount scales with the quantity");
  assert.equal(part.invoice.documentDiscountValue, "100.00", "and so does the fixed discount on the total");
  assert.equal(part.lines[1].taxCodeId, vat0, "each line keeps its VAT treatment");

  const rest = convert(orderId, "remaining");
  assert.equal(invoice(rest).invoice.subtotalMinor, ordered - 990_000);
  assert.equal(order(orderId).order.documentStatus, "completed");
});

test("variation work: the final invoice carries the rest plus an extra line; the order shows the excess", () => {
  const orderId = newOrder([{ description: "Fit-out works", quantity: "1", unitPrice: "50000" }]);
  convert(orderId, "percentage", "90");
  const last = convert(orderId, "remaining");
  const record = invoice(last);
  const lines = record.lines.map((l) => ({
    description: l.description, quantity: "0.1", unitPrice: "50000", salesAccountId: l.salesAccountId, taxCodeId: l.taxCodeId, salesOrderLineId: l.salesOrderLineId ?? "",
  }));
  invoices.updateInvoice(businessId, userId, last, plainInvoice({ salesOrderId: orderId, reference: "" }, [
    ...lines,
    { description: "Variation: extra partitions", quantity: "1", unitPrice: "5000", salesAccountId: incomeAccount, taxCodeId: vat5 },
  ]), "draft");
  const after = order(orderId);
  assert.equal(after.invoicing.invoicedMinor, 5_500_000);
  assert.equal(after.invoicing.aboveOrderMinor, 500_000);
  assert.equal(after.invoicing.remainingMinor, 0);
  assert.equal(after.order.documentStatus, "completed");
  assert.equal(invoice(last).lines[1].salesOrderLineId, null, "the extra line belongs to no order line");
});

test("editing an order after invoicing keeps the lines' links; a new line is left to invoice", () => {
  const orderId = newOrder([{ description: "Design", quantity: "1", unitPrice: "10000" }]);
  convert(orderId, "remaining");
  assert.equal(order(orderId).order.documentStatus, "completed");
  // A completed order cannot be edited; one only partly invoiced can.
  const other = newOrder([{ description: "Design", quantity: "1", unitPrice: "10000" }]);
  convert(other, "percentage", "50");
  const stored = order(other);
  orders.saveSalesOrder(businessId, userId, {
    customerId, date: today,
    lines: [
      { ...orderLine({ description: "Design", quantity: "1", unitPrice: "10000" }), lineId: stored.lines[0].id },
      orderLine({ description: "Change order: extra room", quantity: "1", unitPrice: "2000" }),
    ],
  } as never, "issue", other);
  const edited = order(other);
  assert.equal(edited.lines[0].id, stored.lines[0].id, "the edited line kept its id");
  assert.equal(edited.invoicing.remainingMinor, 500_000 + 200_000, "half the first line and all the new one");
  const rest = convert(other, "remaining");
  assert.deepEqual(invoice(rest).lines.map((l) => [l.description, l.quantityMicros]), [["Design", 5_000], ["Change order: extra room", 10_000]]);
  assert.equal(order(other).order.documentStatus, "completed");
});

test("bad choices and wrong orders are refused", () => {
  const orderId = newOrder([{ description: "Work", quantity: "1", unitPrice: "1000" }]);
  for (const value of ["0", "101", "abc", "", "-10"]) assert.throws(() => convert(orderId, "percentage", value), /percentage between/, value);
  for (const value of ["0", "", "x", "1e3", "<script>alert(1)</script>", "5000 AED"]) assert.throws(() => convert(orderId, "amount", value), /above zero/, value);
  for (const value of ["1e2", "50%", " 50 abc"]) assert.throws(() => convert(orderId, "percentage", value), /percentage between/, value);
  // Over-invoicing by amount is allowed (extra work), and shown above the order.
  const big = convert(orderId, "amount", "1,500");
  assert.equal(invoice(big).invoice.subtotalMinor, 150_000);
  assert.equal(order(orderId).invoicing.aboveOrderMinor, 50_000);
  invoices.deleteInvoice(businessId, userId, big);
  assert.throws(() => convert(orderId, "amount", "0.000001"), /above zero|too small/);

  assert.throws(() => invoices.createInvoice(businessId, userId, plainInvoice({ salesOrderId: orderId, customerId: otherCustomer }), "draft"), /another customer/);
  const draftOrder = orders.saveSalesOrder(businessId, userId, { customerId, date: today, lines: [orderLine({ description: "x", quantity: "1", unitPrice: "1" })] } as never, "draft");
  assert.throws(() => invoices.createInvoice(businessId, userId, plainInvoice({ salesOrderId: draftOrder }), "draft"), /is a draft/);
  assert.throws(() => convert(draftOrder, "remaining"), /Only active/);
  // An invoice already linked to a draft order (allowed before v75) can still be edited and posted.
  const legacy = invoices.createInvoice(businessId, userId, plainInvoice(), "draft");
  sqlite.prepare("UPDATE sales_invoices SET sales_order_id = ? WHERE id = ?").run(draftOrder, legacy);
  invoices.postInvoice(businessId, userId, legacy);
  assert.equal(invoice(legacy).invoice.documentStatus, "posted");
  assert.equal(invoice(legacy).invoice.salesOrderId, draftOrder);
  const cancelled = newOrder([{ description: "x", quantity: "1", unitPrice: "1" }]);
  orders.cancelSalesOrder(businessId, userId, cancelled);
  assert.throws(() => invoices.createInvoice(businessId, userId, plainInvoice({ salesOrderId: cancelled }), "draft"), /completed or cancelled/);

  const usd = sqlite.prepare("SELECT code FROM currencies WHERE code = 'USD' AND is_active = 1").get();
  if (usd) {
    saveExchangeRate(businessId, userId, { currencyCode: "USD", rateDate: today, rateToBase: "3.672500", source: "CBUAE", sourceReference: "partial orders" });
    assert.throws(() => invoices.createInvoice(businessId, userId, plainInvoice({ salesOrderId: orderId, currencyCode: "USD", exchangeRateToBase: "3.672500", exchangeRateDate: today, exchangeRateSource: "CBUAE" }), "draft"), /order's currency \(AED\)/);
  }
  // A forged line link to another order's line is dropped, not trusted.
  const foreignLine = order(orderId).lines[0].id;
  const unrelated = newOrder([{ description: "Other", quantity: "1", unitPrice: "100" }]);
  const forged = invoices.createInvoice(businessId, userId, plainInvoice({ salesOrderId: unrelated }, [{ description: "Work", quantity: "1", unitPrice: "100", salesAccountId: incomeAccount, taxCodeId: vat5, salesOrderLineId: foreignLine }]), "draft");
  assert.equal(invoice(forged).lines[0].salesOrderLineId, null);
  assert.equal(order(orderId).invoicing.status, "not_invoiced");
});

test("prices including VAT: a percentage takes that share of the gross, VAT worked out as usual", () => {
  const orderId = newOrder([{ description: "Fit-out works", quantity: "1", unitPrice: "52500" }], { amountsIncludeTax: true });
  assert.equal(order(orderId).order.subtotalMinor, 5_000_000);
  const half = invoice(convert(orderId, "percentage", "50"));
  assert.equal(half.invoice.amountsIncludeTax, true);
  assert.deepEqual([half.invoice.subtotalMinor, half.invoice.taxMinor, half.invoice.totalMinor], [2_500_000, 125_000, 2_625_000]);
  const tenK = invoice(convert(orderId, "amount", "10000"));
  assert.equal(tenK.invoice.subtotalMinor, 1_000_000, "an amount is net of VAT even when prices include it");
  const rest = invoice(convert(orderId, "remaining"));
  assert.equal(half.invoice.totalMinor + tenK.invoice.totalMinor + rest.invoice.totalMinor, 5_250_000, "the parts add up to the order's total");
  assert.equal(order(orderId).order.documentStatus, "completed");
});

test("an invoice linked by hand (no line links) covers the order by its amount", () => {
  const orderId = newOrder([{ description: "A", quantity: "4", unitPrice: "500" }, { description: "B", quantity: "1", unitPrice: "2000" }]);
  invoices.createInvoice(businessId, userId, plainInvoice({ salesOrderId: orderId }, [{ description: "Advance", quantity: "1", unitPrice: "1000", salesAccountId: incomeAccount, taxCodeId: vat5 }]), "post");
  const after = order(orderId);
  assert.equal(after.invoicing.status, "partly_invoiced");
  assert.equal(after.invoicing.remainingMinor, 300_000);
  const rest = convert(orderId, "remaining");
  assert.deepEqual(invoice(rest).lines.map((l) => l.quantityMicros), [30_000, 7_500], "three quarters of each line");
  assert.equal(order(orderId).order.documentStatus, "completed");
});

test("re-issue keeps the order and its lines; a credit-noted original stops counting once replaced", () => {
  const orderId = newOrder([{ description: "Work", quantity: "1", unitPrice: "10000" }]);
  const half = convert(orderId, "percentage", "50");
  invoices.postInvoice(businessId, userId, half);
  const { newInvoiceId } = reissue.reissueInvoice(businessId, userId, half, "Wrong TRN on the portal");
  assert.equal(invoice(newInvoiceId).invoice.salesOrderId, orderId);
  assert.equal(invoice(newInvoiceId).lines[0].salesOrderLineId, order(orderId).lines[0].id);
  assert.equal(order(orderId).invoicing.remainingMinor, 500_000, "the void original no longer counts");

  // The rest invoiced and the order completed; then the last invoice is re-issued by credit note.
  const rest = convert(orderId, "remaining");
  // Dated in a period that is then locked, so it can only be cancelled by credit note.
  sqlite.prepare("UPDATE sales_invoices SET invoice_date = '2026-01-15', tax_date = '2026-01-15', due_date = '2026-02-15' WHERE id = ?").run(rest);
  invoices.postInvoice(businessId, userId, rest);
  assert.equal(order(orderId).order.documentStatus, "completed");
  sqlite.prepare("UPDATE business_accounting_settings SET financial_lock_date = '2026-01-31' WHERE id = 'default'").run();
  try {
    assert.equal(reissue.getReissuePlan(businessId, userId, rest).method, "credit_note");
    const replaced = reissue.reissueInvoice(businessId, userId, rest, "Price corrected");
    assert.equal(replaced.method, "credit_note");
    assert.equal(invoice(replaced.newInvoiceId).invoice.salesOrderId, orderId, "the replacement keeps the completed order");
    assert.equal(invoice(replaced.newInvoiceId).lines[0].salesOrderLineId, order(orderId).lines[0].id);
    assert.equal(order(orderId).invoicing.invoicedMinor, 1_000_000, "original and replacement are not both counted");
    assert.equal(order(orderId).order.documentStatus, "completed");
    // Deleting the replacement draft brings the credit-noted original back into the count.
    invoices.deleteInvoice(businessId, userId, replaced.newInvoiceId);
    assert.equal(order(orderId).invoicing.invoicedMinor, 1_000_000);
    assert.equal(order(orderId).order.documentStatus, "completed");
  } finally {
    sqlite.prepare("UPDATE business_accounting_settings SET financial_lock_date = NULL WHERE id = 'default'").run();
  }
});

test("references: the customer's numbers are copied, our own numbers never link by text", () => {
  const quoteId = quotes.saveSalesQuote(businessId, userId, { customerId, date: today, reference: "RFQ-88", lines: [orderLine({ description: "Work", quantity: "1", unitPrice: "100" })] } as never, "issue");
  const quoteNumber = quotes.getSalesQuote(businessId, userId, quoteId)!.quote.quoteNumber;
  const orderId = newOrder([{ description: "Work", quantity: "1", unitPrice: "100" }], { reference: quoteNumber });
  assert.equal(order(orderId).order.salesQuoteId, null, "a quote number typed as the customer's PO does not link the quote");
  const orderNumber = order(orderId).order.orderNumber;
  const typed = invoices.createInvoice(businessId, userId, plainInvoice({ reference: orderNumber }), "draft");
  assert.equal(invoice(typed).invoice.salesOrderId, null, "nor does an order number typed as the PO");
  assert.equal(order(orderId).invoicing.status, "not_invoiced");

  // Duplicating an order starts without the PO; duplicating an invoice keeps it but not the order.
  const withPo = newOrder([{ description: "Work", quantity: "1", unitPrice: "100" }], { reference: "LPO-1" });
  const part = convert(withPo, "percentage", "50");
  const copy = invoices.duplicateInvoice(businessId, userId, part);
  assert.equal(invoice(copy).invoice.reference, "LPO-1");
  assert.equal(invoice(copy).invoice.salesOrderId, null);
  assert.equal(invoice(copy).lines[0].salesOrderLineId, null);

  // PDF data prints the PO and our order number.
  const data = getDocumentData(businessId, userId, seeded.business.name, "AED", "sales-invoice", part).data;
  assert.deepEqual(data.references, [{ label: "PO no.", value: "LPO-1" }, { label: "Order no.", value: order(withPo).order.orderNumber }]);
  const plain = getDocumentData(businessId, userId, seeded.business.name, "AED", "sales-invoice", typed).data;
  assert.deepEqual(plain.references, [{ label: "PO no.", value: orderNumber }]);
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
  const delivery = saveDeliveryNote(businessId, userId, {
    customerId, salesInvoiceId: "", salesOrderId: orderId, date: today, locationId: location, reference: "LPO-DN", projectId: "", notes: "",
    lines: [{ itemId: item.id, description: item.name, quantity: "2", projectId: "", salesInvoiceLineId: "" }],
  }, "post") as unknown as string;
  assert.equal(order(orderId).lines[0].receivedMicros, 20_000);
  assert.throws(() => orders.createSalesOrderRevision(businessId, userId, orderId), /delivery note/);
  const id = typeof delivery === "string" ? delivery : (sqlite.prepare("SELECT id FROM delivery_notes WHERE reference = 'LPO-DN' ORDER BY created_at DESC LIMIT 1").get() as { id: string }).id;
  assert.equal(getDeliveryNote(businessId, userId, id)!.delivery.sales_order_id, orderId);

  // Typing the order number as the reference no longer counts as a delivery against it.
  const orderNumber = order(orderId).order.orderNumber;
  saveDeliveryNote(businessId, userId, {
    customerId, salesInvoiceId: "", date: today, locationId: location, reference: orderNumber, projectId: "", notes: "",
    lines: [{ itemId: item.id, description: item.name, quantity: "1", projectId: "", salesInvoiceLineId: "" }],
  }, "post");
  assert.equal(order(orderId).lines[0].receivedMicros, 20_000);

  assert.throws(() => saveDeliveryNote(businessId, userId, {
    customerId: otherCustomer, salesInvoiceId: "", salesOrderId: orderId, date: today, locationId: location, reference: "", projectId: "", notes: "",
    lines: [{ itemId: item.id, description: item.name, quantity: "1", projectId: "", salesInvoiceLineId: "" }],
  }, "post"), /another customer/);
});

test("the order list shows each order's invoicing status", () => {
  const none = newOrder([{ description: "x", quantity: "1", unitPrice: "100" }]);
  const partly = newOrder([{ description: "x", quantity: "1", unitPrice: "100" }]);
  convert(partly, "percentage", "25");
  const full = newOrder([{ description: "x", quantity: "1", unitPrice: "100" }]);
  convert(full, "remaining");
  const rows = new Map(orders.listSalesOrders(businessId, userId).map((row) => [row.id, row.invoicing_status]));
  assert.deepEqual([rows.get(none), rows.get(partly), rows.get(full)], ["not_invoiced", "partly_invoiced", "invoiced"]);
});

test("v75 data fix: copied numbers leave the references and a part-invoiced order reopens", () => {
  const quoteId = quotes.saveSalesQuote(businessId, userId, { customerId, date: today, lines: [orderLine({ description: "Old", quantity: "1", unitPrice: "1000" })] } as never, "issue");
  const quoteNumber = quotes.getSalesQuote(businessId, userId, quoteId)!.quote.quoteNumber;
  const orderId = newOrder([{ description: "Old", quantity: "1", unitPrice: "1000" }], { salesQuoteId: quoteId });
  const orderNumber = order(orderId).order.orderNumber;
  const old = invoices.createInvoice(businessId, userId, plainInvoice({ salesOrderId: orderId }, [{ description: "Old half", quantity: "1", unitPrice: "500", salesAccountId: incomeAccount, taxCodeId: vat5 }]), "post");
  const fullOrder = newOrder([{ description: "Old full", quantity: "1", unitPrice: "300" }], { reference: "LPO-OLD" });
  const fullInvoice = invoices.createInvoice(businessId, userId, plainInvoice({ salesOrderId: fullOrder }, [{ description: "All", quantity: "1", unitPrice: "300", salesAccountId: incomeAccount, taxCodeId: vat5 }]), "post");
  const closedByHand = newOrder([{ description: "Closed", quantity: "1", unitPrice: "300" }]);
  orders.closeSalesOrder(businessId, userId, closedByHand);
  // How v74 left them: completed by the first invoice, our numbers in the references.
  sqlite.prepare("UPDATE sales_orders SET document_status = 'completed', completed_by_invoicing = 0, reference = ? WHERE id = ?").run(`Quote ${quoteNumber}`, orderId);
  sqlite.prepare("UPDATE sales_invoices SET reference = ? WHERE id = ?").run(orderNumber, old);
  sqlite.prepare("UPDATE sales_orders SET completed_by_invoicing = 0 WHERE id IN (?, ?)").run(fullOrder, closedByHand);
  sqlite.prepare("UPDATE sales_invoices SET reference = ? WHERE id = ?").run(`Order ${order(fullOrder).order.orderNumber}`, fullInvoice);
  sqlite.prepare("UPDATE sales_invoice_lines SET sales_order_line_id = NULL").run();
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
  assert.equal(order(closedByHand).order.documentStatus, "completed", "an order with no invoice keeps its status");
  assert.equal(invoice(sent).invoice.reference, sentOrderNumber, "a submitted e-invoice is never changed");
});
