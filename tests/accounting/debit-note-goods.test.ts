import assert from "node:assert/strict";
import test from "node:test";

// Goods sent back to a supplier: the debit note's line of an item meets the
// stock adjustment that takes the goods out on one account, and the note says
// what is still in stock. Its number field is that of the supplier's paper.

const { seedDemoData } = await import("../../src/core/db/seed");
const { getBusinessDb } = await import("../../src/core/db/business");
const { getBusinessTodayIso } = await import("../../src/core/format");
const { createSupplier } = await import("../../src/modules/suppliers/supplier-service");
const { createCustomer } = await import("../../src/modules/customers/customer-service");
const { createProject } = await import("../../src/modules/projects/project-service");
const { saveInventoryItem } = await import("../../src/modules/inventory/inventory-item-service");
const { saveStockAdjustment, voidStockAdjustment } = await import("../../src/modules/inventory/stock-adjustment-service");
const receipts = await import("../../src/modules/inventory/goods-receipt-service");
const bills = await import("../../src/modules/purchase-invoices/purchase-invoice-service");
const notes = await import("../../src/modules/debit-notes/debit-note-service");
const { goodsStillInStock } = await import("../../src/modules/debit-notes/goods-in-stock");
const { noteFormStart } = await import("../../src/modules/documents/note-start-service");
const { listDocuments } = await import("../../src/modules/documents/lists/document-list-sources");
const { searchBusiness } = await import("../../src/modules/search/search-service");
const { getDocumentViewData } = await import("../../src/modules/document-templates/document-data-extractor");

const seeded = await seedDemoData();
const b = seeded.business.id;
const u = seeded.admin.id;
const { sqlite } = getBusinessDb(b, u);
const pluck = <T>(sql: string, ...params: unknown[]) => sqlite.prepare(sql).pluck().get(...params) as T;
const idOf = (value: unknown) => (typeof value === "string" ? value : (value as { id: string }).id);
const today = getBusinessTodayIso();
const INVENTORY = "acct-inventory-1210", ADJUSTMENTS = "acct-inventory-adjustment-5010", EXPENSE = "acct-purchases-6100", VAT = "tax-uae-vat-5-purchases";
const location = pluck<string>("SELECT id FROM inventory_locations WHERE is_active = 1 LIMIT 1");
const supplierId = idOf(createSupplier(b, u, { name: "Fan Supplier" } as never));
const customerId = idOf(createCustomer(b, u, { name: "Fan Customer", isActive: true } as never));
const projectId = idOf(createProject(b, u, { name: "Fan Tower", code: "FAN", customerId, status: "active" } as never));
let number = 0;
const newItem = (name: string) => idOf(saveInventoryItem(b, u, { sku: `DNG-${++number}`, name, unitId: pluck("SELECT id FROM units_of_measure LIMIT 1"), salesPrice: "150", purchasePrice: "90", salesAccountId: "acct-sales-4000", inventoryAssetAccountId: INVENTORY, costOfSalesAccountId: "acct-cost-sales-5000", isActive: true } as never));
const line = (itemId: string, quantity: string, unitPrice: string, extra: object = {}) => ({ itemId, description: "Fan J", quantity, unitPrice, discountType: "none", discountValue: "0", expenseAccountId: EXPENSE, taxCodeId: VAT, ...extra });
const buy = (lines: object[], received = true) => {
  const billId = idOf(bills.savePurchaseInvoice(b, u, { supplierId, supplierInvoiceNumber: `DNG-${++number}`, invoiceDate: today, dueDate: today, currencyCode: "AED", lines } as never, "post"));
  sqlite.prepare("UPDATE purchase_invoices SET created_at = '2026-01-01T00:00:00.000Z', posted_at = '2026-01-01T00:00:00.000Z' WHERE id = ?").run(billId);
  const input = { supplierId, purchaseInvoiceId: billId, date: today, locationId: location, updatesStock: true, lines: receipts.goodsReceiptLinesFromSource(b, u, { invoiceId: billId }) };
  if (received) receipts.saveGoodsReceipt(b, u, input as never, "post");
  return billId;
};
/** The debit note as its form saves it, with what came from the bill; `quantities` per line. */
const debit = (billId: string, quantities: string[], extra: object = {}, intent: "draft" | "post" = "post") => {
  const start = noteFormStart(b, u, "purchases", billId)!;
  return notes.saveDebitNote(b, u, { supplierId, purchaseInvoiceId: billId, date: today, currencyCode: "AED", reference: start.reference, amountsIncludeTax: start.amountsIncludeTax, projectId: start.projectId, lines: start.lines.map((entry, index) => ({ ...entry, quantity: quantities[index] ?? entry.quantity })), ...extra } as never, intent);
};
const ledger = (accountId: string) => pluck<number>("SELECT COALESCE(SUM(debit_minor - credit_minor), 0) FROM journal_lines WHERE account_id = ?", accountId);
const stock = () => pluck<number>("SELECT COALESCE(SUM(value_delta_minor), 0) FROM inventory_movements");
/** The adjustment the note's page opens, posted as it stands. */
const takeOut = (noteId: string) => {
  const query = new URL(goodsStillInStock(b, u, noteId)[0].adjustment, "http://x").searchParams;
  return idOf(saveStockAdjustment(b, u, { date: today, itemId: query.get("itemId"), quantityChange: query.get("quantity"), reason: query.get("reason"), notes: query.get("notes"), locationId: query.get("locationId"), projectId: query.get("projectId") ?? "" } as never, "post"));
};
const inStock = (noteId: string) => goodsStillInStock(b, u, noteId).map(({ name, quantity }) => [name, quantity]);

test("6 bought at 90, 2 debited and taken out: inventory equals the stock, stock adjustments end at zero", () => {
  const before = { gap: ledger(INVENTORY) - stock(), adjustments: ledger(ADJUSTMENTS), inventory: ledger(INVENTORY) };
  const fan = newItem("Fan J");
  const billId = buy([line(fan, "6", "90"), { ...line("", "1", "50"), description: "Freight" }]);
  const start = noteFormStart(b, u, "purchases", billId)!;
  assert.deepEqual(start.lines.map((entry) => entry.expenseAccountId), [ADJUSTMENTS, EXPENSE], "an item on the account of stock adjustments, any other line on the bill's own");
  assert.equal(start.reference, "", "the supplier's credit note has a number of its own");

  const noteId = notes.saveDebitNote(b, u, { supplierId, purchaseInvoiceId: billId, date: today, currencyCode: "AED", reference: "", lines: [{ ...start.lines[0], quantity: "2" }] } as never, "draft");
  assert.deepEqual(inStock(noteId), [], "a draft has debited nothing");
  notes.postDraftDebitNote(b, u, noteId);
  assert.deepEqual(inStock(noteId), [["Fan J", "2"]]);
  assert.equal(ledger(ADJUSTMENTS) - before.adjustments, -18_000);
  const adjustment = takeOut(noteId);
  assert.deepEqual([ledger(INVENTORY) - before.inventory, ledger(INVENTORY) - stock(), ledger(ADJUSTMENTS)], [36_000, before.gap, before.adjustments]);
  assert.deepEqual(inStock(noteId), [], "said and done");
  voidStockAdjustment(b, u, adjustment);
  assert.deepEqual(inStock(noteId), [["Fan J", "2"]]);

  // Its words can be edited; the item stays with the line. Void, it says nothing.
  const { note, lines } = notes.getDebitNote(b, u, noteId)!;
  assert.equal(lines[0].itemId, fan);
  notes.saveDebitNote(b, u, { supplierId, purchaseInvoiceId: billId, date: note.debitNoteDate, currencyCode: "AED", reference: "CN-9", lines: [{ ...start.lines[0], quantity: "2", description: "Fans sent back" }] } as never, "post", noteId);
  assert.deepEqual(inStock(noteId), [["Fan J", "2"]]);
  notes.voidDebitNote(b, u, noteId);
  assert.deepEqual(inStock(noteId), []);
});

test("nothing is said of goods that aren't in stock, or that were debited on another account; a project comes along", () => {
  const never = newItem("Never received");
  assert.deepEqual(inStock(debit(buy([line(never, "3", "90")], false), ["3"])), []);

  const item = newItem("Dearer than agreed");
  const billId = buy([line(item, "4", "90", { projectId })]);
  const start = noteFormStart(b, u, "purchases", billId)!;
  assert.deepEqual(inStock(debit(billId, ["1"], { lines: [{ ...start.lines[0], quantity: "1", expenseAccountId: EXPENSE }] })), [], "a price reduction on a cost account");
  const noteId = debit(billId, ["2.5"]);
  assert.deepEqual(inStock(noteId), [["Dearer than agreed", "2.5"]]);
  takeOut(noteId);
  assert.equal(pluck("SELECT COALESCE(SUM(debit_minor - credit_minor), 0) FROM journal_lines WHERE account_id = ? AND project_id = ?", ADJUSTMENTS, projectId), 0, "zero on the project too");
  // An item that isn't on the bill is no item of the note.
  const stranger = notes.saveDebitNote(b, u, { supplierId, date: today, currencyCode: "AED", lines: [line(item, "1", "10")] } as never, "post");
  assert.equal(notes.getDebitNote(b, u, stranger)!.lines[0].itemId, null);
});

test("the supplier's credit note number is printed and found; the paper names his invoice", () => {
  const billId = buy([line("", "1", "100")], false);
  const noteId = debit(billId, ["1"], { reference: "TCN-4471" });
  const { data } = getDocumentViewData(b, u, "Business", "AED", "debit-note", noteId);
  const printed = JSON.stringify(data);
  assert.match(printed, /Supplier's credit note no\."\s*,"value":"TCN-4471"/);
  const [theirs, ours] = [pluck<string>("SELECT supplier_invoice_number FROM purchase_invoices WHERE id = ?", billId), pluck<string>("SELECT internal_number FROM purchase_invoices WHERE id = ?", billId)];
  assert.ok(printed.includes(`${theirs} (${ours})`));
  assert.deepEqual(listDocuments("debit-note", b, u, { q: "tcn-4471" } as never).rows.map((row: { id: string }) => row.id), [noteId]);
  assert.ok(searchBusiness(b, u, "TCN-4471").some((result) => result.path === `/purchases/debit-notes/${noteId}`));
});
