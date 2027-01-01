import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test, { afterEach } from "node:test";

// What can still be changed on a posted document. A closed period, a finalized
// VAT return and received stock hold the figures, not the due date, reference
// and wording; a delivery note or goods receipt without stock is held by none
// of them. And the void in the lists says no where the window Cancel would ask.

const { seedDemoData } = await import("../../src/core/db/seed");
const { getBusinessDb } = await import("../../src/core/db/business");
const { getBusinessTodayIso, formatDate } = await import("../../src/core/format");
const { addDaysIso } = await import("../../src/core/dates");
const { reconcileBusinessDatabase } = await import("../../src/core/db/reconciliation");
const { createCustomer } = await import("../../src/modules/customers/customer-service");
const { createSupplier } = await import("../../src/modules/suppliers/supplier-service");
const { saveInventoryItem } = await import("../../src/modules/inventory/inventory-item-service");
const { saveCurrency, saveExchangeRate } = await import("../../src/modules/currency/exchange-rate");
const { setFinancialLockDate } = await import("../../src/modules/accounting/services/financial-lock-service");
const { getReceivablesAging, getPayablesAging } = await import("../../src/modules/reports/aging-service");
const { getCustomerStatement } = await import("../../src/modules/reports/customer-statement-service");
const { createReceipt } = await import("../../src/modules/receipts/receipt-service");
const { createSupplierPayment } = await import("../../src/modules/supplier-payments/supplier-payment-service");
const { saveCreditNote } = await import("../../src/modules/sales-credit-notes/credit-note-service");
const orders = await import("../../src/modules/purchase-orders/purchase-order-service");
const { createProject } = await import("../../src/modules/projects/project-service");
const deliveries = await import("../../src/modules/inventory/delivery-note-service");
const goods = await import("../../src/modules/inventory/goods-receipt-service");
const invoices = await import("../../src/modules/sales-invoices/invoice-service");
const bills = await import("../../src/modules/purchase-invoices/purchase-invoice-service");
const { deliveryNoteInvoiceInput } = await import("../../src/modules/sales-invoices/invoice-from-delivery-note");

type Side = "sales" | "purchases";
const seeded = await seedDemoData();
const b = seeded.business.id;
const u = seeded.admin.id;
const { sqlite } = getBusinessDb(b, u);
const pluck = <T>(sql: string, ...params: unknown[]) => sqlite.prepare(sql).pluck().get(...params) as T;
const rows = (sql: string, ...params: unknown[]) => sqlite.prepare(sql).all(...params);
const idOf = (value: unknown) => (typeof value === "string" ? value : (value as { id: string }).id);
const today = getBusinessTodayIso();
const day = (offset: number) => addDaysIso(today, offset);
const old = day(-40);
const lockedTo = day(-30);
const INCOME = "acct-sales-4000";
const EXPENSE = "acct-purchases-6100";
const VAT = pluck<string>("SELECT id FROM tax_codes WHERE rate_basis_points = 500 AND direction IN ('sales','both') AND vat_category = 'standard' AND is_active = 1 LIMIT 1");
const VAT_IN = "tax-uae-vat-5-purchases";
const BANK = pluck<string>("SELECT ledger_account_id FROM bank_accounts WHERE is_cash_account = 0 LIMIT 1");
const location = pluck<string>("SELECT id FROM inventory_locations WHERE is_active = 1 LIMIT 1");
const customerId = createCustomer(b, u, { name: "Rules Customer", isActive: true });
const otherCustomer = createCustomer(b, u, { name: "Another Customer", isActive: true });
const supplierId = idOf(createSupplier(b, u, { name: "Rules Supplier" } as never));
const projectId = idOf(createProject(b, u, { name: "Villa works", code: "VILLA", customerId, status: "active" } as never));
const item = idOf(saveInventoryItem(b, u, {
  trackStock: true,
  sku: "RUL-1", name: "Valve", unitId: pluck<string>("SELECT id FROM units_of_measure LIMIT 1"), salesPrice: "20", purchasePrice: "10",
  salesAccountId: INCOME, inventoryAssetAccountId: "acct-inventory-1210", costOfSalesAccountId: "acct-cost-sales-5000", isActive: true,
} as never));
saveCurrency(b, u, { code: "USD", name: "US Dollar", symbol: "$", minorUnit: 2, isActive: true } as never);
saveExchangeRate(b, u, { currencyCode: "USD", rateDate: old, rateToBase: "3.6725", source: "CBUAE", sourceReference: "rules test" } as never);

type Line = Record<string, unknown>;
const work: Line = { description: "Work", quantity: "2", unitPrice: "100" };
const more: Line = { description: "Transport", quantity: "1", unitPrice: "33.33" };
const priced = (lines: Line[], extra: object) => lines.map((line) => ({ discountType: "none", discountValue: "0", projectId: "", ...extra, ...line }));
let supplierNo = 0;
const inputOf = {
  sales: (lines: Line[], extra: object = {}) => ({ customerId, invoiceDate: old, dueDate: day(-10), currencyCode: "AED", lines: priced(lines, { salesAccountId: INCOME, taxCodeId: VAT }), ...extra }) as never,
  purchases: (lines: Line[], extra: object = {}) => ({ supplierId, supplierInvoiceNumber: `R-${++supplierNo}`, invoiceDate: old, dueDate: day(-10), currencyCode: "AED", lines: priced(lines, { expenseAccountId: EXPENSE, taxCodeId: VAT_IN }), ...extra }) as never,
};
const post = (side: Side, lines: Line[] = [work, more], extra: object = {}) =>
  side === "sales" ? invoices.createInvoice(b, u, inputOf.sales(lines, extra), "post") : idOf(bills.savePurchaseInvoice(b, u, inputOf.purchases(lines, extra), "post"));
const edit = (side: Side, id: string, lines: Line[] = [work, more], extra: object = {}) => {
  if (side === "sales") invoices.updateInvoice(b, u, id, inputOf.sales(lines, extra), "post");
  else bills.savePurchaseInvoice(b, u, inputOf.purchases(lines, extra), "post", id);
};
const get = (side: Side, id: string) => (side === "sales" ? invoices.getInvoice(b, u, id)! : bills.getPurchaseInvoice(b, u, id)!);
const nr = (id: string) => pluck<string>("SELECT invoice_number FROM sales_invoices WHERE id = ? UNION ALL SELECT internal_number FROM purchase_invoices WHERE id = ?", id, id);
/** Everything the closed month was reported from: entries, VAT rows, stock and what settles what. */
const ledger = () => ["journal_entries", "journal_lines", "tax_entries", "inventory_movements", "receipt_allocations", "supplier_payment_allocations", "sales_credit_note_allocations"].map((table) => rows(`SELECT * FROM ${table} ORDER BY id`));
const taxLock = (date: string | null) => sqlite.prepare("UPDATE business_tax_settings SET tax_lock_date = ? WHERE id = 'default'").run(date);
const closedText = `Books are closed up to ${formatDate(lockedTo)}.`;
const HELD = "Only the due date, reference and wording can be changed.";

afterEach(() => {
  setFinancialLockDate(b, u, null);
  taxLock(null);
  assert.deepEqual(sqlite.pragma("foreign_key_check"), []);
  assert.equal(getReceivablesAging(b, u).tieOut.differenceMinor, 0, "receivables equal the ledger");
  assert.equal(getPayablesAging(b, u).tieOut.differenceMinor, 0, "payables equal the ledger");
  assert.deepEqual(Object.entries(reconcileBusinessDatabase(sqlite)).filter(([, value]) => value !== 0), []);
  // The audit file names the lines of the VAT rows.
  assert.equal(pluck("SELECT COUNT(*) FROM tax_entries te WHERE te.source_type = 'sales_invoice' AND NOT EXISTS (SELECT 1 FROM sales_invoice_lines l WHERE l.id = te.source_line_id)"), 0);
  assert.equal(pluck("SELECT COUNT(*) FROM tax_entries te WHERE te.source_type = 'purchase_invoice' AND NOT EXISTS (SELECT 1 FROM purchase_invoice_lines l WHERE l.id = te.source_line_id)"), 0);
});

test("a delivery note and a goods receipt without stock are not held by a closed period", () => {
  const plain = { customerId, date: old, updatesStock: false, lines: [{ description: "Chairs", quantity: "2" }] };
  const note = idOf(deliveries.saveDeliveryNote(b, u, plain as never, "post"));
  const draft = idOf(deliveries.saveDeliveryNote(b, u, plain as never, "draft"));
  const receipt = idOf(goods.saveGoodsReceipt(b, u, { supplierId, date: old, updatesStock: false, lines: [{ itemId: item, description: "Valve", quantity: "2", unitCost: "10" }] } as never, "post"));
  setFinancialLockDate(b, u, today);
  const before = ledger();
  const again = (id: string) => deliveries.deliveryNoteToInput(deliveries.getDeliveryNote(b, u, id)!);
  assert.equal(deliveries.getDeliveryNote(b, u, note)!.editLock, null);
  deliveries.saveDeliveryNote(b, u, { ...again(note), reference: "Signed by Ali" }, "post", note);
  deliveries.saveDeliveryNote(b, u, again(draft), "post", draft);
  deliveries.saveDeliveryNote(b, u, plain as never, "post");
  goods.saveGoodsReceipt(b, u, { ...goods.goodsReceiptToInput(goods.getGoodsReceipt(b, u, receipt)!), reference: "R-1" }, "post", receipt);
  // Made to move stock, it would be in the closed month.
  assert.throws(() => goods.saveGoodsReceipt(b, u, { ...goods.goodsReceiptToInput(goods.getGoodsReceipt(b, u, receipt)!), updatesStock: true }, "post", receipt), /Books are closed/);
  goods.voidGoodsReceipt(b, u, receipt);
  deliveries.voidDeliveryNote(b, u, draft);
  assert.deepEqual(ledger(), before);
  assert.deepEqual(rows("SELECT document_status, reference FROM delivery_notes WHERE id IN (?, ?) ORDER BY document_status", note, draft), [{ document_status: "posted", reference: "Signed by Ali" }, { document_status: "void", reference: null }]);

  // It can be put on an invoice of the open month.
  setFinancialLockDate(b, u, lockedTo);
  const { initial, lines } = deliveryNoteInvoiceInput(b, u, note, { rateBasisPoints: 500 } as never) as unknown as { initial: object; lines: Line[] };
  const invoiceId = invoices.createInvoice(b, u, { ...initial, invoiceDate: today, dueDate: today, deliveryNoteId: note, currencyCode: "AED", lines: priced(lines, {}).map((line) => ({ ...line, unitPrice: "10", salesAccountId: INCOME, taxCodeId: VAT })) } as never, "post");
  assert.equal(pluck("SELECT sales_invoice_id FROM delivery_notes WHERE id = ?", note), invoiceId);
});

test("one that moved stock in the closed month stays as it is, and its form says why", () => {
  const receipt = idOf(goods.saveGoodsReceipt(b, u, { supplierId, date: old, locationId: location, lines: [{ itemId: item, description: "Valve", quantity: "10", unitCost: "10" }] } as never, "post"));
  const input = () => goods.goodsReceiptToInput(goods.getGoodsReceipt(b, u, receipt)!);
  assert.equal(goods.getGoodsReceipt(b, u, receipt)!.editLock, null);
  setFinancialLockDate(b, u, lockedTo);
  assert.equal(goods.getGoodsReceipt(b, u, receipt)!.editLock?.text, `${closedText} This goods receipt moved stock in it: date, items, quantities, costs, location and project stay.`);
  const before = ledger();
  goods.saveGoodsReceipt(b, u, { ...input(), reference: "R-7" }, "post", receipt);
  assert.deepEqual([pluck("SELECT reference FROM goods_receipts WHERE id = ?", receipt), ledger()], ["R-7", before], "its wording is in no ledger");
  assert.throws(() => goods.saveGoodsReceipt(b, u, { ...input(), date: today }, "post", receipt), /Books are closed/);
  assert.throws(() => goods.saveGoodsReceipt(b, u, { ...input(), updatesStock: false }, "post", receipt), /Books are closed/, "nor is its stock taken back");
  assert.throws(() => goods.voidGoodsReceipt(b, u, receipt, { day: old }), /Books are closed/);
  assert.throws(() => deliveries.saveDeliveryNote(b, u, { customerId, date: old, locationId: location, updatesStock: true, lines: [{ itemId: item, description: "Valve", quantity: "1" }] } as never, "post"), /Books are closed/);

  // Sold in the open month and taken back: stock and its cost on one day, the note's own, or the one that is chosen.
  const sold = (date: string) => idOf(deliveries.saveDeliveryNote(b, u, { customerId, date, locationId: location, updatesStock: true, lines: [{ itemId: item, description: "Valve", quantity: "2" }] } as never, "post"));
  const days = (id: string) => [rows("SELECT date, value_delta_minor AS value FROM inventory_movements WHERE source_type = 'delivery_note_void' AND source_id = ?", id), rows("SELECT source_type AS type, date FROM journal_entries WHERE source_id = ? ORDER BY source_type", id)];
  const own = sold(today);
  deliveries.voidDeliveryNote(b, u, own);
  assert.deepEqual(days(own), [[{ date: today, value: 2_000 }], []]);
  setFinancialLockDate(b, u, null);
  const closed = sold(old);
  setFinancialLockDate(b, u, lockedTo);
  deliveries.voidDeliveryNote(b, u, closed);
  assert.deepEqual(days(closed), [[{ date: today, value: 2_000 }], [{ type: "delivery_note", date: old }, { type: "delivery_note_void", date: today }]]);
  // The goods themselves came in the closed month: they go out today.
  goods.voidGoodsReceipt(b, u, receipt);
  assert.deepEqual(rows("SELECT date, quantity_delta_micros AS quantity FROM inventory_movements WHERE source_type = 'goods_receipt_void' AND source_id = ?", receipt), [{ date: today, quantity: -100_000 }]);
});

for (const side of ["sales", "purchases"] as const) {
  test(`${side}: in a closed period the due date, reference and wording can change, the figures can't`, () => {
    const id = post(side);
    const part = { date: today, bankAccountId: BANK, amount: "50.00" };
    if (side === "sales") createReceipt(b, u, { customerId, ...part, allocations: [{ invoiceId: id, amount: "50.00" }] } as never);
    else createSupplierPayment(b, u, { supplierId, ...part, allocations: [{ invoiceId: id, amount: "50.00" }] } as never);
    assert.equal(get(side, id).editLock, null);
    assert.equal(get(side, id).paymentStatus, "overdue");
    setFinancialLockDate(b, u, lockedTo);
    const lock = `${closedText} ${HELD} For the rest, cancel it with a corrected copy.`;
    assert.deepEqual(get(side, id).editLock, { text: lock, held: ["party", "dates", "lines", "goods", "accounts", "projects"] });

    const before = ledger();
    const aging = () => (side === "sales" ? getReceivablesAging(b, u) : getPayablesAging(b, u));
    const bucket = () => aging().rows.find((row) => (row as unknown as { number: string }).number === nr(id) || JSON.stringify(row).includes(nr(id)))!.age_bucket;
    assert.equal(bucket(), "1–30");
    const total = JSON.stringify(aging().tieOut);
    edit(side, id, [{ ...work, description: "Work at the villa" }, more], { dueDate: day(20), reference: "PO-55", notes: "Thank you", subject: "Villa" });
    assert.deepEqual(ledger(), before, "not a row of the ledger, the VAT return or the settlement moved");
    const invoice = get(side, id);
    assert.deepEqual([invoice.invoice.dueDate, invoice.invoice.reference, invoice.lines[0].description, invoice.paymentStatus], [day(20), "PO-55", "Work at the villa", "partially_paid"]);
    assert.equal(bucket(), "Current", "the ageing follows the due date");
    assert.equal(JSON.stringify(aging().tieOut), total);
    assert.match(pluck<string>("SELECT summary FROM activity_logs WHERE entity_id = ? ORDER BY created_at DESC, rowid DESC LIMIT 1", id), /ledger unchanged$/);

    const refused = (what: string, lines?: Line[], extra?: object) => assert.throws(() => edit(side, id, lines, { dueDate: day(20), ...extra }), { message: lock }, what);
    refused("amount", [{ ...work, unitPrice: "101" }, more]);
    refused("a line less", [work]);
    refused("account", [{ ...work, ...(side === "sales" ? { salesAccountId: pluck("SELECT id FROM accounts WHERE type = 'income' AND is_active = 1 AND id <> ?", INCOME) } : { expenseAccountId: pluck("SELECT id FROM accounts WHERE type = 'expense' AND is_active = 1 AND id <> ?", EXPENSE) }) }, more]);
    refused("tax code", [{ ...work, taxCodeId: "tax-out-of-scope" }, more]);
    refused("date, also into the open month", undefined, { invoiceDate: today });
    if (side === "sales") refused("supply emirate", undefined, { supplyEmirate: "sharjah" });
    assert.deepEqual(ledger(), before);

    setFinancialLockDate(b, u, null);
    const open = post(side, undefined, { invoiceDate: today, dueDate: today });
    setFinancialLockDate(b, u, lockedTo);
    assert.throws(() => edit(side, open, undefined, { invoiceDate: old }), /Books are closed/, "nor is one moved into the closed month");
  });

  test(`${side}: a finalized VAT return holds party, dates, amounts and VAT, not accounts and projects, and keeps its rows`, () => {
    const id = post(side);
    taxLock(lockedTo);
    const held = `Its VAT return is finalized, so the ${side === "sales" ? "customer" : "supplier"}, dates, amounts and VAT stay. To change those, reopen the VAT period or cancel it with a corrected copy.`;
    assert.deepEqual(get(side, id).editLock, { text: held, held: ["party", "dates", "lines", "goods"] });
    const emirate = pluck("SELECT default_supply_emirate FROM business_tax_settings WHERE id = 'default'");
    sqlite.prepare("UPDATE business_tax_settings SET default_supply_emirate = ? WHERE id = 'default'").run(emirate === "sharjah" ? "dubai" : "sharjah");
    const before = ledger();
    edit(side, id, undefined, { dueDate: day(5), reference: "PO-1" });
    assert.deepEqual(ledger(), before);
    sqlite.prepare("UPDATE business_tax_settings SET default_supply_emirate = ? WHERE id = 'default'").run(emirate);
    assert.throws(() => edit(side, id, [work]), { message: held });
    assert.throws(() => edit(side, id, undefined, { invoiceDate: today, dueDate: today }), { message: held });
    // An account and a project are in no box of the return: the journal is posted anew, the VAT rows only follow to the project.
    const vat = () => rows(`SELECT * FROM tax_entries ORDER BY id`) as Record<string, unknown>[];
    const vatBefore = vat();
    const account = side === "sales" ? { salesAccountId: pluck<string>("SELECT id FROM accounts WHERE type = 'income' AND is_active = 1 AND id <> ?", INCOME) } : { expenseAccountId: pluck<string>("SELECT id FROM accounts WHERE type = 'expense' AND is_active = 1 AND id <> ? AND id NOT LIKE '%cost%'", EXPENSE) };
    edit(side, id, [{ ...work, ...account }, more], { dueDate: day(5), projectId });
    const withoutProject = (list: Record<string, unknown>[]) => list.map((row) => ({ ...row, project_id: null }));
    assert.deepEqual(withoutProject(vat()), withoutProject(vatBefore), "every VAT row as it was, but for its project");
    assert.deepEqual(rows(`SELECT DISTINCT project_id FROM tax_entries WHERE source_id = ?`, id), [{ project_id: projectId }]);
    assert.equal(pluck(`SELECT SUM(jl.debit_minor + jl.credit_minor) FROM journal_lines jl INNER JOIN journal_entries je ON je.id = jl.journal_entry_id WHERE je.source_id = ? AND jl.account_id = ? AND jl.project_id = ?`, id, Object.values(account)[0], projectId), 20_000);
    // Out of scope of VAT, the return doesn't hold it.
    taxLock(null);
    const outside = post(side, [{ ...work, taxCodeId: "tax-out-of-scope" }]);
    taxLock(lockedTo);
    assert.equal(get(side, outside).editLock, null);
    edit(side, outside, [{ ...work, unitPrice: "90", taxCodeId: "tax-out-of-scope" }]);
  });

  test(`${side}: in a foreign currency too`, () => {
    const usd = { currencyCode: "USD", exchangeRateToBase: "3.6725", exchangeRateDate: old, exchangeRateSource: "CBUAE" };
    const id = post(side, undefined, usd);
    setFinancialLockDate(b, u, lockedTo);
    const before = ledger();
    edit(side, id, undefined, { ...usd, dueDate: day(3) });
    assert.deepEqual([ledger(), get(side, id).invoice.dueDate], [before, day(3)]);
    // The rate it was posted with is its own: the list and the currency may have changed since.
    sqlite.prepare("UPDATE exchange_rates SET rate_to_base = '3.7' WHERE currency_code = 'USD'").run();
    sqlite.prepare("UPDATE currencies SET is_active = 0 WHERE code = 'USD'").run();
    try {
      edit(side, id, undefined, { ...usd, dueDate: day(4) });
      assert.deepEqual([ledger(), get(side, id).invoice.dueDate], [before, day(4)]);
      assert.throws(() => edit(side, id, undefined, { ...usd, exchangeRateToBase: "3.7", dueDate: day(4) }));
    } finally {
      sqlite.prepare("UPDATE exchange_rates SET rate_to_base = '3.6725' WHERE currency_code = 'USD'").run();
      sqlite.prepare("UPDATE currencies SET is_active = 1 WHERE code = 'USD'").run();
    }
  });
}

test("the customer of an invoice in a closed period stays; its credit note and statement stay right", () => {
  const id = post("sales");
  saveCreditNote(b, u, { customerId, einvoiceReasonCode: "DL8.61.1.D", sourceInvoiceId: id, currencyCode: "AED", date: today, reason: "Part", lines: priced([{ description: "Part", quantity: "1", unitPrice: "100" }], { salesAccountId: INCOME, taxCodeId: VAT }) } as never, "post");
  setFinancialLockDate(b, u, lockedTo);
  const statement = () => JSON.stringify(getCustomerStatement(b, u, customerId, {} as never)).replaceAll(day(-10), "due").replaceAll(day(12), "due");
  const before = [ledger(), statement()];
  edit("sales", id, undefined, { dueDate: day(12) });
  assert.deepEqual([ledger(), statement()], before);
  assert.throws(() => edit("sales", id, undefined, { customerId: otherCustomer }), /Books are closed up to [^.]+\. Only the due date/, "the period is what holds it");
});

test("a bill whose goods are in stock: due date, reference and wording can change, amounts, goods and order can't", () => {
  const line = { itemId: item, description: "Valve", quantity: "4", unitPrice: "10", expenseAccountId: "acct-inventory-1210" };
  const lines = [line, { ...line, description: "Valve, second box", quantity: "2", unitPrice: "12" }];
  const id = post("purchases", lines, { invoiceDate: today, dueDate: today });
  const receipt = idOf(goods.saveGoodsReceipt(b, u, { supplierId, purchaseInvoiceId: id, date: today, locationId: location, lines: get("purchases", id).lines.map((row, index) => ({ itemId: item, description: row.description, quantity: index ? "2" : "4", unitCost: "10", purchaseInvoiceLineId: row.id })) } as never, "post"));
  const number = pluck<string>("SELECT receipt_number FROM goods_receipts WHERE id = ?", receipt);
  const lock = `Goods receipt ${number} moved stock for this purchase invoice. ${HELD} For the rest, cancel the goods receipt first.`;
  assert.equal(get("purchases", id).editLock?.text, lock);
  const links = () => rows("SELECT gl.quantity_micros AS received, pl.quantity_micros AS billed FROM goods_receipt_lines gl INNER JOIN purchase_invoice_lines pl ON pl.id = gl.purchase_invoice_line_id WHERE gl.goods_receipt_id = ? ORDER BY gl.position", receipt);
  const stock = () => rows("SELECT * FROM inventory_movements ORDER BY id");
  const before = [stock(), links(), rows("SELECT * FROM journal_entries ORDER BY id")];
  edit("purchases", id, [{ ...lines[0], description: "Brass valve" }, lines[1]], { invoiceDate: today, dueDate: day(30), reference: "Site 4" });
  assert.deepEqual([stock(), links(), rows("SELECT * FROM journal_entries ORDER BY id")], before);
  assert.deepEqual([get("purchases", id).invoice.dueDate, get("purchases", id).lines[0].description], [day(30), "Brass valve"]);

  const refused = (what: string, changed: Line[], extra: object = {}) => assert.throws(() => edit("purchases", id, changed, { invoiceDate: today, dueDate: today, ...extra }), { message: lock }, what);
  refused("price", [{ ...lines[0], unitPrice: "11" }, lines[1]]);
  refused("quantity, for the same amount", [{ ...lines[0], quantity: "8", unitPrice: "5" }, lines[1]]);
  refused("lines the other way round", [lines[1], lines[0]]);
  const order = idOf(orders.savePurchaseOrder(b, u, { supplierId, date: today, currencyCode: "AED", lines: priced([{ itemId: item, description: "Valve", quantity: "6", unitPrice: "10", taxCodeId: VAT_IN }], {}) } as never, "issue"));
  refused("order", lines, { purchaseOrderId: order });
  goods.voidGoodsReceipt(b, u, receipt);
  edit("purchases", id, [lines[0]], { invoiceDate: today });
});

test("an e-invoice that was sent still locks everything", () => {
  const id = post("sales", undefined, { invoiceDate: today, dueDate: today });
  sqlite.prepare("DELETE FROM einvoice_documents WHERE source_id = ?").run(id);
  sqlite.prepare("INSERT INTO einvoice_documents (id, source_type, source_id, document_type, uuid, specification_version, status, created_at, updated_at) VALUES (?, 'sales_invoice', ?, 'invoice', ?, '1.0.5', 'Accepted', ?, ?)").run(randomUUID(), id, randomUUID(), today, today);
  assert.throws(() => edit("sales", id, undefined, { invoiceDate: today, dueDate: day(9) }), /Delivered as an e-invoice\. To change it, cancel it with a corrected copy\./);
});

test("the void in the lists leaves emailed and paid invoices to the window Cancel", () => {
  const [plain, emailed, failed, paid] = [post("sales"), post("sales"), post("sales"), post("sales")];
  const mail = sqlite.prepare("INSERT INTO sent_emails (id, message_id, from_address, to_addresses, subject, body_html, body_text, status, related_entity_type, related_entity_id, created_by, created_at) VALUES (?, 'm', 'a@b.c', 'd@e.f', 's', '', '', ?, 'sales_invoice', ?, ?, ?)");
  mail.run(randomUUID(), "sent", emailed, u, new Date().toISOString());
  mail.run(randomUUID(), "failed", failed, u, new Date().toISOString());
  createReceipt(b, u, { customerId, date: today, bankAccountId: BANK, amount: "5.00", allocations: [{ invoiceId: paid, amount: "5.00" }] } as never);
  const result = invoices.batchVoidInvoices(b, u, [plain, emailed, failed, paid]);
  assert.deepEqual([result.successCount, result.errors], [2, [
    { id: emailed, number: nr(emailed), error: `It was emailed to the customer. Cancel ${nr(emailed)} on its own page: it gets a credit note.` },
    { id: paid, number: nr(paid), error: `Receipts or credit are applied to it. Cancel ${nr(paid)} on its own page.` },
  ]]);
  const [free, partPaid] = [post("purchases"), post("purchases")];
  createSupplierPayment(b, u, { supplierId, date: today, bankAccountId: BANK, amount: "5.00", allocations: [{ invoiceId: partPaid, amount: "5.00" }] } as never);
  const answer = bills.batchVoidPurchaseInvoices(b, u, [free, partPaid]);
  assert.deepEqual([answer.successCount, answer.errors], [1, [{ id: partPaid, number: nr(partPaid), error: `Payments or credit are applied to it. Cancel ${nr(partPaid)} on its own page.` }]]);
});
