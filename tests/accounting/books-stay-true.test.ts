import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";

// The books can't be bent by accident: lines go only to accounts the form of
// their document offers, opening balances and accounts keep what stands on
// them, what is bought to keep is an asset in every report, and an entry names
// the document it comes from.

Object.assign(process.env, { ERP_DATA_DIR: mkdtempSync(path.join(tmpdir(), "modern-erp-books-stay-true-")), BETTER_AUTH_SECRET: "books-stay-true-test-secret-0123456789", NODE_ENV: "test" });

const { seedDemoData } = await import("../../src/core/db/seed");
const { createBusiness } = await import("../../src/core/businesses/business-service");
const { getBusinessDb, closeAllBusinessConnections } = await import("../../src/core/db/business");
const { reconcileBusinessDatabase } = await import("../../src/core/db/reconciliation");
const A = await import("../../src/modules/accounting/services/account-service");
const { createAccountGroup } = await import("../../src/modules/accounting/services/account-group-service");
const F = await import("../../src/modules/accounting/services/find-and-recode-service");
const O = await import("../../src/modules/accounting/services/opening-balances-service");
const J = await import("../../src/modules/accounting/services/manual-journal-service");
const { getJournalEntry } = await import("../../src/modules/accounting/services/journal-query-service");
const { journalSourceHref } = await import("../../src/modules/accounting/journal-source");
const { openableLinks } = await import("../../src/modules/accounting/services/source-links");
const { stillOnAccount } = await import("../../src/modules/accounting/chart-layout");
const { capabilitiesForPreset } = await import("../../src/core/permissions/permission-presets");
const { moduleKeys } = await import("../../src/core/permissions/module-access");
const { createAndAddBusinessUser } = await import("../../src/core/permissions/membership-service");
const { createCustomer } = await import("../../src/modules/customers/customer-service");
const { createSupplier } = await import("../../src/modules/suppliers/supplier-service");
const { createProject, getProject } = await import("../../src/modules/projects/project-service");
const { saveInventoryItem } = await import("../../src/modules/inventory/inventory-item-service");
const { createInvoice } = await import("../../src/modules/sales-invoices/invoice-service");
const bills = await import("../../src/modules/purchase-invoices/purchase-invoice-service");
const { saveDebitNote } = await import("../../src/modules/debit-notes/debit-note-service");
const { createSupplierPayment } = await import("../../src/modules/supplier-payments/supplier-payment-service");
const { saveBankAccount } = await import("../../src/modules/banking/bank-account-service");
const { saveBankTransaction } = await import("../../src/modules/banking/bank-transaction-service");
const { getBankTransactionHistory } = await import("../../src/modules/banking/banking-report-service");
const { getComparativeBalanceSheet, getGeneralLedger, getProfitAndLoss, getTrialBalance } = await import("../../src/modules/reports/report-service");
const { getTradeByParty } = await import("../../src/modules/reports/trade-report-service");
const { getCashFlowStatement } = await import("../../src/modules/reports/cash-flow-statement-service");
const { getReportDrilldown } = await import("../../src/modules/reports/drilldown-service");
const { saveEmployee } = await import("../../src/modules/payroll/services/employee-service");
const { getPayrollMonth, savePayrollMonth } = await import("../../src/modules/payroll/services/payroll-month-service");
const { paySalaries, getSalaryPayment, saveSalaryPayment } = await import("../../src/modules/payroll/services/salary-payment-service");
const advances = await import("../../src/modules/payroll/services/advance-service");
const { periodEnd } = await import("../../src/modules/payroll/payroll-periods");

const u = (await seedDemoData()).admin.id;
test.after(closeAllBusinessConnections);

const [FIXED, SALES, OTHER_INCOME, COSTS, OPERATING, EQUITY, VAT_IN, VAT_OUT, STOCK] = ["acct-fixed-assets-1500", "acct-sales-4000", "acct-other-income-4100", "acct-purchases-6100", "acct-operating-expenses-6000", "acct-equity-3000", "acct-input-vat-2110", "acct-vat-payable-2100", "acct-inventory-1210"];
const VAT = "tax-uae-vat-5";
const DAY = "2026-03-10";
const YEAR = { dateFrom: "2026-01-01", dateTo: "2026-12-31" };
const idOf = (value: unknown) => (typeof value === "string" ? value : (value as { id: string }).id);

let made = 0;
function books() {
  const b = createBusiness({ name: `Books ${++made} LLC`, country: "United Arab Emirates", currency: "AED", financialYearStartMonth: 1 }, u).id;
  const { sqlite } = getBusinessDb(b, u);
  const pluck = <T>(sql: string, ...params: unknown[]) => sqlite.prepare(sql).pluck().get(...params) as T;
  const bankId = idOf(saveBankAccount(b, u, { name: "Main Bank", currencyCode: "AED", isActive: true } as never));
  const bank = pluck<string>("SELECT ledger_account_id FROM bank_accounts WHERE id = ?", bankId);
  const supplier = idOf(createSupplier(b, u, { name: "Tools & Vans" } as never));
  const customer = idOf(createCustomer(b, u, { name: "Client" } as never));
  let number = 0;
  type Line = { accountId?: string; amount: string; taxCodeId?: string; projectId?: string; itemId?: string };
  const lines = (rows: Line[], field: "expenseAccountId" | "salesAccountId") => rows.map(({ accountId, amount, taxCodeId = VAT, ...row }) => ({ description: "Goods", quantity: "1", unitPrice: amount, discountType: "none", discountValue: "0", taxCodeId, [field]: accountId ?? (field === "salesAccountId" ? SALES : COSTS), ...row }));
  const bill = (rows: Line[], extra: object = {}, id?: string) =>
    idOf(bills.savePurchaseInvoice(b, u, { supplierId: supplier, supplierInvoiceNumber: `S-${++number}`, invoiceDate: DAY, taxDate: DAY, dueDate: DAY, currencyCode: "AED", lines: lines(rows, "expenseAccountId"), ...extra } as never, "post", id));
  const sale = (rows: Line[]) => idOf(createInvoice(b, u, { customerId: customer, invoiceDate: DAY, taxDate: DAY, dueDate: DAY, currencyCode: "AED", lines: lines(rows, "salesAccountId") } as never, "post"));
  const paidOut = (accountId: string, amount: string) => idOf(saveBankTransaction(b, u, { bankAccountId: bankId, date: DAY, type: "money_out", description: "Petrol", lines: [{ accountId, taxCodeId: pluck<string>("SELECT id FROM tax_codes WHERE vat_category = 'out_of_scope' LIMIT 1"), projectId: "", description: "Petrol", amount }] } as never, "post"));
  /** Debit less credit. */
  const balance = (accountId: string) => pluck<number>("SELECT COALESCE(SUM(jl.debit_minor - jl.credit_minor), 0) FROM journal_lines jl INNER JOIN journal_entries je ON je.id = jl.journal_entry_id AND je.status = 'posted' WHERE jl.account_id = ?", accountId);
  const agrees = () => {
    const trial = getTrialBalance(b, u);
    assert.equal(trial.debitMinor, trial.creditMinor);
    const sheet = getComparativeBalanceSheet(b, u, [{ label: "now" }]);
    const total = (type: string) => sheet.accounts.filter((line) => line.type === type).reduce((sum, line) => sum + line.amountsMinor[0], 0);
    assert.equal(total("asset"), total("liability") + total("equity") + sheet.retainedEarningsMinor[0]);
    assert.ok(Object.values(reconcileBusinessDatabase(sqlite)).every((count) => count === 0), JSON.stringify(reconcileBusinessDatabase(sqlite)));
    const history = getBankTransactionHistory(b, u, bankId);
    assert.equal(history.at(-1)?.balance_minor ?? 0, balance(bank), "the bank's register is its ledger");
  };
  return { b, sqlite, pluck, bankId, bank, supplier, customer, bill, sale, paidOut, balance, agrees, lines };
}
type Books = ReturnType<typeof books>;

type RecodableLine = ReturnType<typeof F.findRecodableLines>[number];
const recode = ({ b }: Books, lines: RecodableLine[], targetAccountId: string) =>
  F.recodeSelectedLines(b, u, { lines: lines.map(({ lineId, sourceId, sourceType }) => ({ lineId, sourceId, sourceType })), action: { type: "account", targetAccountId } });

test("find & recode offers what each document's own form allows, and refuses the rest without a trace", () => {
  const x = books();
  x.bill([{ amount: "3110" }]);
  x.sale([{ amount: "9500" }]);
  x.paidOut(OPERATING, "200");
  const depreciation = A.createAccount(x.b, u, { name: "Depreciation", groupId: "grp-operating-expenses" });
  J.saveManualJournal(x.b, u, { date: DAY, lines: [{ accountId: depreciation, debit: "10" }, { accountId: FIXED, credit: "10" }] } as never, "post");
  const lines = F.findRecodableLines(x.b, u, {});
  const of = (kind: string) => lines.filter((line) => line.sourceType === kind);
  const accounts = F.listRecodeAccounts(x.b, u);
  const fits = (kind: RecodableLine["sourceType"]) => new Set(accounts.filter((account) => account.fits.includes(kind)).map((account) => account.id));
  const CASH = "acct-cash-1000";
  const everything = accounts.map((account) => account.id);

  for (const id of [x.bank, CASH, VAT_IN, VAT_OUT, STOCK, EQUITY, "acct-ar-1100", "acct-ap-2000", "acct-payroll-payable-2200", "acct-employee-advances-1220", "acct-pdc-receivable-1120", SALES]) assert.equal(fits("purchase_invoice").has(id), false, id);
  for (const id of [FIXED, COSTS, OPERATING, "acct-current-assets-1200"]) assert.equal(fits("purchase_invoice").has(id), true, id);
  assert.deepEqual([...fits("sales_invoice")].sort(), everything.filter((id) => x.pluck("SELECT type FROM accounts WHERE id = ?", id) === "income").sort());
  for (const id of [x.bank, CASH, "acct-ar-1100", "acct-ap-2000"]) assert.equal(fits("bank_transaction").has(id), false, id);
  for (const id of [EQUITY, FIXED, VAT_OUT]) assert.equal(fits("bank_transaction").has(id), true, `${id}: owner's money, a van, VAT paid`);
  assert.equal(fits("manual_journal").has(x.bank), false);

  // What isn't offered is refused, for every account and kind, and nothing moves.
  const snapshot = () => JSON.stringify([x.sqlite.prepare("SELECT * FROM journal_entries").all(), x.sqlite.prepare("SELECT * FROM journal_lines").all(), x.sqlite.prepare("SELECT updated_at FROM purchase_invoices").all()]);
  const before = snapshot();
  for (const kind of ["sales_invoice", "purchase_invoice", "bank_transaction", "manual_journal"] as const) {
    for (const id of everything.filter((account) => !fits(kind).has(account))) assert.throws(() => recode(x, of(kind).slice(0, 1), id), /can't be used|inactive/, `${kind} ${id}`);
  }
  assert.throws(() => recode(x, of("purchase_invoice"), x.bank), /^Error: Main Bank can't be used on a purchase invoice\. Choose a cost or an asset account\.$/);
  assert.throws(() => recode(x, of("bank_transaction"), CASH), /^Error: Cash can't be used on a bank transaction\. Use a transfer\.$/);
  // One line that doesn't fit holds back all of them.
  assert.throws(() => recode(x, [...of("purchase_invoice"), ...of("sales_invoice")], OPERATING), /on a sales invoice/);
  assert.equal(snapshot(), before);

  // What is offered works, the bank stays where it is and the bill can still be edited.
  const bank = x.balance(x.bank);
  recode(x, of("purchase_invoice"), FIXED);
  recode(x, of("sales_invoice"), OTHER_INCOME);
  recode(x, of("bank_transaction"), COSTS);
  assert.equal(x.balance(x.bank), bank);
  assert.equal(x.balance(FIXED), 311_000 - 1_000);
  x.agrees();
  const [line] = of("purchase_invoice");
  x.bill([{ accountId: FIXED, amount: "3110" }], { reference: "edited" }, line.sourceId);
  assert.equal(x.balance(FIXED), 310_000);
  x.agrees();
});

test("the account of an item comes from the item: its line can't be recoded", () => {
  const x = books();
  const item = idOf(saveInventoryItem(x.b, u, { trackStock: true, sku: "PUMP", name: "Pump", unitId: x.pluck<string>("SELECT id FROM units_of_measure LIMIT 1"), salesPrice: "20", purchasePrice: "10", salesAccountId: SALES, inventoryAssetAccountId: STOCK, costOfSalesAccountId: "acct-cost-sales-5000", isActive: true } as never));
  x.bill([{ amount: "10", itemId: item }, { amount: "5" }]);
  const lines = F.findRecodableLines(x.b, u, {});
  assert.deepEqual(lines.map((line) => line.isStock).sort(), [false, true]);
  assert.throws(() => recode(x, lines, OPERATING), /Pump on \S+ is an item, so its account comes from the item/);
  recode(x, lines.filter((line) => !line.isStock), OPERATING);
  assert.equal(x.balance(OPERATING), 500);
  assert.equal(x.balance(STOCK), 1000);
  x.agrees();
});

test("saving the opening balances keeps an account that is inactive or not sent; an asset, debt or owner's money can't be switched off while it stands", () => {
  const x = books();
  const van = A.createAccount(x.b, u, { name: "Van", groupId: "grp-fixed-assets" });
  O.saveOpeningBalances(x.b, u, "2025-12-31", [{ accountId: FIXED, debitMinor: 4_500_000, creditMinor: 0 }, { accountId: x.bank, debitMinor: 2_600_000, creditMinor: 0 }]);
  const off = (id: string, name: string, groupId: string) => A.updateAccount(x.b, u, id, { name, groupId, isActive: false });
  assert.throws(() => off(FIXED, "Fixed Assets", "grp-fixed-assets"), (error: Error) => /^Fixed Assets still has AED 45,000\.00\./.test(error.message.replace(/\u00a0/g, " ")));
  off(van, "Van", "grp-fixed-assets");
  assert.equal(x.pluck("SELECT is_active FROM accounts WHERE id = ?", van), 0, "with nothing on it");
  // One that was switched off before this was refused.
  x.sqlite.prepare("UPDATE accounts SET is_active = 0 WHERE id = ?").run(FIXED);
  const shown = O.getOpeningBalances(x.b, u);
  const fixed = shown.accounts.find((account) => account.accountId === FIXED)!;
  assert.deepEqual([fixed.debitMinor, fixed.isActive], [4_500_000, false]);
  assert.equal(shown.accounts.some((account) => account.accountId === van), false, "an inactive account with nothing on it isn't listed");
  const sent = shown.accounts.map(({ accountId, debitMinor, creditMinor }) => ({ accountId, debitMinor: accountId === x.bank ? 2_650_000 : debitMinor, creditMinor }));
  O.saveOpeningBalances(x.b, u, "2025-12-31", sent);
  assert.equal(x.balance(FIXED), 4_500_000);
  assert.equal(x.balance(x.bank), 2_650_000);
  // A page opened before, which doesn't know the account.
  O.saveOpeningBalances(x.b, u, "2025-12-31", sent.filter((line) => line.accountId !== FIXED));
  assert.equal(x.balance(FIXED), 4_500_000);
  assert.equal(x.balance("acct-opening-balance-equity"), -7_150_000);
  x.agrees();
  // Zero takes it out, and then it can be switched off.
  O.saveOpeningBalances(x.b, u, "2025-12-31", [{ accountId: FIXED, debitMinor: 0, creditMinor: 0 }]);
  assert.equal(x.balance(FIXED), 0);
  x.agrees();
  const [entry] = x.sqlite.prepare("SELECT id, description, source_type, source_id FROM journal_entries WHERE source_type = 'opening_balance'").all() as { id: string; description: string; source_type: string; source_id: string }[];
  assert.equal(entry.description, "Opening balances, 31 Dec 2025");
  assert.equal(journalSourceHref(x.b, entry.source_type, entry.source_id), `/b/${x.b}/settings/opening-balances`);
  // A cost is what happened in a year, not something still there.
  x.bill([{ accountId: OPERATING, amount: "100" }]);
  off(OPERATING, "Operating Expenses", "grp-operating-expenses");
  // A debt is said as a debt.
  const loan = A.createAccount(x.b, u, { name: "Loan", groupId: "grp-current-liabilities" });
  J.saveManualJournal(x.b, u, { date: DAY, lines: [{ accountId: COSTS, debit: "70" }, { accountId: loan, credit: "70" }] } as never, "post");
  assert.throws(() => off(loan, "Loan", "grp-current-liabilities"), /Loan still has AED.70\.00/);
});

test("a van on a purchase invoice is an asset in the ledger and in every report, and a debit note takes it back", () => {
  const x = books();
  const project = createProject(x.b, u, { name: "Tower", code: "T", customerId: "", status: "active" } as never);
  const offered = A.getPurchaseAccountOptions(x.b, u);
  assert.equal(offered[0].id, COSTS, "the default first");
  assert.equal(offered.find((account) => account.id === FIXED)?.group, "Fixed assets");
  const firstAsset = offered.findIndex((account) => account.group);
  assert.ok(offered.slice(0, firstAsset).every((account) => x.pluck("SELECT type FROM accounts WHERE id = ?", account.id) === "expense") && offered.slice(firstAsset).every((account) => account.group), "costs, then assets");
  for (const id of [x.bank, VAT_IN, STOCK, "acct-realized-fx-loss-6200", "acct-inventory-adjustment-5010"]) assert.equal(offered.some((account) => account.id === id), false, id);

  const van = x.bill([{ accountId: FIXED, amount: "80000", projectId: project }, { accountId: OPERATING, amount: "1000", projectId: project }]);
  assert.deepEqual([FIXED, OPERATING, VAT_IN, "acct-ap-2000"].map(x.balance), [8_000_000, 100_000, 405_000, -8_505_000]);
  for (const id of [x.bank, VAT_IN, STOCK, EQUITY, SALES, "acct-pdc-receivable-1120", "acct-employee-advances-1220"]) assert.throws(() => x.bill([{ accountId: id, amount: "1" }]), /Line 1: choose an account\./, id);

  // Purchases by supplier: all of it is bought; the check names what isn't a cost.
  const trade = getTradeByParty(x.b, u, "purchases", YEAR);
  assert.equal(trade.totals.afterMinor, 8_100_000);
  assert.equal(trade.check!.rows.find((row) => row.label === "Stock and other balance sheet accounts")!.amountMinor, -8_000_000);
  assert.equal(trade.check!.total.amountMinor, 100_000);
  const cost = (basis: "accrual" | "cash") => getProfitAndLoss(x.b, u, YEAR.dateFrom, YEAR.dateTo, basis).filter((row) => row.type === "expense").reduce((sum, row) => sum + row.net_minor, 0);
  assert.equal(cost("accrual"), 100_000);
  assert.equal(cost("cash"), 0);
  // The project's costs are costs.
  assert.equal(getProject(x.b, u, project)!.costMinor, 100_000);
  createSupplierPayment(x.b, u, { supplierId: x.supplier, purchaseInvoiceId: van, date: DAY, bankAccountId: x.bank, amount: "85050" } as never);
  assert.equal(cost("cash"), 100_000);
  const cash = getCashFlowStatement(x.b, u, YEAR);
  assert.equal(cash.closingMinor, -8_505_000);
  assert.deepEqual(cash.sections.flatMap((section) => section.lines).map((line) => [line.name, line.amountMinor]), [["Paid to suppliers", -8_505_000]]);
  x.agrees();

  saveDebitNote(x.b, u, { supplierId: x.supplier, purchaseInvoiceId: van, date: DAY, reason: "Returned", currencyCode: "AED", lines: x.lines([{ accountId: FIXED, amount: "80000", projectId: project }], "expenseAccountId") } as never, "post");
  assert.equal(x.balance(FIXED), 0);
  assert.equal(x.balance(VAT_IN), 5_000);
  assert.equal(getTradeByParty(x.b, u, "purchases", YEAR).totals.afterMinor, 100_000);
  x.agrees();

  // Tax inclusive, and an asset account made inactive since stays on the bill it is on.
  const laptop = A.createAccount(x.b, u, { name: "Laptops", groupId: "grp-fixed-assets" });
  const inclusive = x.bill([{ accountId: laptop, amount: "3150" }], { amountsIncludeTax: true });
  assert.equal(x.balance(laptop), 300_000);
  x.sqlite.prepare("UPDATE accounts SET is_active = 0 WHERE id = ?").run(laptop);
  x.bill([{ accountId: laptop, amount: "3150" }], { amountsIncludeTax: true, reference: "text" }, inclusive);
  assert.equal(x.balance(laptop), 300_000);
  assert.throws(() => x.bill([{ accountId: laptop, amount: "1" }]), /Laptops is inactive/);
  assert.equal(A.getPurchaseAccountOptions(x.b, u, [laptop]).at(-1)?.id, laptop);
});

test("one name, one account: whatever the capitals and spaces, active or not; doubles from before stay", () => {
  const x = books();
  const rent = A.createAccount(x.b, u, { name: "Shop rent", groupId: "grp-operating-expenses" });
  assert.throws(() => A.createAccount(x.b, u, { name: " shop  RENT ", groupId: "grp-other-income" }), /^Error: Expenses already has an account called "Shop rent"\.$/);
  A.updateAccount(x.b, u, rent, { name: "Shop rent", groupId: "grp-operating-expenses", isActive: false });
  assert.throws(() => A.createAccount(x.b, u, { name: "Shop rent", groupId: "grp-operating-expenses" }), /but it is inactive\. Activate it instead\./);
  const other = A.createAccount(x.b, u, { name: "Rent", groupId: "grp-operating-expenses" });
  assert.throws(() => A.updateAccount(x.b, u, other, { name: "SHOP RENT", groupId: "grp-operating-expenses", isActive: true }), /already has an account/);
  A.updateAccount(x.b, u, other, { name: "RENT", groupId: "grp-operating-expenses", isActive: true });
  // A double from before can be moved and written differently, and given a name of its own.
  x.sqlite.prepare("UPDATE accounts SET name = 'shop  RENT' WHERE id = ?").run(other);
  A.updateAccount(x.b, u, other, { name: "Shop Rent", groupId: "grp-other-expenses", isActive: true });
  A.updateAccount(x.b, u, other, { name: "Office rent", groupId: "grp-other-expenses", isActive: true });
  // The ledger behind a bank account is made by the app: it takes a name that is free.
  const adcb = idOf(saveBankAccount(x.b, u, { name: "Office rent", currencyCode: "AED", isActive: true } as never));
  assert.equal(x.pluck("SELECT a.name FROM accounts a INNER JOIN bank_accounts ba ON ba.ledger_account_id = a.id WHERE ba.id = ?", adcb), "Office rent (2)");
  // It follows the bank account's name, with and without a number; one named by hand stays.
  const rename = (name: string) => {
    saveBankAccount(x.b, u, { name, currencyCode: "AED", isActive: true } as never, adcb);
    return x.pluck<string>("SELECT a.name FROM accounts a INNER JOIN bank_accounts ba ON ba.ledger_account_id = a.id WHERE ba.id = ?", adcb);
  };
  assert.deepEqual(["Mashreq", "Office rent", "Office rent", "Shop rent", "Mashreq"].map(rename), ["Mashreq", "Office rent (2)", "Office rent (2)", "Shop rent (2)", "Mashreq"]);
  x.sqlite.prepare("UPDATE accounts SET name = 'Mashreq (old)' WHERE name = 'Mashreq'").run();
  assert.equal(rename("ADCB"), "Mashreq (old)");
  createAccountGroup(x.b, u, { name: "Shops", section: "expense" });
  assert.throws(() => createAccountGroup(x.b, u, { name: "SHOPS ", section: "expense" }), /already has a group called "Shops"/);
});

test("an account in use says so before Delete is pressed; the account for the owner's money is built in", () => {
  const x = books();
  const rent = A.createAccount(x.b, u, { name: "Shop rent", groupId: "grp-operating-expenses" });
  const row = (id: string) => A.listAccountsWithBalances(x.b, u).find((account) => account.id === id)!;
  assert.equal(row(rent).inUse, null);
  x.bill([{ accountId: rent, amount: "10" }]);
  assert.equal(row(rent).inUse, "it has transactions");
  assert.throws(() => A.deleteAccount(x.b, u, rent), /Shop rent can't be deleted: it has transactions\. Make it inactive instead\./);
  assert.equal(row(EQUITY).isSystem, true);
  // With something on it, switching off isn't possible either, so it isn't offered.
  const van = A.createAccount(x.b, u, { name: "Van", groupId: "grp-fixed-assets" });
  x.bill([{ accountId: van, amount: "10" }]);
  const left = (id: string) => stillOnAccount(row(id), row(id).balanceMinor, "AED")?.replace(/\u00a0/g, " ") ?? null;
  assert.deepEqual([van, VAT_IN, "acct-ap-2000", rent, FIXED].map(left), ["Van still has AED 10.00. Move that to another account first.", "VAT Recoverable / Input VAT still has AED 1.00. Move that to another account first.", "Accounts Payable still has AED 21.00. Move that to another account first.", null, null]);
  assert.throws(() => A.deleteAccount(x.b, u, van), /it has transactions\. Van still has AED.10\.00\. Move that/);
  J.saveManualJournal(x.b, u, { date: DAY, lines: [{ accountId: FIXED, debit: "10" }, { accountId: van, credit: "10" }] } as never, "post");
  assert.equal(left(van), null);
  assert.throws(() => A.deleteAccount(x.b, u, van), /Make it inactive instead\./);
  assert.throws(() => A.deleteAccount(x.b, u, EQUITY), /built into the app/);
  A.updateAccount(x.b, u, EQUITY, { name: "Owner's capital", groupId: "grp-equity", isActive: false });
  assert.deepEqual([row(EQUITY).name, row(EQUITY).isActive], ["Owner's capital", true], "it can be renamed, not switched off");
  assert.throws(() => A.updateAccount(x.b, u, EQUITY, { name: "Owner's capital", groupId: "grp-current-liabilities", isActive: true }), /stays in Equity/);
});

test("the ledger links only to what a person may open", async () => {
  const x = books();
  O.saveOpeningBalances(x.b, u, "2025-12-31", [{ accountId: FIXED, debitMinor: 100, creditMinor: 0 }]);
  const member = async (preset: "accountant" | "sales" | "hr") => (await createAndAddBusinessUser(x.b, u, { name: preset, email: `${preset}@books.test`, password: "password123", role: "standard", capabilities: capabilitiesForPreset(preset, moduleKeys) } as never)).userId;
  const at = (path: string) => `/b/${x.b}/${path}`;
  const hrefs = (user: string) => {
    const links = openableLinks(x.b, user);
    return [links.source("opening_balance", "o"), links.source("payslip", "p"), links.source("employee_advance_repayment_void", "r"), links.source("receipt", "c"), links.source("sales_credit_note_allocation", "a"), links.source("purchase_invoice_amendment", "b:1"), links.source("fx_revaluation", "f"), links.entry("e"), links.source("unknown", "x")];
  };
  const all = [at("settings/opening-balances"), at("payroll/payslips/p"), at("sources/employee_advance_repayment_void/r"), at("sales/receipts/c"), at("sources/sales_credit_note_allocation/a"), at("purchases/invoices/b"), at("accounting/fx-revaluation?run=f"), at("accounting/journal/e"), null];
  const only = (...shown: number[]) => all.map((href, index) => (shown.includes(index) ? href : null));
  const accountant = await member("accountant");
  assert.deepEqual(hrefs(u), all);
  assert.deepEqual(hrefs(accountant), only(3, 4, 5, 6, 7));
  assert.deepEqual(hrefs(await member("sales")), only(3, 4));
  assert.deepEqual(hrefs(await member("hr")), only(1, 2));
  // The breakdown of a figure: the entry's own page instead.
  const [first] = getReportDrilldown(x.b, accountant, { kind: "account", accountId: FIXED }).rows;
  assert.match(first.href!, /accounting\/journal\//);
});

test("in a journal entry the bank, customers and suppliers are listed with what to use instead", () => {
  const x = books();
  const options = J.listJournalAccountOptions(x.b, u);
  const shown = (name: string) => options.find((account) => account.name === name || account.keywords?.includes(name));
  assert.equal(shown("Main Bank")!.hint, "Use a bank transaction or a transfer.");
  assert.equal(shown("Customers")!.hint, "Use a sales invoice, credit note or receipt.");
  assert.equal(shown("Suppliers")!.hint, "Use a purchase invoice, debit note or payment.");
  assert.equal(shown("Fixed Assets")!.hint, undefined);
  const firstHeld = options.findIndex((account) => account.hint);
  assert.ok(options.slice(firstHeld).every((account) => account.hint), "after those that can be chosen");
});

test("an entry of payroll names its document by its number, never what was typed; so do entries from before", () => {
  const x = books();
  const employee = saveEmployee(x.b, u, { name: "Zed", joiningDate: "2020-01-01", payItems: [{ itemId: "item-basic-salary", amountMinor: 500_000 }] } as never);
  const [payslip] = savePayrollMonth(x.b, u, { period: "2026-01", date: periodEnd("2026-01"), post: true, rows: getPayrollMonth(x.b, u, "2026-01").rows.map((row) => ({ employeeId: row.employeeId, netMinor: row.netMinor })) } as never).payslipIds;
  const [payment] = paySalaries(x.b, u, { date: "2026-02-01", reference: "Zed cash", groups: [{ bankAccountId: x.bankId, lines: [{ payslipId: payslip, amountMinor: 500_000 }] }] } as never);
  const advance = advances.saveAdvance(x.b, u, { employeeId: employee, date: "2026-02-05", amountMinor: 50_000, monthlyDeductionMinor: 10_000, deductFrom: "2026-03", bankAccountId: x.bankId, reference: "Zed loan" } as never, "post");
  advances.recordAdvanceRepayment(x.b, u, advance, { date: "2026-02-20", amountMinor: 5_000, bankAccountId: x.bankId, reference: "Zed back" } as never);
  const entry = (type: string) => getJournalEntry(x.b, u, x.pluck("SELECT id FROM journal_entries WHERE source_type = ?", type))!;
  const numbers = () => ["payslip", "salary_payment", "employee_advance", "employee_advance_repayment"].map((type) => entry(type).sourceNumber);
  const expected = [x.pluck("SELECT payslip_number FROM payslips"), x.pluck("SELECT payment_number FROM salary_payments"), "ADV-0001", "ADV-0001"];
  const nowhere = () => assert.doesNotMatch(JSON.stringify([
    getGeneralLedger(x.b, u, {} as never), getBankTransactionHistory(x.b, u, x.bankId), getReportDrilldown(x.b, u, { kind: "account", accountId: x.bank }), entry("salary_payment"), entry("employee_advance"),
  ]), /Zed/);
  assert.deepEqual(numbers(), expected);
  nowhere();
  assert.equal(x.pluck("SELECT COUNT(*) FROM journal_lines WHERE reference LIKE 'Zed%'"), 0);
  // The typed reference is on the document, and changing it is no change of the ledger.
  const record = getSalaryPayment(x.b, u, payment)!;
  assert.equal(record.payment.reference, "Zed cash");
  const entries = x.pluck("SELECT COUNT(*) FROM journal_entries");
  saveSalaryPayment(x.b, u, { id: payment, date: "2026-02-01", bankAccountId: x.bankId, reference: "Zed bank", lines: record.lines } as never, "post");
  assert.equal(getSalaryPayment(x.b, u, payment)!.payment.reference, "Zed bank");
  assert.equal(x.pluck("SELECT COUNT(*) FROM journal_entries"), entries);

  // As earlier releases posted them.
  x.sqlite.exec("UPDATE journal_lines SET reference = 'Zed typed' WHERE journal_entry_id IN (SELECT id FROM journal_entries WHERE source_type LIKE 'salary%' OR source_type LIKE 'employee_advance%')");
  x.sqlite.exec("UPDATE journal_lines SET reference = NULL WHERE journal_entry_id IN (SELECT id FROM journal_entries WHERE source_type = 'payslip')");
  assert.deepEqual(numbers(), expected);
  nowhere();
  assert.deepEqual(getBankTransactionHistory(x.b, u, x.bankId).map((row) => [row.number, row.reference]), [[expected[1], null], ["ADV-0001", null], ["ADV-0001", null]]);
});
