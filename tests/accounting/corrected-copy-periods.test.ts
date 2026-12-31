import assert from "node:assert/strict";
import test, { afterEach, beforeEach } from "node:test";

// A corrected copy and the invoice it replaces are never both in the books:
// not in the old month or VAT period (a bill's copy keeps its date, so the
// original is reversed on that date), and not after the note that cancelled
// the original is voided or reduced.

const { seedDemoData } = await import("../../src/core/db/seed");
const { getBusinessDb } = await import("../../src/core/db/business");
const { getBusinessTodayIso } = await import("../../src/core/format");
const { addDaysIso } = await import("../../src/core/dates");
const { reconcileBusinessDatabase } = await import("../../src/core/db/reconciliation");
const { createSupplier } = await import("../../src/modules/suppliers/supplier-service");
const { createCustomer } = await import("../../src/modules/customers/customer-service");
const { saveCurrency, saveExchangeRate } = await import("../../src/modules/currency/exchange-rate");
const { setFinancialLockDate } = await import("../../src/modules/accounting/services/financial-lock-service");
const { createSupplierPayment, voidSupplierPayment } = await import("../../src/modules/supplier-payments/supplier-payment-service");
const { createReceipt } = await import("../../src/modules/receipts/receipt-service");
const { removeCreditAllocation } = await import("../../src/modules/settlement/party-credit-service");
const { getReceivablesAging, getPayablesAging } = await import("../../src/modules/reports/aging-service");
const { getVatWorkingPaper } = await import("../../src/modules/tax/vat-report-service");
const invoices = await import("../../src/modules/sales-invoices/invoice-service");
const bills = await import("../../src/modules/purchase-invoices/purchase-invoice-service");
const creditNotes = await import("../../src/modules/sales-credit-notes/credit-note-service");
const debitNotes = await import("../../src/modules/debit-notes/debit-note-service");
const { cancelOrCorrectInvoice, getCancelPlan, getCorrectionLinks } = await import("../../src/modules/documents/engine/cancel-or-correct");

type Side = "sales" | "purchases";
type Choice = "cancel" | "copy";
type Way = "void" | "note" | "none";

const seeded = await seedDemoData();
const b = seeded.business.id;
const u = seeded.admin.id;
const { sqlite } = getBusinessDb(b, u);
const pluck = <T>(sql: string, ...params: unknown[]) => sqlite.prepare(sql).pluck().get(...params) as T;
const idOf = (value: unknown) => (typeof value === "string" ? value : (value as { id: string }).id);
const today = getBusinessTodayIso();
/** The last day of the month before last, and the 15th of that month. */
const monthEnd = addDaysIso(`${addDaysIso(`${today.slice(0, 7)}-01`, -1).slice(0, 7)}-01`, -1);
const old = `${monthEnd.slice(0, 7)}-15`;
const between = addDaysIso(monthEnd, 5);
const EXPENSE = "acct-purchases-6100";
const INCOME = "acct-sales-4000";
const VAT_IN = "tax-uae-vat-5-purchases";
const VAT_OUT = pluck<string>("SELECT id FROM tax_codes WHERE rate_basis_points = 500 AND direction IN ('sales','both') AND is_active = 1 LIMIT 1");
const NO_VAT = pluck<string>("SELECT id FROM tax_codes WHERE vat_category = 'out_of_scope' AND direction IN ('purchases','both') AND is_active = 1 LIMIT 1");
const BANK = pluck<string>("SELECT ledger_account_id FROM bank_accounts WHERE is_cash_account = 0 LIMIT 1");
let supplierId = "";
const customerId = createCustomer(b, u, { name: "Period Customer", isActive: true });
saveCurrency(b, u, { code: "USD", name: "US Dollar", symbol: "$", minorUnit: 2, isActive: true } as never);
const rate = (rateDate: string, rateToBase: string) => saveExchangeRate(b, u, { currencyCode: "USD", rateDate, rateToBase, source: "CBUAE", sourceReference: "period test" } as never);

let supplierNo = 0;
const lines = (unitPrice: string, extra: object) => [{ description: "Work", quantity: "1", unitPrice, discountType: "none", discountValue: "0", ...extra }];
const bill = (extra: object = {}, price = "1000", taxCodeId = VAT_IN) => idOf(bills.savePurchaseInvoice(b, u, {
  supplierId, supplierInvoiceNumber: `P-${++supplierNo}`, invoiceDate: old, dueDate: old, currencyCode: "AED", lines: lines(price, { expenseAccountId: EXPENSE, taxCodeId }), ...extra,
} as never, "post"));
const invoice = (price = "1000") => invoices.createInvoice(b, u, { customerId, invoiceDate: today, dueDate: today, currencyCode: "AED", lines: lines(price, { salesAccountId: INCOME, taxCodeId: VAT_OUT }) } as never, "post");
const debit = (billId: string, price: string, extra: object = {}, noteId?: string) => idOf(debitNotes.saveDebitNote(b, u, { supplierId, purchaseInvoiceId: billId, date: today, currencyCode: "AED", lines: lines(price, { expenseAccountId: EXPENSE, taxCodeId: VAT_IN }), ...extra } as never, "post", noteId));
const credit = (invoiceId: string, price: string, noteId?: string) => creditNotes.saveCreditNote(b, u, { customerId, einvoiceReasonCode: "DL8.61.1.D", sourceInvoiceId: invoiceId, date: today, taxDate: today, currencyCode: "AED", lines: lines(price, { salesAccountId: INCOME, taxCodeId: VAT_OUT }) } as never, "post", noteId);
const payment = (billId: string, amount: string, date = old, extra: object = {}) => createSupplierPayment(b, u, { supplierId, date, bankAccountId: BANK, amount, allocations: [{ invoiceId: billId, amount }], ...extra } as never).id;
const run = (side: Side, id: string, choice: Choice, way: Way, reason = "Wrong price") => cancelOrCorrectInvoice(b, u, side, id, { choice, way, reason });
const blocked = (side: Side, id: string) => getCancelPlan(b, u, side, id).outcomes.map((entry) => entry.blocked);
const nr = (id: string) => pluck<string>("SELECT internal_number FROM purchase_invoices WHERE id = ? UNION ALL SELECT invoice_number FROM sales_invoices WHERE id = ?", id, id);
const statusOf = (id: string) => pluck<string>("SELECT document_status FROM purchase_invoices WHERE id = ? UNION ALL SELECT document_status FROM sales_invoices WHERE id = ?", id, id);
const dates = (id: string) => sqlite.prepare("SELECT invoice_date AS date, tax_date AS taxDate FROM purchase_invoices WHERE id = ?").get(id);

/** Net and VAT of standard purchases up to the old month's end, and after it. */
const vat = () => sqlite.prepare(`SELECT COALESCE(SUM(CASE WHEN tax_date <= @end THEN vat_amount_minor END), 0) AS old, COALESCE(SUM(CASE WHEN tax_date > @end THEN vat_amount_minor END), 0) AS later
  FROM tax_entries WHERE direction = 'purchases'`).get({ end: monthEnd }) as { old: number; later: number };
const cost = () => sqlite.prepare(`SELECT COALESCE(SUM(CASE WHEN e.date <= @end THEN l.debit_minor - l.credit_minor END), 0) AS old, COALESCE(SUM(CASE WHEN e.date > @end THEN l.debit_minor - l.credit_minor END), 0) AS later
  FROM journal_lines l INNER JOIN journal_entries e ON e.id = l.journal_entry_id WHERE l.account_id = @expense`).get({ end: monthEnd, expense: EXPENSE }) as { old: number; later: number };
/** What the cost and VAT changed since `start`: [cost old month, VAT old month, cost later, VAT later]. */
const snapshot = () => [cost().old, vat().old, cost().later, vat().later];
const changed = (start: number[]) => snapshot().map((value, index) => value - start[index]);
const agedAt = (asOf: string) => getPayablesAging(b, u, asOf).rows.filter((row) => row.party_id === supplierId).map((row) => [row.document_number, row.base_carrying_minor]);
const cleanUp = (...ids: string[]) => ids.forEach((id) => run("purchases", id, "cancel", "void"));

beforeEach(() => { supplierId = idOf(createSupplier(b, u, { name: `Supplier ${++supplierNo}` } as never)); });
afterEach(() => {
  assert.deepEqual(sqlite.pragma("foreign_key_check"), []);
  for (const asOf of [old, monthEnd, between, today]) {
    assert.equal(getPayablesAging(b, u, asOf).tieOut.differenceMinor, 0, `payables equal the ledger on ${asOf}`);
    assert.equal(getReceivablesAging(b, u, asOf).tieOut.differenceMinor, 0, `receivables equal the ledger on ${asOf}`);
  }
});

test("two open VAT periods: the corrected copy of an old bill counts once in the old one and not in the new one", () => {
  const period = sqlite.prepare("INSERT INTO vat_periods (id, period_reference, start_date, end_date, filing_due_date, created_at, updated_at) VALUES (?, ?, ?, ?, ?, 'x', 'x')");
  period.run("p-old", "P-OLD", `${old.slice(0, 7)}-01`, monthEnd, today);
  period.run("p-new", "P-NEW", addDaysIso(monthEnd, 1), today, today);
  const paper = () => ["p-old", "p-new"].map((id) => { const { netMinor, vatMinor } = getVatWorkingPaper(b, u, id).buckets.standard_purchases; return [netMinor, vatMinor]; });
  const start = paper();
  const since = () => paper().map(([net, tax], index) => [net - start[index][0], tax - start[index][1]]);

  const id = bill();
  assert.deepEqual(since(), [[100_000, 5_000], [0, 0]]);
  const { copyId } = run("purchases", id, "copy", "void");
  assert.deepEqual(dates(copyId!), { date: old, taxDate: old });
  assert.deepEqual(since(), [[0, 0], [0, 0]], "the draft copy is not in the return yet");
  bills.postPurchaseInvoiceDoc(b, u, copyId!);
  assert.deepEqual(since(), [[100_000, 5_000], [0, 0]]);

  // The copy cancelled for good leaves the period it is in; today's knows nothing of it.
  run("purchases", copyId!, "cancel", "void");
  assert.deepEqual(since(), [[0, 0], [0, 0]]);
  sqlite.prepare("DELETE FROM vat_periods WHERE id IN ('p-old', 'p-new')").run();
});

test("two months without VAT periods: cost, VAT and ageing hold the bill once, also when the copy is deleted, corrected again or voided", () => {
  const start = snapshot();
  const id = bill();
  assert.deepEqual(changed(start), [100_000, 5_000, 0, 0]);
  const { copyId } = run("purchases", id, "copy", "void");
  assert.deepEqual([changed(start), agedAt(monthEnd), agedAt(today)], [[0, 0, 0, 0], [], []]);
  bills.postPurchaseInvoiceDoc(b, u, copyId!);
  assert.deepEqual([changed(start), agedAt(monthEnd), agedAt(today)], [[100_000, 5_000, 0, 0], [[nr(copyId!), 105_000]], [[nr(copyId!), 105_000]]]);

  const second = run("purchases", copyId!, "copy", "void").copyId!;
  bills.deletePurchaseInvoice(b, u, second);
  assert.deepEqual([changed(start), agedAt(monthEnd)], [[0, 0, 0, 0], []], "deleted: nothing is left of the bill");

  const third = bill({ invoiceDate: old, taxDate: between });
  const corrected = run("purchases", third, "copy", "void").copyId!;
  assert.deepEqual(dates(corrected), { date: old, taxDate: between });
  bills.postPurchaseInvoiceDoc(b, u, corrected);
  assert.deepEqual(changed(start), [100_000, 0, 0, 5_000], "cost on the bill's date, VAT on its tax date");
  cleanUp(corrected);
  assert.deepEqual([changed(start), agedAt(monthEnd), agedAt(today)], [[0, 0, 0, 0], [], []], "a void leaves its own month");
});

test("a bill paid in the old month: the payment is credit from its own date and settles the copy", () => {
  rate(old, "3.700000");
  rate(between, "3.650000");
  const start = snapshot();
  const id = bill({ currencyCode: "USD", exchangeRateToBase: "3.700000", exchangeRateDate: old, exchangeRateSource: "CBUAE" });
  const paymentId = payment(id, "1050.00", between, { currencyCode: "USD", exchangeRateToBase: "3.650000", exchangeRateDate: between, exchangeRateSource: "CBUAE" });
  const { copyId } = run("purchases", id, "copy", "void");
  bills.postPurchaseInvoiceDoc(b, u, copyId!);
  assert.deepEqual([changed(start).slice(0, 3), agedAt(monthEnd)], [[370_000, 18_500, 0], [[nr(copyId!), 388_500]]]);
  assert.equal(pluck("SELECT purchase_invoice_id FROM supplier_payment_allocations WHERE payment_id = ?", paymentId), copyId, "posting the copy put it there");
  assert.deepEqual(agedAt(today), []);
});

test("a void of an old bill leaves the old month, and today is not touched", () => {
  const start = snapshot();
  const id = bill();
  run("purchases", id, "cancel", "void");
  assert.deepEqual([changed(start), pluck("SELECT COUNT(*) FROM journal_entries WHERE source_id = ?", id)], [[0, 0, 0, 0], 0]);
});

test("a copy that can't keep the dates is dated today, and so is a debit note", () => {
  // Its VAT return is finalized, but the bill has no VAT: it leaves its month, and the copy is dated today.
  const start = snapshot();
  const plain = bill({}, "300", NO_VAT);
  sqlite.prepare("UPDATE business_tax_settings SET tax_lock_date = ? WHERE id = 'default'").run(monthEnd);
  const copy = run("purchases", plain, "copy", "void").copyId!;
  sqlite.prepare("UPDATE business_tax_settings SET tax_lock_date = NULL WHERE id = 'default'").run();
  assert.deepEqual([dates(copy), statusOf(plain)], [{ date: today, taxDate: today }, "void"]);
  bills.postPurchaseInvoiceDoc(b, u, copy);
  assert.deepEqual(changed(start), [0, 0, 30_000, 0]);

  // Debited in full by hand while its month is still open: the note is dated today, so the copy is too.
  const debited = bill();
  debit(debited, "1000");
  const other = run("purchases", debited, "copy", "none").copyId!;
  assert.deepEqual(dates(other), { date: today, taxDate: today });
  bills.postPurchaseInvoiceDoc(b, u, other);
  assert.deepEqual(changed(start), [100_000, 5_000, 30_000, 0]);

  // Closed: a debit note.
  const closed = bill();
  setFinancialLockDate(b, u, monthEnd);
  const third = run("purchases", closed, "copy", "note").copyId!;
  setFinancialLockDate(b, u, null);
  bills.postPurchaseInvoiceDoc(b, u, third);
  assert.deepEqual([dates(third), changed(start)], [{ date: today, taxDate: today }, [200_000, 10_000, 30_000, 0]]);
  cleanUp(copy, other, third);
});

test("a copy dated today in US dollars takes the newest rate up to today", () => {
  sqlite.prepare("UPDATE business_tax_settings SET vat_registered = 1 WHERE id = 'default'").run();
  sqlite.prepare("DELETE FROM exchange_rates WHERE currency_code = 'USD' AND rate_date = ? AND source = 'CBUAE'").run(today);
  const id = bill({ currencyCode: "USD", exchangeRateToBase: "3.700000", exchangeRateDate: old, exchangeRateSource: "CBUAE" });
  assert.deepEqual(blocked("purchases", id), [null, null], "a copy that keeps the date keeps its rate");
  const noteId = debit(id, "1000", { currencyCode: "USD" });
  assert.deepEqual(blocked("purchases", id), [null]);
  debitNotes.voidDebitNote(b, u, noteId);
  cleanUp(id);
});

for (const side of ["sales", "purchases"] as const) {
  test(`${side}: the note that cancelled an invoice stays while its corrected copy is live`, () => {
    const sales = side === "sales";
    const make = () => (sales ? invoice() : bill({ invoiceDate: today, dueDate: today }));
    const note = (id: string, price: string, noteId?: string) => (sales ? credit(id, price, noteId) : debit(id, price, {}, noteId));
    const voidNote = (noteId: string) => (sales ? creditNotes.voidCreditNote : debitNotes.voidDebitNote)(b, u, noteId);
    const post = (id: string) => (sales ? invoices.postInvoice(b, u, id) : bills.postPurchaseInvoiceDoc(b, u, id));
    const remove = (id: string) => (sales ? invoices.deleteInvoice : bills.deletePurchaseInvoice)(b, u, id);
    const refusal = (id: string, copyId: string) => ({ message: `${nr(id)} has a corrected copy, ${nr(copyId)}. Cancel or delete ${nr(copyId)} first.` });
    const taxOf = (...ids: string[]) => ids.reduce((sum, id) => sum + pluck<number>("SELECT COALESCE(SUM(vat_amount_minor), 0) FROM tax_entries WHERE source_id = ?", id), 0);

    const id = make();
    const [part, rest] = [note(id, "400"), note(id, "600")];
    const { copyId } = run(side, id, "copy", "none");
    const lineOf = () => pluck("SELECT COUNT(*) FROM journal_entries");
    const before = lineOf();
    for (const state of ["draft", "posted"]) {
      assert.equal(statusOf(copyId!), state);
      for (const noteId of [part, rest]) assert.throws(() => voidNote(noteId), refusal(id, copyId!), `cancel, copy ${state}`);
      assert.throws(() => note(id, "599.99", rest), refusal(id, copyId!), `reduced, copy ${state}`);
      note(id, "600", rest);
      if (state === "draft") {
        assert.equal(lineOf(), before);
        post(copyId!);
      }
    }
    assert.equal(taxOf(id, part, rest, copyId!), 5_000, "the VAT counts once");

    // The copy corrected in its turn: the one that is live now is named, and is the original's copy on its page.
    const { copyId: next } = run(side, copyId!, "copy", "void");
    assert.throws(() => voidNote(rest), refusal(id, next!));
    assert.deepEqual([getCorrectionLinks(b, u, side, id).replacedBy?.id, getCorrectionLinks(b, u, side, next!).replaces?.id], [next, copyId]);
    assert.deepEqual(blocked(side, id), [`${nr(id)} already has a corrected copy, ${nr(next!)}.`]);
    remove(next!);
    voidNote(rest);
    assert.equal(taxOf(id, part, copyId!), 3_000);
    voidNote(part);
    run(side, id, "cancel", "void");
  });
}

test("paid before it was cancelled: the note is refused too, and the money stays where it was", () => {
  const id = invoice();
  createReceipt(b, u, { customerId, date: today, bankAccountId: BANK, amount: "1050.00", allocations: [{ invoiceId: id, amount: "1050.00" }] } as never);
  const { noteId, copyId } = run("sales", id, "copy", "note");
  invoices.postInvoice(b, u, copyId!);
  assert.throws(() => creditNotes.voidCreditNote(b, u, noteId!), /is used on INV-\d+\. Take it off there first/);
  removeCreditAllocation(b, u, "customer", "note", pluck<string>("SELECT id FROM sales_credit_note_allocations WHERE sales_invoice_id = ?", copyId));
  assert.throws(() => creditNotes.voidCreditNote(b, u, noteId!), /has a corrected copy/);
  run("sales", copyId!, "cancel", "void");
  creditNotes.voidCreditNote(b, u, noteId!);
  assert.equal(invoices.getInvoice(b, u, id)!.balanceMinor, 0);
});

test("a debit note or payment voided before its bill is corrected: ageing at the old month's end still equals the ledger", () => {
  const { voidDebitNote } = debitNotes;
  for (const takeBack of [
    (id: string) => voidDebitNote(b, u, debit(id, "400", { date: old })),
    (id: string) => voidSupplierPayment(b, u, payment(id, "300.00")),
  ]) {
    const id = bill();
    takeBack(id);
    assert.equal(getPayablesAging(b, u, monthEnd).tieOut.differenceMinor, 0);
    const { copyId } = run("purchases", id, "copy", "void");
    assert.equal(getPayablesAging(b, u, monthEnd).tieOut.differenceMinor, 0, "with the copy a draft");
    bills.postPurchaseInvoiceDoc(b, u, copyId!);
    assert.equal(getPayablesAging(b, u, monthEnd).tieOut.differenceMinor, 0, "with the copy posted");
  }
});

test("a copy that keeps the dates keeps the exchange rate, whatever was stored since", () => {
  const before = addDaysIso(old, -5);
  rate(before, "3.600000");
  const id = bill({ currencyCode: "USD", exchangeRateToBase: "3.600000", exchangeRateDate: before, exchangeRateSource: "CBUAE" }, "1000", NO_VAT);
  rate(old, "3.700000");
  const { copyId } = run("purchases", id, "copy", "void");
  assert.deepEqual(sqlite.prepare("SELECT exchange_rate_to_base AS rate, exchange_rate_date AS date, base_total_minor AS base FROM purchase_invoices WHERE id = ?").get(copyId!), { rate: "3.600000", date: before, base: 360_000 });
  bills.deletePurchaseInvoice(b, u, copyId!);
});

test("a cancelled invoice with a live copy can't be made larger: the rest would count beside the copy", () => {
  const sale = invoice("100");
  const { copyId } = run("sales", sale, "copy", "note");
  const raise = (id: string) => invoices.updateInvoice(b, u, id, { customerId, invoiceDate: today, dueDate: today, currencyCode: "AED", lines: lines("150", { salesAccountId: INCOME, taxCodeId: VAT_OUT }) } as never, "post");
  assert.throws(() => raise(sale), new RegExp(`${nr(sale)} has a corrected copy, ${nr(copyId!)}\\. Cancel or delete ${nr(copyId!)} first\\.`));
  assert.equal(pluck("SELECT total_minor FROM sales_invoices WHERE id = ?", sale), 10_500);
  invoices.deleteInvoice(b, u, copyId!);
  raise(sale);

  const bought = bill({ invoiceDate: today, dueDate: today }, "100");
  debit(bought, "100");
  const again = run("purchases", bought, "copy", "none").copyId!;
  const larger = () => bills.savePurchaseInvoice(b, u, { supplierId, supplierInvoiceNumber: `P-R${supplierNo}`, invoiceDate: today, dueDate: today, currencyCode: "AED", lines: lines("150", { expenseAccountId: EXPENSE, taxCodeId: VAT_IN }) } as never, "post", bought);
  assert.throws(larger, /has a corrected copy, /);
  bills.deletePurchaseInvoice(b, u, again);
  larger();
});

test("the books hold together after all of this", () => {
  assert.deepEqual(Object.entries(reconcileBusinessDatabase(sqlite)).filter(([, value]) => value !== 0), []);
});
