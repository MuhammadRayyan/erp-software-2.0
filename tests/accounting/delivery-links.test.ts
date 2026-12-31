import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test, { afterEach } from "node:test";

// Delivery notes put on a sales invoice that is there already, and goods
// receipts on a bill: only the link changes, except that stock received
// before a posted bill takes the bill's cost; what it can't take is a cost of sales.

const { seedDemoData } = await import("../../src/core/db/seed");
const { getBusinessDb } = await import("../../src/core/db/business");
const { getBusinessTodayIso } = await import("../../src/core/format");
const { addDaysIso } = await import("../../src/core/dates");
const { createSupplier } = await import("../../src/modules/suppliers/supplier-service");
const { createCustomer } = await import("../../src/modules/customers/customer-service");
const { createProject } = await import("../../src/modules/projects/project-service");
const { createAndAddBusinessUser } = await import("../../src/core/permissions/membership-service");
const { saveInventoryItem, getInventoryItem } = await import("../../src/modules/inventory/inventory-item-service");
const { setFinancialLockDate } = await import("../../src/modules/accounting/services/financial-lock-service");
const { createReceipt } = await import("../../src/modules/receipts/receipt-service");
const orders = await import("../../src/modules/sales-orders/sales-order-service");
const purchaseOrders = await import("../../src/modules/purchase-orders/purchase-order-service");
const invoices = await import("../../src/modules/sales-invoices/invoice-service");
const reissue = await import("../support/reissue");
const creditNotes = await import("../../src/modules/sales-credit-notes/credit-note-service");
const debitNotes = await import("../../src/modules/debit-notes/debit-note-service");
const bills = await import("../../src/modules/purchase-invoices/purchase-invoice-service");
const receipts = await import("../../src/modules/inventory/goods-receipt-service");
const deliveries = await import("../../src/modules/inventory/delivery-note-service");
const formData = await import("../../src/modules/inventory/stock-document-form-data");
const { addDeliveriesToInvoice, deliveryLinkRights, listLinkableDeliveries, removeDeliveryFromInvoice } = await import("../../src/modules/documents/engine/delivery-links");
const { buildDocumentTemplateData } = await import("../../src/modules/document-templates/document-data-extractor");

const seeded = await seedDemoData();
const b = seeded.business.id;
const u = seeded.admin.id;
const { sqlite } = getBusinessDb(b, u);
const pluck = <T>(sql: string, ...params: unknown[]) => sqlite.prepare(sql).pluck().get(...params) as T;
const idOf = (value: unknown) => (typeof value === "string" ? value : (value as { id: string }).id);
const today = getBusinessTodayIso();
const yesterday = addDaysIso(today, -1);
const INCOME = "acct-sales-4000";
const EXPENSE = "acct-purchases-6100";
const INVENTORY = "acct-inventory-1210";
const VAT = pluck<string>("SELECT id FROM tax_codes WHERE rate_basis_points = 500 AND direction IN ('sales','both') AND is_active = 1 LIMIT 1");
const VAT_IN = "tax-uae-vat-5-purchases";
const BANK = pluck<string>("SELECT ledger_account_id FROM bank_accounts WHERE is_cash_account = 0 LIMIT 1");
const location = pluck<string>("SELECT id FROM inventory_locations WHERE is_active = 1 LIMIT 1");
const customerId = createCustomer(b, u, { name: "Link Customer", isActive: true });
const otherCustomer = createCustomer(b, u, { name: "Other Link Customer", isActive: true });
const supplierId = idOf(createSupplier(b, u, { name: "Link Supplier" } as never));
const projectId = idOf(createProject(b, u, { name: "Marina Tower", code: "MAR", customerId, status: "active" } as never));

const newItem = (name: string) => idOf(saveInventoryItem(b, u, {
  trackStock: true,
  sku: `LNK-${randomUUID().slice(0, 6)}`, name, unitId: pluck<string>("SELECT id FROM units_of_measure LIMIT 1"), salesPrice: "20", purchasePrice: "10",
  salesAccountId: INCOME, inventoryAssetAccountId: INVENTORY, costOfSalesAccountId: "acct-cost-sales-5000", isActive: true,
} as never));
type Line = { itemId?: string; description: string; quantity: string; unitPrice?: string; unitCost?: string; [key: string]: unknown };
const work: Line = { description: "Fit-out work", quantity: "1" };
/** Two saves can share a millisecond here, never in use: each document is a second after the one before. */
let clock = Date.now() - 86_400_000;
const stamp = () => new Date((clock += 1_000)).toISOString();
const dated = (table: string, id: string) => {
  const at = stamp();
  sqlite.prepare(`UPDATE ${table} SET created_at = ? ${table.endsWith("invoices") ? ", posted_at = CASE WHEN posted_at IS NULL THEN NULL ELSE ? END" : ""} WHERE id = ?`).run(at, ...(table.endsWith("invoices") ? [at] : []), id);
  return id;
};
const note = (lines: Line[], extra: object = {}, intent: "draft" | "post" = "post") =>
  dated("delivery_notes", deliveries.saveDeliveryNote(b, u, { customerId, date: today, locationId: location, updatesStock: false, lines, ...extra } as never, intent));
const salesLines = (lines: Line[]) => lines.map((line) => ({ discountType: "none", discountValue: "0", unitPrice: "100", salesAccountId: INCOME, taxCodeId: VAT, ...line }));
const invoice = (lines: Line[] = [work], intent: "draft" | "post" = "post", extra: object = {}) =>
  dated("sales_invoices", invoices.createInvoice(b, u, { customerId, invoiceDate: today, dueDate: today, currencyCode: "AED", lines: salesLines(lines), ...extra } as never, intent));
const order = (lines: Line[]) => orders.saveSalesOrder(b, u, { customerId, date: today, lines: salesLines(lines) } as never, "issue");
/** A delivery note made from the invoice, as its form saves it. */
const deliverFrom = (invoiceId: string, extra: object = {}, intent: "draft" | "post" = "post") =>
  dated("delivery_notes", deliveries.saveDeliveryNote(b, u, { ...formData.newDeliveryNoteInput(b, u, { invoiceId }), locationId: location, ...extra } as never, intent));
const receive = (lines: Line[], extra: object = {}) =>
  dated("goods_receipts", receipts.saveGoodsReceipt(b, u, { supplierId, date: today, locationId: location, lines: lines.map((line) => ({ unitCost: "10", ...line })), ...extra } as never, "post"));
let billNo = 0;
const bill = (lines: Line[], intent: "draft" | "post" = "post", extra: object = {}) =>
  dated("purchase_invoices", idOf(bills.savePurchaseInvoice(b, u, { supplierId, supplierInvoiceNumber: `LNK-${++billNo}`, invoiceDate: today, dueDate: today, currencyCode: "AED",
    lines: lines.map((line) => ({ discountType: "none", discountValue: "0", expenseAccountId: EXPENSE, taxCodeId: VAT_IN, ...line })), ...extra } as never, intent)));

const sales = {
  add: (invoiceId: string, ids: string[], by = u) => addDeliveriesToInvoice(b, by, "delivery-note", invoiceId, ids),
  remove: (invoiceId: string, id: string, by = u) => removeDeliveryFromInvoice(b, by, "delivery-note", invoiceId, id),
  offered: (invoiceId: string, search = "") => listLinkableDeliveries(b, u, "delivery-note", invoiceId, search).rows.map((row) => row.id),
};
const buys = {
  add: (billId: string, ids: string[]) => addDeliveriesToInvoice(b, u, "goods-receipt", billId, ids),
  remove: (billId: string, id: string) => removeDeliveryFromInvoice(b, u, "goods-receipt", billId, id),
  offered: (billId: string) => listLinkableDeliveries(b, u, "goods-receipt", billId).rows.map((row) => row.id),
};
const on = (id: string) => pluck<string | null>("SELECT COALESCE((SELECT sales_invoice_id FROM delivery_notes WHERE id = @id), (SELECT purchase_invoice_id FROM goods_receipts WHERE id = @id))", { id });
const nr = (id: string) => pluck<string>("SELECT COALESCE((SELECT delivery_number FROM delivery_notes WHERE id = @id), (SELECT receipt_number FROM goods_receipts WHERE id = @id), (SELECT invoice_number FROM sales_invoices WHERE id = @id), (SELECT internal_number FROM purchase_invoices WHERE id = @id))", { id });
const activity = (id: string) => pluck<string>("SELECT summary FROM activity_logs WHERE entity_id = ? ORDER BY created_at DESC, rowid DESC LIMIT 1", id);
const removable = (invoiceId: string, id: string) => invoices.getInvoice(b, u, invoiceId)!.deliveryNotes.find((row) => row.id === id)!.removable;
/** Everything of the invoice that must not move when a note is linked. */
const untouched = (table: "sales" | "purchase", id: string) => JSON.stringify([
  sqlite.prepare(`SELECT * FROM ${table}_invoices WHERE id = ?`).get(id),
  sqlite.prepare(`SELECT * FROM ${table}_invoice_lines WHERE ${table === "sales" ? "invoice_id" : "purchase_invoice_id"} = ? ORDER BY position`).all(id),
  sqlite.prepare("SELECT * FROM tax_entries WHERE source_id = ?").all(id),
  sqlite.prepare("SELECT COUNT(*) AS n, SUM(debit_minor) AS debit, SUM(credit_minor) AS credit FROM journal_lines").get(),
]);
const stockValue = (itemId: string) => pluck<number>("SELECT COALESCE(SUM(value_delta_minor), 0) FROM inventory_movements WHERE item_id = ?", itemId);
/** Inventory account less stock value; the same before and after means both moved together. */
const gap = () => pluck<number>("SELECT COALESCE(SUM(debit_minor - credit_minor), 0) FROM journal_lines WHERE account_id = ?", INVENTORY)
  - pluck<number>("SELECT COALESCE(SUM(m.value_delta_minor), 0) FROM inventory_movements m INNER JOIN inventory_items i ON i.id = m.item_id WHERE i.inventory_asset_account_id = ?", INVENTORY);

afterEach(() => {
  setFinancialLockDate(b, u, null);
  assert.deepEqual(sqlite.pragma("foreign_key_check"), []);
  assert.equal(pluck("SELECT COUNT(*) FROM (SELECT 1 FROM journal_lines GROUP BY journal_entry_id HAVING SUM(debit_minor) <> SUM(credit_minor))"), 0, "every journal balances");
});

test("the list: this customer's posted notes on no invoice, newest first, with order, subject or first line and project; searched on the server", () => {
  const orderId = order([work]);
  const invoiceId = invoice([work], "post", { salesOrderId: orderId });
  const old = note([{ description: "Marble tiles\nsecond row", quantity: "2" }], { date: yesterday, projectId });
  const ordered = note([work], { salesOrderId: orderId, subject: "Phase one" });
  const draft = note([work], {}, "draft");
  const foreign = note([work], { customerId: otherCustomer });
  const elsewhere = note([work], { salesOrderId: order([work]) });
  const taken = note([work]);
  sales.add(invoice(), [taken]);
  const voided = note([work]);
  deliveries.voidDeliveryNote(b, u, voided);

  assert.deepEqual(sales.offered(invoiceId), [ordered, old]);
  assert.deepEqual(listLinkableDeliveries(b, u, "delivery-note", invoiceId).rows.map(({ orderNumber, about, projectName }) => [orderNumber, about, projectName]),
    [[pluck("SELECT order_number FROM sales_orders WHERE id = ?", orderId), "Phase one", null], [null, "Marble tiles", "Marina Tower"]]);
  assert.deepEqual([sales.offered(invoiceId, "marble"), sales.offered(invoiceId, "MARINA"), sales.offered(invoiceId, nr(ordered)), sales.offered(invoiceId, "100%_")], [[old], [old], [ordered], []]);

  // The server refuses what the list leaves out, and then links none of them.
  for (const [id, message] of [
    [draft, /^Post delivery note .+ first\.$/], [voided, /is cancelled\.$/], [foreign, /is from another customer\.$/], [taken, /is already on sales invoice/], [randomUUID(), /not found/],
    [elsewhere, new RegExp(`^Delivery note ${nr(elsewhere)} belongs to order .+, and this sales invoice to order .+\\.$`)],
  ] as [string, RegExp][]) {
    assert.throws(() => sales.add(invoiceId, [ordered, id]), { message });
    assert.equal(on(ordered), null);
  }
  assert.throws(() => sales.add(invoiceId, []), /Tick a delivery note first/);

  // More than one page: said so, and found by searching.
  for (let index = 0; index < 50; index++) note([work]);
  const page = listLinkableDeliveries(b, u, "delivery-note", invoiceId);
  assert.deepEqual([page.rows.length, page.more, sales.offered(invoiceId, "marble")], [50, true, [old]]);
});

test("four notes on one posted invoice that is paid and sent as an e-invoice: only the links change", () => {
  const item = newItem("Chair");
  receive([{ itemId: item, description: "Chair", quantity: "10" }]);
  const stocked = note([{ itemId: item, description: "Chair", quantity: "3" }], { updatesStock: true });
  const proofs = [note([{ itemId: item, description: "Chair", quantity: "1" }]), note([{ description: "Fitted", quantity: "1" }]), note([{ description: "Cleaned", quantity: "1" }])];
  const invoiceId = invoice([{ itemId: item, description: "Chair", quantity: "4" }, { description: "Labour", quantity: "1" }]);
  createReceipt(b, u, { customerId, date: today, bankAccountId: BANK, amount: "100.00", allocations: [{ invoiceId, amount: "100.00" }] } as never);
  sqlite.prepare("DELETE FROM einvoice_documents WHERE source_id = ?").run(invoiceId);
  sqlite.prepare("INSERT INTO einvoice_documents (id, source_type, source_id, document_type, uuid, specification_version, status, created_at, updated_at) VALUES (?, 'sales_invoice', ?, 'invoice', ?, '1.0.5', 'Accepted', ?, ?)").run(randomUUID(), invoiceId, randomUUID(), today, today);
  setFinancialLockDate(b, u, today);

  const before = [untouched("sales", invoiceId), stockValue(item)];
  sales.add(invoiceId, [stocked, ...proofs, stocked]);
  assert.deepEqual([untouched("sales", invoiceId), stockValue(item)], before);
  assert.deepEqual([stocked, ...proofs].map(on), Array(4).fill(invoiceId));
  const record = invoices.getInvoice(b, u, invoiceId)!;
  assert.deepEqual(record.lines.map((line) => line.deliveredMicros), [40_000, 0], "another free-text line is not taken for the invoice's");
  assert.equal(activity(invoiceId), `Added delivery notes ${[stocked, ...proofs].map(nr).join(", ")} to sales invoice ${nr(invoiceId)}`);
  for (const id of [stocked, ...proofs]) assert.equal(activity(id), `Added delivery note ${nr(id)} to sales invoice ${nr(invoiceId)}`);

  // The PDF knows their numbers, oldest first; a void note is left out.
  deliveries.voidDeliveryNote(b, u, (setFinancialLockDate(b, u, null), proofs[2]));
  assert.equal(buildDocumentTemplateData(b, u, "Links", "AED", "sales-invoice", invoiceId).data.deliveryNotes, [stocked, proofs[0], proofs[1]].map(nr).join(", "));

  // Taken off again, also the one with stock: it was there before the invoice.
  for (const id of [stocked, proofs[0]]) {
    assert.equal(removable(invoiceId, id), true);
    sales.remove(invoiceId, id);
    assert.equal(activity(invoiceId), `Took delivery note ${nr(id)} off sales invoice ${nr(invoiceId)}`);
    assert.equal(activity(id), `Took delivery note ${nr(id)} off sales invoice ${nr(invoiceId)}`);
  }
  assert.deepEqual([on(stocked), untouched("sales", invoiceId), stockValue(item)], [null, ...before]);
  assert.throws(() => sales.remove(invoiceId, stocked), /no longer on this sales invoice/);
  assert.throws(() => sales.remove(invoiceId, proofs[2]), /is cancelled/);
});

test("order: a note without one counts on the invoice's while it is on it; taken off, it is as before", () => {
  const item = newItem("Desk");
  const orderId = order([{ itemId: item, description: "Desk", quantity: "5" }]);
  const invoiceId = invoice([{ itemId: item, description: "Desk", quantity: "5" }], "draft", { salesOrderId: orderId });
  const loose = note([{ itemId: item, description: "Desk", quantity: "2" }]);
  const toDeliver = () => getInventoryItem(b, u, item)!.toDeliverMicros;
  assert.equal(toDeliver(), 50_000);
  sales.add(invoiceId, [loose]);
  assert.equal(toDeliver(), 30_000);
  sales.remove(invoiceId, loose);
  assert.deepEqual([toDeliver(), pluck("SELECT sales_order_id FROM delivery_notes WHERE id = ?", loose)], [50_000, null]);

  // An ordered note on an invoice without an order keeps its own.
  const ordered = note([{ itemId: item, description: "Desk", quantity: "1" }], { salesOrderId: orderId });
  const free = invoice([work], "draft");
  sales.add(free, [ordered]);
  assert.equal(pluck("SELECT sales_order_id FROM delivery_notes WHERE id = ?", ordered), orderId);
  invoices.deleteInvoice(b, u, free);
  assert.deepEqual([on(ordered), pluck("SELECT sales_order_id FROM delivery_notes WHERE id = ?", ordered)], [null, orderId]);
});

test("a draft: notes made after it are not made from it, so posting, voiding and invoicing again all work", () => {
  const item = newItem("Lamp");
  receive([{ itemId: item, description: "Lamp", quantity: "5" }]);
  const invoiceId = invoice([{ itemId: item, description: "Lamp", quantity: "2" }], "draft");
  const later = note([{ itemId: item, description: "Lamp", quantity: "2" }], { updatesStock: true });
  sales.add(invoiceId, [later]);
  invoices.postInvoice(b, u, invoiceId);
  sqlite.prepare("UPDATE sales_invoices SET posted_at = ? WHERE id = ?").run(stamp(), invoiceId);
  assert.deepEqual([invoices.getInvoice(b, u, invoiceId)!.editLock, removable(invoiceId, later), reissue.canVoidInvoice(b, u, invoiceId)], [null, true, true]);
  invoices.voidInvoice(b, u, invoiceId);
  assert.equal(on(later), null);
  const again = invoice([{ itemId: item, description: "Lamp", quantity: "2" }]);
  assert.ok(sales.offered(again).includes(later));
  sales.add(again, [later]);
  assert.throws(() => sales.add(invoiceId, [note([work])]), /This sales invoice is cancelled/);
});

test("voiding: a note without stock made from the invoice comes off, drafts too; one that moved stock blocks it and stays", () => {
  const item = newItem("Shelf");
  receive([{ itemId: item, description: "Shelf", quantity: "10" }]);
  const lines = [{ itemId: item, description: "Shelf", quantity: "4" }];
  const invoiceId = invoice(lines);
  const proof = deliverFrom(invoiceId, { updatesStock: false, lines });
  const draft = deliverFrom(invoiceId, { updatesStock: true, lines }, "draft");
  assert.deepEqual([removable(invoiceId, proof), removable(invoiceId, draft), reissue.canVoidInvoice(b, u, invoiceId)], [true, true, true]);
  invoices.voidInvoice(b, u, invoiceId);
  assert.deepEqual([on(proof), on(draft), pluck("SELECT document_status FROM delivery_notes WHERE id = ?", proof)], [null, null, "posted"]);
  assert.equal(activity(proof), `Took delivery note ${nr(proof)} off cancelled sales invoice ${nr(invoiceId)}`);

  const second = invoice(lines);
  sales.add(second, [proof]);
  const moved = deliverFrom(second, { updatesStock: true, lines });
  const message = `Delivery note ${nr(moved)} moved stock for this sales invoice. Cancel the delivery note first.`;
  assert.equal(removable(second, moved), false);
  assert.throws(() => sales.remove(second, moved), { message: `Delivery note ${nr(moved)} moved stock for this sales invoice, so it stays on it. Cancel the delivery note instead.` });
  assert.throws(() => invoices.voidInvoice(b, u, second), { message });
  assert.equal(reissue.getReissuePlan(b, u, second).method, "credit_note");
  deliveries.voidDeliveryNote(b, u, moved);
  invoices.voidInvoice(b, u, second);
  assert.deepEqual([on(proof), on(moved)], [null, second]);
});

test("the note's own Sales invoice field still works, and the invoices it leaves and joins say so", () => {
  const [first, second] = [invoice(), invoice()];
  const id = note([work]);
  const save = (salesInvoiceId: string, extra: object = {}) => deliveries.saveDeliveryNote(b, u, { ...deliveries.deliveryNoteToInput(deliveries.getDeliveryNote(b, u, id)!), salesInvoiceId, ...extra } as never, "post", id);
  save(first);
  assert.deepEqual([on(id), activity(first)], [first, `Added delivery note ${nr(id)} to sales invoice ${nr(first)}`]);
  save(second);
  assert.deepEqual([activity(first), activity(second)], [`Took delivery note ${nr(id)} off sales invoice ${nr(first)}`, `Added delivery note ${nr(id)} to sales invoice ${nr(second)}`]);
  const count = () => pluck<number>("SELECT COUNT(*) FROM activity_logs WHERE entity_id IN (?, ?)", first, second);
  const before = count();
  save(second, { notes: "Signed" });
  assert.equal(count(), before, "nothing to say when the link stays");
  save("");
  assert.deepEqual([on(id), activity(second)], [null, `Took delivery note ${nr(id)} off sales invoice ${nr(second)}`]);
});

test("refused on a cancelled invoice and one waiting for approval; taking a note off a cancelled one frees it", () => {
  const cancelled = invoice();
  const id = note([work]);
  sales.add(cancelled, [id]);
  const creditNoteId = creditNotes.cancelInvoiceWithCreditNote(b, u, cancelled);
  const cn = pluck<string>("SELECT credit_note_number FROM sales_credit_notes WHERE id = ?", creditNoteId);
  assert.throws(() => sales.add(cancelled, [note([work])]), { message: `This sales invoice is cancelled by credit note ${cn}.` });
  assert.throws(() => sales.offered(cancelled), /is cancelled by credit note/);
  sales.remove(cancelled, id);
  assert.ok(sales.offered(invoice()).includes(id));

  const waiting = invoice([work], "draft");
  sqlite.prepare("UPDATE sales_invoices SET document_status = 'pending_approval' WHERE id = ?").run(waiting);
  assert.throws(() => sales.add(waiting, [id]), /waiting for approval/);
  sqlite.prepare("UPDATE sales_invoices SET document_status = 'draft' WHERE id = ?").run(waiting);
});

test("rights: editing the invoice (posting too once posted) and seeing the notes", async () => {
  const member = async (name: string, capabilities: Record<string, string[]>) =>
    (await createAndAddBusinessUser(b, u, { name, email: `${name}@links.test`, password: "password123", role: "standard", capabilities } as never)).userId;
  const [viewer, editor, poster, storekeeper] = [
    await member("viewer", { sales: ["view"], inventory: ["view", "edit", "post"] }), await member("editor", { sales: ["view", "edit"] }),
    await member("poster", { sales: ["view", "edit", "post"] }), await member("store", { inventory: ["view", "create", "edit", "post"] }),
  ];
  const [draft, posted] = [invoice([work], "draft"), invoice()];
  const id = note([work]);
  const rights = (by: string, documentStatus: string) => deliveryLinkRights(b, by, "delivery-note", { documentStatus, cancelled: false }).add;
  for (const [by, invoiceId, allowed] of [[viewer, draft, false], [storekeeper, draft, false], [editor, draft, true], [editor, posted, false], [poster, posted, true]] as const) {
    assert.equal(rights(by, invoiceId === draft ? "draft" : "posted"), allowed);
    if (!allowed) {
      assert.throws(() => sales.add(invoiceId, [id], by), /PERMISSION_DENIED/);
      continue;
    }
    sales.add(invoiceId, [id], by);
    assert.throws(() => sales.remove(invoiceId, id, viewer), /PERMISSION_DENIED/);
    sales.remove(invoiceId, id, by);
  }
  assert.throws(() => listLinkableDeliveries(b, storekeeper, "delivery-note", draft), /PERMISSION_DENIED/);
  assert.deepEqual(["void", "pending_approval"].map((status) => rights(u, status)), [false, false]);
});

test("receipts on a posted bill: their stock takes the bill's cost, to the fils over all of them", () => {
  const start = gap();
  const item = newItem("Pump");
  const three = [1, 2, 3].map(() => receive([{ itemId: item, description: "Pump", quantity: "1", unitCost: "30" }]));
  const billId = bill([{ itemId: item, description: "Pump", quantity: "3", unitPrice: "40", discountType: "fixed", discountValue: "20" }]);
  const billed = 10_000;
  assert.equal(gap() - start, billed - 9_000);
  const before = untouched("purchase", billId);
  assert.deepEqual(buys.offered(billId).slice(0, 3), [...three].reverse());
  buys.add(billId, three);
  assert.deepEqual([untouched("purchase", billId), stockValue(item), gap()], [before, billed, start]);
  assert.equal(activity(billId), `Added goods receipts ${three.map(nr).join(", ")} to purchase invoice ${nr(billId)}`);

  // Its stock has the bill's cost now, so it stays until the bill is void; then it is free again.
  assert.throws(() => buys.remove(billId, three[0]), { message: `Goods receipt ${nr(three[0])} took its stock cost from this purchase invoice, so it stays on it. Use Refund or cancel on the purchase invoice to free it.` });
  bills.voidPurchaseInvoice(b, u, billId);
  assert.deepEqual(three.map(on), [null, null, null]);

  // One by one comes to the same.
  const second = bill([{ itemId: item, description: "Pump", quantity: "3", unitPrice: "40", discountType: "fixed", discountValue: "15" }]);
  for (const id of three) buys.add(second, [id]);
  assert.deepEqual([stockValue(item), gap()], [10_500, start]);
  bills.voidPurchaseInvoice(b, u, second);
  const third = bill([{ itemId: item, description: "Pump", quantity: "2", unitPrice: "40" }, { itemId: item, description: "Pump", quantity: "1", unitPrice: "20.01" }]);
  for (const id of three) buys.add(third, [id]);
  assert.deepEqual([stockValue(item), gap()], [10_001, start]);
  bills.voidPurchaseInvoice(b, u, third);
  // Two that reach over both prices.
  const both = receive([{ itemId: item, description: "Pump", quantity: "2", unitCost: "30" }]);
  const fourth = bill([{ itemId: item, description: "Pump", quantity: "2", unitPrice: "40" }, { itemId: item, description: "Pump", quantity: "1", unitPrice: "20" }]);
  buys.add(fourth, [three[0]]);
  buys.add(fourth, [both]);
  assert.equal(pluck("SELECT SUM(value_delta_minor) FROM inventory_movements WHERE source_id IN (?, ?)", three[0], both), 10_000);
  bills.voidPurchaseInvoice(b, u, fourth);
  receipts.voidGoodsReceipt(b, u, both);

  // Added to a draft they wait, can come off, and take the cost when it is posted, also one made after the draft.
  const draft = bill([{ itemId: item, description: "Pump", quantity: "4", unitPrice: "50" }], "draft");
  const later = receive([{ itemId: item, description: "Pump", quantity: "1", unitCost: "30" }]);
  buys.add(draft, [...three, later]);
  buys.remove(draft, later);
  buys.add(draft, [later]);
  bills.postPurchaseInvoiceDoc(b, u, draft);
  sqlite.prepare("UPDATE purchase_invoices SET posted_at = ? WHERE id = ?").run(stamp(), draft);
  assert.deepEqual([stockValue(item), gap()], [20_000, start]);
  bills.voidPurchaseInvoice(b, u, draft);
  assert.equal(on(later), null);
});

test("a receipt whose stock can't take the posted bill's cost still goes on it: the difference is a cost of sales", () => {
  const start = gap();
  const add = (name: string, billed: Line, before: (itemId: string) => void = () => {}) => {
    const item = newItem(name);
    const line = { itemId: item, description: name, quantity: "2" };
    const receiptId = receive([line], { date: yesterday });
    const billId = bill([{ ...line, unitPrice: "12", ...billed }], "post", billed.extra as object);
    before(item);
    const vat = JSON.stringify(sqlite.prepare("SELECT * FROM tax_entries WHERE source_id = ?").all(billId));
    buys.add(billId, [receiptId]);
    assert.equal(on(receiptId), billId);
    assert.equal(JSON.stringify(sqlite.prepare("SELECT * FROM tax_entries WHERE source_id = ?").all(billId)), vat, "VAT stays");
    return { item, receiptId, billId, notes: bills.getPurchaseInvoice(b, u, billId)!.stockDifferences };
  };
  const use = (itemId: string) => note([{ itemId, description: "Out", quantity: "1" }], { updatesStock: true });

  const used = add("Used valve", { quantity: "2", description: "Used valve" }, use);
  assert.deepEqual([stockValue(used.item), gap() - start, used.notes], [1_000, 0, [{ amountMinor: 400, why: "Used valve was used before the invoice" }]]);
  const closed = add("Closed valve", { quantity: "2", description: "Closed valve" }, () => setFinancialLockDate(b, u, yesterday));
  setFinancialLockDate(b, u, null);
  assert.deepEqual([stockValue(closed.item), gap() - start, closed.notes.map((entry) => entry.amountMinor)], [2_000, 0, [400]]);
  // One of the two is billed: the other stays in stock at its cost, not billed yet.
  const fewer = add("Fewer valves", { quantity: "1", description: "Fewer valves" });
  assert.deepEqual([stockValue(fewer.item), gap() - start, fewer.notes.map((entry) => entry.amountMinor)], [2_200, -1_000, []]);
  // Added after another receipt that covers the bill: it isn't billed, so it keeps its cost and books nothing.
  const beside = receive([{ itemId: fewer.item, description: "Fewer valves", quantity: "3" }]);
  buys.add(fewer.billId, [beside]);
  assert.deepEqual([stockValue(fewer.item), bills.getPurchaseInvoice(b, u, fewer.billId)!.stockDifferences], [5_200, []]);

  // One after the other, both used: one sentence.
  const start2 = gap();
  const twice = newItem("Twice added");
  const [three, four] = ["3", "4"].map((quantity) => receive([{ itemId: twice, description: "Twice added", quantity }], { date: yesterday }));
  const seven = bill([{ itemId: twice, description: "Twice added", quantity: "7", unitPrice: "12" }]);
  use(twice);
  buys.add(seven, [three]);
  buys.add(seven, [four]);
  assert.deepEqual([bills.getPurchaseInvoice(b, u, seven)!.stockDifferences, gap()], [[{ amountMinor: 1_400, why: "Twice added was used before the invoice" }], start2]);

  // The bill's own month is closed: its entry stays as it is.
  const item = newItem("Late valve");
  const line = { itemId: item, description: "Late valve", quantity: "2" };
  const receiptId = receive([line], { date: yesterday });
  const old = bill([{ ...line, unitPrice: "12" }], "post", { invoiceDate: yesterday });
  use(item);
  setFinancialLockDate(b, u, yesterday);
  const before = [stockValue(item), gap(), untouched("purchase", old)];
  assert.throws(() => buys.add(old, [receiptId]), /Books are closed up to .+\. This changes the entry of purchase invoice .+: open the period in Settings first, and close it again after\.$/);
  assert.deepEqual([on(receiptId), stockValue(item), gap(), untouched("purchase", old)], [null, ...before]);
});

test("bills: another order's receipt, a cancelled bill, and receipts without stock", () => {
  const item = newItem("Cable");
  const newOrder = () => idOf(purchaseOrders.savePurchaseOrder(b, u, { supplierId, date: today, lines: [{ itemId: item, description: "Cable", quantity: "1", unitPrice: "10", discountType: "none", discountValue: "0", taxCodeId: VAT_IN }] } as never, "issue"));
  const line = { itemId: item, description: "Cable", quantity: "1", unitPrice: "10" };
  const billId = bill([line], "post", { purchaseOrderId: newOrder() });
  const elsewhere = receive([line], { purchaseOrderId: newOrder() });
  assert.ok(!buys.offered(billId).includes(elsewhere));
  assert.throws(() => buys.add(billId, [elsewhere]), /belongs to order .+, and this purchase invoice to order/);

  // Without stock: no cost to take, so it comes off again and never blocks a void.
  const proof = receive([line], { updatesStock: false });
  buys.add(billId, [proof]);
  buys.remove(billId, proof);
  buys.add(billId, [proof]);
  bills.voidPurchaseInvoice(b, u, billId);
  assert.equal(on(proof), null);

  const cancelled = bill([line]);
  debitNotes.saveDebitNote(b, u, { supplierId, purchaseInvoiceId: cancelled, date: today, currencyCode: "AED", lines: [{ ...line, expenseAccountId: EXPENSE, taxCodeId: VAT_IN, discountType: "none", discountValue: "0" }] } as never, "post");
  assert.throws(() => buys.add(cancelled, [proof]), /This purchase invoice is cancelled by debit note/);
});

test("Details: the part with the button shows before the first note is on the invoice, and nothing without the button", async () => {
  const { createElement } = await import("react");
  const { renderToStaticMarkup } = await import("react-dom/server");
  const { RelatedDocuments } = await import("../../src/components/documents/related-documents");
  const html = (rows: { id: string; number: string; date: string }[], actions?: string) => renderToStaticMarkup(createElement(RelatedDocuments, { title: "Delivery notes", numberLabel: "Delivery note", basePath: "/x", rows, columns: [], actions }));
  assert.equal(html([]), "");
  assert.match(html([], "Add delivery notes"), /<h2[^>]*>Delivery notes<\/h2>Add delivery notes<\/div><\/section>$/, "title and button only");
  assert.match(html([{ id: "a", number: "DEL-1", date: "2026-01-01" }], "Add delivery notes"), /Add delivery notes<\/div><div[^>]*>.*<table.*DEL-1/);

  // The page gives the button to the invoices that can take notes.
  const add = (documentStatus: string, cancelled = false) => deliveryLinkRights(b, u, "delivery-note", { documentStatus, cancelled }).add;
  assert.deepEqual([add("draft"), add("posted"), add("pending_approval"), add("void"), add("posted", true)], [true, true, false, false, false]);
});
