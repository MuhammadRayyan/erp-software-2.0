import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { approvalTest } from "../support/approvals";

// Editing a receipt or payment: the ledger ends up as if it had been recorded
// that way, the old entry is reversed on its own date, and what a refund, a
// cleared cheque, a bank reconciliation or a lock date fixes stays fixed.

const { seedDemoData } = await import("../../src/core/db/seed");
const { getBusinessDb } = await import("../../src/core/db/business");
const { getSystemDb } = await import("../../src/core/db/system");
const { users, memberships } = await import("../../src/core/db/system-schema");
const { createCustomer } = await import("../../src/modules/customers/customer-service");
const { createSupplier } = await import("../../src/modules/suppliers/supplier-service");
const invoices = await import("../../src/modules/sales-invoices/invoice-service");
const bills = await import("../../src/modules/purchase-invoices/purchase-invoice-service");
const receipts = await import("../../src/modules/receipts/receipt-service");
const payments = await import("../../src/modules/supplier-payments/supplier-payment-service");
const credit = await import("../../src/modules/settlement/party-credit-service");
const { reconcileBusinessDatabase } = await import("../../src/core/db/reconciliation");
const { setFinancialLockDate } = await import("../../src/modules/accounting/services/financial-lock-service");
const { getBankTransactionHistory } = await import("../../src/modules/banking/banking-report-service");
const { journalSourceHref, journalSourceLabel } = await import("../../src/modules/accounting/journal-source");
const { createCustomFieldDefinition } = await import("../../src/modules/custom-fields/custom-field-service");
const { getDocumentViewData } = await import("../../src/modules/document-templates/document-data-extractor");
const { importBankStatement } = await import("../../src/modules/banking/statement-service");
const { getReconciliationSnapshot, startReconciliation } = await import("../../src/modules/banking/reconciliation-service");
const { saveBankAccount } = await import("../../src/modules/banking/bank-account-service");
const { saveApprovalRules } = await import("../../src/modules/approvals/approval-policy");
const { getReceiptFormData, receiptToInput } = await import("../../src/modules/receipts/receipt-form-data");
const { listDocuments } = await import("../../src/modules/documents/lists/document-list-sources");
const { listActivityLogs } = await import("../../src/modules/activity-log/activity-log-service");

const seeded = await seedDemoData();
const b = seeded.business.id;
const u = seeded.admin.id;
const { sqlite } = getBusinessDb(b, u);
const pluck = <T>(sql: string, ...params: unknown[]) => sqlite.prepare(sql).pluck().get(...params) as T;
const idOf = (value: unknown) => (typeof value === "string" ? value : (value as { id: string }).id);
const income = pluck<string>("SELECT id FROM accounts WHERE type = 'income' LIMIT 1");
const expense = pluck<string>("SELECT id FROM accounts WHERE type = 'expense' LIMIT 1");
const [bank, otherBank] = sqlite.prepare("SELECT ledger_account_id FROM bank_accounts WHERE is_active = 1 AND currency_code = 'AED' ORDER BY name").pluck().all() as string[];
assert.ok(bank && otherBank, "the demo business has two AED bank or cash accounts");
const ar = pluck<string>("SELECT accounts_receivable_account_id FROM business_accounting_settings");
const ap = pluck<string>("SELECT accounts_payable_account_id FROM business_accounting_settings");
const customer = (name: string) => idOf(createCustomer(b, u, { name: `${name} ${randomUUID().slice(0, 4)}`, isActive: true }));
const supplier = (name: string) => idOf(createSupplier(b, u, { name: `${name} ${randomUUID().slice(0, 4)}` } as never));
const DAY = "2026-11-10";
const { saveExchangeRate } = await import("../../src/modules/currency/exchange-rate");
const { getReceivablesAging, getPayablesAging } = await import("../../src/modules/reports/aging-service");
/** One manual rate a day, each on a day of its own. */
const RATES: Record<string, string> = { "3.672500": "2026-11-01", "3.700000": "2026-11-02", "3.650000": "2026-11-03", "3.600000": "2026-11-04" };
for (const [rateToBase, rateDate] of Object.entries(RATES)) saveExchangeRate(b, u, { currencyCode: "USD", rateDate, rateToBase, source: "Manual", sourceReference: "test" });

const line = (amount: string) => ({ description: "Work", quantity: "1", unitPrice: amount, discountType: "none", discountValue: "0", taxCodeId: "tax-out-of-scope" });
const usd = (rate: string) => ({ currencyCode: "USD", exchangeRateToBase: rate, exchangeRateDate: RATES[rate], exchangeRateSource: "Manual" });
const invoice = (customerId: string, amount: string, extra: object = {}) =>
  invoices.createInvoice(b, u, { customerId, invoiceDate: DAY, dueDate: DAY, currencyCode: "AED", lines: [{ ...line(amount), salesAccountId: income }], ...extra } as never, "post");
const bill = (supplierId: string, amount: string, extra: object = {}) =>
  idOf(bills.savePurchaseInvoice(b, u, { supplierId, supplierInvoiceNumber: randomUUID().slice(0, 8), invoiceDate: DAY, dueDate: DAY, currencyCode: "AED", lines: [{ ...line(amount), expenseAccountId: expense }], ...extra } as never, "post"));
type Terms = { amount: string; allocations?: { invoiceId: string; amount: string }[]; date?: string; bankAccountId?: string } & Record<string, unknown>;
const terms = (customerId: string, input: Terms) => ({ customerId, date: DAY, bankAccountId: bank, currencyCode: "AED", allocations: [], ...input }) as never;
const payTerms = (supplierId: string, input: Terms) => ({ supplierId, date: DAY, bankAccountId: bank, currencyCode: "AED", allocations: [], ...input }) as never;

/** A party's balance in the control account, and a bank account's, in fils. */
const party = (column: "customer_id" | "supplier_id", id: string, account: string) => pluck<number>(`SELECT COALESCE(SUM(jl.debit_minor - jl.credit_minor), 0) FROM journal_lines jl WHERE jl.${column} = ? AND jl.account_id = ?`, id, account);
const balance = (account: string) => pluck<number>("SELECT COALESCE(SUM(debit_minor - credit_minor), 0) FROM journal_lines WHERE account_id = ?", account);
const fxBalance = () => pluck<number>("SELECT COALESCE(SUM(jl.debit_minor - jl.credit_minor), 0) FROM journal_lines jl WHERE jl.account_id IN (SELECT realized_fx_gain_account_id FROM business_accounting_settings UNION SELECT realized_fx_loss_account_id FROM business_accounting_settings)");
const open = (invoiceId: string) => invoices.getInvoice(b, u, invoiceId)!.balanceMinor;
const entries = (id: string) => sqlite.prepare("SELECT source_type, date FROM journal_entries WHERE source_id = ? OR source_id LIKE ? || ':%' ORDER BY posted_at, rowid").all(id, id) as { source_type: string; date: string }[];
/** A row with only what matters here; the columns that can't be empty get anything of their type. */
function insertRow(table: string, values: Record<string, unknown>) {
  const columns = sqlite.prepare(`PRAGMA table_info(${table})`).all() as { name: string; type: string; notnull: number; dflt_value: unknown }[];
  const id = randomUUID();
  const row: Record<string, unknown> = { ...Object.fromEntries(columns.filter((column) => column.notnull && column.dflt_value === null).map((column) => [column.name, /INT/i.test(column.type) ? 1 : DAY])), id, ...values };
  if (columns.some((column) => column.name === "bank_account_id")) row.bank_account_id = pluck("SELECT id FROM bank_accounts WHERE ledger_account_id = ?", bank);
  sqlite.pragma("foreign_keys = OFF");
  sqlite.prepare(`INSERT INTO ${table} (${Object.keys(row).join(", ")}) VALUES (${Object.keys(row).map(() => "?").join(", ")})`).run(...Object.values(row));
  sqlite.pragma("foreign_keys = ON");
  return id;
}
/** As left by a rejected approval: a draft with planned allocations and nothing in the ledger. */
const toDraft = (id: string) => {
  sqlite.prepare("DELETE FROM journal_lines WHERE journal_entry_id IN (SELECT id FROM journal_entries WHERE source_id = ?)").run(id);
  sqlite.prepare("DELETE FROM journal_entries WHERE source_id = ?").run(id);
  sqlite.prepare("UPDATE receipts SET document_status = 'draft', posted_at = NULL WHERE id = ?").run(id);
};
/** Every entry balances, and the control accounts agree with the open documents and credit. */
const sound = () => {
  assert.deepEqual(sqlite.prepare("SELECT journal_entry_id FROM journal_lines GROUP BY journal_entry_id HAVING SUM(debit_minor) <> SUM(credit_minor)").all(), []);
  assert.deepEqual(sqlite.pragma("foreign_key_check"), []);
  assert.deepEqual(Object.entries(reconcileBusinessDatabase(sqlite)).filter(([, count]) => count !== 0), []);
  for (const asOf of ["2026-11-11", "2026-12-31"]) assert.deepEqual([getReceivablesAging(b, u, asOf).tieOut.differenceMinor, getPayablesAging(b, u, asOf).tieOut.differenceMinor], [0, 0], `aging ties to the ledger at ${asOf}`);
};
/** Runs both ways of getting to the same receipt and compares what they leave behind. */
const snapshot = (customerId: string, invoiceIds: string[]) => ({ ar: party("customer_id", customerId, ar), open: invoiceIds.map(open) });

test("amount, date, bank and customer of a posted receipt: the ledger ends as if recorded that way", () => {
  const [wrong, right] = [customer("Wrong"), customer("Right")];
  const [first, second] = [invoice(wrong, "1000.00"), invoice(right, "500.00")];
  const start = [balance(bank), balance(otherBank)];
  const { id, paymentNumber } = receipts.createReceipt(b, u, terms(wrong, { amount: "700.00", allocations: [{ invoiceId: first, amount: "700.00" }], reference: "TT-1" }));
  assert.equal(open(first), 30_000);

  const updated = receipts.updateReceipt(b, u, id, terms(right, { amount: "550.00", date: "2026-11-12", bankAccountId: otherBank, allocations: [{ invoiceId: second, amount: "500.00" }], reference: "TT-2" }));
  assert.equal(updated.paymentNumber, paymentNumber, "keeps its number");
  assert.deepEqual([open(first), open(second)], [100_000, 0]);
  assert.deepEqual([balance(bank) - start[0], balance(otherBank) - start[1]], [0, 55_000]);
  assert.deepEqual([party("customer_id", wrong, ar), party("customer_id", right, ar)], [100_000, -5_000], "50 stays as credit");
  assert.deepEqual(entries(id), [
    { source_type: "receipt", date: "2026-11-12" },
  ]);
  const record = receipts.getReceipt(b, u, id)!;
  assert.deepEqual([record.receipt.reference, record.receipt.amount_minor, record.edits], ["TT-2", 55_000, 1]);
  const log = listActivityLogs(b, u, { entityType: "receipt", search: paymentNumber }).logs[0];
  assert.match(log.summary, /from AED 700\.00 to AED 550\.00; journal entry JE-\d+ updated/);

  // A second edit, then void: nothing is left of it.
  receipts.updateReceipt(b, u, id, terms(right, { amount: "500.00", allocations: [{ invoiceId: second, amount: "500.00" }] }));
  receipts.voidReceipt(b, u, id);
  assert.deepEqual([balance(bank) - start[0], balance(otherBank) - start[1], party("customer_id", right, ar), open(second)], [0, 0, 50_000, 50_000]);
  assert.throws(() => receipts.updateReceipt(b, u, id, terms(right, { amount: "1.00" })), /cancelled receipt cannot be edited/);
  sound();
});

test("wording, or what it settles in one currency, changes without touching the ledger", () => {
  const who = customer("Wording");
  const [one, two] = [invoice(who, "300.00"), invoice(who, "300.00")];
  const { id } = receipts.createReceipt(b, u, terms(who, { amount: "300.00", allocations: [{ invoiceId: one, amount: "300.00" }] }));
  const allocation = pluck<string>("SELECT id FROM receipt_allocations WHERE receipt_id = ?", id);
  receipts.updateReceipt(b, u, id, terms(who, { amount: "300.00", allocations: [{ invoiceId: one, amount: "300.00" }], description: "Cheque in hand" }));
  assert.equal(pluck("SELECT id FROM receipt_allocations WHERE receipt_id = ?", id), allocation, "untouched");
  receipts.updateReceipt(b, u, id, terms(who, { amount: "300", allocations: [{ invoiceId: one, amount: "100" }, { invoiceId: two, amount: "150.00" }] }));
  assert.deepEqual([open(one), open(two)], [20_000, 15_000]);
  assert.deepEqual(entries(id).map((row) => row.source_type), ["receipt"]);
  assert.throws(() => receipts.updateReceipt(b, u, id, terms(who, { amount: "300.00", allocations: [{ invoiceId: one, amount: "300.01" }] })), /Only AED 300\.00 is still due on INV-\d+/);
  assert.deepEqual([open(one), open(two)], [20_000, 15_000], "a refused edit changes nothing");
  sound();
});

test("foreign currency: an edited receipt equals one recorded right the first time, with credit applied and removed in between", () => {
  const settle = (who: string) => [invoice(who, "1000.00", usd("3.672500")), invoice(who, "400.00", usd("3.700000"))];
  const [edited, direct] = [customer("Edited USD"), customer("Direct USD")];
  const [e1, e2] = settle(edited);
  const [d1, d2] = settle(direct);
  const before = fxBalance();
  const { id } = receipts.createReceipt(b, u, terms(edited, { ...usd("3.650000"), amount: "900.00", allocations: [{ invoiceId: e1, amount: "300.00" }] }));
  credit.applyPartyCredit(b, u, "customer", { sourceKind: "payment", sourceId: id, documentId: e2, amount: "200.00" } as never);
  const firstAllocation = pluck<string>("SELECT id FROM receipt_allocations WHERE receipt_id = ? AND sales_invoice_id = ?", id, e1);
  credit.removeCreditAllocation(b, u, "customer", "payment", firstAllocation);
  // Its rate can be put right too, and what counts at the end is the last one.
  receipts.updateReceipt(b, u, id, terms(edited, { ...usd("3.700000"), amount: "900.00" }));
  assert.equal(party("customer_id", edited, ar), 367_250 + 148_000 - 333_000);
  assert.throws(() => receipts.updateReceipt(b, u, id, terms(edited, { amount: "900.00" })), /currency of a posted receipt/);
  receipts.updateReceipt(b, u, id, terms(edited, { ...usd("3.650000"), amount: "1200.00", allocations: [{ invoiceId: e1, amount: "1000.00" }, { invoiceId: e2, amount: "150.00" }] }));
  const editedFx = fxBalance() - before;

  const middle = fxBalance();
  receipts.createReceipt(b, u, terms(direct, { ...usd("3.650000"), amount: "1200.00", allocations: [{ invoiceId: d1, amount: "1000.00" }, { invoiceId: d2, amount: "150.00" }] }));
  assert.equal(editedFx, fxBalance() - middle, "the same exchange difference");
  assert.deepEqual(snapshot(edited, [e1, e2]), snapshot(direct, [d1, d2]));

  receipts.voidReceipt(b, u, id);
  assert.equal(party("customer_id", edited, ar), 367_250 + 148_000, "voiding an edited one leaves the invoices only");
  sound();
});

test("a receipt dated before its invoice keeps its exchange difference on the invoice's date", () => {
  const who = customer("Early payer");
  const later = invoice(who, "100.00", { ...usd("3.700000"), invoiceDate: "2026-11-20", dueDate: "2026-11-20" });
  const { id } = receipts.createReceipt(b, u, terms(who, { ...usd("3.600000"), amount: "100.00", allocations: [{ invoiceId: later, amount: "100.00" }] }));
  receipts.updateReceipt(b, u, id, terms(who, { ...usd("3.600000"), amount: "120.00", allocations: [{ invoiceId: later, amount: "100.00" }] }));
  const allocation = pluck<string>("SELECT id FROM receipt_allocations WHERE receipt_id = ?", id);
  assert.deepEqual(entries(allocation).map((row) => [row.source_type, row.date]), [["receipt_credit_allocation", "2026-11-20"]]);
  assert.equal(party("customer_id", who, ar), -7_200, "20 USD of credit at 3.60");
  sound();
});

test("payments mirror receipts", () => {
  const who = supplier("Mirror");
  const [one, two] = [bill(who, "800.00"), bill(who, "200.00")];
  const start = balance(bank);
  const { id } = payments.createSupplierPayment(b, u, payTerms(who, { amount: "800.00", allocations: [{ invoiceId: one, amount: "800.00" }] }));
  payments.updateSupplierPayment(b, u, id, payTerms(who, { amount: "1000.00", allocations: [{ invoiceId: one, amount: "800.00" }, { invoiceId: two, amount: "200.00" }] }));
  assert.deepEqual([balance(bank) - start, party("supplier_id", who, ap)], [-100_000, 0]);
  assert.deepEqual(entries(id).map((row) => row.source_type), ["supplier_payment"]);
  assert.equal(journalSourceHref(b, "supplier_payment_superseded", `${id}:1`), `/b/${b}/purchases/payments/${id}`);
  assert.equal(journalSourceLabel("supplier_payment_amendment"), "Payment amendment reversal");
  assert.equal(journalSourceLabel("sales_invoice_superseded"), "Sales invoice (earlier version)");
  assert.equal(journalSourceHref(b, "receipt_credit_allocation_amendment", "x:1"), null);
  sound();
});

test("the bank register lists what stands now, with the right balance", () => {
  const who = customer("Register");
  const bankAccountId = pluck<string>("SELECT id FROM bank_accounts WHERE ledger_account_id = ?", bank);
  const { id, paymentNumber } = receipts.createReceipt(b, u, terms(who, { amount: "75.00" }));
  receipts.updateReceipt(b, u, id, terms(who, { amount: "80.00", date: "2026-11-15" }));
  const rows = getBankTransactionHistory(b, u, bankAccountId);
  assert.deepEqual(rows.filter((row) => row.number === paymentNumber).map((row) => [row.date, row.money_in_minor]), [["2026-11-15", 8_000]]);
  assert.equal(rows.at(-1)!.balance_minor, balance(bank));
  assert.equal(getBankTransactionHistory(b, u, bankAccountId, { dateFrom: "2026-11-11" }).at(-1)!.balance_minor, balance(bank), "the opening balance too");
});

test("a form opened before something else changed the receipt is refused, and what it settles is logged", () => {
  const who = customer("Two people");
  const [one, two] = [invoice(who, "100.00"), invoice(who, "50.00")];
  const { id, paymentNumber } = receipts.createReceipt(b, u, terms(who, { amount: "150.00", allocations: [{ invoiceId: one, amount: "100.00" }] }));
  const opened = () => {
    const record = receipts.getReceipt(b, u, id)!;
    const { editing } = getReceiptFormData(b, u, "AED", record);
    return { ...receiptToInput(record, 2), version: editing!.version };
  };
  const stale = opened();
  credit.applyPartyCredit(b, u, "customer", { sourceKind: "payment", sourceId: id, documentId: two, amount: "50.00" } as never);
  assert.throws(() => receipts.updateReceipt(b, u, id, { ...stale, description: "Typo" }), /changed this receipt .*after you opened it/);
  assert.equal(open(two), 0, "the credit applied meanwhile stays");
  assert.equal(pluck("SELECT description FROM receipts WHERE id = ?", id), null);

  receipts.updateReceipt(b, u, id, { ...opened(), description: "Typo" });
  const [wording] = listActivityLogs(b, u, { entityType: "receipt", search: paymentNumber }).logs;
  assert.equal(wording.summary, `Updated receipt ${paymentNumber}`);
  receipts.updateReceipt(b, u, id, { ...opened(), allocations: [{ invoiceId: one, amount: "60.00" }] });
  const [logged] = listActivityLogs(b, u, { entityType: "receipt", search: paymentNumber }).logs;
  const numbers = [one, two].map((invoiceId) => pluck<string>("SELECT invoice_number FROM sales_invoices WHERE id = ?", invoiceId));
  assert.equal(logged.summary, `Updated receipt ${paymentNumber}; settles ${numbers[0]} 60.00 instead of ${numbers[0]} 100.00, ${numbers[1]} 50.00`);
  receipts.updateReceipt(b, u, id, { ...opened(), allocations: [] });
  assert.match(listActivityLogs(b, u, { entityType: "receipt", search: paymentNumber }).logs[0].summary, /; settles nothing instead of /);
  sound();
});

test("a reconciliation lists an edited receipt once, as it stands", () => {
  const account = sqlite.prepare("SELECT id, ledger_account_id AS ledger FROM bank_accounts WHERE is_cash_account = 0 AND is_active = 1 AND currency_code = 'AED'").get() as { id: string; ledger: string };
  const { id } = receipts.createReceipt(b, u, terms(customer("Statement"), { amount: "75.00", bankAccountId: account.ledger }));
  // The bank's statement begins before it.
  importBankStatement(b, u, account.id, "statement.csv", "Date,Description,Amount\n2026-01-01,FIRST,1.00", { date: "Date", description: "Description", amount: "Amount" });
  const reconciliation = startReconciliation(b, u, account.id, { statementDate: "2026-12-31", statementEndingBalance: "0" } as never);
  const waiting = () => getReconciliationSnapshot(b, u, reconciliation)!;
  const difference = waiting().differenceMinor;
  const party = pluck<string>("SELECT customer_id FROM receipts WHERE id = ?", id);
  for (const amount of ["80.00", "85.00"]) receipts.updateReceipt(b, u, id, terms(party, { amount, bankAccountId: account.ledger }));
  assert.deepEqual(waiting().outstanding.filter((row) => row.source_id.startsWith(id)).map((row) => [row.source_type, row.amount_minor]), [["receipt", 8_500]]);
  assert.equal(waiting().differenceMinor, difference, "still waiting for the bank, so the difference is the same");
});

test("a dollar account, and payments with exchange differences", () => {
  const dollars = pluck<string>("SELECT ledger_account_id FROM bank_accounts WHERE id = ?", saveBankAccount(b, u, {
    name: "Dollar account", accountCode: "", bankName: "", accountNumberMasked: "", iban: "", currencyCode: "USD", ledgerAccountId: "", isCashAccount: false, isActive: true,
  }));
  const inDollars = () => pluck<number>("SELECT COALESCE(SUM(currency_amount_minor), 0) FROM journal_lines WHERE account_id = ?", dollars);
  const who = customer("Dollars");
  const owed = invoice(who, "500.00", usd("3.700000"));
  const receipt = receipts.createReceipt(b, u, terms(who, { ...usd("3.650000"), bankAccountId: dollars, amount: "300.00", allocations: [{ invoiceId: owed, amount: "300.00" }] }));
  receipts.updateReceipt(b, u, receipt.id, terms(who, { ...usd("3.650000"), bankAccountId: dollars, amount: "500.00", date: "2026-11-12", allocations: [{ invoiceId: owed, amount: "500.00" }] }));
  assert.deepEqual([inDollars(), balance(dollars), open(owed), party("customer_id", who, ar)], [50_000, 182_500, 0, 0]);
  assert.throws(() => receipts.updateReceipt(b, u, receipt.id, terms(who, { ...usd("3.650000"), bankAccountId: dollars, amount: "500.00", currencyCode: "AED" })), /currency of a posted receipt/);

  const [edited, direct] = [supplier("Edited USD"), supplier("Direct USD")];
  const settle = (whom: string) => [bill(whom, "1000.00", usd("3.700000")), bill(whom, "400.00", usd("3.600000"))];
  const pay = (bills: string[]) => ({ ...usd("3.650000"), bankAccountId: dollars, amount: "1400.00", allocations: [{ invoiceId: bills[0], amount: "1000.00" }, { invoiceId: bills[1], amount: "400.00" }] });
  const [editedBills, directBills] = [settle(edited), settle(direct)];
  const start = fxBalance();
  const { id } = payments.createSupplierPayment(b, u, payTerms(edited, { ...usd("3.650000"), bankAccountId: dollars, amount: "900.00", allocations: [{ invoiceId: editedBills[0], amount: "200.00" }] }));
  credit.applyPartyCredit(b, u, "supplier", { sourceKind: "payment", sourceId: id, documentId: editedBills[1], amount: "300.00" } as never);
  payments.updateSupplierPayment(b, u, id, payTerms(edited, pay(editedBills)));
  const editedFx = fxBalance() - start;
  payments.createSupplierPayment(b, u, payTerms(direct, pay(directBills)));
  assert.equal(fxBalance() - start, 2 * editedFx, "the same exchange difference as one recorded right the first time");
  assert.equal(editedFx, -5_000 + 2_000, "1000 at 3.70 and 400 at 3.60, paid at 3.65");
  assert.deepEqual([party("supplier_id", edited, ap), party("supplier_id", direct, ap), inDollars()], [0, 0, 50_000 - 280_000]);
  sound();
});

approvalTest("a posted one needs the right to post, and an approver where the rule says so", () => {
  const who = customer("Rights");
  const { id } = receipts.createReceipt(b, u, terms(who, { amount: "100.00" }));
  const member = (sales: string[]) => {
    const userId = `edit-${randomUUID().slice(0, 8)}`;
    getSystemDb().insert(users).values({ id: userId, name: userId, email: `${userId}@example.test`, emailVerified: true, createdAt: new Date(), updatedAt: new Date() }).run();
    getSystemDb().insert(memberships).values({ id: randomUUID(), businessId: b, userId, role: "standard", modulesJson: JSON.stringify({ sales }), createdAt: new Date().toISOString() }).run();
    return userId;
  };
  const editor = member(["view", "create", "edit"]);
  const poster = member(["view", "create", "edit", "post"]);
  assert.throws(() => receipts.updateReceipt(b, editor, id, terms(who, { amount: "100.00", description: "x" })), /PERMISSION|permission|access/i);
  receipts.updateReceipt(b, poster, id, terms(who, { amount: "110.00" }));
  saveApprovalRules(b, u, [{ entityType: "receipt", isEnabled: true, thresholdMinor: 10_500, requireCheckerSeparation: true }]);
  assert.throws(() => receipts.updateReceipt(b, poster, id, terms(who, { amount: "90.00" })), /needs approval/, "110 was above the limit, whatever it becomes");
  receipts.updateReceipt(b, poster, id, terms(who, { amount: "110.00", description: "Wording needs no approval" }));
  receipts.updateReceipt(b, u, id, terms(who, { amount: "90.00" }));
  receipts.updateReceipt(b, poster, id, terms(who, { amount: "95.00" }));
  assert.throws(() => receipts.updateReceipt(b, poster, id, terms(who, { amount: "105.01" })), /needs approval/);
  assert.equal(pluck("SELECT amount_minor FROM receipts WHERE id = ?", id), 9_500);
  saveApprovalRules(b, u, [{ entityType: "receipt", isEnabled: false, thresholdMinor: 0, requireCheckerSeparation: true }]);
  sound();
});

test("custom fields: saved with a new one, changed by an edit, printed, and gone with a deleted draft", () => {
  const field = createCustomFieldDefinition(b, u, { entityType: "receipt", name: "Collected by", fieldType: "text", selectOptions: [], isRequired: false, showInList: true, showOnPdf: true } as never);
  const fieldId = idOf(field);
  const who = customer("Fields");
  const { id } = receipts.createReceipt(b, u, terms(who, { amount: "20.00", customFields: { [fieldId]: "Omar" } }));
  const value = () => pluck<string | undefined>("SELECT value FROM custom_field_values WHERE entity_id = ? AND definition_id = ?", id, fieldId);
  assert.equal(value(), "Omar");
  receipts.updateReceipt(b, u, id, terms(who, { amount: "20.00" }));
  assert.equal(value(), "Omar", "an edit that does not name them leaves them");
  receipts.updateReceipt(b, u, id, terms(who, { amount: "20.00", customFields: { [fieldId]: "Sara" } }));
  assert.equal(value(), "Sara");
  assert.deepEqual(entries(id).map((row) => row.source_type), ["receipt"]);
  const { data } = getDocumentViewData(b, u, "Demo", "AED", "sales-receipt", id);
  assert.deepEqual(data.customFields, [{ name: "Collected by", value: "Sara" }]);
  const page = listDocuments("receipts", b, u, { q: "Fields" });
  assert.deepEqual([page.customFields.map((column) => column.name), page.rows.find((row) => row.id === id)?.customValues], [["Collected by"], { [fieldId]: "Sara" }]);
});

test("drafts, rights and other businesses", () => {
  const who = customer("Draft");
  const target = invoice(who, "100.00");
  const { id, paymentNumber } = receipts.createReceipt(b, u, terms(who, { amount: "100.00", allocations: [{ invoiceId: target, amount: "100.00" }] }));
  toDraft(id);
  receipts.updateReceipt(b, u, id, terms(who, { amount: "80.00", allocations: [{ invoiceId: target, amount: "80.00" }] }));
  assert.deepEqual([open(target), entries(id).length, pluck("SELECT document_status FROM receipts WHERE id = ?", id)], [10_000, 0, "draft"]);
  sqlite.prepare("UPDATE receipts SET document_status = 'pending_approval' WHERE id = ?").run(id);
  assert.throws(() => receipts.updateReceipt(b, u, id, terms(who, { amount: "70.00" })), /waiting for approval/);

  const viewer = `edit-${randomUUID().slice(0, 8)}`;
  getSystemDb().insert(users).values({ id: viewer, name: viewer, email: `${viewer}@example.test`, emailVerified: true, createdAt: new Date(), updatedAt: new Date() }).run();
  assert.throws(() => receipts.updateReceipt(b, viewer, id, terms(who, { amount: "70.00" })));
  getSystemDb().insert(memberships).values({ id: randomUUID(), businessId: b, userId: viewer, role: "standard", modulesJson: JSON.stringify(["purchases"]), createdAt: new Date().toISOString() }).run();
  assert.throws(() => receipts.updateReceipt(b, viewer, id, terms(who, { amount: "70.00" })), /PERMISSION|permission|access/i);
  assert.throws(() => receipts.updateReceipt(b, u, randomUUID(), terms(who, { amount: "1.00" })), /Receipt not found/);
  assert.ok(paymentNumber);
});

// Last: some of its rows stand on their own, which the checks above would report.
test("refunds, cheques, reconciliations and lock dates", () => {
  const who = customer("Fixed");
  const target = invoice(who, "100.00");
  const refunded = receipts.createReceipt(b, u, terms(who, { amount: "90.00" }));
  credit.createCustomerRefund(b, u, { sourceKind: "payment", sourceId: refunded.id, amount: "40.00", date: DAY, bankAccountId: bank } as never);
  // What fits beside the 40 that was paid back can change; what doesn't names the refund, with a link.
  receipts.updateReceipt(b, u, refunded.id, terms(who, { amount: "95.00", date: "2026-11-05" }));
  receipts.updateReceipt(b, u, refunded.id, terms(who, { amount: "90.00", reference: "ok", allocations: [{ invoiceId: target, amount: "50.00" }] }));
  assert.equal(open(target), 5_000);
  receipts.updateReceipt(b, u, refunded.id, terms(who, { amount: "40.00" }));
  receipts.updateReceipt(b, u, refunded.id, terms(who, { amount: "90.00" }));
  const refused: [Partial<Terms>, string][] = [
    [{ allocations: [{ invoiceId: target, amount: "50.01" }] }, "only AED 50\\.00 is left for invoices"],
    [{ amount: "39.99" }, "the amount can't be lower than that"],
    [{ date: "2026-11-11" }, "the receipt can't be dated after PAY-\\d+, 10 Nov 2026"],
    [{ customerId: customer("Somebody else") } as Partial<Terms>, "the customer stays"],
  ];
  for (const [change, why] of refused) {
    assert.throws(() => receipts.updateReceipt(b, u, refunded.id, terms(who, { amount: "90.00", ...change })), (error: Error & { links?: { number: string; path: string }[] }) =>
      new RegExp(`^AED 40\\.00 of REC-\\d+ was paid back with PAY-\\d+, so ${why}\\.$`).test(error.message) && /^sales\/refunds\//.test(error.links![0].path), why);
  }
  assert.throws(() => credit.applyPartyCredit(b, u, "customer", { sourceKind: "payment", sourceId: refunded.id, documentId: target, amount: "50.01" }), /50\.00|credit/i);
  assert.equal(open(target), 10_000);
  const vendor = supplier("Fixed");
  const owed = bill(vendor, "100.00");
  const paid = payments.createSupplierPayment(b, u, payTerms(vendor, { amount: "90.00" }));
  credit.createSupplierRefund(b, u, { sourceKind: "payment", sourceId: paid.id, amount: "40.00", date: DAY, bankAccountId: bank } as never);
  for (const amount of ["90.00", "50.01"]) {
    assert.throws(() => payments.updateSupplierPayment(b, u, paid.id, payTerms(vendor, { amount: "90.00", allocations: [{ invoiceId: owed, amount }] })), /was paid back with REC-\d+, so only AED 50\.00 is left for invoices/, amount);
  }
  assert.equal(bills.getPurchaseInvoice(b, u, owed)!.balanceMinor, 10_000);

  const cheque = receipts.createReceipt(b, u, terms(who, { amount: "60.00" }));
  insertRow("post_dated_cheques", { pdc_number: "PDC-77", status: "cleared", receipt_id: cheque.id, direction: "receivable" });
  assert.throws(() => receipts.updateReceipt(b, u, cheque.id, terms(who, { amount: "61.00" })), /^LinkedError: This receipt was made when the money of cheque PDC-77 arrived, which fixes its customer, date, account and amount\. Delete it, then record the cheque again\.$/);
  const byCheque = payments.createSupplierPayment(b, u, payTerms(vendor, { amount: "20.00" }));
  insertRow("post_dated_cheques", { pdc_number: "PDC-78", status: "cleared", supplier_payment_id: byCheque.id, direction: "payable" });
  assert.throws(() => payments.updateSupplierPayment(b, u, byCheque.id, payTerms(vendor, { amount: "21.00" })), /made when the bank paid cheque PDC-78, .*Delete it, then record the cheque again/);
  receipts.updateReceipt(b, u, cheque.id, terms(who, { amount: "60.00", allocations: [{ invoiceId: target, amount: "60.00" }] }));
  assert.equal(open(target), 4_000, "what it settles can still change");

  const banked = receipts.createReceipt(b, u, terms(who, { amount: "33.00" }));
  const match = () => {
    const lineId = insertRow("bank_statement_lines", { fingerprint: randomUUID(), match_status: "matched", matched_source_type: "receipt", matched_source_id: banked.id, amount_minor: 3_300 });
    insertRow("bank_statement_match_items", { statement_line_id: lineId, source_type: "receipt", source_id: banked.id });
    return lineId;
  };
  const statusOf = (lineId: string) => pluck<string>("SELECT match_status FROM bank_statement_lines WHERE id = ?", lineId);
  const first = match();
  receipts.updateReceipt(b, u, banked.id, terms(who, { amount: "33.00", date: "2026-11-09" }));
  assert.equal(statusOf(first), "matched", "an earlier date keeps the match");
  receipts.updateReceipt(b, u, banked.id, terms(who, { amount: "33.00" }));
  assert.equal(statusOf(first), "matched", "so does the statement line's own date");
  receipts.updateReceipt(b, u, banked.id, terms(who, { amount: "33.00", date: "2026-11-11" }));
  assert.equal(statusOf(first), "unmatched", "a date after the statement line lets it go");
  insertRow("bank_statement_match_items", { statement_line_id: first, source_type: "receipt", source_id: banked.id });
  sqlite.prepare("UPDATE bank_statement_lines SET match_status = 'matched', matched_source_type = 'receipt', matched_source_id = ? WHERE id = ?").run(banked.id, first);
  receipts.updateReceipt(b, u, banked.id, terms(who, { amount: "34.00", date: "2026-11-11" }));
  assert.equal(statusOf(first), "unmatched", "a new amount lets the statement line go");
  const reconciliation = insertRow("bank_reconciliations", { status: "completed" });
  insertRow("bank_reconciliation_items", { reconciliation_id: reconciliation, statement_line_id: match() });
  for (const change of [{ amount: "35.00" }, { amount: "34.00", date: DAY }, { amount: "34.00", bankAccountId: otherBank }]) {
    assert.throws(() => receipts.updateReceipt(b, u, banked.id, terms(who, { date: "2026-11-11", ...change })), /can't be changed\. It is in the reconciliation of .* Undo that first/);
  }
  receipts.updateReceipt(b, u, banked.id, terms(who, { amount: "34.00", date: "2026-11-11", allocations: [{ invoiceId: target, amount: "34.00" }] }));
  assert.equal(open(target), 600);

  const old = receipts.createReceipt(b, u, terms(who, { amount: "10.00", date: "2026-01-05" }));
  setFinancialLockDate(b, u, "2026-01-31");
  assert.throws(() => receipts.updateReceipt(b, u, old.id, terms(who, { amount: "11.00" })), /Books are closed/);
  assert.throws(() => receipts.updateReceipt(b, u, cheque.id, terms(who, { amount: "60.00", date: "2026-01-10" })), /Books are closed/);
  assert.equal(pluck("SELECT amount_minor FROM receipts WHERE id = ?", old.id), 1_000);
  // Its words change all the same, and not a row of the ledger is written.
  const ledger = () => JSON.stringify([sqlite.prepare("SELECT * FROM journal_entries ORDER BY id").all(), sqlite.prepare("SELECT * FROM journal_lines ORDER BY id").all()]);
  const before = ledger();
  receipts.updateReceipt(b, u, old.id, terms(who, { amount: "10.00", date: "2026-01-05", reference: "TRF-1", description: "January" }));
  assert.equal(pluck("SELECT reference || '/' || description FROM receipts WHERE id = ?", old.id), "TRF-1/January");
  assert.equal(ledger(), before);
  assert.throws(() => receipts.updateReceipt(b, u, old.id, terms(who, { amount: "10.00", date: "2026-01-05", allocations: [{ invoiceId: target, amount: "1.00" }] })), /Books are closed up to 31 Jan 2026\. Only the reference and description can be changed\./);
  toDraft(old.id);
  receipts.updateReceipt(b, u, old.id, terms(who, { amount: "10.00" }));
  assert.equal(pluck("SELECT date FROM receipts WHERE id = ?", old.id), DAY, "a draft can leave a closed period");
});
