import assert from "node:assert/strict";
import test from "node:test";

// Sales by customer, sales by item and purchases by supplier agree with the
// profit and loss and the control accounts; the cash flow statement agrees with
// the ledger of the bank and cash accounts after every kind of entry.

const { seedDemoData } = await import("../../src/core/db/seed");
const { getBusinessDb } = await import("../../src/core/db/business");
const { getBusinessTodayIso } = await import("../../src/core/format");
const { createCustomer } = await import("../../src/modules/customers/customer-service");
const { createSupplier } = await import("../../src/modules/suppliers/supplier-service");
const { createProject } = await import("../../src/modules/projects/project-service");
const { saveInventoryItem } = await import("../../src/modules/inventory/inventory-item-service");
const { createAccount } = await import("../../src/modules/accounting/services/account-service");
const { createTaxCode } = await import("../../src/modules/accounting/services/tax-code-service");
const { saveCurrency, saveExchangeRate } = await import("../../src/modules/currency/exchange-rate");
const { saveBankAccount } = await import("../../src/modules/banking/bank-account-service");
const bankTransactions = await import("../../src/modules/banking/bank-transaction-service");
const transfers = await import("../../src/modules/banking/bank-transfer-service");
const cheques = await import("../../src/modules/banking/pdc-service");
const invoices = await import("../../src/modules/sales-invoices/invoice-service");
const creditNotes = await import("../../src/modules/sales-credit-notes/credit-note-service");
const bills = await import("../../src/modules/purchase-invoices/purchase-invoice-service");
const debitNotes = await import("../../src/modules/debit-notes/debit-note-service");
const { createReceipt, voidReceipt } = await import("../../src/modules/receipts/receipt-service");
const { createSupplierPayment } = await import("../../src/modules/supplier-payments/supplier-payment-service");
const { createCustomerRefund } = await import("../../src/modules/settlement/party-credit-service");
const journals = await import("../../src/modules/accounting/services/manual-journal-service");
const { saveOpeningBalances } = await import("../../src/modules/accounting/services/opening-balances-service");
const { postFxRevaluation, voidFxRevaluation, getFxRevaluationRateDefaults } = await import("../../src/modules/accounting/services/fx-revaluation-service");
const { supersedePosting } = await import("../../src/modules/accounting/services/posting-amendment-service");
const { postTransaction } = await import("../../src/modules/accounting/services/posting-service");
const { getProfitAndLoss } = await import("../../src/modules/reports/report-service");
const { getSalesByItem, getTradeByParty } = await import("../../src/modules/reports/trade-report-service");
const { getCashFlowStatement } = await import("../../src/modules/reports/cash-flow-statement-service");
const { getReportDrilldown } = await import("../../src/modules/reports/drilldown-service");
const { REPORT_PRINTS } = await import("../../src/modules/reports/report-prints");
const { reportCsv } = await import("../../src/modules/reports/report-export");

const seeded = await seedDemoData();
const b = seeded.business.id;
const u = seeded.admin.id;
const { sqlite } = getBusinessDb(b, u);
const pluck = <T>(sql: string, ...params: unknown[]) => sqlite.prepare(sql).pluck().get(...params) as T;
const idOf = (value: unknown) => (typeof value === "string" ? value : (value as { id: string }).id);
const today = getBusinessTodayIso();
const [SALES, EXPENSE, VAT] = ["acct-sales-4000", "acct-purchases-6100", "tax-uae-vat-5"];
const sum = (values: number[]) => values.reduce((total, value) => total + value, 0);
/** 0 for -0, which strict equality keeps apart. */
const negated = (value: number) => 0 - value;

const customer = (name: string) => idOf(createCustomer(b, u, { name, isActive: true } as never));
const supplier = (name: string) => idOf(createSupplier(b, u, { name } as never));
const [alpha, beta, gamma] = [customer("Alpha"), customer("Beta"), customer("Gamma")];
const [steel, paint] = [supplier("Steel Co"), supplier("Paint Co")];
const project = createProject(b, u, { code: "", name: "Tower", customerId: alpha, status: "active" } as never);
const pump = idOf(saveInventoryItem(b, u, {
  sku: "PUMP", name: "Pump", unitId: pluck<string>("SELECT id FROM units_of_measure LIMIT 1"), salesPrice: "20", purchasePrice: "10",
  salesAccountId: SALES, inventoryAssetAccountId: "acct-inventory-1210", costOfSalesAccountId: "acct-cost-sales-5000", isActive: true,
} as never));
saveCurrency(b, u, { code: "BHD", name: "Bahraini dinar", minorUnit: 3, isActive: true } as never);

type Line = { description?: string; quantity?: string; unitPrice: string; taxCodeId?: string; itemId?: string; projectId?: string; accountId?: string; discountType?: string; discountValue?: string };
/** A document in a foreign currency at this day's central bank rate. */
const rated = (currencyCode: string, rate: string, date: string) => {
  saveExchangeRate(b, u, { currencyCode, rateDate: date, rateToBase: rate, source: "CBUAE", sourceReference: "Test" } as never);
  return { currencyCode, exchangeRateToBase: rate, exchangeRateDate: date, exchangeRateSource: "CBUAE" };
};
const saleLines = (lines: Line[]) => lines.map(({ accountId, ...line }) => ({ description: "Works", quantity: "1", taxCodeId: VAT, discountType: "none", discountValue: "0", salesAccountId: accountId ?? SALES, ...line }));
const billLines = (lines: Line[]) => lines.map(({ accountId, ...line }) => ({ description: "Materials", quantity: "1", taxCodeId: VAT, discountType: "none", discountValue: "0", expenseAccountId: accountId ?? EXPENSE, ...line }));
const sale = (customerId: string, date: string, lines: Line[], extra: object = {}, intent: "draft" | "post" = "post") =>
  invoices.createInvoice(b, u, { customerId, invoiceDate: date, dueDate: date, currencyCode: "AED", lines: saleLines(lines), ...extra } as never, intent);
const credit = (customerId: string, sourceInvoiceId: string, date: string, lines: Line[], extra: object = {}) =>
  creditNotes.saveCreditNote(b, u, { customerId, einvoiceReasonCode: "DL8.61.1.D", sourceInvoiceId, date, reason: "Returned", lines: saleLines(lines), ...extra } as never, "post");
let billNumber = 0;
const bill = (supplierId: string, date: string, lines: Line[], extra: object = {}, intent: "draft" | "post" = "post") =>
  idOf(bills.savePurchaseInvoice(b, u, { supplierId, supplierInvoiceNumber: `SUP-${++billNumber}`, invoiceDate: date, dueDate: date, currencyCode: "AED", lines: billLines(lines), ...extra } as never, intent));

// ---------------------------------------------------------------- against the ledger

const month = (number: number) => ({ dateFrom: `2025-${String(number).padStart(2, "0")}-01`, dateTo: `2025-${String(number).padStart(2, "0")}-${[4, 6].includes(number) ? 30 : number === 2 ? 28 : 31}` });
const WINDOWS: { dateFrom?: string; dateTo?: string }[] = [{}, month(1), month(2), month(3), month(4), month(5), month(6), { dateFrom: "2025-01-15", dateTo: "2025-02-15" }, { dateTo: "2025-12-31" }, { dateFrom: today }];
/** What some entries posted to some accounts, credit positive. */
const posted = (window: { dateFrom?: string; dateTo?: string }, entries: string, accounts: string) => pluck<number>(`
  SELECT COALESCE(SUM(jl.credit_minor - jl.debit_minor), 0) FROM journal_lines jl
  INNER JOIN journal_entries je ON je.id = jl.journal_entry_id INNER JOIN accounts a ON a.id = jl.account_id
  WHERE je.date >= ? AND je.date <= ? AND (${entries}) AND (${accounts})`, window.dateFrom ?? "0000", window.dateTo ?? "9999");
const NOT_FX = "a.id NOT IN ('acct-realized-fx-gain-4200', 'acct-realized-fx-loss-6200')";

/** Every total of the three reports is what the documents' own entries, edits and voids included, posted. */
function tradeTies() {
  for (const window of WINDOWS) {
    const at = JSON.stringify(window);
    const sales = getTradeByParty(b, u, "sales", window);
    const salesEntries = "je.source_type LIKE 'sales_invoice%' OR (je.source_type LIKE 'sales_credit_note%' AND je.source_type NOT LIKE '%allocation%')";
    assert.equal(sales.totals.afterMinor, posted(window, salesEntries, `a.id <> 'acct-ar-1100' AND a.id <> 'acct-vat-payable-2100' AND ${NOT_FX}`), `net sales ${at}`);
    assert.equal(sales.totals.vatMinor, posted(window, salesEntries, "a.id = 'acct-vat-payable-2100'"), `sales VAT ${at}`);
    assert.equal(sales.totals.totalMinor, sales.totals.afterMinor + sales.totals.vatMinor);
    for (const key of ["netMinor", "creditMinor", "afterMinor", "vatMinor", "totalMinor", "invoices"] as const) assert.equal(sum(sales.rows.map((row) => row[key])), sales.totals[key], `${key} ${at}`);

    const items = getSalesByItem(b, u, window);
    assert.deepEqual(items.totals, { netMinor: sales.totals.netMinor, creditMinor: sales.totals.creditMinor, afterMinor: sales.totals.afterMinor }, `by item ${at}`);
    assert.equal(sum([...items.items, ...items.freeText.rows].map((row) => row.afterMinor)), items.totals.afterMinor);

    const purchases = getTradeByParty(b, u, "purchases", window);
    const purchaseEntries = "je.source_type LIKE 'purchase_invoice%' OR (je.source_type LIKE 'debit_note%' AND je.source_type NOT LIKE '%allocation%')";
    assert.equal(purchases.totals.totalMinor, posted(window, purchaseEntries, `a.id = 'acct-ap-2000' OR NOT (${NOT_FX})`), `owed to suppliers ${at}`);

    // The check under the reports: its rows add up to the profit and loss, and the part it calls other entries is just that.
    const profit = (type: string) => sum(getProfitAndLoss(b, u, window.dateFrom, window.dateTo).filter((row) => row.type === type).map((row) => row.net_minor));
    for (const [{ check }, type, entries, own] of [[sales, "income", salesEntries, "Income from other entries"], [purchases, "expense", purchaseEntries, "Costs from other entries"]] as const) {
      assert.equal(sum(check!.rows.map((row) => row.amountMinor)), check!.total.amountMinor);
      assert.equal(check!.total.amountMinor, profit(type));
      const elsewhere = posted(window, `NOT (${entries})`, `a.type = '${type}'`) + posted(window, entries, `a.type = '${type}' AND NOT (${NOT_FX})`);
      const other = type === "income" ? elsewhere : negated(elsewhere);
      assert.equal(check!.rows.find((row) => row.label === own)?.amountMinor ?? 0, other, `${own} ${at}`);
    }
  }
}

const CASH = "a.subtype IN ('bank', 'cash')";
/** Opening + every line = closing, and both balances are the ledger's, in total and per account. */
function cashTies(what: string) {
  for (const window of WINDOWS) {
    const statement = getCashFlowStatement(b, u, window);
    const at = `${what} ${JSON.stringify(window)}`;
    const opening = window.dateFrom ? negated(pluck<number>(`SELECT COALESCE(SUM(jl.credit_minor - jl.debit_minor), 0) FROM journal_lines jl INNER JOIN journal_entries je ON je.id = jl.journal_entry_id INNER JOIN accounts a ON a.id = jl.account_id WHERE je.date < ? AND ${CASH}`, window.dateFrom)) : 0;
    const flows = sum([...statement.sections.map((section) => section.totalMinor), ...statement.otherLines.map((line) => line.amountMinor)]);
    assert.equal(statement.openingMinor, opening, `opening ${at}`);
    assert.equal(statement.closingMinor, negated(posted({ dateTo: window.dateTo }, "1", CASH)), `closing ${at}`);
    assert.equal(statement.openingMinor + flows, statement.closingMinor, `flows ${at}`);
    // Each line opens to entries that add up to it.
    for (const line of [...statement.sections.flatMap((section) => section.lines), ...statement.otherLines]) {
      const drill = getReportDrilldown(b, u, { kind: "cash_flow", lineKey: line.key, ...window });
      assert.equal(drill.totalNetMinor, line.amountMinor, `${line.name} ${at}`);
      assert.ok(drill.rows.every((row) => row.sourceLabel && !/_(superseded|amendment)$/.test(row.sourceType)));
    }
  }
}
const flow = (window: { dateFrom?: string; dateTo?: string }) => {
  const statement = getCashFlowStatement(b, u, window);
  return Object.fromEntries([...statement.sections.flatMap((section) => section.lines.map((line) => [`${section.key}: ${line.name}`, line.amountMinor] as const)), ...statement.otherLines.map((line) => [line.name, line.amountMinor] as const)]);
};
const party = (side: "sales" | "purchases", name: string, window: object) => getTradeByParty(b, u, side, window).rows.find((row) => row.name === name);

// ---------------------------------------------------------------- sales and purchases

test("sales by customer: discounts, prices including VAT, drafts, and credit notes in a later period", () => {
  const first = sale(alpha, "2025-01-10", [{ unitPrice: "1000", projectId: project }, { itemId: pump, description: "Pump", quantity: "2.5", unitPrice: "20" }]);
  sale(alpha, "2025-01-20", [{ unitPrice: "105" }], { amountsIncludeTax: true });
  sale(beta, "2025-01-21", [{ unitPrice: "333.33" }, { unitPrice: "66.67" }], { documentDiscountType: "percentage", documentDiscountValue: "10" });
  sale(beta, "2025-01-22", [{ unitPrice: "9999" }], {}, "draft");
  assert.deepEqual(party("sales", "Alpha", month(1)), { id: alpha, name: "Alpha", invoices: 2, netMinor: 115_000, creditMinor: 0, afterMinor: 115_000, vatMinor: 5_750, totalMinor: 120_750 });
  const beta1 = party("sales", "Beta", month(1))!;
  assert.deepEqual([beta1.invoices, beta1.netMinor, beta1.vatMinor], [1, pluck("SELECT base_subtotal_minor FROM sales_invoices WHERE customer_id = ? AND document_status = 'posted'", beta), pluck("SELECT base_tax_minor FROM sales_invoices WHERE customer_id = ? AND document_status = 'posted'", beta)]);

  // Credited in February: January keeps its sales, February goes below zero.
  credit(alpha, first, "2025-02-05", [{ itemId: pump, description: "Pump", quantity: "1", unitPrice: "20" }]);
  assert.equal(party("sales", "Alpha", month(1))!.creditMinor, 0);
  assert.deepEqual(party("sales", "Alpha", month(2)), { id: alpha, name: "Alpha", invoices: 0, netMinor: 0, creditMinor: -2_000, afterMinor: -2_000, vatMinor: -100, totalMinor: -2_100 });
  // One project: its line only, and nothing to compare with the profit and loss.
  const tower = getTradeByParty(b, u, "sales", { projectId: project });
  assert.deepEqual([tower.rows.map((row) => [row.name, row.netMinor]), tower.check], [[["Alpha", 100_000]], null]);
  tradeTies();
});

test("foreign currency, with none and three decimals, is what was posted", () => {
  const yen = sale(gamma, "2025-02-10", [{ unitPrice: "33333" }, { unitPrice: "10001" }], rated("JPY", "0.0245", "2025-02-10"));
  sale(gamma, "2025-02-11", [{ unitPrice: "10.125", quantity: "3" }, { unitPrice: "0.005" }], rated("BHD", "9.74", "2025-02-11"));
  bill(steel, "2025-02-12", [{ unitPrice: "77.775" }], rated("BHD", "9.74", "2025-02-12"));
  const base = pluck<number>("SELECT SUM(base_total_minor) FROM sales_invoices WHERE customer_id = ?", gamma);
  assert.equal(party("sales", "Gamma", month(2))!.totalMinor, base);
  credit(gamma, yen, "2025-03-01", [{ unitPrice: "10001" }], rated("JPY", "0.0245", "2025-03-01"));
  tradeTies();
});

test("an edited invoice counts once, for its new customer, date and lines; a void counts where the ledger has it", () => {
  const edited = sale(beta, "2025-03-05", [{ unitPrice: "500" }]);
  invoices.updateInvoice(b, u, edited, { customerId: gamma, invoiceDate: "2025-04-02", dueDate: "2025-04-02", currencyCode: "AED", lines: saleLines([{ description: "Changed", unitPrice: "700" }]) } as never, "post");
  assert.ok(pluck<number>("SELECT COUNT(*) FROM journal_entries WHERE source_type = 'sales_invoice_superseded'") > 0);
  assert.equal(party("sales", "Beta", month(3)), undefined);
  assert.equal(party("sales", "Gamma", month(4))!.netMinor, 70_000);

  const voided = sale(beta, "2025-04-03", [{ unitPrice: "80" }]);
  const sameDay = sale(beta, today, [{ unitPrice: "90" }]);
  for (const id of [voided, sameDay]) invoices.voidInvoice(b, u, id);
  assert.deepEqual([party("sales", "Beta", month(4))!.invoices, party("sales", "Beta", month(4))!.netMinor], [1, 8_000]);
  const later = party("sales", "Beta", { dateFrom: today })!;
  assert.deepEqual([later.invoices, later.netMinor, later.vatMinor], [0, -8_000, -400], "taken off on the day of the void; the same-day pair is nothing");
  const all = getReportDrilldown(b, u, { kind: "sales", partyId: beta });
  assert.equal(all.totalNetMinor, party("sales", "Beta", {})!.totalMinor);
  assert.deepEqual(all.rows.filter((row) => row.sourceType === "sales_invoice_void").length, 2);
  assert.ok(all.rows.every((row) => row.sourceHref?.includes("/sales/invoices/")));
  tradeTies();
});

test("sales by item: quantity, average price, and free text grouped by its first line", () => {
  const window = { dateFrom: "2025-05-01", dateTo: "2025-05-31" };
  const source = sale(alpha, "2025-05-02", [
    { itemId: pump, description: "Pump", quantity: "3", unitPrice: "20", discountType: "percentage", discountValue: "50" }, { itemId: pump, description: "Pump, red", quantity: "4", unitPrice: "25" },
    { description: "Site visit\nTuesday", unitPrice: "100", quantity: "2" }, { description: "  site   VISIT ", unitPrice: "60" }, { description: "Transport", unitPrice: "10" },
  ]);
  credit(alpha, source, "2025-05-03", [{ itemId: pump, description: "Pump", quantity: "1", unitPrice: "25" }]);
  const report = getSalesByItem(b, u, window);
  assert.deepEqual(report.items.map((row) => [row.name, row.sku, row.quantityMicros, row.netMinor, row.creditMinor, row.afterMinor, row.averageMinor]), [["Pump", "PUMP", 70_000, 13_000, -2_500, 10_500, 1_857]]);
  assert.deepEqual(report.freeText.rows.map((row) => [row.name, row.quantityMicros, row.netMinor]), [["Site visit", 30_000, 26_000], ["Transport", 10_000, 1_000]]);
  assert.equal(report.freeText.afterMinor, 27_000);
  assert.equal(getReportDrilldown(b, u, { kind: "sales", text: "site visit", ...window }).rows[0].debitMinor, 26_000);
  assert.equal(getReportDrilldown(b, u, { kind: "sales", itemId: pump, ...window }).rows.length, 2);
  assert.deepEqual(getSalesByItem(b, u, { ...window, sort: "name", dir: "desc" }).freeText.rows.map((row) => row.name), ["Transport", "Site visit"]);
  assert.deepEqual(getSalesByItem(b, u, { ...window, partyId: beta }).totals.netMinor, 0);

  // Printed: descriptions under "No item"; on their own where nothing has an item.
  const print = (query: object) => REPORT_PRINTS["sales-by-item"].build({ businessId: b, userId: u, currency: "AED", query: query as never, day: (iso) => iso });
  assert.deepEqual(print(window).tables[0].rows.map((row) => [row.kind, row.cells[0]]), [[undefined, "Pump · PUMP"], ["heading", "No item"], [undefined, "Site visit"], [undefined, "Transport"], ["grand", "Total"]]);
  const freeOnly = print(month(4)).tables[0];
  assert.equal(freeOnly.columns[0].label, "Description");
  assert.ok(!freeOnly.rows.some((row) => row.cells[0] === "No item"));
  assert.match(reportCsv(print(window)), /Site visit,3,86\.67,260\.00,,260\.00/);
  tradeTies();
});

test("purchases by supplier: reverse charge, VAT that can't be claimed, stock, debit notes, voids", () => {
  const source = bill(steel, "2025-01-05", [{ unitPrice: "1000" }, { unitPrice: "200", taxCodeId: "tax-reverse-charge-purchases" }]);
  const january = party("purchases", "Steel Co", month(1))!;
  assert.deepEqual([january.invoices, january.netMinor, january.vatMinor, january.totalMinor], [1, 120_000, 5_000, 125_000], "no VAT charged by the supplier on a reverse-charge line");
  idOf(debitNotes.saveDebitNote(b, u, { supplierId: steel, purchaseInvoiceId: source, date: "2025-02-02", lines: billLines([{ unitPrice: "100" }]) } as never, "post"));
  assert.equal(party("purchases", "Steel Co", month(2))!.creditMinor, -10_000);
  createTaxCode(b, u, { name: "VAT 5% not claimable", rate: "5", direction: "purchases", vatCategory: "standard", purchaseTaxAccountId: "acct-input-vat-2110", isRecoverable: false, isActive: true } as never);
  const blocked = pluck<string>("SELECT id FROM tax_codes WHERE name = 'VAT 5% not claimable'");
  bill(paint, "2025-01-06", [{ unitPrice: "300", taxCodeId: blocked }, { itemId: pump, description: "Pump", quantity: "2", unitPrice: "10", accountId: "acct-inventory-1210" }]);
  const { check } = getTradeByParty(b, u, "purchases", month(1));
  const row = (label: string) => check!.rows.find((entry) => entry.label === label)?.amountMinor;
  assert.deepEqual([row("Stock and other balance sheet accounts"), row("VAT that can't be claimed")], [-2_000, 1_500]);
  bills.voidPurchaseInvoice(b, u, bill(paint, "2025-03-06", [{ unitPrice: "40" }]));
  bill(paint, "2025-03-07", [{ unitPrice: "9999" }], {}, "draft");
  assert.equal(party("purchases", "Paint Co", month(3))!.netMinor, 4_000);
  assert.equal(party("purchases", "Paint Co", { dateFrom: today })!.netMinor, -4_000);
  tradeTies();
});

// ---------------------------------------------------------------- cash flow

test("the cash flow ties to the bank ledger after every kind of entry", () => {
  const ledgerOf = (bankId: string) => pluck<string>("SELECT ledger_account_id FROM bank_accounts WHERE id = ?", bankId);
  const newBank = (name: string, currencyCode: string) => idOf(saveBankAccount(b, u, { name, accountCode: "", bankName: "", accountNumberMasked: "", currencyCode, ledgerAccountId: "", isCashAccount: false, isActive: true } as never));
  const [aed, usd] = [newBank("Main AED", "AED"), newBank("Dollar", "USD")];
  const main = ledgerOf(aed);
  const window = { dateFrom: "2025-06-01", dateTo: "2025-06-30" };
  const day = "2025-06-10";
  const step = (what: string, expected: Record<string, number>, run: () => void) => {
    const before = flow(window);
    run();
    cashTies(what);
    const after = flow(window);
    const changed = Object.fromEntries([...new Set([...Object.keys(before), ...Object.keys(after)])].map((key) => [key, (after[key] ?? 0) - (before[key] ?? 0)] as const).filter(([, change]) => change));
    assert.deepEqual(changed, expected, what);
  };
  cashTies("before");
  tradeTies();

  step("opening balances", { "Opening balances entered": 500_000 }, () => saveOpeningBalances(b, u, "2025-06-01", [{ accountId: main, debitMinor: 500_000, creditMinor: 0 }, { accountId: "acct-fixed-assets-1500", debitMinor: 90_000, creditMinor: 0 }]));

  const usdInvoice = sale(alpha, "2025-06-02", [{ unitPrice: "1000", taxCodeId: "tax-out-of-scope" }], rated("USD", "3.6725", "2025-06-02"));
  let receipt = "";
  step("a receipt with an exchange gain", { "operating: Received from customers": 370_000 }, () => {
    receipt = idOf(createReceipt(b, u, { ...rated("USD", "3.7", day), customerId: alpha, date: day, bankAccountId: ledgerOf(usd), amount: "1000", allocations: [{ invoiceId: usdInvoice, amount: "1000" }] } as never));
  });
  step("a receipt edited to less", { "operating: Received from customers": -70_000 }, () => sqlite.transaction(() => {
    const lines = sqlite.prepare("SELECT account_id, customer_id FROM journal_lines jl INNER JOIN journal_entries je ON je.id = jl.journal_entry_id WHERE je.source_type = 'receipt' AND je.source_id = ? AND account_id IN (?, 'acct-ar-1100') ORDER BY debit_minor DESC").all(receipt, ledgerOf(usd)) as { account_id: string; customer_id: string | null }[];
    supersedePosting(sqlite, { sourceType: "receipt" as never, documentId: receipt, documentLabel: "Receipt", documentNumber: "R", taxDate: day });
    postTransaction(sqlite, { sourceType: "receipt", sourceId: receipt, date: day, description: "Receipt, edited", lines: [
      { accountId: lines[0].account_id, description: "Bank", debitMinor: 300_000, currencyAmountMinor: 81_081 }, { accountId: lines[1].account_id, description: "Receivable", creditMinor: 300_000, customerId: lines[1].customer_id },
    ] });
  })());
  const edited = getReportDrilldown(b, u, { kind: "cash_flow", lineKey: "customers", ...window });
  assert.deepEqual(edited.rows.map((row) => [row.debitMinor, row.creditMinor]), [[300_000, 0]], "not money in and out");

  const fromCustomersToday = () => flow({ dateFrom: today })["operating: Received from customers"] ?? 0;
  const beforeVoid = fromCustomersToday();
  step("a receipt voided", {}, () => voidReceipt(b, u, idOf(createReceipt(b, u, { currencyCode: "AED", customerId: beta, date: "2025-05-20", bankAccountId: main, amount: "55" } as never))));
  assert.equal(fromCustomersToday() - beforeVoid, -5_500, "taken off on the day of the void");

  const owed = bill(steel, "2025-06-03", [{ unitPrice: "100" }]);
  step("a payment", { "operating: Paid to suppliers": -10_500 }, () => createSupplierPayment(b, u, { currencyCode: "AED", supplierId: steel, date: day, bankAccountId: main, amount: "105", allocations: [{ invoiceId: owed, amount: "105" }] } as never));

  step("a customer refund", { "operating: Received from customers": -5_250 }, () => {
    const refunded = sale(gamma, "2025-06-04", [{ unitPrice: "50" }]);
    createReceipt(b, u, { currencyCode: "AED", customerId: gamma, date: "2025-05-30", bankAccountId: main, amount: "52.50", allocations: [] } as never);
    const receiptId = pluck<string>("SELECT id FROM receipts WHERE customer_id = ? ORDER BY rowid DESC LIMIT 1", gamma);
    void refunded;
    createCustomerRefund(b, u, { sourceKind: "payment", sourceId: receiptId, bankAccountId: main, date: day, amount: "52.50", reference: "" } as never);
  });

  const bankLine = (accountId: string, amount: string, taxCodeId = "tax-out-of-scope") => ({ accountId, taxCodeId, description: "Line", amount });
  let spent = "";
  step("a bank payment with several lines and VAT", { "operating: Operating Expenses": -20_000, "operating: General Purchases / Expenses": -5_000, "operating: VAT": -1_000, "investing: Fixed Assets": -300_000 }, () => {
    spent = idOf(bankTransactions.saveBankTransaction(b, u, { bankAccountId: aed, date: day, type: "money_out", description: "Costs", lines: [bankLine("acct-operating-expenses-6000", "210", VAT), bankLine(EXPENSE, "50"), bankLine("acct-fixed-assets-1500", "3000")] } as never, "post"));
  });
  step("a bank payment that is a draft", {}, () => bankTransactions.saveBankTransaction(b, u, { bankAccountId: aed, date: day, type: "money_out", description: "Draft", lines: [bankLine(EXPENSE, "1")] } as never, "draft"));
  step("a bank payment voided today", {}, () => bankTransactions.voidBankTransaction(b, u, spent));

  const loan = idOf(createAccount(b, u, { name: "Bank loan", groupId: "grp-current-liabilities", isActive: true } as never) as never ?? pluck("SELECT id FROM accounts WHERE name = 'Bank loan'"));
  step("a loan and the owner's money", { "financing: Bank loan": 1_000_000, "financing: Owner's Equity / Retained Earnings": 250_000, "operating: Sales": 1_000, "operating: VAT": 50 }, () =>
    bankTransactions.saveBankTransaction(b, u, { bankAccountId: aed, date: day, type: "money_in", description: "Funding", lines: [bankLine(loan, "10000"), bankLine("acct-equity-3000", "2500"), bankLine(SALES, "10.50", VAT)] } as never, "post"));

  step("a transfer between own accounts", {}, () => transfers.createBankTransfer(b, u, { fromBankAccountId: aed, toBankAccountId: pluck<string>("SELECT id FROM bank_accounts WHERE currency_code = 'AED' AND id <> ? LIMIT 1", aed), date: day, amount: "40" } as never));
  step("a transfer to another currency", { "Exchange differences": pluckFx() }, () => transferToDollars());
  function transferToDollars() { transfers.createBankTransfer(b, u, { fromBankAccountId: usd, toBankAccountId: aed, date: day, amount: "100", toAmount: "360" } as never); }
  /** 100 of the dollars leave at what the ledger carries them at: 3,000.00 / 810.81. */
  function pluckFx() { return 36_000 - Math.round((300_000 * 10_000) / 81_081); }

  step("a cheque from a customer, only once it clears", { "operating: Received from customers": 7_500 }, () => {
    const cheque = cheques.createPdc(b, u, { direction: "receivable", chequeNumber: "1001", issueDate: "2025-06-05", maturityDate: "2025-06-12", customerId: beta, bankAccountId: aed, amount: "75" } as never);
    assert.equal(flow(window)["operating: Received from customers"], 300_000 - 5_250);
    cheques.depositPdc(b, u, cheque, "2025-06-12" as never);
    cheques.clearPdc(b, u, cheque, "2025-06-13" as never);
  });

  // Journal entries made here can't use bank or cash accounts; imported ones can.
  step("an imported journal entry over bank, cash and an account", { "operating: Operating Expenses": -1_500 }, () => {
    const cash = pluck<string>("SELECT id FROM accounts WHERE subtype = 'cash' LIMIT 1");
    postTransaction(sqlite, { sourceType: "general", sourceId: "imported-1", date: day, description: "Imported", lines: [
      { accountId: "acct-operating-expenses-6000", description: "Fuel", debitMinor: 1_500 }, { accountId: cash, description: "Cash", debitMinor: 500 }, { accountId: main, description: "Bank", creditMinor: 2_000 },
    ] });
  });
  step("a journal entry without cash", {}, () => journals.saveManualJournal(b, u, { date: day, lines: [{ accountId: EXPENSE, debit: "9" }, { accountId: "acct-equity-3000", credit: "9" }] } as never, "post"));

  const revalue = { date: "2025-06-30", rates: Object.fromEntries(getFxRevaluationRateDefaults(b, u, "2025-06-30").map(({ code }) => [code, code === "USD" ? "4" : code === "BHD" ? "10" : "0.03"])) };
  let run = "";
  const before = negated(posted({ dateTo: "2025-06-30" }, "1", `a.id = '${ledgerOf(usd)}'`));
  step("a revaluation of the dollar account", { "Revaluation of foreign currency accounts": 71_081 * 4 - before }, () => { run = idOf(postFxRevaluation(b, u, revalue as never)); });
  step("a revaluation voided", { "Revaluation of foreign currency accounts": 0 - (71_081 * 4 - before) }, () => voidFxRevaluation(b, u, run));

  tradeTies();
  assert.deepEqual(sqlite.pragma("foreign_key_check"), []);

  // The print has the same balances.
  const { tables } = REPORT_PRINTS["cash-flow-statement"].build({ businessId: b, userId: u, currency: "AED", query: window, day: (iso) => iso });
  assert.equal(tables[0].rows.at(-1)!.cells[1], tables[1].rows.at(-1)!.cells[2]);
});
