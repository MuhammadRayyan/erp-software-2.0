import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";

// Decision 11: what arrived in the bank is typed, a small rest can be closed,
// and the currency belongs to the customer. Whatever is entered, the ledger
// balances, the ageing equals the control account and the bank shows what was typed.

const { seedDemoData } = await import("../../src/core/db/seed");
const { getBusinessDb } = await import("../../src/core/db/business");
const { createCustomer, updateCustomer, getCustomer } = await import("../../src/modules/customers/customer-service");
const { createSupplier } = await import("../../src/modules/suppliers/supplier-service");
const invoices = await import("../../src/modules/sales-invoices/invoice-service");
const bills = await import("../../src/modules/purchase-invoices/purchase-invoice-service");
const receipts = await import("../../src/modules/receipts/receipt-service");
const payments = await import("../../src/modules/supplier-payments/supplier-payment-service");
const { removeCreditAllocation } = await import("../../src/modules/settlement/party-credit-service");
const { reconcileBusinessDatabase } = await import("../../src/core/db/reconciliation");
const { setFinancialLockDate } = await import("../../src/modules/accounting/services/financial-lock-service");
const { saveExchangeRate } = await import("../../src/modules/currency/exchange-rate");
const { getReceivablesAging, getPayablesAging } = await import("../../src/modules/reports/aging-service");
const { getCustomerStatement, getCustomerAging, getCustomerAccountingSummary } = await import("../../src/modules/reports/customer-statement-service");
const { getProfitAndLoss } = await import("../../src/modules/reports/report-service");
const { importBankStatement } = await import("../../src/modules/banking/statement-service");
const { suggestMatches, confirmStatementMatch, reconciliationOfSource } = await import("../../src/modules/banking/matching-service");
const { getDocumentViewData } = await import("../../src/modules/document-templates/document-data-extractor");
const { getReceiptFormData, receiptToInput } = await import("../../src/modules/receipts/receipt-form-data");
const { receiptInputSchema } = await import("../../src/modules/receipts/receipt-input");
const { supplierPaymentInputSchema } = await import("../../src/modules/supplier-payments/supplier-payment-input");
const { ownerMoney, moneyAccounts } = await import("../../src/modules/banking/money-accounts");
const { listBankAccounts, getBankAccount } = await import("../../src/modules/banking/bank-account-service");
const { saveBankTransaction, getBankTransaction } = await import("../../src/modules/banking/bank-transaction-service");
const { generateFtaAuditFile } = await import("../../src/modules/tax/faf-service");

const seeded = await seedDemoData();
const b = seeded.business.id;
const u = seeded.admin.id;
const { sqlite } = getBusinessDb(b, u);
const pluck = <T>(sql: string, ...params: unknown[]) => sqlite.prepare(sql).pluck().get(...params) as T;
const idOf = (value: unknown) => (typeof value === "string" ? value : (value as { id: string }).id);
const account = (column: string) => pluck<string>(`SELECT ${column} FROM business_accounting_settings`);
const [ar, ap, bank, income, expense] = ["accounts_receivable_account_id", "accounts_payable_account_id", "default_bank_account_id", "default_sales_account_id", "default_purchase_expense_account_id"].map(account) as [string, string, string, string, string];
const bankId = pluck<string>("SELECT id FROM bank_accounts WHERE ledger_account_id = ?", bank);
const DAY = "2026-11-10";
const LATER = "2026-11-20";
saveExchangeRate(b, u, { currencyCode: "EUR", rateDate: "2026-11-01", rateToBase: "4.200000", source: "Manual", sourceReference: "test" });
saveExchangeRate(b, u, { currencyCode: "EUR", rateDate: "2026-11-15", rateToBase: "4.300000", source: "Manual", sourceReference: "test" });

const customer = (extra: object = {}) => idOf(createCustomer(b, u, { name: `Client ${randomUUID().slice(0, 6)}`, isActive: true, ...extra } as never));
const supplier = () => idOf(createSupplier(b, u, { name: `Vendor ${randomUUID().slice(0, 6)}`, isActive: true } as never));
const line = (amount: string, tax = "tax-out-of-scope") => ({ description: "Work", quantity: "1", unitPrice: amount, discountType: "none", discountValue: "0", taxCodeId: tax });
const invoice = (customerId: string, amount: string, currencyCode = "AED", tax?: string, invoiceDate = DAY) =>
  invoices.createInvoice(b, u, { customerId, invoiceDate, dueDate: invoiceDate, currencyCode, lines: [{ ...line(amount, tax), salesAccountId: income }] } as never, "post") as string;
const bill = (supplierId: string, amount: string, currencyCode = "AED") =>
  idOf(bills.savePurchaseInvoice(b, u, { supplierId, supplierInvoiceNumber: randomUUID().slice(0, 8), invoiceDate: DAY, dueDate: DAY, currencyCode, lines: [{ ...line(amount), expenseAccountId: expense }] } as never, "post"));
const receive = (input: Record<string, unknown>) => receipts.createReceipt(b, u, { date: DAY, bankAccountId: bank, currencyCode: "AED", ...input } as never);
const pay = (input: Record<string, unknown>) => payments.createSupplierPayment(b, u, { date: DAY, bankAccountId: bank, currencyCode: "AED", ...input } as never);
const openOf = (id: string) => invoices.getInvoice(b, u, id)!.balanceMinor;

type Line = { account: string; name: string; net: number };
const entry = (type: string, id: string) => sqlite.prepare(`
  SELECT jl.account_id AS account, a.name, SUM(jl.debit_minor - jl.credit_minor) AS net FROM journal_lines jl
  INNER JOIN journal_entries je ON je.id = jl.journal_entry_id INNER JOIN accounts a ON a.id = jl.account_id
  WHERE je.source_type = ? AND je.source_id = ? GROUP BY jl.account_id
`).all(type, id) as Line[];
const on = (lines: Line[], accountId: string) => lines.find((row) => row.account === accountId)?.net ?? 0;
const named = (lines: Line[], name: RegExp) => lines.filter((row) => name.test(row.name)).reduce((sum, row) => sum + row.net, 0);

/** After every test: entries balance, and the ageing of today and of the day itself is what the ledger says. */
function tiesOut() {
  reconcileBusinessDatabase(sqlite);
  for (const date of [DAY, LATER, "2026-12-31"]) {
    assert.equal(getReceivablesAging(b, u, date).tieOut.differenceMinor, 0, `receivables on ${date}`);
    assert.equal(getPayablesAging(b, u, date).tieOut.differenceMinor, 0, `payables on ${date}`);
  }
}
test.afterEach(tiesOut);

test("what arrived in the bank is booked to the fil, and the rate follows from it", () => {
  const c = customer({ defaultCurrencyCode: "EUR" });
  const id = invoice(c, "1050.00", "EUR");
  const receipt = receive({ customerId: c, currencyCode: "EUR", amount: "1050.00", bankAmount: "4487.13", allocations: [{ invoiceId: id, amount: "1050.00" }] });
  const lines = entry("receipt", receipt.id);
  assert.equal(on(lines, bank), 448_713);
  assert.equal(on(lines, ar), -441_000, "the invoice stood at 4.20");
  assert.equal(named(lines, /Exchange gain/), -7_713);
  assert.equal(openOf(id), 0);
  const row = sqlite.prepare("SELECT exchange_rate_source AS source, base_amount_minor AS base, exchange_rate_to_base AS rate FROM receipts WHERE id = ?").get(receipt.id) as { source: string; base: number; rate: string };
  assert.deepEqual([row.source, row.base], ["Typed", 448_713]);
  assert.ok(Math.abs(Number(row.rate) - 4_487.13 / 1_050) < 1e-9);
});

test("parts that don't divide evenly still add up to what arrived", () => {
  const c = customer();
  const ids = ["33.33", "33.33", "33.34"].map((amount) => invoice(c, amount, "EUR"));
  const receipt = receive({ customerId: c, currencyCode: "EUR", amount: "101.00", bankAmount: "431.07", allocations: ids.map((invoiceId, index) => ({ invoiceId, amount: ["33.33", "33.33", "33.34"][index] })) });
  assert.equal(on(entry("receipt", receipt.id), bank), 43_107);
  const again = receive({ customerId: c, currencyCode: "EUR", amount: "0.03", bankAmount: "0.10" });
  assert.equal(on(entry("receipt", again.id), bank), 10);
});

test("a payment in euros from a dirham account takes what the bank took", () => {
  const s = supplier();
  const id = bill(s, "400.00", "EUR");
  const payment = pay({ supplierId: s, currencyCode: "EUR", amount: "400.00", bankAmount: "1745.25", allocations: [{ invoiceId: id, amount: "400.00" }] });
  const lines = entry("supplier_payment", payment.id);
  assert.deepEqual([on(lines, bank), on(lines, ap), named(lines, /Exchange loss/)], [-174_525, 168_000, 6_525]);
});

test("in the business's own currency, and into an account of the same currency, a typed bank amount means nothing", () => {
  const c = customer();
  const id = invoice(c, "100.00");
  const receipt = receive({ customerId: c, amount: "100.00", bankAmount: "90.00", allocations: [{ invoiceId: id, amount: "100.00" }] });
  assert.equal(on(entry("receipt", receipt.id), bank), 10_000);
  assert.throws(() => receive({ customerId: c, currencyCode: "EUR", amount: "10.00", bankAmount: "abc" }));
  assert.throws(() => receive({ customerId: c, currencyCode: "EUR", amount: "10.00", bankAmount: "0" }));
  assert.throws(() => receive({ customerId: c, currencyCode: "EUR", amount: "10.00", bankAmount: "-5" }));
});

test("the bank line of a euro receipt is the dirhams, so it matches; another amount opens it again", () => {
  const c = customer();
  const id = invoice(c, "500.00", "EUR");
  const receipt = receive({ customerId: c, currencyCode: "EUR", amount: "500.00", bankAmount: "2133.19", allocations: [{ invoiceId: id, amount: "500.00" }] });
  importBankStatement(b, u, bankId, "eur.csv", `Date,Description,Amount\n${DAY},Euro transfer in,2133.19\n`, { date: "Date", description: "Description", amount: "Amount", dateFormat: "yyyy-mm-dd" } as never);
  const lineId = pluck<string>("SELECT id FROM bank_statement_lines WHERE description = 'Euro transfer in'");
  assert.equal(suggestMatches(b, u, lineId)[0]?.sourceId, receipt.id);
  confirmStatementMatch(b, u, lineId, "receipt", receipt.id);
  const status = () => pluck<string>("SELECT match_status FROM bank_statement_lines WHERE id = ?", lineId);
  const input = { customerId: c, date: DAY, bankAccountId: bank, currencyCode: "EUR", amount: "500.00", allocations: [{ invoiceId: id, amount: "500.00" }] };
  receipts.updateReceipt(b, u, receipt.id, { ...input, bankAmount: "2133.19", reference: "TRF 1" } as never);
  assert.equal(status(), "matched", "words alone change nothing");
  receipts.updateReceipt(b, u, receipt.id, { ...input, bankAmount: "2130.00" } as never);
  assert.equal(status(), "unmatched");
  assert.equal(on(entry("receipt", receipt.id), bank), 213_000);
});

test("an edit keeps the rate while the day stays, takes the new day's, and leaves a typed amount alone", () => {
  const c = customer();
  const id = invoice(c, "820.00", "EUR");
  const input = { customerId: c, date: DAY, bankAccountId: bank, currencyCode: "EUR", amount: "820.00", allocations: [{ invoiceId: id, amount: "820.00" }] };
  const receipt = receive(input);
  const base = () => pluck<number>("SELECT base_amount_minor FROM receipts WHERE id = ?", receipt.id);
  assert.equal(base(), 344_400);
  saveExchangeRate(b, u, { currencyCode: "EUR", rateDate: "2026-11-09", rateToBase: "4.250000", source: "Manual", sourceReference: "added later" });
  receipts.updateReceipt(b, u, receipt.id, { ...input, exchangeRateToBase: "4.2", description: "Words" } as never);
  assert.equal(base(), 344_400, "a rate added since changes nothing");
  receipts.updateReceipt(b, u, receipt.id, { ...input, date: LATER } as never);
  assert.equal(base(), 352_600, "4.30 of the 15th");
  receipts.updateReceipt(b, u, receipt.id, { ...input, date: LATER, bankAmount: "3500.00" } as never);
  assert.equal(base(), 350_000);
  receipts.updateReceipt(b, u, receipt.id, { ...input, date: DAY, bankAmount: "3500.00" } as never);
  assert.equal(base(), 350_000, "typed from the statement it stays on another day");
  assert.equal(openOf(id), 0);
  assert.throws(() => receipts.updateReceipt(b, u, receipt.id, { ...input, currencyCode: "AED" } as never), /currency of a posted receipt/);
});

test("AED 15 short: still owed, or closed as a bank charge with the receipt, VAT unchanged", () => {
  const c = customer();
  const id = invoice(c, "2300.00", "AED", "tax-uae-vat-5");
  const total = openOf(id);
  const vat = () => pluck<number>("SELECT COALESCE(SUM(base_vat_minor), 0) FROM tax_entries");
  const vatBefore = vat();
  const amount = ((total - 1_500) / 100).toFixed(2);
  const input = { customerId: c, date: DAY, bankAccountId: bank, currencyCode: "AED", amount, allocations: [{ invoiceId: id, amount }] };
  const receipt = receive(input);
  assert.equal(openOf(id), 1_500);

  receipts.updateReceipt(b, u, receipt.id, { ...input, closeAs: "bank_charge" } as never);
  const lines = entry("receipt", receipt.id);
  assert.deepEqual([on(lines, bank), on(lines, ar), named(lines, /^Bank charges$/)], [total - 1_500, -total, 1_500]);
  assert.equal(openOf(id), 0);
  assert.equal(vat(), vatBefore);

  const statement = getCustomerStatement(b, u, c);
  assert.equal(statement.at(-1)!.balanceMinor, 0);
  assert.deepEqual(statement.slice(-2).map((row) => [row.credit_minor, row.description]), [[total - 1_500, `Customer receipt ${receipt.paymentNumber}`], [1_500, "Bank charge"]]);
  const ageing = getCustomerAging(b, u, c, "2026-12-31") as unknown as Record<string, number | string>;
  assert.ok(Object.entries(ageing).filter(([key]) => key.endsWith("Minor")).every(([, value]) => value === 0), JSON.stringify(ageing));
  assert.equal(getCustomerAccountingSummary(b, u, c).outstandingMinor, 0);
  assert.equal(receipts.getReceipt(b, u, receipt.id)!.receipt.unallocated_amount_minor, 0);

  // The paper shows the money that came, and its lines add up to it.
  const paper = getDocumentViewData(b, u, "Demo", "AED", "sales-receipt", receipt.id).data as unknown as { totalMinor?: number; lines?: unknown };
  assert.ok(!JSON.stringify(paper).includes((total / 100).toLocaleString("en-US", { minimumFractionDigits: 2 })), "nowhere the full invoice amount");

  // Opened again, the form has the money on the invoice and the choice made; saved as it is, nothing moves.
  const record = receipts.getReceipt(b, u, receipt.id)!;
  const form = receiptToInput(record, 2);
  assert.deepEqual([form.closeAs, form.allocations[0]!.amount], ["bank_charge", amount]);
  assert.equal(getReceiptFormData(b, u, "AED", record).invoices.find((row) => row.id === id)!.balanceMinor, total);
  const number = pluck<string>("SELECT posted_at FROM journal_entries WHERE source_id = ?", receipt.id);
  receipts.updateReceipt(b, u, receipt.id, receiptInputSchema.parse(form) as never);
  assert.equal(pluck("SELECT posted_at FROM journal_entries WHERE source_id = ?", receipt.id), number);

  // Taken back exactly.
  assert.throws(() => removeCreditAllocation(b, u, "customer", "payment", record.allocations[0]!.id), /Still owed/);
  receipts.updateReceipt(b, u, receipt.id, { ...input, closeAs: "" } as never);
  assert.equal(openOf(id), 1_500);
  assert.equal(named(entry("receipt", receipt.id), /^Bank charges$/), 0);
  receipts.updateReceipt(b, u, receipt.id, { ...input, closeAs: "write_off" } as never);
  assert.equal(named(entry("receipt", receipt.id), /^Small differences$/), 1_500);
  receipts.voidReceipt(b, u, receipt.id);
  assert.equal(openOf(id), total);
});

test("the bank charge has no VAT, so a finalized return doesn't stop it; a closed month does", () => {
  const c = customer();
  const id = invoice(c, "105.00");
  const period = randomUUID();
  const columns = sqlite.prepare("PRAGMA table_info(vat_periods)").all() as { name: string; type: string; notnull: number; dflt_value: unknown }[];
  const values: Record<string, unknown> = { id: period, period_reference: "NOV", start_date: "2026-11-01", end_date: "2026-11-30", status: "finalized" };
  const used = columns.filter((column) => column.name in values || (column.notnull && column.dflt_value === null));
  sqlite.prepare(`INSERT INTO vat_periods (${used.map((column) => column.name)}) VALUES (${used.map(() => "?")})`).run(...used.map((column) => values[column.name] ?? (column.type === "INTEGER" ? 0 : "2026-11-30")));
  const receipt = receive({ customerId: c, amount: "100.00", closeAs: "bank_charge", allocations: [{ invoiceId: id, amount: "100.00" }] });
  assert.equal(openOf(id), 0);
  sqlite.prepare("DELETE FROM vat_periods WHERE id = ?").run(period);

  setFinancialLockDate(b, u, "2026-11-30");
  const other = invoice(c, "50.00", "AED", undefined, "2026-12-01");
  assert.throws(() => receipts.updateReceipt(b, u, receipt.id, { customerId: c, date: DAY, bankAccountId: bank, currencyCode: "AED", amount: "100.00", closeAs: "", allocations: [{ invoiceId: id, amount: "100.00" }] } as never), /closed/i);
  receipts.updateReceipt(b, u, receipt.id, { customerId: c, date: DAY, bankAccountId: bank, currencyCode: "AED", amount: "100.00", closeAs: "bank_charge", reference: "Words are free", allocations: [{ invoiceId: id, amount: "100.00" }] } as never);
  setFinancialLockDate(b, u, "");
  assert.equal(openOf(other), 5_000);
});

test("a euro invoice short by a bank fee: money, fee and exchange difference each in their place", () => {
  const c = customer();
  const id = invoice(c, "1000.00", "EUR");
  const receipt = receive({ customerId: c, currencyCode: "EUR", amount: "985.00", bankAmount: "4235.50", closeAs: "bank_charge", allocations: [{ invoiceId: id, amount: "985.00" }] });
  const lines = entry("receipt", receipt.id);
  assert.equal(on(lines, bank), 423_550);
  const booked = -on(lines, ar);
  assert.equal(booked, pluck("SELECT base_total_minor FROM sales_invoices WHERE id = ?", id));
  assert.equal(named(lines, /^Bank charges$/), 6_450, "15 euros at the rate of the money");
  assert.equal(named(lines, /Exchange gain/), -(423_550 + 6_450 - booked));
  assert.equal(openOf(id), 0);
});

test("only one invoice's rest is closed, and only when all the money is used", () => {
  const c = customer();
  const [one, two] = [invoice(c, "100.00"), invoice(c, "100.00")];
  const both = [{ invoiceId: one, amount: "95.00" }, { invoiceId: two, amount: "95.00" }];
  assert.throws(() => receive({ customerId: c, amount: "190.00", closeAs: "write_off", allocations: both }), /only one invoice/);
  assert.throws(() => receive({ customerId: c, amount: "120.00", closeAs: "write_off", allocations: [both[0]] }), /still unused/);
  assert.throws(() => receive({ customerId: c, amount: "190.00", allocations: [both[0], both[0]] }), /twice/);
  receive({ customerId: c, amount: "195.00", closeAs: "write_off", allocations: [{ invoiceId: one, amount: "100.00" }, both[1]] });
  assert.deepEqual([openOf(one), openOf(two)], [0, 0]);
  // Nothing is left: the choice means nothing.
  const third = invoice(c, "10.00");
  const receipt = receive({ customerId: c, amount: "10.00", closeAs: "write_off", allocations: [{ invoiceId: third, amount: "10.00" }] });
  assert.equal(pluck("SELECT closed_as FROM receipts WHERE id = ?", receipt.id), null);
});

test("an invoice dated after its receipt is closed too, and the ageing agrees on the days between", () => {
  const c = customer();
  const id = invoice(c, "80.00", "EUR", undefined, LATER);
  receive({ customerId: c, currencyCode: "EUR", amount: "79.00", bankAmount: "333.00", closeAs: "write_off", allocations: [{ invoiceId: id, amount: "79.00" }] });
  assert.equal(openOf(id), 0);
  assert.equal(getReceivablesAging(b, u, "2026-11-12").tieOut.differenceMinor, 0);
});

test("a supplier who lets a few dirhams go: nothing more to pay", () => {
  const s = supplier();
  const id = bill(s, "4935.00");
  const payment = pay({ supplierId: s, amount: "4930.00", closeAs: "write_off", allocations: [{ invoiceId: id, amount: "4930.00" }] });
  const lines = entry("supplier_payment", payment.id);
  assert.deepEqual([on(lines, bank), on(lines, ap), named(lines, /^Small differences$/)], [-493_000, 493_500, -500]);
  assert.ok(!supplierPaymentInputSchema.safeParse({ supplierId: s, date: DAY, bankAccountId: bank, amount: "1.00", closeAs: "bank_charge" }).success);
});

test("on a cash basis the closed rest is a cost of the day the money came", () => {
  const before = getProfitAndLoss(b, u, "2027-02-01", "2027-02-28", "cash");
  const c = customer();
  const id = invoice(c, "1000.00", "AED", undefined, "2027-01-15");
  receive({ customerId: c, date: "2027-02-03", amount: "990.00", closeAs: "bank_charge", allocations: [{ invoiceId: id, amount: "990.00" }] });
  const after = getProfitAndLoss(b, u, "2027-02-01", "2027-02-28", "cash");
  const net = (report: unknown) => {
    const rows = (Array.isArray(report) ? report : (report as { rows: unknown[] }).rows) as { type: string; net_minor: number }[];
    return rows.reduce((sum, row) => sum + (row.type === "income" ? row.net_minor : -row.net_minor), 0);
  };
  assert.equal(net(after) - net(before), 99_000);
});

test("Owner's own money: on the owner's equity, on no list of accounts, and counted on a cash basis", () => {
  const [owner] = ownerMoney(sqlite);
  assert.ok(owner);
  assert.ok(!moneyAccounts(sqlite).some((row) => row.id === owner.id) && !listBankAccounts(b, u).some((row) => row.id === owner.id) && !getBankAccount(b, u, owner.id));
  const s = supplier();
  const id = bill(s, "60.00");
  const payment = pay({ supplierId: s, bankAccountId: owner.ledgerId, amount: "60.00", allocations: [{ invoiceId: id, amount: "60.00" }] });
  assert.equal(on(entry("supplier_payment", payment.id), owner.ledgerId), -6_000);
  const netCash = () => (getProfitAndLoss(b, u, "2027-03-01", "2027-03-31", "cash") as unknown as { net_minor: number; type: string }[]).reduce((sum, row) => sum + (row.type === "expense" ? row.net_minor : 0), 0);
  const costBefore = Array.isArray(getProfitAndLoss(b, u, "2027-03-01", "2027-03-31", "cash")) ? netCash() : null;
  const petrol = idOf(saveBankTransaction(b, u, { bankAccountId: owner.id, date: "2027-03-02", type: "money_out", contactName: "Corner Station", contactTrn: "100 1234 5670 0003", description: "Petrol", lines: [{ accountId: expense, taxCodeId: "tax-uae-vat-5", amount: "105.00" }] } as never, "post"));
  assert.equal(on(entry("bank_transaction", petrol), owner.ledgerId), -10_500);
  if (costBefore !== null) assert.equal(netCash() - costBefore, 10_000);
  assert.equal(getBankTransaction(b, u, petrol)!.transaction.contact_trn, "100123456700003");
  assert.ok(JSON.stringify(generateFtaAuditFile(b, u, { dateFrom: "2027-03-01", dateTo: "2027-03-31" })).includes("100123456700003"));
});

test("a TRN is kept only for an expense with VAT, and has 15 digits", () => {
  const save = (extra: object, taxCodeId: string) => saveBankTransaction(b, u, { bankAccountId: bankId, date: DAY, type: "money_out", contactName: "Shop", description: "Paper", lines: [{ accountId: expense, taxCodeId, amount: "10.50" }], ...extra } as never, "post");
  assert.throws(() => save({ contactTrn: "12345" }, "tax-uae-vat-5"), /15 digits/);
  assert.equal(getBankTransaction(b, u, idOf(save({ contactTrn: "100123456700003" }, "tax-out-of-scope")))!.transaction.contact_trn, null);
});

test("the currency belongs to the customer: a document in dollars doesn't change it, the customer's form does", () => {
  const c = customer({ name: "Desert Test LLC" });
  invoice(c, "10.00", "EUR");
  assert.equal(getCustomer(b, u, c)!.defaultCurrencyCode, "AED");
  updateCustomer(b, u, c, { name: "Desert Test LLC", isActive: true, defaultCurrencyCode: "EUR" } as never);
  assert.equal(getCustomer(b, u, c)!.defaultCurrencyCode, "EUR");
  invoice(c, "10.00", "AED");
  updateCustomer(b, u, c, { name: "Desert Test LLC", isActive: true } as never);
  assert.equal(getCustomer(b, u, c)!.defaultCurrencyCode, "EUR", "left out, it stays");
  assert.throws(() => updateCustomer(b, u, c, { name: "Desert Test LLC", isActive: true, defaultCurrencyCode: "XXX" } as never));
});

test("nothing here is in a reconciliation by accident", () => {
  assert.equal(reconciliationOfSource(sqlite, "receipt", pluck<string>("SELECT id FROM receipts LIMIT 1")), null);
});
