import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { asOldDraft } from "../support/draft-money";

Object.assign(process.env, {
  ERP_DATA_DIR: mkdtempSync(path.join(tmpdir(), "modern-erp-customer-credit-")),
  BETTER_AUTH_SECRET: "customer-credit-regression-secret",
  NODE_ENV: "test",
});

const { REFUND_LINES } = await import("../../src/modules/settlement/refund-sql");
const { seedDemoData } = await import("../../src/core/db/seed");
const { getBusinessDb } = await import("../../src/core/db/business");
const { saveExchangeRate } = await import("../../src/modules/currency/exchange-rate");
const { createCustomer } = await import("../../src/modules/customers/customer-service");
const { createSupplier } = await import("../../src/modules/suppliers/supplier-service");
const { createInvoice, voidInvoice } = await import("../../src/modules/sales-invoices/invoice-service");
const { createReceipt, voidReceipt, getReceipt } = await import("../../src/modules/receipts/receipt-service");
const { savePurchaseInvoice } = await import("../../src/modules/purchase-invoices/purchase-invoice-service");
const { createSupplierPayment, voidSupplierPayment } = await import("../../src/modules/supplier-payments/supplier-payment-service");
const { saveCreditNote } = await import("../../src/modules/sales-credit-notes/credit-note-service");
const { setFinancialLockDate } = await import("../../src/modules/accounting/services/financial-lock-service");
const { saveDebitNote } = await import("../../src/modules/debit-notes/debit-note-service");
const { saveBankAccount } = await import("../../src/modules/banking/bank-account-service");
const { getReceivablesAging, getPayablesAging } = await import("../../src/modules/reports/aging-service");
const { getComparativeBalanceSheet } = await import("../../src/modules/reports/report-service");
const { createSettlement, postDraftSettlement } = await import("../../src/modules/settlement/settlement-service");
const { receiptConfig } = await import("../../src/modules/receipts/receipt-service");
const {
  applyPartyCredit, createCustomerRefund, createSupplierRefund, getCreditState, getPartyCreditOverview, getUnusedMoneyOptions,
  removeCreditAllocation, voidCustomerRefund, voidSupplierRefund, getCreditActivity, resolveCreditJournalSource,
} = await import("../../src/modules/settlement/party-credit-service");
const { journalSourceHref } = await import("../../src/modules/accounting/journal-source");
const { getCreditableInvoiceAmount, listCreditableInvoiceAmounts } = await import("../../src/modules/sales-credit-notes/credit-note-service");
const { getDebitableBillAmount, listDebitableBillAmounts } = await import("../../src/modules/debit-notes/debit-note-service");

const seeded = await seedDemoData();
const businessId = seeded.business.id;
const adminId = seeded.admin.id;
const { sqlite } = getBusinessDb(businessId, adminId);
const settings = sqlite.prepare(`
  SELECT accounts_receivable_account_id AS ar, accounts_payable_account_id AS ap,
    default_sales_account_id AS sales, default_bank_account_id AS bank,
    default_purchase_expense_account_id AS expense,
    realized_fx_gain_account_id AS fx_gain
  FROM business_accounting_settings WHERE id = 'default'
`).get() as { ar: string; ap: string; sales: string; bank: string; expense: string; fx_gain: string };

const newCustomer = (name: string, currency = "AED") => createCustomer(businessId, adminId, { name, defaultCurrencyCode: currency } as never) as unknown as string;
const newSupplier = (name: string) => createSupplier(businessId, adminId, { name } as never) as unknown as string;

function invoice(customerId: string, date: string, amount: string, extra: Record<string, string> = {}) {
  return createInvoice(businessId, adminId, {
    customerId, invoiceDate: date, taxDate: date, dueDate: date, ...extra,
    lines: [{ description: "Work", quantity: "1", unitPrice: amount, salesAccountId: settings.sales, taxCodeId: "tax-out-of-scope" }],
  }, "post");
}

function bill(supplierId: string, date: string, amount: string, number: string) {
  return savePurchaseInvoice(businessId, adminId, {
    supplierId, supplierInvoiceNumber: number, invoiceDate: date, taxDate: date, dueDate: date,
    lines: [{ description: "Supplies", quantity: "1", unitPrice: amount, expenseAccountId: settings.expense, taxCodeId: "tax-out-of-scope" }],
  }, "post");
}

function glBalance(accountId: string, filter = "") {
  const row = sqlite.prepare(`
    SELECT COALESCE(SUM(jl.debit_minor - jl.credit_minor), 0) AS balance
    FROM journal_lines jl INNER JOIN journal_entries je ON je.id = jl.journal_entry_id
    WHERE jl.account_id = ? AND je.status = 'posted' ${filter}
  `).get(accountId) as { balance: number };
  return row.balance;
}

/** Ledger minus subledger; every scenario must leave it unchanged. */
const arGap = () => getReceivablesAging(businessId, adminId, "9999-12-30").tieOut.differenceMinor;
const apGap = () => getPayablesAging(businessId, adminId, "9999-12-30").tieOut.differenceMinor;
const customerLedger = (customerId: string) =>
  (sqlite.prepare(`
    SELECT COALESCE(SUM(jl.debit_minor - jl.credit_minor), 0) AS balance FROM journal_lines jl
    INNER JOIN journal_entries je ON je.id = jl.journal_entry_id AND je.status = 'posted'
    WHERE jl.account_id = ? AND jl.customer_id = ?
  `).get(settings.ar, customerId) as { balance: number }).balance;

test("an overpaid receipt leaves its excess as customer credit that adds up on the customer", () => {
  const gapBefore = arGap();
  const customerId = newCustomer("Overpay Trading LLC");
  const invoiceId = invoice(customerId, "2035-01-10", "6000.00");
  createReceipt(businessId, adminId, { customerId, date: "2035-01-11", bankAccountId: settings.bank, amount: "3000.00", allocations: [{ invoiceId, amount: "3000.00" }] });
  const second = createReceipt(businessId, adminId, { customerId, date: "2035-01-12", bankAccountId: settings.bank, amount: "5000.00", allocations: [{ invoiceId, amount: "3000.00" }] });

  assert.equal(getCreditState(sqlite, "customer", "payment", second.id)?.unallocatedMinor, 200_000);
  const overview = getPartyCreditOverview(businessId, adminId, "customer", customerId);
  assert.equal(overview.totalBaseMinor, 200_000);
  assert.deepEqual(overview.sources.map((source) => [source.number, source.totalMinor, source.allocatedMinor, source.unallocatedMinor]), [[second.paymentNumber, 500_000, 300_000, 200_000]]);
  // The ledger holds the same figure: the customer's AR balance is a 2,000 credit.
  assert.equal(customerLedger(customerId), -200_000);
  assert.equal(arGap(), gapBefore);
});

test("receipt credit can be refunded; the receipt cannot be voided until the refund is", () => {
  const gapBefore = arGap();
  const customerId = newCustomer("Refund Me FZE");
  const invoiceId = invoice(customerId, "2035-02-01", "1000.00");
  const receipt = createReceipt(businessId, adminId, { customerId, date: "2035-02-02", bankAccountId: settings.bank, amount: "1500.00", allocations: [{ invoiceId, amount: "1000.00" }] });
  const bankBefore = glBalance(settings.bank);

  assert.throws(
    () => createCustomerRefund(businessId, adminId, { sourceKind: "payment", sourceId: receipt.id, date: "2035-02-03", bankAccountId: settings.bank, amount: "500.01" }),
    /is unused/,
  );
  const refund = createCustomerRefund(businessId, adminId, { sourceKind: "payment", sourceId: receipt.id, date: "2035-02-03", bankAccountId: settings.bank, amount: "500.00" });
  assert.equal(glBalance(settings.bank) - bankBefore, -50_000);
  assert.equal(getCreditState(sqlite, "customer", "payment", receipt.id)?.unallocatedMinor, 0);
  assert.equal(getReceipt(businessId, adminId, receipt.id)?.receipt.unallocated_amount_minor, 0);
  assert.equal(customerLedger(customerId), 0);
  assert.equal(arGap(), gapBefore);

  // No credit left to apply, and the receipt is locked by its refund.
  const later = invoice(customerId, "2035-02-04", "100.00");
  assert.throws(() => applyPartyCredit(businessId, adminId, "customer", { sourceKind: "payment", sourceId: receipt.id, documentId: later, amount: "1.00" }), /Nothing of REC-\d+ is unused|No unallocated credit/);
  assert.throws(() => voidReceipt(businessId, adminId, receipt.id), /was paid back with PAY-\d+\. Delete the refund first/);

  voidCustomerRefund(businessId, adminId, refund.id);
  assert.equal(getCreditState(sqlite, "customer", "payment", receipt.id)?.unallocatedMinor, 50_000);
  voidReceipt(businessId, adminId, receipt.id);
  assert.equal(arGap(), gapBefore);
});

test("removing an allocation reopens the invoice and returns the money to the receipt's credit", () => {
  const gapBefore = arGap();
  const customerId = newCustomer("Two Invoices LLC");
  const first = invoice(customerId, "2035-03-01", "400.00");
  const second = invoice(customerId, "2035-03-01", "600.00");
  const receipt = createReceipt(businessId, adminId, {
    customerId, date: "2035-03-05", bankAccountId: settings.bank, amount: "1000.00",
    allocations: [{ invoiceId: first, amount: "400.00" }, { invoiceId: second, amount: "600.00" }],
  });
  assert.throws(() => voidInvoice(businessId, adminId, second), /Receipts or credit are applied to it/);

  const allocation = getCreditActivity(businessId, adminId, "customer", "payment", receipt.id).applications.find((row) => row.documentId === second)!;
  removeCreditAllocation(businessId, adminId, "customer", "payment", allocation.allocationId);

  assert.equal(getCreditState(sqlite, "customer", "payment", receipt.id)?.unallocatedMinor, 60_000);
  const activity = getCreditActivity(businessId, adminId, "customer", "payment", receipt.id);
  assert.equal(activity.applications.some((row) => row.documentId === second), false, "what was taken off leaves the list");
  assert.equal(arGap(), gapBefore);

  // The invoice can now be voided, and the receipt credit applied elsewhere.
  voidInvoice(businessId, adminId, second);
  const third = invoice(customerId, "2035-03-10", "250.00");
  applyPartyCredit(businessId, adminId, "customer", { sourceKind: "payment", sourceId: receipt.id, documentId: third, amount: "250.00" });
  assert.equal(getCreditState(sqlite, "customer", "payment", receipt.id)?.unallocatedMinor, 35_000);
  assert.equal(arGap(), gapBefore);
});

test("receipt credit from a locked period can still be applied to an invoice in an open period", () => {
  const customerId = newCustomer("Locked Advance LLC");
  const receipt = createReceipt(businessId, adminId, { customerId, date: "2035-04-01", bankAccountId: settings.bank, amount: "300.00" });
  const later = invoice(customerId, "2035-05-10", "300.00");
  const early = invoice(customerId, "2035-04-02", "100.00");
  setFinancialLockDate(businessId, adminId, "2035-04-30");
  try {
    applyPartyCredit(businessId, adminId, "customer", { sourceKind: "payment", sourceId: receipt.id, documentId: later, amount: "200.00" });
    assert.equal(getCreditState(sqlite, "customer", "payment", receipt.id)?.unallocatedMinor, 10_000);
    // Both documents in the locked period: still refused, and so is removing a locked allocation.
    assert.throws(() => applyPartyCredit(businessId, adminId, "customer", { sourceKind: "payment", sourceId: receipt.id, documentId: early, amount: "50.00" }), /closed|locked/i);
  } finally {
    setFinancialLockDate(businessId, adminId, null);
  }
  const lockedAllocation = applyPartyCredit(businessId, adminId, "customer", { sourceKind: "payment", sourceId: receipt.id, documentId: early, amount: "50.00" });
  setFinancialLockDate(businessId, adminId, "2035-04-30");
  try {
    assert.throws(() => removeCreditAllocation(businessId, adminId, "customer", "payment", lockedAllocation.allocationId), /closed|locked/i);
  } finally {
    setFinancialLockDate(businessId, adminId, null);
  }
});

test("removing a foreign allocation undoes its realized FX, and voiding the receipt afterwards stays tied out", () => {
  saveExchangeRate(businessId, adminId, { currencyCode: "USD", rateDate: "2035-06-01", rateToBase: "3.600000", source: "Manual", sourceReference: "credit invoice" });
  saveExchangeRate(businessId, adminId, { currencyCode: "USD", rateDate: "2035-06-05", rateToBase: "3.700000", source: "Manual", sourceReference: "credit receipt" });
  const gapBefore = arGap();
  const fxBefore = glBalance(settings.fx_gain);
  const customerId = newCustomer("Dollar Buyer Inc", "USD");
  const usd = { currencyCode: "USD", exchangeRateToBase: "3.600000", exchangeRateDate: "2035-06-01", exchangeRateSource: "Manual" };
  const invoiceId = invoice(customerId, "2035-06-01", "100.00", usd);
  // FX booked inside the receipt's own journal (allocated when received).
  const receipt = createReceipt(businessId, adminId, {
    currencyCode: "USD", exchangeRateToBase: "3.700000", exchangeRateDate: "2035-06-05", exchangeRateSource: "Manual",
    customerId, date: "2035-06-05", bankAccountId: settings.bank, amount: "150.00", allocations: [{ invoiceId, amount: "100.00" }],
  });
  assert.equal(glBalance(settings.fx_gain) - fxBefore, -1_000, "10.00 AED gain on settlement");
  assert.equal(arGap(), gapBefore);

  const allocation = getCreditActivity(businessId, adminId, "customer", "payment", receipt.id).applications[0];
  removeCreditAllocation(businessId, adminId, "customer", "payment", allocation.allocationId);
  assert.equal(glBalance(settings.fx_gain) - fxBefore, 0, "the gain is undone with the allocation");
  assert.equal(arGap(), gapBefore);

  // Re-apply (its own FX journal), remove again (that journal is reversed), then void.
  const reapplied = applyPartyCredit(businessId, adminId, "customer", { sourceKind: "payment", sourceId: receipt.id, documentId: invoiceId, amount: "100.00" });
  assert.equal(arGap(), gapBefore);
  removeCreditAllocation(businessId, adminId, "customer", "payment", reapplied.allocationId);
  assert.equal(arGap(), gapBefore);
  voidReceipt(businessId, adminId, receipt.id);
  assert.equal(arGap(), gapBefore);
  assert.equal(glBalance(settings.fx_gain) - fxBefore, 0);
  assert.equal(customerLedger(customerId), 36_000, "only the invoice is left");
});

test("credit-note credit applied to another invoice can be removed; its own invoice cannot", () => {
  const gapBefore = arGap();
  const customerId = newCustomer("Credit Note Co");
  const paid = invoice(customerId, "2035-07-01", "500.00");
  createReceipt(businessId, adminId, { customerId, date: "2035-07-02", bankAccountId: settings.bank, amount: "500.00", allocations: [{ invoiceId: paid, amount: "500.00" }] });
  const note = saveCreditNote(businessId, adminId, {
    customerId, einvoiceReasonCode: "DL8.61.1.D", sourceInvoiceId: paid, date: "2035-07-03", reason: "Discount",
    lines: [{ description: "Discount", quantity: "1", unitPrice: "200.00", salesAccountId: settings.sales, taxCodeId: "tax-out-of-scope" }],
  } as never, "post") as unknown as { id: string } | string;
  const noteId = typeof note === "string" ? note : note.id;
  const other = invoice(customerId, "2035-07-04", "300.00");
  applyPartyCredit(businessId, adminId, "customer", { sourceKind: "note", sourceId: noteId, documentId: other, amount: "200.00" });
  assert.equal(arGap(), gapBefore);

  const applications = getCreditActivity(businessId, adminId, "customer", "note", noteId).applications;
  const source = applications.find((row) => row.isSource);
  if (source) {
    assert.throws(() => removeCreditAllocation(businessId, adminId, "customer", "note", source.allocationId), /Edit or cancel the note/);
  }
  const applied = applications.find((row) => row.documentId === other)!;
  removeCreditAllocation(businessId, adminId, "customer", "note", applied.allocationId);
  assert.equal(getCreditState(sqlite, "customer", "note", noteId)?.unallocatedMinor, 20_000);
  assert.equal(arGap(), gapBefore);
});

test("supplier payment credit: refund, removal and void keep AP tied out", () => {
  const gapBefore = apGap();
  const supplierId = newSupplier("Overpaid Supplies LLC");
  const billId = bill(supplierId, "2035-08-01", "700.00", "CREDIT-BILL-1");
  const payment = createSupplierPayment(businessId, adminId, { supplierId, date: "2035-08-02", bankAccountId: settings.bank, amount: "1000.00", allocations: [{ invoiceId: billId, amount: "700.00" }] } as never);
  assert.equal(getCreditState(sqlite, "supplier", "payment", payment.id)?.unallocatedMinor, 30_000);
  const refund = createSupplierRefund(businessId, adminId, { sourceKind: "payment", sourceId: payment.id, date: "2035-08-03", bankAccountId: settings.bank, amount: "100.00" });
  assert.equal(getCreditState(sqlite, "supplier", "payment", payment.id)?.unallocatedMinor, 20_000);
  assert.equal(apGap(), gapBefore);

  const allocation = getCreditActivity(businessId, adminId, "supplier", "payment", payment.id).applications[0];
  removeCreditAllocation(businessId, adminId, "supplier", "payment", allocation.allocationId);
  assert.equal(getCreditState(sqlite, "supplier", "payment", payment.id)?.unallocatedMinor, 90_000);
  assert.equal(apGap(), gapBefore);

  assert.throws(() => voidSupplierPayment(businessId, adminId, payment.id), /Delete the refund first/);
  voidSupplierRefund(businessId, adminId, refund.id);
  voidSupplierPayment(businessId, adminId, payment.id);
  assert.equal(apGap(), gapBefore);
});

test("the balance sheet shows customer credit balances as a liability and supplier advances as an asset", () => {
  const customerId = newCustomer("Balance Sheet Credit LLC");
  createReceipt(businessId, adminId, { customerId, date: "2035-09-01", bankAccountId: settings.bank, amount: "750.00" });
  const supplierId = newSupplier("Balance Sheet Advance LLC");
  createSupplierPayment(businessId, adminId, { supplierId, date: "2035-09-01", bankAccountId: settings.bank, amount: "250.00" } as never);

  const before = getComparativeBalanceSheet(businessId, adminId, [{ label: "Before", throughDate: "2035-08-31" }, { label: "After", throughDate: "2035-09-01" }]);
  const line = (id: string) => before.accounts.find((row) => row.id === id);
  const customerCredits = line("reclass:customer-credits")!;
  const supplierAdvances = line("reclass:supplier-advances")!;
  assert.equal(customerCredits.type, "liability");
  assert.equal(supplierAdvances.type, "asset");
  assert.equal(customerCredits.amountsMinor[1] - customerCredits.amountsMinor[0], 75_000);
  assert.equal(supplierAdvances.amountsMinor[1] - supplierAdvances.amountsMinor[0], 25_000);

  // Accounts Receivable is shown gross: ledger balance plus the customer credits.
  const ar = line(settings.ar)!;
  const arLedger = glBalance(settings.ar, "AND je.date <= '2035-09-01'");
  assert.equal(ar.amountsMinor[1], arLedger + customerCredits.amountsMinor[1]);
  const total = (type: string) => before.accounts.filter((row) => row.type === type).reduce((sum, row) => sum + row.amountsMinor[1], 0);
  assert.equal(total("asset"), total("liability") + total("equity") + before.retainedEarningsMinor[1], "still balances");
});

test("a refund journal opens the refund; credit-application and removal journals open their source document", () => {
  const customerId = newCustomer("Journal Links LLC");
  const receipt = createReceipt(businessId, adminId, { customerId, date: "2035-10-01", bankAccountId: settings.bank, amount: "500.00" });
  const refund = createCustomerRefund(businessId, adminId, { sourceKind: "payment", sourceId: receipt.id, date: "2035-10-02", bankAccountId: settings.bank, amount: "100.00" });
  for (const type of ["customer_refund", "customer_refund_void"]) assert.equal(journalSourceHref(businessId, type, refund.id), `/b/${businessId}/sales/refunds/${refund.id}`);

  const invoiceId = invoice(customerId, "2035-10-03", "100.00");
  const applied = applyPartyCredit(businessId, adminId, "customer", { sourceKind: "payment", sourceId: receipt.id, documentId: invoiceId, amount: "100.00" });
  assert.equal(resolveCreditJournalSource(businessId, adminId, "receipt_credit_allocation", applied.allocationId)?.path, `sales/receipts/${receipt.id}`);
  removeCreditAllocation(businessId, adminId, "customer", "payment", applied.allocationId);
  // Still found through the removal log once the allocation row is gone.
  assert.equal(resolveCreditJournalSource(businessId, adminId, "receipt_credit_allocation_void", applied.allocationId)?.path, `sales/receipts/${receipt.id}`);
  assert.equal(resolveCreditJournalSource(businessId, adminId, "receipt_credit_allocation", "missing"), null);
  assert.equal(resolveCreditJournalSource(businessId, adminId, "sales_invoice", invoiceId), null);
});

function usdRates(...pairs: Array<[string, string]>) {
  for (const [rateDate, rateToBase] of pairs) saveExchangeRate(businessId, adminId, { currencyCode: "USD", rateDate, rateToBase, source: "Manual", sourceReference: "supplier fx" });
}
const usd = (date: string, rate: string) => ({ currencyCode: "USD", exchangeRateToBase: rate, exchangeRateDate: date, exchangeRateSource: "Manual" as const });
function usdBill(supplierId: string, date: string, rate: string, amount: string, number: string) {
  return savePurchaseInvoice(businessId, adminId, {
    ...usd(date, rate), supplierId, supplierInvoiceNumber: number, invoiceDate: date, taxDate: date, dueDate: date,
    lines: [{ description: "Supplies", quantity: "1", unitPrice: amount, expenseAccountId: settings.expense, taxCodeId: "tax-out-of-scope" }],
  }, "post");
}

test("supplier credit applied at another rate books realized FX the right way round", () => {
  usdRates(["2035-11-01", "3.700000"], ["2035-11-05", "3.800000"], ["2035-11-06", "3.800000"], ["2035-11-07", "3.600000"]);
  const gapBefore = apGap();
  const fxGainBefore = glBalance(settings.fx_gain);
  const supplierId = newSupplier("Dollar Vendor FZE");
  // Advance of USD 100 at 3.70; the bill is booked at 3.80: we settle 380 of liability with 370 paid → 10.00 gain.
  const payment = createSupplierPayment(businessId, adminId, { ...usd("2035-11-01", "3.700000"), supplierId, date: "2035-11-01", bankAccountId: settings.bank, amount: "100.00" } as never);
  const billId = usdBill(supplierId, "2035-11-05", "3.800000", "100.00", "FX-BILL-1");
  const applied = applyPartyCredit(businessId, adminId, "supplier", { sourceKind: "payment", sourceId: payment.id, documentId: billId, amount: "100.00" });
  assert.equal(apGap(), gapBefore, "AP stays tied to the subledger");
  assert.equal(glBalance(settings.fx_gain) - fxGainBefore, -1_000, "a 10.00 gain is credited");
  removeCreditAllocation(businessId, adminId, "supplier", "payment", applied.allocationId);
  assert.equal(apGap(), gapBefore);
  assert.equal(glBalance(settings.fx_gain) - fxGainBefore, 0);

  // Allocated when paid (FX inside the payment journal), then removed, re-applied and voided.
  const second = usdBill(supplierId, "2035-11-06", "3.800000", "50.00", "FX-BILL-2");
  const inline = createSupplierPayment(businessId, adminId, { ...usd("2035-11-07", "3.600000"), supplierId, date: "2035-11-07", bankAccountId: settings.bank, amount: "80.00", allocations: [{ invoiceId: second, amount: "50.00" }] } as never);
  assert.equal(apGap(), gapBefore);
  const inlineAllocation = getCreditActivity(businessId, adminId, "supplier", "payment", inline.id).applications[0];
  removeCreditAllocation(businessId, adminId, "supplier", "payment", inlineAllocation.allocationId);
  assert.equal(apGap(), gapBefore);
  applyPartyCredit(businessId, adminId, "supplier", { sourceKind: "payment", sourceId: inline.id, documentId: second, amount: "50.00" });
  assert.equal(apGap(), gapBefore);
  voidSupplierPayment(businessId, adminId, inline.id);
  assert.equal(apGap(), gapBefore);
});

test("debit-note credit applied to another bill at another rate keeps AP tied out", () => {
  usdRates(["2035-11-10", "3.700000"], ["2035-11-11", "3.700000"], ["2035-11-12", "3.800000"]);
  const gapBefore = apGap();
  const supplierId = newSupplier("Dollar Debit Note LLC");
  const paidBill = usdBill(supplierId, "2035-11-10", "3.700000", "100.00", "FX-DN-SRC");
  createSupplierPayment(businessId, adminId, { ...usd("2035-11-10", "3.700000"), supplierId, date: "2035-11-10", bankAccountId: settings.bank, amount: "100.00", allocations: [{ invoiceId: paidBill, amount: "100.00" }] } as never);
  const noteId = saveDebitNote(businessId, adminId, {
    supplierId, purchaseInvoiceId: paidBill, date: "2035-11-11", taxDate: "2035-11-11", currencyCode: "USD",
    lines: [{ description: "Return", quantity: "1", unitPrice: "30.00", expenseAccountId: settings.expense, taxCodeId: "tax-out-of-scope" }],
  } as never, "post") as unknown as string;
  const otherBill = usdBill(supplierId, "2035-11-12", "3.800000", "60.00", "FX-DN-OTHER");
  const applied = applyPartyCredit(businessId, adminId, "supplier", { sourceKind: "note", sourceId: noteId, documentId: otherBill, amount: "30.00" }) as { allocationId: string };
  assert.equal(apGap(), gapBefore);
  removeCreditAllocation(businessId, adminId, "supplier", "note", applied.allocationId);
  assert.equal(apGap(), gapBefore);
});

test("more of a receipt goes on an invoice it already paid in part: one row, one exchange entry, and Remove takes all of it off", () => {
  const customerId = newCustomer("Partial Twice LLC");
  const invoiceId = invoice(customerId, "2035-12-01", "1000.00");
  const receipt = createReceipt(businessId, adminId, { customerId, date: "2035-12-02", bankAccountId: settings.bank, amount: "1500.00", allocations: [{ invoiceId, amount: "400.00" }] });
  assert.deepEqual(getUnusedMoneyOptions(businessId, adminId, "customer", { partyId: customerId, currencyCode: "AED" }).documents.map((row) => row.id), [invoiceId], "offered for the rest of it");
  const gapBefore = arGap();
  applyPartyCredit(businessId, adminId, "customer", { sourceKind: "payment", sourceId: receipt.id, documentId: invoiceId, amount: "100.00" });
  assert.throws(() => applyPartyCredit(businessId, adminId, "customer", { sourceKind: "payment", sourceId: receipt.id, documentId: invoiceId, amount: "500.01" }), /Only AED 500\.00 is still due on INV-\d+/);
  applyPartyCredit(businessId, adminId, "customer", { sourceKind: "payment", sourceId: receipt.id, documentId: invoiceId, amount: "500.00" });
  const used = getCreditActivity(businessId, adminId, "customer", "payment", receipt.id).applications;
  assert.deepEqual(used.map((row) => row.amountMinor), [100_000]);
  assert.equal(getCreditState(sqlite, "customer", "payment", receipt.id)!.unallocatedMinor, 50_000);
  removeCreditAllocation(businessId, adminId, "customer", "payment", used[0].allocationId);
  assert.equal(getCreditState(sqlite, "customer", "payment", receipt.id)!.unallocatedMinor, 150_000);
  assert.equal(arGap(), gapBefore);
});

test("credit is refunded through a bank account in its own currency, and not through another foreign one", () => {
  saveExchangeRate(businessId, adminId, { currencyCode: "USD", rateDate: "2035-12-10", rateToBase: "3.672500", source: "Manual", sourceReference: "usd bank refund" });
  saveExchangeRate(businessId, adminId, { currencyCode: "EUR", rateDate: "2035-12-10", rateToBase: "4.000000", source: "Manual", sourceReference: "eur bank refund" });
  const bank = (name: string, currencyCode: string) => {
    // A foreign-currency account gets its own new ledger (bank ledgers are not made in the chart).
    const id = saveBankAccount(businessId, adminId, { name, accountCode: name.slice(0, 6), bankName: "Test Bank", accountNumberMasked: "", currencyCode, ledgerAccountId: "", isCashAccount: false, isActive: true });
    return (sqlite.prepare("SELECT ledger_account_id AS id FROM bank_accounts WHERE id = ?").get(id) as { id: string }).id;
  };
  const usdBank = bank("Refund USD", "USD");
  const eurBank = bank("Refund EUR", "EUR");
  const gapBefore = arGap();
  const customerId = newCustomer("Dollar Refund Inc", "USD");
  const receipt = createReceipt(businessId, adminId, { ...usd("2035-12-10", "3.672500"), customerId, date: "2035-12-10", bankAccountId: usdBank, amount: "200.00" });
  const { bankAccounts } = getUnusedMoneyOptions(businessId, adminId, "customer", { partyId: customerId, currencyCode: "USD" });
  assert.ok(bankAccounts.some((row) => row.id === usdBank));
  assert.ok(!bankAccounts.some((row) => row.id === eurBank), "a EUR account is not offered for a USD refund");
  assert.throws(
    () => createCustomerRefund(businessId, adminId, { sourceKind: "payment", sourceId: receipt.id, date: "2035-12-11", bankAccountId: eurBank, amount: "10.00", ...usd("2035-12-10", "3.672500") }),
    /EUR bank account can only refund in EUR/,
  );
  createCustomerRefund(businessId, adminId, { sourceKind: "payment", sourceId: receipt.id, date: "2035-12-11", bankAccountId: usdBank, amount: "50.00", ...usd("2035-12-10", "3.672500") });
  const usdBalance = sqlite.prepare("SELECT COALESCE(SUM(currency_amount_minor), 0) AS usd FROM journal_lines WHERE account_id = ?").get(usdBank) as { usd: number };
  assert.equal(usdBalance.usd, 15_000, "USD 200 in, USD 50 out");
  assert.equal(arGap(), gapBefore);
});

test("foreign credit used up after a refund or removed allocations leaves no fils behind", () => {
  usdRates(["2036-02-26", "3.672500"], ["2036-02-28", "3.651300"], ["2036-03-06", "3.701900"]);
  const gapBefore = arGap();
  const customerId = newCustomer("Fils Rounding Inc", "USD");
  const receipt = createReceipt(businessId, adminId, { ...usd("2036-02-26", "3.672500"), customerId, date: "2036-02-26", bankAccountId: settings.bank, amount: "571.92" });
  createCustomerRefund(businessId, adminId, { sourceKind: "payment", sourceId: receipt.id, date: "2036-02-28", bankAccountId: settings.bank, amount: "136.94", ...usd("2036-02-28", "3.651300") });
  const invoiceId = invoice(customerId, "2036-03-06", "680.07", usd("2036-03-06", "3.701900"));
  applyPartyCredit(businessId, adminId, "customer", { sourceKind: "payment", sourceId: receipt.id, documentId: invoiceId, amount: "434.98" });
  const state = getCreditState(sqlite, "customer", "payment", receipt.id)!;
  assert.equal(state.unallocatedMinor, 0);
  assert.equal(state.unallocatedBaseMinor, 0);
  const raw = sqlite.prepare(`
    SELECT r.base_amount_minor - (SELECT SUM(settlement_base_amount) FROM receipt_allocations WHERE receipt_id = r.id)
      - (SELECT SUM(released_carrying_amount_minor) FROM ${REFUND_LINES.customer} WHERE receipt_id = r.id AND document_status = 'posted') AS left_base
    FROM receipts r WHERE r.id = ?`).get(receipt.id) as { left_base: number };
  assert.equal(raw.left_base, 0, "the credit's base value is used exactly");
  assert.equal(arGap(), gapBefore);

  // Tiny allocations whose base values were rounded one by one.
  const customer2 = newCustomer("Fils Removal Inc", "USD");
  const a = invoice(customer2, "2036-02-26", "0.01", usd("2036-02-26", "3.672500"));
  const b = invoice(customer2, "2036-02-26", "0.01", usd("2036-02-26", "3.672500"));
  const tiny = createReceipt(businessId, adminId, { ...usd("2036-02-26", "3.672500"), customerId: customer2, date: "2036-02-26", bankAccountId: settings.bank, amount: "0.02", allocations: [{ invoiceId: a, amount: "0.01" }, { invoiceId: b, amount: "0.01" }] });
  for (const row of getCreditActivity(businessId, adminId, "customer", "payment", tiny.id).applications) {
    removeCreditAllocation(businessId, adminId, "customer", "payment", row.allocationId);
  }
  const c = invoice(customer2, "2036-03-06", "0.02", usd("2036-03-06", "3.701900"));
  applyPartyCredit(businessId, adminId, "customer", { sourceKind: "payment", sourceId: tiny.id, documentId: c, amount: "0.02" });
  const left = sqlite.prepare(`SELECT r.base_amount_minor - (SELECT SUM(settlement_base_amount) FROM receipt_allocations WHERE receipt_id = r.id) AS left_base FROM receipts r WHERE r.id = ?`).get(tiny.id) as { left_base: number };
  assert.equal(left.left_base, 0);
  assert.equal(arGap(), gapBefore);
});

test("a foreign debit note reverses at its bill's rate and releases exactly what the bill carries", () => {
  usdRates(["2036-04-01", "3.700000"], ["2036-04-10", "3.900000"], ["2036-04-15", "3.600000"]);
  const gapBefore = apGap();
  const supplierId = newSupplier("Debit Note Rate LLC");
  const billId = usdBill(supplierId, "2036-04-01", "3.700000", "176.00", "DN-RATE-1");
  // The client sends the note date's rate (3.90); the note still uses the bill's 3.70.
  const noteId = saveDebitNote(businessId, adminId, {
    supplierId, purchaseInvoiceId: billId, date: "2036-04-10", taxDate: "2036-04-10", ...usd("2036-04-10", "3.900000"),
    lines: [{ description: "Return", quantity: "1", unitPrice: "176.00", expenseAccountId: settings.expense, taxCodeId: "tax-out-of-scope" }],
  } as never, "post") as unknown as string;
  const note = sqlite.prepare("SELECT exchange_rate_to_base, base_total_minor FROM debit_notes WHERE id = ?").get(noteId) as { exchange_rate_to_base: string; base_total_minor: number };
  assert.equal(Number(note.exchange_rate_to_base), 3.7);
  assert.equal(note.base_total_minor, 65_120);
  const bill = sqlite.prepare("SELECT base_total_minor FROM purchase_invoices WHERE id = ?").get(billId) as { base_total_minor: number };
  const open = sqlite.prepare("SELECT SUM(base_carrying_amount_released) AS released FROM debit_note_allocations WHERE purchase_invoice_id = ?").get(billId) as { released: number };
  assert.equal(open.released, bill.base_total_minor, "the settled bill carries nothing");
  assert.equal(apGap(), gapBefore);

  // Partly paid at another rate first, then debited: AP releases the remaining carrying, the rest is FX.
  const second = usdBill(supplierId, "2036-04-01", "3.700000", "100.00", "DN-RATE-2");
  createSupplierPayment(businessId, adminId, { ...usd("2036-04-15", "3.600000"), supplierId, date: "2036-04-15", bankAccountId: settings.bank, amount: "33.33", allocations: [{ invoiceId: second, amount: "33.33" }] } as never);
  saveDebitNote(businessId, adminId, {
    supplierId, purchaseInvoiceId: second, date: "2036-04-15", taxDate: "2036-04-15", currencyCode: "USD",
    lines: [{ description: "Return", quantity: "1", unitPrice: "66.67", expenseAccountId: settings.expense, taxCodeId: "tax-out-of-scope" }],
  } as never, "post");
  const left = sqlite.prepare(`
    SELECT pi.base_total_minor
      - (SELECT SUM(base_carrying_amount_released) FROM supplier_payment_allocations WHERE purchase_invoice_id = pi.id)
      - (SELECT SUM(base_carrying_amount_released) FROM debit_note_allocations WHERE purchase_invoice_id = pi.id) AS carrying
    FROM purchase_invoices pi WHERE pi.id = ?`).get(second) as { carrying: number };
  assert.equal(left.carrying, 0);
  assert.equal(apGap(), gapBefore);

  // Three 0.01 notes on a 0.03 bill leave nothing behind.
  const tiny = usdBill(supplierId, "2036-04-01", "3.700000", "0.03", "DN-RATE-3");
  for (let i = 0; i < 3; i++) {
    saveDebitNote(businessId, adminId, {
      supplierId, purchaseInvoiceId: tiny, date: "2036-04-10", taxDate: "2036-04-10", currencyCode: "USD",
      lines: [{ description: "Return", quantity: "1", unitPrice: "0.01", expenseAccountId: settings.expense, taxCodeId: "tax-out-of-scope" }],
    } as never, "post");
  }
  assert.equal(apGap(), gapBefore);

  // A note larger than what is open keeps the rest as supplier credit, which can be refunded.
  const paid = usdBill(supplierId, "2036-04-01", "3.700000", "50.00", "DN-RATE-4");
  createSupplierPayment(businessId, adminId, { ...usd("2036-04-01", "3.700000"), supplierId, date: "2036-04-01", bankAccountId: settings.bank, amount: "50.00", allocations: [{ invoiceId: paid, amount: "50.00" }] } as never);
  const excessNote = saveDebitNote(businessId, adminId, {
    supplierId, purchaseInvoiceId: paid, date: "2036-04-10", taxDate: "2036-04-10", currencyCode: "USD",
    lines: [{ description: "Return", quantity: "1", unitPrice: "20.00", expenseAccountId: settings.expense, taxCodeId: "tax-out-of-scope" }],
  } as never, "post") as unknown as string;
  assert.equal(getCreditState(sqlite, "supplier", "note", excessNote)?.unallocatedMinor, 2_000);
  createSupplierRefund(businessId, adminId, { sourceKind: "note", sourceId: excessNote, date: "2036-04-15", bankAccountId: settings.bank, amount: "20.00", ...usd("2036-04-15", "3.600000") });
  assert.equal(getCreditState(sqlite, "supplier", "note", excessNote)?.unallocatedBaseMinor, 0);
  assert.equal(apGap(), gapBefore);
});

test("a receipt dated before the invoice it pays ties out on every date in between", () => {
  usdRates(["2036-05-01", "3.600000"], ["2036-05-20", "3.700000"]);
  const gapAt = (date: string) => getReceivablesAging(businessId, adminId, date).tieOut.differenceMinor;
  const dates = ["2036-05-10", "2036-05-19", "2036-05-20", "2036-06-30"];
  const before = dates.map(gapAt);
  const gapBefore = arGap();
  const customerId = newCustomer("Paid Early Inc", "USD");
  const invoiceId = invoice(customerId, "2036-05-20", "100.00", usd("2036-05-20", "3.700000"));
  const fxBefore = glBalance(settings.fx_gain, "AND je.date <= '2036-05-19'");
  const receipt = createReceipt(businessId, adminId, {
    ...usd("2036-05-01", "3.600000"), customerId, date: "2036-05-01", bankAccountId: settings.bank, amount: "100.00",
    allocations: [{ invoiceId, amount: "100.00" }],
  });
  assert.deepEqual(dates.map(gapAt), before, "tied out before, on and after the invoice date");
  assert.equal(glBalance(settings.fx_gain, "AND je.date <= '2036-05-19'"), fxBefore, "no FX before the invoice exists");
  const fxJournal = sqlite.prepare("SELECT date FROM journal_entries WHERE source_type = 'receipt_credit_allocation' AND source_id IN (SELECT id FROM receipt_allocations WHERE receipt_id = ?)").get(receipt.id) as { date: string };
  assert.equal(fxJournal.date, "2036-05-20", "the 10.00 FX difference is booked on the invoice date");

  const allocation = getCreditActivity(businessId, adminId, "customer", "payment", receipt.id).applications[0];
  removeCreditAllocation(businessId, adminId, "customer", "payment", allocation.allocationId);
  assert.deepEqual(dates.map(gapAt), before);
  applyPartyCredit(businessId, adminId, "customer", { sourceKind: "payment", sourceId: receipt.id, documentId: invoiceId, amount: "100.00" });
  voidReceipt(businessId, adminId, receipt.id);
  assert.deepEqual(dates.map(gapAt), before);
  assert.equal(arGap(), gapBefore);
});

test("a draft receipt posted later also books early allocations on the invoice date", () => {
  usdRates(["2036-06-01", "3.600000"], ["2036-06-15", "3.750000"]);
  const gapAt = (date: string) => getReceivablesAging(businessId, adminId, date).tieOut.differenceMinor;
  const dates = ["2036-06-10", "2036-06-15", "2036-07-31"];
  const before = dates.map(gapAt);
  const customerId = newCustomer("Posted Later Inc", "USD");
  const invoiceId = invoice(customerId, "2036-06-15", "80.00", usd("2036-06-15", "3.750000"));
  const draft = createSettlement(sqlite, receiptConfig, {
    ...usd("2036-06-01", "3.600000"), customerId, date: "2036-06-01", bankAccountId: settings.bank, amount: "120.00",
    allocations: [{ invoiceId, amount: "80.00" }],
  }, adminId);
  asOldDraft(sqlite, "receipts", draft.id);
  postDraftSettlement(sqlite, receiptConfig, draft.id);
  assert.deepEqual(dates.map(gapAt), before);
  assert.equal(getCreditState(sqlite, "customer", "payment", draft.id)?.unallocatedMinor, 4_000);
});

test("the amounts of the credit and debit note pickers equal the single ones, also while a note is edited", () => {
  const ids = (table: string, where = "1 = 1") => (sqlite.prepare(`SELECT id FROM ${table} WHERE ${where}`).all() as { id: string }[]).map((row) => row.id);
  const creditNotes = ids("sales_credit_notes", "document_status = 'posted'");
  assert.ok(creditNotes.length, "the demo business has a posted credit note");
  for (const noteId of [undefined, ...creditNotes]) {
    const amounts = listCreditableInvoiceAmounts(businessId, adminId, noteId);
    for (const id of ids("sales_invoices")) assert.equal(amounts.get(id) ?? 0, getCreditableInvoiceAmount(businessId, adminId, id, noteId), `invoice ${id}`);
  }
  for (const noteId of [undefined, ...ids("debit_notes")]) {
    const amounts = listDebitableBillAmounts(businessId, adminId, noteId);
    for (const id of ids("purchase_invoices")) assert.equal(amounts.get(id) ?? 0, getDebitableBillAmount(businessId, adminId, id, noteId), `bill ${id}`);
  }
});
