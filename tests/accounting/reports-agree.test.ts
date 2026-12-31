import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { setOtherCurrencies } from "../support/other-currencies";

Object.assign(process.env, {
  ERP_DATA_DIR: mkdtempSync(path.join(tmpdir(), "modern-erp-agree-")),
  BETTER_AUTH_SECRET: "reports-agree-secret",
  NODE_ENV: "test",
});

// The same figure on every report that shows it, on the screen, in the PDF and in the CSV.

const { seedDemoData } = await import("../../src/core/db/seed");
const { createBusiness } = await import("../../src/core/businesses/business-service");
const { getBusinessDb } = await import("../../src/core/db/business");
const { formatAmount, getBusinessTodayIso } = await import("../../src/core/format");
const { addDaysIso } = await import("../../src/core/dates");
const { financialYearOf } = await import("../../src/core/financial-year");
const { listAccountsWithBalances } = await import("../../src/modules/accounting/services/account-service");
const { saveCurrency, saveExchangeRate } = await import("../../src/modules/currency/exchange-rate");
const { createCustomer } = await import("../../src/modules/customers/customer-service");
const { createSupplier } = await import("../../src/modules/suppliers/supplier-service");
const { createProject } = await import("../../src/modules/projects/project-service");
const { getProjectProfitability } = await import("../../src/modules/projects/project-view-service");
const invoices = await import("../../src/modules/sales-invoices/invoice-service");
const orders = await import("../../src/modules/sales-orders/sales-order-service");
const { savePurchaseInvoice } = await import("../../src/modules/purchase-invoices/purchase-invoice-service");
const { saveDebitNote } = await import("../../src/modules/debit-notes/debit-note-service");
const { createReceipt, voidReceipt } = await import("../../src/modules/receipts/receipt-service");
const { createSupplierPayment } = await import("../../src/modules/supplier-payments/supplier-payment-service");
const { saveBankAccount, listBankAccounts } = await import("../../src/modules/banking/bank-account-service");
const { saveBankTransaction } = await import("../../src/modules/banking/bank-transaction-service");
const { bankReportFilters, listBankEntries } = await import("../../src/modules/banking/bank-entries");
const { saveInventoryItem } = await import("../../src/modules/inventory/inventory-item-service");
const { setFinancialLockDate } = await import("../../src/modules/accounting/services/financial-lock-service");
const fx = await import("../../src/modules/accounting/services/fx-revaluation-service");
const { agingByParty, getPayablesAging, getReceivablesAging } = await import("../../src/modules/reports/aging-service");
const { getCashFlowForecast } = await import("../../src/modules/reports/cash-flow-forecast-service");
const { getCashFlowStatement } = await import("../../src/modules/reports/cash-flow-statement-service");
const { countLaterEntries } = await import("../../src/modules/reports/later-entries");
const reports = await import("../../src/modules/reports/report-service");
const { getReportDrilldown } = await import("../../src/modules/reports/drilldown-service");
const { REPORT_PRINTS } = await import("../../src/modules/reports/report-prints");
const { reportCsv } = await import("../../src/modules/reports/report-export");
const { getSalesByItem, getTradeByParty } = await import("../../src/modules/reports/trade-report-service");
const { getSupplierStatement } = await import("../../src/modules/reports/supplier-statement-service");

const user = (await seedDemoData()).admin.id;
const today = getBusinessTodayIso();
const ago = (days: number) => addDaysIso(today, -days);
const ahead = (days: number) => addDaysIso(today, days);
const SALES = "acct-sales-4000", PURCHASES = "acct-purchases-6100", VAT_SALES = "tax-uae-vat-5", OUT = "tax-out-of-scope";
const idOf = (made: unknown) => (typeof made === "string" ? made : (made as { id: string }).id);

function setUp(name: string, financialYearStartMonth = 1) {
  const b = createBusiness({ name, country: "United Arab Emirates", currency: "AED", financialYearStartMonth }, user).id;
  const { sqlite } = getBusinessDb(b, user);
  setOtherCurrencies(sqlite);
  sqlite.prepare("UPDATE business_tax_settings SET vat_registered = 1, default_supply_emirate = 'dubai'").run();
  const bankOf = (label: string, currencyCode: string) => {
    const id = idOf(saveBankAccount(b, user, { name: label, currencyCode } as never));
    return { id, ledger: sqlite.prepare("SELECT ledger_account_id FROM bank_accounts WHERE id = ?").pluck().get(id) as string };
  };
  const line = (price: string, extra: object) => [{ description: "Work", quantity: "1", unitPrice: price, discountType: "none", discountValue: "0", ...extra }];
  const dates = (date: string) => ({ invoiceDate: date, taxDate: date, dueDate: date });
  const settings = sqlite.prepare("SELECT accounts_receivable_account_id AS ar, accounts_payable_account_id AS ap FROM business_accounting_settings").get() as { ar: string; ap: string };
  return {
    b, sqlite, bankOf, bank: bankOf("Main", "AED"), ...settings,
    customer: (label: string) => idOf(createCustomer(b, user, { name: label } as never)),
    supplier: (label: string) => idOf(createSupplier(b, user, { name: label } as never)),
    invoice: (customerId: string, price: string, date: string, extra: object = {}, lineExtra: object = {}) =>
      invoices.createInvoice(b, user, { customerId, ...dates(date), currencyCode: "AED", lines: line(price, { salesAccountId: SALES, taxCodeId: VAT_SALES, ...lineExtra }), ...extra } as never, "post"),
    bill: (supplierId: string, price: string, date: string, supplierInvoiceNumber: string, extra: object = {}, lineExtra: object = {}) =>
      idOf(savePurchaseInvoice(b, user, { supplierId, supplierInvoiceNumber, ...dates(date), currencyCode: "AED", lines: line(price, { expenseAccountId: PURCHASES, taxCodeId: "tax-uae-vat-5-purchases", ...lineExtra }), ...extra } as never, "post")),
    receipt: (customerId: string, amount: string, date: string, extra: { currencyCode?: string; bank?: string; invoiceId?: string } = {}) =>
      createReceipt(b, user, { customerId, date, bankAccountId: extra.bank, amount, currencyCode: extra.currencyCode ?? "AED", allocations: extra.invoiceId ? [{ invoiceId: extra.invoiceId, amount }] : [] } as never).id,
    line,
  };
}
type Books = ReturnType<typeof setUp>;
const income = (rows: ReturnType<typeof reports.getProfitAndLoss>) => rows.reduce((sum, row) => sum + (row.type === "income" ? row.net_minor : -row.net_minor), 0);
const print = (books: Books, key: keyof typeof REPORT_PRINTS, query: Record<string, string> = {}, startMonth = 1) =>
  REPORT_PRINTS[key].build({ businessId: books.b, userId: user, currency: "AED", query, day: (iso) => iso, startMonth });
const cells = (report: ReturnType<typeof print>, first: string, table = 0) => report.tables[table].rows.find((row) => row.cells[0] === first)?.cells;
const aed = (minor: number) => formatAmount(minor, "AED");

test("what is dated ahead waits everywhere, and every report says how much it is", () => {
  const books = setUp("Dated ahead");
  const { b } = books;
  const customer = books.customer("Palm Court");
  const project = idOf(createProject(b, user, { name: "Tower", code: "T-1", customerId: customer, status: "active" } as never));
  const now = books.invoice(customer, "1000", ago(20), { projectId: project });
  books.receipt(customer, "400", ago(10), { bank: books.bank.ledger, invoiceId: now });
  books.invoice(customer, "3000", ahead(14), { projectId: project });
  books.receipt(customer, "350", ahead(8), { bank: books.bank.ledger, invoiceId: now });

  const account = (id: string) => listAccountsWithBalances(b, user).find((row) => row.id === id)!;
  const sheet = reports.getComparativeBalanceSheet(b, user, [{ label: "" }]);
  const onSheet = (id: string) => sheet.accounts.find((row) => row.id === id)?.amountsMinor[0];
  const metrics = invoices.getOverviewInvoiceMetrics(b, user);
  const overview = reports.getOverviewSummary(b, user, {});
  const overviewLine = (id: string) => [overview.assets].flatMap((section) => section.groups.flatMap((group) => group.lines)).find((line) => line.key === id)?.amountMinor;

  // Bank: 400 today, 750 with the receipt of next week.
  assert.deepEqual([reports.getBankBalance(b, user), account(books.bank.ledger).balanceMinor, onSheet(books.bank.ledger), overviewLine(books.bank.ledger), getCashFlowStatement(b, user, {}).closingMinor, getCashFlowForecast(b, user).summary.startingCashMinor, listBankAccounts(b, user).find((row) => row.ledger_account_id === books.bank.ledger)!.book_balance_minor], Array(7).fill(40_000));
  assert.equal(account(books.bank.ledger).laterMinor, 35_000);
  assert.equal(listBankEntries(b, user, bankReportFilters({})).length, 1);
  // Receivables: 650 in all of them.
  assert.deepEqual([metrics.outstandingBaseMinor, account(books.ar).balanceMinor, onSheet(books.ar), overviewLine(books.ar), getReceivablesAging(b, user).tieOut.subledgerMinor, reports.getReceivablesAgingSummary(b, user).totalMinor], Array(6).fill(65_000));
  assert.deepEqual([metrics.openCount, metrics.overdueCount, metrics.salesBaseMinor, getTradeByParty(b, user, "sales", {}).totals.afterMinor], [1, 1, 100_000, 100_000]);
  // Profit: 1,000.
  const trend = reports.getMonthlyFinancialTrend(b, user, 6).reduce((sum, month) => sum + month.netIncomeMinor, 0);
  assert.deepEqual([income(reports.getProfitAndLoss(b, user)), sheet.retainedEarningsMinor[0], overview.netProfitMinor, trend, getTradeByParty(b, user, "sales", {}).totals.netMinor, getProjectProfitability(b, user, {})[0].revenue_minor], Array(6).fill(100_000));
  assert.equal(getTradeByParty(b, user, "sales", {}).check!.rows.length, 1, "nothing is left to explain between sales and profit and loss");
  const trial = reports.getTrialBalance(b, user);
  assert.equal(trial.debitMinor, trial.creditMinor);
  assert.equal(trial.accounts.find((row) => row.id === SALES)!.creditMinor, 100_000);

  assert.deepEqual([countLaterEntries(b, user, "all"), countLaterEntries(b, user, "cash"), countLaterEntries(b, user, "profit"), countLaterEntries(b, user, "projects", { projectId: project })], [2, 1, 1, 1]);
  assert.equal(reports.countLaterLedgerEntries(b, user, { customerId: customer }), 2);
  assert.equal(countLaterEntries(b, user, "all", { dateTo: ahead(30) }), 0, "an end date was chosen");
  assert.equal(countLaterEntries(b, user, "all", { dateTo: ago(5) }), 0);
  // With an end date it all counts, and the window behind an amount follows.
  assert.equal(income(reports.getProfitAndLoss(b, user, undefined, ahead(30))), 400_000);
  assert.equal(getReportDrilldown(b, user, { kind: "account", accountId: SALES }).totalNetMinor, 100_000);
  assert.equal(getReportDrilldown(b, user, { kind: "account", accountId: SALES, dateTo: ahead(30) }).totalNetMinor, 400_000);
  // A period that begins later than today needs no end.
  assert.equal(income(reports.getProfitAndLoss(b, user, ahead(1))), 300_000);
});

test("the profit of this year and of earlier years add up to all profit, also with a year from April", () => {
  for (const startMonth of [1, 4]) {
    const books = setUp(`Profit split ${startMonth}`, startMonth);
    const { b } = books;
    const customer = books.customer("Saffron");
    const { from } = financialYearOf(today, startMonth);
    books.invoice(customer, "20000", addDaysIso(from, -1));
    books.invoice(customer, "300.33", from);
    books.bill(books.supplier("Jebel"), "100.11", from, "J-1");
    const dates = [{ label: "now", throughDate: today }, { label: "before", throughDate: addDaysIso(from, -1) }];
    const { profit, retainedEarningsMinor } = reports.getComparativeBalanceSheet(b, user, dates);
    assert.deepEqual(profit.map((line) => [line.name, line.amountsMinor]), [["Profit of earlier years", [2_000_000, 0]], ["Profit this year", [20_022, 2_000_000]]]);
    assert.deepEqual(retainedEarningsMinor, [2_020_022, 2_000_000], "the total stays what it was");
    // Each line is the profit and loss of its days, and so is the window behind it.
    for (const line of profit) line.periods.forEach((period, column) => {
      assert.equal(income(reports.getProfitAndLoss(b, user, period.dateFrom, period.dateTo)), line.amountsMinor[column]);
      assert.equal(getReportDrilldown(b, user, { kind: "profit", ...period }).totalNetMinor, line.amountsMinor[column]);
    });
    const overview = reports.getOverviewSummary(b, user, {});
    assert.deepEqual(overview.equity.groups.slice(-2).map((group) => [group.label, group.totalMinor]), [["Profit of earlier years", 2_000_000], ["Profit this year", 20_022]]);
    const sheet = print(books, "balance-sheet", {}, startMonth);
    assert.deepEqual([cells(sheet, "Profit of earlier years")![1], cells(sheet, "Profit this year")![1]], ["20,000.00", "200.22"]);
    assert.equal(cells(sheet, "Total assets")![1], cells(sheet, "Total liabilities & equity")![1]);
  }
});

test("the CSV of the balance sheet and of the profit and loss balances by itself", () => {
  const books = setUp("Files");
  books.invoice(books.customer("Palm"), "1234.56", ago(40));
  books.bill(books.supplier("Jebel"), "100.01", ago(5), "J-1");
  const rows = (key: "balance-sheet" | "profit-loss", query = {}) => reportCsv(print(books, key, query)).split("\r\n").map((row) => row.split(","));
  const value = (file: string[][], name: string, column = 1) => Number(file.find(([first]) => first === name)?.[column] || 0);
  const sheet = rows("balance-sheet");
  assert.equal(value(sheet, "Total assets"), value(sheet, "Total liabilities & equity"));
  assert.equal((value(sheet, "Total Liabilities") + value(sheet, "Total Equity")).toFixed(2), value(sheet, "Total assets").toFixed(2));
  assert.equal(value(sheet, "Profit this year") + value(sheet, "Profit of earlier years"), 1134.55);
  assert.equal(value(rows("profit-loss"), "Net profit / (loss)"), 1134.55);
  const compared = rows("profit-loss", { dateFrom: ago(30), dateTo: today, compareMode: "prior_period" });
  assert.deepEqual([value(compared, "Net profit / (loss)"), value(compared, "Net profit / (loss)", 2), value(compared, "Net profit / (loss)", 3)], [-100.01, 1234.56, -1334.57]);
  assert.deepEqual(compared.find(([first]) => first === "Account")!.slice(3), ["Change", "Change %"]);
});

test("the ledger: opening, entries, totals, filtered by customer, supplier and project; the PDF says the same", () => {
  const books = setUp("Ledger");
  const { b } = books;
  const palm = books.customer("Palm Court"), other = books.customer("Other"), jebel = books.supplier("Jebel Electric");
  const project = idOf(createProject(b, user, { name: "Tower", code: "T-1", customerId: palm, status: "active" } as never));
  const first = books.invoice(palm, "1000", ago(40), { projectId: project });
  books.invoice(other, "500", ago(39));
  books.receipt(palm, "600", ago(20), { bank: books.bank.ledger, invoiceId: first });
  const billId = books.bill(jebel, "200", ago(15), "JE-77", { projectId: project });
  createSupplierPayment(b, user, { supplierId: jebel, date: ago(12), bankAccountId: books.bank.ledger, amount: "210", currencyCode: "AED", allocations: [{ invoiceId: billId, amount: "210" }] } as never);
  saveBankTransaction(b, user, { bankAccountId: books.bank.id, date: ago(11), type: "money_out", contactName: "Petrol station", description: "Fuel", lines: [{ accountId: "acct-operating-expenses-6000", taxCodeId: OUT, description: "Fuel", amount: "50" }] } as never, "post");

  const of = (filters: object) => Object.fromEntries(reports.getLedgerByAccount(b, user, filters).map((account) => [account.id, [account.openingMinor, account.debitMinor, account.creditMinor, account.closingMinor]]));
  assert.deepEqual(of({ accountId: books.bank.ledger, dateFrom: ago(15) }), { [books.bank.ledger]: [60_000, 0, 26_000, 34_000] });
  assert.deepEqual(of({ accountId: books.bank.ledger, dateFrom: ago(5) }), { [books.bank.ledger]: [34_000, 0, 0, 34_000] }, "nothing moved: the balance is still there");
  assert.deepEqual(of({ accountId: "acct-cost-sales-5000", dateFrom: ago(5) }), { "acct-cost-sales-5000": [0, 0, 0, 0] }, "an account that was asked for");
  // Everything an entry of the customer did, also on the lines that don't name him.
  assert.deepEqual(of({ customerId: palm, dateFrom: ago(30) }), { [books.bank.ledger]: [0, 60_000, 0, 60_000], [books.ar]: [105_000, 0, 60_000, 45_000], [SALES]: [100_000, 0, 0, 100_000], "acct-vat-payable-2100": [5_000, 0, 0, 5_000] });
  assert.deepEqual(of({ supplierId: jebel, accountId: books.ap }), { [books.ap]: [0, 21_000, 21_000, 0] });
  assert.deepEqual(of({ projectId: project }), { [SALES]: [0, 0, 100_000, 100_000], [PURCHASES]: [0, 20_000, 0, 20_000] });
  assert.deepEqual(reports.ledgerFilters({ party: `supplier:${jebel}` }).supplierId, jebel);
  assert.deepEqual(reports.ledgerFilters({ customerId: palm }).party, `customer:${palm}`, "links and saved views from before");

  const names = reports.getGeneralLedger(b, user, { accountId: books.bank.ledger }).map((row) => [row.party_name, reports.ledgerWords(row).words]);
  assert.deepEqual(names, [["Palm Court", null], ["Jebel Electric", null], ["Petrol station", "Fuel"]]);
  const printed = print(books, "general-ledger", { accountId: books.bank.ledger, dateFrom: ago(15) }).tables[0].rows;
  assert.deepEqual([printed[1].cells[2], printed[1].cells[5], printed.at(-1)!.cells.slice(3, 6)], ["Balance brought forward", "600.00", ["–", "260.00", "340.00"]]);
  // The window: the document, who, and one amount; for a balance the last column ends on it.
  const sales = getReportDrilldown(b, user, { kind: "account", accountId: SALES });
  const number = books.sqlite.prepare("SELECT invoice_number FROM sales_invoices WHERE id = ?").pluck().get(first);
  assert.deepEqual([sales.columns.map((column) => column.title), sales.rows[0].documentNumber, sales.rows[0].name, sales.rows[0].netMinor], [["Amount"], number, "Palm Court", 100_000]);
  const bank = getReportDrilldown(b, user, { kind: "account", accountId: books.bank.ledger });
  assert.deepEqual([bank.columns.map((column) => column.title), bank.rows.at(-1)!.balanceMinor, bank.totalNetMinor], [["Debit", "Credit", "Balance"], 34_000, 34_000]);
  const moneyIn = getReportDrilldown(b, user, { kind: "cash_flow", lineKey: "customers" });
  assert.deepEqual(moneyIn.rows.map((row) => [row.name, row.netMinor, /^REC-/.test(row.documentNumber)]), [["Palm Court", 60_000, true]]);
});

test("the ageing: a total for each customer, the balance sheet's two sides, and the supplier's own numbers", () => {
  const books = setUp("Ageing");
  const { b } = books;
  const owes = books.customer("Owes"), ahead1 = books.customer("Paid ahead"), jebel = books.supplier("Jebel Electric");
  books.invoice(owes, "1000", ago(60));
  books.invoice(owes, "200", ago(10));
  books.receipt(owes, "50", ago(5), { bank: books.bank.ledger });
  books.receipt(ahead1, "26.70", ago(5), { bank: books.bank.ledger });
  const report = getReceivablesAging(b, user);
  const { parties, owedMinor, creditsMinor } = agingByParty(report.rows);
  assert.deepEqual(parties.map((party) => [party.name, party.totalMinor, party.rows.length]), [["Owes", 121_000, 3], ["Paid ahead", -2_670, 1]]);
  const sheet = reports.getComparativeBalanceSheet(b, user, [{ label: "" }]).accounts;
  assert.deepEqual([owedMinor, -creditsMinor], [sheet.find((row) => row.id === books.ar)!.amountsMinor[0], sheet.find((row) => row.reclassifiedFrom === "customer")!.amountsMinor[0]]);
  assert.deepEqual(sheet.filter((row) => row.ageing).map((row) => [row.name, row.ageing]), [["Accounts Receivable", "accounts-receivable"], ["Customer credits", "accounts-receivable"]]);
  const printed = print(books, "accounts-receivable");
  assert.deepEqual([cells(printed, "Customers who owe you", 1)![5], cells(printed, "Customer credits", 1)![5], cells(printed, "Total", 1)![5]], [aed(owedMinor), aed(creditsMinor), aed(report.tieOut.subledgerMinor)]);

  const billId = books.bill(jebel, "100", ago(30), "JE-77");
  // An imported bill can be without his number.
  books.sqlite.prepare("UPDATE purchase_invoices SET supplier_invoice_number = '' WHERE id = ?").run(books.bill(jebel, "10", ago(29), "JE-78"));
  const own = (id: string) => books.sqlite.prepare("SELECT internal_number FROM purchase_invoices WHERE id = ?").pluck().get(id) as string;
  saveDebitNote(b, user, { supplierId: jebel, purchaseInvoiceId: billId, date: ago(20), taxDate: ago(20), currencyCode: "AED", lines: books.line("40", { expenseAccountId: PURCHASES, taxCodeId: "tax-uae-vat-5-purchases" }) } as never, "post");
  const paid = createSupplierPayment(b, user, { supplierId: jebel, date: ago(10), bankAccountId: books.bank.ledger, amount: "5", currencyCode: "AED", allocations: [] } as never).id;
  const payment = books.sqlite.prepare("SELECT payment_number FROM supplier_payments WHERE id = ?").pluck().get(paid) as string;
  assert.ok(print(books, "accounts-payable").tables[1].rows.some((row) => row.cells[0] === `JE-77 · ${own(billId)}`));
  const statement = getSupplierStatement(b, user, jebel).map((row) => [row.description, row.reference || ""]);
  assert.deepEqual(statement[0], ["Purchase invoice JE-77", own(billId)]);
  assert.match(statement[1][0], /^Purchase invoice PI-/);
  assert.equal(statement[1][1], "", "one number is said once");
  assert.equal(statement[2][1], "JE-77", "a debit note names the invoice as the supplier knows it");
  assert.deepEqual(statement[3], [`Payment ${payment}`, ""], "a payment is said once");
});

test("a revaluation is a line of the ageing's check; it says when its day has changed since, and is done again", () => {
  const books = setUp("Revaluation");
  const { b, sqlite } = books;
  try { saveCurrency(b, user, { code: "EUR", name: "Euro", symbol: "€", minorUnit: 2, isActive: true } as never); } catch { /* there already */ }
  for (const days of [60, 40, 30, 10]) saveExchangeRate(b, user, { currencyCode: "EUR", rateDate: ago(days), rateToBase: "4.100000", source: "CBUAE", sourceReference: "test" } as never);
  const euro = books.bankOf("Euro", "EUR");
  const customer = books.customer("Berlin"), supplier = books.supplier("Milano");
  const foreign = [{ currencyCode: "EUR" }, { taxCodeId: OUT }] as const;
  const invoiceId = books.invoice(customer, "1000", ago(60), ...foreign);
  books.bill(supplier, "300", ago(60), "M-1", ...foreign);
  const receiptId = books.receipt(customer, "500", ago(40), { currencyCode: "EUR", bank: euro.ledger, invoiceId });
  const day = ago(30);
  const run = fx.postFxRevaluation(b, user, { date: day, rates: { EUR: "4.30" } });
  assert.equal(run.netAdjustmentMinor, 14_000, "500 owed + 500 at the bank - 300 to pay, at 0.20 more");

  const check = (at: string) => [getReceivablesAging(b, user, at), getPayablesAging(b, user, at)].map(({ tieOut }) => [tieOut.revaluations.map((entry) => entry.amountMinor), tieOut.differenceMinor]);
  assert.deepEqual(check(day), [[[10_000], 0], [[6_000], 0]], "a line of its own, and it matches");
  assert.deepEqual(check(addDaysIso(day, 1)), [[[], 0], [[], 0]], "taken back the next day");
  assert.deepEqual(check(addDaysIso(day, -1)), [[[], 0], [[], 0]]);
  const printed = print(books, "accounts-receivable", { asOf: day }).tables.at(-1)!.rows.map((row) => row.cells[0]);
  assert.deepEqual(printed.slice(1, 2), [`FX revaluation ${run.revaluationNumber}`]);

  assert.equal(fx.getFxRevaluationChange(b, user, run.id), null, "nothing changed");
  books.receipt(customer, "100", ago(10), { currencyCode: "EUR", bank: euro.ledger, invoiceId });
  assert.equal(fx.getFxRevaluationChange(b, user, run.id), null, "what is dated later changes nothing");
  books.invoice(customer, "50", ago(35), ...foreign);
  assert.deepEqual(fx.getFxRevaluationChange(b, user, run.id), { netAdjustmentMinor: 15_000, missingRates: [] });

  // Berlin's part names Berlin; the bank's part is about nobody.
  const named = reports.getGeneralLedger(b, user, { dateTo: day }).filter((row) => row.source_type.startsWith("fx_revaluation")).map((row) => [row.account_id, row.party_name]);
  assert.deepEqual(named.filter(([account]) => account === euro.ledger || account === books.ar), [[euro.ledger, null], [books.ar, "Berlin"]]);

  // In a closed period nothing is taken back, and nothing half done stays.
  setFinancialLockDate(b, user, day);
  assert.throws(() => fx.redoFxRevaluation(b, user, run.id), /closed/);
  assert.equal(sqlite.prepare("SELECT status FROM fx_revaluations WHERE id = ?").pluck().get(run.id), "posted");
  setFinancialLockDate(b, user, null);
  const again = fx.redoFxRevaluation(b, user, run.id);
  assert.deepEqual(sqlite.prepare("SELECT status, net_adjustment_minor AS net FROM fx_revaluations ORDER BY revaluation_number").all(), [{ status: "void", net: 14_000 }, { status: "posted", net: 15_000 }]);
  assert.equal(fx.getFxRevaluationChange(b, user, again.id), null);
  assert.equal(fx.getFxRevaluationChange(b, user, run.id), null, "a void one says nothing");
  assert.throws(() => fx.redoFxRevaluation(b, user, run.id), /posted/);
  assert.deepEqual(check(day), [[[11_000], 0], [[6_000], 0]]);
  // A receipt that is voided is taken back on the day of the void, so the day of the revaluation stands.
  voidReceipt(b, user, receiptId);
  assert.equal(fx.getFxRevaluationChange(b, user, again.id)?.missingRates.length ?? 0, 0);
});

test("a revaluation done again leaves one entry ahead, not four", () => {
  const books = setUp("Done again");
  const { b } = books;
  try { saveCurrency(b, user, { code: "EUR", name: "Euro", symbol: "€", minorUnit: 2, isActive: true } as never); } catch { /* there already */ }
  saveExchangeRate(b, user, { currencyCode: "EUR", rateDate: ago(10), rateToBase: "4.100000", source: "CBUAE", sourceReference: "test" } as never);
  const customer = books.customer("Berlin"), euro = books.bankOf("Euro", "EUR");
  const invoiceId = books.invoice(customer, "1000", ago(10), { currencyCode: "EUR" }, { taxCodeId: OUT });
  books.receipt(customer, "200", ago(10), { currencyCode: "EUR", bank: euro.ledger, invoiceId });
  const later = () => [countLaterEntries(b, user, "all"), reports.countLaterLedgerEntries(b, user, {}), getCashFlowForecast(b, user).inflows.length + getCashFlowForecast(b, user).outflows.length];
  assert.deepEqual(later(), [0, 0, 1], "the open invoice");
  const run = fx.postFxRevaluation(b, user, { date: today, rates: { EUR: "4.30" } });
  assert.deepEqual(later(), [1, 1, 1], "the invoice's part is taken back tomorrow, the bank's stays");
  const again = fx.redoFxRevaluation(b, user, run.id);
  assert.deepEqual(later(), [1, 1, 1]);
  fx.redoFxRevaluation(b, user, again.id);
  books.invoice(customer, "50", ahead(14));
  assert.deepEqual(later().slice(0, 2), [2, 2]);
});

test("a report links only where this person may go", async () => {
  const books = setUp("Links");
  const { b } = books;
  const customer = books.customer("Palm Court");
  const invoiceId = books.invoice(customer, "1000", ago(5));
  const { createAndAddBusinessUser } = await import("../../src/core/permissions/membership-service");
  const { openableLinks } = await import("../../src/modules/accounting/services/source-links");
  const linksOf = async (modules: string[]) => {
    const { userId } = await createAndAddBusinessUser(b, user, { name: "Reader", email: `reader-${modules.join("-")}@example.test`, password: "password123", modules: modules as never });
    const links = openableLinks(b, userId);
    return [links.source("sales_invoice", invoiceId), links.page(`customers/${customer}`), links.source("supplier_payment", "p"), links.page("suppliers/s"), links.page("accounting/fx-revaluation?run=r"), links.page("projects/p")].map(Boolean);
  };
  assert.deepEqual(await linksOf(["reports"]), [false, false, false, false, false, false]);
  assert.deepEqual(await linksOf(["reports", "sales"]), [true, true, false, false, false, false]);
  assert.deepEqual(await linksOf(["reports", "purchases", "accounting", "projects"]), [false, false, true, true, true, true]);
});

test("Sales by item: goods at another price than ordered count as they were invoiced", () => {
  const books = setUp("Prices");
  const { b } = books;
  const customer = books.customer("Contractor");
  const priced = (lines: [string, string, string][]) => lines.map(([description, quantity, unitPrice]) => ({ description, quantity, unitPrice, discountType: "none", discountValue: "0", taxCodeId: VAT_SALES }));
  const order = (lines: [string, string, string][]) => orders.saveSalesOrder(b, user, { customerId: customer, date: ago(30), lines: priced(lines) } as never, "issue");
  const invoice = (orderId: string, lines: [string, string, string][]) => invoices.createInvoice(b, user, { customerId: customer, salesOrderId: orderId, invoiceDate: today, dueDate: today, currencyCode: "AED", lines: priced(lines).map((line) => ({ ...line, salesAccountId: SALES })) } as never, "post");
  const rest = (orderId: string) => invoices.postInvoice(b, user, orders.createInvoiceFromSalesOrder(b, user, orderId, { mode: "remaining" }));
  const row = (name: string) => { const found = getSalesByItem(b, user, {}).freeText.rows.find((entry) => entry.name === name)!; return [found.quantityMicros / 10_000, found.averageMinor]; };

  const dearer = order([["Pump", "5", "100"]]);
  invoice(dearer, [["Pump", "2", "150"]]);
  assert.deepEqual(row("Pump"), [2, 15_000]);
  rest(dearer);
  assert.deepEqual(row("Pump"), [4, 12_500], "the 200 that is left of the order is invoiced as 2 at 100");

  const twice = order([["Valve", "1", "900"], ["Valve", "1", "100"]]);
  invoice(twice, [["Valve", "1", "100"]]);
  assert.deepEqual(row("Valve"), [1, 10_000]);
  rest(twice);
  assert.deepEqual(row("Valve"), [2, 50_000]);

  const repriced = order([["Hose", "5", "100"]]);
  invoice(repriced, [["Hose", "2", "100"]]);
  assert.deepEqual(row("Hose"), [2, 10_000]);
  books.sqlite.prepare("UPDATE sales_order_lines SET unit_price_minor = 20000, net_amount_minor = 100000 WHERE order_id = ?").run(repriced);
  assert.deepEqual(row("Hose"), [2, 10_000], "the order's price changed later");
});

test("Sales by item: an order invoiced in parts counts its goods once", () => {
  const books = setUp("Parts");
  const { b, sqlite } = books;
  const customer = books.customer("Contractor");
  const unitId = sqlite.prepare("SELECT id FROM units_of_measure LIMIT 1").pluck().get();
  const item = idOf(saveInventoryItem(b, user, { trackStock: true, sku: "GEN", name: "Generator", unitId, salesPrice: "2618.93", purchasePrice: "1000", salesAccountId: SALES, inventoryAssetAccountId: "acct-inventory-1210", costOfSalesAccountId: "acct-cost-sales-5000", isActive: true } as never));
  const order = (quantity: string) => orders.saveSalesOrder(b, user, { customerId: customer, date: ago(30), lines: [
    { itemId: item, description: "Generator", quantity, unitPrice: "2618.93", discountType: "none", discountValue: "0", taxCodeId: VAT_SALES },
    { description: "Transport", quantity: "1", unitPrice: "1821.64", discountType: "none", discountValue: "0", taxCodeId: VAT_SALES },
  ] } as never, "issue");
  const part = (orderId: string, mode: "percentage" | "amount" | "remaining", value?: string) => {
    const id = orders.createInvoiceFromSalesOrder(b, user, orderId, { mode, value, amountIncludesVat: mode === "amount" });
    invoices.postInvoice(b, user, id);
    return id;
  };
  const report = () => {
    const { items, freeText, totals } = getSalesByItem(b, user, { dateFrom: ago(60) });
    return { generator: items.find((row) => row.id === item), transport: freeText.rows[0], totals };
  };
  const orderId = order("5");
  part(orderId, "percentage", "30");
  assert.equal(report().generator!.quantityMicros, 15_000, "30% of 5");
  part(orderId, "amount", "2000");
  // A delivery of two, at the ordered price.
  invoices.createInvoice(b, user, { customerId: customer, salesOrderId: orderId, invoiceDate: today, dueDate: today, currencyCode: "AED", lines: [{ itemId: item, description: "Generator", quantity: "2", unitPrice: "2618.93", salesAccountId: SALES, taxCodeId: VAT_SALES }] } as never, "post");
  const rest = part(orderId, "remaining");
  assert.equal(sqlite.prepare("SELECT SUM(total_minor) FROM sales_invoices WHERE sales_order_id = ?").pluck().get(orderId), 1_566_210);
  const whole = report();
  assert.deepEqual([whole.generator!.quantityMicros, whole.generator!.averageMinor, whole.generator!.netMinor], [50_000, 261_893, 1_309_465]);
  assert.equal(whole.transport.quantityMicros, 10_000);
  assert.equal(whole.totals.netMinor, 1_491_629, "the amounts are as they were");
  // The last part taken back again: what it was, no more and no less.
  invoices.voidInvoice(b, user, rest);
  const left = report().generator!;
  assert.equal(left.quantityMicros, Math.round((50_000 * left.netMinor) / 1_309_465));
  part(orderId, "remaining");
  assert.equal(report().generator!.quantityMicros, 50_000);

  // Without an order, or for more than was ordered, a line counts as it stands.
  books.invoice(customer, "2000", today, {}, { itemId: item, description: "Generator", quantity: "3" });
  assert.equal(report().generator!.quantityMicros, 80_000);
  const single = order("1");
  invoices.createInvoice(b, user, { customerId: customer, salesOrderId: single, invoiceDate: today, dueDate: today, currencyCode: "AED", lines: [{ itemId: item, description: "Generator", quantity: "2", unitPrice: "2618.93", salesAccountId: SALES, taxCodeId: VAT_SALES }] } as never, "post");
  assert.equal(report().generator!.quantityMicros, 100_000);
});
