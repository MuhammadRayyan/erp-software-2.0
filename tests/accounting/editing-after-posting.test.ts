import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { setOtherCurrencies } from "../support/other-currencies";
import test, { afterEach } from "node:test";

// Everything stays editable after posting. Figures worked out by hand: an
// invoice the customer has, one that is paid, the day of a void, money the bank
// took back, and a supplier's invoice of a closed month.

const { seedDemoData } = await import("../../src/core/db/seed");
const { getBusinessDb } = await import("../../src/core/db/business");
const { formatDate, getBusinessTodayIso } = await import("../../src/core/format");
const { addDaysIso } = await import("../../src/core/dates");
const { reconcileBusinessDatabase } = await import("../../src/core/db/reconciliation");
const { createAndAddBusinessUser } = await import("../../src/core/permissions/membership-service");
const { createSupplier } = await import("../../src/modules/suppliers/supplier-service");
const { createCustomer } = await import("../../src/modules/customers/customer-service");
const { saveCurrency, saveExchangeRate } = await import("../../src/modules/currency/exchange-rate");
const { setFinancialLockDate } = await import("../../src/modules/accounting/services/financial-lock-service");
const { createReceipt, updateReceipt, voidReceipt } = await import("../../src/modules/receipts/receipt-service");
const { createSupplierPayment } = await import("../../src/modules/supplier-payments/supplier-payment-service");
const { getCreditState } = await import("../../src/modules/settlement/credit-sources");
const { getPayablesAging, getReceivablesAging } = await import("../../src/modules/reports/aging-service");
const { getCustomerAging, getCustomerStatement } = await import("../../src/modules/reports/customer-statement-service");
const { getSupplierStatement } = await import("../../src/modules/reports/supplier-statement-service");
const { getProfitAndLoss } = await import("../../src/modules/reports/report-service");
const { deletePostedDocument } = await import("../../src/modules/history/delete-posted-service");
const { getVoidDay } = await import("../../src/modules/history/void-day");
const { refundOrCancelInvoice, getRefundOrCancelPlan } = await import("../../src/modules/documents/engine/refund-or-cancel");
const { editQuestionOf } = await import("../../src/modules/documents/edit-question");
const { correctWithCreditNote, withCreditNote } = await import("../../src/modules/sales-invoices/correct-emailed");
const { saveManualJournal } = await import("../../src/modules/accounting/services/manual-journal-service");
const { suggestMatchesForLines } = await import("../../src/modules/banking/matching-service");
const { searchBusiness } = await import("../../src/modules/search/search-service");
const { applyPartyCredit, refundUnusedMoney } = await import("../../src/modules/settlement/party-credit-service");
const { generateFtaAuditFile } = await import("../../src/modules/tax/faf-service");
const vatPeriods = await import("../../src/modules/tax/vat-period-service");
const invoices = await import("../../src/modules/sales-invoices/invoice-service");
const bills = await import("../../src/modules/purchase-invoices/purchase-invoice-service");
const notes = await import("../../src/modules/sales-credit-notes/credit-note-service");

type Row = Record<string, unknown>;
const seeded = await seedDemoData();
const [b, u] = [seeded.business.id, seeded.admin.id];
const { sqlite } = getBusinessDb(b, u);
const pluck = <T>(sql: string, ...params: unknown[]) => sqlite.prepare(sql).pluck().get(...params) as T;
const idOf = (value: unknown) => (typeof value === "string" ? value : (value as { id: string }).id);
const today = getBusinessTodayIso();
const day = (offset: number) => addDaysIso(today, offset);
const [INCOME, EXPENSE] = ["acct-sales-4000", "acct-purchases-6100"];
const VAT = pluck<string>("SELECT id FROM tax_codes WHERE vat_category = 'standard' AND direction IN ('sales', 'both') AND is_active = 1 LIMIT 1");
const OTHER = pluck<string>("SELECT id FROM accounts WHERE type = 'expense' AND is_active = 1 AND id <> ? LIMIT 1", EXPENSE);
const VAT_IN = "tax-uae-vat-5-purchases";
const BANK = pluck<string>("SELECT ledger_account_id FROM bank_accounts WHERE is_cash_account = 0 LIMIT 1");
const ACCOUNT = pluck<string>("SELECT id FROM bank_accounts WHERE ledger_account_id = ?", BANK);
saveCurrency(b, u, { code: "USD", name: "US Dollar", symbol: "$", minorUnit: 2, isActive: true } as never);
for (const [date, rate] of [[day(-90), "3.6725"], [day(-20), "3.70"], [today, "3.9"]]) saveExchangeRate(b, u, { currencyCode: "USD", rateDate: date, rateToBase: rate, source: "CBUAE", sourceReference: "editing" } as never);

let made = 0;
const customer = (name = "Client") => createCustomer(b, u, { name: `${name} ${++made}`, isActive: true });
const supplier = () => idOf(createSupplier(b, u, { name: `Vendor ${++made}` } as never));
const priced = (lines: Row[], extra: object) => lines.map((line) => ({ discountType: "none", discountValue: "0", projectId: "", quantity: "1", description: "Work", ...extra, ...line }));
const sale = (customerId: string, unitPrice: string, extra: Row = {}) => ({ customerId, invoiceDate: today, dueDate: today, currencyCode: "AED", lines: priced([{ unitPrice }], { salesAccountId: INCOME, taxCodeId: VAT }), ...extra });
const invoice = (customerId: string, unitPrice: string, extra: Row = {}) => invoices.createInvoice(b, u, sale(customerId, unitPrice, extra) as never, "post");
const edit = (id: string, input: Row, ask?: object) => invoices.updateInvoice(b, u, id, input as never, "post", undefined, ask ? { ask: { answers: ask } } : undefined);
const purchase = (supplierId: string, unitPrice: string, extra: Row = {}) => ({ supplierId, supplierInvoiceNumber: `EA-${++made}`, invoiceDate: today, dueDate: today, currencyCode: "AED", lines: priced([{ unitPrice }], { expenseAccountId: EXPENSE, taxCodeId: VAT_IN }), ...extra });
const bill = (input: Row, id?: string, answers?: object) => idOf(bills.savePurchaseInvoice(b, u, input as never, "post", id, answers ? { ask: { answers } } : undefined));
const receive = (customerId: string, invoiceId: string | null, amount: string, extra: object = {}) => createReceipt(b, u, { customerId, date: today, bankAccountId: BANK, currencyCode: "AED", amount, allocations: invoiceId ? [{ invoiceId, amount }] : [], ...extra } as never).id;
const pay = (supplierId: string, invoiceId: string, amount: string, extra: object = {}) => createSupplierPayment(b, u, { supplierId, date: today, bankAccountId: BANK, currencyCode: "AED", amount, allocations: [{ invoiceId, amount }], ...extra } as never).id;
const unused = (id: string, side: "customer" | "supplier" = "customer") => getCreditState(sqlite, side, "payment", id)!.unallocatedMinor;
const status = (table: string, id: string) => pluck<string | undefined>(`SELECT document_status FROM ${table} WHERE id = ?`, id);
const entryDates = (id: string) => sqlite.prepare("SELECT source_type || ' ' || date FROM journal_entries WHERE source_id = ? ORDER BY date, source_type").pluck().all(id) as string[];
const income = (from: string, to: string) => getProfitAndLoss(b, u, from, to).filter((row) => row.id === INCOME).reduce((sum, row) => sum + row.net_minor, 0);
const emailed = (id: string) => sqlite.prepare("INSERT INTO sent_emails (id, message_id, from_address, to_addresses, subject, body_html, body_text, status, related_entity_type, related_entity_id, created_by, created_at) VALUES (?, 'm', 'a@example.com', 'd@example.com', 's', '', '', 'sent', 'sales_invoice', ?, ?, ?)").run(randomUUID(), id, u, new Date().toISOString());
const asked = (run: () => unknown) => { try { run(); } catch (error) { const question = editQuestionOf(error); if (question) return question; throw error; } return null; };
let period = 0;
const finishVat = (from: string, to: string) => {
  const id = idOf(vatPeriods.createVatPeriod(b, u, { periodReference: `P${++period}`, startDate: from, endDate: to, filingDueDate: day(40) } as never));
  vatPeriods.finalizeVatPeriod(b, u, id);
  return id;
};
const openVat = () => { sqlite.exec("DELETE FROM vat_period_audit; DELETE FROM vat_period_snapshots; DELETE FROM vat_periods; UPDATE business_tax_settings SET tax_lock_date = NULL"); };

function sound() {
  assert.deepEqual(Object.entries(reconcileBusinessDatabase(sqlite)).filter(([, value]) => value !== 0), []);
  for (const date of [day(-60), day(-31), day(-30), day(-29), day(-10), day(-1), today]) {
    assert.equal(getReceivablesAging(b, u, date).tieOut.differenceMinor, 0, `receivables on ${date}`);
    assert.equal(getPayablesAging(b, u, date).tieOut.differenceMinor, 0, `payables on ${date}`);
  }
}
afterEach(() => { setFinancialLockDate(b, u, null, "test"); sound(); });

test("an invoice the customer has: one question, only when its figures change", () => {
  const c = customer();
  const id = invoice(c, "1000");
  const typed = (extra: Row = {}, price = "1000") => sale(c, price, extra);
  assert.equal(asked(() => edit(id, typed({}, "1010"), {})), null, "not emailed: nothing is asked");
  emailed(id);
  for (const input of [typed({ reference: "PO 7", notes: "Thanks", dueDate: day(5) }, "1010"), sale(c, "1010", { lines: priced([{ unitPrice: "1010", description: "Other words" }], { salesAccountId: INCOME, taxCodeId: VAT }) })]) {
    assert.equal(asked(() => edit(id, input, {})), null, "words never ask");
  }
  assert.deepEqual(asked(() => edit(id, typed({}, "1000"), {})), { emailed: { totalText: "AED 1,060.50" }, move: null });
  assert.ok(asked(() => edit(id, typed({ invoiceDate: day(-1) }, "1010"), {}))?.emailed, "the date asks");
  assert.equal(pluck("SELECT total_minor FROM sales_invoices WHERE id = ?", id), 106_050, "nothing was saved");
  edit(id, typed({}, "1000"), { emailed: "change" });
  assert.equal(pluck("SELECT total_minor FROM sales_invoices WHERE id = ?", id), 105_000);
  assert.equal(pluck("SELECT COUNT(*) FROM sales_credit_notes WHERE source_invoice_id = ?", id), 0);
});

test("corrected with a credit note: the copy has what was typed, the money waits for it", () => {
  const c = customer();
  const id = invoice(c, "1000", { invoiceDate: day(-10), dueDate: day(20) });
  emailed(id);
  const receipt = receive(c, id, "1050");
  const question = asked(() => edit(id, sale(c, "900", { invoiceDate: day(-10), dueDate: day(20), reference: "New" }), {}))!;
  assert.equal(withCreditNote(b, u, id, question).emailed?.noNote, undefined);
  const { copyId, noteNumber } = correctWithCreditNote(b, u, id, sale(c, "900", { invoiceDate: day(-10), dueDate: day(25), reference: "New" }) as never);
  assert.match(noteNumber, /CN/);
  assert.deepEqual(sqlite.prepare("SELECT document_status, total_minor, invoice_date, due_date, reference, replaces_invoice_id FROM sales_invoices WHERE id = ?").get(copyId),
    { document_status: "draft", total_minor: 94_500, invoice_date: today, due_date: day(25), reference: "New", replaces_invoice_id: id });
  assert.equal(pluck("SELECT total_minor FROM sales_credit_notes WHERE source_invoice_id = ?", id), 105_000);
  assert.equal(status("sales_invoices", id), "posted");
  invoices.postInvoice(b, u, copyId);
  assert.equal(invoices.getInvoice(b, u, copyId)!.balanceMinor, 0, "paid by what was on the first one");
  assert.equal(unused(receipt), 0);
  // 105.00 too much stays on the credit note.
  assert.equal(getCreditState(sqlite, "customer", "note", pluck("SELECT id FROM sales_credit_notes WHERE source_invoice_id = ?", id))!.unallocatedMinor, 10_500);
  assert.throws(() => correctWithCreditNote(b, u, id, sale(c, "1") as never), /credited|cancel|copy|changed/i);
});

test("lowered below what one receipt paid, prices including VAT", () => {
  const c = customer();
  const id = invoice(c, "1050", { amountsIncludeTax: true });
  const receipt = receive(c, id, "1050");
  const { money } = edit(id, sale(c, "840", { amountsIncludeTax: true }));
  assert.equal(money, "AED 210.00 is unused now");
  assert.equal(invoices.getInvoice(b, u, id)!.balanceMinor, 0);
  assert.equal(unused(receipt), 21_000);
  assert.deepEqual(sqlite.prepare("SELECT total_minor, tax_minor FROM sales_invoices WHERE id = ?").get(id), { total_minor: 84_000, tax_minor: 4_000 });
  // Raised again: nothing comes back by itself.
  edit(id, sale(c, "1050", { amountsIncludeTax: true }));
  assert.equal(invoices.getInvoice(b, u, id)!.balanceMinor, 21_000);
});

test("a sent e-invoice stays locked, and its money stays on it", () => {
  const c = customer();
  const id = invoice(c, "1000");
  const receipt = receive(c, id, "1050");
  sqlite.prepare("DELETE FROM einvoice_documents WHERE source_id = ?").run(id);
  sqlite.prepare("INSERT INTO einvoice_documents (id, source_type, source_id, document_type, uuid, specification_version, status, created_at, updated_at) VALUES (?, 'sales_invoice', ?, 'invoice', ?, '1.0.5', 'Accepted', ?, ?)").run(randomUUID(), id, randomUUID(), today, today);
  assert.throws(() => edit(id, sale(c, "900")), /e-invoice/i);
  assert.throws(() => edit(id, sale(customer(), "1000"), { move: true }), /e-invoice/i);
  assert.deepEqual([pluck("SELECT total_minor FROM sales_invoices WHERE id = ?", id), unused(receipt)], [105_000, 0]);
});

test("lowered below what two receipts paid: the newest gives way first", () => {
  const c = customer();
  const id = invoice(c, "1000", { invoiceDate: day(-9), dueDate: today });
  const [first, second] = [receive(c, id, "700", { date: day(-5) }), receive(c, id, "350", { date: day(-2) })];
  edit(id, sale(c, "900", { invoiceDate: day(-9) }));
  assert.deepEqual([unused(first), unused(second)], [0, 10_500], "945.00: 700.00 and 245.00");
  edit(id, sale(c, "600", { invoiceDate: day(-9) }));
  assert.deepEqual([unused(first), unused(second)], [7_000, 35_000], "630.00: all from the first");
  edit(id, sale(c, "0", { invoiceDate: day(-9), lines: priced([{ unitPrice: "0" }, { unitPrice: "10" }], { salesAccountId: INCOME, taxCodeId: VAT }) }));
  assert.deepEqual([unused(first), unused(second)], [68_950, 35_000]);
});

test("a small difference goes back first; a bank charge stays, as the customer paid it", () => {
  for (const [closeAs, unusedMinor, closedMinor] of [["write_off", 9_500, 0], ["bank_charge", 10_500, 1_000]] as const) {
    const c = customer();
    const id = invoice(c, "1000");
    const receipt = receive(c, id, "1040", { closeAs });
    assert.equal(invoices.getInvoice(b, u, id)!.balanceMinor, 0);
    const { money } = edit(id, sale(c, "900"));
    assert.equal(money, `AED ${unusedMinor / 100}.00 is unused now`, closeAs);
    assert.equal(unused(receipt), unusedMinor, closeAs);
    assert.equal(pluck("SELECT closed_minor FROM receipts WHERE id = ?", receipt), closedMinor);
  }
  // Only the rest is too much: the money stays where it is.
  const c = customer();
  const id = invoice(c, "1000");
  const receipt = receive(c, id, "1040", { closeAs: "write_off" });
  assert.equal(edit(id, sale(c, "995")).money, null);
  assert.deepEqual([unused(receipt), pluck("SELECT closed_minor FROM receipts WHERE id = ?", receipt)], [0, 475]);
});

test("a bank charge beside unused money: moved along, refunded, on two invoices, in dollars", () => {
  const closed = (id: string) => pluck<number>("SELECT closed_minor FROM receipts WHERE id = ?", id);
  const balance = (id: string) => invoices.getInvoice(b, u, id)!.balanceMinor;
  const [c, d] = [customer(), customer("Other")];
  // 1,050.00 due, 1,040.00 came: 105.00 is unused at 945.00, also with another customer.
  const moves = invoice(c, "1000");
  const along = receive(c, moves, "1040", { closeAs: "bank_charge" });
  assert.match(edit(moves, sale(d, "900"), { move: true }).money!, /moved along. AED 105\.00 is unused now/);
  assert.deepEqual([balance(moves), unused(along), closed(along)], [0, 10_500, 1_000]);
  assert.doesNotMatch(String(edit(moves, sale(c, "1200"), { move: true }).money), /unused/);
  assert.deepEqual([balance(moves), unused(along), closed(along)], [31_500, 10_500, 1_000]);

  // Paid back, then the receipt gets another day: the charge is still there.
  const back = invoice(c, "1000");
  const refunded = receive(c, back, "1040", { closeAs: "bank_charge", date: day(-3) });
  edit(back, sale(c, "900"));
  refundUnusedMoney(b, u, "customer", { partyId: c, currencyCode: "AED", source: { kind: "payment", sourceId: refunded } } as never, { amount: "105.00", date: today, bankAccountId: BANK });
  assert.equal(unused(refunded), 0);
  updateReceipt(b, u, refunded, { customerId: c, date: day(-2), bankAccountId: BANK, currencyCode: "AED", amount: "1040", closeAs: "bank_charge", allocations: [{ invoiceId: back, amount: "935.00" }] } as never);
  assert.deepEqual([balance(back), unused(refunded), closed(refunded)], [0, 0, 1_000]);

  // Two invoices on one receipt: only the lowered one gives money back, then the other one.
  const [one, two] = [invoice(c, "100"), invoice(c, "1000")];
  const both = receive(c, one, "1145", { closeAs: "bank_charge", allocations: [{ invoiceId: one, amount: "105" }, { invoiceId: two, amount: "1040" }] });
  edit(two, sale(c, "900"));
  assert.deepEqual([balance(one), balance(two), unused(both), closed(both)], [0, 0, 10_500, 1_000]);

  const dollars = invoice(c, "100", { currencyCode: "USD", invoiceDate: day(-20), dueDate: today, lines: priced([{ unitPrice: "100" }], { salesAccountId: INCOME, taxCodeId: "tax-out-of-scope" }) });
  const inDollars = receive(c, dollars, "98", { currencyCode: "USD", closeAs: "bank_charge" });
  edit(dollars, sale(c, "80", { currencyCode: "USD", invoiceDate: day(-20), dueDate: today, lines: priced([{ unitPrice: "80" }], { salesAccountId: INCOME, taxCodeId: "tax-out-of-scope" }) }));
  assert.deepEqual([balance(dollars), unused(inDollars), closed(inDollars)], [0, 2_000, 200]);
});

test("a receipt in dollars: the exchange difference of what comes off is taken back", () => {
  const c = customer();
  const usd = { currencyCode: "USD", exchangeRateToBase: "3.6725", exchangeRateDate: day(-30), exchangeRateSource: "Manual", invoiceDate: day(-30), dueDate: day(-30), lines: priced([{ unitPrice: "1000" }], { salesAccountId: INCOME, taxCodeId: "tax-out-of-scope" }) };
  const id = invoice(c, "", usd);
  const receipt = receive(c, id, "1000", { date: day(-10), currencyCode: "USD", exchangeRateToBase: "3.70", exchangeRateDate: day(-10), exchangeRateSource: "Manual" });
  const difference = () => pluck<number>(`SELECT COALESCE(SUM(jl.credit_minor - jl.debit_minor), 0) FROM journal_lines jl INNER JOIN journal_entries je ON je.id = jl.journal_entry_id
    WHERE jl.account_id IN (SELECT realized_fx_gain_account_id FROM business_accounting_settings UNION SELECT realized_fx_loss_account_id FROM business_accounting_settings) AND (je.source_id = ? OR je.source_id IN (SELECT id FROM credit_allocation_removals WHERE source_id = ?) OR je.source_id IN (SELECT id FROM receipt_allocations WHERE receipt_id = ?))`, receipt, receipt, receipt);
  assert.equal(difference(), 2_750, "1,000 dollars at 0.0275");
  edit(id, { ...sale(c, ""), ...usd, lines: priced([{ unitPrice: "600" }], { salesAccountId: INCOME, taxCodeId: "tax-out-of-scope" }) });
  assert.equal(difference(), 1_650, "600 dollars at 0.0275");
  assert.equal(unused(receipt), 40_000);
});

test("another customer: the receipt moves along, or its money stays", () => {
  const [from, to] = [customer("From"), customer("To")];
  const id = invoice(from, "1000");
  const receipt = receive(from, id, "1050");
  const question = asked(() => edit(id, sale(to, "1000"), {}));
  assert.deepEqual(question?.move?.numbers, [pluck("SELECT receipt_number FROM receipts WHERE id = ?", receipt)]);
  edit(id, sale(to, "1000"), { move: true });
  assert.equal(pluck("SELECT customer_id FROM receipts WHERE id = ?", receipt), to);
  assert.deepEqual([invoices.getInvoice(b, u, id)!.balanceMinor, unused(receipt)], [0, 0]);
  edit(id, sale(from, "800"), { move: false });
  assert.deepEqual([invoices.getInvoice(b, u, id)!.balanceMinor, unused(receipt), pluck("SELECT customer_id FROM receipts WHERE id = ?", receipt)], [84_000, 105_000, to]);
  // One that paid two invoices can't move: nothing is asked, its part comes off.
  const [one, two] = [invoice(from, "100"), invoice(from, "100")];
  const both = createReceipt(b, u, { customerId: from, date: today, bankAccountId: BANK, currencyCode: "AED", amount: "210", allocations: [{ invoiceId: one, amount: "105" }, { invoiceId: two, amount: "105" }] } as never).id;
  assert.equal(asked(() => edit(one, sale(to, "100"), {})), null);
  assert.deepEqual([unused(both), pluck("SELECT customer_id FROM receipts WHERE id = ?", both)], [10_500, from]);
});

test("a purchase invoice the same; two tabs and no right to post", async () => {
  const [s, other] = [supplier(), supplier()];
  const input = purchase(s, "1200");
  const id = bill(input);
  const payment = pay(s, id, "1260");
  let said = "";
  const version = pluck<string>("SELECT updated_at FROM purchase_invoices WHERE id = ?", id);
  bills.savePurchaseInvoice(b, u, { ...input, lines: purchase(s, "1000").lines, version } as never, "post", id, { ask: { answers: {}, said: (text) => { said = text; } } });
  assert.equal(said, "AED 210.00 is unused now");
  assert.equal(unused(payment, "supplier"), 21_000);
  assert.throws(() => bill({ ...input, lines: purchase(s, "900").lines, version }, id), /changed|meanwhile/i, "the other tab");
  assert.equal(unused(payment, "supplier"), 21_000);
  assert.ok(asked(() => bill({ ...input, supplierId: other }, id, {}))?.move);
  bill({ ...input, supplierId: other }, id, { move: true });
  assert.equal(pluck("SELECT supplier_id FROM supplier_payments WHERE id = ?", payment), other);
  assert.equal(unused(payment, "supplier"), 21_000, "the part it had, no more");

  const c = customer();
  const invoiceId = invoice(c, "100");
  const receipt = receive(c, invoiceId, "105");
  const clerk = (await createAndAddBusinessUser(b, u, { name: "Clerk", email: "clerk@editing.test", password: "password123", role: "standard", capabilities: { sales: ["view", "create", "edit"] }, requiresApproval: false } as never)).userId;
  assert.throws(() => invoices.updateInvoice(b, clerk, invoiceId, sale(c, "50") as never, "post"), /permission|right|FORBIDDEN|DENIED/i);
  assert.equal(unused(receipt), 0);
  assert.throws(() => getVoidDay(b, clerk, "receipt", receipt), /permission|right|FORBIDDEN|DENIED/i);
});

test("a void leaves its own month while it is open, else today; the day can be chosen", () => {
  const c = customer();
  const [from, to] = [day(-35), day(-25)];
  const before = income(from, to);
  const [own, chosen] = [invoice(c, "1000", { invoiceDate: day(-30), dueDate: day(-30) }), invoice(c, "200", { invoiceDate: day(-30), dueDate: day(-30) })];
  assert.equal(income(from, to) - before, 120_000);
  assert.deepEqual(getVoidDay(b, u, "sales_invoice", own), { day: day(-30), earliest: day(-30), latest: today, own: true, why: null });
  const cancel = (id: string, on?: string) => refundOrCancelInvoice(b, u, "sales", id, { answer: "cancelled", way: "void", quantities: [], amounts: [], startKey: "", reason: "", reference: "", noteMinor: 0, freedMinor: 0, money: { to: "keep" }, day: on });
  assert.equal(getRefundOrCancelPlan(b, u, "sales", own).outcomes.find((entry) => entry.way === "void")?.day?.day, day(-30));
  cancel(own);
  assert.deepEqual(entryDates(own), []);
  assert.throws(() => cancel(chosen, day(-31)), /Choose/);
  assert.throws(() => cancel(chosen, day(1)), /Choose/);
  cancel(chosen, day(-10));
  assert.deepEqual(entryDates(chosen), [`sales_invoice ${day(-30)}`, `sales_invoice_void ${day(-10)}`]);
  assert.equal(income(from, to) - before, 20_000);
  assert.equal(pluck("SELECT SUM(output_vat_minor) FROM tax_entries WHERE source_id = ?", chosen), 0);
  // The statement has it on both days, and what was owed in between.
  const owed = getCustomerStatement(b, u, c, { fromDate: day(-60), toDate: today }).map((row) => [row.date, row.balanceMinor]);
  assert.deepEqual(owed.slice(1), [[day(-30), 21_000], [day(-10), 0]]);
  assert.equal(getCustomerAging(b, u, c, day(-20)).totalMinor, 21_000);
  assert.equal(getCustomerAging(b, u, c, today).totalMinor, 0);
});

test("a closed month or a finished VAT return: it comes out today and stays in the list", () => {
  const c = customer();
  const invoiceId = invoice(c, "1000", { invoiceDate: day(-40), dueDate: day(-40) });
  const note = notes.saveCreditNote(b, u, { customerId: c, sourceInvoiceId: invoiceId, date: day(-35), taxDate: day(-35), currencyCode: "AED", reason: "Returned", einvoiceReasonCode: "DL8.61.1.D", lines: priced([{ unitPrice: "100" }], { salesAccountId: INCOME, taxCodeId: VAT }) } as never, "post");
  finishVat(day(-50), day(-31));
  assert.equal(getVoidDay(b, u, "sales_credit_note", note)?.day, today);
  assert.match(getVoidDay(b, u, "sales_credit_note", note)!.why!, /finished VAT return/);
  assert.throws(() => notes.voidCreditNote(b, u, note, { day: day(-33) }), /finalized/);
  notes.voidCreditNote(b, u, note);
  assert.deepEqual(entryDates(note), [`sales_credit_note ${day(-35)}`, `sales_credit_note_void ${today}`]);
  assert.deepEqual(sqlite.prepare("SELECT tax_date, output_vat_minor FROM tax_entries WHERE source_id = ? ORDER BY tax_date").all(note), [{ tax_date: day(-35), output_vat_minor: -500 }, { tax_date: today, output_vat_minor: 500 }]);
  assert.equal(invoices.getInvoice(b, u, invoiceId)!.balanceMinor, 105_000);
  openVat();

  const journal = idOf(saveManualJournal(b, u, { date: day(-30), narration: "Rent", lines: [{ accountId: EXPENSE, debit: "300", credit: "" }, { accountId: OTHER, debit: "", credit: "300" }] } as never, "post"));
  setFinancialLockDate(b, u, day(-20));
  assert.throws(() => deletePostedDocument(b, u, "manual_journal", journal, { onlyOwnDay: true }), /closed month/);
  assert.equal(deletePostedDocument(b, u, "manual_journal", journal), today);
  assert.equal(status("manual_journals", journal), "void");
  assert.deepEqual(entryDates(journal), [`manual_journal ${day(-30)}`, `manual_journal_void ${today}`]);
  assert.throws(() => deletePostedDocument(b, u, "manual_journal", journal), /later day/);
});

test("money the bank took back is taken out on that day, also of a closed month", () => {
  const c = customer();
  const cash = (from: string, to: string) => getProfitAndLoss(b, u, from, to, "cash").filter((row) => row.id === INCOME).reduce((sum, row) => sum + row.net_minor, 0);
  const cashBefore = [cash(day(-31), day(-29)), cash(day(-11), day(-9))];
  const id = invoice(c, "1000", { invoiceDate: day(-40), dueDate: day(-40) });
  const receipt = receive(c, id, "1050", { date: day(-30) });
  setFinancialLockDate(b, u, day(-25));
  assert.throws(() => deletePostedDocument(b, u, "receipt", receipt, { cameBack: true, day: day(-26) }), /closed up to/);
  assert.equal(deletePostedDocument(b, u, "receipt", receipt, { cameBack: true, day: day(-10) }), day(-10));
  assert.deepEqual(entryDates(receipt), [`receipt ${day(-30)}`, `receipt_void ${day(-10)}`]);
  assert.equal(invoices.getInvoice(b, u, id)!.balanceMinor, 105_000, "open again");
  const at = (date: string) => getReceivablesAging(b, u, date).rows.filter((row) => row.party_id === c).reduce((sum, row) => sum + row.base_carrying_minor, 0);
  assert.deepEqual([at(day(-20)), at(day(-11)), at(day(-10)), at(today)], [0, 0, 105_000, 105_000]);
  assert.deepEqual(getCustomerStatement(b, u, c).map((row) => row.balanceMinor), [105_000, 0, 105_000]);
  // The bank shows both, and the cash basis counts it in and out again.
  assert.deepEqual([cash(day(-31), day(-29)) - cashBefore[0], cash(day(-11), day(-9)) - cashBefore[1]], [100_000, -100_000]);
  const found = suggestMatchesForLines(b, u, ACCOUNT, [{ id: "a line", transaction_date: day(-10), amount_minor: -105_000, reference: null }]);
  assert.match(JSON.stringify([...(found as Iterable<unknown>)]), /receipt_void/);

  // On the very day it came in: both entries stay, the bank shows both.
  setFinancialLockDate(b, u, null, "test");
  const again = receive(c, id, "1050");
  assert.equal(deletePostedDocument(b, u, "receipt", again, { cameBack: true }), today);
  assert.equal(entryDates(again).length, 2);
  // Recorded wrongly: simply gone.
  const wrong = receive(c, id, "1050");
  assert.equal(deletePostedDocument(b, u, "receipt", wrong), null);
  assert.equal(status("receipts", wrong), undefined);
});

test("a receipt in dollars that comes back takes its exchange difference with it on that day", () => {
  const c = customer();
  const id = invoice(c, "", { currencyCode: "USD", exchangeRateToBase: "3.6725", exchangeRateDate: day(-30), exchangeRateSource: "Manual", invoiceDate: day(-30), dueDate: day(-30), lines: priced([{ unitPrice: "1000" }], { salesAccountId: INCOME, taxCodeId: "tax-out-of-scope" }) });
  const receipt = receive(c, null, "1000", { date: day(-29), currencyCode: "USD", exchangeRateToBase: "3.70", exchangeRateDate: day(-29), exchangeRateSource: "Manual" });
  applyPartyCredit(b, u, "customer", { sourceKind: "payment", sourceId: receipt, documentId: id, amount: "1000" });
  voidReceipt(b, u, receipt, { cameBack: true, day: day(-5) });
  assert.equal(pluck("SELECT COUNT(*) FROM journal_entries WHERE source_type = 'receipt_credit_allocation_void' AND date = ?", day(-5)), 1);
  // The invoice waits until that day too: its difference is in the books until then.
  assert.equal(getVoidDay(b, u, "sales_invoice", id)?.day, day(-30));
  invoices.voidInvoice(b, u, id);
  assert.deepEqual(entryDates(id), [`sales_invoice ${day(-30)}`, `sales_invoice_void ${day(-5)}`]);
});

test("other currencies are off: an invoice in dollars from before is lowered, moved, corrected and cancelled in dollars", () => {
  const usd = { currencyCode: "USD", lines: priced([{ unitPrice: "1000" }], { salesAccountId: INCOME, taxCodeId: "tax-out-of-scope" }) };
  const lower = { ...usd, lines: priced([{ unitPrice: "900" }], { salesAccountId: INCOME, taxCodeId: "tax-out-of-scope" }) };
  const [c, d] = [customer(), customer("Other")];
  const id = invoice(c, "", usd);
  const receipt = receive(c, id, "1000", { currencyCode: "USD" });
  setOtherCurrencies(sqlite, false);
  try {
    edit(id, sale(c, "", lower));
    assert.equal(unused(receipt), 10_000);
    assert.match(edit(id, sale(d, "", lower), { move: true }).money!, /moved along/);
    assert.deepEqual([invoices.getInvoice(b, u, id)!.balanceMinor, unused(receipt)], [0, 10_000]);
    const { copyId } = correctWithCreditNote(b, u, id, sale(d, "", { ...lower, reference: "New" }) as never);
    invoices.postInvoice(b, u, copyId);
    assert.deepEqual(sqlite.prepare("SELECT currency_code AS code, total_minor AS total FROM sales_invoices WHERE id = ?").get(copyId), { code: "USD", total: 90_000 });
    assert.equal(invoices.getInvoice(b, u, copyId)!.balanceMinor, 0);
    voidReceipt(b, u, receipt, { cameBack: true });
    assert.ok(invoices.getInvoice(b, u, copyId)!.balanceMinor >= 0);
  } finally {
    setOtherCurrencies(sqlite);
  }
});

test("a purchase invoice of a closed month keeps its date and counts on the first open day", () => {
  const s = supplier();
  setFinancialLockDate(b, u, day(-20));
  const input = purchase(s, "400", { invoiceDate: day(-30), dueDate: day(-1) });
  const question = asked(() => bill(input, undefined, {}));
  assert.equal(question?.book?.day, day(-19));
  assert.match(question!.book!.why, /Books are closed up to/);
  assert.equal(question!.book!.advice, undefined);
  assert.throws(() => bill(input), /Books are closed up to .* Open .* to book it on/, "nobody was asked");
  assert.ok(asked(() => bill(input, undefined, { bookOn: day(-18) }))?.book, "another day than was shown");
  assert.equal(pluck("SELECT COUNT(*) FROM purchase_invoices WHERE supplier_id = ?", s), 0);
  const id = bill(input, undefined, { bookOn: day(-19) });
  assert.deepEqual(sqlite.prepare("SELECT supplier_invoice_date AS paper, invoice_date AS booked, tax_date AS vat, due_date AS due FROM purchase_invoices WHERE id = ?").get(id), { paper: day(-30), booked: day(-19), vat: day(-19), due: day(-1) });
  assert.deepEqual(entryDates(id), [`purchase_invoice ${day(-19)}`]);
  assert.equal(pluck("SELECT tax_date FROM tax_entries WHERE source_id = ?", id), day(-19));
  const owed = (date: string) => getPayablesAging(b, u, date).rows.filter((row) => row.party_id === s).reduce((sum, row) => sum + row.base_carrying_minor, 0);
  const stated = (date: string) => getSupplierStatement(b, u, s, { toDate: date }).at(-1)?.balanceMinor ?? 0;
  for (const date of [day(-30), day(-20), day(-19), today]) assert.equal(owed(date), stated(date), date);
  assert.deepEqual([owed(day(-20)), owed(day(-19))], [0, 42_000]);
  // Paid before it is in the books: an advance until then.
  pay(s, id, "420", { date: day(-19) });
  // The list has the date on the paper.
  assert.equal(bills.listPurchaseInvoices(b, u, { from: day(-30), to: day(-30) } as never).find((row) => row.id === id)?.invoice_date, day(-30));
  // The search says the same day as the list.
  assert.ok(searchBusiness(b, u, String(input.supplierInvoiceNumber)).find((hit) => hit.id === `purchase_invoices/${id}`)?.detail.includes(formatDate(day(-30))));
  // Words and amounts: the day it is booked on stays, also once the month is open again.
  setFinancialLockDate(b, u, null, "test");
  bill({ ...input, reference: "Other", lines: purchase(s, "500").lines }, id, {});
  assert.deepEqual(sqlite.prepare("SELECT invoice_date AS booked, supplier_invoice_date AS paper, total_minor AS total FROM purchase_invoices WHERE id = ?").get(id), { booked: day(-19), paper: day(-30), total: 52_500 });
  // Another date that is open: that one, for everything.
  bill({ ...input, invoiceDate: day(-5) }, id, {});
  assert.deepEqual(sqlite.prepare("SELECT invoice_date AS booked, supplier_invoice_date AS paper, tax_date AS vat FROM purchase_invoices WHERE id = ?").get(id), { booked: day(-5), paper: null, vat: day(-5) });
});

test("a finished VAT return: the VAT is claimed in the next one, with a word where that may not do", () => {
  const s = supplier();
  finishVat(day(-60), day(-31));
  const draft = idOf(bills.savePurchaseInvoice(b, u, purchase(s, "1000", { invoiceDate: day(-40), dueDate: today }) as never, "draft"));
  assert.throws(() => bills.postPurchaseInvoiceDoc(b, u, draft), /finalized/);
  const question = asked(() => bills.postPurchaseInvoiceDoc(b, u, draft, "post", { answers: {} }));
  assert.equal(question?.book?.day, day(-30));
  assert.equal(question!.book!.advice, undefined);
  bills.postPurchaseInvoiceDoc(b, u, draft, "post", { answers: { bookOn: day(-30) } });
  assert.equal(pluck("SELECT SUM(recoverable_vat_minor) FROM tax_entries WHERE source_id = ? AND tax_date = ?", draft, day(-30)), 5_000);
  // Without VAT the return doesn't mind.
  assert.equal(asked(() => bill(purchase(s, "10", { invoiceDate: day(-40), lines: priced([{ unitPrice: "10" }], { expenseAccountId: EXPENSE, taxCodeId: "tax-out-of-scope" }) }), undefined, {})), null);
  const old = asked(() => bill(purchase(s, "10", { invoiceDate: day(-80) }), undefined, {}));
  assert.match(old!.book!.advice!, /tax adviser/);
  // It is voided like any other: from its booked day.
  bills.voidPurchaseInvoice(b, u, draft);
  assert.deepEqual(entryDates(draft), []);
  openVat();
});

test("a dollar bill booked later keeps the rate of its own date", () => {
  const s = supplier();
  setFinancialLockDate(b, u, day(-20));
  const input = purchase(s, "100", { invoiceDate: day(-30), dueDate: today, currencyCode: "USD", exchangeRateToBase: "3.6725", exchangeRateDate: day(-30), exchangeRateSource: "Manual", lines: priced([{ unitPrice: "100" }], { expenseAccountId: EXPENSE, taxCodeId: "tax-out-of-scope" }) });
  const id = bill(input, undefined, { bookOn: day(-19) });
  assert.equal(pluck("SELECT base_total_minor FROM purchase_invoices WHERE id = ?", id), 36_725);
  bill({ ...input, reference: "x", lines: priced([{ unitPrice: "200" }], { expenseAccountId: EXPENSE, taxCodeId: "tax-out-of-scope" }) }, id, {});
  assert.equal(pluck("SELECT base_total_minor FROM purchase_invoices WHERE id = ?", id), 73_450);
});

test("corrected with a credit note for another customer: nothing offers to move the money, and it is said where it stays", () => {
  const [from, to] = [customer("From"), customer("To")];
  const id = invoice(from, "1000");
  const receipt = receive(from, id, "1050");
  emailed(id);
  const typed = sale(to, "900");
  const question = withCreditNote(b, u, id, asked(() => edit(id, typed, {}))!);
  assert.deepEqual([Boolean(question.emailed), question.emailed?.noNote, question.move], [true, undefined, null]);
  // "Just change it" asks for the money next.
  const next = withCreditNote(b, u, id, asked(() => edit(id, typed, { emailed: "change" }))!);
  assert.equal(next.emailed, null);
  assert.equal(next.move?.numbers.length, 1);
  const { copyId, stays } = correctWithCreditNote(b, u, id, typed as never);
  assert.match(stays!, /^AED\s1,050\.00 is unused with From \d+ now$/);
  invoices.postInvoice(b, u, copyId);
  assert.equal(invoices.getInvoice(b, u, copyId)!.balanceMinor, 94_500);
  assert.equal(pluck("SELECT customer_id FROM receipts WHERE id = ?", receipt), from);

  // Unpaid, or for the same customer: nothing stays behind.
  const unpaid = invoice(from, "100");
  assert.equal(correctWithCreditNote(b, u, unpaid, sale(to, "90") as never).stays, null);
  const same = invoice(from, "100");
  receive(from, same, "105");
  assert.equal(correctWithCreditNote(b, u, same, sale(from, "90") as never).stays, null);
  // A credit note can't do it: one window with both, as there is one way only.
  const noted = invoice(from, "100");
  receive(from, noted, "105");
  emailed(noted);
  const both = asked(() => edit(noted, sale(to, "90"), {}))!;
  setFinancialLockDate(b, u, day(1), "test");
  const closed = withCreditNote(b, u, noted, both);
  assert.ok(closed.emailed?.noNote);
  assert.equal(closed.move?.numbers.length, 1);
});

test("a purchase invoice from long before the finished return: the day after it, at any distance", () => {
  const s = supplier();
  const input = purchase(s, "1000", { invoiceDate: day(-500), dueDate: today });
  finishVat(day(-120), day(-31));
  const book = () => asked(() => bill(input, undefined, {}))?.book;
  assert.equal(book()?.day, day(-30));
  assert.match(book()!.advice!, /tax adviser/);
  // The books are closed further than the return, and the other way round.
  setFinancialLockDate(b, u, day(-10), "test");
  assert.equal(book()?.day, day(-9));
  setFinancialLockDate(b, u, day(-450), "test");
  assert.equal(book()?.day, day(-30));
  setFinancialLockDate(b, u, null, "test");
  // A return in between that was reopened takes it.
  const middle = finishVat(day(-300), day(-211));
  assert.equal(book()?.day, day(-30));
  vatPeriods.reopenVatPeriod(b, u, middle, { reason: "Something was missing" } as never);
  assert.equal(book()?.day, day(-300));
  const id = bill(input, undefined, { bookOn: day(-300) });
  assert.deepEqual(entryDates(id), [`purchase_invoice ${day(-300)}`]);
  bills.voidPurchaseInvoice(b, u, id);
  openVat();
});

test("a void before the tax date takes the VAT back on the tax date", () => {
  const c = customer();
  const make = (taxDate: string) => invoice(c, "1000", { invoiceDate: day(-30), dueDate: day(-30), taxDate });
  const vat = (id: string) => sqlite.prepare("SELECT tax_date, output_vat_minor FROM tax_entries WHERE source_id = ? ORDER BY tax_date, rowid").raw().all(id);
  const [before, after] = [make(day(-5)), make(day(-5))];
  invoices.voidInvoice(b, u, before, { day: day(-20) });
  assert.deepEqual(entryDates(before), [`sales_invoice ${day(-30)}`, `sales_invoice_void ${day(-20)}`]);
  assert.deepEqual(vat(before), [[day(-5), 5_000], [day(-5), -5_000]]);
  invoices.voidInvoice(b, u, after, { day: day(-2) });
  assert.deepEqual(vat(after), [[day(-5), 5_000], [day(-2), -5_000]]);
  // Its VAT is in a finished return: no day before the end of that will do, though the books are open.
  const [filed, open] = [make(day(-5)), make(day(-5))];
  finishVat(day(-9), day(-4));
  vatPeriods.reopenVatPeriod(b, u, finishVat(day(-25), day(-10)), { reason: "Something was missing" } as never);
  assert.throws(() => invoices.voidInvoice(b, u, filed, { day: day(-20) }), /finalized/);
  assert.equal(getVoidDay(b, u, "sales_invoice", filed)?.day, today);
  invoices.voidInvoice(b, u, filed, { day: today });
  assert.deepEqual(vat(filed), [[day(-5), 5_000], [today, -5_000]]);
  openVat();
  // The day is in a finished return, the tax date after it.
  finishVat(day(-25), day(-10));
  invoices.voidInvoice(b, u, open, { day: day(-20) });
  assert.deepEqual(vat(open), [[day(-5), 5_000], [day(-5), -5_000]]);
  openVat();
});

test("the audit file has a late purchase invoice in the return that claims it, with the date on the paper", () => {
  const s = supplier();
  finishVat(day(-60), day(-31));
  const input = purchase(s, "1000", { invoiceDate: day(-40), dueDate: today });
  const id = bill(input, undefined, { bookOn: day(-30) });
  const rows = (dateFrom: string, dateTo: string) => generateFtaAuditFile(b, u, { dateFrom, dateTo }).csvContent.split(/\r?\n/).filter((line) => line.includes(input.supplierInvoiceNumber));
  assert.equal(rows(day(-60), day(-31)).length, 0);
  assert.equal(rows(day(-30), today).length, 1);
  assert.ok(rows(day(-30), today)[0].includes(day(-40)));
  assert.ok(!rows(day(-30), today)[0].includes(day(-30)));
  // Taken back later: the same paper, twice.
  bills.voidPurchaseInvoice(b, u, id, { day: day(-3) });
  assert.deepEqual(rows(day(-30), today).map((row) => row.includes(day(-40))), [true, true]);
  openVat();
});
