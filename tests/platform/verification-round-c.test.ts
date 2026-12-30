import test from "node:test";
import assert from "node:assert/strict";
import { AsyncLocalStorage } from "node:async_hooks";

// Verification round C: multi-currency statements, status words, aging order,
// plain labels, unit cost money, debit notes from stock bills, credit notes on
// invoices with per-line VAT rounding, sales quote → order notes, refund banks,
// the e-invoice XML route's messages.

(globalThis as { AsyncLocalStorage?: unknown }).AsyncLocalStorage = AsyncLocalStorage;
const { noteFormStart } = await import("../../src/modules/documents/note-start-service");
const { workAsyncStorage } = await import("next/dist/server/app-render/work-async-storage.external.js");
const { workUnitAsyncStorage } = await import("next/dist/server/app-render/work-unit-async-storage.external.js");

const { seedDemoData } = await import("../../src/core/db/seed");
const { getBusinessDb } = await import("../../src/core/db/business");
const { auth } = await import("../../src/core/auth/auth");
const { getTrustedOrigins } = await import("../../src/core/config/app-url");
const { countLabel } = await import("../../src/core/format");
const { createCustomer } = await import("../../src/modules/customers/customer-service");
const { createSupplier } = await import("../../src/modules/suppliers/supplier-service");
const invoices = await import("../../src/modules/sales-invoices/invoice-service");
const creditNotes = await import("../../src/modules/sales-credit-notes/credit-note-service");
const bills = await import("../../src/modules/purchase-invoices/purchase-invoice-service");
const debitNotes = await import("../../src/modules/debit-notes/debit-note-service");
const salesQuotes = await import("../../src/modules/sales-quotes/quote-service");
const SalesQuoteActions = await import("../../src/modules/sales-quotes/actions");
const { createReceipt } = await import("../../src/modules/receipts/receipt-service");
const { getPartyCreditOverview } = await import("../../src/modules/settlement/party-credit-service");
const { saveInventoryItem } = await import("../../src/modules/inventory/inventory-item-service");
const { saveCurrency, saveExchangeRate } = await import("../../src/modules/currency/exchange-rate");
const { actionFieldErrors } = await import("../../src/lib/action-result");
const { getCustomerStatement, getCustomerAging } = await import("../../src/modules/reports/customer-statement-service");
const { getSupplierStatement, getSupplierAging } = await import("../../src/modules/reports/supplier-statement-service");
const summary = await import("../../src/modules/reports/statement-summary");
const { getReceivablesAging } = await import("../../src/modules/reports/aging-service");
const { getDocumentViewData } = await import("../../src/modules/document-templates/document-data-extractor");
const { renderLayoutDocument } = await import("../../src/modules/document-templates/layout/layout-html");
const { applyTypeFields, setTemplateFields } = await import("../../src/modules/document-templates/print-fields");
const { onPage, pageLayoutOf } = await import("../../src/modules/document-templates/layout/page-layout");
const DocumentPdf = await import("../../src/app/api/businesses/[businessId]/documents/[documentType]/[documentId]/pdf/route");
const EInvoiceXml = await import("../../src/app/api/businesses/[businessId]/einvoicing/[documentId]/xml/route");
const { statusLabel } = await import("../../src/components/status-badge");
const { journalSourceLabel } = await import("../../src/modules/accounting/journal-source");
const { formatUnitCostMicros } = await import("../../src/modules/inventory/inventory-format");

const seeded = await seedDemoData();
const businessId = seeded.business.id;
const userId = seeded.admin.id;
const { sqlite } = getBusinessDb(businessId, userId);
const SALES = "acct-sales-4000";
const EXPENSE = "acct-purchases-6100";
const INVENTORY = "acct-inventory-1210";
const VAT5 = "tax-uae-vat-5";
const PVAT5 = "tax-uae-vat-5-purchases";
const today = "2026-12-10";
const id = (value: unknown) => (typeof value === "string" ? value : (value as { id: string }).id);
/** Intl puts a no-break space between the currency code and the amount. */
const plain = <T,>(value: T): T => JSON.parse(JSON.stringify(value).replace(/\u00a0/g, " "));

const origin = getTrustedOrigins()[0] ?? "http://localhost:3000";
(auth.api as unknown as { getSession: () => Promise<unknown> }).getSession = async () =>
  ({ user: { id: userId, name: "Admin", email: "admin@demo.local", status: "active" }, session: { id: "s", userId } });
/** Runs `fn` as a server action / route handler of the demo administrator. */
function asAdmin<T>(fn: () => Promise<T>): Promise<T> {
  const workStore = { route: "/test", incrementalCache: {}, forceStatic: false, dynamicShouldError: false };
  const requestStore = { type: "request", phase: "action", headers: new Headers({ origin }) };
  return workAsyncStorage.run(workStore as never, () => workUnitAsyncStorage.run(requestStore as never, fn));
}

saveCurrency(businessId, userId, { code: "BHD", name: "Bahraini Dinar", symbol: "BD", minorUnit: 3, isActive: true });
for (const date of ["2026-09-01", "2026-11-01", today]) {
  saveExchangeRate(businessId, userId, { currencyCode: "BHD", rateDate: date, rateToBase: "9.741000", source: "CBUAE", sourceReference: "round C" });
}

// ---------------------------------------------------------------- statements in two currencies

test("statement with AED and BHD balances: one total and one aging per currency, trading name on the PDF", async () => {
  const customerId = createCustomer(businessId, userId, { name: "Two Currency Customer LLC", isActive: true } as never) as unknown as string;
  invoices.createInvoice(businessId, userId, {
    customerId, invoiceDate: "2026-09-01", dueDate: "2026-09-30", currencyCode: "AED",
    lines: [{ description: "Fit-out", quantity: "1", unitPrice: "1000.00", taxCodeId: VAT5, salesAccountId: SALES }],
  } as never, "post");
  invoices.createInvoice(businessId, userId, {
    customerId, invoiceDate: "2026-11-01", dueDate: "2026-12-31", currencyCode: "BHD", exchangeRateToBase: "9.741000", exchangeRateDate: "2026-11-01", exchangeRateSource: "CBUAE",
    lines: [{ description: "Design", quantity: "1", unitPrice: "100.000", taxCodeId: VAT5, salesAccountId: SALES }],
  } as never, "post");

  const rows = getCustomerStatement(businessId, userId, customerId);
  const totals = summary.statementTotalsByCurrency(rows);
  assert.deepEqual(totals.map((t) => [t.currencyCode, t.balanceMinor, t.transactionCount]), [["AED", 105_000, 1], ["BHD", 105_000, 1]]);
  const agings = summary.statementAgings(totals, (code) => getCustomerAging(businessId, userId, customerId, today, code));
  assert.deepEqual(agings.map((a) => [a.currencyCode, a.totalMinor]), [["AED", 105_000], ["BHD", 105_000]]);
  assert.equal(agings[0].days90Minor, 105_000, "AED invoice due 30 Sep is 71 days overdue (61–90)");
  assert.equal(agings[1].currentMinor, 105_000, "BHD invoice is not due yet");

  /** `fields`: ticked on the template for statements. */
  const print = (documentType: string, partyId: string, options = {}, fields: Record<string, boolean> = {}) => {
    const data = getDocumentViewData(businessId, userId, "Business", "AED", documentType, partyId, options);
    const view = { ...data, settings: applyTypeFields(setTemplateFields(onPage(data.settings), documentType, fields), documentType) };
    const page = renderLayoutDocument(pageLayoutOf(view.settings)!, view);
    return page.slice(page.indexOf("<body")).replace(/<br>/g, " | ").replace(/<[^>]+>/g, " ").replace(/[\s\u00a0]+/g, " ");
  };

  // Chosen currency: only that currency.
  const bhdOnly = summary.statementTotalsByCurrency(getCustomerStatement(businessId, userId, customerId, "BHD"));
  assert.deepEqual(bhdOnly.map((t) => t.currencyCode), ["BHD"]);
  // No activity: one aging in the chosen (or usual) currency, a zero total.
  const empty = summary.statementAgings([], (code) => getCustomerAging(businessId, userId, customerId, today, code), "BHD");
  assert.deepEqual(empty.map((a) => a.currencyCode), ["BHD"]);
  // Printed: a table per currency, never one amount in the wrong currency, and the trading name.
  sqlite.prepare("UPDATE business_profile SET trading_name = 'Round C Trading' WHERE id = 'default'").run();
  const printed = print("customer-statement", customerId, { toDate: today });
  assert.match(printed, /Total due : AED 1,050\.00 \| BHD 105\.000/);
  assert.match(printed, /Balance \(AED\).*Closing balance 1,050\.00 0\.00 1,050\.00.*Balance \(BHD\).*Closing balance 105\.000 0\.000 105\.000/);
  assert.doesNotMatch(printed, /Aging/, "off until the template turns it on");
  const aged = print("customer-statement", customerId, { toDate: today }, { "statement.aging": true });
  assert.match(aged, /Aging Currency .* AED 0\.00 0\.00 0\.00 1,050\.00 0\.00 1,050\.00 BHD 105\.000/);
  assert.match(printed, /Round C Trading/);
  const quiet = print("customer-statement", customerId, { toDate: "2020-01-01", currencyCode: "BHD" }, { "statement.aging": true });
  assert.match(quiet, /No transactions Closing balance 0\.000 0\.000 0\.000 Aging \(BHD\)/);

  // Without an end date it stops today: a document dated later is neither printed nor counted, and the total is the aging's.
  const later = createCustomer(businessId, userId, { name: "Later Customer LLC", email: "ap@later.example", isActive: true } as never) as unknown as string;
  const { getBusinessTodayIso } = await import("../../src/core/format");
  const { addDaysIso } = await import("../../src/core/dates");
  const bill = (invoiceDate: string, unitPrice: string) => invoices.createInvoice(businessId, userId, {
    customerId: later, invoiceDate, dueDate: invoiceDate, currencyCode: "AED",
    lines: [{ description: "Work", quantity: "1", unitPrice, taxCodeId: VAT5, salesAccountId: SALES }],
  } as never, "post");
  bill(getBusinessTodayIso(), "1000.00");
  bill(addDaysIso(getBusinessTodayIso(), 20), "500.00");
  assert.match(print("customer-statement", later), /Total due : AED 1,050\.00 .*Closing balance 1,050\.00 0\.00 1,050\.00/);
  assert.match(print("customer-statement", later, { toDate: addDaysIso(getBusinessTodayIso(), 30) }), /Total due : AED 1,575\.00/);
  // Impossible dates are left out of the address.
  const { statementOptions } = await import("../../src/modules/document-templates/statement-data");
  assert.deepEqual(statementOptions({ from: "2026-13-45", to: "2026-02-30", currency: "aed" }), { fromDate: undefined, toDate: undefined, currencyCode: "AED" });
  // An email names the balance of every currency, and a credit as one.
  assert.equal(plain(getDocumentViewData(businessId, userId, "Business", "AED", "customer-statement", customerId, { toDate: today }).balanceText), "AED 1,050.00, BHD 105.000");
  createReceipt(businessId, userId, { customerId: later, date: getBusinessTodayIso(), bankAccountId: "acct-bank-1010", amount: "1500.00", currencyCode: "AED" } as never);
  const inCredit = getDocumentViewData(businessId, userId, "Business", "AED", "customer-statement", later);
  assert.deepEqual([plain(inCredit.balanceText), plain(inCredit.data.references![1])], ["AED 450.00 in credit", { label: "Credit balance", value: "AED 450.00" }]);

  // The route prints them, for the period and currency in its address (unusable ones are left out).
  const route = (documentType: string, documentId: string, query = "") => asAdmin(() => DocumentPdf.GET(
    new Request(`${origin}/api/businesses/${businessId}/documents/${documentType}/${documentId}/pdf${query}`, { headers: { origin } }),
    { params: Promise.resolve({ businessId, documentType, documentId }) },
  ));
  const customerPdf = (await route("customer-statement", customerId, "?from=2026-09-01&to=not-a-date&currency=AED"))!;
  assert.equal(customerPdf.status, 200);
  assert.match(customerPdf.headers.get("content-disposition")!, /Statement-Two-Currency-Customer-LLC-\d{4}-\d\d-\d\d\.pdf/);
  assert.equal(Buffer.from(await customerPdf.arrayBuffer()).subarray(0, 4).toString(), "%PDF");
  assert.equal((await route("customer-statement", "missing"))!.status, 404);
  // From a later day to an earlier one there is no statement: not as a PDF, and not in an email either.
  const reversed = (await route("customer-statement", customerId, "?from=2026-12-31&to=2026-12-01"))!;
  assert.deepEqual([reversed.status, await reversed.json()], [422, { error: "From must be before To." }]);
  assert.equal((await route("customer-statement", customerId, "?from=2026-12-01&to=2026-12-01"))!.status, 200, "one day");
  const { sendDocumentEmail } = await import("../../src/modules/email/document-email-send");
  const sent = await sendDocumentEmail({ userId, userEmail: null, businessName: "Business", businessCurrency: "AED" }, businessId, "customer-statement", customerId, "Statement",
    { to: "someone@example.test", subject: "Statement", messageHtml: "<p>Hello</p>", statement: { from: "2026-12-31", to: "2026-12-01" } });
  assert.match(sent.error ?? "", /From must be before To/);

  const supplierId = createSupplier(businessId, userId, { name: "Two Currency Supplier LLC" } as never) as unknown as string;
  for (const [currencyCode, price, rate] of [["AED", "200.00", "1"], ["BHD", "20.000", "9.741000"]] as const) {
    bills.savePurchaseInvoice(businessId, userId, {
      supplierId, supplierInvoiceNumber: `TC-${currencyCode}`, invoiceDate: today, dueDate: today, currencyCode,
      exchangeRateToBase: rate, exchangeRateDate: today, exchangeRateSource: currencyCode === "AED" ? "Base" : "CBUAE",
      lines: [{ description: "Supplies", quantity: "1", unitPrice: price, taxCodeId: PVAT5, expenseAccountId: EXPENSE }],
    } as never, "post");
  }
  const supplierTotals = summary.statementTotalsByCurrency(getSupplierStatement(businessId, userId, supplierId));
  assert.deepEqual(supplierTotals.map((t) => [t.currencyCode, t.balanceMinor]), [["AED", 21_000], ["BHD", 21_000]]);
  assert.deepEqual(summary.statementAgings(supplierTotals, (code) => getSupplierAging(businessId, userId, supplierId, today, code)).map((a) => a.totalMinor), [21_000, 21_000]);
  const supplierPdf = (await route("supplier-statement", supplierId))!;
  assert.equal(supplierPdf.status, 200);
});

// ---------------------------------------------------------------- AR aging: one block per customer

test("receivables aging lists each customer's documents together, oldest due first", () => {
  const alpha = createCustomer(businessId, userId, { name: "Aging Alpha LLC", isActive: true } as never) as unknown as string;
  const beta = createCustomer(businessId, userId, { name: "aging beta LLC", isActive: true } as never) as unknown as string;
  // Due dates interleave: Alpha 1 Oct, Beta 5 Oct, Alpha 10 Oct, Beta 20 Oct.
  for (const [customerId, due] of [[alpha, "2026-10-10"], [beta, "2026-10-20"], [alpha, "2026-10-01"], [beta, "2026-10-05"]] as const) {
    invoices.createInvoice(businessId, userId, {
      customerId, invoiceDate: "2026-09-15", dueDate: due, currencyCode: "AED",
      lines: [{ description: "Work", quantity: "1", unitPrice: "10.00", taxCodeId: VAT5, salesAccountId: SALES }],
    } as never, "post");
  }
  const rows = getReceivablesAging(businessId, userId, today).rows.filter((row) => row.party_id === alpha || row.party_id === beta);
  assert.deepEqual(rows.map((row) => [row.party_name, row.due_date]), [
    ["Aging Alpha LLC", "2026-10-01"], ["Aging Alpha LLC", "2026-10-10"],
    ["aging beta LLC", "2026-10-05"], ["aging beta LLC", "2026-10-20"],
  ]);
  const all = getReceivablesAging(businessId, userId, today).rows;
  const blocks = all.map((row) => row.party_id).filter((party, index, list) => index === 0 || list[index - 1] !== party);
  assert.equal(new Set(blocks).size, blocks.length, "no customer appears in two places");
});

// ---------------------------------------------------------------- words

test("status words, source labels, counts and unit costs read as plain sentence-case text", () => {
  assert.equal(statusLabel("pending_approval"), "Pending approval");
  assert.equal(statusLabel("posted"), "Posted");
  assert.equal(statusLabel("on_hold"), "On hold", "unknown slugs read as words");
  assert.equal(statusLabel("Complete"), "Complete", "a label stays as it is");
  assert.equal(journalSourceLabel("sales_invoice"), "Sales invoice");
  assert.equal(journalSourceLabel("supplier_payment"), "Payment");
  assert.equal(journalSourceLabel("pdc_clear"), "PDC cleared");
  assert.equal(journalSourceLabel("fx_revaluation"), "FX revaluation");
  assert.equal(journalSourceLabel("something_new"), "Something new");
  assert.equal(countLabel(1, "transaction"), "1 transaction");
  assert.equal(countLabel(6, "transaction"), "6 transactions");
  assert.equal(countLabel(0, "overdue invoice"), "0 overdue invoices");
  assert.equal(plain(formatUnitCostMicros(3_000_000, "AED")), "AED 3.00");
  assert.equal(plain(formatUnitCostMicros(0, "AED")), "AED 0.00");
  assert.equal(plain(formatUnitCostMicros(3_125_000, "AED")), "AED 3.125", "more decimals when the cost has them");
  assert.equal(plain(formatUnitCostMicros(2_500_000, "BHD")), "BHD 2.500");
  assert.equal(plain(formatUnitCostMicros(1_234_567_123_456, "AED")), "AED 1,234,567.123456");
});

// ---------------------------------------------------------------- debit note from a stock bill

test("a debit note from a bill with a stock line: the stock line starts on stock adjustments, never on the inventory account; saved on an expense account, it posts", () => {
  const supplierId = createSupplier(businessId, userId, { name: "Stock Bill Supplier LLC" } as never) as unknown as string;
  const unitId = sqlite.prepare("SELECT id FROM units_of_measure LIMIT 1").pluck().get() as string;
  const itemId = saveInventoryItem(businessId, userId, { trackStock: true, sku: "DN-STOCK", name: "Debit stock", unitId, salesPrice: "20.00", purchasePrice: "10.00", salesAccountId: SALES, inventoryAssetAccountId: INVENTORY, costOfSalesAccountId: "acct-cost-sales-5000", isActive: true } as never) as unknown as string;
  const billId = id(bills.savePurchaseInvoice(businessId, userId, {
    supplierId, supplierInvoiceNumber: "DN-STK-1", invoiceDate: today, dueDate: today, currencyCode: "AED",
    lines: [
      { itemId, description: "Debit stock", quantity: "2", unitPrice: "10.00", taxCodeId: PVAT5, expenseAccountId: EXPENSE },
      { description: "Freight", quantity: "1", unitPrice: "5.00", taxCodeId: PVAT5, expenseAccountId: EXPENSE },
    ],
  } as never, "post"));
  const source = debitNotes.debitableSourceBill(businessId, userId, billId)!;
  assert.equal(source.lines[0].expenseAccountId, INVENTORY, "the bill's stock line is on the inventory account");
  const lines = noteFormStart(businessId, userId, "purchases", billId)!.lines as any[];
  assert.deepEqual(lines.map((line) => line.expenseAccountId), ["acct-inventory-adjustment-5010", EXPENSE], "stock line: where the adjustment that takes the goods out meets it");

  // Saved on the inventory account (e.g. an old prefill): a field error on that line, not a crash.
  const onInventory = { supplierId, purchaseInvoiceId: billId, date: today, currencyCode: "AED", lines: [{ ...lines[0], expenseAccountId: INVENTORY }, lines[1]] };
  let refusal: unknown;
  assert.throws(() => { try { debitNotes.saveDebitNote(businessId, userId, onInventory as never, "post"); } catch (error) { refusal = error; throw error; } }, /Line 1: choose an account\./);
  assert.deepEqual(actionFieldErrors(refusal), { "lines.0.expenseAccountId": ["Line 1: choose an account."] });

  const noteId = debitNotes.saveDebitNote(businessId, userId, { ...onInventory, lines: [{ ...lines[0], expenseAccountId: EXPENSE }, lines[1]] } as never, "post");
  const note = sqlite.prepare("SELECT total_minor, document_status FROM debit_notes WHERE id = ?").get(noteId) as { total_minor: number; document_status: string };
  assert.deepEqual(note, { total_minor: 2_625, document_status: "posted" });
});

// ---------------------------------------------------------------- credit note on an invoice with per-line VAT rounding

test("a full credit note on an invoice from before per-category VAT rounding equals the invoice (not 1 fil over)", () => {
  const customerId = createCustomer(businessId, userId, { name: "Old Rounding Customer LLC", isActive: true } as never) as unknown as string;
  // Three lines of 0.08 at 5%: per line VAT 0.004 → 0.00 (version 1, total 0.24); per category 0.012 → 0.01 (version 2, total 0.25).
  const line = { description: "Tiny", quantity: "1", unitPrice: "0.08", taxCodeId: VAT5, salesAccountId: SALES, discountType: "none", discountValue: "0" };
  const invoiceId = invoices.createInvoice(businessId, userId, { customerId, invoiceDate: today, dueDate: today, currencyCode: "AED", lines: [line, line, line] } as never, "post");
  assert.equal((sqlite.prepare("SELECT total_minor FROM sales_invoices WHERE id = ?").get(invoiceId) as { total_minor: number }).total_minor, 25);
  // Make it an invoice issued before version 2 (as stored by older releases).
  sqlite.prepare("UPDATE sales_invoices SET calculation_version = 1, tax_minor = 0, total_minor = 24, base_tax_minor = 0, base_total_minor = 24 WHERE id = ?").run(invoiceId);
  sqlite.prepare("UPDATE sales_invoice_lines SET tax_amount_minor = 0, gross_amount_minor = net_amount_minor WHERE invoice_id = ?").run(invoiceId);

  const input = { customerId, einvoiceReasonCode: "DL8.61.1.D", sourceInvoiceId: invoiceId, date: today, currencyCode: "AED", lines: [line, line, line] };
  const noteId = creditNotes.saveCreditNote(businessId, userId, input as never, "draft");
  const note = sqlite.prepare("SELECT total_minor, calculation_version FROM sales_credit_notes WHERE id = ?").get(noteId) as { total_minor: number; calculation_version: number };
  assert.deepEqual(note, { total_minor: 24, calculation_version: 1 }, "rounded as its invoice was");
  creditNotes.saveCreditNote(businessId, userId, input as never, "post", noteId);
  assert.equal(creditNotes.getCreditableInvoiceAmount(businessId, userId, invoiceId), 0);

  // A credit note on a current invoice stays on the current method.
  const current = invoices.createInvoice(businessId, userId, { customerId, invoiceDate: today, dueDate: today, currencyCode: "AED", lines: [line, line, line] } as never, "post");
  const currentNote = creditNotes.saveCreditNote(businessId, userId, { ...input, einvoiceReasonCode: "DL8.61.1.D", sourceInvoiceId: current } as never, "post");
  assert.deepEqual(sqlite.prepare("SELECT total_minor, calculation_version FROM sales_credit_notes WHERE id = ?").get(currentNote), { total_minor: 25, calculation_version: 2 });
});

test("a debit note on a bill rounds VAT as the bill did", () => {
  const supplierId = createSupplier(businessId, userId, { name: "Old Rounding Supplier LLC" } as never) as unknown as string;
  const line = { description: "Tiny", quantity: "1", unitPrice: "0.08", taxCodeId: PVAT5, expenseAccountId: EXPENSE, discountType: "none", discountValue: "0" };
  const billId = id(bills.savePurchaseInvoice(businessId, userId, { supplierId, supplierInvoiceNumber: "OLD-R", invoiceDate: today, dueDate: today, currencyCode: "AED", lines: [line, line, line] } as never, "post"));
  sqlite.prepare("UPDATE purchase_invoices SET calculation_version = 1, tax_minor = 0, total_minor = 24, base_tax_minor = 0, base_total_minor = 24 WHERE id = ?").run(billId);
  sqlite.prepare("UPDATE purchase_invoice_lines SET tax_amount_minor = 0, gross_amount_minor = 8 WHERE purchase_invoice_id = ?").run(billId);
  const noteId = debitNotes.saveDebitNote(businessId, userId, { supplierId, purchaseInvoiceId: billId, date: today, currencyCode: "AED", lines: [line, line, line] } as never, "post");
  assert.deepEqual(sqlite.prepare("SELECT total_minor, calculation_version FROM debit_notes WHERE id = ?").get(noteId), { total_minor: 24, calculation_version: 1 });
});

// ---------------------------------------------------------------- sales quote → order

test("sales quote → order keeps sections and notes from before sections, as purchase quote → order does", async () => {
  const customerId = createCustomer(businessId, userId, { name: "Quote Notes Customer LLC", isActive: true } as never) as unknown as string;
  const termsSections = [{ id: "t1", title: "Payment", body: { type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: "50% upfront" }] }] } }];
  const quoteId = id(salesQuotes.saveSalesQuote(businessId, userId, {
    customerId, date: today, currencyCode: "AED", subject: "Office fit-out", termsSections,
    lines: [{ description: "Fit-out", quantity: "1", unitPrice: "100.00", taxCodeId: VAT5 }],
  } as never, "issue"));
  // A quote saved before sections (v60) still has its notes.
  sqlite.prepare("UPDATE sales_quotes SET notes = 'Deliver after 5pm' WHERE id = ?").run(quoteId);
  const result = await asAdmin(() => SalesQuoteActions.convertSalesQuoteToOrderAction(businessId, quoteId));
  assert.equal(result.error, undefined);
  const order = sqlite.prepare("SELECT notes, subject, terms_sections FROM sales_orders WHERE id = ?").get(result.orderId) as { notes: string; subject: string; terms_sections: string };
  assert.equal(order.notes, "Deliver after 5pm");
  assert.equal(order.subject, "Office fit-out");
  assert.match(order.terms_sections, /50% upfront/);
});

// ---------------------------------------------------------------- refund banks

test("the refund bank list names bank accounts as Banking does", () => {
  const customerId = createCustomer(businessId, userId, { name: "Refund Bank Customer LLC", isActive: true } as never) as unknown as string;
  const bank = sqlite.prepare("SELECT ba.name, ba.ledger_account_id, a.name AS ledger_name FROM bank_accounts ba JOIN accounts a ON a.id = ba.ledger_account_id WHERE ba.is_active = 1 AND ba.currency_code = 'AED' LIMIT 1").get() as { name: string; ledger_account_id: string; ledger_name: string };
  sqlite.prepare("UPDATE bank_accounts SET name = 'Main Operating Account' WHERE ledger_account_id = ?").run(bank.ledger_account_id);
  createReceipt(businessId, userId, { customerId, date: today, bankAccountId: bank.ledger_account_id, amount: "50.00", currencyCode: "AED", allocations: [] } as never);
  const overview = getPartyCreditOverview(businessId, userId, "customer", customerId);
  const names = overview.sources[0].bankAccounts.map((account) => account.name);
  assert.ok(names.includes("Main Operating Account"), names.join(", "));
  assert.equal(new Set(overview.sources[0].bankAccounts.map((account) => account.id)).size, names.length, "each account once");
});

// ---------------------------------------------------------------- e-invoice XML route

test("the e-invoice XML route says what is wrong without internal codes", async () => {
  const response = await asAdmin(() => EInvoiceXml.GET(
    new Request(`${origin}/api/businesses/${businessId}/einvoicing/nope/xml`, { headers: { origin } }),
    { params: Promise.resolve({ businessId, documentId: "nope" }) },
  ));
  const body = (await response.json()) as { error: string };
  assert.equal(response.status, 404, body.error);
  assert.equal(body.error, "E-invoice not found.");
});
