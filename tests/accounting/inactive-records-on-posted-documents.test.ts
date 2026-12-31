import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test, { afterEach } from "node:test";

// An account, tax code, item, supplier or project made inactive after a
// document was posted: the document can still be voided, cancelled with a note,
// corrected by a copy and edited, with the ledger and the VAT return right.
// What the document uses already may stay in it, also at another price; one that
// does not use it yet can't start to.

const { seedDemoData } = await import("../../src/core/db/seed");
const { getBusinessDb } = await import("../../src/core/db/business");
const { getBusinessTodayIso } = await import("../../src/core/format");
const { addDaysIso } = await import("../../src/core/dates");
const { reconcileBusinessDatabase } = await import("../../src/core/db/reconciliation");
const { createCustomer } = await import("../../src/modules/customers/customer-service");
const { createSupplier } = await import("../../src/modules/suppliers/supplier-service");
const accounts = await import("../../src/modules/accounting/services/account-service");
const taxCodes = await import("../../src/modules/accounting/services/tax-code-service");
const { recodeSelectedLines } = await import("../../src/modules/accounting/services/find-and-recode-service");
const { setFinancialLockDate } = await import("../../src/modules/accounting/services/financial-lock-service");
const itemService = await import("../../src/modules/inventory/inventory-item-service");
const { getReceivablesAging, getPayablesAging } = await import("../../src/modules/reports/aging-service");
const receiptService = await import("../../src/modules/receipts/receipt-service");
const deliveries = await import("../../src/modules/inventory/delivery-note-service");
const goods = await import("../../src/modules/inventory/goods-receipt-service");
const invoices = await import("../../src/modules/sales-invoices/invoice-service");
const bills = await import("../../src/modules/purchase-invoices/purchase-invoice-service");
const creditNotes = await import("../../src/modules/sales-credit-notes/credit-note-service");
const debitNotes = await import("../../src/modules/debit-notes/debit-note-service");
const { cancelOrCorrectInvoice, getCancelPlan } = await import("../../src/modules/documents/engine/cancel-or-correct");

type Side = "sales" | "purchases";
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
const BANK = pluck<string>("SELECT ledger_account_id FROM bank_accounts WHERE is_cash_account = 0 LIMIT 1");
const location = pluck<string>("SELECT id FROM inventory_locations WHERE is_active = 1 LIMIT 1");
const groupOf = (id: string) => pluck<string>("SELECT group_id FROM accounts WHERE id = ?", id);
const newAccount = (name: string, like: string) => {
  accounts.createAccount(b, u, { name, groupId: groupOf(like), isActive: true } as never);
  return pluck<string>("SELECT id FROM accounts WHERE name = ?", name);
};
const OLD_INCOME = newAccount("Old sales", INCOME);
const OLD_EXPENSE = newAccount("Old costs", EXPENSE);
const newTaxCode = (name: string, like: string) => {
  const id = randomUUID();
  const row = sqlite.prepare("SELECT * FROM tax_codes WHERE id = ?").get(like) as Record<string, unknown>;
  const copy = { ...row, id, name };
  sqlite.prepare(`INSERT INTO tax_codes (${Object.keys(copy).join(", ")}) VALUES (${Object.keys(copy).map(() => "?").join(", ")})`).run(...Object.values(copy));
  return id;
};
const VAT = pluck<string>("SELECT id FROM tax_codes WHERE rate_basis_points = 500 AND direction IN ('sales','both') AND vat_category = 'standard' AND is_active = 1 LIMIT 1");
const VAT_IN = "tax-uae-vat-5-purchases";
const OLD_VAT = newTaxCode("Old VAT", VAT);
const OLD_VAT_IN = newTaxCode("Old input VAT", VAT_IN);
const customerId = createCustomer(b, u, { name: "Inactive Customer", isActive: true });
const supplierId = idOf(createSupplier(b, u, { name: "Inactive Supplier" } as never));
const OLD_ITEM = idOf(itemService.saveInventoryItem(b, u, {
  trackStock: true,
  sku: "OLD-1", name: "Old widget", unitId: pluck<string>("SELECT id FROM units_of_measure LIMIT 1"), salesPrice: "20", purchasePrice: "10",
  salesAccountId: OLD_INCOME, inventoryAssetAccountId: "acct-inventory-1210", costOfSalesAccountId: "acct-cost-sales-5000", isActive: true,
} as never));
const PROJECT = randomUUID();
sqlite.prepare("INSERT INTO projects (id, code, name, status, is_active, created_at, updated_at) VALUES (?, 'OLD', 'Old project', 'active', 1, ?, ?)").run(PROJECT, new Date().toISOString(), new Date().toISOString());

const FLAGS = { accounts: [OLD_INCOME, OLD_EXPENSE], tax_codes: [OLD_VAT, OLD_VAT_IN], inventory_items: [OLD_ITEM], suppliers: [supplierId], customers: [customerId], projects: [PROJECT] } as const;
const setAll = (active: 0 | 1) => {
  for (const [table, ids] of Object.entries(FLAGS)) for (const id of ids) sqlite.prepare(`UPDATE ${table} SET is_active = ? WHERE id = ?`).run(active, id);
  sqlite.prepare("UPDATE projects SET status = ? WHERE id = ?").run(active ? "active" : "cancelled", PROJECT);
};
type Line = Record<string, unknown>;
const work: Line = { description: "Work", quantity: "2", unitPrice: "100", discountType: "percentage", discountValue: "10" };
const salesLines = (lines: Line[]) => lines.map((line) => ({ salesAccountId: OLD_INCOME, taxCodeId: OLD_VAT, projectId: PROJECT, ...line }));
const billLines = (lines: Line[]) => lines.map((line) => ({ expenseAccountId: OLD_EXPENSE, taxCodeId: OLD_VAT_IN, projectId: PROJECT, ...line }));
const salesInput = (lines: Line[], extra: object = {}) => ({ customerId, invoiceDate: today, dueDate: today, currencyCode: "AED", lines: salesLines(lines), ...extra }) as never;
let supplierNo = 0;
const billInput = (lines: Line[], extra: object = {}) => ({ supplierId, supplierInvoiceNumber: `IN-${++supplierNo}`, invoiceDate: today, dueDate: today, currencyCode: "AED", lines: billLines(lines), ...extra }) as never;
/** Posted while everything was active, and then all of it is made inactive. */
const posted = (side: Side, lines: Line[] = [work], extra: object = {}) => {
  setAll(1);
  const id = side === "sales" ? invoices.createInvoice(b, u, salesInput(lines, extra), "post") : idOf(bills.savePurchaseInvoice(b, u, billInput(lines, extra), "post"));
  setAll(0);
  return id;
};
const run = (side: Side, id: string, choice: "cancel" | "copy", way: "void" | "note") => cancelOrCorrectInvoice(b, u, side, id, { choice, way, reason: "Wrong" });
const statusOf = (id: string) => pluck<string>("SELECT document_status FROM sales_invoices WHERE id = ? UNION ALL SELECT document_status FROM purchase_invoices WHERE id = ?", id, id);
const balances = () => Object.fromEntries((sqlite.prepare("SELECT account_id AS id, SUM(debit_minor - credit_minor) AS minor FROM journal_lines GROUP BY 1").all() as { id: string; minor: number }[]).filter((row) => row.minor).map((row) => [row.id, row.minor]));
const vat = () => sqlite.prepare("SELECT direction, vat_category, SUM(base_net_minor) AS net, SUM(output_vat_minor) AS output, SUM(recoverable_vat_minor) AS input FROM tax_entries GROUP BY 1, 2 HAVING net <> 0 ORDER BY 1, 2").all();
const books = () => ({ balances: balances(), vat: vat() });

afterEach(() => {
  setAll(1);
  setFinancialLockDate(b, u, null);
  assert.deepEqual(sqlite.pragma("foreign_key_check"), []);
  assert.equal(pluck("SELECT COUNT(*) FROM (SELECT 1 FROM journal_lines GROUP BY journal_entry_id HAVING SUM(debit_minor) <> SUM(credit_minor))"), 0, "every journal balances");
  assert.equal(getReceivablesAging(b, u).tieOut.differenceMinor, 0, "receivables equal the ledger");
  assert.equal(getPayablesAging(b, u).tieOut.differenceMinor, 0, "payables equal the ledger");
  assert.deepEqual(Object.entries(reconcileBusinessDatabase(sqlite)).filter(([, value]) => value !== 0), []);
});

for (const side of ["sales", "purchases"] as const) {
  test(`${side}: cancel and note take the posting back to the fils, in the ledger and the VAT return`, () => {
    const before = books();
    const voided = posted(side);
    run(side, voided, "cancel", "void");
    assert.equal(statusOf(voided), "void");
    assert.deepEqual(books(), before);

    const credited = posted(side);
    // A bill is only cancelled with a debit note when it can't be voided any more.
    if (side === "purchases") {
      sqlite.prepare("UPDATE purchase_invoices SET invoice_date = ? WHERE id = ?").run(yesterday, credited);
      setFinancialLockDate(b, u, yesterday);
    }
    const { noteId } = run(side, credited, "cancel", "note");
    assert.deepEqual(books(), before);
    // The note itself can be edited and voided too.
    if (side === "sales") {
      const note = creditNotes.getCreditNote(b, u, noteId!)!;
      creditNotes.saveCreditNote(b, u, {
        customerId, einvoiceReasonCode: "DL8.61.1.D", sourceInvoiceId: credited, projectId: "", currencyCode: "AED", date: note.note.date, reference: "R-2", reason: "Reworded", supplyEmirate: note.note.supplyEmirate ?? "",
        lines: salesLines([{ ...work, description: "Work, reworded" }]),
      } as never, "post", noteId!);
      assert.deepEqual(books(), before);
      creditNotes.voidCreditNote(b, u, noteId!);
    } else debitNotes.voidDebitNote(b, u, noteId!);
    assert.notDeepEqual(books(), before, "the invoice stands again");
  });

  test(`${side}: a corrected copy is made and posted, on the accounts and tax code of the original`, () => {
    const id = posted(side);
    const booked = books();
    for (const outcome of getCancelPlan(b, u, side, id).outcomes) assert.equal(outcome.blocked, null);
    const { copyId } = run(side, id, "copy", "void");
    if (side === "sales") invoices.postInvoice(b, u, copyId!);
    else bills.postPurchaseInvoiceDoc(b, u, copyId!);
    assert.deepEqual(books(), booked, "it stands for the original");
  });

  test(`${side}: reference, wording, price and lines can be edited; a document that does not use them yet is refused by name`, () => {
    const id = posted(side);
    const save = (invoice: string, lines: Line[], extra: object = {}) => (side === "sales" ? invoices.updateInvoice(b, u, invoice, salesInput(lines, extra), "post") : bills.savePurchaseInvoice(b, u, billInput(lines, extra), "post", invoice));
    const edit = (lines: Line[], extra: object = {}) => save(id, lines, extra);
    const booked = books();
    edit([{ ...work, description: "Work done in May" }], { reference: "PO-9" });
    assert.deepEqual(books(), booked);
    // Another line that is fine is added: the old one is posted again on its own account.
    const fresh = side === "sales" ? { salesAccountId: INCOME, taxCodeId: VAT, projectId: "" } : { expenseAccountId: EXPENSE, taxCodeId: VAT_IN, projectId: "" };
    const extra = { description: "More", quantity: "1", unitPrice: "50", ...fresh };
    edit([work, extra]);
    assert.equal(pluck("SELECT SUM(tax_amount_minor) FROM sales_invoice_lines WHERE invoice_id = ? HAVING COUNT(*) > 0 UNION ALL SELECT SUM(tax_amount_minor) FROM purchase_invoice_lines WHERE purchase_invoice_id = ? HAVING COUNT(*) > 0", id, id), 11_50);

    const account = side === "sales" ? "Old sales" : "Old costs";
    const code = side === "sales" ? "Old VAT" : "Old input VAT";
    edit([{ ...work, quantity: "3" }, { ...work, description: "Once more", unitPrice: "20" }]);
    edit([{ ...work, quantity: "3", ...fresh }]);

    // Another one never had them.
    const other = posted(side, [{ ...work, ...fresh }]);
    assert.throws(() => save(other, [{ ...work, ...fresh }, { ...work, projectId: "" }]), { message: `Line 2: account ${account} is inactive. Choose another, or activate it first.` });
    assert.throws(() => save(other, [{ ...work, ...fresh, taxCodeId: side === "sales" ? OLD_VAT : OLD_VAT_IN }]), { message: `Line 1: tax code ${code} is inactive. Choose another, or activate it first.` });
  });

  test(`${side}: an inactive item stays on its line`, () => {
    const line = { ...work, itemId: OLD_ITEM, description: "Old widget" };
    const id = posted(side, [line]);
    const booked = books();
    if (side === "sales") invoices.updateInvoice(b, u, id, salesInput([line], { reference: "PO-1" }), "post");
    else bills.savePurchaseInvoice(b, u, billInput([line], { reference: "PO-1" }), "post", id);
    assert.deepEqual(books(), booked);
    const { copyId } = run(side, id, "copy", "void");
    if (side === "sales") invoices.postInvoice(b, u, copyId!);
    else bills.postPurchaseInvoiceDoc(b, u, copyId!);
    assert.deepEqual(books(), booked);
    const fresh = side === "sales" ? () => invoices.createInvoice(b, u, salesInput([line]), "draft") : () => bills.savePurchaseInvoice(b, u, billInput([line]), "draft");
    setAll(0);
    sqlite.prepare("UPDATE suppliers SET is_active = 1").run();
    sqlite.prepare("UPDATE projects SET is_active = 1, status = 'active'").run();
    assert.throws(fresh, { message: "Line 1: item Old widget is inactive. Choose another, or activate it first." });
  });
}

test("an item moved to another income account doesn't move a posted line that is unchanged", () => {
  const line = { ...work, itemId: OLD_ITEM, description: "Old widget" };
  const id = posted("sales", [line]);
  const booked = books();
  sqlite.prepare("UPDATE inventory_items SET sales_account_id = ?, is_active = 1 WHERE id = ?").run(INCOME, OLD_ITEM);
  invoices.updateInvoice(b, u, id, salesInput([line], { dueDate: addDaysIso(today, 9) }), "post");
  assert.deepEqual(books(), booked);
  sqlite.prepare("UPDATE inventory_items SET sales_account_id = ? WHERE id = ?").run(OLD_INCOME, OLD_ITEM);
});

test("part of an invoice can be credited at the VAT rate it was sold with, but not with an inactive code it doesn't have", () => {
  const invoiceId = posted("sales");
  const note = (line: Line) => creditNotes.saveCreditNote(b, u, { customerId, einvoiceReasonCode: "DL8.61.1.D", sourceInvoiceId: invoiceId, currencyCode: "AED", date: today, reason: "Part", lines: salesLines([line]) } as never, "post");
  const before = pluck<number>("SELECT SUM(output_vat_minor) FROM tax_entries");
  note({ description: "Part", quantity: "1", unitPrice: "40" });
  assert.equal(pluck<number>("SELECT SUM(output_vat_minor) FROM tax_entries") - before, -2_00);
  const other = newTaxCode("Never on it", VAT);
  sqlite.prepare("UPDATE tax_codes SET is_active = 0 WHERE id = ?").run(other);
  assert.throws(() => note({ description: "Part", quantity: "1", unitPrice: "40", taxCodeId: other }), { message: "Line 1: tax code Never on it is inactive. Choose another, or activate it first." });

  const billId = posted("purchases");
  const inputBefore = pluck<number>("SELECT SUM(recoverable_vat_minor) FROM tax_entries");
  debitNotes.saveDebitNote(b, u, { supplierId, purchaseInvoiceId: billId, currencyCode: "AED", date: today, lines: billLines([{ description: "Part", quantity: "1", unitPrice: "40" }]) } as never, "post");
  assert.equal(pluck<number>("SELECT SUM(recoverable_vat_minor) FROM tax_entries") - inputBefore, -2_00);
});

test("a receipt is voided although its bank ledger is inactive, and a delivery note is edited and voided", () => {
  setAll(1);
  const before = books();
  const receipt = receiptService.createReceipt(b, u, { customerId, date: today, bankAccountId: BANK, amount: "10.00", allocations: [] } as never);
  sqlite.prepare("UPDATE accounts SET is_active = 0 WHERE id = ?").run(BANK);
  receiptService.voidReceipt(b, u, receipt.id);
  sqlite.prepare("UPDATE accounts SET is_active = 1 WHERE id = ?").run(BANK);
  assert.deepEqual(books(), before);

  goods.saveGoodsReceipt(b, u, { supplierId, date: today, locationId: location, lines: [{ itemId: OLD_ITEM, description: "Old widget", quantity: "5", unitCost: "10" }] } as never, "post");
  const costOfSales = (active: 0 | 1) => sqlite.prepare("UPDATE accounts SET is_active = ? WHERE id = 'acct-cost-sales-5000'").run(active);
  const note = idOf(deliveries.saveDeliveryNote(b, u, { customerId, date: today, locationId: location, updatesStock: true, projectId: PROJECT, lines: [{ itemId: OLD_ITEM, description: "Old widget", quantity: "2" }] } as never, "post"));
  setAll(0);
  costOfSales(0);
  const input = () => deliveries.deliveryNoteToInput(deliveries.getDeliveryNote(b, u, note)!);
  deliveries.saveDeliveryNote(b, u, { ...input(), reference: "Signed" }, "post", note);
  assert.throws(() => deliveries.saveDeliveryNote(b, u, { ...input(), lines: input().lines.map((line) => ({ ...line, quantity: "3" })) }, "post", note), { message: "Line 1: item Old widget is inactive. Choose another, or activate it first." });
  deliveries.voidDeliveryNote(b, u, note);
  costOfSales(1);
  assert.deepEqual(balances(), before.balances);
});

test("a posted goods receipt of an inactive supplier and item is edited", () => {
  setAll(1);
  const grn = idOf(goods.saveGoodsReceipt(b, u, { supplierId, date: today, updatesStock: false, projectId: PROJECT, lines: [{ itemId: OLD_ITEM, description: "Old widget", quantity: "5", unitCost: "10" }] } as never, "post"));
  setAll(0);
  const input = goods.goodsReceiptToInput(goods.getGoodsReceipt(b, u, grn)!);
  goods.saveGoodsReceipt(b, u, { ...input, reference: "GRN-7" }, "post", grn);
  assert.equal(pluck("SELECT reference FROM goods_receipts WHERE id = ?", grn), "GRN-7");
  assert.throws(() => goods.saveGoodsReceipt(b, u, input, "draft"), /Choose an active supplier/, "a new one can't");
});

test("lines are recoded away from an inactive account, the others stay", () => {
  const id = posted("sales", [work, { ...work, description: "Stays" }]);
  const [first] = sqlite.prepare("SELECT id FROM sales_invoice_lines WHERE invoice_id = ? ORDER BY position").pluck().all(id) as string[];
  sqlite.prepare("UPDATE projects SET is_active = 1, status = 'active'").run();
  recodeSelectedLines(b, u, { lines: [{ sourceType: "sales_invoice", sourceId: id, lineId: first }], action: { type: "account", targetAccountId: INCOME } } as never);
  assert.deepEqual(sqlite.prepare("SELECT sales_account_id FROM sales_invoice_lines WHERE invoice_id = ? ORDER BY position").pluck().all(id), [INCOME, OLD_INCOME]);
});

test("the forms list what the document uses by name, after the active ones, and nothing else that is inactive", () => {
  setAll(0);
  const has = (rows: { id: string }[], id: string) => rows.some((row) => row.id === id);
  const sales = accounts.getSalesAccountOptions(b, u, [OLD_INCOME, OLD_EXPENSE]);
  assert.deepEqual([sales.at(-1)!.name, has(sales, OLD_EXPENSE), has(accounts.getSalesAccountOptions(b, u), OLD_INCOME)], ["Old sales", false, false]);
  assert.equal(accounts.getExpenseAccountOptions(b, u, [OLD_EXPENSE]).at(-1)!.name, "Old costs");
  const codes = taxCodes.getActiveTaxCodes(b, u, [OLD_VAT]);
  assert.deepEqual([has(codes, OLD_VAT), has(codes, OLD_VAT_IN), has(taxCodes.getActiveTaxCodes(b, u), OLD_VAT)], [true, false, false]);
  assert.deepEqual([has(itemService.listInventoryItemOptions(b, u, [OLD_ITEM, null]), OLD_ITEM), has(itemService.listInventoryItemOptions(b, u), OLD_ITEM)], [true, false]);
});
