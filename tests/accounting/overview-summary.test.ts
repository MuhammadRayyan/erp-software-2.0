import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { setOtherCurrencies } from "../support/other-currencies";

Object.assign(process.env, {
  ERP_DATA_DIR: mkdtempSync(path.join(tmpdir(), "modern-erp-overview-summary-")),
  BETTER_AUTH_SECRET: "overview-summary-test-secret",
  NODE_ENV: "test",
});

const { seedDemoData } = await import("../../src/core/db/seed");
const { createBusiness } = await import("../../src/core/businesses/business-service");
const { getBusinessDb } = await import("../../src/core/db/business");
const { getBusinessTodayIso } = await import("../../src/core/format");
const { getOverviewSummary, getComparativeBalanceSheet, getProfitAndLoss } = await import("../../src/modules/reports/report-service");
const { createAccount, updateAccount } = await import("../../src/modules/accounting/services/account-service");
const { createCustomer } = await import("../../src/modules/customers/customer-service");
const { createSupplier } = await import("../../src/modules/suppliers/supplier-service");
const { createInvoice } = await import("../../src/modules/sales-invoices/invoice-service");
const { createReceipt } = await import("../../src/modules/receipts/receipt-service");
const { savePurchaseInvoice } = await import("../../src/modules/purchase-invoices/purchase-invoice-service");
const { saveBankAccount } = await import("../../src/modules/banking/bank-account-service");
const { saveBankTransaction } = await import("../../src/modules/banking/bank-transaction-service");
const { saveEmployee } = await import("../../src/modules/payroll/services/employee-service");

type Summary = ReturnType<typeof getOverviewSummary>;
type Section = Summary["assets"];

const seeded = await seedDemoData();
const userId = seeded.admin.id;
const businessId = createBusiness(
  { name: "Overview Summary Fresh", country: "United Arab Emirates", currency: "AED", financialYearStartMonth: 1 },
  userId,
).id;
const { sqlite } = getBusinessDb(businessId, userId);
setOtherCurrencies(sqlite);
const settings = sqlite.prepare(`
  SELECT accounts_receivable_account_id AS ar, accounts_payable_account_id AS ap, vat_output_account_id AS vat,
    input_vat_account_id AS input_vat, default_sales_account_id AS sales, default_purchase_expense_account_id AS purchases,
    default_bank_account_id AS bank
  FROM business_accounting_settings WHERE id = 'default'
`).get() as { ar: string; ap: string; vat: string; input_vat: string; sales: string; purchases: string; bank: string };
const operatingExpenses = (sqlite.prepare("SELECT id FROM accounts WHERE name = 'Operating Expenses'").get() as { id: string }).id;

const lines = (section: Section | null) => section?.groups.flatMap((group) => group.lines) ?? [];
const names = (section: Section | null) => lines(section).map((line) => line.name);
const allLines = (summary: Summary) =>
  [summary.assets, summary.liabilities, summary.equity, summary.income, summary.costOfSales, summary.expenses].flatMap(lines);
const amountOf = (section: Section | null, key: string) => lines(section).find((line) => line.key === key)?.amountMinor;
const assertBalances = (summary: Summary) =>
  assert.equal(summary.assets.totalMinor, summary.liabilities.totalMinor + summary.equity.totalMinor, "Assets = Liabilities + Equity");
const assertSectionTotals = (summary: Summary) => {
  for (const section of [summary.assets, summary.liabilities, summary.equity, summary.income, summary.costOfSales, summary.expenses]) {
    if (!section) continue;
    for (const group of section.groups) {
      assert.equal(group.totalMinor, group.lines.reduce((total, line) => total + line.amountMinor, 0), `${section.label} › ${group.label}`);
    }
    assert.equal(section.totalMinor, section.groups.reduce((total, group) => total + group.totalMinor, 0), section.label);
  }
};

test("a fresh business shows its whole chart at zero, feature accounts hidden, and balances", () => {
  const summary = getOverviewSummary(businessId, userId, {});
  assert.deepEqual(names(summary.assets), ["Bank", "Cash", "Accounts Receivable", "Other Current Assets", "VAT Recoverable / Input VAT", "Fixed Assets"]);
  assert.deepEqual(summary.assets.groups.map((group) => group.label), ["Bank & cash", "Accounts receivable", "Current assets", "Fixed assets"]);
  assert.deepEqual(names(summary.liabilities), ["Accounts Payable", "VAT Payable"]);
  assert.deepEqual(names(summary.equity), ["Owner's Equity / Retained Earnings", "Profit this year"], "the profit always shows, last");
  assert.deepEqual(summary.equity.groups.map((group) => [group.label, Boolean(group.standalone)]), [["Equity", false], ["Profit this year", true]],
    "the profit is a line of its own after the equity groups; earlier years only when there is any");
  assert.deepEqual(names(summary.income), ["Sales", "Other Income"]);
  assert.deepEqual(names(summary.costOfSales), ["Cost of Sales"]);
  assert.deepEqual(names(summary.expenses), ["General Purchases / Expenses", "Operating Expenses"]);

  // Payroll, post-dated cheques, foreign exchange and inventory wait for their feature.
  const shown = allLines(summary).map((line) => line.name).join("|");
  for (const hidden of ["Payroll", "Salaries", "Employee Advances", "Post-Dated", "FX", "Inventory"]) {
    assert.ok(!shown.includes(hidden), `${hidden} accounts stay hidden on a fresh business`);
  }

  assert.ok(allLines(summary).every((line) => line.amountMinor === 0));
  for (const total of [summary.assets.totalMinor, summary.liabilities.totalMinor, summary.equity.totalMinor,
    summary.income.totalMinor, summary.expenses.totalMinor, summary.netProfitMinor, summary.grossProfitMinor]) {
    assert.equal(total, 0);
  }
  assertBalances(summary);

  // Control accounts open their own reports.
  const link = (key: string) => allLines(summary).find((line) => line.key === key)?.link;
  assert.deepEqual(link(settings.ar), { kind: "receivables" });
  assert.deepEqual(link(settings.ap), { kind: "payables" });
  assert.deepEqual(link(settings.vat), { kind: "vat" });
  assert.deepEqual(link(settings.input_vat), { kind: "account", accountId: settings.input_vat, scope: "balance" });
  assert.deepEqual(link(settings.sales), { kind: "account", accountId: settings.sales, scope: "period" });
  const today = getBusinessTodayIso();
  assert.deepEqual(link("profit-this-year"), { kind: "profit", dateFrom: `${today.slice(0, 4)}-01-01`, dateTo: today });
});

test("inactive accounts at zero drop out; new active accounts show at zero", () => {
  const rentId = createAccount(businessId, userId, { name: "Office Rent", groupId: "grp-operating-expenses" });
  assert.ok(names(getOverviewSummary(businessId, userId, {}).expenses).includes("Office Rent"));
  updateAccount(businessId, userId, rentId, { name: "Office Rent", groupId: "grp-operating-expenses", isActive: false });
  assert.ok(!names(getOverviewSummary(businessId, userId, {}).expenses).includes("Office Rent"));
});

test("after an invoice, receipt, bill and expense the summary matches the ledger and the period P&L", () => {
  const bankId = saveBankAccount(businessId, userId, {
    name: "Main Bank", accountCode: "", bankName: "", accountNumberMasked: "", iban: "", currencyCode: "AED",
    ledgerAccountId: "", isCashAccount: false, isActive: true,
  });
  const bankLedger = (sqlite.prepare("SELECT ledger_account_id AS id FROM bank_accounts WHERE id = ?").get(bankId) as { id: string }).id;
  const customerId = createCustomer(businessId, userId, { name: "Overview Customer" } as never) as unknown as string;
  const supplierId = createSupplier(businessId, userId, { name: "Overview Supplier" } as never) as unknown as string;

  // Invoice 1,000.00 + 5% VAT in January; 600.00 received.
  const invoice = createInvoice(businessId, userId, {
    customerId, invoiceDate: "2026-01-10", taxDate: "2026-01-10", dueDate: "2026-01-31",
    lines: [{ description: "Consulting", quantity: "1", unitPrice: "1000.00", salesAccountId: settings.sales, taxCodeId: "tax-uae-vat-5-sales" }],
  }, "post") as unknown as string;
  createReceipt(businessId, userId, {
    customerId, date: "2026-01-20", bankAccountId: bankLedger, amount: "600.00",
    allocations: [{ invoiceId: invoice, amount: "600.00" }],
  });
  // A draft changes nothing.
  createInvoice(businessId, userId, {
    customerId, invoiceDate: "2026-01-15", taxDate: "2026-01-15", dueDate: "2026-01-31",
    lines: [{ description: "Draft", quantity: "3", unitPrice: "333.33", salesAccountId: settings.sales, taxCodeId: "tax-uae-vat-5-sales" }],
  }, "draft");
  // A bill of 300.00 + 5% recoverable VAT and a 50.00 bank expense in February.
  savePurchaseInvoice(businessId, userId, {
    supplierId, supplierInvoiceNumber: "OV-1", invoiceDate: "2026-02-05", taxDate: "2026-02-05", dueDate: "2026-02-28",
    lines: [{ description: "Supplies", quantity: "1", unitPrice: "300.00", expenseAccountId: settings.purchases, taxCodeId: "tax-uae-vat-5-purchases" }],
  }, "post");
  saveBankTransaction(businessId, userId, {
    bankAccountId: bankId, date: "2026-02-10", taxDate: "2026-02-10", type: "money_out", description: "Bank charges",
    lines: [{ accountId: operatingExpenses, taxCodeId: "tax-out-of-scope", description: "Charges", amount: "50.00" }],
  }, "post");

  const all = getOverviewSummary(businessId, userId, {});
  assert.equal(amountOf(all.assets, bankLedger), 550_00);
  assert.equal(amountOf(all.assets, settings.ar), 450_00);
  assert.equal(amountOf(all.assets, settings.input_vat), 15_00);
  assert.equal(all.assets.totalMinor, 1015_00);
  assert.equal(amountOf(all.liabilities, settings.ap), 315_00);
  assert.equal(amountOf(all.liabilities, settings.vat), 50_00);
  assert.equal(all.liabilities.totalMinor, 365_00);
  assert.equal(amountOf(all.equity, "profit-this-year"), 650_00);
  assert.equal(all.income.totalMinor, 1000_00);
  assert.equal(all.grossProfitMinor, 1000_00);
  assert.equal(amountOf(all.expenses, settings.purchases), 300_00);
  assert.equal(amountOf(all.expenses, operatingExpenses), 50_00);
  assert.equal(all.netProfitMinor, 650_00, "all time: net profit equals the profit to date");
  assertBalances(all);
  assertSectionTotals(all);

  // February: the P&L is the period's, the balance sheet is as at its end.
  const february = getOverviewSummary(businessId, userId, { from: "2026-02-01", to: "2026-02-28" });
  assert.equal(february.income.totalMinor, 0);
  assert.equal(february.expenses.totalMinor, 350_00);
  assert.equal(february.netProfitMinor, -350_00);
  assert.equal(amountOf(february.equity, "profit-this-year"), 650_00, "the profit to date, not the period's");
  assert.equal(february.assets.totalMinor, 1015_00);
  assertBalances(february);
  const pnl = getProfitAndLoss(businessId, userId, "2026-02-01", "2026-02-28", "accrual");
  assert.equal(february.netProfitMinor, pnl.reduce((total, row) => total + (row.type === "income" ? row.net_minor : -row.net_minor), 0));

  // As at the end of January, before the bill and the expense.
  const january = getOverviewSummary(businessId, userId, { to: "2026-01-31" });
  assert.equal(amountOf(january.assets, bankLedger), 600_00);
  assert.equal(amountOf(january.liabilities, settings.ap), 0);
  assert.equal(amountOf(january.equity, "profit-this-year"), 1000_00);
  assert.equal(january.netProfitMinor, 1000_00);
  assertBalances(january);

  // A period with nothing in it still lists every account, at zero.
  const empty = getOverviewSummary(businessId, userId, { from: "2025-01-01", to: "2025-12-31" });
  assert.deepEqual(names(empty.expenses), names(all.expenses));
  assert.equal(empty.netProfitMinor, 0);
  assert.equal(empty.assets.totalMinor, 0);
  assertBalances(empty);
});

test("a customer's unapplied payment shows as Customer credits, as on the Balance sheet report", () => {
  const bankLedger = (sqlite.prepare("SELECT ledger_account_id AS id FROM bank_accounts LIMIT 1").get() as { id: string }).id;
  const customerId = createCustomer(businessId, userId, { name: "Paid Ahead LLC" } as never) as unknown as string;
  createReceipt(businessId, userId, { customerId, date: "2026-03-01", bankAccountId: bankLedger, amount: "200.00" });

  const summary = getOverviewSummary(businessId, userId, { to: "2026-03-31" });
  const report = getComparativeBalanceSheet(businessId, userId, [{ label: "Report", throughDate: "2026-03-31" }]);
  const reportAmount = (id: string) => report.accounts.find((row) => row.id === id)?.amountsMinor[0];

  const credits = lines(summary.liabilities).find((line) => line.key === "reclass:customer-credits");
  assert.ok(credits, "Customer credits line shows");
  assert.equal(summary.liabilities.groups.find((group) => group.lines.includes(credits))?.key, "grp-current-liabilities", "listed with current liabilities");
  assert.equal(credits.amountMinor, 200_00);
  assert.equal(credits.amountMinor, reportAmount("reclass:customer-credits"));
  assert.deepEqual(credits.link, { kind: "receivables" });
  // Accounts receivable stays gross (450.00 owed), the bank has the extra 200.00.
  assert.equal(amountOf(summary.assets, settings.ar), 450_00);
  assert.equal(amountOf(summary.assets, settings.ar), reportAmount(settings.ar));
  assert.equal(amountOf(summary.assets, bankLedger), reportAmount(bankLedger));
  assert.equal(amountOf(summary.equity, "profit-this-year"), report.retainedEarningsMinor[0]);
  assertBalances(summary);
  assertSectionTotals(summary);
});

test("feature accounts appear once the feature is set up", () => {
  const before = allLines(getOverviewSummary(businessId, userId, {})).map((line) => line.name);
  assert.ok(!before.some((name) => name.includes("Payroll Payable")));
  assert.ok(!before.some((name) => name.includes("Realized FX")));

  saveEmployee(businessId, userId, { name: "Overview Employee", isActive: true } as never);
  // A customer's currency follows their documents; a bank account's is set directly.
  saveBankAccount(businessId, userId, {
    name: "Dollar Account", accountCode: "", bankName: "", accountNumberMasked: "", iban: "", currencyCode: "USD",
    ledgerAccountId: "", isCashAccount: false, isActive: true,
  });

  const after = getOverviewSummary(businessId, userId, {});
  const shown = allLines(after).map((line) => line.name);
  for (const name of ["Payroll Payable", "Salaries & Wages Expense", "Employee Advances & Loans", "Realized FX Gain", "Realized FX Loss"]) {
    assert.ok(shown.includes(name), `${name} shows once its feature is in use`);
  }
  assert.ok(!shown.some((name) => name.startsWith("Post-Dated")), "no cheques yet, so PDC accounts stay hidden");
  assertBalances(after);
});

test("with no end date the summary runs to today: a future-dated invoice stays out until the period reaches it", () => {
  const futureBusiness = createBusiness(
    { name: "Overview Future Dated", country: "United Arab Emirates", currency: "AED", financialYearStartMonth: 1 },
    userId,
  ).id;
  const futureDb = getBusinessDb(futureBusiness, userId).sqlite;
  const ids = futureDb.prepare(`
    SELECT accounts_receivable_account_id AS ar, default_sales_account_id AS sales FROM business_accounting_settings WHERE id = 'default'
  `).get() as { ar: string; sales: string };
  const customerId = createCustomer(futureBusiness, userId, { name: "Future Customer" } as never) as unknown as string;
  createInvoice(futureBusiness, userId, {
    customerId, invoiceDate: "2099-06-10", taxDate: "2099-06-10", dueDate: "2099-06-30",
    lines: [{ description: "Later", quantity: "1", unitPrice: "1000.00", salesAccountId: ids.sales, taxCodeId: "tax-uae-vat-5-sales" }],
  }, "post");

  const today = getOverviewSummary(futureBusiness, userId, {});
  assert.equal(today.to, undefined, "no period chosen");
  assert.match(today.asOf, /^\d{4}-\d{2}-\d{2}$/);
  assert.equal(amountOf(today.assets, ids.ar) ?? 0, 0, "not receivable as of today");
  assert.equal(today.netProfitMinor, 0);
  assertBalances(today);

  const later = getOverviewSummary(futureBusiness, userId, { to: "2099-12-31" });
  assert.equal(later.asOf, "2099-12-31");
  assert.equal(later.netProfitMinor, 100_000);
  assertBalances(later);
});
