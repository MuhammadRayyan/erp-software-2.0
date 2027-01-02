import assert from "node:assert/strict";
import test from "node:test";
import { addDaysIso } from "../../src/core/dates";
import { getBusinessTodayIso } from "../../src/core/format";
import { setOtherCurrencies } from "../support/other-currencies";

// One switch for other currencies (Settings → Currencies), off for everybody:
// everything new is in the business's own, what has another one keeps it and
// stays usable, and no figure moves when the switch is turned.

const { seedDemoData } = await import("../../src/core/db/seed");
const { getBusinessDb } = await import("../../src/core/db/business");
const { createBusiness } = await import("../../src/core/businesses/business-service");
const { createCustomer, updateCustomer } = await import("../../src/modules/customers/customer-service");
const { createSupplier } = await import("../../src/modules/suppliers/supplier-service");
const currency = await import("../../src/modules/currency/exchange-rate");
const { OTHER_CURRENCIES_OFF, partyCurrencies } = await import("../../src/modules/currency/currency");
const { createReceipt } = await import("../../src/modules/receipts/receipt-service");
const { createSupplierPayment } = await import("../../src/modules/supplier-payments/supplier-payment-service");
const { createCustomerRefund } = await import("../../src/modules/settlement/refund-service");
const { saveBankAccount } = await import("../../src/modules/banking/bank-account-service");
const { createBankTransfer } = await import("../../src/modules/banking/bank-transfer-service");
const invoices = await import("../../src/modules/sales-invoices/invoice-service");
const bills = await import("../../src/modules/purchase-invoices/purchase-invoice-service");
const quotes = await import("../../src/modules/sales-quotes/quote-service");
const orders = await import("../../src/modules/sales-orders/sales-order-service");
const proformas = await import("../../src/modules/sales-proformas/proforma-service");
const priceRequests = await import("../../src/modules/purchase-quotes/purchase-quote-service");
const purchaseOrders = await import("../../src/modules/purchase-orders/purchase-order-service");
const supplierProformas = await import("../../src/modules/purchase-proformas/proforma-service");
const { saveCreditNote } = await import("../../src/modules/sales-credit-notes/credit-note-service");
const { saveDebitNote } = await import("../../src/modules/debit-notes/debit-note-service");
const { saveDeliveryNote } = await import("../../src/modules/inventory/delivery-note-service");
const { cancelOrCorrectInvoice } = await import("../../src/modules/documents/engine/cancel-or-correct");
const { getReceivablesAging, getPayablesAging } = await import("../../src/modules/reports/aging-service");
const { getCustomerStatement } = await import("../../src/modules/reports/customer-statement-service");
const { getTrialBalance } = await import("../../src/modules/reports/report-service");
const { getDocumentViewData } = await import("../../src/modules/document-templates/document-data-extractor");
const { getReceiptFormData } = await import("../../src/modules/receipts/receipt-form-data");
const { listAccountsWithBalances, getSalesAccountOptions } = await import("../../src/modules/accounting/services/account-service");
const { getHiddenNavPaths } = await import("../../src/modules/preferences/nav-customization-service");
const { createAndAddBusinessUser } = await import("../../src/core/permissions/membership-service");

const seeded = await seedDemoData();
const b = seeded.business.id;
const u = seeded.admin.id;
const { sqlite } = getBusinessDb(b, u);
const today = getBusinessTodayIso();
const idOf = (value: unknown) => (typeof value === "string" ? value : (value as { id: string }).id);
const currencyOf = (table: string, value: unknown) => sqlite.prepare(`SELECT currency_code FROM ${table} WHERE id = ?`).pluck().get(idOf(value));
const off = { message: OTHER_CURRENCIES_OFF };

// The books from before: dollars everywhere.
setOtherCurrencies(sqlite);
const dirhamCustomer = createCustomer(b, u, { name: "Dirham Customer", isActive: true });
const dollarCustomer = createCustomer(b, u, { name: "Dollar Customer", isActive: true, defaultCurrencyCode: "USD" });
const dirhamSupplier = idOf(createSupplier(b, u, { name: "Dirham Supplier" } as never));
const dollarSupplier = idOf(createSupplier(b, u, { name: "Dollar Supplier", defaultCurrencyCode: "USD" } as never));
const dollarAccount = saveBankAccount(b, u, { name: "Dollar Account", currencyCode: "USD", isActive: true } as never);
const dollarLedger = sqlite.prepare("SELECT ledger_account_id FROM bank_accounts WHERE id = ?").pluck().get(dollarAccount) as string;
const BANK = "acct-bank-1010";
const line = (unitPrice = "100") => ({ description: "Works", quantity: "1", unitPrice, discountType: "none", discountValue: "0", taxCodeId: "tax-uae-vat-5" });
const sold = (extra: object = {}, price = "100") => ({ customerId: dollarCustomer, invoiceDate: today, dueDate: today, lines: [{ ...line(price), salesAccountId: "acct-sales-4000" }], ...extra }) as never;
let bill = 0;
const bought = (extra: object = {}) => ({ supplierId: dollarSupplier, supplierInvoiceNumber: `D-${bill += 1}`, invoiceDate: today, dueDate: today, lines: [{ ...line(), expenseAccountId: "acct-operating-expenses-6000" }], ...extra }) as never;
const usd = { currencyCode: "USD" };
const [paidLater, corrected, credited] = [1, 2, 3].map(() => invoices.createInvoice(b, u, sold(usd), "post"));
const dollarDraft = invoices.createInvoice(b, u, sold(usd), "draft");
const dollarBill = idOf(bills.savePurchaseInvoice(b, u, bought(usd), "post"));
const [dollarQuote, revised] = [1, 2].map(() => idOf(quotes.saveSalesQuote(b, u, { customerId: dollarCustomer, date: today, ...usd, lines: [line()] } as never, "issue")));
const dollarRequest = idOf(priceRequests.savePurchaseQuote(b, u, { supplierId: dollarSupplier, date: today, ...usd, lines: [line()] } as never, "issue"));

const figures = () => JSON.stringify([
  getTrialBalance(b, u, today),
  ...["sales_invoices", "purchase_invoices", "receipts", "supplier_payments", "sales_quotes", "customers", "suppliers", "bank_accounts", "currencies", "exchange_rates", "journal_lines"].map((table) => sqlite.prepare(`SELECT * FROM ${table} ORDER BY id`.replace("currencies ORDER BY id", "currencies ORDER BY code")).all()),
]);
const ties = () => { for (const aging of [getReceivablesAging, getPayablesAging]) assert.equal(aging(b, u, today).tieOut.differenceMinor, 0); };

test("a new business starts with other currencies off, and so does one from before", () => {
  const fresh = createBusiness({ name: "Fresh", country: "United Arab Emirates", currency: "AED", financialYearStartMonth: 1 }, u);
  assert.equal(currency.showsOtherCurrencies(fresh.id, u), false);
  assert.deepEqual(currency.getCurrencySettings(fresh.id, u).currencies.filter((entry) => entry.is_active).map((entry) => entry.code), ["AED"]);
  assert.ok(getHiddenNavPaths(fresh.id, u).includes("/accounting/fx-revaluation"));
  assert.ok(!listAccountsWithBalances(fresh.id, u).some((account) => /Exchange/.test(account.name)));
  assert.ok(!getSalesAccountOptions(fresh.id, u).some((account) => /Exchange/.test(account.name)));
  currency.setOtherCurrencies(fresh.id, u, true);
  assert.ok(currency.getCurrencySettings(fresh.id, u).currencies.filter((entry) => entry.is_active).length > 1);
  assert.ok(!getHiddenNavPaths(fresh.id, u).includes("/accounting/fx-revaluation"));
  assert.ok(listAccountsWithBalances(fresh.id, u).some((account) => /Exchange/.test(account.name)));
});

test("off and on again: every figure and every record is the same, and the log says who did it", () => {
  const before = figures();
  currency.setOtherCurrencies(b, u, false);
  assert.equal(figures(), before);
  currency.setOtherCurrencies(b, u, true);
  assert.equal(figures(), before);
  const log = () => sqlite.prepare("SELECT summary FROM activity_logs WHERE entity_type = 'currency' AND entity_id = 'other-currencies' ORDER BY rowid").pluck().all();
  assert.deepEqual(log().slice(-2), ["Turned other currencies off", "Turned other currencies on"]);
  const entries = log().length;
  currency.setOtherCurrencies(b, u, true);
  assert.equal(log().length, entries, "nothing changed, nothing logged");
});

test("only an administrator turns it", async () => {
  const { userId } = await createAndAddBusinessUser(b, u, { name: "Sets Settings", email: "sets-settings@example.com", password: "password123", role: "standard", capabilities: { settings: ["view", "create", "edit"] } } as never) as { userId: string };
  assert.throws(() => currency.setOtherCurrencies(b, userId, false), /administrator/);
  assert.equal(currency.showsOtherCurrencies(b, u), true);
  currency.setOtherCurrencies(b, u, false);
});

type Kind = [table: string, save: (extra: object, dollars: boolean) => unknown];
const kinds: Kind[] = [
  ["sales_quotes", (extra, d) => quotes.saveSalesQuote(b, u, { customerId: d ? dollarCustomer : dirhamCustomer, date: today, lines: [line()], ...extra } as never, "issue")],
  ["sales_orders", (extra, d) => orders.saveSalesOrder(b, u, { customerId: d ? dollarCustomer : dirhamCustomer, date: today, lines: [line()], ...extra } as never, "issue")],
  ["sales_proformas", (extra, d) => proformas.saveSalesProforma(b, u, { customerId: d ? dollarCustomer : dirhamCustomer, date: today, lines: [line()], ...extra } as never, "issue")],
  ["sales_invoices", (extra, d) => invoices.createInvoice(b, u, sold({ customerId: d ? dollarCustomer : dirhamCustomer, ...extra }), "post")],
  ["purchase_quotes", (extra, d) => priceRequests.savePurchaseQuote(b, u, { supplierId: d ? dollarSupplier : dirhamSupplier, date: today, lines: [line()], ...extra } as never, "issue")],
  ["purchase_orders", (extra, d) => purchaseOrders.savePurchaseOrder(b, u, { supplierId: d ? dollarSupplier : dirhamSupplier, date: today, lines: [line()], ...extra } as never, "issue")],
  ["purchase_proformas", (extra, d) => supplierProformas.savePurchaseProforma(b, u, { supplierId: d ? dollarSupplier : dirhamSupplier, date: today, lines: [line()], ...extra } as never, "issue")],
  ["purchase_invoices", (extra, d) => bills.savePurchaseInvoice(b, u, bought({ supplierId: d ? dollarSupplier : dirhamSupplier, ...extra }), "post")],
  ["debit_notes", (extra, d) => saveDebitNote(b, u, { supplierId: d ? dollarSupplier : dirhamSupplier, date: today, lines: [{ ...line(), expenseAccountId: "acct-operating-expenses-6000" }], ...extra } as never, "post")],
  ["receipts", (extra, d) => createReceipt(b, u, { customerId: d ? dollarCustomer : dirhamCustomer, date: today, bankAccountId: BANK, amount: "10", ...extra } as never)],
  ["supplier_payments", (extra, d) => createSupplierPayment(b, u, { supplierId: d ? dollarSupplier : dirhamSupplier, date: today, bankAccountId: BANK, amount: "10", ...extra } as never)],
];
for (const [table, save] of kinds) {
  test(`off: new in ${table} is in dirhams, for a dollar party too, and in dollars it is refused`, () => {
    assert.equal(currencyOf(table, save({}, false)), "AED");
    assert.equal(currencyOf(table, save({}, true)), "AED");
    const rows = () => sqlite.prepare(`SELECT COUNT(*) FROM ${table}`).pluck().get();
    const before = rows();
    assert.throws(() => save({ ...usd, exchangeRateToBase: "3.6725", exchangeRateSource: "Typed" }, true), off);
    assert.equal(rows(), before);
  });
}

test("off: a dollar customer, supplier, bank account and priced delivery note are refused; the stored currency stays", () => {
  assert.throws(() => createCustomer(b, u, { name: "New", isActive: true, defaultCurrencyCode: "USD" }), off);
  assert.throws(() => createSupplier(b, u, { name: "New", defaultCurrencyCode: "USD" } as never), off);
  assert.throws(() => saveBankAccount(b, u, { name: "New", currencyCode: "USD", isActive: true } as never), off);
  assert.throws(() => saveDeliveryNote(b, u, { customerId: dollarCustomer, date: today, ...usd, lines: [{ itemId: "", description: "Goods", quantity: "1", projectId: "", unitPrice: "5" }] } as never, "draft"), off);
  assert.deepEqual(partyCurrencies(sqlite).options.map((option) => option.value), ["AED"], "nothing to choose on a new one");
  assert.deepEqual(partyCurrencies(sqlite, "USD").options.map((option) => option.value), ["AED", "USD"], "its own on the one that has it");
  updateCustomer(b, u, dollarCustomer, { name: "Dollar Customer Ltd", isActive: true, defaultCurrencyCode: "USD" });
  updateCustomer(b, u, dirhamCustomer, { name: "Dirham Customer Ltd", isActive: true });
  assert.throws(() => updateCustomer(b, u, dirhamCustomer, { name: "Dirham Customer Ltd", isActive: true, defaultCurrencyCode: "USD" }), off);
  assert.deepEqual([dollarCustomer, dirhamCustomer].map((id) => sqlite.prepare("SELECT default_currency_code FROM customers WHERE id = ?").pluck().get(id)), ["USD", "AED"]);
  saveBankAccount(b, u, { name: "Dollar Account 2", currencyCode: "USD", isActive: true, ledgerAccountId: dollarLedger } as never, dollarAccount);
});

test("off: a dollar invoice is edited, printed, part paid from a dirham and a dollar account, and stands in statement and ageing", () => {
  invoices.updateInvoice(b, u, dollarDraft, sold({ ...usd, reference: "PO 7" }), "post");
  assert.equal(currencyOf("sales_invoices", dollarDraft), "USD");
  invoices.updateInvoice(b, u, paidLater, sold({ ...usd, invoiceDate: addDaysIso(today, -1) }, "120"), "post");
  assert.match(JSON.stringify(getDocumentViewData(b, u, "Demo", "AED", "sales-invoice", paidLater)), /1 USD = 3\.6725 AED/);
  // The form knows the dollars of the open invoice, but offers dirhams only.
  const form = getReceiptFormData(b, u, "AED", undefined, { customerId: dollarCustomer });
  assert.equal(form.invoices.find((entry) => entry.id === paidLater)?.currencyCode, "USD");
  assert.deepEqual(form.currencies.filter((entry) => entry.offered).map((entry) => entry.code), ["AED"]);
  assert.ok(form.currencies.some((entry) => entry.code === "USD" && entry.minorUnit === 2));
  const part = createReceipt(b, u, { customerId: dollarCustomer, invoiceId: paidLater, date: today, bankAccountId: BANK, amount: "26", bankAmount: "95.00", ...usd } as never);
  assert.equal(currencyOf("receipts", part), "USD");
  const inDollars = createReceipt(b, u, { customerId: dollarCustomer, invoiceId: paidLater, date: today, bankAccountId: dollarLedger, amount: "50", ...usd } as never);
  assert.equal(currencyOf("receipts", inDollars), "USD");
  assert.equal(currencyOf("receipts", createReceipt(b, u, { customerId: dollarCustomer, date: today, bankAccountId: dollarLedger, amount: "5", ...usd } as never)), "USD", "in advance, into the dollar account");
  createSupplierPayment(b, u, { supplierId: dollarSupplier, purchaseInvoiceId: dollarBill, date: today, bankAccountId: BANK, amount: "105", ...usd } as never);
  createBankTransfer(b, u, { date: today, fromBankAccountId: dollarAccount, toBankAccountId: sqlite.prepare("SELECT id FROM bank_accounts WHERE ledger_account_id = ?").pluck().get(BANK), amount: "10", toAmount: "36.70", description: "Exchanged" } as never);
  const row = getReceivablesAging(b, u, today).rows.find((entry) => entry.document_id === paidLater)!;
  assert.deepEqual([row.currency_code, row.foreign_open_minor], ["USD", 12_600 - 2_600 - 5_000]);
  assert.match(JSON.stringify(getCustomerStatement(b, u, dollarCustomer)), /USD/);
  ties();
});

test("off: a dollar invoice is credited, the credit is paid back, and one is cancelled with a corrected copy", () => {
  createReceipt(b, u, { customerId: dollarCustomer, invoiceId: credited, date: today, bankAccountId: BANK, amount: "105", ...usd } as never);
  const note = idOf(saveCreditNote(b, u, { customerId: dollarCustomer, sourceInvoiceId: credited, einvoiceReasonCode: "DL8.61.1.D", date: today, taxDate: today, reason: "Returned", ...usd, lines: [{ ...line("40"), salesAccountId: "acct-sales-4000" }] } as never, "post"));
  assert.equal(currencyOf("sales_credit_notes", note), "USD");
  const refund = createCustomerRefund(b, u, { noteId: note, date: today, bankAccountId: BANK, amount: "42.00" } as never);
  assert.equal(currencyOf("customer_refunds", refund), "USD");
  const { copyId } = cancelOrCorrectInvoice(b, u, "sales", corrected, { choice: "copy", way: "void", reason: "Wrong price" });
  assert.equal(currencyOf("sales_invoices", copyId), "USD");
  invoices.postInvoice(b, u, copyId!);
  ties();
});

test("off: what is made from a dollar quote, order or invoice stays in dollars", () => {
  const order = idOf(orders.saveSalesOrder(b, u, { customerId: dollarCustomer, date: today, ...usd, salesQuoteId: dollarQuote, lines: [line()] } as never, "issue"));
  assert.equal(currencyOf("sales_orders", order), "USD");
  assert.equal(currencyOf("sales_proformas", proformas.saveSalesProforma(b, u, { customerId: dollarCustomer, date: today, ...usd, salesOrderId: order, lines: [line()] } as never, "issue")), "USD");
  assert.equal(currencyOf("sales_invoices", orders.createInvoiceFromSalesOrder(b, u, order)), "USD");
  assert.equal(currencyOf("purchase_orders", purchaseOrders.savePurchaseOrder(b, u, { supplierId: dollarSupplier, date: today, ...usd, purchaseQuoteId: dollarRequest, lines: [line()] } as never, "issue")), "USD");
  assert.equal(currencyOf("sales_invoices", invoices.duplicateInvoice(b, u, paidLater)), "USD");
  assert.equal(currencyOf("purchase_invoices", bills.duplicatePurchaseInvoice(b, u, dollarBill)), "USD");
  assert.equal(currencyOf("sales_quotes", quotes.createSalesQuoteRevision(b, u, revised)), "USD");
});

test("off: money that came in dollars before there was an invoice gets its invoice in dollars; another customer's doesn't", () => {
  setOtherCurrencies(sqlite);
  const early = createCustomer(b, u, { name: "Paid Early", isActive: true });
  createReceipt(b, u, { customerId: early, date: today, bankAccountId: BANK, amount: "42", ...usd, allocations: [] } as never);
  setOtherCurrencies(sqlite, false);
  const invoice = (customerId: string) => invoices.createInvoice(b, u, { customerId, invoiceDate: today, dueDate: today, ...usd, lines: [{ ...line(), salesAccountId: "acct-sales-4000" }] } as never, "draft");
  assert.equal(currencyOf("sales_invoices", invoice(early)), "USD");
  assert.throws(() => invoice(dirhamCustomer), off);
  ties();
});
