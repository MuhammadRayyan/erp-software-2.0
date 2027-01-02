import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test, { afterEach } from "node:test";

// A posted document can be corrected at every stage: the rest after an earlier
// note, words on a note whose credit is used or whose month is closed, account
// and project after the VAT return, the customer's corrected details, an order
// of which something came in. By figures, not by looking.

const { seedDemoData } = await import("../../src/core/db/seed");
const { getBusinessDb } = await import("../../src/core/db/business");
const { formatDate, getBusinessTodayIso } = await import("../../src/core/format");
const { addDaysIso } = await import("../../src/core/dates");
const { reconcileBusinessDatabase } = await import("../../src/core/db/reconciliation");
const { createSupplier } = await import("../../src/modules/suppliers/supplier-service");
const { createCustomer, updateCustomer } = await import("../../src/modules/customers/customer-service");
const { createProject } = await import("../../src/modules/projects/project-service");
const { saveCurrency, saveExchangeRate } = await import("../../src/modules/currency/exchange-rate");
const { setFinancialLockDate } = await import("../../src/modules/accounting/services/financial-lock-service");
const { createReceipt } = await import("../../src/modules/receipts/receipt-service");
const { createSupplierPayment } = await import("../../src/modules/supplier-payments/supplier-payment-service");
const { applyPartyCredit, createCustomerRefund, createSupplierRefund, voidCustomerRefund } = await import("../../src/modules/settlement/party-credit-service");
const { getPayablesAging, getReceivablesAging } = await import("../../src/modules/reports/aging-service");
const { noteFormStart } = await import("../../src/modules/documents/note-start-service");
const { noteEditLock, noteVoidLock } = await import("../../src/modules/documents/engine/note-edit-lock");
const { SALES_NOTES, PURCHASE_NOTES } = await import("../../src/modules/documents/engine/invoice-notes");
const { LinkedError } = await import("../../src/lib/document-links");
const { cancelOrCorrectInvoice, getCancelPlan, moneyAfterCancelling } = await import("../../src/modules/documents/engine/cancel-or-correct");
const { customerDetailsChanged, takeCustomerDetails } = await import("../../src/modules/documents/buyer-details-service");
const { computeDocumentTotals } = await import("../../src/components/documents/document-calculations");
const { laterDateRefusal } = await import("../../src/modules/documents/engine/later-date");
const { recodeSelectedLines } = await import("../../src/modules/accounting/services/find-and-recode-service");
const invoices = await import("../../src/modules/sales-invoices/invoice-service");
const bills = await import("../../src/modules/purchase-invoices/purchase-invoice-service");
const creditNotes = await import("../../src/modules/sales-credit-notes/credit-note-service");
const debitNotes = await import("../../src/modules/debit-notes/debit-note-service");
const quotes = await import("../../src/modules/sales-quotes/quote-service");
const orders = await import("../../src/modules/sales-orders/sales-order-service");
const purchaseOrders = await import("../../src/modules/purchase-orders/purchase-order-service");
const goods = await import("../../src/modules/inventory/goods-receipt-service");

type Side = "sales" | "purchases";
type Row = Record<string, unknown>;
const seeded = await seedDemoData();
const b = seeded.business.id;
const u = seeded.admin.id;
const { sqlite } = getBusinessDb(b, u);
const pluck = <T>(sql: string, ...params: unknown[]) => sqlite.prepare(sql).pluck().get(...params) as T;
const rows = (sql: string, ...params: unknown[]) => sqlite.prepare(sql).all(...params) as Row[];
const idOf = (value: unknown) => (typeof value === "string" ? value : (value as { id: string }).id);
const today = getBusinessTodayIso();
const day = (offset: number) => addDaysIso(today, offset);
const INCOME = "acct-sales-4000";
const EXPENSE = "acct-purchases-6100";
const OTHER_INCOME = pluck<string>("SELECT id FROM accounts WHERE type = 'income' AND is_active = 1 AND id <> ?", INCOME);
const taxCode = (category: string, direction: string) => pluck<string>("SELECT id FROM tax_codes WHERE vat_category = ? AND direction IN (?, 'both') AND is_active = 1 LIMIT 1", category, direction);
const VAT = taxCode("standard", "sales");
const VAT_IN = "tax-uae-vat-5-purchases";
// Bills have only the 5% code here: these two are the zero-rated and the exempt one.
for (const category of ["zero_rated", "exempt"]) {
  const columns = (sqlite.pragma("table_info(tax_codes)") as { name: string }[]).map((column) => column.name).filter((name) => !["id", "name", "direction"].includes(name)).join(", ");
  sqlite.prepare(`INSERT INTO tax_codes (id, name, direction, ${columns}) SELECT 'in-' || id, name || ' purchases', 'purchases', ${columns} FROM tax_codes WHERE id = ?`).run(taxCode(category, "sales"));
}
const BANK = pluck<string>("SELECT ledger_account_id FROM bank_accounts WHERE is_cash_account = 0 LIMIT 1");
const location = pluck<string>("SELECT id FROM inventory_locations WHERE is_active = 1 LIMIT 1");
const customerId = createCustomer(b, u, { name: "Put Right Customer", isActive: true });
const supplierId = idOf(createSupplier(b, u, { name: "Put Right Supplier" } as never));
const [one, two] = ["One", "Two"].map((name) => idOf(createProject(b, u, { name, code: name.toUpperCase(), customerId: "", status: "active" } as never)));
saveCurrency(b, u, { code: "USD", name: "US Dollar", symbol: "$", minorUnit: 2, isActive: true } as never);
for (const [date, rate] of [[day(-40), "3.6725"], [today, "3.9"]]) saveExchangeRate(b, u, { currencyCode: "USD", rateDate: date, rateToBase: rate, source: "CBUAE", sourceReference: "put it right" } as never);

type Line = Row;
const priced = (lines: Line[], extra: object) => lines.map((line) => ({ discountType: "none", discountValue: "0", projectId: "", quantity: "1", ...extra, ...line }));
let supplierNo = 0;
const invoice = (lines: Line[], extra: object = {}) => invoices.createInvoice(b, u, { customerId, invoiceDate: today, dueDate: today, currencyCode: "AED", lines: priced(lines, { salesAccountId: INCOME, taxCodeId: VAT }), ...extra } as never, "post");
const bill = (lines: Line[], extra: object = {}) => idOf(bills.savePurchaseInvoice(b, u, { supplierId, supplierInvoiceNumber: `PR-${++supplierNo}`, invoiceDate: today, dueDate: today, currencyCode: "AED", lines: priced(lines, { expenseAccountId: EXPENSE, taxCodeId: VAT_IN }), ...extra } as never, "post"));
const credit = (sourceInvoiceId: string, lines: Line[], extra: object = {}, id?: string) => creditNotes.saveCreditNote(b, u, { customerId, einvoiceReasonCode: "DL8.61.1.D", sourceInvoiceId, date: today, lines: priced(lines, { salesAccountId: INCOME, taxCodeId: VAT }), ...extra } as never, "post", id);
const debit = (purchaseInvoiceId: string, lines: Line[], extra: object = {}, id?: string) => idOf(debitNotes.saveDebitNote(b, u, { supplierId, purchaseInvoiceId, date: today, lines: priced(lines, { expenseAccountId: EXPENSE, taxCodeId: VAT_IN }), ...extra } as never, "post", id));
const receipt = (invoiceId: string, amount: string) => createReceipt(b, u, { customerId, date: today, bankAccountId: BANK, amount, allocations: [{ invoiceId, amount }] } as never).id;
const nr = (id: string) => pluck<string>("SELECT invoice_number FROM sales_invoices WHERE id = @id UNION ALL SELECT internal_number FROM purchase_invoices WHERE id = @id UNION ALL SELECT credit_note_number FROM sales_credit_notes WHERE id = @id UNION ALL SELECT debit_note_number FROM debit_notes WHERE id = @id UNION ALL SELECT receipt_number FROM receipts WHERE id = @id", { id });
const totalOf = (id: string) => pluck<number>("SELECT total_minor FROM sales_invoices WHERE id = @id UNION ALL SELECT total_minor FROM purchase_invoices WHERE id = @id UNION ALL SELECT total_minor FROM sales_credit_notes WHERE id = @id UNION ALL SELECT total_minor FROM debit_notes WHERE id = @id", { id });
const statusOf = (id: string) => pluck<string>("SELECT document_status FROM sales_invoices WHERE id = @id UNION ALL SELECT document_status FROM purchase_invoices WHERE id = @id UNION ALL SELECT document_status FROM sales_credit_notes WHERE id = @id UNION ALL SELECT document_status FROM debit_notes WHERE id = @id", { id });
const run = (side: Side, id: string, way: "void" | "note", choice: "cancel" | "copy" = "cancel") => cancelOrCorrectInvoice(b, u, side, id, { choice, way, reason: "Not needed" });
const outcome = (side: Side, id: string, choice: "cancel" | "copy" = "cancel") => getCancelPlan(b, u, side, id).outcomes.find((entry) => entry.choice === choice)!;
/** Everything that was posted. */
const books = () => ["journal_entries", "journal_lines", "tax_entries", "inventory_movements", "sales_credit_note_allocations", "debit_note_allocations", "receipt_allocations"].map((table) => rows(`SELECT * FROM ${table} ORDER BY id`));
const taxLock = (date: string | null) => sqlite.prepare("UPDATE business_tax_settings SET tax_lock_date = ? WHERE id = 'default'").run(date);
const vatLeft = (side: Side, id: string) => {
  const [source, note, noteTable, link] = side === "sales" ? ["sales_invoice", "sales_credit_note", "sales_credit_notes", "source_invoice_id"] : ["purchase_invoice", "debit_note", "debit_notes", "purchase_invoice_id"];
  return rows(`SELECT vat_category, SUM(foreign_net_minor) AS net, SUM(foreign_vat_minor) AS vat FROM tax_entries WHERE (source_type LIKE '${source}%' AND (source_id = @id OR source_id LIKE @id || ':%'))
    OR (source_type LIKE '${note}%' AND EXISTS (SELECT 1 FROM ${noteTable} n WHERE n.${link} = @id AND (source_id = n.id OR source_id LIKE n.id || ':%'))) GROUP BY 1`, { id }).filter((row) => row.net || row.vat);
};
const partyLedger = (column: "customer_id" | "supplier_id", party: string) => pluck<number>(`SELECT COALESCE(SUM(jl.debit_minor - jl.credit_minor), 0) FROM journal_lines jl INNER JOIN accounts a ON a.id = jl.account_id
  WHERE jl.${column} = ? AND a.id IN (SELECT accounts_receivable_account_id FROM business_accounting_settings UNION SELECT accounts_payable_account_id FROM business_accounting_settings)`, party);
/** The refusal and the documents it names. */
const refusal = (work: () => unknown) => {
  try {
    work();
  } catch (error) {
    return { text: (error as Error).message, links: error instanceof LinkedError ? error.links.map((link) => link.number) : [] };
  }
  throw new Error("It was not refused.");
};

afterEach(() => {
  setFinancialLockDate(b, u, null);
  taxLock(null);
  assert.deepEqual(sqlite.pragma("foreign_key_check"), []);
  assert.equal(pluck("SELECT COUNT(*) FROM (SELECT 1 FROM journal_lines GROUP BY journal_entry_id HAVING SUM(debit_minor) <> SUM(credit_minor))"), 0, "every journal balances");
  assert.equal(getReceivablesAging(b, u).tieOut.differenceMinor, 0, "receivables equal the ledger");
  assert.equal(getPayablesAging(b, u).tieOut.differenceMinor, 0, "payables equal the ledger");
  assert.deepEqual(Object.entries(reconcileBusinessDatabase(sqlite)).filter(([, value]) => value !== 0), []);
});

const threeRates = (side: Side, half = false): Line[] => [["A", "3", "333.33", "standard"], ["B", "1", "99.99", "zero_rated"], ["C", "7", "14.29", "exempt"]]
  .map(([description, quantity, unitPrice, category]) => ({ description, quantity: half ? String(Number(quantity) / 2) : quantity, unitPrice, taxCodeId: category === "standard" && side === "purchases" ? VAT_IN : taxCode(category, side) }));
const DISCOUNT = { amountsIncludeTax: true, documentDiscountType: "percentage", documentDiscountValue: "7.5" };

for (const side of ["sales", "purchases"] as const) {
  test(`${side}: half of 1,110.01 is 555.02, the rest is 554.99, and every VAT rate ends at zero`, () => {
    const id = side === "sales" ? invoice(threeRates(side), { ...DISCOUNT, reference: "LPO 7" }) : bill(threeRates(side), DISCOUNT);
    const note = side === "sales" ? credit(id, threeRates(side, true), DISCOUNT) : debit(id, threeRates(side, true), DISCOUNT);
    assert.deepEqual([totalOf(id), totalOf(note)], [111_001, 55_502]);
    // A new note starts with the other half.
    const start = noteFormStart(b, u, side, id)!;
    assert.deepEqual(start.lines.map((line) => [line.description, line.quantity, line.unitPrice]), [["A", "1.5", "333.33"], ["B", "0.5", "99.99"], ["C", "3.5", "14.29"]]);
    assert.deepEqual([start.amountsIncludeTax, start.documentDiscountType, start.documentDiscountValue], [true, "percentage", "7.5"]);
    assert.equal(start.reference, side === "sales" ? "LPO 7" : "", "the supplier's credit note has a number of its own");

    if (side === "purchases") taxLock(day(-1));
    const { noteId } = side === "sales" ? run(side, id, "note") : { noteId: debitNotes.cancelPurchaseInvoiceWithDebitNote(b, u, id) };
    assert.equal(totalOf(noteId!), 55_499);
    assert.deepEqual(vatLeft(side, id), []);
    assert.equal(noteFormStart(b, u, side, id), null, "nothing is left to credit");
    assert.deepEqual(outcome(side, id, "copy").way, "none", "it counts as cancelled");
    // The reworded rest keeps its fils, also when it isn't the rest any more: the first note is voided.
    const stored = () => rows(`SELECT net_amount_minor, tax_amount_minor, gross_amount_minor FROM ${side === "sales" ? "sales_credit_note_lines WHERE credit_note_id" : "debit_note_lines WHERE debit_note_id"} = ? ORDER BY position`, noteId);
    const fils = stored();
    if (side === "sales") creditNotes.voidCreditNote(b, u, note); else debitNotes.voidDebitNote(b, u, note);
    const before = books();
    const lines = threeRates(side, true).map((line) => ({ ...line, description: `${line.description}, returned` }));
    if (side === "sales") credit(id, lines, { ...DISCOUNT, reason: "Returned" }, noteId!); else debit(id, lines, DISCOUNT, noteId!);
    assert.deepEqual([totalOf(noteId!), stored(), books()], [55_499, fils, before]);
  });
}

for (const side of ["sales", "purchases"] as const) {
  test(`${side}: half credited, the other half typed by hand: its VAT takes the fil, and nothing is left`, () => {
    const id = side === "sales" ? invoice([{ description: "Work", unitPrice: "100.10" }]) : bill([{ description: "Work", unitPrice: "100.10" }]);
    const take = side === "sales" ? credit : debit;
    take(id, [{ description: "Work", quantity: "0.5", unitPrice: "100.10" }]);
    // The form shows what the server will save.
    const start = noteFormStart(b, u, side, id)!;
    const typed = { description: "Rest", quantity: "1", unitPrice: "50.05", taxCodeId: side === "sales" ? VAT : VAT_IN };
    const taxCodes = [{ id: typed.taxCodeId, name: "5%", rateBasisPoints: 500, vatCategory: "standard" }];
    assert.equal(computeDocumentTotals([typed], taxCodes, 2, false, 2, undefined, start.knownAmounts).totalMinor, 5_256);
    assert.equal(totalOf(take(id, [typed])), 5_256);
    assert.deepEqual([vatLeft(side, id), noteFormStart(b, u, side, id), outcome(side, id, "copy").way], [[], null, "none"]);
  });

  test(`${side}: a fil of VAT that is left alone can still be cancelled`, () => {
    // The invoice was lowered to what its two notes took, whose VAT rounded down twice.
    const id = side === "sales" ? invoice([{ description: "Work", unitPrice: "200" }]) : bill([{ description: "Work", unitPrice: "200" }]);
    const take = side === "sales" ? credit : debit;
    for (const description of ["First", "Second"]) take(id, [{ description, unitPrice: "50.05" }]);
    if (side === "sales") invoices.updateInvoice(b, u, id, { customerId, invoiceDate: today, dueDate: today, currencyCode: "AED", lines: priced([{ description: "Work", unitPrice: "100.10" }], { salesAccountId: INCOME, taxCodeId: VAT }) } as never, "post");
    else bills.savePurchaseInvoice(b, u, { supplierId, supplierInvoiceNumber: `PR-${supplierNo}`, invoiceDate: today, dueDate: today, currencyCode: "AED", lines: priced([{ description: "Work", unitPrice: "100.10" }], { expenseAccountId: EXPENSE, taxCodeId: VAT_IN }) } as never, "post", id);
    assert.deepEqual(vatLeft(side, id).map((row) => [row.net, Math.abs(Number(row.vat))]), [[0, 1]]);
    assert.equal(outcome(side, id).blocked, null);
    if (side === "purchases") taxLock(day(-1));
    const { noteId } = side === "sales" ? run(side, id, "note") : { noteId: debitNotes.cancelPurchaseInvoiceWithDebitNote(b, u, id) };
    assert.deepEqual([totalOf(noteId!), vatLeft(side, id)], [1, []]);
  });
}

test("a paid invoice of which a part was credited: the rest becomes credit, and it says where the money went", () => {
  const id = invoice([{ description: "Work", unitPrice: "1000" }]);
  receipt(id, "1050.00");
  const first = credit(id, [{ description: "Work", unitPrice: "100" }]);
  assert.deepEqual(outcome("sales", id).lines, [`A credit note for the rest, AED 945.00, is issued. Credit note ${nr(first)} for AED 105.00 stays.`, "AED 945.00 is unused afterwards: refund it, or use it on another invoice."]);
  assert.equal(outcome("sales", id).freedMinor, 94_500);
  const { noteId } = run("sales", id, "note");
  const refund = createCustomerRefund(b, u, { customerId, date: today, bankAccountId: BANK, sourceKind: "note", sourceId: noteId!, amount: "600.00" } as never);
  const cancelledBy = invoices.getInvoice(b, u, id)!.cancelledBy;
  const number = pluck<string>("SELECT refund_number FROM customer_refunds WHERE id = ?", idOf(refund));
  assert.deepEqual(moneyAfterCancelling(b, u, "sales", id, cancelledBy).map((entry) => entry.text).sort(), ["AED 105.00 unused", "AED 345.00 unused", `AED 600.00 paid back on ${formatDate(today)} (${number})`]);

  // Voiding it: the refund stands in the way, named and linked.
  const lock = noteVoidLock(sqlite, SALES_NOTES, { id: noteId!, number: nr(noteId!), documentStatus: "posted", date: today, taxDate: today, invoiceId: id, currencyCode: "AED" });
  assert.deepEqual([lock?.text, lock?.links?.map((link) => link.number)], [`AED 600.00 of ${nr(noteId!)} is paid back with ${number}. Delete the refund first.`, [number]]);
  assert.equal(refusal(() => creditNotes.voidCreditNote(b, u, noteId!)).text, lock?.text, "the save says the same");
  voidCustomerRefund(b, u, idOf(refund));
  creditNotes.voidCreditNote(b, u, noteId!);
  assert.equal(statusOf(noteId!), "void");
});

test("Cancel with a credit note in an earlier month's other tax code: the rest can't be told, and it says so", () => {
  const id = invoice([{ description: "Work", unitPrice: "1000" }]);
  credit(id, [{ description: "Work", unitPrice: "100", taxCodeId: taxCode("zero_rated", "sales") }]);
  assert.match(outcome("sales", id).blocked!, /take off more at one VAT rate than the invoice has there/);
  assert.equal(noteFormStart(b, u, "sales", id)!.lines[0].unitPrice, "1000.00", "a new note still starts with the invoice's lines");
});

for (const currency of ["AED", "USD"]) {
  test(`a bill in ${currency} with an open debit note is cancelled together with it; the supplier's balance is back to the fil`, () => {
    const usd = currency === "USD" ? { currencyCode: "USD", exchangeRateToBase: "3.6725", exchangeRateDate: day(-40), exchangeRateSource: "CBUAE" } : {};
    const start = partyLedger("supplier_id", supplierId);
    const id = bill([{ description: "Fans", quantity: "3", unitPrice: "33.33" }], { ...usd, invoiceDate: currency === "USD" ? day(-40) : day(-5) });
    if (currency === "USD") createSupplierPayment(b, u, { supplierId, date: today, bankAccountId: BANK, amount: "50.00", currencyCode: "USD", exchangeRateToBase: "3.9", exchangeRateDate: today, exchangeRateSource: "CBUAE", allocations: [{ invoiceId: id, amount: "50.00" }] } as never);
    const note = debit(id, [{ description: "Fans", quantity: "1", unitPrice: "33.33" }], { currencyCode: currency, date: day(-2) });
    assert.deepEqual(outcome("purchases", id).lines[0], `${nr(id)} and debit note ${nr(note)} are cancelled. They stay in the list and no longer count.`);
    const paid = currency === "USD" ? 5_000 : 0;
    const { copyId } = run("purchases", id, "void", "copy");
    assert.deepEqual([statusOf(id), statusOf(note), statusOf(copyId!)], ["void", "void", "draft"]);
    assert.deepEqual(vatLeft("purchases", id), []);
    bills.deletePurchaseInvoice(b, u, copyId!);
    // What was paid stays as credit, at the rate it was paid with.
    assert.equal(partyLedger("supplier_id", supplierId) - start, Math.round(paid * 3.9));
    for (const at of [-45, -40, -6, -5, -3, -2, -1]) assert.equal(getPayablesAging(b, u, day(at)).tieOut.differenceMinor, 0, `the ageing of ${day(at)} equals the ledger`);
  });
}

test("a bill whose debit note is used elsewhere, or whose VAT return is closed: the rest by debit note", () => {
  const [id, other] = [bill([{ description: "Fans", unitPrice: "100" }]), bill([{ description: "Fans", unitPrice: "300" }])];
  createSupplierPayment(b, u, { supplierId, date: today, bankAccountId: BANK, amount: "105.00", allocations: [{ invoiceId: id, amount: "105.00" }] } as never);
  const note = debit(id, [{ description: "Fans", unitPrice: "20" }]);
  applyPartyCredit(b, u, "supplier", { sourceKind: "note", sourceId: note, documentId: other, amount: "21.00" });
  assert.deepEqual([outcome("purchases", id).way, outcome("purchases", id).lines[0]], ["note", `A debit note for the rest, AED 84.00, is issued, because the credit of ${nr(note)} is used. Debit note ${nr(note)} for AED 21.00 stays.`]);
  const { noteId } = run("purchases", id, "note");
  assert.deepEqual([totalOf(noteId!), vatLeft("purchases", id)], [8_400, []]);

  const old = bill([{ description: "Fans", unitPrice: "100" }], { invoiceDate: day(-20), dueDate: today });
  debit(old, [{ description: "Fans", unitPrice: "33.33" }], { date: day(-19) });
  taxLock(day(-10));
  const before = rows("SELECT * FROM tax_entries ORDER BY id");
  run("purchases", old, "note");
  assert.deepEqual(vatLeft("purchases", old), []);
  assert.deepEqual(rows(`SELECT * FROM tax_entries WHERE id IN (${before.map(() => "?").join(",")}) ORDER BY id`, ...before.map((row) => row.id)), before, "the filed return keeps its rows");
});

test("a credit note whose credit is used: words always, more, and down to what is used", () => {
  const [id, other] = [invoice([{ description: "Work", unitPrice: "1000" }]), invoice([{ description: "Other", unitPrice: "1000" }])];
  receipt(id, "1050.00");
  const note = credit(id, [{ description: "Work", unitPrice: "571.43" }]);
  applyPartyCredit(b, u, "customer", { sourceKind: "note", sourceId: note, documentId: other, amount: "400.00" });
  const lockOf = () => noteEditLock(sqlite, SALES_NOTES, { id: note, number: nr(note), documentStatus: "posted", date: today, taxDate: today, invoiceId: id, currencyCode: "AED" });
  assert.deepEqual([lockOf()?.text, lockOf()?.held], [`AED 400.00 of ${nr(note)} is used on ${nr(other)}, so the customer and date stay and the total can't be lower than that.`, ["party", "invoice", "dates"]]);
  const before = books();
  credit(id, [{ description: "Work, returned", unitPrice: "571.43" }], { reason: "Returned", reference: "LPO 9" }, note);
  assert.deepEqual(books(), before, "no journal row, no VAT row, no settlement");
  assert.deepEqual(rows("SELECT reason, reference FROM sales_credit_notes WHERE id = ?", note), [{ reason: "Returned", reference: "LPO 9" }]);

  credit(id, [{ description: "Work", unitPrice: "900" }], {}, note);
  assert.equal(totalOf(note), 94_500);
  credit(id, [{ description: "Work", unitPrice: "380.95" }], {}, note);
  assert.equal(totalOf(note), 40_000, "down to what is used");
  assert.deepEqual(refusal(() => credit(id, [{ description: "Work", unitPrice: "380.94" }], {}, note)), { text: `AED 400.00 of ${nr(note)} is used on ${nr(other)}, so the total can't be lower than that.`, links: [nr(other)] });
  assert.match(refusal(() => credit(id, [{ description: "Work", unitPrice: "380.95" }], { date: day(-1) }, note)).text, /so the customer and date stay\.$/);
  assert.deepEqual(refusal(() => credit(other, [{ description: "Work", unitPrice: "380.95" }], {}, note)), { text: `This note belongs to ${nr(id)}. For another invoice, cancel it and make a new one.`, links: [nr(id)] });
});

test("the same in dollars: used credit keeps its value in dirhams to the fil", () => {
  const usd = { currencyCode: "USD", exchangeRateToBase: "3.6725", exchangeRateDate: today, exchangeRateSource: "CBUAE" };
  const [id, other] = [invoice([{ description: "Work", unitPrice: "333.33" }], usd), invoice([{ description: "Other", unitPrice: "500" }], usd)];
  createReceipt(b, u, { customerId, date: today, bankAccountId: BANK, amount: "350.00", currencyCode: "USD", exchangeRateToBase: "3.9", exchangeRateDate: today, exchangeRateSource: "Manual", allocations: [{ invoiceId: id, amount: "350.00" }] } as never);
  const note = credit(id, [{ description: "Work", unitPrice: "200.01" }], { currencyCode: "USD" });
  for (const amount of ["33.33", "11.11", "7.77"]) {
    applyPartyCredit(b, u, "customer", { sourceKind: "note", sourceId: note, documentId: other, amount });
    credit(id, [{ description: "Work", unitPrice: "300" }], { currencyCode: "USD" }, note);
    credit(id, [{ description: "Work", unitPrice: "150.55" }], { currencyCode: "USD" }, note);
    assert.equal(getReceivablesAging(b, u).tieOut.differenceMinor, 0);
  }
  // 52.21 is used; the note goes down to exactly that and leaves nothing behind.
  credit(id, [{ description: "Work", unitPrice: "49.72" }], { currencyCode: "USD" }, note);
  assert.equal(totalOf(note), 5_221);
});

test("a debit note partly paid back, and one in a closed month: reference and wording, nothing else moves", () => {
  const id = bill([{ description: "Fans", unitPrice: "200" }], { invoiceDate: day(-20), dueDate: today });
  createSupplierPayment(b, u, { supplierId, date: day(-20), bankAccountId: BANK, amount: "210.00", allocations: [{ invoiceId: id, amount: "210.00" }] } as never);
  const note = debit(id, [{ description: "Fans", unitPrice: "200" }], { date: day(-19) });
  createSupplierRefund(b, u, { supplierId, date: today, bankAccountId: BANK, sourceKind: "note", sourceId: note, amount: "50.00" } as never);
  const edit = (extra: object = {}, line: object = {}) => debit(id, [{ description: "Fans, broken", unitPrice: "200", ...line }], { date: day(-19), ...extra }, note);
  for (const lock of [() => {}, () => taxLock(day(-10)), () => setFinancialLockDate(b, u, day(-10))]) {
    lock();
    const before = books();
    edit({ reference: "Their CN 5" });
    assert.deepEqual([books(), pluck("SELECT reference FROM debit_notes WHERE id = ?", note)], [before, "Their CN 5"]);
  }
  assert.match(refusal(() => edit({}, { unitPrice: "150" })).text, /^Books are closed up to [^.]+\. Only the reference and wording can be changed\.$/);
  assert.match(refusal(() => edit({ projectId: one })).text, /Books are closed up to/, "a closed month keeps account and project as well");
  setFinancialLockDate(b, u, null);
  assert.match(refusal(() => edit({}, { unitPrice: "150" })).text, /^Its VAT return is finalized, so the supplier, dates, amounts and VAT stay\. To change those, reopen the VAT period\.$/);
  const vat = rows("SELECT * FROM tax_entries ORDER BY id");
  edit({ projectId: one });
  assert.deepEqual(rows("SELECT * FROM tax_entries ORDER BY id"), vat.map((row) => (row.source_id === note ? { ...row, project_id: one } : row)), "in the finalized return only the project");
  assert.deepEqual(noteEditLock(sqlite, PURCHASE_NOTES, { id: note, number: nr(note), documentStatus: "posted", date: day(-19), taxDate: day(-19), invoiceId: id, currencyCode: "AED" })?.held, ["party", "dates", "lines", "goods", "invoice"]);
});

test("the customer's money and an invoice's total: who paid what, with links, and never the other way round", () => {
  const id = invoice([{ description: "Work", unitPrice: "4000" }]);
  const other = createCustomer(b, u, { name: "Somebody else", isActive: true });
  const paid = receipt(id, "3000.00");
  const edit = (unitPrice: string, extra: object = {}) => invoices.updateInvoice(b, u, id, { customerId, invoiceDate: today, dueDate: today, currencyCode: "AED", lines: priced([{ description: "Work", unitPrice }], { salesAccountId: INCOME, taxCodeId: VAT }), ...extra } as never, "post");
  const unused = () => pluck("SELECT amount_minor FROM receipts WHERE id = ?", paid) as number - (pluck("SELECT COALESCE(SUM(amount_minor), 0) FROM receipt_allocations WHERE receipt_id = ?", paid) as number);
  // Lower than what is paid: the rest is unused (editing-after-posting.test.ts).
  edit("2500");
  assert.equal(unused(), 37_500);
  edit("4000");
  const note = credit(id, [{ description: "Work", unitPrice: "500" }]);
  assert.deepEqual(refusal(() => edit("4000", { customerId: other })), { text: `Credit note ${nr(note)} is issued against this invoice, so its customer stays. For another customer, cancel it with a corrected copy.`, links: [nr(note)] });
  assert.deepEqual(refusal(() => edit("400")), { text: `Credit note ${nr(note)} takes AED 525.00 off this invoice, so its total can't be lower than that.`, links: [nr(note)] });
  edit("3400");
  // In a closed month it speaks of the month, not of the receipt.
  setFinancialLockDate(b, u, today);
  assert.match(refusal(() => edit("2500")).text, /^Books are closed up to [^.]+\. Only the due date, reference and wording can be changed\./);
  setFinancialLockDate(b, u, null);
  const owed = bill([{ description: "Fans", unitPrice: "100" }]);
  const payment = createSupplierPayment(b, u, { supplierId, date: today, bankAccountId: BANK, amount: "80.00", allocations: [{ invoiceId: owed, amount: "80.00" }] } as never).id;
  bills.savePurchaseInvoice(b, u, { supplierId, supplierInvoiceNumber: `PR-${supplierNo}`, invoiceDate: today, dueDate: today, currencyCode: "AED", lines: priced([{ description: "Fans", unitPrice: "50" }], { expenseAccountId: EXPENSE, taxCodeId: VAT_IN }) } as never, "post", owed);
  assert.equal(pluck("SELECT SUM(amount_minor) FROM supplier_payment_allocations WHERE payment_id = ?", payment), 5_250);
});

test("an invoice moved to another project takes its credit note along, also when that is in a finalized return or was sent", () => {
  const lines = [{ description: "Design", unitPrice: "800" }, { description: "Travel", unitPrice: "200", projectId: two }];
  const id = invoice(lines, { projectId: one, invoiceDate: day(-20), dueDate: today });
  const note = credit(id, [{ description: "Design", unitPrice: "400" }, { description: "Travel", unitPrice: "50", projectId: two }], { projectId: one, date: day(-15) });
  const draft = creditNotes.saveCreditNote(b, u, { customerId, einvoiceReasonCode: "DL8.61.1.D", sourceInvoiceId: id, date: today, projectId: one, lines: priced([{ description: "Design", unitPrice: "10" }], { salesAccountId: INCOME, taxCodeId: VAT }) } as never, "draft");
  const apart = credit(id, [{ description: "Goodwill", unitPrice: "10" }], { date: day(-15) });
  const three = idOf(createProject(b, u, { name: "Three", code: "THREE", customerId: "", status: "active" } as never));
  taxLock(day(-10));
  sqlite.prepare("DELETE FROM einvoice_documents WHERE source_id = ?").run(note);
  sqlite.prepare("INSERT INTO einvoice_documents (id, source_type, source_id, document_type, uuid, specification_version, status, created_at, updated_at) VALUES (?, 'sales_credit_note', ?, 'credit_note', ?, '1.0.5', 'Accepted', ?, ?)").run(randomUUID(), note, randomUUID(), today, today);
  const noteBooks = () => ({
    journal: rows("SELECT jl.* FROM journal_lines jl INNER JOIN journal_entries je ON je.id = jl.journal_entry_id WHERE je.source_type LIKE 'sales_credit_note%' AND je.source_id = ? ORDER BY jl.id", note),
    vat: rows("SELECT * FROM tax_entries WHERE source_type LIKE 'sales_credit_note%' AND source_id = ? ORDER BY id", note),
  });
  const before = noteBooks();
  invoices.updateInvoice(b, u, id, { customerId, invoiceDate: day(-20), dueDate: today, currencyCode: "AED", projectId: three, lines: priced(lines, { salesAccountId: INCOME, taxCodeId: VAT }) } as never, "post");
  const move = (list: Row[]) => list.map((row) => (row.project_id === one ? { ...row, project_id: three } : row));
  assert.deepEqual(noteBooks(), { journal: move(before.journal), vat: move(before.vat) }, "only the project, row for row");
  assert.deepEqual(rows("SELECT project_id FROM sales_credit_notes WHERE id IN (?, ?) ", note, draft), [{ project_id: three }, { project_id: three }]);
  assert.equal(pluck("SELECT project_id FROM sales_credit_notes WHERE id = ?", apart), null, "a note that was on no project stays there");
  const income = (project: string) => pluck<number>("SELECT COALESCE(SUM(jl.credit_minor - jl.debit_minor), 0) FROM journal_lines jl INNER JOIN accounts a ON a.id = jl.account_id WHERE a.type = 'income' AND jl.project_id = ?", project);
  assert.deepEqual([income(one), income(three)], [0, 40_000], "800 less 400 on the new project, nothing left on the old one");

  // Find & recode does the same, and takes accounts in the finalized return too.
  const line = pluck<string>("SELECT id FROM sales_invoice_lines WHERE invoice_id = ? AND description = 'Design'", id);
  const vat = rows("SELECT * FROM tax_entries ORDER BY id");
  recodeSelectedLines(b, u, { lines: [{ sourceType: "sales_invoice", sourceId: id, lineId: line }], action: { type: "account", targetAccountId: OTHER_INCOME } } as never);
  assert.deepEqual(rows("SELECT * FROM tax_entries ORDER BY id"), vat);
  assert.equal(income(three), 40_000, "the project stays with the recoded line");
  recodeSelectedLines(b, u, { lines: [{ sourceType: "sales_invoice", sourceId: id, lineId: line }], action: { type: "project", targetProjectId: one } } as never);
  assert.deepEqual([income(one), income(three)], [40_000, 0]);
  assert.throws(() => recodeSelectedLines(b, u, { lines: [{ sourceType: "sales_invoice", sourceId: id, lineId: line }], action: { type: "taxCode", targetTaxCodeId: taxCode("zero_rated", "sales") } } as never), /VAT/);
});

test("a credit note goes along only with its own line: one taken off or put in between doesn't move it", () => {
  type Typed = [description: string, unitPrice: string, projectId: string];
  const typed = (lines: Typed[]) => lines.map(([description, unitPrice, projectId]) => ({ description, unitPrice, projectId }));
  const booked = (note: string) => rows("SELECT DISTINCT project_id FROM journal_lines jl INNER JOIN journal_entries je ON je.id = jl.journal_entry_id WHERE je.source_id = @note AND jl.project_id IS NOT NULL UNION SELECT project_id FROM tax_entries WHERE source_id = @note", { note }).map((row) => row.project_id);
  const three = pluck<string>("SELECT id FROM projects WHERE code = 'THREE'");
  const A: Typed = ["A", "1000", one];
  const B: Typed = ["B", "1000", two];
  const cases: [name: string, before: Typed[], after: Typed[], head: string, goes: string][] = [
    ["its line is taken off", [A, B], [B], "", one],
    ["its line is taken off and another is added", [A, B], [B, ["C", "1000", two]], "", one],
    ["one of two lines of the same goods is taken off", [A, ["A", "1000", two]], [["A", "1000", two]], "", one],
    ["a line is put in above a reworded one", [A], [["New", "500", two], ["A, two days", "1000", one]], "", one],
    ["reworded and moved", [A, B], [["A, two days", "1000", three], B], "", three],
    ["the order of the lines changes", [A, B], [B, A], "", one],
    ["moved, with a line put in above", [A, B], [["New", "500", two], ["A", "1000", three], B], "", three],
  ];
  for (const [name, before, after, head, goes] of cases) {
    const id = invoice(typed(before), { projectId: head });
    const note = credit(id, typed([["A", "500", one]]));
    invoices.updateInvoice(b, u, id, { customerId, invoiceDate: today, dueDate: today, currencyCode: "AED", projectId: head, lines: priced(typed(after), { salesAccountId: INCOME, taxCodeId: VAT }) } as never, "post");
    assert.deepEqual(booked(note), [goes], name);
  }
  // The invoice as a whole moved, and none of its lines is known any more.
  const id = invoice([{ description: "A", unitPrice: "1000" }], { projectId: one });
  const note = credit(id, [{ description: "A", unitPrice: "500" }], { projectId: one });
  invoices.updateInvoice(b, u, id, { customerId, invoiceDate: today, dueDate: today, currencyCode: "AED", projectId: three, lines: priced([{ description: "First half", unitPrice: "500" }, { description: "Second half", unitPrice: "500" }], { salesAccountId: INCOME, taxCodeId: VAT }) } as never, "post");
  assert.deepEqual(booked(note), [three]);
});

test("the customer's corrected details reach the paper on Edit and Save or when asked, never by themselves, and not a filed one", () => {
  const buyer = createCustomer(b, u, { name: "Sara Tailoring", countryCode: "AE", trn: "100222222200003", isActive: true } as never);
  const make = (date = today) => invoice([{ description: "Work", unitPrice: "100" }], { customerId: buyer, invoiceDate: date, dueDate: today });
  const [asked, saved, filed] = [make(), make(), make(day(-20))];
  const note = creditNotes.saveCreditNote(b, u, { customerId: buyer, einvoiceReasonCode: "DL8.61.1.D", sourceInvoiceId: saved, date: today, lines: priced([{ description: "Work", unitPrice: "10" }], { salesAccountId: INCOME, taxCodeId: VAT }) } as never, "post");
  updateCustomer(b, u, buyer, { name: "Sara Tailoring LLC", countryCode: "AE", trn: "100333333300003", addressLine1: "Villa 8", city: "Al Ain", countrySubdivision: "abu_dhabi", isActive: true } as never);
  const paper = (id: string, table = "sales_invoices") => rows(`SELECT customer_legal_name AS name, customer_trn AS trn, customer_address AS address FROM ${table} WHERE id = ?`, id)[0];
  const old = { name: "Sara Tailoring", trn: "100222222200003", address: "United Arab Emirates" };
  const fresh = { name: "Sara Tailoring LLC", trn: "100333333300003", address: "Villa 8, Al Ain, Abu Dhabi, United Arab Emirates" };
  assert.deepEqual([asked, saved, filed].map((id) => paper(id)), [old, old, old], "the customer holds the paper");
  taxLock(day(-10));
  assert.deepEqual([asked, saved, filed].map((id) => customerDetailsChanged(b, u, "sales_invoice", id)), [true, true, false]);

  const before = books();
  takeCustomerDetails(b, u, "sales_invoice", asked);
  const edit = (id: string, date: string) => invoices.updateInvoice(b, u, id, { customerId: buyer, invoiceDate: date, dueDate: today, currencyCode: "AED", lines: priced([{ description: "Work", unitPrice: "100" }], { salesAccountId: INCOME, taxCodeId: VAT }) } as never, "post");
  edit(saved, today);
  edit(filed, day(-20));
  assert.deepEqual([asked, saved, filed].map((id) => paper(id)), [fresh, fresh, old], "in the finalized return nothing changes, not even the address that was missing");
  assert.equal(customerDetailsChanged(b, u, "sales_invoice", asked), false);
  assert.throws(() => takeCustomerDetails(b, u, "sales_invoice", asked), /nothing to change/);
  creditNotes.saveCreditNote(b, u, { customerId: buyer, einvoiceReasonCode: "DL8.61.1.D", sourceInvoiceId: saved, date: today, reason: "Too much", lines: priced([{ description: "Work", unitPrice: "10" }], { salesAccountId: INCOME, taxCodeId: VAT }) } as never, "post", note);
  assert.deepEqual(paper(note, "sales_credit_notes"), fresh);
  assert.deepEqual(rows("SELECT action, substr(summary, 1, 7) AS said FROM activity_logs WHERE entity_id = ? ORDER BY rowid", note).map((row) => [row.action, row.said]), [["posted", "Issued "], ["updated", "Took th"], ["updated", "Updated"]]);
  const names = (all: Row[][]) => all.map((table) => table.map((row) => ({ ...row, party_name: null })));
  assert.deepEqual(names(books()), names(before), "no figure moved");
  assert.match(pluck<string>("SELECT summary FROM activity_logs WHERE entity_id = ? ORDER BY created_at DESC, rowid DESC LIMIT 1", asked), /present name, TRN and address/);

  // Sent as an e-invoice: neither the app nor the database lets it change.
  sqlite.prepare("DELETE FROM einvoice_documents WHERE source_id = ?").run(asked);
  sqlite.prepare("INSERT INTO einvoice_documents (id, source_type, source_id, document_type, uuid, specification_version, status, created_at, updated_at) VALUES (?, 'sales_invoice', ?, 'invoice', ?, '1.0.5', 'Accepted', ?, ?)").run(randomUUID(), asked, randomUUID(), today, today);
  updateCustomer(b, u, buyer, { name: "Sara", countryCode: "AE", isActive: true } as never);
  assert.equal(customerDetailsChanged(b, u, "sales_invoice", asked), false);
  assert.throws(() => takeCustomerDetails(b, u, "sales_invoice", asked), /e-invoice/);
  assert.throws(() => sqlite.prepare("UPDATE sales_invoices SET customer_trn = 'x' WHERE id = ?").run(asked), /submitted as an e-invoice/);
});

test("an order of which something was received or invoiced is completed, not cancelled; a draft in the way is named", () => {
  const order = (lines: Line[]) => idOf(purchaseOrders.savePurchaseOrder(b, u, { supplierId, date: today, currencyCode: "AED", lines: priced(lines, { taxCodeId: VAT_IN }) } as never, "issue"));
  const stateOf = (id: string) => purchaseOrders.getPurchaseOrder(b, u, id)!.state.cancelBlock;
  const id = order([{ description: "Fans", quantity: "10", unitPrice: "100" }]);
  assert.equal(stateOf(id), null);
  const came = idOf(goods.saveGoodsReceipt(b, u, { supplierId, purchaseOrderId: id, date: today, locationId: location, updatesStock: false, lines: [{ description: "Fans", quantity: "6", unitCost: "0" }] } as never, "post"));
  const receiptNumber = pluck<string>("SELECT receipt_number FROM goods_receipts WHERE id = ?", came);
  const billed = bill([{ description: "Fans", quantity: "6", unitPrice: "100" }], { purchaseOrderId: id });
  assert.deepEqual(stateOf(id), {
    text: `6 of 10 were received (${receiptNumber}) and ${nr(billed)} was billed on this order, so it isn't cancelled. If nothing more is expected, mark it as completed; they stay.`,
    links: [{ number: nr(billed), path: `purchases/invoices/${billed}` }, { number: receiptNumber, path: `purchases/goods-receipts/${came}` }], completes: true,
  });
  assert.equal(refusal(() => purchaseOrders.cancelPurchaseOrder(b, u, id)).text, stateOf(id)!.text);
  purchaseOrders.closePurchaseOrder(b, u, id);
  assert.equal(stateOf(id)!.completes, false);

  const drafted = orders.saveSalesOrder(b, u, { customerId, date: today, lines: priced([{ description: "Fans", unitPrice: "100", taxCodeId: VAT }], {}) } as never, "issue");
  const draft = invoices.createInvoice(b, u, { customerId, salesOrderId: drafted, invoiceDate: today, dueDate: today, currencyCode: "AED", lines: priced([{ description: "Fans", unitPrice: "100" }], { salesAccountId: INCOME, taxCodeId: VAT }) } as never, "draft");
  assert.deepEqual(refusal(() => orders.cancelSalesOrder(b, u, drafted)), { text: `${nr(draft)} is a draft made from this order. Delete it first.`, links: [nr(draft)] });
  invoices.deleteInvoice(b, u, draft);
  orders.cancelSalesOrder(b, u, drafted);
});

test("an empty quote or order stays a draft, one for nothing may go out; dates the wrong way round are refused at the field only", () => {
  const quote = (lines: Line[], intent: "draft" | "issue", extra: object = {}) => idOf(quotes.saveSalesQuote(b, u, { customerId, date: today, currencyCode: "AED", lines: priced(lines, { taxCodeId: VAT }), ...extra } as never, intent));
  const EMPTY = /Add at least one line with a description\./;
  const blank = quote([{ description: " ", unitPrice: "0.00" }], "draft");
  assert.throws(() => quotes.issueSalesQuote(b, u, blank), EMPTY);
  assert.throws(() => quote([{ description: "", unitPrice: "0.00" }], "issue"), EMPTY);
  assert.throws(() => purchaseOrders.savePurchaseOrder(b, u, { supplierId, date: today, currencyCode: "AED", lines: priced([{ description: "", unitPrice: "5" }], { taxCodeId: VAT_IN }) } as never, "issue"), EMPTY);
  quote([{ description: "Free visit", unitPrice: "0.00" }], "issue");

  const old = quote([{ description: "Visit", unitPrice: "10" }], "issue", { expectedDate: day(-5) });
  assert.equal(pluck("SELECT expiry_date FROM sales_quotes WHERE id = ?", old), day(-5), "a copy or an import is taken as it is");
  const refused = (id: string | null, date: string, expectedDate: string) => laterDateRefusal(b, u, "sales_quotes", id, { date, expectedDate })?.fieldErrors.expectedDate?.[0];
  assert.equal(refused(null, today, day(-1)), "Valid until is before the quote date.");
  assert.deepEqual([refused(null, today, today), refused(null, today, ""), refused(old, today, day(-5))], [undefined, undefined, undefined], "its own dates may stay");
  assert.equal(refused(old, today, day(-6)), "Valid until is before the quote date.");
  assert.deepEqual(laterDateRefusal(b, u, "purchase_invoices", null, { invoiceDate: today, dueDate: day(-1) }), { fieldErrors: { dueDate: ["The due date is before the invoice date."] } });
});
