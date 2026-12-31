import assert from "node:assert/strict";
import test from "node:test";
import { addDaysIso } from "../../src/core/dates";
import { getBusinessTodayIso } from "../../src/core/format";

// The Overview's cards and the lists they open, the folded parts of chart and
// ledger, the names in a new business, and what the search finds for whom.

const { seedDemoData } = await import("../../src/core/db/seed");
const { getBusinessDb } = await import("../../src/core/db/business");
const { createBusiness } = await import("../../src/core/businesses/business-service");
const { createCustomer } = await import("../../src/modules/customers/customer-service");
const { createSupplier } = await import("../../src/modules/suppliers/supplier-service");
const { saveBankAccount } = await import("../../src/modules/banking/bank-account-service");
const { createAndAddBusinessUser } = await import("../../src/core/permissions/membership-service");
const { getEmptyCapabilities } = await import("../../src/core/permissions/module-access");
const invoices = await import("../../src/modules/sales-invoices/invoice-service");
const bills = await import("../../src/modules/purchase-invoices/purchase-invoice-service");
const { listDocuments } = await import("../../src/modules/documents/lists/document-list-sources");
const { journalListQuery } = await import("../../src/modules/accounting/journal-source");
const { saveManualJournal } = await import("../../src/modules/accounting/services/manual-journal-service");
const { listAccountsWithBalances } = await import("../../src/modules/accounting/services/account-service");
const { getTradeByParty } = await import("../../src/modules/reports/trade-report-service");
const { getUnreconciledStatementSummary } = await import("../../src/modules/reports/overview-metrics-service");
const reports = await import("../../src/modules/reports/report-service");
const { getSetupChecklist } = await import("../../src/modules/onboarding/setup-checklist-service");
const { searchBusiness } = await import("../../src/modules/search/search-service");

const u = (await seedDemoData()).admin.id;
const today = getBusinessTodayIso();
const idOf = (value: unknown) => (typeof value === "string" ? value : (value as { id: string }).id);
const b = createBusiness({ name: "Plain Words LLC", country: "United Arab Emirates", currency: "AED", financialYearStartMonth: 1 }, u).id;
const { sqlite } = getBusinessDb(b, u);
const names = () => new Map(sqlite.prepare("SELECT id, name FROM accounts").raw().all() as [string, string][]);
const unused = () => listAccountsWithBalances(b, u).filter((account) => account.unused).map(({ id }) => id);
const steps = () => Object.fromEntries(getSetupChecklist(b, u).steps.map((step) => [step.key, step.done]));

test("a new business: plain account names, accountants' own words kept, and what it doesn't use folded away", () => {
  const all = names();
  assert.deepEqual(["acct-vat-payable-2100", "acct-input-vat-2110", "acct-purchases-6100", "acct-ar-1100", "acct-ap-2000"].map((id) => all.get(id)),
    ["VAT charged on sales", "VAT paid on purchases", "Purchases", "Accounts Receivable", "Accounts Payable"]);
  assert.equal(new Set([...all.values()].map((name) => name.toLowerCase())).size, all.size, "no two alike");
  const folded = unused();
  for (const id of ["acct-pdc-receivable-1120", "acct-pdc-payable-2020", "acct-payroll-payable-2200", "acct-inventory-1210"]) assert.ok(folded.includes(id), id);
  for (const id of ["acct-sales-4000", "acct-purchases-6100", "acct-ar-1100", "acct-bank-1010"]) assert.ok(!folded.includes(id), id);
  assert.deepEqual(steps(), { company: false, bank: false, customer: false, invoice: false, email: false, logo: false });
});

const customerId = idOf(createCustomer(b, u, { name: "Falcon Cooling", isActive: true }));
const supplierId = idOf(createSupplier(b, u, { name: "Copper Pipes" } as never));
const line = (unitPrice: string, taxCodeId = "tax-uae-vat-5") => ({ description: "Work", quantity: "1", unitPrice, discount: "0", salesAccountId: "acct-sales-4000", expenseAccountId: "acct-purchases-6100", taxCodeId });
const invoice = (date: string, price: string, intent: "draft" | "post" = "post", amountsIncludeTax = false) =>
  idOf(invoices.createInvoice(b, u, { customerId, invoiceDate: date, dueDate: date, currencyCode: "AED", amountsIncludeTax, lines: [line(price)] } as never, intent));

test("Overview: Sales is the total of Sales by customer for the same days, before VAT; drafts, cancelled ones and other days don't count", () => {
  invoice(today, "1000");
  invoice(today, "105", "post", true);
  invoice(addDaysIso(today, -400), "70");
  invoice(today, "500", "draft");
  invoices.voidInvoice(b, u, invoice(today, "333"));
  const from = addDaysIso(today, -30);
  const metrics = invoices.getOverviewInvoiceMetrics(b, u, { from, to: today });
  assert.deepEqual([metrics.salesBaseMinor, metrics.salesCount], [110_000, 2]);
  assert.equal(getTradeByParty(b, u, "sales", { dateFrom: from, dateTo: today }).totals.afterMinor, metrics.salesBaseMinor);
  assert.equal(getTradeByParty(b, u, "sales", { dateFrom: "", dateTo: "" }).totals.afterMinor, invoices.getOverviewInvoiceMetrics(b, u, { from: "", to: "" }).salesBaseMinor);
  const open = invoices.listInvoices(b, u, { status: "unpaid" });
  assert.deepEqual([open.length, open.reduce((sum, row) => sum + row.baseBalanceMinor, 0)], [metrics.openCount, metrics.outstandingBaseMinor], "the list the card opens");
});

test("Overview: You owe is the open purchase invoices, whatever they are due", () => {
  const bill = (dueDate: string, price: string, number: string) => bills.savePurchaseInvoice(b, u, { supplierId, supplierInvoiceNumber: number, invoiceDate: today, dueDate, currencyCode: "AED", lines: [line(price)] } as never, "post");
  bill(today, "100", "A-1");
  bill(addDaysIso(today, 60), "200", "A-2");
  const owed = bills.getPayablesDueSummary(b, u, today, 7);
  const open = bills.listPurchaseInvoices(b, u, { status: "unpaid" });
  assert.deepEqual([owed.openCount, owed.openBaseMinor, owed.dueCount], [2, 31_500, 1]);
  assert.deepEqual([open.length, open.reduce((sum, row) => sum + row.balanceMinor, 0)], [2, 31_500]);
});

test("Overview: bank lines to check open on their account only when they are all on one", () => {
  assert.deepEqual(getUnreconciledStatementSummary(b, u), { count: 0, onlyAccountId: null });
});

test("the setup list reads every step with one question", () => {
  assert.deepEqual([steps().customer, steps().invoice, steps().bank, steps().logo], [true, true, false, false]);
  sqlite.prepare("UPDATE business_profile SET logo_url = '/logo.png', address_line_1 = 'Street 1'").run();
  assert.deepEqual([steps().logo, steps().company], [true, false], "the details wait for the VAT answer too");
});

test("the journal opens on one's own entries; all of them are one choice away", () => {
  const journal = (type: string) => listDocuments("journal", b, u, journalListQuery({ type, q: "", from: "", to: "", status: "", sort: "", dir: "desc", page: 1, pageSize: 50 } as never));
  assert.equal(journal("").total, 0);
  assert.ok(journal("all").total > 0);
  saveManualJournal(b, u, { date: today, narration: "Correction", lines: [{ accountId: "acct-purchases-6100", debit: "10", credit: "" }, { accountId: "acct-operating-expenses-6000", debit: "", credit: "10" }] } as never, "post");
  assert.deepEqual(journal("").rows.map((row) => row.description), ["Correction"]);
  assert.equal(journal("all").total, journal("").total + (sqlite.prepare("SELECT COUNT(*) FROM journal_entries WHERE source_type <> 'manual_journal'").pluck().get() as number));
});

test("ledger: an earlier version and the entry that took it back are folded, and the balance is the same", () => {
  const entry = sqlite.prepare("SELECT id, source_id FROM journal_entries WHERE source_type = 'sales_invoice' AND date = ? LIMIT 1").get(today) as { id: string; source_id: string };
  // As books from before v97 have it: the first version, taken back on its own day.
  for (const [type, sign] of [["sales_invoice_superseded", 1], ["sales_invoice_amendment", -1]] as const) {
    sqlite.prepare(`INSERT INTO journal_entries SELECT ${columnsOf("journal_entries", { id: "@id", entry_number: "@number", source_type: "@type", source_id: "@source" })} FROM journal_entries WHERE id = @from`)
      .run({ id: `x-${type}`, number: `X-${type}`, type, source: `${entry.source_id}:${type}`, from: entry.id });
    sqlite.prepare(`INSERT INTO journal_lines SELECT ${columnsOf("journal_lines", { id: `'x-${type}-' || id`, journal_entry_id: "@id", debit_minor: sign > 0 ? "debit_minor" : "credit_minor", credit_minor: sign > 0 ? "credit_minor" : "debit_minor" })} FROM journal_lines WHERE journal_entry_id = @from`)
      .run({ id: `x-${type}`, from: entry.id });
  }
  assert.equal(reports.hasEarlierVersions(b, u), true);
  const [folded, everything] = [undefined, "1"].map((earlier) => reports.getLedgerByAccount(b, u, { earlier }));
  const lines = (accounts: typeof folded) => accounts.flatMap((account) => account.entries.map((row) => row.source_type)).filter((type) => /superseded|amendment/.test(type)).length;
  assert.equal(lines(folded), 0);
  assert.ok(lines(everything) > 0);
  assert.deepEqual(folded.map(({ id, closingMinor }) => [id, closingMinor]), everything.map(({ id, closingMinor }) => [id, closingMinor]));
  // Half of a pair changes a balance, so it is shown.
  sqlite.prepare("DELETE FROM journal_lines WHERE journal_entry_id = 'x-sales_invoice_amendment'").run();
  assert.ok(lines(reports.getLedgerByAccount(b, u, {})) > 0);
  sqlite.prepare("DELETE FROM journal_lines WHERE journal_entry_id LIKE 'x-%'").run();
  sqlite.prepare("DELETE FROM journal_entries WHERE id LIKE 'x-%'").run();
});

function columnsOf(table: string, replaced: Record<string, string>) {
  return (sqlite.prepare(`SELECT name FROM pragma_table_info('${table}')`).pluck().all() as string[]).map((name) => replaced[name] ?? name).join(", ");
}

test("search finds an account by name, bank and IBAN for whoever may open the bank, never the owner's own money", async () => {
  saveBankAccount(b, u, { name: "Main Current", bankName: "Creek Bank", iban: "AE070331234567890123456", currencyCode: "AED", isActive: true } as never);
  const found = (userId: string, text: string) => searchBusiness(b, userId, text).filter((row) => row.kind === "Account").map((row) => row.label);
  for (const text of ["main curr", "creek", "AE0703312345"]) assert.deepEqual(found(u, text), ["Main Current"], text);
  assert.deepEqual(found(u, "own money"), []);
  const seller = (await createAndAddBusinessUser(b, u, { name: "Seller", email: "seller@words.test", password: "password12345", role: "standard", capabilities: { ...getEmptyCapabilities(), sales: ["view"] } } as never)).userId;
  assert.deepEqual(found(seller, "main curr"), []);
  assert.ok(searchBusiness(b, seller, "falcon").some((row) => row.kind === "Customer"));
});

test("a question for a keystroke, not one for every kind", () => {
  const statement = Object.getPrototypeOf(sqlite.prepare("SELECT 1")) as { all: (...args: unknown[]) => unknown };
  const { all } = statement;
  let asked = 0;
  statement.all = function (this: unknown, ...args: unknown[]) { asked += 1; return all.apply(this, args); };
  try { searchBusiness(b, u, "0001"); } finally { statement.all = all; }
  assert.ok(asked > 0 && asked < 20, `${asked} questions; before there were 28 kinds and as many`);
});
