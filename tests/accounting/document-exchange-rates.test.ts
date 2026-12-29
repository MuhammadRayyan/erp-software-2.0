import assert from "node:assert/strict";
import test from "node:test";
import { addDaysIso } from "../../src/core/dates";
import { formatDate, getBusinessTodayIso } from "../../src/core/format";

// Documents in another currency: a draft is never refused for a rate, the last
// published one counts and keeps its date, one typed on a document is kept for
// the next, and a posted, unpaid invoice can get another date.

const { seedDemoData } = await import("../../src/core/db/seed");
const { getBusinessDb } = await import("../../src/core/db/business");
const { createCustomer } = await import("../../src/modules/customers/customer-service");
const { createSupplier } = await import("../../src/modules/suppliers/supplier-service");
const { saveCurrency, saveExchangeRate } = await import("../../src/modules/currency/exchange-rate");
const { getReceivablesAging, getPayablesAging } = await import("../../src/modules/reports/aging-service");
const { createReceipt } = await import("../../src/modules/receipts/receipt-service");
const invoices = await import("../../src/modules/sales-invoices/invoice-service");
const bills = await import("../../src/modules/purchase-invoices/purchase-invoice-service");
const quotes = await import("../../src/modules/sales-quotes/quote-service");
const { getDocumentViewData } = await import("../../src/modules/document-templates/document-data-extractor");

const seeded = await seedDemoData();
const b = seeded.business.id;
const u = seeded.admin.id;
const { sqlite } = getBusinessDb(b, u);
const today = getBusinessTodayIso();
const day = (back: number) => addDaysIso(today, -back);
const pluck = <T>(sql: string, ...params: unknown[]) => sqlite.prepare(sql).pluck().get(...params) as T;
const idOf = (value: unknown) => (typeof value === "string" ? value : (value as { id: string }).id);
sqlite.prepare("DELETE FROM exchange_rates").run();
for (const code of ["EUR", "GBP"]) saveCurrency(b, u, { code, name: code === "EUR" ? "Euro" : "Pound sterling", symbol: "", minorUnit: 2, isActive: true });
const rate = (currencyCode: string, rateDate: string, rateToBase: string, source: "CBUAE" | "Manual" = "CBUAE") => saveExchangeRate(b, u, { currencyCode, rateDate, rateToBase, source });
const customerId = createCustomer(b, u, { name: "Overseas Customer", isActive: true });
const supplierId = idOf(createSupplier(b, u, { name: "Overseas Supplier" } as never));
const VAT = "tax-uae-vat-5";
const line = (extra: object = {}) => ({ description: "Works", quantity: "1", unitPrice: "100", discountType: "none", discountValue: "0", taxCodeId: VAT, ...extra });
const input = (currencyCode: string, invoiceDate: string, extra: object = {}) => ({ customerId, invoiceDate, dueDate: today, currencyCode, lines: [line({ salesAccountId: "acct-sales-4000" })], ...extra }) as never;
const invoice = (currencyCode: string, invoiceDate: string, intent: "draft" | "post" = "post", extra: object = {}) => invoices.createInvoice(b, u, input(currencyCode, invoiceDate, extra), intent);
const rateOf = (id: string, table = "sales_invoices") => Object.values(sqlite.prepare(`SELECT exchange_rate_to_base, exchange_rate_date, exchange_rate_source, base_total_minor FROM ${table} WHERE id = ?`).get(id) as object);
const ties = () => { for (const aging of [getReceivablesAging, getPayablesAging]) assert.equal(aging(b, u, today).tieOut.differenceMinor, 0); };

test("a draft without any rate is saved, prints no AED amounts, and can't be posted until there is one", () => {
  const id = invoice("GBP", day(3), "draft");
  assert.deepEqual(rateOf(id), ["0", day(3), "Manual", 0]);
  assert.doesNotMatch(JSON.stringify(getDocumentViewData(b, u, "Demo", "AED", "sales-invoice", id)), /1 GBP =/);
  invoices.updateInvoice(b, u, id, input("GBP", day(3), { reference: "PO 1", exchangeRateToBase: "0", exchangeRateDate: day(3), exchangeRateSource: "Manual" }), "draft");
  const message = `GBP has no exchange rate for ${formatDate(day(3))}. Type the Central Bank's rate beside the currency on the document, or add it in Settings → Currencies.`;
  assert.throws(() => invoices.postInvoice(b, u, id), { message });
  assert.throws(() => invoice("GBP", day(3)), { message });
  // A quote can go out without one.
  const quote = idOf(quotes.saveSalesQuote(b, u, { customerId, date: day(3), currencyCode: "GBP", lines: [line()] } as never, "issue"));
  assert.deepEqual(rateOf(quote, "sales_quotes")[0], "0");
  rate("GBP", day(5), "4.9");
  invoices.postInvoice(b, u, id);
  assert.deepEqual(rateOf(id), ["4.9", day(5), "CBUAE", 51_450]);
  ties();
});

test("dollars start at 3.6725; the last published rate counts and keeps its own date", () => {
  assert.deepEqual(rateOf(invoice("USD", day(20))), ["3.6725", day(20), "CBUAE", 38_561]);
  rate("EUR", day(10), "4.00");
  rate("EUR", day(6), "4.10", "Manual");
  assert.deepEqual(rateOf(invoice("EUR", day(4))).slice(0, 3), ["4.00", day(10), "CBUAE"], "with VAT the Central Bank's, although another is newer");
  assert.deepEqual(rateOf(invoice("EUR", day(4), "post", { lines: [line({ salesAccountId: "acct-sales-4000", taxCodeId: "tax-out-of-scope" })] })).slice(0, 3), ["4.10", day(6), "Manual"]);
  const id = invoice("EUR", day(4));
  assert.match(JSON.stringify(getDocumentViewData(b, u, "Demo", "AED", "sales-invoice", id)), new RegExp(`1 EUR = 4\\.00 AED \\(CBUAE, ${day(10)}\\)`));
});

test("a rate typed on a document is the rate of its day, for the next one too; earlier documents keep theirs", () => {
  const before = invoice("EUR", day(2), "draft");
  const typed = invoice("EUR", day(2), "draft", { exchangeRateToBase: "4.2", exchangeRateDate: "", exchangeRateSource: "Typed" });
  assert.deepEqual([rateOf(typed), rateOf(before)[0]], [["4.2", day(2), "CBUAE", 44_100], "4.00"]);
  assert.deepEqual(rateOf(invoice("EUR", day(1)))[0], "4.2");
  const rows = () => pluck("SELECT COUNT(*) FROM exchange_rates WHERE currency_code = 'EUR'");
  const count = rows();
  invoice("EUR", day(2), "draft", { exchangeRateToBase: "4.20", exchangeRateSource: "Typed" });
  assert.equal(rows(), count, "the same number is no new rate");
  assert.match(pluck<string>("SELECT summary FROM activity_logs WHERE entity_type = 'currency' ORDER BY created_at DESC, rowid DESC LIMIT 1"), /^Typed the EUR exchange rate for .+ on a document: 4\.2$/);
  assert.throws(() => invoice("EUR", day(2), "draft", { exchangeRateToBase: "4,2", exchangeRateSource: "Typed" }), /Exchange rate must be a positive decimal/);
  assert.throws(() => invoice("EUR", day(2), "draft", { exchangeRateToBase: "-1", exchangeRateSource: "Typed" }), /Exchange rate must be a positive decimal/);
});

test("the date of a posted, unpaid invoice changes, and it is posted again at that day's rate", () => {
  rate("EUR", day(9), "4.05");
  for (const side of ["sales", "purchases"] as const) {
    const table = side === "sales" ? "sales_invoices" : "purchase_invoices";
    const source = side === "sales" ? "sales_invoice" : "purchase_invoice";
    let number = 0;
    const bill = (date: string, extra: object = {}) => ({ supplierId, supplierInvoiceNumber: `FX-${++number}`, invoiceDate: date, dueDate: today, currencyCode: "EUR", lines: [line({ expenseAccountId: "acct-purchases-6100" })], ...extra }) as never;
    const id = side === "sales" ? invoice("EUR", day(10)) : idOf(bills.savePurchaseInvoice(b, u, bill(day(10)), "post"));
    const sent = { exchangeRateToBase: "4.00", exchangeRateDate: day(10), exchangeRateSource: "CBUAE" };
    const move = (date: string, extra: object = {}) => side === "sales" ? invoices.updateInvoice(b, u, id, input("EUR", date, { ...sent, ...extra }), "post") : bills.savePurchaseInvoice(b, u, bill(date, { ...sent, ...extra }), "post", id);
    assert.equal(rateOf(id, table)[0], "4.00");
    move(day(8));
    assert.deepEqual(rateOf(id, table), ["4.05", day(9), "CBUAE", 42_525], side);
    assert.equal(pluck("SELECT document_status FROM " + table + " WHERE id = ?", id), "posted");
    assert.deepEqual(sqlite.prepare("SELECT tax_date, base_net_minor, base_vat_minor, exchange_rate_to_base FROM tax_entries WHERE source_type = ? AND source_id = ?").get(source, id), { tax_date: day(8), base_net_minor: 40_500, base_vat_minor: 2_025, exchange_rate_to_base: "4.05" });
    assert.equal(pluck("SELECT SUM(l.debit_minor) FROM journal_entries e INNER JOIN journal_lines l ON l.journal_entry_id = e.id WHERE e.source_type = ? AND e.source_id = ?", source, id), 42_525);
    // On the same date the rate stays as it is.
    assert.throws(() => move(day(8), { exchangeRateToBase: "5", exchangeRateDate: day(8), exchangeRateSource: "Typed" }), /currency and exchange rate of a posted .*invoice stay/);
  }
  ties();
});

test("once something is paid on it, only a date with the same rate goes", () => {
  const id = invoice("EUR", day(10));
  const bank = pluck<string>("SELECT ledger_account_id FROM bank_accounts WHERE is_cash_account = 0 LIMIT 1");
  createReceipt(b, u, { customerId, date: today, bankAccountId: bank, amount: "10", currencyCode: "EUR", exchangeRateToBase: "4.2", exchangeRateDate: day(2), exchangeRateSource: "CBUAE", allocations: [{ invoiceId: id, amount: "10" }] } as never);
  assert.throws(() => invoices.updateInvoice(b, u, id, input("EUR", day(8)), "post"), { message: "Its rate is fixed at 4.00, because something is paid on it. Use Cancel or correct to give it another date." });
  const dollars = invoice("USD", day(20));
  createReceipt(b, u, { customerId, date: today, bankAccountId: bank, amount: "10", currencyCode: "USD", allocations: [{ invoiceId: dollars, amount: "10" }] } as never);
  invoices.updateInvoice(b, u, dollars, input("USD", day(19)), "post");
  assert.deepEqual([pluck("SELECT invoice_date FROM sales_invoices WHERE id = ?", dollars), rateOf(dollars)[0]], [day(19), "3.6725"]);
  ties();
});
