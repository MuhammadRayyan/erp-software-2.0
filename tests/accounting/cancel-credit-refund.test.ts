import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test, { afterEach } from "node:test";

// Giving money back in its three plain steps: Cancel (or a credit note from its
// form, for a part), then the unused money is refunded or used. Figures worked
// out by hand.

const { seedDemoData } = await import("../../src/core/db/seed");
const { getBusinessDb } = await import("../../src/core/db/business");
const { getBusinessTodayIso } = await import("../../src/core/format");
const { addDaysIso } = await import("../../src/core/dates");
const { reconcileBusinessDatabase } = await import("../../src/core/db/reconciliation");
const { createAndAddBusinessUser } = await import("../../src/core/permissions/membership-service");
const { createSupplier } = await import("../../src/modules/suppliers/supplier-service");
const { createCustomer } = await import("../../src/modules/customers/customer-service");
const { saveCurrency, saveExchangeRate } = await import("../../src/modules/currency/exchange-rate");
const { setFinancialLockDate } = await import("../../src/modules/accounting/services/financial-lock-service");
const { createReceipt, voidReceipt } = await import("../../src/modules/receipts/receipt-service");
const { createSupplierPayment } = await import("../../src/modules/supplier-payments/supplier-payment-service");
const { applyAllCredit, getCreditState, getPartyCreditOverview, getUnusedMoneyOptions, refundUnusedMoney } = await import("../../src/modules/settlement/party-credit-service");
const { putOnCopyText } = await import("../../src/modules/settlement/copy-credit");
const { getSupplierMoneyOptions, recordMoneyFromSupplier } = await import("../../src/modules/settlement/supplier-receipt-service");
const { supplierMoneyInputSchema } = await import("../../src/modules/settlement/party-credit-input");
const { getPayablesAging, getReceivablesAging } = await import("../../src/modules/reports/aging-service");
const { cancelOrCorrectInvoice, getCancelPlan } = await import("../../src/modules/documents/engine/cancel-or-correct");
const { noteFormStart } = await import("../../src/modules/documents/note-start-service");
const { saveCreditNote } = await import("../../src/modules/sales-credit-notes/credit-note-service");
const { saveDebitNote } = await import("../../src/modules/debit-notes/debit-note-service");
const { advanceInvoiceStart } = await import("../../src/modules/sales-invoices/advance-invoice-start");
const invoices = await import("../../src/modules/sales-invoices/invoice-service");
const bills = await import("../../src/modules/purchase-invoices/purchase-invoice-service");
const orders = await import("../../src/modules/sales-orders/sales-order-service");

type Side = "sales" | "purchases";
type Row = Record<string, unknown>;
const seeded = await seedDemoData();
const b = seeded.business.id;
const u = seeded.admin.id;
const { sqlite } = getBusinessDb(b, u);
const pluck = <T>(sql: string, ...params: unknown[]) => sqlite.prepare(sql).pluck().get(...params) as T;
const idOf = (value: unknown) => (typeof value === "string" ? value : (value as { id: string }).id);
const today = getBusinessTodayIso();
const day = (offset: number) => addDaysIso(today, offset);
const [INCOME, EXPENSE] = ["acct-sales-4000", "acct-purchases-6100"];
const OTHER_INCOME = pluck<string>("SELECT id FROM accounts WHERE type = 'income' AND is_active = 1 AND id <> ?", INCOME);
const VAT = pluck<string>("SELECT id FROM tax_codes WHERE vat_category = 'standard' AND direction IN ('sales', 'both') AND is_active = 1 LIMIT 1");
const ZERO = pluck<string>("SELECT id FROM tax_codes WHERE vat_category = 'zero_rated' AND direction IN ('sales', 'both') AND is_active = 1 LIMIT 1");
const VAT_IN = "tax-uae-vat-5-purchases";
const BANK = pluck<string>("SELECT ledger_account_id FROM bank_accounts WHERE is_cash_account = 0 LIMIT 1");
saveCurrency(b, u, { code: "USD", name: "US Dollar", symbol: "$", minorUnit: 2, isActive: true } as never);
for (const [date, rate] of [[day(-40), "3.6725"], [today, "3.9"]]) saveExchangeRate(b, u, { currencyCode: "USD", rateDate: date, rateToBase: rate, source: "CBUAE", sourceReference: "refund or cancel" } as never);

let made = 0;
const customer = () => createCustomer(b, u, { name: `Refund Customer ${++made}`, isActive: true });
const supplier = () => idOf(createSupplier(b, u, { name: `Refund Supplier ${++made}` } as never));
const priced = (lines: Row[], extra: object) => lines.map((line) => ({ discountType: "none", discountValue: "0", projectId: "", quantity: "1", description: "Work", ...extra, ...line }));
const invoice = (customerId: string, lines: Row[], extra: object = {}) => invoices.createInvoice(b, u, { customerId, invoiceDate: today, dueDate: today, currencyCode: "AED", lines: priced(lines, { salesAccountId: INCOME, taxCodeId: VAT }), ...extra } as never, "post");
const bill = (supplierId: string, lines: Row[], extra: object = {}) => idOf(bills.savePurchaseInvoice(b, u, { supplierId, supplierInvoiceNumber: `RC-${++made}`, invoiceDate: today, dueDate: today, currencyCode: "AED", lines: priced(lines, { expenseAccountId: EXPENSE, taxCodeId: VAT_IN }), ...extra } as never, "post"));
const receive = (customerId: string, invoiceId: string | null, amount: string, extra: object = {}) => createReceipt(b, u, { customerId, date: today, bankAccountId: BANK, currencyCode: "AED", amount, allocations: invoiceId ? [{ invoiceId, amount }] : [], ...extra } as never).id;
const pay = (supplierId: string, invoiceId: string | null, amount: string, extra: object = {}) => createSupplierPayment(b, u, { supplierId, date: today, bankAccountId: BANK, currencyCode: "AED", amount, allocations: invoiceId ? [{ invoiceId, amount }] : [], ...extra } as never).id;
/** 6 heaters at 900.00 and one fitting at 650.00: 6,050.00, with VAT 6,352.50. */
const HEATERS = [{ description: "Heater", quantity: "6", unitPrice: "900" }, { description: "Fitting", unitPrice: "650" }];

/** The window Cancel, as it sends it: a note where both ways are open. */
function cancel(side: Side, id: string, choice: "cancel" | "copy" = "cancel") {
  const ways = getCancelPlan(b, u, side, id).outcomes.filter((entry) => entry.choice === choice);
  const { way, freedMinor = 0 } = ways.find((entry) => entry.way === "note") ?? ways[0];
  return { ...cancelOrCorrectInvoice(b, u, side, id, { choice, way, reason: "Agreed" }), freedMinor };
}
/** The note's form as it opens from the invoice, with only these quantities (or prices) of its lines. */
function credit(side: Side, id: string, part: { quantities?: (string | null)[]; price?: string } = {}, extra: Row = {}, userId = u) {
  const start = noteFormStart(b, userId, side, id)!;
  const party = pluck<string>(side === "sales" ? "SELECT customer_id FROM sales_invoices WHERE id = ?" : "SELECT supplier_id FROM purchase_invoices WHERE id = ?", id);
  const own = sqlite.prepare(`SELECT currency_code AS currencyCode, exchange_rate_to_base AS exchangeRateToBase, exchange_rate_date AS exchangeRateDate, exchange_rate_source AS exchangeRateSource FROM ${side === "sales" ? "sales_invoices" : "purchase_invoices"} WHERE id = ?`).get(id) as Row;
  const all = start.lines as unknown as Row[];
  const lines = part.price ? [{ ...all[0], quantity: "1", unitPrice: part.price, discountType: "none", discountValue: "0" }]
    : all.map((line, index) => ({ ...line, quantity: part.quantities ? part.quantities[index] : line.quantity })).filter((line) => line.quantity);
  const input = { ...own, date: today, projectId: start.projectId ?? "", amountsIncludeTax: start.amountsIncludeTax, documentDiscountType: start.documentDiscountType, documentDiscountValue: start.documentDiscountValue, reference: "", reason: "Agreed", lines, ...extra };
  const note = side === "sales" ? saveCreditNote(b, userId, { ...input, customerId: party, sourceInvoiceId: id, supplyEmirate: start.supplyEmirate ?? "", einvoiceReasonCode: "DL8.61.1.D" } as never, "post")
    : saveDebitNote(b, userId, { ...input, supplierId: party, purchaseInvoiceId: id, taxDate: today } as never, "post");
  return idOf(note);
}
/** All of what is unused on a note, paid back today. */
const refund = (side: Side, party: string, noteId: string, userId = u) => refundUnusedMoney(b, userId, side === "sales" ? "customer" : "supplier",
  { partyId: party, currencyCode: noteOf(side, noteId).currency, source: { kind: "note", sourceId: noteId } }, { amount: (unused(side, noteId) / 100).toFixed(2), date: today, bankAccountId: BANK });
const table = { sales: ["sales_credit_notes", "customer"], purchases: ["debit_notes", "supplier"] } as const;
const noteOf = (side: Side, id: string) => sqlite.prepare(`SELECT total_minor AS total, tax_minor AS vat, currency_code AS currency, ${side === "sales" ? "reason, einvoice_reason_code AS code" : "notes AS reason, reference AS code"} FROM ${table[side][0]} WHERE id = ?`).get(id) as { total: number; vat: number; currency: string; reason: string; code: string };
const unused = (side: Side, id: string) => getCreditState(sqlite, table[side][1], "note", id)!.unallocatedMinor;
/** What the ledger says a customer owes (a supplier: what we owe, negative). */
const ledger = (column: "customer_id" | "supplier_id", party: string) => pluck<number>(`SELECT COALESCE(SUM(jl.debit_minor - jl.credit_minor), 0) FROM journal_lines jl WHERE jl.${column} = ?
  AND jl.account_id IN (SELECT accounts_receivable_account_id FROM business_accounting_settings UNION SELECT accounts_payable_account_id FROM business_accounting_settings)`, party);
const bankMinor = () => pluck<number>("SELECT COALESCE(SUM(debit_minor - credit_minor), 0) FROM journal_lines WHERE account_id = ?", BANK);
const dueOn = (id: string) => invoices.getInvoice(b, u, id)!.balanceMinor;
const billDue = (id: string) => bills.getPurchaseInvoice(b, u, id)!.balanceMinor;
/** Everything that was posted or made. */
const books = () => JSON.stringify(["journal_entries", "journal_lines", "tax_entries", "sales_credit_notes", "debit_notes", "customer_refunds", "supplier_refunds", "bank_transactions", "receipt_allocations", "supplier_payment_allocations", "sales_credit_note_allocations", "debit_note_allocations", "activity_logs"]
  .map((name) => sqlite.prepare(`SELECT * FROM ${name} ORDER BY id`).all()));

afterEach(() => {
  setFinancialLockDate(b, u, null);
  sqlite.prepare("UPDATE business_tax_settings SET tax_lock_date = NULL WHERE id = 'default'").run();
  assert.deepEqual(sqlite.pragma("foreign_key_check"), []);
  assert.equal(pluck("SELECT COUNT(*) FROM (SELECT 1 FROM journal_lines GROUP BY journal_entry_id HAVING SUM(debit_minor) <> SUM(credit_minor))"), 0, "every journal balances");
  assert.equal(getReceivablesAging(b, u).tieOut.differenceMinor, 0, "receivables equal the ledger");
  assert.equal(getPayablesAging(b, u).tieOut.differenceMinor, 0, "payables equal the ledger");
  assert.deepEqual(Object.entries(reconcileBusinessDatabase(sqlite)).filter(([, value]) => value !== 0), []);
});

test("a cancelled job that was paid: Cancel makes the credit note, Refund pays it back, and nothing is owed", () => {
  const who = customer();
  const id = invoice(who, HEATERS);
  receive(who, id, "6352.50");
  const before = bankMinor();
  const done = cancel("sales", id);
  assert.deepEqual([done.freedMinor, noteOf("sales", done.noteId!).total, noteOf("sales", done.noteId!).vat, unused("sales", done.noteId!)], [635_250, 635_250, 30_250, 635_250]);
  assert.match(refund("sales", who, done.noteId!).refundNumber, /^PAY-/, "an ordinary payment");
  assert.deepEqual([bankMinor() - before, ledger("customer_id", who), dueOn(id), unused("sales", done.noteId!)], [-635_250, 0, 0, 0]);
  assert.deepEqual(getPartyCreditOverview(b, u, "customer", who).lines, []);
});

test("goods that came back: two of six heaters are 1,890.00, then four are left, and the last ones end it at zero", () => {
  const who = customer();
  const id = invoice(who, HEATERS);
  receive(who, id, "6352.50");
  const first = credit("sales", id, { quantities: ["2", null] });
  assert.deepEqual([noteOf("sales", first).total, noteOf("sales", first).vat], [189_000, 9_000]);
  refund("sales", who, first);
  assert.deepEqual((noteFormStart(b, u, "sales", id)!.lines as unknown as Row[]).map((line) => [line.description, line.quantity]), [["Heater", "4"], ["Fitting", "1"]]);
  assert.throws(() => credit("sales", id, { quantities: ["9", "1"] }), /can't be more than/);
  assert.equal(noteOf("sales", credit("sales", id)).total, 446_250);
  assert.deepEqual([ledger("customer_id", who), dueOn(id)], [-446_250, 0], "his money, unused");
});

test("a lower price, then Cancel for what is left: invoice and notes end at zero to the fil", () => {
  const who = customer();
  const id = invoice(who, HEATERS);
  receive(who, id, "6352.50");
  const lower = credit("sales", id, { price: "500" }, { amountsIncludeTax: true });
  assert.deepEqual([noteOf("sales", lower).total, noteOf("sales", lower).vat, unused("sales", lower)], [50_000, 2_381, 50_000]);
  cancel("sales", id);
  assert.deepEqual(sqlite.prepare(`SELECT SUM(t.foreign_net_minor) AS net, SUM(t.foreign_vat_minor) AS vat FROM tax_entries t WHERE t.source_id = @id OR t.source_id IN (SELECT id FROM sales_credit_notes WHERE source_invoice_id = @id)`).get({ id }), { net: 0, vat: 0 });
});

test("part paid: a note first takes what is open, and only the rest is money to give back", () => {
  const who = customer();
  const id = invoice(who, [{ unitPrice: "1000" }]);
  receive(who, id, "600");
  const note = credit("sales", id, { price: "500" }, { amountsIncludeTax: true });
  assert.deepEqual([unused("sales", note), dueOn(id)], [5_000, 0]);
  refund("sales", who, note);
  assert.equal(ledger("customer_id", who), 0);
  const none = cancel("sales", invoice(who, [{ unitPrice: "1000" }]));
  assert.deepEqual([none.freedMinor, unused("sales", none.noteId!)], [0, 0], "nothing was paid, nothing goes back");
});

test("short paid with a closed rest: what never came is not given back, a bank charge is", () => {
  for (const [closeAs, back] of [["write_off", 8_500], ["bank_charge", 10_000]] as const) {
    const who = customer();
    const id = invoice(who, [{ unitPrice: "1000" }]);
    // 1,050.00, of which 1,035.00 came.
    receive(who, id, "1035", { closeAs });
    const note = credit("sales", id, { price: "100" }, { amountsIncludeTax: true });
    assert.equal(unused("sales", note), back, closeAs);
    refund("sales", who, note);
    assert.deepEqual([dueOn(id), ledger("customer_id", who), unused("sales", note)], [0, 0, 0], closeAs);
  }
});

test("dollars received at another rate, given back at today's: the difference is an exchange loss, and nothing stays open", () => {
  const who = customer();
  const usd = (date: string, rate: string) => ({ currencyCode: "USD", exchangeRateToBase: rate, exchangeRateDate: date, exchangeRateSource: "CBUAE" });
  const id = invoice(who, [{ quantity: "4", unitPrice: "100", taxCodeId: ZERO }], { ...usd(day(-40), "3.6725"), invoiceDate: day(-40), dueDate: day(-40) });
  receive(who, id, "400", { ...usd(day(-40), "3.6725"), date: day(-40) });
  const before = bankMinor();
  const note = credit("sales", id, { quantities: ["1"] });
  refund("sales", who, note);
  // 100 dollars: credited at the invoice's 3.6725, paid out at today's 3.9.
  assert.deepEqual([noteOf("sales", note).total, bankMinor() - before, ledger("customer_id", who)], [10_000, -39_000, 0]);
});

test("prices including VAT and every sort of discount: a part and then the rest are the whole", () => {
  const who = customer();
  const lines = [
    { description: "A", quantity: "3", unitPrice: "33.33" }, { description: "B", quantity: "7", unitPrice: "14.29", discountType: "percentage", discountValue: "10" },
    { description: "C", quantity: "2.5", unitPrice: "99.99", discountType: "percentage", discountValue: "12.5" }, { description: "D", quantity: "5", unitPrice: "7.77", taxCodeId: ZERO },
  ];
  for (const amountsIncludeTax of [true, false]) for (const discount of [{}, { documentDiscountType: "percentage", documentDiscountValue: "7.5" }]) {
    const id = invoice(who, lines, { amountsIncludeTax, ...discount });
    receive(who, id, (dueOn(id) / 100).toFixed(2));
    const first = credit("sales", id, { quantities: ["1", "3", "0.5", "2"] });
    const rest = cancel("sales", id);
    assert.equal(rest.freedMinor, unused("sales", rest.noteId!), "what the window said is what is unused");
    assert.equal(noteOf("sales", first).total + noteOf("sales", rest.noteId!).total, pluck("SELECT total_minor FROM sales_invoices WHERE id = ?", id));
  }
});

test("last month is closed and its VAT return finalized: the note is today's, the invoice stays as it is", () => {
  const who = customer();
  const id = invoice(who, [{ unitPrice: "1000" }], { invoiceDate: day(-40), dueDate: day(-40) });
  receive(who, id, "1050", { date: day(-40) });
  setFinancialLockDate(b, u, day(-30));
  sqlite.prepare("UPDATE business_tax_settings SET tax_lock_date = ? WHERE id = 'default'").run(day(-30));
  const { noteId } = cancel("sales", id);
  assert.deepEqual([pluck("SELECT date FROM sales_credit_notes WHERE id = ?", noteId), noteOf("sales", noteId!).vat], [today, 5_000]);
  setFinancialLockDate(b, u, today);
  assert.ok(getCancelPlan(b, u, "sales", invoice(who, [{ unitPrice: "1" }], { invoiceDate: day(1), dueDate: day(1) })).outcomes.length);
});

test("an invoice whose e-invoice was sent: a credit note for a part and for all of it", () => {
  const who = customer();
  const id = invoice(who, HEATERS);
  sqlite.prepare("DELETE FROM einvoice_documents WHERE source_id = ?").run(id);
  sqlite.prepare("INSERT INTO einvoice_documents (id, source_type, source_id, document_type, uuid, specification_version, status, created_at, updated_at) VALUES (?, 'sales_invoice', ?, 'invoice', ?, '1', 'Accepted', ?, ?)").run(randomUUID(), id, randomUUID(), today, today);
  assert.deepEqual(getCancelPlan(b, u, "sales", id).outcomes.map((outcome) => [outcome.choice, outcome.way, outcome.blocked]), [["cancel", "note", null], ["copy", "note", null]]);
  assert.equal(noteOf("sales", credit("sales", id, { quantities: ["1", null] })).total, 94_500);
});

test("rights: who may not post can't cancel, who may not see Banking can still give money back", async () => {
  const add = (name: string, sales: string[]) => createAndAddBusinessUser(b, u, { name, email: `${name.toLowerCase()}@refund.test`, password: "password123", role: "standard", capabilities: { sales } } as never) as Promise<{ userId: string }>;
  const [writer, poster] = [await add("Writer", ["view", "create", "edit"]), await add("Poster", ["view", "create", "edit", "post"])];
  const who = customer();
  const id = invoice(who, [{ unitPrice: "1000" }]);
  receive(who, id, "1050");
  assert.match(getCancelPlan(b, writer.userId, "sales", id).outcomes[0].blocked!, /don't have the right to post credit notes/);
  const before = books();
  assert.throws(() => cancelOrCorrectInvoice(b, writer.userId, "sales", id, { choice: "cancel", way: "note", reason: "No" }));
  assert.equal(books(), before);
  const note = credit("sales", id, { price: "105" }, { amountsIncludeTax: true }, poster.userId);
  assert.equal(refund("sales", who, note, poster.userId).documentStatus, "posted");
});

test("a paid bill: goods that went back with the supplier's own number, and an order that is cancelled, with the money back", () => {
  const who = supplier();
  const id = bill(who, HEATERS);
  pay(who, id, "6352.50");
  const before = bankMinor();
  const note = credit("purchases", id, { quantities: ["2", null] }, { reference: "SCN-77" });
  assert.deepEqual([noteOf("purchases", note).total, noteOf("purchases", note).code], [189_000, "SCN-77"]);
  assert.match(refund("purchases", who, note).refundNumber, /^REC-/, "an ordinary receipt");
  assert.deepEqual([bankMinor() - before, ledger("supplier_id", who)], [189_000, 0]);

  // Voided while its month is open: the money is unused on the payment itself.
  const other = bill(who, [{ unitPrice: "1000" }]);
  const payment = pay(who, other, "1050");
  const done = cancel("purchases", other);
  assert.deepEqual([done.noteId, done.freedMinor, getCreditState(sqlite, "supplier", "payment", payment)!.unallocatedMinor, ledger("supplier_id", who)], [null, 105_000, 105_000, 105_000]);
});

test("the corrected copy of a paid invoice takes the money when it is posted, up to its total, and says so", () => {
  const who = customer();
  const id = invoice(who, [{ unitPrice: "8400" }]);
  receive(who, id, "3000");
  const plan = getCancelPlan(b, u, "sales", id).outcomes.find((outcome) => outcome.choice === "copy" && outcome.way === "note")!;
  assert.match(plan.lines.at(-1)!, /^The AED\s3,000\.00 already paid moves to it when you post it\.$/);
  const { copyId, noteId } = cancel("sales", id, "copy");
  assert.equal(unused("sales", noteId!), 300_000, "a draft takes nothing");
  assert.equal(putOnCopyText(sqlite, "customer", copyId!), null);
  invoices.postInvoice(b, u, copyId!);
  assert.deepEqual([dueOn(copyId!), unused("sales", noteId!), ledger("customer_id", who)], [882_000 - 300_000, 0, 582_000]);
  assert.match(putOnCopyText(sqlite, "customer", copyId!)!, /^AED\s3,000\.00 already received was put on it$/);
});

test("the receipt bounced after the correction: the copy is unpaid again, not the invoice that was cancelled", () => {
  const who = customer();
  const id = invoice(who, [{ unitPrice: "1000" }]);
  const [first, second] = [receive(who, id, "600"), receive(who, id, "450")];
  const { copyId, noteId } = cancel("sales", id, "copy");
  invoices.postInvoice(b, u, copyId!);
  assert.equal(dueOn(copyId!), 0);
  voidReceipt(b, u, second);
  assert.deepEqual([dueOn(id), dueOn(copyId!), unused("sales", noteId!), ledger("customer_id", who)], [0, 45_000, 0, 45_000]);
  voidReceipt(b, u, first);
  assert.deepEqual([dueOn(id), dueOn(copyId!), unused("sales", noteId!), ledger("customer_id", who)], [0, 105_000, 0, 105_000]);
  assert.match(pluck<string>("SELECT summary FROM activity_logs WHERE entity_id = ? ORDER BY rowid DESC LIMIT 1", copyId), /^Took AED\s600\.00 of CN-\d+ off INV-\d+, because INV-\d+ was open again$/);
});

const reprice = (copyId: string, change: object) => {
  const { invoice: draft, lines } = invoices.getInvoice(b, u, copyId)! as unknown as { invoice: Row; lines: Row[] };
  invoices.updateInvoice(b, u, copyId, {
    customerId: draft.customerId, invoiceDate: today, dueDate: today, currencyCode: "AED",
    lines: priced([{ description: String(lines[0].description), unitPrice: "100", salesAccountId: INCOME, taxCodeId: VAT }], {}), ...change,
  } as never, "post");
};

test("a copy that is lower keeps the rest unused; one for somebody else or in dollars takes nothing", () => {
  const who = customer();
  const cancelled = () => {
    const id = invoice(who, [{ unitPrice: "1000" }]);
    receive(who, id, "1050");
    return cancel("sales", id, "copy");
  };
  const lower = cancelled();
  reprice(lower.copyId!, {});
  assert.deepEqual([dueOn(lower.copyId!), unused("sales", lower.noteId!)], [0, 94_500]);
  const elsewhere = cancelled();
  reprice(elsewhere.copyId!, { customerId: customer() });
  assert.deepEqual([dueOn(elsewhere.copyId!), unused("sales", elsewhere.noteId!)], [10_500, 105_000]);
  const dollars = cancelled();
  reprice(dollars.copyId!, { currencyCode: "USD", exchangeRateToBase: "3.9", exchangeRateDate: today, exchangeRateSource: "CBUAE" });
  assert.deepEqual([dueOn(dollars.copyId!), unused("sales", dollars.noteId!)], [10_500, 105_000]);
  // What was paid back meanwhile is gone.
  const refunded = cancelled();
  refundUnusedMoney(b, u, "customer", { partyId: who, currencyCode: "AED", source: { kind: "note", sourceId: refunded.noteId! } }, { amount: "1000", date: today, bankAccountId: BANK });
  invoices.postInvoice(b, u, refunded.copyId!);
  assert.equal(dueOn(refunded.copyId!), 100_000);
});

test("purchases: the copy of a voided bill takes back what was paid on it, that of a debited one what its note has", () => {
  const who = supplier();
  // Unused for something else: not this bill's money.
  const spare = pay(who, null, "77");
  const id = bill(who, [{ unitPrice: "1000" }]);
  pay(who, id, "500");
  const voided = cancel("purchases", id, "copy");
  assert.equal(voided.noteId, null);
  bills.postPurchaseInvoiceDoc(b, u, voided.copyId!);
  assert.deepEqual([billDue(voided.copyId!), getCreditState(sqlite, "supplier", "payment", spare)!.unallocatedMinor], [55_000, 7_700]);
  assert.match(putOnCopyText(sqlite, "supplier", voided.copyId!)!, /^AED\s500\.00 already paid was put on it$/);

  const old = bill(who, [{ unitPrice: "1000" }], { invoiceDate: day(-40), dueDate: day(-40) });
  pay(who, old, "1050", { date: day(-40) });
  sqlite.prepare("UPDATE business_tax_settings SET tax_lock_date = ? WHERE id = 'default'").run(day(-30));
  const debited = cancel("purchases", old, "copy");
  assert.ok(debited.noteId);
  bills.postPurchaseInvoiceDoc(b, u, debited.copyId!);
  assert.deepEqual([billDue(debited.copyId!), unused("purchases", debited.noteId!)], [0, 0]);
});

test("one line of unused money: a part of it, all of it over several receipts, never more", () => {
  const who = customer();
  const of = { partyId: who, currencyCode: "AED" };
  const [first, second] = [receive(who, null, "100", { date: day(-2) }), receive(who, null, "250")];
  const [line] = getPartyCreditOverview(b, u, "customer", who).lines;
  assert.deepEqual([line.unusedMinor, line.from.length, line.canUse], [35_000, 2, false]);
  const payBack = (amount: string, date = today) => refundUnusedMoney(b, u, "customer", of, { amount, date, bankAccountId: BANK });
  assert.throws(() => payBack("350.01"), /Only AED\s350\.00 is unused/);
  assert.throws(() => payBack("0"));
  const { id } = payBack("120");
  assert.deepEqual(sqlite.prepare("SELECT receipt_id AS receipt, amount_minor AS amount FROM customer_refund_lines WHERE refund_id = ? ORDER BY position").all(id), [{ receipt: first, amount: 10_000 }, { receipt: second, amount: 2_000 }], "the oldest first");
  const owed = invoice(who, [{ unitPrice: "1000" }]);
  assert.equal(getUnusedMoneyOptions(b, u, "customer", of).documents[0].id, owed);
  assert.throws(() => applyAllCredit(b, u, "customer", owed, { amount: "230.01" }), /Only AED\s230\.00 is unused/);
  assert.equal(applyAllCredit(b, u, "customer", owed, { amount: "30" }).totalMinor, 3_000);
  assert.equal(applyAllCredit(b, u, "customer", owed, { source: { kind: "payment", sourceId: second } }).totalMinor, 20_000);
  assert.throws(() => payBack("1"), /Nothing is unused any more/);
  assert.equal(dueOn(owed), 82_000);
});

test("money from a supplier who owes nothing, or less: a paid invoice of his got lower, or it is something else", () => {
  const who = supplier();
  const record = (amount: string, rest: Row, lines: Row[] = []) => recordMoneyFromSupplier(b, u, supplierMoneyInputSchema.parse({ partyId: who, currencyCode: "AED", date: today, bankAccountId: BANK, amount, lines, rest }));
  const [paid, open] = [bill(who, [{ unitPrice: "1000" }]), bill(who, [{ unitPrice: "1000" }])];
  pay(who, paid, "1050");
  const options = getSupplierMoneyOptions(b, u, who, "AED");
  assert.deepEqual(options.invoices.map((row) => [row.id, row.leftMinor]), [[paid, 105_000]], "only what is paid");
  assert.ok(options.accounts.some((account) => account.id === OTHER_INCOME));
  const before = bankMinor();
  record("300", { for: "invoice", documentId: paid });
  // 285.71 less cost and 14.29 less VAT to claim, and he owes nothing.
  assert.deepEqual(sqlite.prepare("SELECT total_minor AS total, tax_minor AS vat FROM debit_notes WHERE purchase_invoice_id = ?").get(paid), { total: 30_000, vat: 1_429 });
  assert.deepEqual([bankMinor() - before, ledger("supplier_id", who)], [30_000, -105_000], "only the open bill is left");

  // 77.00 were paid too much, and 100.00 come back: 23.00 are a rebate.
  const spare = pay(who, null, "77");
  const both = record("100", { for: "other", accountId: OTHER_INCOME }, [{ sourceKind: "payment", sourceId: spare, amount: "77" }]);
  assert.deepEqual(both.records.map((entry) => entry.sourceType), ["supplier_refund", "bank_transaction"]);
  assert.deepEqual([bankMinor() - before, pluck("SELECT total_minor FROM bank_transactions WHERE id = ?", both.records[1].sourceId)], [30_000 - 7_700 + 10_000, 2_300]);

  const books0 = books();
  assert.throws(() => record("300", { for: "invoice", documentId: open }), /isn't paid in full/);
  assert.throws(() => record("750.01", { for: "invoice", documentId: paid }), /can't be more than/);
  assert.throws(() => record("77", { for: "other", accountId: OTHER_INCOME }, [{ sourceKind: "payment", sourceId: spare, amount: "77" }]), /more than what the supplier owes/);
  assert.throws(() => record("100", { for: "other", accountId: OTHER_INCOME }, [{ sourceKind: "payment", sourceId: spare, amount: "77" }]), /is unused/);
  assert.equal(books(), books0, "nothing half done");
});

test("money before there is an invoice: the invoice opens over it, on the one open order, and the receipt pays it in one click", () => {
  const who = customer();
  const receipt = receive(who, null, "1050");
  const plain = advanceInvoiceStart(b, u, receipt)!;
  assert.deepEqual([plain.customerId, plain.amount, plain.start], [who, "1050.00", null]);
  const id = invoice(who, [{ unitPrice: "1050" }], { amountsIncludeTax: true });
  applyAllCredit(b, u, "customer", id);
  assert.deepEqual([dueOn(id), pluck("SELECT tax_minor FROM sales_invoices WHERE id = ?", id), ledger("customer_id", who)], [0, 5_000, 0]);
  assert.equal(advanceInvoiceStart(b, u, receipt), null, "none of it is unused any more");

  const order = idOf(orders.saveSalesOrder(b, u, { customerId: who, date: today, lines: priced([{ description: "Fans", quantity: "10", unitPrice: "1000", taxCodeId: VAT }], {}) } as never, "issue"));
  const advance = receive(who, null, "2100");
  const onOrder = advanceInvoiceStart(b, u, advance)!;
  assert.equal(onOrder.ids.orderId, order);
  const posted = invoices.createInvoice(b, u, { ...onOrder.start!.initial, invoiceDate: today, dueDate: today, lines: onOrder.start!.initial.lines.map((line) => ({ ...line, salesAccountId: line.salesAccountId || INCOME })) } as never, "post");
  assert.equal(applyAllCredit(b, u, "customer", posted).used[0].sourceId, advance);
  assert.deepEqual([pluck("SELECT total_minor FROM sales_invoices WHERE id = ?", posted), dueOn(posted)], [210_000, 0]);
});
