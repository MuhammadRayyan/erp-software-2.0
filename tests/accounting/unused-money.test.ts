import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";

// Unused money of customers and suppliers: more of it on an invoice it paid in
// part, all of it in one step with Undo, in euros on both sides.
process.env.ERP_DATA_DIR = mkdtempSync(path.join(tmpdir(), "erp-unused-money-"));
process.env.AUTH_SECRET = "unused-money-secret-that-is-longer-than-32-chars";

const { seedDemoData } = await import("../../src/core/db/seed");
const { getBusinessDb } = await import("../../src/core/db/business");
const { createAndAddBusinessUser } = await import("../../src/core/permissions/membership-service");
const { createCustomer, listCustomersPaginated } = await import("../../src/modules/customers/customer-service");
const { createSupplier, listSuppliersPaginated } = await import("../../src/modules/suppliers/supplier-service");
const { createInvoice } = await import("../../src/modules/sales-invoices/invoice-service");
const { savePurchaseInvoice } = await import("../../src/modules/purchase-invoices/purchase-invoice-service");
const { createReceipt, updateReceipt, voidReceipt } = await import("../../src/modules/receipts/receipt-service");
const { createSupplierPayment, voidSupplierPayment } = await import("../../src/modules/supplier-payments/supplier-payment-service");
const { getReceivablesAging, getPayablesAging } = await import("../../src/modules/reports/aging-service");
const { getCustomerAccountingSummary } = await import("../../src/modules/reports/customer-statement-service");
const { getSupplierAccountingSummary } = await import("../../src/modules/reports/supplier-statement-service");
const { setFinancialLockDate } = await import("../../src/modules/accounting/services/financial-lock-service");
const { settlementFormInitial } = await import("../../src/components/documents/settlement-form-initial");
const { owedFigures } = await import("../../src/modules/shared/party-page");
const { applyAllCredit, applyPartyCredit, createCustomerRefund, getCreditActivity, getCreditState, removeCreditAllocation, undoAppliedCredit } = await import("../../src/modules/settlement/party-credit-service");
const { createRefund, deleteDraftRefund, updateRefund, voidRefund } = await import("../../src/modules/settlement/refund-service");
const { reverseTransaction } = await import("../../src/modules/accounting/services/posting-service");
const { deletePostedDocument } = await import("../../src/modules/history/delete-posted-service");
const { moneyDeleteLock, moneyEditLock } = await import("../../src/modules/settlement/settlement-edit-lock");
const { cashInHand } = await import("../../src/modules/banking/cash-in-hand");

const seeded = await seedDemoData();
const [b, u] = [seeded.business.id, seeded.admin.id];
const { sqlite } = getBusinessDb(b, u);
const settings = sqlite.prepare(`SELECT default_sales_account_id AS sales, default_bank_account_id AS bank, default_purchase_expense_account_id AS expense,
  accounts_receivable_account_id AS ar, accounts_payable_account_id AS ap FROM business_accounting_settings WHERE id = 'default'`).get() as Record<"sales" | "bank" | "expense" | "ar" | "ap", string>;

type Side = "customer" | "supplier";
const SIDES: Side[] = ["customer", "supplier"];
const eur = (rate: string, date: string) => ({ currencyCode: "EUR", exchangeRateToBase: rate, exchangeRateDate: date, exchangeRateSource: "Manual" });
let bills = 0;
const party = (side: Side, name: string, currency = "EUR") => (side === "customer"
  ? createCustomer(b, u, { name, defaultCurrencyCode: currency } as never)
  : createSupplier(b, u, { name, defaultCurrencyCode: currency } as never)) as unknown as string;
function invoice(side: Side, who: string, date: string, amount: string, rate = "4.10") {
  const head = { invoiceDate: date, taxDate: date, dueDate: date, ...eur(rate, date) };
  const line = { description: "Work", quantity: "1", unitPrice: amount, taxCodeId: "tax-out-of-scope" };
  return (side === "customer"
    ? createInvoice(b, u, { customerId: who, ...head, lines: [{ ...line, salesAccountId: settings.sales }] } as never, "post")
    : savePurchaseInvoice(b, u, { supplierId: who, supplierInvoiceNumber: `EU-${++bills}`, ...head, lines: [{ ...line, expenseAccountId: settings.expense }] } as never, "post")) as unknown as string;
}
const money = (side: Side, who: string, date: string, amount: string, rate: string, allocations: { invoiceId: string; amount: string }[] = []) => {
  const input = { [`${side}Id`]: who, date, bankAccountId: settings.bank, amount, allocations, ...eur(rate, date) };
  return (side === "customer" ? createReceipt(b, u, input as never) : createSupplierPayment(b, u, input as never)).id;
};
const ledger = (side: Side, who: string) => sqlite.prepare(`SELECT COALESCE(SUM(${side === "customer" ? "debit_minor - credit_minor" : "credit_minor - debit_minor"}), 0) FROM journal_lines WHERE account_id = ? AND ${side}_id = ?`).pluck().get(settings[side === "customer" ? "ar" : "ap"], who) as number;
const owed = (side: Side, who: string) => (side === "customer" ? getCustomerAccountingSummary : getSupplierAccountingSummary)(b, u, who).outstandingMinor;
const left = (side: Side, id: string) => getCreditState(sqlite, side, "payment", id)!.unallocatedMinor;
const row = (side: Side, id: string) => getCreditActivity(b, u, side, "payment", id).applications;
/** Ledger against documents, on ten dates over the time these tests play in and at the end. */
const DATES = ["2036-02-28", "2036-03-01", "2036-03-02", "2036-03-05", "2036-03-10", "2036-03-15", "2036-03-20", "2036-03-31", "2036-04-15", "9999-12-30"];
const gaps = () => DATES.flatMap((date) => [getReceivablesAging(b, u, date).tieOut.differenceMinor, getPayablesAging(b, u, date).tieOut.differenceMinor]);
const start = gaps();
const tiesOut = (what: string) => assert.deepEqual(gaps(), start, what);
const fxOf = (allocationId: string) => sqlite.prepare("SELECT COUNT(*) AS entries, COALESCE(SUM(l.debit_minor), 0) AS amount FROM journal_entries e INNER JOIN journal_lines l ON l.journal_entry_id = e.id WHERE e.source_id = ?").get(allocationId) as { entries: number; amount: number };

test("what a customer owes and what we owe a supplier is what the ledger says, in euros too", () => {
  for (const side of SIDES) {
    const who = party(side, `Longway ${side}`);
    const paid = invoice(side, who, "2036-03-01", "820.00");
    money(side, who, "2036-03-18", "820.00", "4.32", [{ invoiceId: paid, amount: "820.00" }]);
    assert.equal(owed(side, who), 0, "paid in full, whatever the bank's rate was");
    invoice(side, who, "2036-03-19", "100.00");
    assert.equal(owed(side, who), 41_000);
    assert.equal(owed(side, who), ledger(side, who));
    if (side === "supplier") {
      const list = listSuppliersPaginated(b, u, { q: `Longway ${side}`, sort: "outstanding", dir: "desc" });
      assert.deepEqual([list.rows.map((entry) => entry.balance_minor), list.summary.totalOwedMinor], [[41_000], 41_000], "the list says the same");
    }
  }
  tiesOut("after paying at another rate");
});

test("the customers list says what each owes, after unused money, with the total of all it matches", () => {
  const owes = party("customer", "List owes", "AED"), paidMore = party("customer", "List paid more", "AED"), nothing = party("customer", "List nothing", "AED");
  sqlite.prepare("UPDATE customers SET is_active = 0 WHERE id = ?").run(paidMore);
  const aed = { currencyCode: "AED", exchangeRateToBase: "1", exchangeRateDate: "2026-03-01", exchangeRateSource: "Base" };
  const bill = (customerId: string, intent: "post" | "draft") => createInvoice(b, u, { customerId, invoiceDate: "2026-03-01", taxDate: "2026-03-01", dueDate: "2026-03-01", ...aed,
    lines: [{ description: "Work", quantity: "1", unitPrice: "1000", taxCodeId: "tax-out-of-scope", salesAccountId: settings.sales }] } as never, intent);
  bill(owes, "post");
  bill(nothing, "draft");
  for (const [customerId, amount] of [[owes, "250.50"], [paidMore, "80"]]) createReceipt(b, u, { customerId, date: "2026-03-02", bankAccountId: settings.bank, amount, allocations: [], ...aed } as never);
  const list = (filters = {}) => listCustomersPaginated(b, u, { includeInactive: true, q: "List ", ...filters });
  assert.deepEqual(list().rows.map((row) => [row.name, row.balanceMinor]), [["List nothing", 0], ["List owes", 74_950], ["List paid more", -8_000]]);
  assert.equal(list().summary.totalOwedMinor, 66_950);
  assert.deepEqual(list({ sort: "outstanding", dir: "desc", pageSize: 1 }).rows.map((row) => row.name), ["List owes"]);
  assert.equal(list({ pageSize: 1, page: 3 }).summary.totalOwedMinor, 66_950, "the total is of every page");
  assert.equal(list({ status: "active" }).summary.totalOwedMinor, 74_950);
  for (const row of listCustomersPaginated(b, u, { includeInactive: true, pageSize: 100 }).rows) assert.equal(row.balanceMinor, owed("customer", row.id), row.name);
});

test("one figure on the party's page, two only when there is both", () => {
  const figures = (balanceMinor: number, unusedMinor: number) => owedFigures("Owes you", { balanceMinor, unusedMinor, currency: "AED", owedHref: "/s", unusedHref: "/c" }).map(({ label, value, href }) => [label, String(value).replace(/\s/g, " "), Boolean(href)]);
  assert.deepEqual(figures(0, 0), [["Owes you", "AED 0.00", false]]);
  assert.deepEqual(figures(10_000, 0), [["Owes you", "AED 100.00", true]]);
  assert.deepEqual(figures(-52_500, 52_500), [["Unused", "AED 525.00", true]]);
  assert.deepEqual(figures(47_500, 52_500), [["Owes you", "AED 1,000.00", true], ["Unused", "AED 525.00", true]]);
});

test("more of a receipt or payment on an invoice it paid in part: the exchange differences add up, and all of it can be taken off", () => {
  for (const side of SIDES) {
    const who = party(side, `Raise ${side}`);
    const target = invoice(side, who, "2036-03-01", "1000.00");
    // The first part is in the receipt's own entry, the next two in one beside it.
    const id = money(side, who, "2036-03-05", "900.00", "4.32", [{ invoiceId: target, amount: "300.00" }]);
    const apply = (amount: string) => applyPartyCredit(b, u, side, { sourceKind: "payment", sourceId: id, documentId: target, amount });
    apply("250.00");
    const [first] = row(side, id);
    assert.deepEqual([first.amountMinor, left(side, id), fxOf(first.allocationId)], [55_000, 35_000, { entries: 2, amount: 5_500 }]);
    apply("350.00");
    const [now, ...more] = row(side, id);
    assert.equal(more.length, 0);
    assert.deepEqual([now.allocationId, now.amountMinor, left(side, id)], [first.allocationId, 90_000, 0]);
    // (4.32 − 4.10) × 600: the entry beside it is one, for both later parts.
    assert.equal(fxOf(first.allocationId).amount, 13_200);
    assert.equal(owed(side, who), 41_000);
    tiesOut(`${side}: raised twice`);
    removeCreditAllocation(b, u, side, "payment", now.allocationId);
    assert.deepEqual([left(side, id), row(side, id).length, fxOf(first.allocationId).entries], [90_000, 0, 0]);
    assert.equal(owed(side, who), ledger(side, who));
    tiesOut(`${side}: taken off again`);
    apply("900.00");
    tiesOut(`${side}: put on once more`);
    (side === "customer" ? voidReceipt : voidSupplierPayment)(b, u, id);
    assert.equal(owed(side, who), 410_000);
    tiesOut(`${side}: voided`);
  }
});

test("a raised receipt that is edited afterwards stands as if recorded that way", () => {
  const who = party("customer", "Raise and edit");
  const target = invoice("customer", who, "2036-03-01", "1000.00");
  const id = money("customer", who, "2036-03-05", "900.00", "4.32", [{ invoiceId: target, amount: "300.00" }]);
  applyPartyCredit(b, u, "customer", { sourceKind: "payment", sourceId: id, documentId: target, amount: "200.00" });
  updateReceipt(b, u, id, { customerId: who, date: "2036-03-05", bankAccountId: settings.bank, amount: "700.00", allocations: [{ invoiceId: target, amount: "700.00" }], ...eur("4.32", "2036-03-05") } as never);
  assert.deepEqual([row("customer", id).map((entry) => entry.amountMinor), left("customer", id), owed("customer", who)], [[70_000], 0, 123_000]);
  tiesOut("edited");
});

test("all unused money in one step, oldest first; Undo takes exactly that off again", () => {
  for (const side of SIDES) {
    const who = party(side, `Everything ${side}`);
    const target = invoice(side, who, "2036-03-01", "1000.00");
    const newer = money(side, who, "2036-03-20", "800.00", "4.00");
    const older = money(side, who, "2036-03-10", "500.00", "4.25", [{ invoiceId: target, amount: "100.00" }]);
    const oldest = money(side, who, "2036-03-02", "0.01", "4.32");
    const { used, totalMinor } = applyAllCredit(b, u, side, target);
    assert.deepEqual(used.map((entry) => [entry.sourceId, entry.amountMinor]), [[oldest, 1], [older, 40_000], [newer, 49_999]]);
    assert.equal(totalMinor, 90_000);
    assert.deepEqual([left(side, oldest), left(side, older), left(side, newer)], [0, 0, 30_001]);
    assert.equal(owed(side, who), ledger(side, who));
    tiesOut(`${side}: all of it used`);
    assert.throws(() => applyAllCredit(b, u, side, target), /already fully settled/);
    undoAppliedCredit(b, u, side, target, used);
    assert.deepEqual([left(side, oldest), left(side, older), left(side, newer)], [1, 40_000, 80_000]);
    assert.deepEqual(row(side, older).map((entry) => entry.amountMinor), [10_000], "what stood on it before still does");
    tiesOut(`${side}: undone`);
    assert.throws(() => undoAppliedCredit(b, u, side, target, used), /changed since/, "only once");
  }
});

test("a closed month keeps its money back, other currencies are left alone, and it takes the right to post", async () => {
  const { userId: viewer } = await createAndAddBusinessUser(b, u, { name: "Cashier", email: "cashier@unused.test", password: "password123", role: "standard", capabilities: { sales: ["view", "create", "edit"] } } as never);
  assert.deepEqual(cashInHand(b, viewer), {}, "nothing about the accounts for somebody who may not see them");
  const who = party("customer", "Closed month");
  const target = invoice("customer", who, "2036-03-01", "1000.00");
  const inClosed = money("customer", who, "2036-03-05", "100.00", "4.10");
  const inOpen = money("customer", who, "2036-04-05", "200.00", "4.10");
  createReceipt(b, u, { customerId: who, date: "2036-04-05", bankAccountId: settings.bank, amount: "50.00", currencyCode: "AED" } as never);
  setFinancialLockDate(b, u, "2036-03-31");
  assert.throws(() => applyAllCredit(b, viewer, "customer", target), /PERMISSION_DENIED/);
  assert.deepEqual(applyAllCredit(b, u, "customer", target).used.map((entry) => entry.sourceId), [inOpen]);
  assert.throws(() => applyAllCredit(b, u, "customer", target), /Books are closed up to 31 Mar 2036\. Open the period in Settings first\./);
  assert.equal(left("customer", inClosed), 10_000);
  // What the form and the Delete window say beforehand is what the save refuses.
  const closed = { id: inClosed, number: "REC", date: "2036-03-05", documentStatus: "posted", currencyCode: "EUR" };
  assert.deepEqual(moneyEditLock(sqlite, "receipt", closed)!.held, ["party", "date", "account", "amount", "lines"]);
  assert.match(moneyDeleteLock(sqlite, "receipt", closed)!.text, /^Books are closed up to 31 Mar 2036\./);
  setFinancialLockDate(b, u, null);
  assert.equal(moneyEditLock(sqlite, "receipt", closed), null);
  assert.equal(moneyDeleteLock(sqlite, "receipt", closed), null);
});

test("a refund: named and linked before one deletes its receipt; its words change in a closed month without a row in the ledger", () => {
  const who = party("customer", "Paid back");
  const id = money("customer", who, "2036-03-05", "699.96", "4.3217");
  const refund = createCustomerRefund(b, u, { sourceKind: "payment", sourceId: id, amount: "100.00", date: "2036-03-06", bankAccountId: settings.bank, ...eur("4.3217", "2036-03-06") } as never);
  const receipt = { id, number: getCreditState(sqlite, "customer", "payment", id)!.number, date: "2036-03-05", documentStatus: "posted", currencyCode: "EUR" };
  const lock = moneyDeleteLock(sqlite, "receipt", receipt)!;
  assert.equal(lock.text.replace(/\s/g, " "), `EUR 100.00 of ${receipt.number} was paid back with ${refund.refundNumber}. Delete the refund first.`);
  assert.deepEqual(lock.links, [{ number: refund.refundNumber, path: `sales/refunds/${refund.id}` }]);
  assert.deepEqual(moneyEditLock(sqlite, "receipt", receipt)!.held, ["party"]);
  // The rest can change to the last cent, and nothing is left behind.
  const terms = (amount: string) => ({ customerId: who, date: "2036-03-05", bankAccountId: settings.bank, amount, ...eur("4.3217", "2036-03-05") }) as never;
  for (const amount of ["800.00", "333.33", "100.01", "100.00"]) {
    updateReceipt(b, u, id, terms(amount));
    tiesOut(`receipt of ${amount}`);
  }
  assert.deepEqual([left("customer", id), getCreditState(sqlite, "customer", "payment", id)!.unallocatedBaseMinor, owed("customer", who)], [0, 0, 0]);

  setFinancialLockDate(b, u, "2036-03-31");
  const books = () => JSON.stringify([sqlite.prepare("SELECT * FROM journal_entries ORDER BY id").all(), sqlite.prepare("SELECT * FROM journal_lines ORDER BY id").all()]);
  const before = books();
  const words = { date: "2036-03-06", bankAccountId: settings.bank, reference: "TRF-9", description: "Paid twice", lines: [{ sourceKind: "payment", sourceId: id, amount: "100.00" }] };
  updateRefund(b, u, "customer", refund.id, words as never);
  assert.equal(sqlite.prepare("SELECT reference FROM customer_refunds WHERE id = ?").pluck().get(refund.id), "TRF-9");
  assert.equal(books(), before);
  assert.throws(() => updateRefund(b, u, "customer", refund.id, { ...words, date: "2036-03-07" } as never), /Only the reference and description can be changed/);
  setFinancialLockDate(b, u, null);
});

test("a refund that pays nothing back still holds its receipt or payment: the window says before the click what the deletion would", () => {
  for (const side of SIDES) {
    const [type, table, refundType, refundTable, path] = side === "customer"
      ? ["receipt", "receipts", "customer_refund", "customer_refunds", "sales/refunds"] as const : ["supplier_payment", "supplier_payments", "supplier_refund", "supplier_refunds", "purchases/refunds"] as const;
    const who = party(side, `Idle refund ${side}`);
    const paid = () => {
      const id = money(side, who, "2036-05-05", "500.00", "4.10");
      return { id, number: getCreditState(sqlite, side, "payment", id)!.number };
    };
    const payBack = (sourceId: string, amount: string) => {
      const { id } = createRefund(b, u, side, { partyId: who, date: "2036-05-06", bankAccountId: settings.bank, ...eur("4.10", "2036-05-06"), lines: [{ sourceKind: "payment", sourceId, amount }] } as never);
      return { id, number: sqlite.prepare(`SELECT refund_number FROM ${refundTable} WHERE id = ?`).pluck().get(id) as string };
    };
    const statusOf = (from: string, id: string) => sqlite.prepare(`SELECT document_status FROM ${from} WHERE id = ?`).pluck().get(id) as string;
    /** The window's words, which the deletion must refuse with as well; null when it may go. */
    const lockOf = (money: { id: string; number: string }) => {
      const lock = moneyDeleteLock(sqlite, type, { ...money, date: "2036-05-05", documentStatus: statusOf(table, money.id), currencyCode: "EUR" });
      if (lock) assert.throws(() => deletePostedDocument(b, u, type, money.id), (error: Error & { links?: unknown }) => error.message === lock.text && JSON.stringify(error.links) === JSON.stringify(lock.links ?? []));
      return lock && { text: lock.text.replace(/\s/g, " "), links: lock.links?.map((link) => link.path) };
    };
    const refundLock = (id: string, number: string) => moneyDeleteLock(sqlite, refundType, { id, number, date: "2036-05-06", documentStatus: statusOf(refundTable, id), currencyCode: "EUR" });

    // Void, a draft, and one that did pay back: each named, each can go.
    const first = paid();
    const [gone, draft] = [payBack(first.id, "100.00"), payBack(first.id, "50.00")];
    for (const refund of [gone, draft]) voidRefund(b, u, side, refund.id);
    // Only an approver's refusal makes one a draft.
    sqlite.prepare(`UPDATE ${refundTable} SET document_status = 'draft', voided_at = NULL WHERE id = ?`).run(draft.id);
    assert.deepEqual(lockOf(first), { text: `${gone.number} (void) and ${draft.number} (draft) still name ${first.number}. Delete the refunds first.`, links: [`${path}/${gone.id}`, `${path}/${draft.id}`] });
    deleteDraftRefund(b, u, side, draft.id);
    const real = payBack(first.id, "20.00");
    assert.deepEqual(lockOf(first), { text: `EUR 20.00 of ${first.number} was paid back with ${real.number}. ${gone.number} (void) still names ${first.number}. Delete the refunds first.`, links: [`${path}/${real.id}`, `${path}/${gone.id}`] });
    deletePostedDocument(b, u, refundType, real.id);
    assert.equal(refundLock(gone.id, gone.number), null, "a void refund without entries can be deleted");
    // Out of the books already, it is held by no closed month; its receipt is.
    setFinancialLockDate(b, u, "2036-05-31");
    assert.equal(refundLock(gone.id, gone.number), null);
    deletePostedDocument(b, u, refundType, gone.id);
    assert.match(lockOf(first)?.text ?? "", /^Books are closed up to 31 May 2036/);
    setFinancialLockDate(b, u, null);
    assert.equal(lockOf(first), null);
    deletePostedDocument(b, u, type, first.id);

    // Voided the old way, a refund keeps its entries: it stays, and what it names with it. Nothing else is asked for first.
    const second = paid();
    const old = payBack(second.id, "100.00"), later = payBack(second.id, "30.00");
    sqlite.transaction(() => {
      reverseTransaction(sqlite, { originalSourceType: refundType, originalSourceId: old.id, reversalSourceType: `${refundType}_void`, reversalSourceId: old.id, date: "2036-06-10", description: "Void" } as never);
      sqlite.prepare(`UPDATE ${refundTable} SET document_status = 'void', voided_at = '2036-06-10' WHERE id = ?`).run(old.id);
    })();
    const stays = `${old.number} was voided when a void was still an entry of its own. It stays, so that the months in between keep their figures`;
    assert.deepEqual(lockOf(second), { text: `${stays}, and ${second.number} stays with it.`, links: [`${path}/${old.id}`] });
    assert.equal(refundLock(old.id, old.number)!.text, `${stays}.`);
    assert.throws(() => deletePostedDocument(b, u, refundType, old.id), { message: `${stays}.` });
    deletePostedDocument(b, u, refundType, later.id);
    assert.deepEqual(sqlite.pragma("foreign_key_check"), []);
  }
});

test("Record receipt with more than is due: the invoice takes what is due, the rest is unused", () => {
  const documents = [{ id: "inv", documentNumber: "INV-1", counterpartyId: "c", invoiceDate: "", dueDate: "", totalMinor: 997_500, balanceMinor: 997_500, currencyCode: "AED", minorUnit: 2 }];
  const share = (amount: string) => settlementFormInitial({ amount }, { singleDocumentId: "inv", documents, currency: "AED" }).allocations.inv;
  assert.deepEqual(["10500.00", "9975.00", "500", ""].map(share), ["9975.00", "9975.00", "500", undefined]);
});

test("what is in a cash box is told to people who may see the accounts", () => {
  const cash = sqlite.prepare("SELECT id, ledger_account_id AS ledger FROM bank_accounts WHERE is_cash_account = 1 LIMIT 1").get() as { id: string; ledger: string };
  const before = cashInHand(b, u)[cash.id];
  createReceipt(b, u, { customerId: party("customer", "Cash", "AED"), date: "2026-01-05", bankAccountId: cash.ledger, amount: "12.50" } as never);
  assert.equal(cashInHand(b, u)[cash.id], before + 1_250);
  assert.equal(cashInHand(b, u)[cash.ledger], before + 1_250, "by either of its ids");
  assert.equal(settings.bank in cashInHand(b, u), false, "banks may be overdrawn");
});
