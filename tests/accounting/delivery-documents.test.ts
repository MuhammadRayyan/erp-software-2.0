import assert from "node:assert/strict";
import test from "node:test";
import Database from "better-sqlite3";

const { seedDemoData } = await import("../../src/core/db/seed");
const { getBusinessDb } = await import("../../src/core/db/business");
const { getBusinessTodayIso } = await import("../../src/core/format");
const { createCustomer } = await import("../../src/modules/customers/customer-service");
const quotes = await import("../../src/modules/sales-quotes/quote-service");
const orders = await import("../../src/modules/sales-orders/sales-order-service");
const invoices = await import("../../src/modules/sales-invoices/invoice-service");
const deliveries = await import("../../src/modules/inventory/delivery-note-service");
const receipts = await import("../../src/modules/inventory/goods-receipt-service");
const formData = await import("../../src/modules/inventory/stock-document-form-data");
const { migrateFlexibleDeliveryDocuments } = await import("../../src/core/db/business-migrations");

const seeded = await seedDemoData();
const businessId = seeded.business.id;
const userId = seeded.admin.id;
const { sqlite } = getBusinessDb(businessId, userId);
const one = <T>(sql: string, ...params: unknown[]) => sqlite.prepare(sql).get(...params) as T;
const tax = one<{ id: string }>("SELECT id FROM tax_codes WHERE rate_basis_points = 500 AND direction IN ('sales','both') AND is_active = 1 LIMIT 1").id;
const income = one<{ id: string }>("SELECT id FROM accounts WHERE type = 'income' LIMIT 1").id;
const location = one<{ id: string }>("SELECT id FROM inventory_locations WHERE is_active = 1 LIMIT 1").id;
const supplier = one<{ id: string }>("SELECT id FROM suppliers WHERE is_active = 1 LIMIT 1").id;
const stocked = one<{ id: string; quantity: number }>("SELECT item_id AS id, SUM(quantity_delta_micros) AS quantity FROM inventory_movements WHERE location_id = ? GROUP BY item_id HAVING quantity > 20000 LIMIT 1", location);
const customer = createCustomer(businessId, userId, { name: "Site Customer", isActive: true });
const other = createCustomer(businessId, userId, { name: "Someone Else", isActive: true });
const today = getBusinessTodayIso();

const note = (extra: Record<string, unknown> = {}) => ({ customerId: customer, date: today, lines: [{ description: "Gate valve, installed on site", quantity: "2" }], ...extra }) as never;
const stockOf = (itemId: string) => one<{ q: number }>("SELECT COALESCE(SUM(quantity_delta_micros), 0) AS q FROM inventory_movements WHERE item_id = ?", itemId).q;
const journalsOf = (id: string) => one<{ n: number }>("SELECT COUNT(*) AS n FROM journal_entries WHERE source_id = ? AND source_type LIKE 'delivery_note%'", id).n;
const section = { id: "s1", kind: "text", placement: "above", title: "Scope", body: { type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: "Level 2 plant room" }] }] } };

test("a delivery note of free text only needs no item, location or stock, and posts nothing to the ledger", () => {
  const id = deliveries.saveDeliveryNote(businessId, userId, note({ subject: "Phase 1", contentSections: [section] }), "post");
  const record = deliveries.getDeliveryNote(businessId, userId, id)!;
  assert.equal(record.delivery.document_status, "posted");
  assert.equal(record.lines[0].item_id, null);
  assert.equal(record.lines[0].unit_price_minor, null, "no prices unless given");
  assert.equal(journalsOf(id), 0);
  const input = deliveries.deliveryNoteToInput(record);
  assert.equal(input.subject, "Phase 1");
  assert.equal((input.contentSections as { title: string }[])[0].title, "Scope");
  // Saving what was read changes nothing, and voiding a note that moved no stock works.
  deliveries.saveDeliveryNote(businessId, userId, input, "post", id);
  deliveries.voidDeliveryNote(businessId, userId, id);
  assert.equal(deliveries.getDeliveryNote(businessId, userId, id)!.delivery.document_status, "void");
  assert.equal(journalsOf(id), 0);
});

test("a line needs an item or a description", () => {
  assert.throws(() => deliveries.saveDeliveryNote(businessId, userId, note({ lines: [{ description: " ", quantity: "1", unitPrice: "5" }] }), "draft"), /Enter a description/);
  assert.throws(() => deliveries.saveDeliveryNote(businessId, userId, note({ lines: [{ description: " ", quantity: "1" }] }), "post"), /at least one line with a description/);
});

test("item lines move stock only while Update stock is on", () => {
  const before = stockOf(stocked.id);
  const lines = [{ itemId: stocked.id, description: "Stock item", quantity: "1" }, { description: "Labour on site", quantity: "3" }];
  assert.throws(() => deliveries.saveDeliveryNote(businessId, userId, note({ lines, locationId: "missing" }), "post"), /active inventory location/, "stock leaves from somewhere");

  const id = deliveries.saveDeliveryNote(businessId, userId, note({ lines, locationId: location }), "post");
  assert.equal(stockOf(stocked.id), before - 10_000);
  assert.equal(journalsOf(id), 1);

  // Unticking it on the posted note puts the stock back and removes its cost-of-sales journal.
  const input = deliveries.deliveryNoteToInput(deliveries.getDeliveryNote(businessId, userId, id)!);
  deliveries.saveDeliveryNote(businessId, userId, { ...input, updatesStock: false }, "post", id);
  assert.equal(stockOf(stocked.id), before);
  assert.equal(journalsOf(id), 0);

  // And ticked again it moves once.
  deliveries.saveDeliveryNote(businessId, userId, { ...input, updatesStock: true }, "post", id);
  assert.equal(stockOf(stocked.id), before - 10_000);
  deliveries.voidDeliveryNote(businessId, userId, id);
  assert.equal(stockOf(stocked.id), before);
});

test("too little stock is refused with the way around it", () => {
  const lines = [{ itemId: stocked.id, description: "Stock item", quantity: "99999" }];
  assert.throws(() => deliveries.saveDeliveryNote(businessId, userId, note({ lines, locationId: location }), "post"), /Untick "Update stock"/);
  const id = deliveries.saveDeliveryNote(businessId, userId, note({ lines, updatesStock: false }), "post");
  assert.equal(journalsOf(id), 0);
});

test("made from a quote, an order or an invoice: lines, sections, project and links follow", () => {
  const line = { description: "Pump overhaul", quantity: "4", unitPrice: "250", discountType: "percentage", discountValue: "10", taxCodeId: tax };
  const quoteId = quotes.saveSalesQuote(businessId, userId, { customerId: customer, date: today, reference: "RFQ-9", contentSections: [section], lines: [line] } as never, "issue");
  const fromQuote = formData.newDeliveryNoteInput(businessId, userId, { quoteId });
  assert.equal(fromQuote.salesQuoteId, quoteId);
  assert.equal(fromQuote.reference, "", "an enquiry number is not the customer's PO");
  assert.equal(fromQuote.lines[0].description, "Pump overhaul");
  assert.equal(fromQuote.lines[0].unitPrice, "225.00", "before VAT, after the discount");
  assert.equal((fromQuote.contentSections as unknown[]).length, 1);

  const orderId = orders.saveSalesOrder(businessId, userId, { customerId: customer, date: today, reference: "LPO-1", salesQuoteId: quoteId, lines: [line] } as never, "issue");
  const fromOrder = formData.newDeliveryNoteInput(businessId, userId, { orderId });
  assert.deepEqual([fromOrder.salesQuoteId, fromOrder.salesOrderId, fromOrder.reference], [quoteId, orderId, "LPO-1"]);

  const invoiceId = invoices.createInvoice(businessId, userId, { customerId: customer, invoiceDate: today, dueDate: today, currencyCode: "AED", salesOrderId: orderId, reference: "LPO-1", lines: [{ ...line, salesAccountId: income }] } as never, "post");
  const fromInvoice = formData.newDeliveryNoteInput(businessId, userId, { invoiceId });
  assert.deepEqual([fromInvoice.salesOrderId, fromInvoice.salesInvoiceId], [orderId, invoiceId]);

  // Part of it: the rest is offered next time, free-text lines too.
  const id = deliveries.saveDeliveryNote(businessId, userId, { ...fromInvoice, lines: [{ ...fromInvoice.lines[0], quantity: "1" }] }, "post");
  const record = deliveries.getDeliveryNote(businessId, userId, id)!;
  assert.ok(record.delivery.order_number && record.delivery.invoice_number, "both links are kept");
  assert.equal(formData.newDeliveryNoteInput(businessId, userId, { invoiceId }).lines[0].quantity, "3");
});

test("from an order's invoice, only what the order still has to deliver is offered", async () => {
  const item = { itemId: stocked.id, description: "Stock item", unitPrice: "10", taxCodeId: tax };
  const orderId = orders.saveSalesOrder(businessId, userId, { customerId: customer, date: today, lines: [{ ...item, quantity: "10" }] } as never, "issue");
  const invoice = (lines: object[], salesOrderId?: string) => invoices.createInvoice(businessId, userId, { customerId: customer, invoiceDate: today, dueDate: today, currencyCode: "AED", salesOrderId, lines: lines.map((line) => ({ ...line, salesAccountId: income })) } as never, "post");
  const deliver = (source: object, quantity: string) => deliveries.saveDeliveryNote(businessId, userId, { ...formData.newDeliveryNoteInput(businessId, userId, source), updatesStock: false, lines: [{ itemId: stocked.id, description: "Stock item", quantity }] } as never, "post");
  const offered = (invoiceId: string) => formData.newDeliveryNoteInput(businessId, userId, { invoiceId }).lines.map((line) => [line.itemId ? "item" : line.description, line.quantity]);

  const invoiceId = invoice([{ ...item, quantity: "10" }, { description: "Installation", quantity: "1", unitPrice: "5", taxCodeId: tax }], orderId);
  assert.deepEqual(offered(invoiceId), [["item", "10"], ["Installation", "1"]]);
  const first = deliver({ orderId }, "7");
  assert.deepEqual(offered(invoiceId), [["item", "3"], ["Installation", "1"]], "delivered against the order, not the invoice; the line not on the order stays");
  deliver({ invoiceId }, "3");
  assert.deepEqual(offered(invoiceId), [["Installation", "1"]]);
  deliveries.voidDeliveryNote(businessId, userId, first);
  assert.deepEqual(offered(invoiceId), [["item", "7"], ["Installation", "1"]], "a void note gives it back");
  // Without an order the invoice's own quantity counts.
  assert.deepEqual(offered(invoice([{ ...item, quantity: "10" }])), [["item", "10"]]);

  // Goods receipts the same way.
  const { savePurchaseOrder } = await import("../../src/modules/purchase-orders/purchase-order-service");
  const { savePurchaseInvoice } = await import("../../src/modules/purchase-invoices/purchase-invoice-service");
  const id = (value: unknown) => (typeof value === "string" ? value : (value as { id: string }).id);
  const purchase = { itemId: stocked.id, description: "Stock item", quantity: "6", unitPrice: "5", taxCodeId: "tax-uae-vat-5-purchases" };
  const purchaseOrderId = id(savePurchaseOrder(businessId, userId, { supplierId: supplier, date: today, lines: [purchase] } as never, "issue"));
  const billId = id(savePurchaseInvoice(businessId, userId, { supplierId: supplier, supplierInvoiceNumber: "CAP-1", invoiceDate: today, dueDate: today, purchaseOrderId, lines: [{ ...purchase, expenseAccountId: "acct-purchases-6100" }] } as never, "post"));
  const receivable = () => receipts.goodsReceiptLinesFromSource(businessId, userId, { invoiceId: billId }).map((line) => line.quantity);
  assert.deepEqual(receivable(), ["6"]);
  receipts.saveGoodsReceipt(businessId, userId, { ...formData.newGoodsReceiptInput(businessId, userId, { orderId: purchaseOrderId }), updatesStock: false, lines: [{ itemId: stocked.id, description: "Stock item", quantity: "4", unitCost: "5" }] } as never, "post");
  assert.deepEqual(receivable(), ["2"]);
});

test("a document of another customer, or one not ready, can't be linked", () => {
  const quoteId = quotes.saveSalesQuote(businessId, userId, { customerId: other, date: today, lines: [{ description: "x", quantity: "1", unitPrice: "1", discountType: "none", discountValue: "0", taxCodeId: tax }] } as never, "issue");
  assert.throws(() => deliveries.saveDeliveryNote(businessId, userId, note({ salesQuoteId: quoteId }), "draft"), /Choose a sales quote for the selected customer/);
  const draftOrder = orders.saveSalesOrder(businessId, userId, { customerId: customer, date: today, lines: [{ description: "x", quantity: "1", unitPrice: "1", discountType: "none", discountValue: "0", taxCodeId: tax }] } as never, "draft");
  assert.throws(() => deliveries.saveDeliveryNote(businessId, userId, note({ salesOrderId: draftOrder }), "draft"), /is draft and can't be linked/);
});

test("prices are kept to the currency's decimals and refused beyond them", () => {
  const lines = [{ description: "Priced", quantity: "3", unitPrice: "10.25" }];
  const id = deliveries.saveDeliveryNote(businessId, userId, note({ lines, currencyCode: "AED" }), "draft");
  assert.equal(deliveries.deliveryNoteToInput(deliveries.getDeliveryNote(businessId, userId, id)!).lines[0].unitPrice, "10.25");
  assert.throws(() => deliveries.saveDeliveryNote(businessId, userId, note({ lines: [{ ...lines[0], unitPrice: "10.255" }], currencyCode: "AED" }), "draft"));
});

test("a goods receipt works without items, and only its item lines enter stock", () => {
  const text = receipts.saveGoodsReceipt(businessId, userId, { supplierId: supplier, date: today, lines: [{ description: "Hired scaffold", quantity: "1", unitCost: "0" }] } as never, "post");
  receipts.voidGoodsReceipt(businessId, userId, text);
  const before = stockOf(stocked.id);
  const id = receipts.saveGoodsReceipt(businessId, userId, { supplierId: supplier, date: today, locationId: location, lines: [{ itemId: stocked.id, description: "Stock", quantity: "5", unitCost: "10" }, { description: "Freight papers", quantity: "1", unitCost: "0" }] } as never, "post");
  assert.equal(stockOf(stocked.id), before + 50_000);
  const input = receipts.goodsReceiptToInput(receipts.getGoodsReceipt(businessId, userId, id)!);
  receipts.saveGoodsReceipt(businessId, userId, { ...input, updatesStock: false }, "post", id);
  assert.equal(stockOf(stocked.id), before);
  receipts.saveGoodsReceipt(businessId, userId, { ...input, updatesStock: true }, "post", id);
  receipts.voidGoodsReceipt(businessId, userId, id);
  assert.equal(stockOf(stocked.id), before);
});

test("the v84 migration keeps every row and its links", () => {
  const db = new Database(":memory:");
  db.exec(`
    CREATE TABLE inventory_locations (id TEXT PRIMARY KEY); CREATE TABLE projects (id TEXT PRIMARY KEY); CREATE TABLE customers (id TEXT PRIMARY KEY);
    CREATE TABLE suppliers (id TEXT PRIMARY KEY); CREATE TABLE sales_quotes (id TEXT PRIMARY KEY); CREATE TABLE purchase_quotes (id TEXT PRIMARY KEY);
    CREATE TABLE sales_invoices (id TEXT PRIMARY KEY); CREATE TABLE sales_invoice_lines (id TEXT PRIMARY KEY); CREATE TABLE purchase_orders (id TEXT PRIMARY KEY);
    CREATE TABLE purchase_order_lines (id TEXT PRIMARY KEY); CREATE TABLE purchase_invoices (id TEXT PRIMARY KEY); CREATE TABLE purchase_invoice_lines (id TEXT PRIMARY KEY);
    CREATE TABLE inventory_items (id TEXT PRIMARY KEY); CREATE TABLE units_of_measure (id TEXT PRIMARY KEY);
    CREATE TABLE delivery_notes (id TEXT PRIMARY KEY, delivery_number TEXT, customer_id TEXT, sales_invoice_id TEXT, date TEXT, location_id TEXT NOT NULL, reference TEXT, project_id TEXT, notes TEXT, document_status TEXT, created_by TEXT, created_at TEXT, updated_at TEXT, posted_at TEXT, voided_at TEXT, sales_order_id TEXT);
    CREATE TABLE delivery_note_lines (id TEXT PRIMARY KEY, delivery_note_id TEXT REFERENCES delivery_notes(id) ON DELETE CASCADE, item_id TEXT NOT NULL, description TEXT, quantity_micros INTEGER, project_id TEXT, sales_invoice_line_id TEXT, position INTEGER, unit_id TEXT);
    CREATE TABLE goods_receipts (id TEXT PRIMARY KEY, receipt_number TEXT, supplier_id TEXT, purchase_order_id TEXT, purchase_invoice_id TEXT, date TEXT, location_id TEXT NOT NULL, reference TEXT, project_id TEXT, notes TEXT, document_status TEXT, created_by TEXT, created_at TEXT, updated_at TEXT, posted_at TEXT, voided_at TEXT);
    CREATE TABLE goods_receipt_lines (id TEXT PRIMARY KEY, goods_receipt_id TEXT REFERENCES goods_receipts(id) ON DELETE CASCADE, item_id TEXT NOT NULL, description TEXT, quantity_micros INTEGER, unit_cost_minor INTEGER, project_id TEXT, purchase_order_line_id TEXT, purchase_invoice_line_id TEXT, position INTEGER, unit_id TEXT);
    INSERT INTO inventory_locations VALUES ('l'); INSERT INTO customers VALUES ('c'); INSERT INTO inventory_items VALUES ('i');
    INSERT INTO delivery_notes VALUES ('d','DN-1','c',NULL,'2026-12-01','l','PO',NULL,'n','posted','u','t','t','t',NULL,'o');
    INSERT INTO delivery_note_lines VALUES ('dl','d','i','x',10000,NULL,NULL,0,NULL);
  `);
  db.pragma("foreign_keys = OFF");
  db.transaction(() => migrateFlexibleDeliveryDocuments(db))();
  db.pragma("foreign_keys = ON");
  assert.deepEqual(db.pragma("foreign_key_check"), []);
  const row = db.prepare("SELECT n.sales_order_id, n.updates_stock, n.reference, l.item_id FROM delivery_notes n JOIN delivery_note_lines l ON l.delivery_note_id = n.id").get();
  assert.deepEqual(row, { sales_order_id: "o", updates_stock: 1, reference: "PO", item_id: "i" });
  db.prepare("DELETE FROM delivery_notes").run();
  assert.equal((db.prepare("SELECT COUNT(*) AS n FROM delivery_note_lines").get() as { n: number }).n, 0, "lines still go with their note");
});

test("the PDF prints what is on the note: its lines and links, never what the stock cost; amounts only when ticked", async () => {
  const { getDocumentViewData } = await import("../../src/modules/document-templates/document-data-extractor");
  const { renderLayoutDocument } = await import("../../src/modules/document-templates/layout/layout-html");
  const { pageLayoutOf } = await import("../../src/modules/document-templates/layout/page-layout");
  const templates = await import("../../src/modules/document-templates/template-service");
  const text = (type: string, id: string) => {
    const { data, settings, variant } = getDocumentViewData(businessId, userId, "Demo", "AED", type, id);
    const html = JSON.stringify(renderLayoutDocument(pageLayoutOf(settings)!, { data, settings, variant }));
    return { data, text: html.replace(/<style[\s\S]*?<\/style>/g, "").replace(/<[^>]+>/g, " ").replace(/\s+/g, " ") };
  };
  const line = { description: "Pump overhaul", quantity: "4", unitPrice: "250", discountType: "none", discountValue: "0", taxCodeId: tax };
  const quoteId = quotes.saveSalesQuote(businessId, userId, { customerId: customer, date: today, lines: [line] } as never, "issue");
  const orderId = orders.saveSalesOrder(businessId, userId, { customerId: customer, date: today, reference: "LPO-77", salesQuoteId: quoteId, lines: [line] } as never, "issue");
  const input = formData.newDeliveryNoteInput(businessId, userId, { orderId });
  const id = deliveries.saveDeliveryNote(businessId, userId, {
    ...input, subject: "Block C", notes: "Handed to the guard", contentSections: [section], locationId: location,
    lines: [input.lines[0], { itemId: stocked.id, description: "Valve as typed <b>", quantity: "1", unitPrice: "80" }, { description: "No price", quantity: "2" }],
  } as never, "post");
  const { quote_number: quoteNumber, order_number: orderNumber } = deliveries.getDeliveryNote(businessId, userId, id)!.delivery as Record<string, string>;

  const plain = text("delivery-note", id);
  for (const expected of ["DELIVERY NOTE", "Site Customer", "LPO-77", "Block C", "Level 2 plant room", "Handed to the guard", "Pump overhaul", "Valve as typed"]) assert.ok(plain.text.includes(expected), `${expected} printed`);
  for (const own of [quoteNumber, orderNumber]) assert.ok(!plain.text.includes(own), `${own} is ours, printed only when ticked`);
  assert.doesNotMatch(plain.text, /1,000\.00|250\.00|80\.00|Unit price|Amount/, "no amounts unless asked for");
  assert.deepEqual(plain.data.lines.map((row) => row.amount.replace(/[^\d.,]/g, "")), ["1,000.00", "80.00", ""]);
  assert.match(plain.data.total, /1,080\.00/, "prices as typed, not the stock's cost");

  templates.setDocumentFieldOverrides(businessId, userId, "delivery-note", id, { "lines.unit-price": true, "lines.amount": true, "totals.totals": true });
  assert.match(text("delivery-note", id).text, /250\.00.*1,000\.00.*1,080\.00/, "ticked on this note");

  const receiptId = receipts.saveGoodsReceipt(businessId, userId, { supplierId: supplier, date: today, reference: "DN-5", lines: [{ description: "Hired scaffold", quantity: "1", unitCost: "0" }] } as never, "post");
  const goods = text("goods-receipt", receiptId);
  assert.ok(goods.text.includes("Hired scaffold") && goods.text.includes("DN-5"));
  assert.ok(!goods.text.includes("Location"), "no location when no stock moved");
});

test("without inventory rights, a posted note's stock can't be taken back by saving it without stock", async () => {
  const { randomUUID } = await import("node:crypto");
  const { getSystemDb } = await import("../../src/core/db/system");
  const { memberships, users } = await import("../../src/core/db/system-schema");
  const seller = randomUUID();
  getSystemDb().insert(users).values({ id: seller, name: "Seller", email: `${seller}@example.test`, emailVerified: true, createdAt: new Date(), updatedAt: new Date(), isSuperAdmin: false, status: "active", maxBusinesses: 0, maxUsers: 0, isTenantAdmin: false }).run();
  getSystemDb().insert(memberships).values({ id: randomUUID(), businessId, userId: seller, role: "standard", modulesJson: JSON.stringify({ sales: ["view", "create", "edit", "post", "delete"] }), createdAt: new Date().toISOString() }).run();
  const id = deliveries.saveDeliveryNote(businessId, userId, note({ locationId: location, lines: [{ itemId: stocked.id, description: "Stock item", quantity: "1" }] }), "post");
  const before = stockOf(stocked.id);
  const input = deliveries.deliveryNoteToInput(deliveries.getDeliveryNote(businessId, userId, id)!);
  assert.throws(() => deliveries.saveDeliveryNote(businessId, seller, { ...input, updatesStock: false }, "post", id), /PERMISSION_DENIED/);
  assert.throws(() => deliveries.saveDeliveryNote(businessId, seller, { ...input, lines: [{ description: "Text only", quantity: "1" }] } as never, "post", id), /PERMISSION_DENIED/);
  assert.throws(() => deliveries.voidDeliveryNote(businessId, seller, id), /PERMISSION_DENIED/);
  assert.deepEqual([stockOf(stocked.id), journalsOf(id)], [before, 1]);
  // Without stock, sales rights are enough, start to end.
  const text = deliveries.saveDeliveryNote(businessId, seller, note(), "post");
  deliveries.voidDeliveryNote(businessId, seller, text);
  deliveries.voidDeliveryNote(businessId, userId, id);
});

test("an order and an invoice of another order can't be linked together", () => {
  const line = { description: "Works", quantity: "1", unitPrice: "100", discountType: "none", discountValue: "0", taxCodeId: tax };
  const order = () => orders.saveSalesOrder(businessId, userId, { customerId: customer, date: today, lines: [line] } as never, "issue");
  const [first, second] = [order(), order()];
  const invoiceId = invoices.createInvoice(businessId, userId, { customerId: customer, invoiceDate: today, dueDate: today, currencyCode: "AED", salesOrderId: first, lines: [{ ...line, salesAccountId: income }] } as never, "post");
  assert.throws(() => deliveries.saveDeliveryNote(businessId, userId, note({ salesOrderId: second, salesInvoiceId: invoiceId }), "draft"), /belongs to another order/);
  assert.ok(deliveries.saveDeliveryNote(businessId, userId, note({ salesOrderId: first, salesInvoiceId: invoiceId }), "draft"));
});
