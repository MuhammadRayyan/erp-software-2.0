import assert from "node:assert/strict";
import test, { afterEach } from "node:test";

// Goods sent back to a supplier: the debit note's line of an item meets the
// stock adjustment that takes the goods out on one account, and the note says
// what is still in stock. Its number field is that of the supplier's paper.

const { seedDemoData } = await import("../../src/core/db/seed");
const { getBusinessDb } = await import("../../src/core/db/business");
const { formatDate, getBusinessTodayIso } = await import("../../src/core/format");
const { createSupplier } = await import("../../src/modules/suppliers/supplier-service");
const { createCustomer } = await import("../../src/modules/customers/customer-service");
const { createProject } = await import("../../src/modules/projects/project-service");
const { saveInventoryItem } = await import("../../src/modules/inventory/inventory-item-service");
const { saveStockAdjustment, voidStockAdjustment } = await import("../../src/modules/inventory/stock-adjustment-service");
const orders = await import("../../src/modules/purchase-orders/purchase-order-service");
const { setFinancialLockDate } = await import("../../src/modules/accounting/services/financial-lock-service");
const { addDeliveriesToInvoice, listReceiptsLeftOff } = await import("../../src/modules/documents/engine/delivery-links");
const { addDaysIso } = await import("../../src/core/dates");
const receipts = await import("../../src/modules/inventory/goods-receipt-service");
const bills = await import("../../src/modules/purchase-invoices/purchase-invoice-service");
const { recodeSelectedLines } = await import("../../src/modules/accounting/services/find-and-recode-service");
const deliveries = await import("../../src/modules/inventory/delivery-note-service");
const { saveCurrency } = await import("../../src/modules/currency/exchange-rate");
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
const newItem = (name: string) => idOf(saveInventoryItem(b, u, { trackStock: true, sku: `DNG-${++number}`, name, unitId: pluck("SELECT id FROM units_of_measure LIMIT 1"), salesPrice: "150", purchasePrice: "90", salesAccountId: "acct-sales-4000", inventoryAssetAccountId: INVENTORY, costOfSalesAccountId: "acct-cost-sales-5000", isActive: true } as never));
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
const COSTS = "acct-cost-sales-5000";
/** Inventory account less stock, stock adjustments and cost of sales, from here on. */
const watch = () => {
  const now = () => [ledger(INVENTORY) - stock(), ledger(ADJUSTMENTS), ledger(COSTS)];
  const before = now();
  return () => now().map((value, index) => value - before[index]);
};
const receive = (source: { invoiceId?: string; orderId?: string }, quantity: string, extra: object = {}) => receipts.saveGoodsReceipt(b, u, {
  supplierId, purchaseInvoiceId: source.invoiceId ?? "", purchaseOrderId: source.orderId ?? "", date: today, locationId: location, updatesStock: true,
  lines: receipts.goodsReceiptLinesFromSource(b, u, source).slice(0, 1).map((entry) => ({ ...entry, quantity })), ...extra,
} as never, "post");
const order = (itemId: string, quantity: string, unitPrice: string) => idOf(orders.savePurchaseOrder(b, u, { supplierId, date: today, currencyCode: "AED", lines: [line(itemId, quantity, unitPrice)] } as never, "issue"));

afterEach(() => {
  setFinancialLockDate(b, u, null);
  assert.deepEqual(sqlite.pragma("foreign_key_check"), []);
  assert.equal(pluck("SELECT COUNT(*) FROM (SELECT 1 FROM journal_lines GROUP BY journal_entry_id HAVING SUM(debit_minor) <> SUM(credit_minor))"), 0, "every journal balances");
});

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
  const since = watch();
  assert.deepEqual(inStock(debit(buy([line(never, "3", "90")], false), ["3"])), []);
  assert.deepEqual(since(), [0, 0, 0], "it left the inventory account, where the bill put it");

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

test("a short delivery: what never came leaves the inventory account, only what came waits to be taken out", () => {
  const since = watch();
  const fan = newItem("Fan V");
  const billId = buy([line(fan, "6", "90")], false);
  receive({ invoiceId: billId }, "4");
  const missing = debit(billId, ["2"]);
  assert.deepEqual([inStock(missing), since()], [[], [0, 0, 0]]);

  // One of the four goes back as well: that one is in stock until it is taken out.
  const back = debit(billId, ["1"]);
  assert.deepEqual([inStock(missing), inStock(back), since()], [[], [["Fan V", "1"]], [0, -9_000, 0]]);
  takeOut(back);
  assert.deepEqual([inStock(back), since()], [[], [0, 0, 0]]);

  // The note for the missing ones void: the other one is then for one that never came.
  const both = watch();
  const other = buy([line(newItem("Fan W"), "6", "90")], false);
  receive({ invoiceId: other }, "4");
  const [first, second] = [debit(other, ["2"]), debit(other, ["1"])];
  notes.voidDebitNote(b, u, first);
  assert.deepEqual([inStock(second), both()], [[], [9_000, 0, 0]], "one more is still to come, at 90.00");

  // Both on one note: two of three never came.
  const third = buy([line(newItem("Fan X"), "6", "90")], false);
  receive({ invoiceId: third }, "4");
  const mixed = debit(third, ["3"]);
  assert.deepEqual(goodsStillInStock(b, u, mixed).map(({ quantity, canStay }) => [quantity, canStay]), [["1", false]]);
});

test("goods that come after the debit note, or a receipt that is void again: the note follows, in a closed period the receipt is refused", () => {
  const since = watch();
  const billId = buy([line(newItem("Late fan"), "6", "90")], false);
  const noteId = debit(billId, ["2"]);
  assert.deepEqual([inStock(noteId), since()], [[], [36_000, 0, 0]], "four are still to come");
  const receiptId = receive({ invoiceId: billId }, "6");
  assert.deepEqual([inStock(noteId), since()], [[["Late fan", "2"]], [0, -18_000, 0]]);
  assert.match(pluck<string>("SELECT summary FROM activity_logs WHERE entity_id = ? ORDER BY rowid DESC LIMIT 1", noteId), /^Posted debit note DN-\d+ again: what was received of its goods changed$/);
  receipts.voidGoodsReceipt(b, u, receiptId);
  assert.deepEqual([inStock(noteId), since()], [[], [36_000, 0, 0]]);
  receive({ invoiceId: billId }, "4");
  assert.deepEqual([inStock(noteId), since()], [[], [0, 0, 0]]);

  const old = buy([line(newItem("Closed fan"), "6", "90")], false);
  const yesterday = addDaysIso(today, -1);
  sqlite.prepare("UPDATE purchase_invoices SET invoice_date = ? WHERE id = ?").run(yesterday, old);
  const closed = debit(old, ["2"], { date: yesterday });
  setFinancialLockDate(b, u, yesterday);
  assert.throws(() => receive({ invoiceId: old }, "6"), /Books are closed up to/);
  receive({ invoiceId: old }, "4");
  assert.deepEqual(inStock(closed), []);
});

test("goods received on the order count, less what its other bills wait for; the bill names a receipt that isn't on it", () => {
  const since = watch();
  const item = newItem("Ordered fan");
  const orderId = order(item, "10", "90");
  const receiptId = receive({ orderId }, "8");
  const onOrder = (quantity: string) => idOf(bills.savePurchaseInvoice(b, u, { supplierId, purchaseOrderId: orderId, supplierInvoiceNumber: `DNG-${++number}`, invoiceDate: today, dueDate: today, currencyCode: "AED", lines: [line(item, quantity, "90")] } as never, "post"));
  const [one, two] = [onOrder("5"), onOrder("5")];
  assert.deepEqual(listReceiptsLeftOff(b, u, one), [], "eight don't fit on a bill for five");
  const missing = debit(two, ["2"]);
  assert.deepEqual([inStock(missing), since()], [[], [0, 0, 0]], "8 came, 10 were billed");
  const back = debit(one, ["1"]);
  assert.deepEqual([inStock(back), since()], [[["Ordered fan", "1"]], [0, -9_000, 0]]);
  takeOut(back);
  assert.deepEqual(since(), [0, 0, 0]);
  assert.equal(pluck("SELECT purchase_invoice_id FROM goods_receipts WHERE id = ?", receiptId), null);

  // Received at 40 on the order, all delivered, billed at 55: nothing is left in Inventory, the dearer price is a cost at once. The receipt is named until it is on the bill.
  const priced = watch();
  const used = newItem("Dearer on the bill");
  const second = order(used, "10", "40");
  const came = receive({ orderId: second }, "10");
  deliveries.saveDeliveryNote(b, u, { customerId, date: today, locationId: location, updatesStock: true, lines: [{ itemId: used, description: "Out", quantity: "10" }] } as never, "post");
  const billId = idOf(bills.savePurchaseInvoice(b, u, { supplierId, purchaseOrderId: second, supplierInvoiceNumber: `DNG-${++number}`, invoiceDate: today, dueDate: today, currencyCode: "AED", lines: [line(used, "10", "55")] } as never, "post"));
  assert.deepEqual([listReceiptsLeftOff(b, u, billId).map(({ id }) => id), priced()], [[came], [0, 0, 55_000]]);
  addDeliveriesToInvoice(b, u, "goods-receipt", billId, [came]);
  assert.deepEqual([listReceiptsLeftOff(b, u, billId), priced()], [[], [0, 0, 55_000]]);
});

test("a receipt on no bill counts when it was there first; a bill edited afterwards and a new project take the note along", () => {
  const since = watch();
  const loose = newItem("Loose fan");
  receipts.saveGoodsReceipt(b, u, { supplierId, date: today, locationId: location, updatesStock: true, lines: [{ itemId: loose, description: "Loose fan", quantity: "6", unitCost: "90" }] } as never, "post");
  const noteId = debit(buy([line(loose, "6", "90")], false), ["2"]);
  assert.deepEqual([inStock(noteId), since()], [[["Loose fan", "2"]], [0, -18_000, 0]]);
  // The next delivery isn't this bill's.
  const waiting = watch();
  const next = newItem("Next fan");
  const early = debit(buy([line(next, "6", "90")], false), ["2"]);
  receipts.saveGoodsReceipt(b, u, { supplierId, date: today, locationId: location, updatesStock: true, lines: [{ itemId: next, description: "Next fan", quantity: "6", unitCost: "90" }] } as never, "post");
  assert.deepEqual([inStock(early), waiting()[1]], [[], 0]);

  const repriced = watch();
  const item = newItem("Repriced fan");
  const billId = buy([line(item, "6", "90")], false);
  debit(billId, ["2"]);
  const { invoice } = bills.getPurchaseInvoice(b, u, billId)!;
  const edit = (extra: object, header: object = {}) => bills.savePurchaseInvoice(b, u, { supplierId, supplierInvoiceNumber: invoice.supplierInvoiceNumber, invoiceDate: today, dueDate: today, currencyCode: "AED", ...header, lines: [line(item, "6", "90", extra)] } as never, "post", billId);
  edit({ unitPrice: "100" });
  assert.deepEqual(repriced(), [40_000, 0, 2_000], "four are still to come at 100.00, and 20.00 wasn't credited");

  // A price reduction stands on the cost of sales: it goes to the bill's new project there.
  const moved = buy([line(newItem("Moved fan"), "3", "90")]);
  const cheaper = debit(moved, [], { lines: [{ ...noteFormStart(b, u, "purchases", moved)!.lines[0], unitPrice: "10" }] });
  const { lineId } = sqlite.prepare("SELECT id AS lineId FROM purchase_invoice_lines WHERE purchase_invoice_id = ?").get(moved) as { lineId: string };
  recodeSelectedLines(b, u, { lines: [{ lineId, sourceType: "purchase_invoice", sourceId: moved }], action: { type: "project", targetProjectId: projectId } });
  assert.equal(pluck("SELECT jl.project_id FROM journal_lines jl INNER JOIN journal_entries je ON je.id = jl.journal_entry_id WHERE je.source_type = 'debit_note' AND je.source_id = ? AND jl.account_id = ?", cheaper, COSTS), projectId);
});

test("a price reduction comes off the cost of sales and only asks; goods can be said to stay", () => {
  const since = watch();
  const item = newItem("Cheaper fan");
  const billId = buy([line(item, "6", "90")]);
  const start = noteFormStart(b, u, "purchases", billId)!;
  const cheaper = debit(billId, [], { lines: [{ ...start.lines[0], unitPrice: "10", description: "Price reduction" }] });
  assert.deepEqual(goodsStillInStock(b, u, cheaper).map(({ quantity, asked, canStay }) => [quantity, asked, canStay]), [["6", true, true]]);
  assert.deepEqual(since(), [0, 0, -6_000]);
  notes.keepDebitedGoods(b, u, cheaper, item);
  assert.deepEqual([inStock(cheaper), since()], [[], [0, 0, -6_000]]);
  // What is left is an amount, one line of 480.00: it is for all six.
  const rest = debit(billId, []);
  assert.equal(notes.getDebitNote(b, u, rest)!.lines[0].quantityMicros, 10_000);
  assert.deepEqual([inStock(rest), since()], [[["Cheaper fan", "6"]], [0, -48_000, -6_000]]);
  notes.voidDebitNote(b, u, rest);
  notes.voidDebitNote(b, u, cheaper);

  // The price put right afterwards: the goods go back after all.
  const typo = debit(billId, [], { lines: [{ ...start.lines[0], quantity: "2", unitPrice: "9" }] });
  notes.saveDebitNote(b, u, { supplierId, purchaseInvoiceId: billId, date: today, currencyCode: "AED", lines: [{ ...start.lines[0], quantity: "2" }] } as never, "post", typo);
  assert.deepEqual([goodsStillInStock(b, u, typo).map(({ quantity, asked }) => [quantity, asked]), since()], [[["2", false]], [0, -18_000, 0]]);
  // Paid back in full, and they stay.
  notes.keepDebitedGoods(b, u, typo, item);
  assert.deepEqual([inStock(typo), since()], [[], [0, 0, -18_000]]);
  assert.equal(notes.getDebitNote(b, u, typo)!.lines[0].expenseAccountId, COSTS);

  // Before anything came it is a price reduction too, not goods that never came; missing goods credited a little lower are missing.
  const before = watch();
  const early = buy([line(newItem("Early fan"), "6", "90")], false);
  debit(early, [], { lines: [{ ...noteFormStart(b, u, "purchases", early)!.lines[0], unitPrice: "10" }] });
  assert.deepEqual(before(), [54_000, 0, -6_000]);
  const short = watch();
  const fee = buy([line(newItem("Fee fan"), "6", "90")], false);
  receive({ invoiceId: fee }, "4");
  debit(fee, [], { lines: [{ ...noteFormStart(b, u, "purchases", fee)!.lines[0], quantity: "2", unitPrice: "80" }] });
  assert.deepEqual(short(), [0, 0, 2_000], "20.00 is not credited");
});

test("to the fils: discounts, VAT that can't be claimed, dollars and parts that don't divide", () => {
  const since = watch();
  const item = newItem("Thirds");
  // Three for 100.00, one came; the other two on two notes.
  const billId = buy([line(item, "3", "100", { discountType: "fixed", discountValue: "200" })], false);
  receive({ invoiceId: billId }, "1");
  for (let part = 0; part < 2; part += 1) debit(billId, [], { lines: [{ ...noteFormStart(b, u, "purchases", billId)!.lines[0], quantity: "1", unitPrice: "33.33", discountType: "none", discountValue: "0" }] });
  const [gap, adjustments, costs] = since();
  assert.deepEqual([gap, adjustments, Math.abs(costs) <= 1], [0, 0, true]);

  const dollars = watch();
  saveCurrency(b, u, { code: "USD", name: "US Dollar", symbol: "$", minorUnit: 2, isActive: true } as never);
  const abroad = idOf(createSupplier(b, u, { name: "Fans Inc", defaultCurrencyCode: "USD" } as never));
  const usd = { supplierId: abroad, currencyCode: "USD", exchangeRateToBase: "3.672500", exchangeRateDate: today, exchangeRateSource: "Manual" };
  const code = "vat5-blocked-notes";
  const columns = (sqlite.pragma("table_info(tax_codes)") as { name: string }[]).map((column) => column.name);
  sqlite.prepare(`INSERT INTO tax_codes (${columns.join(", ")}) SELECT ${columns.map((name) => (name === "id" ? "?" : name === "name" ? "'Blocked 5% notes'" : name === "is_recoverable" ? "0" : name)).join(", ")} FROM tax_codes WHERE id = ?`).run(code, VAT);
  const fromAbroad = idOf(bills.savePurchaseInvoice(b, u, { ...usd, supplierInvoiceNumber: `DNG-${++number}`, invoiceDate: today, dueDate: today, lines: [line(newItem("Dollar fan"), "7", "11.11", { taxCodeId: code })] } as never, "post"));
  receive({ invoiceId: fromAbroad }, "4", { supplierId: abroad });
  const start = noteFormStart(b, u, "purchases", fromAbroad)!;
  notes.saveDebitNote(b, u, { supplierId: abroad, purchaseInvoiceId: fromAbroad, date: today, currencyCode: "USD", lines: [{ ...start.lines[0], quantity: "3" }] } as never, "post");
  const [left, waiting, rounding] = dollars();
  assert.deepEqual([left, waiting, Math.abs(rounding) <= 2], [0, 0, true]);
});

test("the supplier's credit note number is printed and found; the paper names his invoice", () => {
  const billId = buy([line("", "1", "100")], false);
  const noteId = debit(billId, ["1"], { reference: "TCN-4471" });
  const { data } = getDocumentViewData(b, u, "Business", "AED", "debit-note", noteId);
  const printed = JSON.stringify(data);
  assert.match(printed, /Supplier's credit note no\."\s*,"value":"TCN-4471"/);
  const [theirs, ours] = [pluck<string>("SELECT supplier_invoice_number FROM purchase_invoices WHERE id = ?", billId), pluck<string>("SELECT internal_number FROM purchase_invoices WHERE id = ?", billId)];
  const date = pluck<string>("SELECT invoice_date FROM purchase_invoices WHERE id = ?", billId);
  assert.equal(data.dueDate, `${theirs} (${formatDate(date, "DD MMM YYYY")})`);
  assert.ok(!printed.includes(ours), "our own number means nothing to him");
  assert.deepEqual(listDocuments("debit-note", b, u, { q: "tcn-4471" } as never).rows.map((row: { id: string }) => row.id), [noteId]);
  assert.ok(searchBusiness(b, u, "TCN-4471").some((result) => result.path === `/purchases/debit-notes/${noteId}`));
});
