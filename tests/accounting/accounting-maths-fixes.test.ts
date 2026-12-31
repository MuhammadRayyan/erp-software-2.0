import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";

// Accounting-maths fixes of 10 Dec 2026: currency decimals, reverse charge on
// sales, discount VAT shares, cash-basis P&L, trend, opening balances, seller name.
Object.assign(process.env, {
  ERP_DATA_DIR: mkdtempSync(path.join(tmpdir(), "modern-erp-maths-fixes-")),
  BETTER_AUTH_SECRET: "accounting-maths-fixes-2026-12-10",
  NODE_ENV: "test",
});

const { seedDemoData } = await import("../../src/core/db/seed");
const { getBusinessDb } = await import("../../src/core/db/business");
const { createCustomer } = await import("../../src/modules/customers/customer-service");
const { createSupplier } = await import("../../src/modules/suppliers/supplier-service");
const quotes = await import("../../src/modules/sales-quotes/quote-service");
const orders = await import("../../src/modules/sales-orders/sales-order-service");
const purchaseQuotes = await import("../../src/modules/purchase-quotes/purchase-quote-service");
const purchaseOrders = await import("../../src/modules/purchase-orders/purchase-order-service");
const { createInvoice, getInvoice } = await import("../../src/modules/sales-invoices/invoice-service");
const { createReceipt } = await import("../../src/modules/receipts/receipt-service");
const { saveCreditNote } = await import("../../src/modules/sales-credit-notes/credit-note-service");
const { savePurchaseInvoice } = await import("../../src/modules/purchase-invoices/purchase-invoice-service");
const { createSupplierPayment } = await import("../../src/modules/supplier-payments/supplier-payment-service");
const { saveDebitNote } = await import("../../src/modules/debit-notes/debit-note-service");
const { createCustomerRefund, createSupplierRefund } = await import("../../src/modules/settlement/party-credit-service");
const { saveBankTransaction } = await import("../../src/modules/banking/bank-transaction-service");
const { createTaxCode, updateTaxCode } = await import("../../src/modules/accounting/services/tax-code-service");
const { saveOpeningBalances, getOpeningBalances } = await import("../../src/modules/accounting/services/opening-balances-service");
const { getReceivablesAging, getPayablesAging } = await import("../../src/modules/reports/aging-service");
const { getProfitAndLoss, getMonthlyFinancialTrend } = await import("../../src/modules/reports/report-service");
const { saveCurrency, saveExchangeRate } = await import("../../src/modules/currency/exchange-rate");
const { saveInventoryItem } = await import("../../src/modules/inventory/inventory-item-service");
const { buildDocumentTemplateData } = await import("../../src/modules/document-templates/document-data-extractor");
const { invoiceInputSchema } = await import("../../src/modules/sales-invoices/invoice-input");
const { currencyDecimalsError, itemPriceInput, parseCurrencyAmountToMinor } = await import("../../src/modules/currency/conversion");
const { priceDocumentLines } = await import("../../src/modules/accounting/calculations/document-pricing");
const { taxCodeUsableFor } = await import("../../src/modules/tax/uae-vat-config");
const { getBusinessTodayIso } = await import("../../src/core/format");

const seeded = await seedDemoData();
const businessId = seeded.business.id;
const userId = seeded.admin.id;
const { sqlite } = getBusinessDb(businessId, userId);
const SALES = "acct-sales-4000";
const EXPENSE = "acct-purchases-6100";
const BANK = "acct-bank-1010";
const VAT5 = "tax-uae-vat-5";
const id = (value: unknown) => (typeof value === "string" ? value : (value as { id: string }).id);
const customer = (name: string) => createCustomer(businessId, userId, { name, isActive: true } as never) as unknown as string;
const supplier = (name: string) => createSupplier(businessId, userId, { name } as never) as unknown as string;
const saleLine = (unitPrice: string, taxCodeId = VAT5, quantity = "1", extra: Record<string, unknown> = {}) =>
  ({ description: "Work", quantity, unitPrice, salesAccountId: SALES, taxCodeId, ...extra });
const tradeLine = (unitPrice: string, taxCodeId = VAT5, quantity = "1") =>
  ({ description: "Work", quantity, unitPrice, discountType: "none" as const, discountValue: "0", taxCodeId });
const billLine = (unitPrice: string, taxCodeId = "tax-uae-vat-5-purchases", extra: Record<string, unknown> = {}) =>
  ({ description: "Goods", quantity: "1", unitPrice, expenseAccountId: EXPENSE, taxCodeId, ...extra });
const header = (table: string, docId: string) =>
  sqlite.prepare(`SELECT subtotal_minor, tax_minor, total_minor, base_total_minor FROM ${table} WHERE id = ?`).get(docId) as { subtotal_minor: number; tax_minor: number; total_minor: number; base_total_minor: number };
const journalBalanced = (sourceType: string, sourceId: string) => {
  const row = sqlite.prepare(`SELECT COALESCE(SUM(jl.debit_minor), 0) AS d, COALESCE(SUM(jl.credit_minor), 0) AS c FROM journal_lines jl JOIN journal_entries je ON je.id = jl.journal_entry_id WHERE je.source_type = ? AND je.source_id = ? AND je.status = 'posted'`).get(sourceType, sourceId) as { d: number; c: number };
  return row.d === row.c && row.d > 0;
};

// ---------------------------------------------------------------- 1. currency decimals

saveCurrency(businessId, userId, { code: "BHD", name: "Bahraini Dinar", symbol: "BD", minorUnit: 3, isActive: true });
saveExchangeRate(businessId, userId, { currencyCode: "BHD", rateDate: "2036-03-01", rateToBase: "9.741000", source: "CBUAE", sourceReference: "maths fixes" });
saveExchangeRate(businessId, userId, { currencyCode: "JPY", rateDate: "2036-03-01", rateToBase: "0.024500", source: "CBUAE", sourceReference: "maths fixes" });
const fxHeader = (code: string, rate: string) => ({ currencyCode: code, exchangeRateToBase: rate, exchangeRateDate: "2036-03-01", exchangeRateSource: "CBUAE" as const });
const bhd = fxHeader("BHD", "9.741000");
const jpy = fxHeader("JPY", "0.024500");

test("the shared money schema takes up to 4 decimals; the currency decides the rest", () => {
  const parse = (unitPrice: string) => invoiceInputSchema.safeParse({ customerId: "00000000-0000-4000-8000-000000000000", invoiceDate: "2036-03-01", dueDate: "2036-03-01", lines: [saleLine(unitPrice)] });
  for (const ok of ["1", "1.2", "1.25", "1.250", "1.2505", " 7.125 "]) assert.equal(parse(ok).success, true, ok);
  for (const bad of ["1.25555", "-1.250", "1e3", "abc", "", "1.", ".5", "12345678901"]) assert.equal(parse(bad).success, false, bad);
  assert.equal(parseCurrencyAmountToMinor("1.255", 3), 1255);
  assert.throws(() => parseCurrencyAmountToMinor("1.255", 2, "Unit price"), /Unit price must have no more than 2 decimal places/);
  assert.throws(() => parseCurrencyAmountToMinor("10.5", 0, "Unit price"), /Unit price must be a whole number/);
  assert.throws(() => parseCurrencyAmountToMinor("-1", 2), /must be a positive number/);
  assert.equal(currencyDecimalsError("1.255", 2, "AED"), "AED amounts have up to 2 decimals");
  assert.equal(currencyDecimalsError("1.255", 3, "BHD"), null);
  assert.equal(currencyDecimalsError("10.5", 0, "JPY"), "JPY amounts have no decimals");
  assert.equal(currencyDecimalsError("", 2, "AED"), null);
  // Item prices are stored in the base currency with 2 decimals.
  assert.deepEqual([itemPriceInput(1000, 3, "1"), itemPriceInput(1050, 0, "1"), itemPriceInput(1049, 0, "1"), itemPriceInput(1234, 2, "1")], ["10.000", "11", "10", "12.34"]);
  // Another currency: converted at the document's rate, rounded half up; empty without one or while it is typed.
  assert.deepEqual([itemPriceInput(275000, 2, "3.6725"), itemPriceInput(275000, 0, "0.0243"), itemPriceInput(275000, 3, "9.74"), itemPriceInput(0, 2, "3.6725")], ["748.81", "113169", "282.341", "0.00"]);
  assert.deepEqual(["", "0", "0.00", "3.", "abc", "-1"].map((rate) => itemPriceInput(275000, 2, rate)), ["", "", "", "", "", ""]);
});

test("BHD: 3 decimals through quote → order → invoice → receipt → credit note, and more are refused", () => {
  const customerId = customer("Manama Trading WLL");
  const lines = [tradeLine("1.250", VAT5, "3"), tradeLine("0.005", VAT5, "1")];
  const quoteId = quotes.saveSalesQuote(businessId, userId, { ...bhd, customerId, date: "2036-03-01", lines } as never, "issue");
  const quote = quotes.getSalesQuote(businessId, userId, quoteId)!;
  assert.equal(quote.lines[0].unitPriceMinor, 1250);
  const orderId = orders.saveSalesOrder(businessId, userId, { ...bhd, customerId, date: "2036-03-01", salesQuoteId: quoteId, lines } as never, "issue");
  assert.equal(orders.getSalesOrder(businessId, userId, orderId)!.lines[1].unitPriceMinor, 5);

  const invoiceId = createInvoice(businessId, userId, {
    ...bhd, customerId, salesOrderId: orderId, invoiceDate: "2036-03-01", taxDate: "2036-03-01", dueDate: "2036-03-31", supplyEmirate: "dubai",
    lines: [saleLine("1.250", VAT5, "3"), saleLine("0.005")],
  } as never, "post");
  // 3 × 1.250 + 0.005 = 3.755; VAT 5% on the category = 0.18775 → 0.188 (half up at the 3rd decimal);
  // BHD 3.943 × 9.741 = AED 38.409 → 38.41.
  assert.deepEqual(header("sales_invoices", invoiceId), { subtotal_minor: 3755, tax_minor: 188, total_minor: 3943, base_total_minor: 3841 });
  assert.ok(journalBalanced("sales_invoice", invoiceId));

  assert.throws(() => createReceipt(businessId, userId, { ...bhd, customerId, invoiceId, date: "2036-03-02", bankAccountId: BANK, amount: "1.2555" } as never), /no more than 3 decimal places/);
  assert.throws(() => createReceipt(businessId, userId, { ...bhd, customerId, invoiceId, date: "2036-03-02", bankAccountId: BANK, amount: "1.25555" } as never), /Enter a valid amount/);
  const receipt = createReceipt(businessId, userId, { ...bhd, customerId, invoiceId, date: "2036-03-02", bankAccountId: BANK, amount: "1.255" } as never);
  assert.equal(sqlite.prepare("SELECT amount_minor FROM receipts WHERE id = ?").pluck().get(id(receipt)), 1255);
  assert.ok(journalBalanced("receipt", id(receipt)));

  const noteId = saveCreditNote(businessId, userId, {
    ...bhd, customerId, einvoiceReasonCode: "DL8.61.1.D", sourceInvoiceId: invoiceId, date: "2036-03-03", taxDate: "2036-03-03", supplyEmirate: "dubai", reason: "Return",
    lines: [saleLine("0.125", VAT5, "2")],
  } as never, "post");
  assert.deepEqual(header("sales_credit_notes", id(noteId)), { subtotal_minor: 250, tax_minor: 13, total_minor: 263, base_total_minor: 256 });
  assert.ok(journalBalanced("sales_credit_note", id(noteId)));
  assert.equal(getInvoice(businessId, userId, invoiceId)!.invoice.totalMinor, 3943);

  // A fixed discount takes the currency's decimals; a percentage keeps 2.
  const discounted = createInvoice(businessId, userId, {
    ...bhd, customerId, invoiceDate: "2036-03-01", dueDate: "2036-03-31", supplyEmirate: "dubai",
    documentDiscountType: "fixed", documentDiscountValue: "0.125", lines: [saleLine("10.000")],
  } as never, "draft");
  assert.equal(header("sales_invoices", discounted).subtotal_minor, 9875);
  assert.throws(() => createInvoice(businessId, userId, { ...bhd, customerId, invoiceDate: "2036-03-01", dueDate: "2036-03-31", documentDiscountType: "percentage", documentDiscountValue: "1.255", lines: [saleLine("10.000")] } as never, "draft"), /Invalid discount percentage/);
  assert.throws(() => createInvoice(businessId, userId, { ...bhd, customerId, invoiceDate: "2036-03-01", dueDate: "2036-03-31", lines: [saleLine("1.2505")] } as never, "draft"), /Unit price must have no more than 3 decimal places/);
});

test("AED stays at 2 decimals; .5 fils rounds half up; huge amounts fail cleanly", () => {
  const customerId = customer("Dirham Rounding LLC");
  const base = { customerId, invoiceDate: "2036-03-05", taxDate: "2036-03-05", dueDate: "2036-03-05", supplyEmirate: "dubai" };
  assert.throws(() => createInvoice(businessId, userId, { ...base, lines: [saleLine("1.250")] } as never, "draft"), /Unit price must have no more than 2 decimal places/);
  assert.throws(() => createInvoice(businessId, userId, { ...base, lines: [saleLine("1.255")] } as never, "draft"), /no more than 2 decimal places/);
  const invoiceId = createInvoice(businessId, userId, { ...base, lines: [saleLine("0.10")] } as never, "post");
  assert.deepEqual(header("sales_invoices", invoiceId), { subtotal_minor: 10, tax_minor: 1, total_minor: 11, base_total_minor: 11 }, "5% of 0.10 = 0.005 → 0.01");
  assert.throws(() => createReceipt(businessId, userId, { customerId, invoiceId, date: "2036-03-05", bankAccountId: BANK, amount: "0.105" } as never), /no more than 2 decimal places/);
  assert.throws(() => createReceipt(businessId, userId, { customerId, invoiceId, date: "2036-03-05", bankAccountId: BANK, amount: "-0.11" } as never), /Enter a valid amount/);
  assert.throws(() => createInvoice(businessId, userId, { ...base, lines: [saleLine("9999999999.99", VAT5, "99999999")] } as never, "draft"), /too large/);
  const big = createInvoice(businessId, userId, { ...base, lines: [saleLine("9999999999.99", "tax-out-of-scope")] } as never, "post");
  assert.equal(header("sales_invoices", big).total_minor, 999_999_999_999);
});

test("JPY (0 decimals): whole numbers only, VAT rounds to the yen", () => {
  const customerId = customer("Tokyo KK");
  const base = { ...jpy, customerId, invoiceDate: "2036-03-01", taxDate: "2036-03-01", dueDate: "2036-03-01", supplyEmirate: "dubai" };
  assert.throws(() => createInvoice(businessId, userId, { ...base, lines: [saleLine("10.5")] } as never, "draft"), /Unit price must be a whole number/);
  const invoiceId = createInvoice(businessId, userId, { ...base, lines: [saleLine("1010")] } as never, "post");
  // 5% of 1010 = 50.5 → 51. Base: net and VAT are converted separately (24.745 → 24.75, 1.2495 → 1.25),
  // so 26.00 rather than 1061 × 0.0245 = 25.99 — the per-line conversion left as is (see the report, item 7).
  assert.deepEqual(header("sales_invoices", invoiceId), { subtotal_minor: 1010, tax_minor: 51, total_minor: 1061, base_total_minor: 2600 });
  assert.throws(() => createReceipt(businessId, userId, { ...jpy, customerId, invoiceId, date: "2036-03-02", bankAccountId: BANK, amount: "1061.0" } as never), /whole number/);
  const receipt = createReceipt(businessId, userId, { ...jpy, customerId, invoiceId, date: "2036-03-02", bankAccountId: BANK, amount: "1061" } as never);
  assert.ok(journalBalanced("receipt", id(receipt)));
});

// ---------------------------------------------------------------- 2. reverse charge / import on sales

test("reverse-charge and import tax codes are purchase-only", () => {
  const base = { rate: "5", isRecoverable: true, salesTaxAccountId: "acct-vat-payable-2100", purchaseTaxAccountId: "acct-input-vat-2110", isActive: true, exemptionReasonCode: "" };
  for (const vatCategory of ["reverse_charge", "import"] as const) {
    for (const direction of ["both", "sales"] as const) {
      assert.throws(() => createTaxCode(businessId, userId, { ...base, name: `Bad ${vatCategory} ${direction}`, direction, vatCategory } as never), /for purchases only/);
    }
  }
  createTaxCode(businessId, userId, { ...base, name: "RC purchases ok", direction: "purchases", vatCategory: "reverse_charge" } as never);
  const good = sqlite.prepare("SELECT id FROM tax_codes WHERE name = 'RC purchases ok'").pluck().get() as string;
  assert.throws(() => updateTaxCode(businessId, userId, good, { ...base, name: "RC purchases ok", direction: "both", vatCategory: "reverse_charge" } as never), /for purchases only/);
  assert.equal(taxCodeUsableFor({ direction: "both", vatCategory: "reverse_charge" }, "sales"), false);
  assert.equal(taxCodeUsableFor({ direction: "both", vat_category: "import" }, "purchases"), true);
  assert.equal(taxCodeUsableFor({ direction: "both", vatCategory: "standard" }, "sales"), true);
  assert.equal(taxCodeUsableFor({ direction: "purchases", vatCategory: "standard" }, "sales"), false);
});

test("tax code changes are recorded in the activity log, with what changed", () => {
  const base = { rate: "5", direction: "both", vatCategory: "standard", isRecoverable: true, salesTaxAccountId: "acct-vat-payable-2100", purchaseTaxAccountId: "acct-input-vat-2110", isActive: true, exemptionReasonCode: "" };
  createTaxCode(businessId, userId, { ...base, name: "Logged VAT 5%" } as never);
  const id = sqlite.prepare("SELECT id FROM tax_codes WHERE name = 'Logged VAT 5%'").pluck().get() as string;
  // Only Active changes: an activate/deactivate entry.
  updateTaxCode(businessId, userId, id, { ...base, name: "Logged VAT 5%", isActive: false } as never);
  // Active and the rate change together: an update that says it was activated, with the old values.
  updateTaxCode(businessId, userId, id, { ...base, name: "Logged VAT 5%", rate: "0", isActive: true } as never);
  const rows = sqlite.prepare("SELECT action, summary, details_json FROM activity_logs WHERE entity_type = 'tax_code' AND entity_id = ? ORDER BY rowid").all(id) as { action: string; summary: string; details_json: string | null }[];
  assert.deepEqual(rows.map((row) => [row.action, row.summary]), [
    ["created", 'Created tax code "Logged VAT 5%"'],
    ["updated", 'Deactivated tax code "Logged VAT 5%"'],
    ["updated", 'Updated tax code "Logged VAT 5%" (activated): Rate: 5% → 0%; Sales tax account: VAT charged on sales → empty; Purchase tax account: VAT paid on purchases → empty'],
  ]);
  const last = JSON.parse(rows[2].details_json ?? "{}");
  assert.equal(last.rateBasisPoints, 0);
  assert.equal(last.previous.rateBasisPoints, 500);
  assert.equal(last.previous.isActive, false);
});

test("an old reverse-charge code saved as 'both' is refused on every sales document and still works on purchases", () => {
  const now = new Date().toISOString();
  sqlite.prepare(`INSERT INTO tax_codes (id, name, rate_basis_points, sales_tax_account_id, purchase_tax_account_id, direction, vat_category, is_recoverable, is_active, created_at, updated_at)
    VALUES ('tax-legacy-rc-both', 'Legacy RC both', 500, 'acct-vat-payable-2100', 'acct-input-vat-2110', 'both', 'reverse_charge', 1, 1, ?, ?)`).run(now, now);
  sqlite.prepare(`INSERT INTO tax_codes (id, name, rate_basis_points, sales_tax_account_id, purchase_tax_account_id, direction, vat_category, is_recoverable, is_active, created_at, updated_at)
    VALUES ('tax-legacy-import-both', 'Legacy import both', 500, 'acct-vat-payable-2100', 'acct-input-vat-2110', 'both', 'import', 1, 1, ?, ?)`).run(now, now);
  const customerId = customer("RC Sales Customer");
  const supplierId = supplier("RC Supplier GmbH");
  for (const code of ["tax-legacy-rc-both", "tax-legacy-import-both"]) {
    const refused = /for purchases only/;
    assert.throws(() => quotes.saveSalesQuote(businessId, userId, { customerId, date: "2036-04-01", lines: [tradeLine("1000.00", code)] } as never, "draft"), refused, `quote ${code}`);
    assert.throws(() => orders.saveSalesOrder(businessId, userId, { customerId, date: "2036-04-01", lines: [tradeLine("1000.00", code)] } as never, "draft"), refused, `order ${code}`);
    for (const intent of ["draft", "post"] as const) {
      assert.throws(() => createInvoice(businessId, userId, { customerId, invoiceDate: "2036-04-01", dueDate: "2036-04-01", supplyEmirate: "dubai", lines: [saleLine("1000.00", code)] } as never, intent), refused, `invoice ${intent} ${code}`);
    }
    // Mixed with a normal line: still refused (no half-priced document).
    assert.throws(() => createInvoice(businessId, userId, { customerId, invoiceDate: "2036-04-01", dueDate: "2036-04-01", supplyEmirate: "dubai", lines: [saleLine("10.00"), saleLine("1000.00", code)] } as never, "draft"), refused);
    const sourceInvoiceId = createInvoice(businessId, userId, { customerId, invoiceDate: "2036-04-01", dueDate: "2036-04-01", supplyEmirate: "dubai", lines: [saleLine("1000.00")] } as never, "post");
    assert.throws(() => saveCreditNote(businessId, userId, { customerId, einvoiceReasonCode: "DL8.61.1.D", sourceInvoiceId, date: "2036-04-02", reason: "x", lines: [saleLine("100.00", code)] } as never, "post"), refused, `credit note ${code}`);
    assert.throws(() => saveBankTransaction(businessId, userId, {
      bankAccountId: (sqlite.prepare("SELECT id FROM bank_accounts WHERE ledger_account_id = ?").pluck().get(BANK) as string), date: "2036-04-01", taxDate: "2036-04-01", supplyEmirate: "dubai", type: "money_in", reference: "", description: "x", statementLineId: "",
      lines: [{ accountId: SALES, taxCodeId: code, projectId: "", description: "x", amount: "105.00" }],
    } as never, "post"), /purchase invoice/i, `bank money in ${code}`);
  }
  // Purchases: self-assessed — the supplier is owed the net, VAT both ways.
  const billId = savePurchaseInvoice(businessId, userId, { supplierId, supplierInvoiceNumber: "RC-1", invoiceDate: "2036-04-01", taxDate: "2036-04-01", dueDate: "2036-04-01", lines: [billLine("1000.00", "tax-legacy-rc-both")] } as never, "post");
  assert.deepEqual(header("purchase_invoices", id(billId)), { subtotal_minor: 100_000, tax_minor: 5_000, total_minor: 100_000, base_total_minor: 100_000 });
  assert.ok(journalBalanced("purchase_invoice", id(billId)));
  const pq = purchaseQuotes.savePurchaseQuote(businessId, userId, { supplierId, date: "2036-04-01", lines: [tradeLine("1000.00", "tax-legacy-rc-both")] } as never, "draft");
  assert.ok(pq);
  const po = purchaseOrders.savePurchaseOrder(businessId, userId, { supplierId, date: "2036-04-01", lines: [tradeLine("1000.00", "tax-legacy-import-both")] } as never, "draft");
  assert.ok(po);
});

// ---------------------------------------------------------------- 3. discount VAT shares

test("discount on the total: no line's VAT share is negative and the shares add up exactly (8,000 random documents)", () => {
  let seed = 20261210;
  const rand = (n: number) => { seed = (seed * 48271) % 2147483647; return seed % n; };
  const rates = [0, 500, 500, 500, 1000, 10_000];
  let checked = 0;
  for (let doc = 0; doc < 8000; doc++) {
    const inclusive = rand(2) === 1;
    const purchases = rand(3) === 0;
    const count = 1 + rand(8);
    const lines = Array.from({ length: count }, () => {
      const rate = rates[rand(rates.length)];
      const selfAssessed = purchases && rate > 0 && rand(4) === 0;
      const scale = [10, 1000, 100_000, 10_000_000][rand(4)];
      return { baseMinor: rand(scale), rateBasisPoints: rate, selfAssessed, groupKey: `${rate}|${selfAssessed ? "self" : "charged"}` };
    });
    const total = lines.reduce((sum, line) => sum + line.baseMinor, 0);
    const discount = rand(2) === 0
      ? { type: "percentage" as const, value: (rand(10_001) / 100).toFixed(2) }
      : { type: "fixed" as const, value: (rand(total + 1) / 100).toFixed(2) };
    for (const calculationVersion of [1, 2]) {
      const options = { amountsIncludeTax: inclusive, calculationVersion, minorUnit: 2 };
      const priced = priceDocumentLines(lines, { ...options, discount });
      const undiscounted = priceDocumentLines(lines, { ...options, discount: { type: "none", value: "0" } });
      priced.lines.forEach((line, index) => {
        for (const key of ["documentDiscountNetMinor", "documentDiscountTaxMinor", "documentDiscountGrossMinor"] as const) {
          assert.ok(line[key] >= 0, `doc ${doc} v${calculationVersion} line ${index} ${key} = ${line[key]}`);
        }
        assert.ok(line.netAmountMinor >= 0 && line.taxAmountMinor >= 0 && line.grossAmountMinor >= 0);
        const self = lines[index].selfAssessed;
        if (inclusive && !self) assert.equal(line.documentDiscountGrossMinor, line.documentDiscountShareMinor);
        else assert.equal(line.documentDiscountNetMinor, line.documentDiscountShareMinor);
      });
      assert.equal(priced.documentDiscountNetMinor, undiscounted.subtotalMinor - priced.subtotalMinor, `doc ${doc} net`);
      assert.equal(priced.documentDiscountTaxMinor, undiscounted.taxMinor - priced.taxMinor, `doc ${doc} tax`);
      assert.equal(priced.documentDiscountGrossMinor, undiscounted.totalMinor - priced.totalMinor, `doc ${doc} gross`);
      assert.equal(priced.lines.reduce((sum, line) => sum + line.documentDiscountShareMinor, 0), priced.documentDiscountMinor);
      checked++;
    }
  }
  assert.equal(checked, 16_000);
});

test("the documents that used to get a −1 fil VAT share now share it out evenly, and post and print the same totals", () => {
  const price = (bases: number[], value: string) => priceDocumentLines(
    bases.map((baseMinor) => ({ baseMinor, rateBasisPoints: 500, selfAssessed: false, groupKey: "standard|500|charged" })),
    { amountsIncludeTax: false, calculationVersion: 2, minorUnit: 2, discount: { type: "percentage", value } },
  );
  // Before the fix: [-1, 11, 7, 1, 2] (line 1 lost a fil of VAT it never had).
  assert.deepEqual(price([7, 2911, 1712, 202, 683], "7.29").lines.map((line) => line.documentDiscountTaxMinor), [0, 11, 6, 1, 2]);
  // Before: [-1, 0, 0, 1, 0, 0].
  assert.deepEqual(price([291, 1179, 452, 2372, 2019, 669], "0.15").lines.map((line) => line.documentDiscountTaxMinor), [0, 0, 0, 0, 0, 0]);

  const customerId = customer("Discount Share Customer");
  const invoiceId = createInvoice(businessId, userId, {
    customerId, invoiceDate: "2036-05-01", taxDate: "2036-05-01", dueDate: "2036-05-01", supplyEmirate: "dubai",
    documentDiscountType: "percentage", documentDiscountValue: "7.29",
    lines: [saleLine("0.07"), saleLine("29.11"), saleLine("17.12"), saleLine("2.02"), saleLine("6.83")],
  } as never, "post");
  const lines = sqlite.prepare("SELECT tax_amount_minor, document_discount_tax_minor, document_discount_net_minor FROM sales_invoice_lines WHERE invoice_id = ? ORDER BY position").all(invoiceId) as { tax_amount_minor: number; document_discount_tax_minor: number; document_discount_net_minor: number }[];
  assert.ok(lines.every((line) => line.document_discount_tax_minor >= 0));
  const h = header("sales_invoices", invoiceId);
  assert.equal(lines.reduce((sum, line) => sum + line.tax_amount_minor, 0), h.tax_minor);
  const taxEntries = sqlite.prepare("SELECT COALESCE(SUM(vat_amount_minor), 0) FROM tax_entries WHERE source_id = ?").pluck().get(invoiceId);
  assert.equal(taxEntries, h.tax_minor, "VAT return figures = invoice VAT");
  assert.ok(journalBalanced("sales_invoice", invoiceId));
  const pdf = buildDocumentTemplateData(businessId, userId, "Biz", "AED", "sales-invoice", invoiceId).data;
  assert.equal(pdf.tax, buildDocumentTemplateData(businessId, userId, "Biz", "AED", "sales-invoice", invoiceId).data.tax);
  assert.match(pdf.total, new RegExp((h.total_minor / 100).toFixed(2)));
});

// ---------------------------------------------------------------- 4. cash-basis P&L

const pnl = (from: string, to: string, basis: "cash" | "accrual" = "cash") =>
  Object.fromEntries(getProfitAndLoss(businessId, userId, from, to, basis).map((row) => [row.id, row.net_minor]));
const pnlTypes = (from: string, to: string) => new Set(getProfitAndLoss(businessId, userId, from, to, "cash").map((row) => row.type));

test("cash P&L: a refunded credit note reduces sales; partial payments count pro rata", () => {
  const customerId = customer("Cash Basis Customer");
  const invoiceId = createInvoice(businessId, userId, { customerId, invoiceDate: "2037-02-01", taxDate: "2037-02-01", dueDate: "2037-02-01", supplyEmirate: "dubai", lines: [saleLine("1000.00")] } as never, "post");
  createReceipt(businessId, userId, { customerId, invoiceId, date: "2037-02-02", bankAccountId: BANK, amount: "1050.00" } as never);
  const noteId = id(saveCreditNote(businessId, userId, { customerId, einvoiceReasonCode: "DL8.61.1.D", sourceInvoiceId: invoiceId, date: "2037-02-03", taxDate: "2037-02-03", supplyEmirate: "dubai", reason: "Return", lines: [saleLine("200.00")] } as never, "post"));
  assert.equal(pnl("2037-02-01", "2037-02-28")[SALES], 100_000, "nothing refunded yet: the credit is still the customer's");
  createCustomerRefund(businessId, userId, { noteId, date: "2037-02-04", bankAccountId: BANK, amount: "210.00" } as never);
  assert.equal(pnl("2037-02-01", "2037-02-28")[SALES], 80_000, "1,000 received − 200 refunded (VAT excluded both ways)");
  assert.equal(pnl("2037-02-01", "2037-02-28", "accrual")[SALES], 80_000);
  // A partial refund in a later month counts in that month, pro rata.
  const invoice2 = createInvoice(businessId, userId, { customerId, invoiceDate: "2037-03-01", taxDate: "2037-03-01", dueDate: "2037-03-01", supplyEmirate: "dubai", lines: [saleLine("1000.00")] } as never, "post");
  createReceipt(businessId, userId, { customerId, invoiceId: invoice2, date: "2037-03-02", bankAccountId: BANK, amount: "525.00" } as never);
  assert.equal(pnl("2037-03-01", "2037-03-31")[SALES], 50_000, "half paid → half the sales");
  const note2 = id(saveCreditNote(businessId, userId, { customerId, einvoiceReasonCode: "DL8.61.1.D", sourceInvoiceId: invoice2, date: "2037-03-03", taxDate: "2037-03-03", supplyEmirate: "dubai", reason: "Return", lines: [saleLine("1000.00")] } as never, "post"));
  createCustomerRefund(businessId, userId, { noteId: note2, date: "2037-04-04", bankAccountId: BANK, amount: "105.00" } as never);
  assert.equal(pnl("2037-04-01", "2037-04-30")[SALES], -10_000, "refund 105 incl. VAT → −100 sales");
});

test("cash P&L in foreign currency uses the invoice's base amounts; FX difference shows separately", () => {
  saveExchangeRate(businessId, userId, { currencyCode: "USD", rateDate: "2037-05-01", rateToBase: "3.672500", source: "CBUAE", sourceReference: "cash pnl" });
  saveExchangeRate(businessId, userId, { currencyCode: "USD", rateDate: "2037-05-10", rateToBase: "3.700000", source: "Manual", sourceReference: "cash pnl receipt" });
  const customerId = customer("Cash Basis USD Customer");
  const usd = { currencyCode: "USD", exchangeRateToBase: "3.672500", exchangeRateDate: "2037-05-01", exchangeRateSource: "CBUAE" as const };
  const invoiceId = createInvoice(businessId, userId, { ...usd, customerId, invoiceDate: "2037-05-01", taxDate: "2037-05-01", dueDate: "2037-05-01", supplyEmirate: "dubai", lines: [saleLine("100.00")] } as never, "post");
  createReceipt(businessId, userId, { customerId, invoiceId, date: "2037-05-10", bankAccountId: BANK, amount: "52.50", currencyCode: "USD", exchangeRateToBase: "3.700000", exchangeRateDate: "2037-05-10", exchangeRateSource: "Manual" } as never);
  const rows = pnl("2037-05-01", "2037-05-31");
  assert.equal(rows[SALES], 18_363, "half of USD 100 at 3.6725 = AED 183.625 → 183.63");
  assert.equal(rows["acct-realized-fx-gain-4200"], 144, "USD 52.50 × (3.70 − 3.6725) = 1.44");
});

test("cash P&L on the purchase side: non-recoverable VAT is a cost, stock lines count as cost of sales, debit-note refunds reduce the cost", () => {
  createTaxCode(businessId, userId, { name: "VAT 5% blocked", rate: "5", direction: "purchases", vatCategory: "standard", isRecoverable: false, salesTaxAccountId: "", purchaseTaxAccountId: "", isActive: true, exemptionReasonCode: "" } as never);
  const blocked = sqlite.prepare("SELECT id FROM tax_codes WHERE name = 'VAT 5% blocked'").pluck().get() as string;
  saveInventoryItem(businessId, userId, { trackStock: true, sku: "CASH-STOCK", name: "Cash stock", unitId: sqlite.prepare("SELECT id FROM units_of_measure LIMIT 1").pluck().get() as string, salesPrice: "20.00", purchasePrice: "10.00", salesAccountId: SALES, inventoryAssetAccountId: "acct-inventory-1210", costOfSalesAccountId: "acct-cost-sales-5000", isActive: true } as never);
  const itemId = sqlite.prepare("SELECT id FROM inventory_items WHERE sku = 'CASH-STOCK'").pluck().get() as string;
  const supplierId = supplier("Cash Basis Supplier");
  const billId = id(savePurchaseInvoice(businessId, userId, {
    supplierId, supplierInvoiceNumber: "CB-1", invoiceDate: "2037-06-01", taxDate: "2037-06-01", dueDate: "2037-06-01",
    lines: [billLine("1000.00", blocked), billLine("400.00", "tax-uae-vat-5-purchases"), billLine("100.00", "tax-uae-vat-5-purchases", { itemId, quantity: "10", unitPrice: "10.00" })],
  } as never, "post"));
  // Total 1,050 + 420 + 105 = 1,575; pay all of it.
  createSupplierPayment(businessId, userId, { supplierId, purchaseInvoiceId: billId, date: "2037-06-02", bankAccountId: BANK, amount: "1575.00" } as never);
  const june = pnl("2037-06-01", "2037-06-30");
  assert.equal(june[EXPENSE], 105_000 + 40_000, "blocked VAT 50 is part of the cost; recoverable VAT is not");
  assert.equal(june["acct-cost-sales-5000"], 10_000, "stock paid for counts as its cost of sales");
  assert.equal(june["acct-inventory-1210"], undefined);
  assert.deepEqual([...pnlTypes("2037-06-01", "2037-06-30")].sort(), ["expense"]);
  const accrual = pnl("2037-06-01", "2037-06-30", "accrual");
  assert.equal(accrual[EXPENSE], 145_000, "same cost as the accrual basis once paid in full");

  const debitNoteId = id(saveDebitNote(businessId, userId, { supplierId, purchaseInvoiceId: billId, date: "2037-07-01", taxDate: "2037-07-01", lines: [billLine("200.00", blocked)] } as never, "post"));
  createSupplierRefund(businessId, userId, { noteId: debitNoteId, date: "2037-07-02", bankAccountId: BANK, amount: "105.00" } as never);
  assert.equal(pnl("2037-07-01", "2037-07-31")[EXPENSE], -10_500, "half the debit note (210 incl. blocked VAT) refunded → −105 cost");
});

// ---------------------------------------------------------------- 5. trend

test("the monthly trend shows a month with net credit notes as negative revenue", () => {
  const today = getBusinessTodayIso();
  const [year, month] = today.split("-").map(Number);
  const prior = new Date(Date.UTC(year, month - 3, 15)).toISOString().slice(0, 10);
  const key = prior.slice(0, 7);
  const revenueOf = () => getMonthlyFinancialTrend(businessId, userId, 6).find((row) => row.month === key)!;
  const before = revenueOf();
  const customerId = customer("Trend Customer");
  const invoiceId = createInvoice(businessId, userId, { customerId, invoiceDate: "2020-01-15", taxDate: "2020-01-15", dueDate: "2020-01-15", supplyEmirate: "dubai", lines: [saleLine("100000.00")] } as never, "post");
  const credit = before.revenueMinor + 50_000;
  saveCreditNote(businessId, userId, { customerId, einvoiceReasonCode: "DL8.61.1.D", sourceInvoiceId: invoiceId, date: prior, taxDate: prior, supplyEmirate: "dubai", reason: "Return", lines: [saleLine((credit / 100).toFixed(2))] } as never, "post");
  const after = revenueOf();
  assert.equal(after.revenueMinor, -50_000, "credits 500 above the month's sales");
  assert.equal(after.netIncomeMinor, after.revenueMinor - after.expensesMinor);
});

// ---------------------------------------------------------------- 6. opening balances

test("opening balances refuse the receivable and payable control accounts; other accounts and the aging tie-out are unaffected", () => {
  assert.throws(() => saveOpeningBalances(businessId, userId, "2019-12-31", [{ accountId: "acct-ar-1100", debitMinor: 100_000, creditMinor: 0 }]), /Accounts receivable cannot take an opening balance.*sales invoice/);
  assert.throws(() => saveOpeningBalances(businessId, userId, "2019-12-31", [{ accountId: "acct-ap-2000", debitMinor: 0, creditMinor: 100_000 }]), /Accounts payable cannot take an opening balance.*purchase invoice/);
  // Zero rows for the control accounts (what the form sends) are fine.
  saveOpeningBalances(businessId, userId, "2019-12-31", [
    { accountId: "acct-ar-1100", debitMinor: 0, creditMinor: 0 },
    { accountId: "acct-ap-2000", debitMinor: 0, creditMinor: 0 },
    { accountId: BANK, debitMinor: 250_000, creditMinor: 0 },
    { accountId: "acct-equity-3000", debitMinor: 0, creditMinor: 250_000 },
  ]);
  assert.equal(getOpeningBalances(businessId, userId).totalDebitsMinor, 250_000);
  for (const aging of [getReceivablesAging(businessId, userId, "2020-06-30"), getPayablesAging(businessId, userId, "2020-06-30")]) {
    assert.equal(aging.tieOut.differenceMinor, 0, JSON.stringify(aging.tieOut));
  }
  // A control-account balance saved before the rule can still be cleared.
  const entryId = sqlite.prepare("SELECT id FROM journal_entries WHERE source_type = 'opening_balance'").pluck().get() as string;
  sqlite.prepare("INSERT INTO journal_lines (id, journal_entry_id, account_id, description, debit_minor, credit_minor, position) VALUES ('legacy-ar-ob', ?, 'acct-ar-1100', 'legacy', 5000, 0, 9)").run(entryId);
  sqlite.prepare("INSERT INTO journal_lines (id, journal_entry_id, account_id, description, debit_minor, credit_minor, position) VALUES ('legacy-ar-ob-eq', ?, 'acct-equity-3000', 'legacy', 0, 5000, 10)").run(entryId);
  assert.throws(() => saveOpeningBalances(businessId, userId, "2019-12-31", getOpeningBalances(businessId, userId).accounts), /Accounts receivable cannot/);
  saveOpeningBalances(businessId, userId, "2019-12-31", getOpeningBalances(businessId, userId).accounts.map((row) => row.accountId === "acct-ar-1100" ? { ...row, debitMinor: 0 } : row));
  assert.equal(getReceivablesAging(businessId, userId, "2020-06-30").tieOut.differenceMinor, 0);
});

// ---------------------------------------------------------------- seller name

test("tax documents print the legal name (draft and posted alike); other documents the trading name", () => {
  sqlite.prepare("UPDATE business_profile SET legal_name = 'Maths Fixes Trading LLC', trading_name = 'Maths Fixes'").run();
  const customerId = customer("Seller Name Customer");
  const draft = createInvoice(businessId, userId, { customerId, invoiceDate: "2036-06-01", dueDate: "2036-06-01", supplyEmirate: "dubai", lines: [saleLine("10.00")] } as never, "draft");
  const posted = createInvoice(businessId, userId, { customerId, invoiceDate: "2036-06-01", dueDate: "2036-06-01", supplyEmirate: "dubai", lines: [saleLine("10.00")] } as never, "post");
  const quoteId = quotes.saveSalesQuote(businessId, userId, { customerId, date: "2036-06-01", lines: [tradeLine("10.00")] } as never, "issue");
  const name = (type: string, docId: string) => buildDocumentTemplateData(businessId, userId, "Biz", "AED", type, docId).data.companyName;
  assert.equal(name("sales-invoice", draft), "Maths Fixes Trading LLC");
  assert.equal(name("sales-invoice", posted), "Maths Fixes Trading LLC");
  assert.equal(name("sales-quote", quoteId), "Maths Fixes");
});
