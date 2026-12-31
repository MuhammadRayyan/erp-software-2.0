import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";

// An invoice whose rest was closed without money asks for less later: cancelled,
// credited, lowered or voided. Nobody gets a credit for money that never came;
// a bank charge the customer did pay stays credit and stays a cost.

const { seedDemoData } = await import("../../src/core/db/seed");
const { getBusinessDb } = await import("../../src/core/db/business");
const { getBusinessTodayIso } = await import("../../src/core/format");
const { addDaysIso } = await import("../../src/core/dates");
const { createCustomer } = await import("../../src/modules/customers/customer-service");
const { createSupplier } = await import("../../src/modules/suppliers/supplier-service");
const invoices = await import("../../src/modules/sales-invoices/invoice-service");
const bills = await import("../../src/modules/purchase-invoices/purchase-invoice-service");
const receipts = await import("../../src/modules/receipts/receipt-service");
const payments = await import("../../src/modules/supplier-payments/supplier-payment-service");
const notes = await import("../../src/modules/sales-credit-notes/credit-note-service");
const debits = await import("../../src/modules/debit-notes/debit-note-service");
const { cancelOrCorrectInvoice, getCancelPlan } = await import("../../src/modules/documents/engine/cancel-or-correct");
const { listPartyCredits } = await import("../../src/modules/settlement/party-credit-service");
const { reconcileBusinessDatabase } = await import("../../src/core/db/reconciliation");
const { setFinancialLockDate } = await import("../../src/modules/accounting/services/financial-lock-service");
const { getReceivablesAging, getPayablesAging } = await import("../../src/modules/reports/aging-service");
const { getCustomerStatement } = await import("../../src/modules/reports/customer-statement-service");

const seeded = await seedDemoData();
const [b, u] = [seeded.business.id, seeded.admin.id];
const { sqlite } = getBusinessDb(b, u);
const pluck = <T>(sql: string, ...params: unknown[]) => sqlite.prepare(sql).pluck().get(...params) as T;
const account = (column: string) => pluck<string>(`SELECT ${column} FROM business_accounting_settings`);
const [ar, ap, bank, income, expense] = ["accounts_receivable_account_id", "accounts_payable_account_id", "default_bank_account_id", "default_sales_account_id", "default_purchase_expense_account_id"].map(account);
const idOf = (value: unknown) => (typeof value === "string" ? value : (value as { id: string }).id);
const TODAY = getBusinessTodayIso();
const DAY = TODAY;
const DAY_BEFORE = addDaysIso(TODAY, -1);

const customer = () => idOf(createCustomer(b, u, { name: `Client ${randomUUID().slice(0, 6)}`, isActive: true } as never));
const supplier = () => idOf(createSupplier(b, u, { name: `Vendor ${randomUUID().slice(0, 6)}`, isActive: true } as never));
const line = (amount: string, tax = "tax-out-of-scope") => ({ description: "Work", quantity: "1", unitPrice: amount, discountType: "none", discountValue: "0", taxCodeId: tax });
const saleInput = (customerId: string, amount: string, extra: object = {}, tax?: string) => ({ customerId, invoiceDate: DAY, dueDate: DAY, currencyCode: "AED", lines: [{ ...line(amount, tax), salesAccountId: income }], ...extra });
const invoice = (customerId: string, amount: string, extra?: object, tax?: string) => invoices.createInvoice(b, u, saleInput(customerId, amount, extra, tax) as never, "post") as string;
const billInput = (supplierId: string, amount: string) => ({ supplierId, supplierInvoiceNumber: `B-${amount}-${supplierId.slice(0, 6)}`, invoiceDate: DAY, dueDate: DAY, currencyCode: "AED", lines: [{ ...line(amount), expenseAccountId: expense }] });
const bill = (supplierId: string, amount: string) => idOf(bills.savePurchaseInvoice(b, u, billInput(supplierId, amount) as never, "post"));
const receive = (customerId: string, invoiceId: string, amount: string, closeAs = "", extra: object = {}) =>
  receipts.createReceipt(b, u, { customerId, date: DAY, bankAccountId: bank, currencyCode: "AED", amount, closeAs, allocations: [{ invoiceId, amount }], ...extra } as never).id as string;
const pay = (supplierId: string, invoiceId: string, amount: string, closeAs = "", extra: object = {}) =>
  payments.createSupplierPayment(b, u, { supplierId, date: DAY, bankAccountId: bank, currencyCode: "AED", amount, closeAs, allocations: [{ invoiceId, amount }], ...extra } as never).id as string;
const creditNote = (customerId: string, sourceInvoiceId: string, amount: string) =>
  idOf(notes.saveCreditNote(b, u, { customerId, sourceInvoiceId, date: DAY, taxDate: DAY, currencyCode: "AED", reason: "Returned", einvoiceReasonCode: "DL8.61.1.A", lines: [{ ...line(amount), salesAccountId: income }] } as never, "post"));

const net = (column: string, party: string, accountId: string) => pluck<number>(`SELECT COALESCE(SUM(debit_minor - credit_minor), 0) FROM journal_lines WHERE ${column} = ? AND account_id = ?`, party, accountId);
/** What a receipt or payment has on an account of this name. */
const onEntry = (id: string, name: string) => pluck<number>(`SELECT COALESCE(SUM(jl.debit_minor - jl.credit_minor), 0) FROM journal_lines jl INNER JOIN journal_entries je ON je.id = jl.journal_entry_id
  INNER JOIN accounts a ON a.id = jl.account_id WHERE je.source_id = ? AND a.name = ?`, id, name);
const credit = (side: "customer" | "supplier", party: string) => listPartyCredits(b, u, side, party).reduce((sum, state) => sum + state.unallocatedMinor, 0);
const linesOf = (side: "sales" | "purchases", id: string, way: string) => getCancelPlan(b, u, side, id).outcomes.find((entry) => entry.way === way && entry.choice === "cancel")!;
const cancel = (side: "sales" | "purchases", id: string, way: "note" | "void", choice: "cancel" | "copy" = "cancel") => cancelOrCorrectInvoice(b, u, side, id, { choice, way, reason: "Cancelled" });

test.afterEach(() => {
  reconcileBusinessDatabase(sqlite);
  assert.equal(getReceivablesAging(b, u, TODAY).tieOut.differenceMinor, 0, "receivables");
  assert.equal(getPayablesAging(b, u, TODAY).tieOut.differenceMinor, 0, "payables");
});

for (const choice of ["cancel", "copy"] as const) test(`invoice 1,000, 600 paid, the rest not worth chasing, ${choice}: 600 is credit and no small difference is left`, () => {
  const c = customer();
  const id = invoice(c, "1000.00");
  const receipt = receive(c, id, "600.00", "write_off");
  assert.equal(onEntry(receipt, "Small differences"), 40_000);
  const plan = linesOf("sales", id, "note");
  assert.equal(plan.freedMinor, 60_000);
  assert.ok(plan.lines.some((text) => /400\.00 closed as a small difference was never paid and is taken back/.test(text)));
  const { noteId } = cancel("sales", id, "note", choice);
  assert.equal(credit("customer", c), 60_000);
  assert.equal(net("customer_id", c, ar), -60_000);
  assert.equal(onEntry(receipt, "Small differences"), 0);
  assert.equal(invoices.getInvoice(b, u, id)!.balanceMinor, 0);
  assert.equal(getCustomerStatement(b, u, c).at(-1)!.balanceMinor, -60_000);
  assert.ok(pluck<number>("SELECT COUNT(*) FROM activity_logs WHERE entity_id = ? AND summary LIKE 'Took back%400.00%'", receipt) === 1);

  // The note taken back: what is owed is what was never paid, to be closed again or not.
  if (choice === "copy") return;
  notes.voidCreditNote(b, u, noteId!);
  assert.equal(invoices.getInvoice(b, u, id)!.balanceMinor, 40_000);
  assert.equal(credit("customer", c), 0);
});

test("a bank charge was paid by the customer: 1,000 is credit, 15 stays a cost, and Still owed makes it 985", () => {
  const c = customer();
  const id = invoice(c, "1000.00");
  const receipt = receive(c, id, "985.00", "bank_charge");
  const plan = linesOf("sales", id, "note");
  assert.ok(plan.lines.some((text) => /bank charge of AED 15\.00 is part of that credit and stays a cost/.test(text)), plan.lines.join("|"));
  cancel("sales", id, "note");
  assert.equal(credit("customer", c), 100_000);
  assert.equal(onEntry(receipt, "Bank charges"), 1_500);
  receipts.updateReceipt(b, u, receipt, { customerId: c, date: DAY, bankAccountId: bank, currencyCode: "AED", amount: "985.00", closeAs: "", allocations: [{ invoiceId: id, amount: "985.00" }] } as never);
  assert.equal(credit("customer", c), 98_500);
  assert.equal(onEntry(receipt, "Bank charges"), 0);
});

test("a receipt made smaller after the invoice was cancelled closes nothing: the note covers what opens", () => {
  const c = customer();
  const id = invoice(c, "1000.00");
  const receipt = receive(c, id, "600.00", "write_off");
  cancel("sales", id, "note");
  receipts.updateReceipt(b, u, receipt, { customerId: c, date: DAY, bankAccountId: bank, currencyCode: "AED", amount: "500.00", closeAs: "write_off", allocations: [{ invoiceId: id, amount: "500.00" }] } as never);
  assert.deepEqual([credit("customer", c), onEntry(receipt, "Small differences"), invoices.getInvoice(b, u, id)!.balanceMinor], [50_000, 0, 0]);
});

test("credited in part: the closed rest goes first, then what was paid", () => {
  const c = customer();
  const id = invoice(c, "1000.00");
  const receipt = receive(c, id, "600.00", "write_off");
  const first = creditNote(c, id, "300.00");
  assert.deepEqual([credit("customer", c), onEntry(receipt, "Small differences")], [0, 10_000]);
  const second = creditNote(c, id, "150.00");
  assert.deepEqual([credit("customer", c), onEntry(receipt, "Small differences")], [5_000, 0]);
  // Cancelled for what is left: all that came in is credit.
  cancel("sales", id, "note");
  assert.equal(credit("customer", c), 60_000);
  assert.throws(() => notes.voidCreditNote(b, u, "nothing"));
  notes.voidCreditNote(b, u, second);
  notes.voidCreditNote(b, u, first);
  assert.equal(credit("customer", c), 15_000);
});

test("a posted credit note made larger takes back more of the rest", () => {
  const c = customer();
  const id = invoice(c, "1000.00");
  const receipt = receive(c, id, "990.00", "write_off");
  const note = creditNote(c, id, "4.00");
  assert.equal(onEntry(receipt, "Small differences"), 600);
  notes.saveCreditNote(b, u, { customerId: c, sourceInvoiceId: id, date: DAY, taxDate: DAY, currencyCode: "AED", reason: "Returned", einvoiceReasonCode: "DL8.61.1.A", lines: [{ ...line("30.00"), salesAccountId: income }] } as never, "post", note);
  assert.deepEqual([credit("customer", c), onEntry(receipt, "Small differences")], [2_000, 0]);
});

test("a lowered invoice needs less of the rest, and can go down to what was paid", () => {
  const c = customer();
  const id = invoice(c, "1000.00");
  const receipt = receive(c, id, "600.00", "write_off");
  invoices.updateInvoice(b, u, id, saleInput(c, "800.00") as never, "post");
  assert.deepEqual([invoices.getInvoice(b, u, id)!.balanceMinor, onEntry(receipt, "Small differences"), credit("customer", c)], [0, 20_000, 0]);
  invoices.updateInvoice(b, u, id, saleInput(c, "600.00") as never, "post");
  assert.deepEqual([invoices.getInvoice(b, u, id)!.balanceMinor, onEntry(receipt, "Small differences"), credit("customer", c)], [0, 0, 0]);
  // Lower than that: the money is unused, and up again it stays so.
  invoices.updateInvoice(b, u, id, saleInput(c, "599.99") as never, "post");
  assert.equal(credit("customer", c), 1);
  invoices.updateInvoice(b, u, id, saleInput(c, "700.00") as never, "post");
  assert.equal(invoices.getInvoice(b, u, id)!.balanceMinor, 10_001);
});

test("a bank charge stays on a lowered invoice, as the customer paid it; only one that is more than the invoice asks goes back", () => {
  const c = customer();
  const id = invoice(c, "1000.00");
  const receipt = receive(c, id, "985.00", "bank_charge");
  invoices.updateInvoice(b, u, id, saleInput(c, "990.00") as never, "post");
  const closed = () => sqlite.prepare("SELECT closed_minor FROM receipts WHERE id = ?").pluck().get(receipt);
  assert.deepEqual([invoices.getInvoice(b, u, id)!.balanceMinor, credit("customer", c), closed(), onEntry(receipt, "Bank charges")], [0, 1_000, 1_500, 1_500]);
  invoices.updateInvoice(b, u, id, saleInput(c, "900.00") as never, "post");
  assert.deepEqual([invoices.getInvoice(b, u, id)!.balanceMinor, credit("customer", c), closed()], [0, 10_000, 1_500]);
  // The receipt can still be changed: its charge stays, but doesn't grow while money is unused.
  const input = { customerId: c, bankAccountId: bank, currencyCode: "AED", amount: "985.00", closeAs: "bank_charge", reference: "Later" };
  receipts.updateReceipt(b, u, receipt, { ...input, date: DAY_BEFORE, allocations: [{ invoiceId: id, amount: "885.00" }] } as never);
  assert.deepEqual([invoices.getInvoice(b, u, id)!.balanceMinor, credit("customer", c), closed(), onEntry(receipt, "Bank charges")], [0, 10_000, 1_500, 1_500]);
  assert.throws(() => receipts.updateReceipt(b, u, receipt, { ...input, date: DAY_BEFORE, allocations: [{ invoiceId: id, amount: "800.00" }] } as never), /still unused/);
  invoices.updateInvoice(b, u, id, saleInput(c, "10.00") as never, "post");
  assert.deepEqual([invoices.getInvoice(b, u, id)!.balanceMinor, credit("customer", c), closed(), onEntry(receipt, "Bank charges")], [0, 97_500, 0, 0]);
});

test("the receipt deleted, before and after cancelling", () => {
  const c = customer();
  const [one, two] = [invoice(c, "1000.00"), invoice(c, "500.00")];
  const receipt = receive(c, one, "600.00", "write_off");
  receipts.voidReceipt(b, u, receipt);
  assert.equal(invoices.getInvoice(b, u, one)!.balanceMinor, 100_000);
  assert.equal(net("customer_id", c, ar), 150_000);
  const other = receive(c, two, "450.00", "write_off");
  cancel("sales", two, "note");
  assert.equal(credit("customer", c), 45_000);
  receipts.voidReceipt(b, u, other);
  assert.equal(credit("customer", c), 0);
  assert.equal(invoices.getInvoice(b, u, two)!.balanceMinor, 0);
  assert.equal(net("customer_id", c, ar), 100_000);
});

test("VAT, two invoices on one receipt, and the rest of the second only", () => {
  const c = customer();
  const [one, two] = [invoice(c, "100.00", {}, "tax-uae-vat-5"), invoice(c, "200.00", {}, "tax-uae-vat-5")];
  const receipt = receive(c, one, "310.00", "write_off", { allocations: [{ invoiceId: one, amount: "105.00" }, { invoiceId: two, amount: "205.00" }] });
  cancel("sales", one, "note");
  assert.deepEqual([credit("customer", c), onEntry(receipt, "Small differences")], [10_500, 500]);
  cancel("sales", two, "note");
  assert.deepEqual([credit("customer", c), onEntry(receipt, "Small differences")], [31_000, 0]);
});

test("a closed month: the dialog and the credit note say what to open, and nothing is changed", () => {
  const c = customer();
  const old = { invoiceDate: "2026-01-10", dueDate: "2026-01-10" };
  const id = invoice(c, "1000.00", old);
  const receipt = receive(c, id, "997.00", "write_off", { date: "2026-01-12" });
  const other = invoice(c, "1000.00", old);
  receive(c, other, "985.00", "bank_charge", { date: "2026-01-12" });
  setFinancialLockDate(b, u, "2026-01-31");
  try {
    const plan = linesOf("sales", id, "note");
    assert.match(plan.blocked!, /closed AED 3\.00 there that was never paid.*Open the period in Settings first/);
    assert.equal(plan.links?.[0].path, `sales/receipts/${receipt}`);
    assert.throws(() => cancel("sales", id, "note"), /never paid/);
    assert.throws(() => creditNote(c, id, "10.00"), /never paid/);
    assert.equal(pluck("SELECT COUNT(*) FROM sales_credit_notes WHERE source_invoice_id = ?", id), 0);
    assert.equal(onEntry(receipt, "Small differences"), 300);
    // A bank charge has nothing to take back.
    cancel("sales", other, "note");
    assert.equal(credit("customer", c), 100_000);
  } finally {
    setFinancialLockDate(b, u, null as never);
  }
  cancel("sales", id, "note");
  assert.equal(credit("customer", c), 199_700);
});

test("supplier: cancelled, corrected or debited, only what was paid is credit", () => {
  for (const choice of ["cancel", "copy"] as const) {
    const s = supplier();
    const id = bill(s, "1000.00");
    const payment = pay(s, id, "600.00", "write_off");
    assert.equal(onEntry(payment, "Small differences"), -40_000);
    const plan = linesOf("purchases", id, "void");
    assert.equal(plan.freedMinor, 60_000);
    cancel("purchases", id, "void", choice);
    assert.deepEqual([credit("supplier", s), onEntry(payment, "Small differences"), net("supplier_id", s, ap)], [60_000, 0, 60_000]);
  }
  const s = supplier();
  const id = bill(s, "1000.00");
  const payment = pay(s, id, "600.00", "write_off");
  debits.saveDebitNote(b, u, { supplierId: s, purchaseInvoiceId: id, date: DAY, taxDate: DAY, currencyCode: "AED", reason: "Returned", lines: [{ ...line("500.00"), expenseAccountId: expense }] } as never, "post");
  assert.deepEqual([credit("supplier", s), onEntry(payment, "Small differences")], [10_000, 0]);
  cancel("purchases", id, "void");
  assert.equal(credit("supplier", s), 60_000);
});

test("supplier: a lowered bill, and a payment that closed the rest of another bill", () => {
  const s = supplier();
  const id = bill(s, "1000.00");
  const payment = pay(s, id, "600.00", "write_off");
  bills.savePurchaseInvoice(b, u, billInput(s, "700.00") as never, "post", id);
  assert.deepEqual([onEntry(payment, "Small differences"), credit("supplier", s)], [-10_000, 0]);

  const [one, two] = [bill(s, "50.00"), bill(s, "80.00")];
  const both = pay(s, one, "120.00", "write_off", { allocations: [{ invoiceId: one, amount: "50.00" }, { invoiceId: two, amount: "70.00" }] });
  const plan = linesOf("purchases", one, "void");
  assert.match(plan.blocked!, /also closed AED 10\.00 that wasn't paid\. Choose "Still owed" on it first/);
  assert.equal(plan.links?.[0].path, `purchases/payments/${both}`);
  cancel("purchases", two, "void");
  assert.deepEqual([credit("supplier", s), onEntry(both, "Small differences")], [7_000, 0]);
  assert.equal(linesOf("purchases", one, "void").blocked, null);
});
