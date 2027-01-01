import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";

// What an independent check of the history found (2026-12-30): a save without
// a change hid the next one, an edit opened the way round a completed
// reconciliation, deleting an old void left its entries behind, and credit put
// on or taken off was in no history.

Object.assign(process.env, { ERP_DATA_DIR: mkdtempSync(path.join(tmpdir(), "modern-erp-history-review-")), BETTER_AUTH_SECRET: "history-review-secret-0123456789", NODE_ENV: "test" });

const { seedDemoData } = await import("../../src/core/db/seed");
const { createBusiness } = await import("../../src/core/businesses/business-service");
const { getBusinessDb, closeAllBusinessConnections } = await import("../../src/core/db/business");
const { createAndAddBusinessUser } = await import("../../src/core/permissions/membership-service");
const { addDaysIso } = await import("../../src/core/dates");
const { getBusinessTodayIso } = await import("../../src/core/format");
const { createCustomer } = await import("../../src/modules/customers/customer-service");
const { createProject } = await import("../../src/modules/projects/project-service");
const invoices = await import("../../src/modules/sales-invoices/invoice-service");
const { saveCreditNote } = await import("../../src/modules/sales-credit-notes/credit-note-service");
const receipts = await import("../../src/modules/receipts/receipt-service");
const credit = await import("../../src/modules/settlement/party-credit-service");
const refunds = await import("../../src/modules/settlement/refund-service");
const { saveBankAccount } = await import("../../src/modules/banking/bank-account-service");
const { saveBankTransaction } = await import("../../src/modules/banking/bank-transaction-service");
const { importBankStatement } = await import("../../src/modules/banking/statement-service");
const { confirmStatementMatch } = await import("../../src/modules/banking/matching-service");
const reconciliations = await import("../../src/modules/banking/reconciliation-service");
const L = await import("../../src/modules/accounting/services/financial-lock-service");
const { reverseTransaction } = await import("../../src/modules/accounting/services/posting-service");
const { getDocumentHistory } = await import("../../src/modules/history/history-view");
const { deletePostedDocument } = await import("../../src/modules/history/delete-posted-service");
const { getReceivablesAging } = await import("../../src/modules/reports/aging-service");
const V = await import("../../src/modules/tax/vat-period-service");

const u = (await seedDemoData()).admin.id;
test.after(closeAllBusinessConnections);
const later = () => new Promise((resolve) => setTimeout(resolve, 5));

let made = 0;
async function books() {
  const b = createBusiness({ name: `Review ${++made} LLC`, country: "United Arab Emirates", currency: "AED", financialYearStartMonth: 1 }, u).id;
  const { sqlite } = getBusinessDb(b, u);
  sqlite.prepare("UPDATE business_tax_settings SET vat_registered = 1, default_supply_emirate = 'dubai'").run();
  const pluck = <T>(sql: string, ...params: unknown[]) => sqlite.prepare(sql).pluck().get(...params) as T;
  const party = (name: string) => createCustomer(b, u, { name, countryCode: "AE" } as never) as unknown as string;
  const customerId = party("Palm Trading");
  const bank = saveBankAccount(b, u, { name: "Main Bank", currencyCode: "AED", isActive: true } as never) as unknown as string;
  const ledger = pluck<string>("SELECT ledger_account_id FROM bank_accounts WHERE id = ?", bank);
  const { userId: bob } = await createAndAddBusinessUser(b, u, { name: "Bob", email: `bob${made}@review.test`, password: "password123", role: "administrator" } as never);
  const sell = (price: string, id?: string, user = u, extra: object = {}) => {
    const date = "2026-03-10";
    const input = { customerId, invoiceDate: date, taxDate: date, dueDate: addDaysIso(date, 30), lines: [{ description: "Work", quantity: "1", unitPrice: price, taxCodeId: "tax-uae-vat-5", projectId: "", salesAccountId: "acct-sales-4000" }], ...extra } as never;
    return id ? (invoices.updateInvoice(b, user, id, input, "post"), id) : invoices.createInvoice(b, user, input, "post") as unknown as string;
  };
  const receiptInput = (amount: string, date: string, extra: object = {}) => ({ customerId, date, bankAccountId: ledger, currencyCode: "AED", amount, reference: "", description: "", allocations: [], ...extra }) as never;
  const receive = (amount: string, date: string, extra: object = {}) => receipts.createReceipt(b, u, receiptInput(amount, date, extra)).id;
  const money = (date: string, amount: string, type: "money_in" | "money_out", accountId: string, id?: string) =>
    saveBankTransaction(b, u, { bankAccountId: bank, date, type, description: "x", lines: [{ accountId, taxCodeId: "tax-no-vat", projectId: "", description: "x", amount }] } as never, "post", id) as unknown as string;
  /** The first statement line, matched, and a reconciliation to the end of March, completed. */
  const reconcile = async (kind: "receipt" | "bank_transaction", id: string, balance: string) => {
    importBankStatement(b, u, bank, "s.csv", "Date,Description,Amount\n2026-03-05,SALE,100.00", { date: "Date", description: "Description", amount: "Amount" } as never);
    confirmStatementMatch(b, u, pluck("SELECT id FROM bank_statement_lines"), kind, id);
    const run = reconciliations.startReconciliation(b, u, bank, { statementDate: "2026-03-31", statementEndingBalance: balance }) as string;
    reconciliations.completeReconciliation(b, u, bank, run);
    await later();
    return () => { const seen = reconciliations.getReconciliationSnapshot(b, u, run)!; return [seen.bookBalanceMinor, seen.outstandingNetMinor, seen.outstanding.length]; };
  };
  return { b, sqlite, pluck, party, customerId, bank, ledger, bob, sell, receiptInput, receive, money, reconcile };
}

test("a save that changes nothing is no step, and the next change is told of whoever made it", async () => {
  const { b, sqlite, bob, sell } = await books();
  const id = sell("100.00");
  sell("100.00", id);
  assert.deepEqual([getDocumentHistory(b, u, "sales_invoice", id).length, invoices.getInvoice(b, u, id)!.edits], [0, 0]);
  await later();
  sell("900.00", id, bob);
  sell("900.00", id);
  const steps = getDocumentHistory(b, u, "sales_invoice", id);
  assert.deepEqual([steps.length, steps[0].userName, steps[0].changes[0].from.replace(/\s/g, " ")], [1, "Bob", "AED 105.00"]);
  assert.equal(invoices.getInvoice(b, u, id)!.edits, 1);
  assert.ok(steps[0].at > (sqlite.prepare("SELECT MIN(created_at) FROM document_history").pluck().get() as string), "at the time of the change, not of the empty save");
});

test("a completed reconciliation keeps its figures also when an empty save came before it", async () => {
  const { b, receive, receiptInput, reconcile } = await books();
  const matched = receive("100.00", "2026-03-05"), waiting = receive("50.00", "2026-03-06");
  receipts.updateReceipt(b, u, waiting, receiptInput("50.00", "2026-03-06"));
  await later();
  const seen = await reconcile("receipt", matched, "100.00");
  const was = seen();
  assert.deepEqual(was, [15_000, 5_000, 1]);
  receipts.updateReceipt(b, u, waiting, receiptInput("10.00", "2026-03-06"));
  assert.deepEqual(seen(), was);
  deletePostedDocument(b, u, "receipt", waiting);
  assert.deepEqual(seen(), was);
});

test("what a completed reconciliation counts as paid stays held after a harmless edit", async () => {
  const { b, money, reconcile } = await books();
  money("2026-03-01", "1000.00", "money_in", "acct-sales-4000");
  const old = money("2026-03-02", "300.00", "money_out", "acct-operating-expenses-6000");
  const seen = await reconcile("bank_transaction", money("2026-03-05", "100.00", "money_in", "acct-sales-4000"), "800.00");
  assert.throws(() => deletePostedDocument(b, u, "bank_transaction", old), /counts this as paid/);
  money("2026-03-02", "300.00", "money_out", "acct-purchases-6100", old);
  await later();
  assert.throws(() => deletePostedDocument(b, u, "bank_transaction", old), /counts this as paid/);
  assert.throws(() => money("2026-03-02", "30.00", "money_out", "acct-purchases-6100", old), /counts this as paid/);
  assert.equal(seen()[0], 80_000);
  // Booked after it was completed, one with an early date was not counted and stays free.
  deletePostedDocument(b, u, "bank_transaction", money("2026-03-03", "7.00", "money_out", "acct-purchases-6100"));
});

test("a receipt voided the old way stays with its pair of entries", async () => {
  const { b, sqlite, pluck, receive } = await books();
  const id = receive("105.00", "2026-03-20");
  sqlite.transaction(() => {
    reverseTransaction(sqlite, { originalSourceType: "receipt", originalSourceId: id, reversalSourceType: "receipt_void", reversalSourceId: id, date: "2026-05-10", description: "Void" });
    sqlite.prepare("UPDATE receipts SET document_status = 'void', voided_at = '2026-05-10' WHERE id = ?").run(id);
  })();
  assert.throws(() => deletePostedDocument(b, u, "receipt", id), /was taken out of the books on a later day than its own/);
  for (const day of ["2026-03-31", "2026-04-30", "2026-05-31"]) assert.equal(getReceivablesAging(b, u, day).tieOut.differenceMinor, 0);
  assert.deepEqual([pluck("SELECT COUNT(*) FROM receipts"), pluck("SELECT COUNT(*) FROM journal_entries WHERE source_id = ?", id), pluck("SELECT COUNT(*) FROM document_history")], [1, 2, 0]);
});

test("credit put on an invoice and taken off again is in the history of the receipt, with who did it", async () => {
  const { b, pluck, bob, sell, receive, receiptInput } = await books();
  const invoice = sell("100.00"), id = receive("80.00", "2026-03-20");
  receipts.updateReceipt(b, u, id, receiptInput("80.00", "2026-03-20", { description: "Advance" }));
  credit.applyPartyCredit(b, bob, "customer", { sourceKind: "payment", sourceId: id, documentId: invoice, amount: "50.00" } as never);
  credit.removeCreditAllocation(b, u, "customer", "payment", pluck("SELECT id FROM receipt_allocations WHERE receipt_id = ?", id));
  const number = pluck<string>("SELECT invoice_number FROM sales_invoices WHERE id = ?", invoice);
  assert.deepEqual(getDocumentHistory(b, u, "receipt", id).map((step) => [step.userName, step.changes.map((change) => change.what)]),
    [["Demo Administrator", [`On ${number}`]], ["Bob", [`On ${number}`]], ["Demo Administrator", ["Description"]]]);
});

test("a credit note that follows its invoice to another project has it in its history", async () => {
  const { b, customerId, sell } = await books();
  const project = (name: string) => createProject(b, u, { name, code: name.slice(0, 3).toUpperCase(), customerId, status: "active" } as never) as unknown as string;
  const [from, to] = [project("Tower"), project("Villa")].map((made) => (typeof made === "string" ? made : (made as { id: string }).id));
  const id = sell("100.00", undefined, u, { projectId: from });
  const note = saveCreditNote(b, u, { customerId, sourceInvoiceId: id, projectId: from, date: "2026-03-12", taxDate: "2026-03-12", einvoiceReasonCode: "DL8.61.1.D", currencyCode: "AED", exchangeRateToBase: "1", amountsIncludeTax: false,
    lines: [{ description: "Work", quantity: "1", unitPrice: "20.00", salesAccountId: "acct-sales-4000", taxCodeId: "tax-uae-vat-5" }] } as never, "post") as unknown as string;
  sell("100.00", id, u, { projectId: to });
  const [step] = getDocumentHistory(b, u, "sales_credit_note", note);
  assert.match(step.reason!, /^It follows INV-\S+ to another project$/);
  assert.ok(step.changes.some((change) => change.what === "Project" && /Tower/.test(change.from) && /Villa/.test(change.to)), JSON.stringify(step.changes));
});

test("forms go by an opening too, and closing ahead holds no deletion of an open month", async () => {
  const { b, customerId, ledger, receive } = await books();
  L.setFinancialLockDate(b, u, "2026-04-30");
  assert.equal(L.getClosedUpTo(b, u), "2026-04-30");
  L.openBooks(b, u, { from: "2026-03-01", reason: "Payslip forgotten", onlyMe: false, days: 0 });
  assert.deepEqual([L.getClosedUpTo(b, u), L.getFinancialLockDate(b, u)], ["2026-02-28", "2026-04-30"]);
  L.setFinancialLockDate(b, u, null);
  const ahead = addDaysIso(getBusinessTodayIso(), 40);
  const advance = receive("50.00", ahead);
  const refund = refunds.createRefund(b, u, "customer", { partyId: customerId, date: ahead, bankAccountId: ledger, lines: [{ sourceKind: "payment", sourceId: advance, amount: "20.00" }] } as never).id;
  L.setFinancialLockDate(b, u, addDaysIso(getBusinessTodayIso(), 10));
  deletePostedDocument(b, u, "customer_refund", refund);
  deletePostedDocument(b, u, "receipt", advance);
});

test("an invoice whose VAT return was due is cancelled by a credit note; before that day it can be voided", async () => {
  const { b, sqlite, sell } = await books();
  const [first, second] = [sell("100.00"), sell("50.00")];
  const today = getBusinessTodayIso();
  V.createVatPeriod(b, u, { periodReference: "Q1 2026", startDate: "2026-01-01", endDate: "2026-03-31", filingDueDate: "2026-04-28" });
  assert.throws(() => invoices.voidInvoice(b, u, first), /The VAT return Q1 2026 was due on .+ and is probably filed\. Cancel .+ on its own page: it gets a credit note/);
  sqlite.prepare("UPDATE vat_periods SET filing_due_date = ?").run(today);
  invoices.voidInvoice(b, u, first);
  assert.equal(sqlite.prepare("SELECT COUNT(*) FROM tax_entries WHERE source_id = ?").pluck().get(first), 0);
  assert.ok(second);
});
