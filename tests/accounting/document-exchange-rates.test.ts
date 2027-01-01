import assert from "node:assert/strict";
import test from "node:test";
import { addDaysIso } from "../../src/core/dates";
import { formatDate, getBusinessTodayIso } from "../../src/core/format";

// Documents in another currency: a draft is never refused for a rate, the last
// published one counts and keeps its date, one typed on a document stays there
// and never becomes the Central Bank's, and a posted, unpaid invoice can get
// another date.

const { seedDemoData } = await import("../../src/core/db/seed");
const { getBusinessDb } = await import("../../src/core/db/business");
const { createCustomer } = await import("../../src/modules/customers/customer-service");
const { createSupplier } = await import("../../src/modules/suppliers/supplier-service");
const { saveCurrency, saveExchangeRate } = await import("../../src/modules/currency/exchange-rate");
const { getReceivablesAging, getPayablesAging } = await import("../../src/modules/reports/aging-service");
const { createReceipt } = await import("../../src/modules/receipts/receipt-service");
const { saveBankAccount } = await import("../../src/modules/banking/bank-account-service");
const { bankTransactionToInput, getBankTransaction, postDraftBankTransaction, saveBankTransaction } = await import("../../src/modules/banking/bank-transaction-service");
const invoices = await import("../../src/modules/sales-invoices/invoice-service");
const bills = await import("../../src/modules/purchase-invoices/purchase-invoice-service");
const quotes = await import("../../src/modules/sales-quotes/quote-service");
const orders = await import("../../src/modules/sales-orders/sales-order-service");
const { exchangeRateToInput } = await import("../../src/modules/documents/engine/document-input-helpers");
const { createAndAddBusinessUser } = await import("../../src/core/permissions/membership-service");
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
  const message = `GBP has no exchange rate for ${formatDate(day(3))}. Type the Central Bank's rate on the document, or add it in Settings → Currencies.`;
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
  assert.deepEqual(rateOf(invoice("EUR", day(4), "post", { lines: [line({ salesAccountId: "acct-sales-4000", taxCodeId: "tax-out-of-scope" })] })).slice(0, 3), ["4.00", day(10), "CBUAE"]);
  const id = invoice("EUR", day(4));
  assert.match(JSON.stringify(getDocumentViewData(b, u, "Demo", "AED", "sales-invoice", id)), new RegExp(`1 EUR = 4\\.00 AED \\(CBUAE, ${formatDate(day(10), "DD MMM YYYY")}\\)`));
});

const rates = (currencyCode: string) => sqlite.prepare("SELECT rate_to_base, rate_date, source, source_reference FROM exchange_rates WHERE currency_code = ? ORDER BY rate_date, rate_to_base").all(currencyCode).map((row) => Object.values(row as object));
const typedRate = (exchangeRateToBase: string) => ({ exchangeRateToBase, exchangeRateDate: "", exchangeRateSource: "Typed" });

const lastLog = (entityType: string) => pluck<string>("SELECT summary FROM activity_logs WHERE entity_type = ? ORDER BY created_at DESC, rowid DESC LIMIT 1", entityType);
const settingsLogs = () => pluck<number>("SELECT COUNT(*) FROM activity_logs WHERE entity_type = 'currency'");
const paper = (id: string) => JSON.stringify(getDocumentViewData(b, u, "Demo", "AED", "sales-invoice", id));

test("a slip on an invoice stays on that invoice: the Central Bank's rate is kept, the paper doesn't name it, the next one starts with it", () => {
  const known = rates("EUR");
  const logs = settingsLogs();
  const slip = invoice("EUR", day(2), "post", { ...typedRate("43.0"), lines: [line({ salesAccountId: "acct-sales-4000", unitPrice: "1000" })] });
  assert.deepEqual(rateOf(slip), ["43.0", day(2), "Typed", 4_515_000]);
  assert.deepEqual(rates("EUR"), known);
  assert.equal(settingsLogs(), logs, "the rates list didn't change, and the log doesn't say so");
  assert.match(lastLog("sales_invoice"), /^Posted sales invoice .+ for EUR 1050\.00 \(rate typed: 1 EUR = 43\.0 AED\)$/);
  assert.match(paper(slip), /Rate: 1 EUR = 43\.0 AED •/);
  assert.doesNotMatch(paper(slip), /CBUAE/);
  assert.deepEqual(rateOf(invoice("EUR", day(1))), ["4.00", day(10), "CBUAE", 42_000]);
  // Another day's copy and a copy of the same day are new documents.
  const today43 = invoice("EUR", today, "post", typedRate("43.0"));
  assert.equal(rateOf(idOf(invoices.duplicateInvoice(b, u, today43)))[0], "4.00");
  // The corrected copy is the same document: it has the typed rate while the date is the same.
  assert.deepEqual(rateOf(idOf(invoices.duplicateInvoice(b, u, today43, { replacesInvoiceId: today43 }))).slice(0, 3), ["43.0", today, "Typed"]);
});

test("a small difference stays on the document too, through a draft, another date and posting; the same number is the Central Bank's", () => {
  const known = rates("EUR");
  const draft = invoice("EUR", day(2), "draft", typedRate("4.01"));
  assert.deepEqual(rateOf(draft), ["4.01", day(2), "Typed", 42_105]);
  invoices.updateInvoice(b, u, draft, input("EUR", day(1), typedRate("4.01")), "draft");
  assert.deepEqual(rateOf(draft).slice(0, 3), ["4.01", day(1), "Typed"]);
  invoices.postInvoice(b, u, draft);
  assert.deepEqual(rateOf(draft), ["4.01", day(1), "Typed", 42_105]);
  assert.equal(pluck("SELECT rate_source FROM tax_entries WHERE source_id = ?", draft), "Typed");
  // Posted and unpaid, it moves to another day with the rate typed on it.
  invoices.updateInvoice(b, u, draft, input("EUR", day(3), { exchangeRateToBase: "4.01", exchangeRateDate: day(1), exchangeRateSource: "Typed" }), "post");
  assert.deepEqual(rateOf(draft), ["4.01", day(3), "Typed", 42_105]);
  assert.deepEqual(rateOf(invoice("EUR", day(2), "post", typedRate("4.0"))).slice(0, 3), ["4.00", day(10), "CBUAE"], "it is that rate");
  assert.deepEqual(rates("EUR"), known);
  assert.throws(() => invoice("EUR", day(2), "draft", typedRate("4,2")), /Exchange rate must be a positive decimal/);
  assert.throws(() => invoice("EUR", day(2), "draft", typedRate("-1")), /Exchange rate must be a positive decimal/);
});

test("quotes, bills and a number sent as the Central Bank's that isn't in the list: marked as typed", () => {
  const known = rates("EUR");
  const quote = idOf(quotes.saveSalesQuote(b, u, { customerId, date: day(1), currencyCode: "EUR", ...typedRate("4.5"), lines: [line()] } as never, "issue"));
  assert.deepEqual(rateOf(quote, "sales_quotes").slice(0, 3), ["4.5", day(1), "Typed"]);
  assert.match(lastLog("sales_quote"), /\(rate typed: 1 EUR = 4\.5 AED\)$/);
  const bill = idOf(bills.savePurchaseInvoice(b, u, { supplierId, supplierInvoiceNumber: "TYPED-1", invoiceDate: day(1), dueDate: today, currencyCode: "EUR", ...typedRate("4.5"), lines: [line({ expenseAccountId: "acct-purchases-6100" })] } as never, "post"));
  assert.deepEqual(rateOf(bill, "purchase_invoices"), ["4.5", day(1), "Typed", 47_250]);
  assert.deepEqual(rateOf(invoice("EUR", day(1), "post", { exchangeRateToBase: "4.9", exchangeRateDate: day(1), exchangeRateSource: "CBUAE" })).slice(0, 3), ["4.9", day(1), "Typed"]);
  assert.deepEqual(rates("EUR"), known);
  // The dollar keeps its fixed rate, whatever was agreed for one deal.
  assert.deepEqual(rateOf(invoice("USD", day(1), "post", typedRate("3.68"))).slice(0, 3), ["3.68", day(1), "Typed"]);
  assert.deepEqual([rates("USD"), rateOf(invoice("USD", today)).slice(0, 3)], [[], ["3.6725", today, "CBUAE"]]);
  assert.equal(rateOf(invoice("USD", today, "post", typedRate("3.6725")))[2], "CBUAE");
  ties();
});

test("only the very first rate of a currency is kept for later documents, as one by hand; the Central Bank's goes first once there is one", () => {
  saveCurrency(b, u, { code: "SEK", name: "Swedish krona", symbol: "", minorUnit: 2, isActive: true });
  // Neither a draft nor a quote keeps it.
  invoice("SEK", day(9), "draft", typedRate("0.38"));
  quotes.saveSalesQuote(b, u, { customerId, date: day(9), currencyCode: "SEK", ...typedRate("0.38"), lines: [line()] } as never, "issue");
  assert.deepEqual(rates("SEK"), []);
  invoices.postInvoice(b, u, invoice("SEK", day(9), "draft", typedRate("0.38")));
  assert.deepEqual(rates("SEK"), [["0.38", day(9), "Manual", null]]);
  assert.match(lastLog("currency"), /^Kept the first SEK exchange rate, typed on a document of .+: 0\.38$/);
  // With VAT and without, and never named as the Central Bank's.
  const next = invoice("SEK", day(5));
  assert.deepEqual(rateOf(next).slice(0, 3), ["0.38", day(9), "Manual"]);
  assert.doesNotMatch(paper(next), /CBUAE|Manual/);
  assert.equal(rateOf(invoice("SEK", day(5), "post", { lines: [line({ salesAccountId: "acct-sales-4000", taxCodeId: "tax-out-of-scope" })] }))[0], "0.38");
  invoice("SEK", day(5), "post", typedRate("0.39"));
  invoice("SEK", day(9), "post", typedRate("0.37"));
  assert.deepEqual(rates("SEK"), [["0.38", day(9), "Manual", null]], "a later one changes nothing");
  // A draft with it takes the Central Bank's when that comes, although its date is older.
  const waiting = invoice("SEK", day(5), "draft");
  rate("SEK", day(15), "0.385");
  invoices.postInvoice(b, u, waiting);
  assert.deepEqual(rateOf(waiting).slice(0, 3), ["0.385", day(15), "CBUAE"]);
  // One typed stays what it is.
  assert.equal(rateOf(invoice("SEK", day(5), "post", typedRate("0.38")))[2], "Typed");
  ties();
});

test("somebody with rights to sales only changes no stored rate", async () => {
  const { userId: salesOnly } = await createAndAddBusinessUser(b, u, { name: "Sales Only", email: "sales-only@example.com", password: "password123", role: "standard", capabilities: { sales: ["view", "create", "edit", "post"] } } as never) as { userId: string };
  const known = rates("EUR");
  for (const source of ["Typed", "CBUAE", "Manual", ""]) {
    invoices.createInvoice(b, salesOnly, input("EUR", day(10), { exchangeRateToBase: "43.0", exchangeRateDate: day(10), exchangeRateSource: source }), "post");
    assert.deepEqual(rates("EUR"), known, source || "no source");
  }
  assert.throws(() => saveExchangeRate(b, salesOnly, { currencyCode: "EUR", rateDate: day(10), rateToBase: "43.0", source: "CBUAE" }));
});

test("a business without VAT: the Central Bank's rate goes first too, a typed one stays on its document", () => {
  sqlite.prepare("UPDATE business_tax_settings SET vat_registered = 0 WHERE id = 'default'").run();
  try {
    const without = (date: string, extra: object = {}) => invoice("EUR", date, "post", { lines: [line({ salesAccountId: "acct-sales-4000", taxCodeId: "tax-out-of-scope" })], ...extra });
    const known = rates("EUR");
    assert.deepEqual(rateOf(without(day(2))).slice(0, 3), ["4.00", day(10), "CBUAE"]);
    assert.deepEqual(rateOf(without(day(2), typedRate("4.2"))).slice(0, 3), ["4.2", day(2), "Typed"]);
    assert.deepEqual(rates("EUR"), known);
  } finally {
    sqlite.prepare("UPDATE business_tax_settings SET vat_registered = 1 WHERE id = 'default'").run();
  }
});

test("the bank's rate on a receipt or payment is for money only, never for the VAT of an invoice", () => {
  const bank = pluck<string>("SELECT ledger_account_id FROM bank_accounts WHERE is_cash_account = 0 LIMIT 1");
  const receive = (currencyCode: string, extra: object = {}) => idOf(createReceipt(b, u, { customerId, date: today, bankAccountId: bank, amount: "100", currencyCode, allocations: [], ...extra } as never));
  receive("USD", typedRate("3.60"));
  assert.deepEqual(rateOf(invoice("USD", today)), ["3.6725", today, "CBUAE", 38_561]);
  // Francs have no rate at all yet: the receipt's helps the next receipt, the invoice still asks.
  saveCurrency(b, u, { code: "CHF", name: "Swiss franc", symbol: "", minorUnit: 2, isActive: true });
  receive("CHF", typedRate("4.60"));
  assert.deepEqual(rates("CHF"), [["4.60", today, "Manual", "Receipt or payment"]]);
  assert.deepEqual(Object.values(sqlite.prepare("SELECT exchange_rate_to_base, exchange_rate_source FROM receipts WHERE id = ?").get(receive("CHF")) as object), ["4.60", "Manual"]);
  assert.throws(() => invoice("CHF", today), /CHF has no exchange rate for .* Type the Central Bank's rate on the document/);
  assert.throws(() => invoice("CHF", today, "post", { lines: [line({ salesAccountId: "acct-sales-4000", taxCodeId: "tax-out-of-scope" })] }), /CHF has no exchange rate/);
  assert.equal(rateOf(invoice("CHF", today, "draft"))[0], "0");
  // Nor does it replace a rate other documents go by.
  rate("CHF", today, "4.55", "Manual");
  receive("CHF", typedRate("4.61"));
  assert.deepEqual(rates("CHF"), [["4.55", today, "Manual", null]]);
  // While the list has none but a receipt's, the first one typed on an invoice is kept beside it.
  sqlite.prepare("DELETE FROM exchange_rates WHERE currency_code = 'CHF'").run();
  receive("CHF", typedRate("4.60"));
  receive("CHF", typedRate("4.70"));
  assert.deepEqual(rates("CHF"), [["4.60", today, "Manual", "Receipt or payment"]]);
  // Not one of the same day: the receipt's stays as it is, and the log says nothing.
  const logs = settingsLogs();
  assert.deepEqual(rateOf(invoice("CHF", today, "post", typedRate("46")))[2], "Typed");
  assert.deepEqual(rates("CHF"), [["4.60", today, "Manual", "Receipt or payment"]]);
  assert.equal(settingsLogs(), logs);
  assert.throws(() => invoice("CHF", today), /CHF has no exchange rate/);
  invoice("CHF", day(1), "post", typedRate("4.55"));
  assert.deepEqual(rates("CHF"), [["4.55", day(1), "Manual", null], ["4.60", today, "Manual", "Receipt or payment"]]);
  assert.equal(rateOf(invoice("CHF", today))[0], "4.55");
  ties();
});

test("other money from an account in another currency: the rate typed on it, the Central Bank's with VAT", () => {
  const account = saveBankAccount(b, u, { name: "Franc Bank", currencyCode: "CHF", isActive: true } as never);
  sqlite.prepare("DELETE FROM exchange_rates WHERE currency_code = 'CHF'").run();
  const pay = (intent: "draft" | "post", taxCodeId = "tax-out-of-scope", extra: object = {}, id?: string) => saveBankTransaction(b, u, { bankAccountId: account, date: today, type: "money_out", description: "Bank charges", lines: [{ accountId: "acct-purchases-6100", taxCodeId, amount: "50.00" }], ...extra } as never, intent, id);
  assert.throws(() => pay("post"), { message: `CHF has no exchange rate for ${formatDate(today)}. Type it on the document, or add it in Settings → Currencies.` });
  const draft = pay("draft");
  assert.equal(bankTransactionToInput(getBankTransaction(b, u, draft)!).exchangeRateToBase, "");
  pay("draft", undefined, typedRate("4.6"), draft);
  assert.deepEqual(rates("CHF"), []);
  postDraftBankTransaction(b, u, draft);
  const stored = (id: string) => Object.values(sqlite.prepare("SELECT exchange_rate_to_base, exchange_rate_source, base_total_minor FROM bank_transactions WHERE id = ?").get(id) as object);
  assert.deepEqual(stored(draft), ["4.6", "Typed", 23_000]);
  assert.deepEqual(rates("CHF"), [["4.6", today, "Manual", "Receipt or payment"]]);
  assert.deepEqual(stored(pay("post")), ["4.6", "Manual", 23_000]);
  // With VAT the bank's rate doesn't count; one typed stays. The list has one by hand a day, and the receipt's is never replaced.
  assert.throws(() => pay("post", VAT), /Type the Central Bank's rate on the document/);
  assert.deepEqual(stored(pay("post", VAT, typedRate("4.5"))), ["4.5", "Typed", 22_500]);
  assert.deepEqual(rates("CHF"), [["4.6", today, "Manual", "Receipt or payment"]]);
  rate("CHF", day(1), "4.5", "Manual");
  // A rate left from an account in the base currency is not taken for the other currency.
  assert.deepEqual(stored(pay("post", VAT, { exchangeRateToBase: "1", exchangeRateDate: today, exchangeRateSource: "Base" }))[0], "4.5");
  ties();
});

test("another date on a posted invoice without VAT: the rate the form shows, also when one by hand is newer", () => {
  saveCurrency(b, u, { code: "JPY", name: "Yen", symbol: "", minorUnit: 0, isActive: true });
  rate("JPY", day(5), "0.0240");
  rate("JPY", day(3), "0.235", "Manual");
  const outside = (extra: object) => ({ lines: [line({ taxCodeId: "tax-out-of-scope", unitPrice: "100000", ...extra })], exchangeRateToBase: "0.0240", exchangeRateDate: day(5), exchangeRateSource: "CBUAE" });
  const sale = invoice("JPY", day(4), "post", outside({ salesAccountId: "acct-sales-4000" }));
  invoices.updateInvoice(b, u, sale, input("JPY", day(2), outside({ salesAccountId: "acct-sales-4000" })), "post");
  assert.deepEqual(rateOf(sale), ["0.0240", day(5), "CBUAE", 240_000]);
  const bill = (invoiceDate: string) => ({ supplierId, supplierInvoiceNumber: "JPY-1", invoiceDate, dueDate: today, currencyCode: "JPY", ...outside({ expenseAccountId: "acct-purchases-6100" }) }) as never;
  const bought = idOf(bills.savePurchaseInvoice(b, u, bill(day(4)), "post"));
  bills.savePurchaseInvoice(b, u, bill(day(2)), "post", bought);
  assert.deepEqual(rateOf(bought, "purchase_invoices"), ["0.0240", day(5), "CBUAE", 240_000]);
  // Before the first rate the form shows none, so none is taken from a later day.
  assert.throws(() => invoices.updateInvoice(b, u, sale, input("JPY", day(8), outside({ salesAccountId: "acct-sales-4000" })), "post"), /JPY has no exchange rate for /);
  assert.deepEqual(rateOf(sale), ["0.0240", day(5), "CBUAE", 240_000]);
  // A draft saved without a rate gets the same one as the form.
  assert.equal(rateOf(invoice("JPY", day(2), "draft", { lines: [line({ salesAccountId: "acct-sales-4000", taxCodeId: "tax-out-of-scope" })] }))[0], "0.0240");
  ties();
});

test("copies and documents made from another keep a typed rate only while no other is known", () => {
  saveCurrency(b, u, { code: "NOK", name: "Norwegian krone", symbol: "", minorUnit: 2, isActive: true });
  const toInput = (id: string) => exchangeRateToInput(sqlite, quotes.getSalesQuote(b, u, id)!.quote, "Manual");
  const quote = idOf(quotes.saveSalesQuote(b, u, { customerId, date: day(3), currencyCode: "NOK", ...typedRate("0.36"), lines: [line()] } as never, "issue"));
  const order = idOf(orders.saveSalesOrder(b, u, { customerId, date: today, ...toInput(quote), lines: [line()] } as never, "issue"));
  assert.deepEqual(rateOf(order, "sales_orders"), ["0.36", today, "Typed", 3_780]);
  const ofOrder = orders.createInvoiceFromSalesOrder(b, u, order);
  assert.deepEqual(rateOf(ofOrder), ["0.36", today, "Typed", 3_780]);
  const draft = invoice("NOK", day(3), "draft", typedRate("0.37"));
  assert.deepEqual(rateOf(idOf(invoices.duplicateInvoice(b, u, draft))), ["0.37", today, "Typed", 3_885]);
  const bill = idOf(bills.savePurchaseInvoice(b, u, { supplierId, supplierInvoiceNumber: "NOK-1", invoiceDate: day(3), dueDate: today, currencyCode: "NOK", ...typedRate("0.38"), lines: [line({ expenseAccountId: "acct-purchases-6100" })] } as never, "draft"));
  assert.deepEqual(rateOf(idOf(bills.duplicatePurchaseInvoice(b, u, bill)), "purchase_invoices"), ["0.38", today, "Typed", 3_990]);
  // A draft without any rate has none to give.
  assert.equal(rateOf(idOf(invoices.duplicateInvoice(b, u, invoice("NOK", day(3), "draft"))))[0], "0");
  // Once the list has one, that counts.
  rate("NOK", day(4), "0.35", "Manual");
  assert.equal(toInput(quote).exchangeRateToBase, "");
  assert.deepEqual(rateOf(idOf(invoices.duplicateInvoice(b, u, draft))).slice(0, 3), ["0.35", day(4), "Manual"]);
  assert.equal(rateOf(orders.createInvoiceFromSalesOrder(b, u, idOf(orders.saveSalesOrder(b, u, { customerId, date: today, currencyCode: "NOK", ...typedRate("0.36"), lines: [line()] } as never, "issue"))))[0], "0.35");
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
  assert.throws(() => invoices.updateInvoice(b, u, id, input("EUR", day(8)), "post"), { message: "Its rate is fixed at 4.00, because something is paid on it. To give it another date, cancel it with a corrected copy." });
  const dollars = invoice("USD", day(20));
  createReceipt(b, u, { customerId, date: today, bankAccountId: bank, amount: "10", currencyCode: "USD", allocations: [{ invoiceId: dollars, amount: "10" }] } as never);
  invoices.updateInvoice(b, u, dollars, input("USD", day(19)), "post");
  assert.deepEqual([pluck("SELECT invoice_date FROM sales_invoices WHERE id = ?", dollars), rateOf(dollars)[0]], [day(19), "3.6725"]);
  ties();
});
