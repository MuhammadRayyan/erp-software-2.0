import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";

// A posted document has one entry, however often it is changed; what it was
// before stands in a history nobody can change. Money recorded wrongly can go
// for good. Closed months open with a reason, for a while, and close again.

Object.assign(process.env, { ERP_DATA_DIR: mkdtempSync(path.join(tmpdir(), "modern-erp-history-")), BETTER_AUTH_SECRET: "history-test-secret-0123456789", NODE_ENV: "test" });

const { seedDemoData } = await import("../../src/core/db/seed");
const { createBusiness } = await import("../../src/core/businesses/business-service");
const { migrateDocumentHistory } = await import("../../src/core/db/business-migrations");
const { getBusinessDb, closeAllBusinessConnections } = await import("../../src/core/db/business");
const { createAndAddBusinessUser } = await import("../../src/core/permissions/membership-service");
const { addDaysIso } = await import("../../src/core/dates");
const { reconcileBusinessDatabase } = await import("../../src/core/db/reconciliation");
const { createCustomer } = await import("../../src/modules/customers/customer-service");
const invoices = await import("../../src/modules/sales-invoices/invoice-service");
const receipts = await import("../../src/modules/receipts/receipt-service");
const { createRefund, voidRefund } = await import("../../src/modules/settlement/refund-service");
const { saveBankAccount } = await import("../../src/modules/banking/bank-account-service");
const journals = await import("../../src/modules/accounting/services/manual-journal-service");
const L = await import("../../src/modules/accounting/services/financial-lock-service");
const { reverseTransaction } = await import("../../src/modules/accounting/services/posting-service");
const { getDocumentHistory } = await import("../../src/modules/history/history-view");
const { deletePostedDocument } = await import("../../src/modules/history/delete-posted-service");
const { getReceivablesAging } = await import("../../src/modules/reports/aging-service");
const { listActivityLogs } = await import("../../src/modules/activity-log/activity-log-service");
const { activityEntityHref } = await import("../../src/modules/activity-log/activity-entities");
const V = await import("../../src/modules/tax/vat-period-service");
const { getVatWorkingPaper } = await import("../../src/modules/tax/vat-report-service");

const u = (await seedDemoData()).admin.id;
test.after(closeAllBusinessConnections);

let made = 0;
function books() {
  const b = createBusiness({ name: `History ${++made} LLC`, country: "United Arab Emirates", currency: "AED", financialYearStartMonth: 1 }, u).id;
  const { sqlite } = getBusinessDb(b, u);
  sqlite.prepare("UPDATE business_tax_settings SET vat_registered = 1, default_supply_emirate = 'dubai'").run();
  const pluck = <T>(sql: string, ...params: unknown[]) => sqlite.prepare(sql).pluck().get(...params) as T;
  const customerId = createCustomer(b, u, { name: "Palm Trading", countryCode: "AE" } as never) as unknown as string;
  const bank = saveBankAccount(b, u, { name: "Main Bank", currencyCode: "AED", isActive: true } as never) as unknown as string;
  const ledger = pluck<string>("SELECT ledger_account_id FROM bank_accounts WHERE id = ?", bank);
  const line = (description: string, price: string, extra: object = {}) => ({ description, quantity: "1", unitPrice: price, taxCodeId: "tax-uae-vat-5", projectId: "", salesAccountId: "acct-sales-4000", ...extra });
  const sell = (lines: object[], id?: string, date = "2026-03-10", extra: object = {}) => {
    const input = { customerId, invoiceDate: date, taxDate: date, dueDate: addDaysIso(date, 30), lines, ...extra } as never;
    return id ? (invoices.updateInvoice(b, u, id, input, "post"), id) : invoices.createInvoice(b, u, input, "post") as unknown as string;
  };
  const receive = (invoiceId: string, amount: string, date = "2026-03-20") =>
    receipts.createReceipt(b, u, { customerId, date, bankAccountId: ledger, currencyCode: "AED", amount, allocations: [{ invoiceId, amount }] } as never).id;
  const balance = (account: string) => pluck<number>("SELECT COALESCE(SUM(debit_minor - credit_minor), 0) FROM journal_lines WHERE account_id = ?", account);
  const open = (id: string) => getReceivablesAging(b, u, "2026-12-31").rows.find((row) => row.document_id === id)?.base_carrying_minor ?? 0;
  const sound = () => {
    assert.ok(Object.values(reconcileBusinessDatabase(sqlite)).every((count) => count === 0), JSON.stringify(reconcileBusinessDatabase(sqlite)));
    assert.equal(pluck("SELECT COUNT(*) FROM journal_entries e WHERE NOT EXISTS (SELECT 1 FROM journal_lines l WHERE l.journal_entry_id = e.id)"), 0, "no entry is left empty");
    assert.deepEqual(sqlite.pragma("foreign_key_check"), []);
  };
  return { b, sqlite, pluck, customerId, ledger, line, sell, receive, balance, open, sound };
}

test("ten edits leave one entry under its number, and ten versions", () => {
  const { b, sqlite, pluck, line, sell, balance, sound } = books();
  const id = sell([line("Work", "100.00"), line("Travel", "50.00")]);
  const [entries, number] = [pluck<number>("SELECT COUNT(*) FROM journal_entries"), pluck<string>("SELECT entry_number FROM journal_entries WHERE source_id = ?", id)];
  for (let n = 1; n <= 10; n += 1) sell([line("Work", `${100 + n}.00`), line("Travel", "50.00")], id);
  assert.deepEqual([pluck("SELECT COUNT(*) FROM journal_entries"), pluck("SELECT entry_number FROM journal_entries WHERE source_id = ?", id)], [entries, number]);
  assert.equal(pluck("SELECT COUNT(*) FROM tax_entries"), 2);
  assert.equal(balance("acct-sales-4000"), -16_000);
  const history = getDocumentHistory(b, u, "sales_invoice", id);
  assert.equal(history.length, 10);
  assert.deepEqual(history[0].changes.map(({ what, from, to }) => [what, from.replace(/\u00a0/g, " "), to.replace(/\u00a0/g, " ")]).filter(([what]) => what.startsWith("Line")), [["Line 1 (Work): Price", "AED 109.00", "AED 110.00"]]);
  // Saved again as it is: nothing to keep twice.
  sell([line("Work", "110.00"), line("Travel", "50.00")], id);
  sell([line("Work", "110.00"), line("Travel", "50.00")], id);
  assert.ok(getDocumentHistory(b, u, "sales_invoice", id).length <= 11);
  assert.equal(invoices.getInvoice(b, u, id)!.edits <= 11, true);
  assert.throws(() => sqlite.prepare("DELETE FROM document_history").run(), /cannot be deleted/);
  assert.throws(() => sqlite.prepare("UPDATE document_history SET user_name = 'x'").run(), /cannot be changed/);
  sound();
});

test("the history says what the log did not: a tax code of the same rate, a line taken out, words alone", () => {
  const { b, line, sell } = books();
  const id = sell([line("Visit", "800.00"), line("Parts", "20.00")]);
  sell([line("Visit", "800.00", { taxCodeId: "tax-uae-vat-5-sales" }), line("Parts", "20.00")], id);
  sell([line("Visit", "800.00", { taxCodeId: "tax-uae-vat-5-sales" })], id);
  sell([line("Visit", "800.00", { taxCodeId: "tax-uae-vat-5-sales" })], id, "2026-03-10", { notes: "Thank you" });
  const [words, removed, code] = getDocumentHistory(b, u, "sales_invoice", id);
  assert.deepEqual(code.changes, [{ what: "Line 1 (Visit): Tax code", from: "UAE VAT 5%", to: "UAE VAT 5% Sales" }]);
  assert.ok(removed.changes.some((change) => change.what === "Line 2 removed" && change.from.startsWith("Parts")));
  assert.deepEqual(words.changes, [{ what: "Notes", from: "none", to: "Thank you" }]);
  assert.match(code.userName, /\w/);
});

test("no copy, no change: when the history can't be written, nothing is saved", () => {
  const { sqlite, pluck, line, sell, balance, sound } = books();
  const id = sell([line("Work", "100.00")]);
  sqlite.exec("CREATE TRIGGER full_disk BEFORE INSERT ON document_history BEGIN SELECT RAISE(ABORT, 'disk full'); END");
  assert.throws(() => sell([line("Work", "900.00")], id), /disk full/);
  sqlite.exec("DROP TRIGGER full_disk");
  assert.deepEqual([pluck("SELECT total_minor FROM sales_invoices WHERE id = ?", id), balance("acct-sales-4000")], [10_500, -10_000]);
  sound();
});

test("a posted receipt is deleted for good: the invoice opens, the log says it once, the history keeps it", () => {
  const { b, sqlite, pluck, ledger, line, sell, receive, balance, open, sound } = books();
  const invoice = sell([line("Work", "100.00")]);
  const id = receive(invoice, "105.00");
  assert.equal(open(invoice), 0);
  deletePostedDocument(b, u, "receipt", id);
  assert.deepEqual([open(invoice), balance(ledger), pluck("SELECT COUNT(*) FROM receipts"), pluck("SELECT COUNT(*) FROM journal_entries WHERE source_id = ?", id)], [10_500, 0, 0, 0]);
  assert.deepEqual(sqlite.prepare("SELECT action FROM activity_logs WHERE entity_id = ? AND action IN ('voided', 'deleted')").pluck().all(id), ["deleted"]);
  const [step, ...rest] = getDocumentHistory(b, u, "receipt", id);
  assert.deepEqual([step.action, rest.length, step.before.header!.amount_minor, step.before.entries[0].lines.length], ["deleted", 0, 10_500, 2]);
  assert.throws(() => deletePostedDocument(b, u, "receipt", id), /not found/);
  const logged = listActivityLogs(b, u, { entityType: "receipt" }).logs.find((entry) => entry.action === "deleted")!;
  assert.equal(activityEntityHref(b, logged), `/b/${b}/history/receipt/${id}`, "the log leads to what is left of it");

  // One that is void already goes too; a journal entry likewise.
  const second = receive(invoice, "5.00");
  receipts.voidReceipt(b, u, second);
  deletePostedDocument(b, u, "receipt", second);
  assert.deepEqual(getDocumentHistory(b, u, "receipt", second).map((entry) => entry.action), ["deleted", "voided"]);
  const journal = journals.saveManualJournal(b, u, { date: "2026-03-01", reference: "", narration: "Rent", lines: [
    { accountId: "acct-operating-expenses-6000", description: "", debit: "10", credit: "", projectId: "" }, { accountId: "acct-sales-4000", description: "", debit: "", credit: "10", projectId: "" }] } as never, "post");
  assert.throws(() => sqlite.prepare("DELETE FROM manual_journals WHERE id = ?").run(journal), /Only draft/, "never behind the app's back");
  deletePostedDocument(b, u, "manual_journal", journal);
  assert.equal(pluck("SELECT COUNT(*) FROM manual_journals"), 0);
  sound();
});

test("what holds a receipt holds its deletion: a refund, a closed month, missing rights", async () => {
  const { b, pluck, customerId, ledger, line, sell, sound } = books();
  sell([line("Work", "100.00")]);
  const advance = receipts.createReceipt(b, u, { customerId, date: "2026-03-20", bankAccountId: ledger, currencyCode: "AED", amount: "50.00", allocations: [] } as never).id;
  const refund = createRefund(b, u, "customer", { partyId: customerId, date: "2026-03-22", bankAccountId: ledger, lines: [{ sourceKind: "payment", sourceId: advance, amount: "20.00" }] } as never).id;
  assert.throws(() => deletePostedDocument(b, u, "receipt", advance), /AED\s20\.00 of REC-\d+ was paid back with PAY-\d+\. Delete the refund first/);
  voidRefund(b, u, "customer", refund);
  assert.throws(() => deletePostedDocument(b, u, "receipt", advance), /PAY-\d+ \(cancelled\) still names REC-\d+\. Delete the refund first/, "a void one still names it");
  deletePostedDocument(b, u, "customer_refund", refund);
  L.setFinancialLockDate(b, u, "2026-03-31");
  assert.throws(() => deletePostedDocument(b, u, "receipt", advance, { day: "2026-03-20" }), /Books are closed up to 31 Mar 2026/);
  assert.equal(pluck("SELECT COUNT(*) FROM document_history WHERE document_id = ?", advance), 0, "a refused deletion leaves no trace");
  L.setFinancialLockDate(b, u, null);
  const { userId } = await createAndAddBusinessUser(b, u, { name: "Viewer", email: `viewer${made}@history.test`, password: "password123", role: "standard", capabilities: { sales: ["view", "create", "edit"] } } as never);
  assert.throws(() => deletePostedDocument(b, userId, "receipt", advance), /PERMISSION_DENIED/);
  deletePostedDocument(b, u, "receipt", advance);
  sound();
});

test("closed months open with a reason, for whom it says, and close by themselves", async () => {
  const { b, sqlite, line, sell, sound } = books();
  const id = sell([line("Work", "100.00")]);
  const { userId: other } = await createAndAddBusinessUser(b, u, { name: "Second", email: `second${made}@history.test`, password: "password123", role: "administrator" } as never);
  const editAs = (user: string, price: string) => invoices.updateInvoice(b, user, id, { customerId: sqlite.prepare("SELECT customer_id FROM sales_invoices WHERE id = ?").pluck().get(id), invoiceDate: "2026-03-10", taxDate: "2026-03-10", dueDate: "2026-04-09", lines: [line("Work", price)] } as never, "post");
  assert.throws(() => L.openBooks(b, u, { from: "2026-03-01", reason: "x", onlyMe: true, days: 0 }), /open already/);
  L.setFinancialLockDate(b, u, "2026-04-30");
  assert.throws(() => editAs(u, "110.00"), /Books are closed up to 30 Apr 2026/, "an administrator is locked out too");
  assert.throws(() => L.openBooks(b, u, { from: "2026-03-01", reason: "  ", onlyMe: true, days: 0 }), /Enter a reason/);
  assert.throws(() => L.openBooks(b, u, { from: "2026-05-01", reason: "x", onlyMe: true, days: 0 }), /closed up to 30 Apr 2026/);
  assert.throws(() => L.openBooks(b, u, { from: "2026-03-01", reason: "x", onlyMe: true, days: 365 }), /how long/);

  L.openBooks(b, u, { from: "2026-03-01", reason: "Auditor's correction", onlyMe: true, days: 0 });
  editAs(u, "110.00");
  assert.throws(() => editAs(other, "120.00"), /Books are closed up to 30 Apr 2026/, "only for the one who opened it");
  assert.throws(() => sell([line("Early", "1.00")], undefined, "2026-02-28"), /Books are closed up to 28 Feb 2026/, "not before the day it opens from");
  const [opening] = L.listBooksOpenings(b, u);
  assert.deepEqual(opening.changed.map((row) => [row.type, row.kept]), [["sales_invoice", true]]);
  assert.equal(L.getFinancialLockDate(b, u), "2026-04-30", "the lock date itself stays");

  // The day is over.
  sqlite.prepare("UPDATE books_openings SET closes_at = '2026-01-01T00:00:00.000Z'").run();
  assert.throws(() => editAs(u, "130.00"), /Books are closed/);
  L.openBooks(b, u, { from: "2026-03-01", reason: "Again", onlyMe: false, days: 3 });
  editAs(other, "120.00");
  L.closeBooksAgain(b, u);
  assert.throws(() => editAs(other, "130.00"), /Books are closed/);
  L.openBooks(b, u, { from: "2026-03-01", reason: "Once more", onlyMe: false, days: 7 });
  L.setFinancialLockDate(b, u, "2026-04-30");
  assert.throws(() => editAs(u, "130.00"), /Books are closed/, "set anew, it holds at once");
  assert.throws(() => sqlite.prepare("DELETE FROM books_openings").run(), /cannot be deleted/);
  await assert.rejects(async () => L.openBooks(b, (await createAndAddBusinessUser(b, u, { name: "Clerk", email: `clerk${made}@history.test`, password: "password123", role: "standard", capabilities: { sales: ["view", "edit", "post"], settings: ["view", "edit"] } } as never)).userId, { from: "2026-03-01", reason: "x", onlyMe: true, days: 0 }), /administrator/i);

  // A finalized VAT return stays closed whatever is opened.
  const period = V.createVatPeriod(b, u, { periodReference: "Q1", startDate: "2026-01-01", endDate: "2026-03-31", filingDueDate: "2026-04-28" }) as unknown as string;
  V.finalizeVatPeriod(b, u, period);
  L.openBooks(b, u, { from: "2026-03-01", reason: "VAT", onlyMe: true, days: 0 });
  assert.throws(() => editAs(u, "130.00"), /VAT return is finalized/);
  sound();
});

test("versions that edits left in old books move into the history, and no figure moves", () => {
  const { b, sqlite, pluck, line, sell, balance, sound } = books();
  const [first, second] = [sell([line("Work", "100.00")]), sell([line("Later", "70.00")])];
  /** As an edit left it before: the old entry relabelled, its opposite, the new one; the VAT rows alike. */
  const oldEdit = (id: string, reversalDate: string) => sqlite.transaction(() => {
    const clone = (suffix: string, sign: number, date: string) => {
      for (const row of sqlite.prepare("SELECT * FROM tax_entries WHERE source_type = 'sales_invoice' AND source_id = ?").all(id) as Record<string, unknown>[]) {
        const copy = Object.fromEntries(Object.entries(row).map(([name, value]) => [name, /_minor$/.test(name) ? sign * Number(value) : value]));
        Object.assign(copy, { id: `${id}-${suffix}`, source_type: `sales_invoice_${suffix}`, source_id: `${id}:1`, tax_date: date });
        sqlite.prepare(`INSERT INTO tax_entries (${Object.keys(copy).join(", ")}) VALUES (${Object.keys(copy).map((name) => `@${name}`).join(", ")})`).run(copy);
      }
    };
    clone("superseded", 1, "2026-03-10");
    clone("amendment", -1, reversalDate);
    reverseTransaction(sqlite, { originalSourceType: "sales_invoice", originalSourceId: id, reversalSourceType: "sales_invoice_amendment", reversalSourceId: `${id}:1`, date: reversalDate, description: "Amendment 1" });
    reverseTransaction(sqlite, { originalSourceType: "sales_invoice_amendment", originalSourceId: `${id}:1`, reversalSourceType: "sales_invoice_superseded", reversalSourceId: `${id}:1`, date: reversalDate, description: "Sales Invoice (superseded by amendment 1)" });
    sqlite.prepare("UPDATE journal_entries SET date = '2026-03-10' WHERE source_type = 'sales_invoice_superseded' AND source_id = ?").run(`${id}:1`);
  })();
  oldEdit(first, "2026-03-10");
  oldEdit(second, "2026-04-02");
  const period = V.createVatPeriod(b, u, { periodReference: "Q1", startDate: "2026-01-01", endDate: "2026-03-31", filingDueDate: "2026-04-28" }) as unknown as string;
  const figures = () => JSON.stringify([
    sqlite.prepare("SELECT je.date, jl.account_id, SUM(jl.debit_minor - jl.credit_minor) AS net FROM journal_lines jl INNER JOIN journal_entries je ON je.id = jl.journal_entry_id GROUP BY 1, 2 HAVING net <> 0 ORDER BY 1, 2").all(),
    getVatWorkingPaper(b, u, period).vat201, balance("acct-sales-4000"),
  ]);
  const before = figures();
  sqlite.transaction(() => migrateDocumentHistory(sqlite))();
  assert.equal(figures(), before);
  assert.deepEqual([first, second].map((id) => pluck("SELECT COUNT(*) FROM journal_entries WHERE source_id = ?", `${id}:1`)), [0, 2], "one taken back on another day stays where it is");
  const [step] = getDocumentHistory(b, u, "sales_invoice", first);
  assert.deepEqual([step.action, step.before.header, step.before.entries[0].lines.length], ["edited", undefined, 3]);
  const kept = pluck<number>("SELECT COUNT(*) FROM document_history");
  sqlite.transaction(() => migrateDocumentHistory(sqlite))();
  assert.equal(pluck("SELECT COUNT(*) FROM document_history"), kept, "a second run finds nothing");
  sound();
});
