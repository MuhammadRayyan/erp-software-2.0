import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import Database from "better-sqlite3";

// Journal entries made by hand (v85): draft, post, edit, void and delete, the
// accounts they refuse, lock dates, rights, find & recode, the reports they
// reach, and the "Journal entry" card of documents.

Object.assign(process.env, {
  ERP_DATA_DIR: mkdtempSync(path.join(tmpdir(), "modern-erp-manual-journals-")),
  BETTER_AUTH_SECRET: "manual-journals-test-secret-key",
  NODE_ENV: "test",
});

const { seedDemoData } = await import("../../src/core/db/seed");
const { getBusinessDb } = await import("../../src/core/db/business");
const { getSystemDb } = await import("../../src/core/db/system");
const { users } = await import("../../src/core/db/system-schema");
const { migrateBusinessDatabase } = await import("../../src/core/db/business-migrations");
const { reconcileBusinessDatabase } = await import("../../src/core/db/reconciliation");
const { createBusiness } = await import("../../src/core/businesses/business-service");
const M = await import("../../src/core/permissions/membership-service");
const T = await import("../../src/core/admin/tenant-service");
const { getBusinessTodayIso } = await import("../../src/core/format");
const { addDaysIso } = await import("../../src/core/dates");
const J = await import("../../src/modules/accounting/services/manual-journal-service");
const { manualJournalInputSchema } = await import("../../src/modules/accounting/manual-journal-input");
const { listDocumentJournals, getJournalEntry } = await import("../../src/modules/accounting/services/journal-query-service");
const { createAccount, deleteAccount } = await import("../../src/modules/accounting/services/account-service");
const { setFinancialLockDate } = await import("../../src/modules/accounting/services/financial-lock-service");
const { findRecodableLines, recodeSelectedLines } = await import("../../src/modules/accounting/services/find-and-recode-service");
const { getAccountingSettings, updateInvoiceNumbering } = await import("../../src/modules/accounting/services/accounting-settings-service");
const { getComparativeBalanceSheet, getGeneralLedger, getProfitAndLoss, getTrialBalance } = await import("../../src/modules/reports/report-service");
const { getReportDrilldown } = await import("../../src/modules/reports/drilldown-service");
const { createProject, deleteProject, getProject } = await import("../../src/modules/projects/project-service");
const { createCustomer } = await import("../../src/modules/customers/customer-service");
const { createInvoice, voidInvoice } = await import("../../src/modules/sales-invoices/invoice-service");
const { createReceipt } = await import("../../src/modules/receipts/receipt-service");
const { listDocuments } = await import("../../src/modules/documents/lists/document-list-sources");

const seeded = await seedDemoData();
const owner = seeded.admin.id;
const b = createBusiness({ name: "Manual Journal Test LLC", country: "United Arab Emirates", currency: "AED", financialYearStartMonth: 1 }, owner).id;
const { sqlite } = getBusinessDb(b, owner);
const today = getBusinessTodayIso();
const accountId = (name: string) => (sqlite.prepare("SELECT id FROM accounts WHERE name = ?").get(name) as { id: string }).id;

createAccount(b, owner, { name: "Depreciation", groupId: "grp-operating-expenses" });
createAccount(b, owner, { name: "Accumulated depreciation", groupId: "grp-fixed-assets" });
createAccount(b, owner, { name: "Corporate tax payable", groupId: "grp-tax-payable" });
const depreciation = accountId("Depreciation");
const accumulated = accountId("Accumulated depreciation");
const corporateTax = accountId("Corporate tax payable");

type Line = { accountId: string; debit?: string; credit?: string; description?: string; projectId?: string };
const entry = (lines: Line[], extra: Record<string, unknown> = {}) => ({ date: today, narration: "Month end", lines, ...extra });
const pair = (amount = "100.00", projectId = ""): Line[] => [{ accountId: depreciation, debit: amount, projectId }, { accountId: accumulated, credit: amount }];
const save = (lines: Line[], intent: "draft" | "post" = "post", extra: Record<string, unknown> = {}, id?: string, user = owner) =>
  J.saveManualJournal(b, user, entry(lines, extra) as never, intent, id);
const status = (id: string) => J.getManualJournal(b, owner, id)?.journal.document_status;
const ledger = (id: string, type = "manual_journal") =>
  sqlite.prepare("SELECT id, entry_number, date, description FROM journal_entries WHERE source_type = ? AND source_id = ?").get(type, id) as { id: string; entry_number: string; date: string; description: string } | undefined;
const balance = (id: string) =>
  (sqlite.prepare("SELECT COALESCE(SUM(debit_minor - credit_minor), 0) AS n FROM journal_lines WHERE account_id = ?").get(id) as { n: number }).n;
const ledgerLines = (id: string) =>
  sqlite.prepare("SELECT jl.account_id, jl.debit_minor, jl.credit_minor FROM journal_lines jl INNER JOIN journal_entries je ON je.id = jl.journal_entry_id WHERE je.source_type = 'manual_journal' AND je.source_id = ? ORDER BY jl.position").all(id) as { account_id: string; debit_minor: number; credit_minor: number }[];
const counts = () => sqlite.prepare("SELECT (SELECT COUNT(*) FROM manual_journals) AS journals, (SELECT COUNT(*) FROM manual_journal_lines) AS lines, (SELECT COUNT(*) FROM journal_entries) AS entries").get();
const trialBalanced = () => {
  const row = sqlite.prepare("SELECT SUM(debit_minor) AS d, SUM(credit_minor) AS c FROM journal_lines").get() as { d: number; c: number };
  assert.equal(row.d, row.c, "ledger balances");
  const bs = getComparativeBalanceSheet(b, owner, [{ label: "now" }]);
  const total = (type: string) => bs.accounts.filter((line) => line.type === type).reduce((sum, line) => sum + line.amountsMinor[0], 0);
  assert.equal(total("asset"), total("liability") + total("equity") + bs.retainedEarningsMinor[0], "balance sheet balances");
  const report = getTrialBalance(b, owner);
  assert.ok(report.debitMinor > 0);
  assert.equal(report.debitMinor, report.creditMinor);
};

test("a posted entry reaches the ledger under its own number, and the reports and project pick it up", () => {
  createProject(b, owner, { code: "MJ-1", name: "Journal project", status: "active", customerId: "", description: "", startDate: "", targetEndDate: "" } as never);
  const projectId = (sqlite.prepare("SELECT id FROM projects WHERE code = 'MJ-1'").get() as { id: string }).id;
  const id = save(pair("1234.56", projectId), "post", { reference: "DEP-01" });
  const posted = ledger(id)!;
  assert.equal(posted.entry_number, "MJ-0001");
  assert.equal(posted.description, "Month end");
  assert.equal(status(id), "posted");
  assert.equal(balance(depreciation), 123_456);
  assert.equal(balance(accumulated), -123_456);
  trialBalanced();

  assert.deepEqual(getProfitAndLoss(b, owner).map((line) => [line.id, line.net_minor]), [[depreciation, 123_456]], "P&L");
  assert.deepEqual(getProfitAndLoss(b, owner, undefined, undefined, "cash"), [], "no money moved: not on the cash basis P&L");
  assert.equal(getComparativeBalanceSheet(b, owner, [{ label: "now" }]).accounts.find((line) => line.id === accumulated)?.amountsMinor[0], -123_456, "balance sheet");
  const gl = getGeneralLedger(b, owner, { accountId: depreciation } as never);
  assert.match(JSON.stringify(gl), /MJ-0001/);
  assert.equal(getProject(b, owner, projectId)!.costMinor, 123_456, "project cost");
  assert.throws(() => deleteProject(b, owner, projectId));
  assert.throws(() => deleteAccount(b, owner, depreciation), /has transactions/);
  assert.equal((sqlite.prepare("SELECT COUNT(*) AS n FROM tax_entries WHERE source_id = ?").get(id) as { n: number }).n, 0, "never on the VAT return");
  assert.doesNotThrow(() => reconcileBusinessDatabase(sqlite));
});

test("a draft may be out of balance and stays out of the ledger; posting it needs balance", () => {
  const before = balance(depreciation);
  const id = save([{ accountId: depreciation, debit: "10" }, { accountId: accumulated, credit: "9.99" }], "draft");
  assert.equal(ledger(id), undefined);
  assert.equal(balance(depreciation), before);
  const row = listDocuments("journal", b, owner, {}, { all: true }).rows.find((line) => line.manual_journal_id === id)!;
  assert.deepEqual([row.status, row.debit_minor, row.credit_minor], ["draft", 1000, 999]);
  assert.throws(() => J.postManualJournal(b, owner, id), /difference is AED\s0\.01/);
  assert.equal(status(id), "draft");

  J.saveManualJournal(b, owner, entry([{ accountId: depreciation, debit: "10" }, { accountId: accumulated, credit: "10" }]) as never, "draft", id);
  J.postManualJournal(b, owner, id);
  assert.equal(status(id), "posted");
  assert.throws(() => J.postManualJournal(b, owner, id), /Only a draft/);
  // One row in the list once posted, not a draft and an entry.
  assert.equal(listDocuments("journal", b, owner, {}, { all: true }).rows.filter((line) => line.manual_journal_id === id).length, 1);

  const single = save([{ accountId: depreciation, debit: "10" }], "draft");
  assert.throws(() => J.postManualJournal(b, owner, single), /at least two lines/);
  J.deleteManualJournal(b, owner, single);
});

test("bad lines are refused and leave nothing behind", () => {
  const before = counts();
  const next = getAccountingSettingsRow().manual_journal_next_number;
  const refused = (lines: Line[], message: RegExp, extra = {}) => assert.throws(() => save(lines, "post", extra), message);
  refused([{ accountId: depreciation, debit: "10", credit: "10" }, { accountId: accumulated, credit: "10" }], /not both/);
  refused([{ accountId: depreciation }, { accountId: accumulated, credit: "10" }], /Enter a debit or a credit/);
  refused([{ accountId: depreciation, debit: "0" }, { accountId: accumulated, credit: "0.00" }], /Enter a debit or a credit/);
  refused([{ accountId: "", debit: "10" }, { accountId: accumulated, credit: "10" }], /Choose an account/);
  refused([{ accountId: depreciation, debit: "-10" }, { accountId: accumulated, credit: "-10" }], /valid amount/);
  refused([{ accountId: depreciation, debit: "1.005" }, { accountId: accumulated, credit: "1.005" }], /no more than 2 decimal places/);
  refused([{ accountId: depreciation, debit: "1e3" }, { accountId: accumulated, credit: "1000" }], /valid amount/);
  refused([{ accountId: depreciation, debit: "100" }], /at least two lines/);
  refused([{ accountId: "" }, { accountId: "" }], /at least one line/);
  refused([], /at least one line/);
  refused(pair(), /valid date/, { date: "2026-02-30" });
  refused([{ accountId: "nope", debit: "10" }, { accountId: accumulated, credit: "10" }], /could not be found/);
  refused([{ accountId: depreciation, debit: "10", projectId: "nope" }, { accountId: accumulated, credit: "10" }], /project could not be found/i);
  assert.deepEqual(counts(), before);
  assert.equal(getAccountingSettingsRow().manual_journal_next_number, next, "no number used up");
  // Rows left empty in the form are skipped.
  assert.equal(manualJournalInputSchema.safeParse(entry([...pair(), { accountId: "" }])).success, true);
  const id = save([{ accountId: "" }, ...pair("1"), { accountId: "" }]);
  assert.equal(J.getManualJournal(b, owner, id)!.lines.length, 2);
  // Many small amounts add up exactly.
  const cents = save([...Array.from({ length: 30 }, () => ({ accountId: depreciation, debit: "0.10" })), { accountId: accumulated, credit: "3.00" }]);
  assert.equal(status(cents), "posted");
});

function getAccountingSettingsRow() {
  return sqlite.prepare("SELECT * FROM business_accounting_settings WHERE id = 'default'").get() as Record<string, string & number>;
}

test("accounts kept by another part of the app, and inactive ones, are refused", () => {
  const s = getAccountingSettingsRow();
  const offered = J.listJournalAccountOptions(b, owner);
  const options = new Set(offered.filter((account) => !account.hint).map((account) => account.id));
  const now = new Date().toISOString();
  sqlite.prepare("INSERT OR IGNORE INTO accounts (id, name, type, subtype, is_system, is_active, created_at, updated_at) VALUES ('acct-eosb-provision-2250', 'End of Service Benefits Provision', 'liability', 'current_liability', 1, 1, ?, ?)").run(now, now);
  for (const [id, hint] of [
    [s.accounts_receivable_account_id, /sales invoice/],
    [s.accounts_payable_account_id, /purchase invoice/],
    ["acct-bank-1010", /bank transaction/],
    ["acct-cash-1000", /bank transaction/],
    [s.default_inventory_asset_account_id, /stock adjustment/],
    ["acct-eosb-provision-2250", /gratuity/],
  ] as [string, RegExp][]) {
    assert.equal(options.has(id), false, `${id} can't be chosen`);
    if (id !== "acct-eosb-provision-2250") assert.match(offered.find((account) => account.id === id)!.hint!, hint, `${id} is listed with what to use instead`);
    for (const intent of ["draft", "post"] as const) {
      assert.throws(() => save([{ accountId: depreciation, debit: "5" }, { accountId: id, credit: "5" }], intent), hint, id);
    }
  }
  // A tax liability that is not VAT is an ordinary account.
  assert.equal(options.has(corporateTax), true);
  assert.ok(save([{ accountId: depreciation, debit: "5" }, { accountId: corporateTax, credit: "5" }]));

  const draft = save(pair("7"), "draft");
  sqlite.prepare("UPDATE accounts SET is_active = 0 WHERE id = ?").run(accumulated);
  assert.throws(() => save(pair("7")), /Accumulated depreciation is inactive/);
  assert.throws(() => J.postManualJournal(b, owner, draft), /inactive/);
  sqlite.prepare("UPDATE accounts SET is_active = 1 WHERE id = ?").run(accumulated);
  J.deleteManualJournal(b, owner, draft);
});

test("the VAT accounts can be cleared to assets and liabilities, never against income or expenses", async () => {
  const s = getAccountingSettingsRow();
  const output = s.vat_output_account_id, input = s.input_vat_account_id;
  const options = J.listJournalAccountOptions(b, owner).map((account) => account.id);
  assert.ok(options.includes(output) && options.includes(input), "offered");
  const { createVatPeriod, finalizeVatPeriod, listVatPeriods } = await import("../../src/modules/tax/vat-period-service");
  const { getVatWorkingPaper } = await import("../../src/modules/tax/vat-report-service");
  const { savePurchaseInvoice } = await import("../../src/modules/purchase-invoices/purchase-invoice-service");
  const { createSupplier } = await import("../../src/modules/suppliers/supplier-service");
  const id = (value: unknown) => (typeof value === "string" ? value : (value as { id: string }).id);
  sqlite.prepare("UPDATE business_tax_settings SET vat_registered = 1, default_supply_emirate = 'dubai' WHERE id = 'default'").run();
  const customerId = id(createCustomer(b, owner, { name: "VAT customer", isActive: true } as never));
  const supplierId = id(createSupplier(b, owner, { name: "VAT supplier" } as never));
  createInvoice(b, owner, { customerId, invoiceDate: "2026-02-10", dueDate: "2026-02-10", supplyEmirate: "dubai", lines: [{ description: "Work", quantity: "1", unitPrice: "1000", salesAccountId: s.default_sales_account_id, taxCodeId: "tax-uae-vat-5" }] } as never, "post");
  savePurchaseInvoice(b, owner, { supplierId, supplierInvoiceNumber: "V-1", invoiceDate: "2026-02-12", dueDate: "2026-02-12", lines: [{ description: "Goods", quantity: "1", unitPrice: "400", expenseAccountId: s.default_purchase_expense_account_id, taxCodeId: "tax-uae-vat-5-purchases" }] } as never, "post");
  const periodId = createVatPeriod(b, owner, { periodReference: "2026-Q1", startDate: "2026-01-01", endDate: "2026-03-31", filingDueDate: "2026-04-28", notes: "" });
  const before = getVatWorkingPaper(b, owner, periodId);
  assert.deepEqual([before.reconciliation.outputGlMinor, before.reconciliation.inputGlMinor], [5000, 2000]);

  // The entry offered for the period: both balances out, and the difference waiting for its account.
  const offered = J.vatClearingEntry(b, owner, periodId)!;
  assert.deepEqual([offered.date, offered.reference, offered.lines.map((line) => [line.accountId, line.debit, line.credit])], ["2026-03-31", "2026-Q1", [[output, "50.00", ""], [input, "", "20.00"], ["", "", "30.00"]]]);
  assert.equal(J.vatClearingEntry(b, owner, "missing"), null);

  // An adjustment on the return is not in the ledger: the entry says it is left out.
  const { addVatAdjustment } = await import("../../src/modules/tax/vat-period-service");
  addVatAdjustment(b, owner, periodId, { reportBucket: "output_vat_adjustment", amount: "0", vatAmount: "10.00", reason: "Bad debt", reference: "" } as never);
  const adjusted = J.vatClearingEntry(b, owner, periodId)!;
  assert.deepEqual(adjusted.lines, offered.lines);
  assert.match(String(adjusted.narration).replace(/\u00a0/g, " "), /^VAT for 2026-Q1, without the return's adjustments of AED 10\.00$/);
  sqlite.prepare("DELETE FROM vat_adjustments").run();

  // The VAT lock does not stop it; the return and its check against the books stay as filed.
  finalizeVatPeriod(b, owner, periodId);
  const balances = [balance(output), balance(input)];
  const cleared = J.saveManualJournal(b, owner, { ...offered, lines: offered.lines.map((line) => ({ ...line, accountId: line.accountId || corporateTax })) } as never, "post");
  assert.deepEqual([balance(output) - balances[0], balance(input) - balances[1]], [5000, -2000]);
  const after = getVatWorkingPaper(b, owner, periodId);
  assert.deepEqual([after.vat201, after.reconciliation, after.netVatMinor], [before.vat201, before.reconciliation, before.netVatMinor]);
  assert.equal(listVatPeriods(b, owner).find((period) => period.id === periodId)!.net_vat_minor, 3000);

  // VAT on a sale or purchase needs a document: refused with income, an expense or equity, drafts and recoding too.
  for (const intent of ["draft", "post"] as const) {
    assert.throws(() => save([{ accountId: depreciation, debit: "5" }, { accountId: input, credit: "5" }], intent), /only be cleared to an asset or liability account.*not to Depreciation/);
    assert.throws(() => save([{ accountId: output, debit: "5" }, { accountId: s.default_sales_account_id, credit: "5" }], intent), /use an invoice/);
  }
  assert.throws(() => recodeSelectedLines(b, owner, { lines: [{ lineId: J.getManualJournal(b, owner, cleared)!.lines[2].id, sourceType: "manual_journal", sourceId: cleared }], action: { type: "account", targetAccountId: depreciation } }), /only be cleared/);
  // Once per period: not offered again, and a second entry is refused (drafts too) until the first is void.
  const again = (intent: "draft" | "post") => J.saveManualJournal(b, owner, { ...offered, lines: offered.lines.map((line) => ({ ...line, accountId: line.accountId || corporateTax })) } as never, intent);
  assert.equal(J.getVatClearingJournal(b, owner, periodId)!.id, cleared);
  assert.equal(J.vatClearingEntry(b, owner, periodId), null);
  for (const intent of ["draft", "post"] as const) assert.throws(() => again(intent), /already cleared by MJ-/);
  const copy = J.manualJournalToInput(J.getManualJournal(b, owner, cleared)!);
  assert.equal(copy.vatPeriodId, undefined, "a duplicate clears nothing");
  save(copy.lines as Line[], "post", { ...copy, version: undefined, narration: "Edited" }, cleared);
  assert.equal(J.getVatClearingJournal(b, owner, periodId)!.id, cleared, "still after an edit");
  J.voidManualJournal(b, owner, cleared);
  assert.deepEqual([balance(output), balance(input)], balances);
  assert.equal(J.vatClearingEntry(b, owner, periodId)!.lines.length, 3);
  const draft = again("draft");
  assert.equal(J.vatClearingEntry(b, owner, periodId), null);
  J.deleteManualJournal(b, owner, draft);
  assert.ok(J.vatClearingEntry(b, owner, periodId));
  assert.throws(() => J.saveManualJournal(b, owner, { ...offered, vatPeriodId: "missing", lines: pair() } as never, "draft"), /VAT period not found/);
  trialBalanced();
  assert.doesNotThrow(() => reconcileBusinessDatabase(sqlite));
});

test("editing a posted entry replaces its ledger lines, keeps its number, and logs both versions", () => {
  const id = save(pair("200"));
  const original = ledger(id)!;
  const before = balance(depreciation);
  const opened = J.getManualJournal(b, owner, id)!.journal.updated_at;
  assert.throws(() => save([{ accountId: depreciation, debit: "5" }, { accountId: accumulated, credit: "6" }], "draft", {}, id), /must be equal/, "a posted one must stay balanced");
  assert.equal(balance(depreciation), before);

  sqlite.prepare("UPDATE manual_journals SET updated_at = '2026-01-01T00:00:00.000Z' WHERE id = ?").run(id);
  assert.throws(() => save(pair("250"), "post", { version: opened }, id), /changed this journal entry .*after you opened it/);
  save(pair("250"), "post", { version: "2026-01-01T00:00:00.000Z", narration: "" }, id);
  const edited = ledger(id)!;
  assert.deepEqual([edited.id, edited.entry_number], [original.id, original.entry_number]);
  assert.equal(edited.description, `Journal entry ${original.entry_number}`, "no narration");
  assert.equal(balance(depreciation) - before, 5_000);
  assert.equal(getJournalEntry(b, owner, edited.id)!.lines.length, 2);
  const log = sqlite.prepare("SELECT action, details_json FROM activity_logs WHERE entity_id = ? ORDER BY rowid DESC LIMIT 1").get(id) as { action: string; details_json: string };
  const details = JSON.parse(log.details_json);
  assert.deepEqual([log.action, details.before.lines[0].debitMinor, details.after.lines[0].debitMinor], ["updated", 20_000, 25_000]);
  trialBalanced();
});

test("void reverses once; a void entry can't be edited, voided again or deleted, and drafts only can be deleted", () => {
  const before = balance(depreciation);
  const id = save(pair("300"));
  assert.throws(() => J.deleteManualJournal(b, owner, id), /Only a draft/);
  assert.throws(() => sqlite.prepare("DELETE FROM manual_journals WHERE id = ?").run(id), /Only draft/);
  J.voidManualJournal(b, owner, id);
  assert.equal(balance(depreciation), before);
  assert.equal(status(id), "void");
  assert.ok(ledger(id, "manual_journal_void"));
  assert.throws(() => J.voidManualJournal(b, owner, id), /Only a posted/);
  assert.throws(() => save(pair("1"), "post", {}, id), /void journal entry cannot be edited/);
  assert.throws(() => J.postManualJournal(b, owner, id), /Only a draft/);
  assert.equal(findRecodableLines(b, owner, { sourceType: "manual_journal" }).some((line) => line.sourceId === id), false);
  assert.equal(listDocumentJournals(b, owner, [{ type: "manual_journal", id }]).length, 2, "the entry and its reversal");

  // A future-dated entry is reversed on its own date.
  const future = addDaysIso(today, 40);
  const later = save(pair("5"), "post", { date: future });
  J.voidManualJournal(b, owner, later);
  assert.equal(ledger(later, "manual_journal_void")!.date, future);

  const draft = save(pair("4"), "draft");
  J.deleteManualJournal(b, owner, draft);
  assert.equal(J.getManualJournal(b, owner, draft), null);
  assert.equal((sqlite.prepare("SELECT COUNT(*) AS n FROM manual_journal_lines WHERE manual_journal_id = ?").get(draft) as { n: number }).n, 0);
  trialBalanced();
  assert.doesNotThrow(() => reconcileBusinessDatabase(sqlite));
});

test("the financial lock date closes a period; the VAT lock does not concern these entries", () => {
  const old = "2025-06-30";
  const inPeriod = save(pair("11"), "post", { date: old });
  const draft = save(pair("12"), "draft", { date: old });
  sqlite.prepare("UPDATE business_tax_settings SET tax_lock_date = ? WHERE id = 'default'").run(old);
  save(pair("13"), "post", { date: old }, inPeriod);
  sqlite.prepare("UPDATE business_tax_settings SET tax_lock_date = NULL WHERE id = 'default'").run();

  setFinancialLockDate(b, owner, old);
  const open = save(pair("14"), "post", { date: "2025-07-01" });
  assert.throws(() => save(pair("1"), "post", { date: old }), /Books are closed/);
  assert.throws(() => save(pair("1"), "draft", { date: old }), /Books are closed/);
  assert.throws(() => J.postManualJournal(b, owner, draft), /Books are closed/);
  assert.throws(() => save(pair("1"), "post", { date: "2025-07-01" }, inPeriod), /Books are closed/, "moving it out");
  assert.throws(() => save(pair("1"), "post", { date: old }, open), /Books are closed/, "moving one in");
  assert.throws(() => J.voidManualJournal(b, owner, inPeriod), /Books are closed/);
  setFinancialLockDate(b, owner, null);
  J.deleteManualJournal(b, owner, draft);
});

test("in a closed period the words of an entry can change, the ledger keeps every byte; anything booked stays refused", () => {
  const date = "2025-05-31";
  const lines = [{ accountId: depreciation, debit: "21", description: "May" }, { accountId: accumulated, credit: "21" }];
  const id = save(lines, "post", { date, reference: "OLD", narration: "Old text" });
  const booked = () => JSON.stringify([
    sqlite.prepare("SELECT * FROM journal_entries ORDER BY id").all(), sqlite.prepare("SELECT * FROM journal_lines ORDER BY id").all(),
  ]);
  setFinancialLockDate(b, owner, "2025-06-30");
  const before = booked();
  assert.match(J.journalEditLock(b, owner, J.getManualJournal(b, owner, id)!.journal)!, /^Books are closed up to \d\d \w+ \d{4}\. Only the reference and wording can be changed\./);
  save([{ ...lines[0], description: "May, all machines" }, lines[1]], "post", { date, reference: "NEW", narration: "New text" }, id);
  const saved = J.getManualJournal(b, owner, id)!;
  assert.deepEqual([saved.journal.reference, saved.journal.narration, saved.lines[0].description], ["NEW", "New text", "May, all machines"]);
  assert.equal(booked(), before, "no journal row is written");
  // The list, its search and order, the ledger and the breakdowns show the words of the entry.
  const listed = (search = "") => listDocuments("journal", b, owner, { q: search }, { all: true }).rows.filter((row) => row.manual_journal_id === id).map((row) => row.description);
  assert.deepEqual([listed(), listed("New text"), listed("Old text")], [["New text"], ["New text"], []]);
  const inLedger = () => getGeneralLedger(b, owner, {} as never).filter((row) => row.source_id === id && row.source_type === "manual_journal").map((row) => [row.description, row.debit_minor, row.credit_minor]);
  assert.deepEqual(inLedger(), [["May, all machines", 2100, 0], ["New text", 0, 2100]]);
  for (const params of [{ kind: "account", accountId: depreciation }, { kind: "retained_earnings" }] as const) {
    assert.ok(getReportDrilldown(b, owner, params).rows.some((row) => row.description === "May, all machines"), params.kind);
  }
  // Without words it is called as it is when it is posted.
  save(lines.map((line) => ({ ...line, description: "" })), "post", { date, narration: "" }, id);
  assert.deepEqual([listed(), inLedger().map((row) => row[0])], [[`Journal entry ${saved.journal.journal_number}`], Array(2).fill(`Journal entry ${saved.journal.journal_number}`)]);
  assert.equal(booked(), before);
  // Also when an account of it was made inactive since.
  sqlite.prepare("UPDATE accounts SET is_active = 0 WHERE id = ?").run(accumulated);
  save(lines, "post", { date, narration: "Again" }, id);
  sqlite.prepare("UPDATE accounts SET is_active = 1 WHERE id = ?").run(accumulated);
  const project = createProject(b, owner, { name: "Closed", code: "CLOSED", customerId: "", status: "active" });
  for (const changed of [
    [{ ...lines[0], debit: "22" }, { ...lines[1], credit: "22" }],
    [{ ...lines[0], accountId: corporateTax }, lines[1]],
    [{ ...lines[0], projectId: project }, lines[1]],
    [lines[1], lines[0]].map((line, index) => ({ ...line, debit: index ? "" : "21", credit: index ? "21" : "" })),
  ]) assert.throws(() => save(changed, "post", { date }, id), /Books are closed/);
  assert.throws(() => save(lines, "post", { date: "2025-07-01" }, id), /Books are closed/, "its date");
  assert.equal(booked(), before);
  // A draft is in no period: it can be moved out of the closed one.
  setFinancialLockDate(b, owner, null);
  const draft = save(lines, "draft", { date });
  setFinancialLockDate(b, owner, "2025-06-30");
  save(lines, "draft", { date: "2025-07-02" }, draft);
  assert.throws(() => save(lines, "draft", { date }, draft), /Books are closed/);
  setFinancialLockDate(b, owner, null);
  J.deleteManualJournal(b, owner, draft);
  // In an open period the words reach the ledger too.
  save(lines, "post", { date, narration: "Open again" }, id);
  assert.equal(ledger(id)!.description, "Open again");
});

test("a posted entry keeps an account made inactive since; a copy and a draft need another", () => {
  const id = save(pair("9"));
  sqlite.prepare("UPDATE accounts SET is_active = 0 WHERE id = ?").run(accumulated);
  assert.equal(J.listJournalAccountOptions(b, owner).some((account) => account.id === accumulated), false);
  assert.equal(J.listJournalAccountOptions(b, owner, [accumulated]).find((account) => account.id === accumulated)?.name, "Accumulated depreciation");
  save(pair("9"), "post", { narration: "Text" }, id);
  save(pair("10"), "post", {}, id);
  assert.equal(ledgerLines(id).find((line) => line.account_id === accumulated)!.credit_minor, 1000);
  assert.throws(() => save(pair("10")), /Accumulated depreciation is inactive/);
  // Another line of it can still be recoded.
  const line = J.getManualJournal(b, owner, id)!.lines.find((entry) => entry.account_id === depreciation)!;
  recodeSelectedLines(b, owner, { lines: [{ sourceType: "manual_journal", sourceId: id, lineId: line.id }], action: { type: "account", targetAccountId: corporateTax } });
  sqlite.prepare("UPDATE accounts SET is_active = 1 WHERE id = ?").run(accumulated);
  J.voidManualJournal(b, owner, id);
  assert.equal(J.getManualJournal(b, owner, id)!.lines.length, 2, "a void entry keeps its lines to show");
});

test("rights: view only, no post right, no delete right, read-only account", async () => {
  const member = async (name: string, capabilities: Record<string, string[]>) =>
    (await M.createAndAddBusinessUser(b, owner, { name, email: `${name}@journals.test`, password: "password123", role: "standard", capabilities } as never)).userId;
  const viewer = await member("viewer", { accounting: ["view"] });
  const clerk = await member("clerk", { accounting: ["view", "create", "edit"] });
  const sales = await member("sales", { sales: ["view", "create", "edit", "post"] });
  assert.throws(() => save(pair(), "draft", {}, undefined, viewer), /PERMISSION_DENIED/);
  assert.throws(() => save(pair(), "draft", {}, undefined, sales), /PERMISSION_DENIED/);
  const draft = save(pair("15"), "draft", {}, undefined, clerk);
  assert.throws(() => save(pair(), "post", {}, undefined, clerk), /PERMISSION_DENIED/);
  assert.throws(() => J.postManualJournal(b, clerk, draft), /PERMISSION_DENIED/);
  J.postManualJournal(b, owner, draft);
  // Asking for a draft save does not get round the post right on a posted entry.
  assert.throws(() => save(pair("16"), "draft", {}, draft, clerk), /PERMISSION_DENIED/);
  assert.throws(() => J.voidManualJournal(b, clerk, draft), /PERMISSION_DENIED/);
  assert.throws(() => J.deleteManualJournal(b, clerk, draft), /PERMISSION_DENIED/);
  assert.deepEqual(listDocumentJournals(b, sales, [{ type: "manual_journal", id: draft }]), [], "the card needs the accounting view right");
  assert.equal(listDocumentJournals(b, viewer, [{ type: "manual_journal", id: draft }]).length, 1);

  const now = new Date();
  getSystemDb().insert(users).values({ id: "root-journals", name: "Root", email: "root@journals.test", emailVerified: true, createdAt: now, updatedAt: now, isSuperAdmin: true, status: "active" }).run();
  const holder = (await import("../../src/core/db/system")).getSystemSqlite().prepare("SELECT owner_user_id AS id FROM businesses WHERE id = ?").get(b) as { id: string };
  getSystemDb().$client.prepare(`UPDATE "user" SET is_super_admin = 0 WHERE id = ?`).run(holder.id);
  T.setAccountReadOnly(holder.id, true, "root-journals");
  for (const run of [() => save(pair(), "draft"), () => J.postManualJournal(b, owner, draft), () => J.voidManualJournal(b, owner, draft), () => J.deleteManualJournal(b, owner, draft)]) {
    assert.throws(run, /read.only|Contact your platform/i);
  }
  T.setAccountReadOnly(holder.id, false, "root-journals");
});

test("find & recode moves a line in the entry and in the ledger, and keeps refused accounts out", () => {
  const id = save(pair("55"));
  const number = ledger(id)!.entry_number;
  const lines = findRecodableLines(b, owner, { sourceType: "manual_journal", query: number });
  assert.deepEqual(lines.map((line) => [line.accountId, line.grossAmountMinor]).sort(), [[accumulated, 5500], [depreciation, 5500]].sort());
  const line = lines.find((row) => row.accountId === depreciation)!;
  const recode = (target: string) => recodeSelectedLines(b, owner, { lines: [{ lineId: line.lineId, sourceType: "manual_journal", sourceId: id }], action: { type: "account", targetAccountId: target } });
  assert.doesNotThrow(() => recode(getAccountingSettingsRow().vat_output_account_id), "an entry between balance sheet accounts");
  assert.throws(() => recode("acct-bank-1010"), /can't be used in a journal entry/);
  assert.equal(recode(corporateTax).updatedLines, 1);
  assert.deepEqual(J.getManualJournal(b, owner, id)!.lines.map((row) => row.account_id), [corporateTax, accumulated]);
  assert.deepEqual(getJournalEntry(b, owner, ledger(id)!.id)!.lines.map((row) => row.account_id), [corporateTax, accumulated]);
  trialBalanced();
});

test("numbers: own series in settings, distinct prefixes, never a number the ledger already has", () => {
  const settings = getAccountingSettings(b, owner);
  assert.equal(settings.manualJournalPrefix, "MJ-");
  const numbering = Object.fromEntries(Object.entries(settings).filter(([key]) => /(Prefix|NextNumber|Padding)$/.test(key)));
  const input = { ...numbering, prefix: settings.invoicePrefix, nextNumber: settings.invoiceNextNumber, padding: settings.invoicePadding };
  assert.throws(() => updateInvoiceNumbering(b, owner, { ...input, manualJournalPrefix: settings.journalPrefix } as never), /already used/);
  updateInvoiceNumbering(b, owner, { ...input, manualJournalPrefix: "ADJ-", manualJournalNextNumber: 7, manualJournalPadding: 3 } as never);
  sqlite.prepare("INSERT INTO journal_entries (id, entry_number, date, source_type, source_id, description, status, created_at, posted_at) VALUES ('x', 'ADJ-007', ?, 'general', 'x', 'x', 'posted', ?, ?)").run(today, today, today);
  const id = save(pair("1"));
  assert.equal(ledger(id)!.entry_number, "ADJ-008");
  sqlite.prepare("DELETE FROM journal_entries WHERE id = 'x'").run();
});

test("a duplicate starts from the entry's lines", () => {
  const id = save([{ accountId: depreciation, debit: "1000.50", description: "June" }, { accountId: accumulated, credit: "1000.50" }], "post", { reference: "R1" });
  const input = J.manualJournalToInput(J.getManualJournal(b, owner, id)!);
  assert.deepEqual(input.lines.map((line) => [line.debit, line.credit, line.description]), [["1000.50", "", "June"], ["", "1000.50", ""]]);
  assert.equal(input.reference, "R1");
  assert.equal(input.version, undefined);
  assert.ok(J.saveManualJournal(b, owner, input, "post"));
});

test("documents show their entries: posting, reversal, and what a receipt's refund posted", async () => {
  const customerId = createCustomer(b, owner, { name: "Card Customer", isActive: true } as never) as unknown as string;
  const vat = (sqlite.prepare("SELECT id FROM tax_codes WHERE rate_basis_points = 500 AND direction IN ('sales','both') AND is_active = 1 LIMIT 1").get() as { id: string }).id;
  const invoice = (intent: "draft" | "post") => {
    const created = createInvoice(b, owner, { customerId, invoiceDate: today, dueDate: today, currencyCode: "AED", lines: [{ description: "Work", quantity: "1", unitPrice: "100", salesAccountId: "acct-sales-4000", taxCodeId: vat }] } as never, intent) as unknown;
    return typeof created === "string" ? created : (created as { id: string }).id;
  };
  assert.deepEqual(listDocumentJournals(b, owner, [{ type: "sales_invoice", id: invoice("draft") }]), []);
  const posted = invoice("post");
  const [only, ...rest] = listDocumentJournals(b, owner, [{ type: "sales_invoice", id: posted }]);
  assert.equal(rest.length, 0);
  const { lines } = getJournalEntry(b, owner, only.id)!;
  assert.equal(lines.reduce((sum, line) => sum + line.debit_minor - line.credit_minor, 0), 0);
  assert.equal(lines.reduce((sum, line) => sum + line.debit_minor, 0), 10_500);
  voidInvoice(b, owner, posted);
  assert.deepEqual(listDocumentJournals(b, owner, [{ type: "sales_invoice", id: posted }]).map((row) => row.source_type), ["sales_invoice", "sales_invoice_void"]);

  const bank = (sqlite.prepare("SELECT ledger_account_id AS id FROM bank_accounts LIMIT 1").get() as { id: string } | undefined)?.id ?? "acct-bank-1010";
  const receiptId = createReceipt(b, owner, { customerId, bankAccountId: bank, date: today, amount: "50.00", currencyCode: "AED" } as never).id;
  const party = await import("../../src/modules/settlement/party-credit-service");
  assert.equal(listDocumentJournals(b, owner, [{ type: "receipt", id: receiptId }]).length, 1);
  const refund = party.createCustomerRefund(b, owner, { sourceKind: "payment", sourceId: receiptId, amount: "20.00", bankAccountId: bank, date: today } as never) as unknown;
  const receiptTypes = () => listDocumentJournals(b, owner, [{ type: "receipt", id: receiptId }]).map((row) => row.source_type);
  assert.deepEqual(receiptTypes(), ["receipt", "customer_refund"]);
  party.voidCustomerRefund(b, owner, typeof refund === "string" ? refund : (refund as { id: string }).id);
  assert.deepEqual(receiptTypes(), ["receipt", "customer_refund", "customer_refund_void"]);
  // Every page's query runs, and finds nothing for a document that does not exist.
  for (const type of ["purchase_invoice", "sales_credit_note", "debit_note", "supplier_payment", "delivery_note", "goods_receipt", "stock_adjustment", "bank_transaction", "bank_transfer", "payslip", "pdc", "fx_revaluation"]) {
    assert.deepEqual(listDocumentJournals(b, owner, [{ type, id: "none" }]), [], type);
  }
});

test("base currency decimals apply: three in KWD, none in JPY", () => {
  for (const [currency, good, bad] of [["KWD", "1.005", "1.0005"], ["JPY", "100", "100.5"]]) {
    const other = createBusiness({ name: `Journals ${currency}`, country: "United Arab Emirates", currency, financialYearStartMonth: 1 }, owner).id;
    const lines = (amount: string) => ({ date: today, lines: [{ accountId: "acct-operating-expenses-6000", debit: amount }, { accountId: "acct-equity-3000", credit: amount }] });
    const id = J.saveManualJournal(other, owner, lines(good) as never, "post");
    assert.equal(J.manualJournalToInput(J.getManualJournal(other, owner, id)!).lines[0].debit, good, currency);
    assert.throws(() => J.saveManualJournal(other, owner, lines(bad) as never, "post"), /decimal|whole number/, currency);
  }
});

test("v87 on a v86 database: the period column, and statements start on the invoice's own template", async () => {
  const { businessMigrations, migrateVatClearingAndStatementTemplates } = await import("../../src/core/db/business-migrations");
  assert.ok(businessMigrations.some((migration) => migration.version === 87));
  const db = new Database(":memory:");
  migrateBusinessDatabase(db, "fresh");
  const now = new Date().toISOString();
  db.exec("DROP INDEX manual_journal_vat_period_idx; ALTER TABLE manual_journals DROP COLUMN vat_period_id;");
  const template = db.prepare("INSERT INTO document_templates (id, name, is_builtin, document_types, settings_json, created_at, updated_at) VALUES (?, ?, 0, ?, '{}', ?, ?)");
  template.run("all", "Brand", "[]", now, now);
  template.run("invoices", "Invoices only", '["sales-invoice"]', now, now);
  const setDefault = (id: string) => db.prepare("INSERT INTO document_template_defaults (document_type, template_id, updated_at) VALUES ('sales-invoice', ?, ?) ON CONFLICT(document_type) DO UPDATE SET template_id = excluded.template_id").run(id, now);
  const statements = () => db.prepare("SELECT document_type, template_id FROM document_template_defaults WHERE document_type LIKE '%-statement' ORDER BY 1").raw().all();
  setDefault("invoices");
  migrateVatClearingAndStatementTemplates(db);
  assert.deepEqual(statements(), [], "a template for invoices only is not offered on statements");
  setDefault("all");
  migrateVatClearingAndStatementTemplates(db);
  migrateVatClearingAndStatementTemplates(db);
  assert.deepEqual(statements(), [["customer-statement", "all"], ["supplier-statement", "all"]]);
  assert.ok(db.prepare("SELECT 1 FROM pragma_table_info('manual_journals') WHERE name = 'vat_period_id'").get());
  db.close();
});

test("v85 on a v84 database: adds the tables, and another prefix when MJ- is taken", () => {
  for (const [journalPrefix, expected] of [["JE-", "MJ-"], ["mj-", "MJE-"]]) {
    const db = new Database(":memory:");
    migrateBusinessDatabase(db, "fresh");
    const now = new Date().toISOString();
    if (!db.prepare("SELECT 1 FROM business_accounting_settings").get()) assert.fail("baseline seeds the settings row");
    db.exec(`
      DROP TABLE manual_journal_lines; DROP TABLE manual_journals;
      ALTER TABLE business_accounting_settings DROP COLUMN manual_journal_prefix;
      ALTER TABLE business_accounting_settings DROP COLUMN manual_journal_next_number;
      ALTER TABLE business_accounting_settings DROP COLUMN manual_journal_padding;
      DELETE FROM schema_migrations WHERE version >= 85;
    `);
    db.prepare("UPDATE business_accounting_settings SET journal_prefix = ?, updated_at = ?").run(journalPrefix, now);
    migrateBusinessDatabase(db, "v84");
    const row = db.prepare("SELECT manual_journal_prefix AS prefix, manual_journal_next_number AS next, manual_journal_padding AS padding FROM business_accounting_settings").get();
    assert.deepEqual(row, { prefix: expected, next: 1, padding: 4 });
    assert.ok(db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'trigger' AND name = 'manual_journals_posted_undeletable'").get());
    assert.deepEqual(db.pragma("foreign_key_check"), []);
    db.close();
  }
});
