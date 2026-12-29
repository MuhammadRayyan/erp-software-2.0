import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, test } from "node:test";

Object.assign(process.env, {
  ERP_DATA_DIR: mkdtempSync(path.join(tmpdir(), "modern-erp-uae-p2-")),
  BETTER_AUTH_SECRET: "uae-p2-test-secret",
  NODE_ENV: "test",
});

const { seedDemoData } = await import("../../src/core/db/seed");
const { closeAllBusinessConnections, getBusinessDb } = await import("../../src/core/db/business");
const { reconcileBusinessDatabase } = await import("../../src/core/db/reconciliation");
const { createPdc, depositPdc, clearPdc, bouncePdc, cancelPdc, getPdc, getPdcMaturitySummary, reopenPdc, updatePdc, deletePdc } = await import("../../src/modules/banking/pdc-service");
const { getBusinessTodayIso } = await import("../../src/core/format");
const { addDaysIso } = await import("../../src/core/dates");
const { postTransaction } = await import("../../src/modules/accounting/services/posting-service");
const { voidReceipt } = await import("../../src/modules/receipts/receipt-service");
const { voidSupplierPayment } = await import("../../src/modules/supplier-payments/supplier-payment-service");
const { getBankTransactionHistory } = await import("../../src/modules/banking/banking-report-service");
const { chequeStatus, pdcInputSchema } = await import("../../src/modules/banking/pdc-input");
const { validateUaeTrn, generateUaeTrnWithChecksum, passesUaeTrnLuhn } = await import("../../src/modules/tax/trn-validation");
const { taxSettingsInputSchema } = await import("../../src/modules/tax/tax-settings-input");
const { generateFtaAuditFile } = await import("../../src/modules/tax/faf-service");

const seeded = await seedDemoData();
const businessId = seeded.business.id;
const adminId = seeded.admin.id;
const { sqlite } = getBusinessDb(businessId, adminId);

test("UAE 15-digit TRN Luhn checksum verification & tax settings validation", () => {
  const validTrn = generateUaeTrnWithChecksum("10023456789012");
  assert.equal(validTrn.length, 15);
  assert.equal(passesUaeTrnLuhn(validTrn), true);

  const verified = validateUaeTrn(validTrn);
  assert.equal(verified.status, "verified");
  assert.equal(verified.validFormat, true);
  assert.equal(verified.validChecksum, true);

  // Format valid but non-Luhn check digit
  const badCheckDigit = `${validTrn.slice(0, 14)}${(Number(validTrn[14]) + 1) % 10}`;
  const formatOnly = validateUaeTrn(badCheckDigit);
  assert.equal(formatOnly.status, "format_only");
  assert.equal(formatOnly.validFormat, true);
  assert.equal(formatOnly.validChecksum, false);

  const invalid = validateUaeTrn("12345");
  assert.equal(invalid.status, "invalid");

  assert.equal(
    taxSettingsInputSchema.safeParse({
      vatRegistered: true,
      trn: badCheckDigit,
      enforceTrnChecksum: true,
      vatRegistrationEffectiveDate: "2026-01-01",
      defaultSupplyEmirate: "dubai",
    }).success,
    false,
  );
  assert.equal(
    taxSettingsInputSchema.safeParse({
      vatRegistered: true,
      trn: validTrn,
      enforceTrnChecksum: true,
      vatRegistrationEffectiveDate: "2026-01-01",
      defaultSupplyEmirate: "dubai",
    }).success,
    true,
  );
});

test("Cheque lifecycle: deposit before clear/bounce, clearing date rules, receipt link, edit and delete", () => {
  const bankAccount = sqlite.prepare("SELECT id, ledger_account_id, currency_code FROM bank_accounts WHERE is_active = 1 AND currency_code = 'AED' LIMIT 1").get() as { id: string; ledger_account_id: string; currency_code: string };
  const customer = sqlite.prepare("SELECT id FROM customers WHERE is_active = 1 LIMIT 1").get() as { id: string };
  const supplier = sqlite.prepare("SELECT id FROM suppliers WHERE is_active = 1 LIMIT 1").get() as { id: string };
  const today = getBusinessTodayIso();
  const past = addDaysIso(today, -10);
  const future = addDaysIso(today, 10);
  const bankBalance = () => (sqlite.prepare(`
    SELECT COALESCE(SUM(jl.debit_minor - jl.credit_minor), 0) AS n FROM journal_lines jl
    INNER JOIN journal_entries je ON je.id = jl.journal_entry_id
    WHERE jl.account_id = ? AND je.status = 'posted'
  `).get(bankAccount.ledger_account_id) as { n: number }).n;

  // 1. Post-dated receivable: nothing posts until it clears; clear needs a deposit first.
  const recId = createPdc(businessId, adminId, {
    direction: "receivable", chequeNumber: "CHQ-REC-101",
    issueDate: past, maturityDate: addDaysIso(today, -3), customerId: customer.id, bankAccountId: bankAccount.id, amount: "2500.00",
  });
  assert.equal(sqlite.prepare("SELECT cheque_type FROM post_dated_cheques WHERE id = ?").pluck().get(recId), "post_dated", "the two dates say it");
  const before = bankBalance();
  assert.throws(() => clearPdc(businessId, adminId, recId), /Deposit the cheque first/);
  assert.throws(() => bouncePdc(businessId, adminId, recId, "No funds"), /Only a deposited cheque can bounce/);
  assert.throws(() => depositPdc(businessId, adminId, recId, future), /can’t be in the future/);
  depositPdc(businessId, adminId, recId, addDaysIso(today, -2));
  assert.equal(bankBalance(), before, "depositing does not touch the ledger");
  assert.throws(() => clearPdc(businessId, adminId, recId, addDaysIso(today, -4)), /The bank pays it on that day or later/);
  assert.throws(() => clearPdc(businessId, adminId, recId, addDaysIso(today, -3)), /The cheque was deposited on/);
  assert.throws(() => clearPdc(businessId, adminId, recId, future), /can’t be in the future/);
  clearPdc(businessId, adminId, recId, addDaysIso(today, -1));
  const cleared = getPdc(businessId, adminId, recId)!;
  assert.equal(cleared.status, "cleared");
  assert.equal(cleared.clearedAt, addDaysIso(today, -1));
  assert.ok(cleared.settlementId, "the cheque links to its receipt");
  const receipt = sqlite.prepare("SELECT date, amount_minor, customer_id FROM receipts WHERE id = ?").get(cleared.settlementId) as { date: string; amount_minor: number; customer_id: string };
  assert.deepEqual(receipt, { date: addDaysIso(today, -1), amount_minor: 250000, customer_id: customer.id }, "receipt is dated on the actual clearing date");
  assert.equal(cleared.settlementNumber, (sqlite.prepare("SELECT receipt_number FROM receipts WHERE id = ?").get(cleared.settlementId) as { receipt_number: string }).receipt_number);
  assert.equal(bankBalance() - before, 250000);
  const customerName = (sqlite.prepare("SELECT name FROM customers WHERE id = ?").get(customer.id) as { name: string }).name;
  assert.deepEqual(sqlite.prepare("SELECT reference, description FROM receipts WHERE id = ?").get(cleared.settlementId),
    { reference: `${cleared.pdcNumber} / Cheque CHQ-REC-101`, description: `Cheque CHQ-REC-101 from ${customerName}` });
  assert.equal(getBankTransactionHistory(businessId, adminId, bankAccount.id).find((row) => row.source_id === cleared.settlementId)?.description, `Cheque CHQ-REC-101 from ${customerName}`);

  // Voiding the receipt undoes the clearing: the cheque is deposited again and can be re-cleared.
  voidReceipt(businessId, adminId, cleared.settlementId!);
  const reopened = getPdc(businessId, adminId, recId)!;
  assert.equal(reopened.status, "deposited");
  assert.equal(reopened.settlementId, null);
  assert.equal(bankBalance(), before);
  clearPdc(businessId, adminId, recId, addDaysIso(today, -1));
  assert.equal(getPdc(businessId, adminId, recId)?.status, "cleared");
  assert.equal(bankBalance() - before, 250000);
  assert.throws(() => clearPdc(businessId, adminId, recId), /This cheque is cleared already/);

  // 2. Deposited -> bounced: no ledger effect.
  const bounceId = createPdc(businessId, adminId, {
    direction: "receivable", chequeNumber: "CHQ-REC-102", issueDate: today, maturityDate: today,
    customerId: customer.id, bankAccountId: bankAccount.id, amount: "1200.00",
  });
  depositPdc(businessId, adminId, bounceId, today);
  const beforeBounce = bankBalance();
  bouncePdc(businessId, adminId, bounceId, "Insufficient funds", today);
  assert.equal(getPdc(businessId, adminId, bounceId)?.status, "bounced");
  assert.equal(bankBalance(), beforeBounce);

  // Deposited again: not before it bounced; the reason of the first time stays in its history.
  assert.throws(() => depositPdc(businessId, adminId, bounceId, addDaysIso(today, -1)), /received on/);
  depositPdc(businessId, adminId, bounceId, today);
  assert.deepEqual([getPdc(businessId, adminId, bounceId)?.status, getPdc(businessId, adminId, bounceId)?.bounceReason], ["deposited", "Insufficient funds"]);
  assert.equal(bankBalance(), beforeBounce);
  bouncePdc(businessId, adminId, bounceId, "Account closed", today);
  assert.equal(getPdc(businessId, adminId, bounceId)?.bounceReason, "Account closed");

  // 3. Current cheque: dated before it was handed over is fine.
  const currentId = createPdc(businessId, adminId, {
    direction: "receivable", chequeNumber: "CHQ-CUR-1", issueDate: today, maturityDate: addDaysIso(today, -1),
    customerId: customer.id, bankAccountId: bankAccount.id, amount: "300.00",
  });
  assert.equal(sqlite.prepare("SELECT cheque_type FROM post_dated_cheques WHERE id = ?").pluck().get(currentId), "current");
  depositPdc(businessId, adminId, currentId, today);
  clearPdc(businessId, adminId, currentId, today);
  assert.equal(getPdc(businessId, adminId, currentId)?.status, "cleared");

  // 5. Held cheques can be edited or deleted; deposited ones cannot.
  const editId = createPdc(businessId, adminId, {
    direction: "receivable", chequeNumber: "CHQ-EDIT-1", issueDate: today, maturityDate: future,
    customerId: customer.id, bankAccountId: bankAccount.id, amount: "100.00",
  });
  updatePdc(businessId, adminId, editId, {
    direction: "receivable", chequeNumber: "CHQ-EDIT-2", issueDate: today, maturityDate: future,
    customerId: customer.id, bankAccountId: bankAccount.id, amount: "150.00",
  });
  assert.equal(getPdc(businessId, adminId, editId)?.chequeNumber, "CHQ-EDIT-2");
  assert.equal(getPdc(businessId, adminId, editId)?.amountMinor, 15000);
  deletePdc(businessId, adminId, editId);
  assert.equal(getPdc(businessId, adminId, editId), null);
  assert.throws(() => deletePdc(businessId, adminId, bounceId), /This cheque is bounced, so it can’t be changed/);
  assert.throws(() => updatePdc(businessId, adminId, recId, {
    direction: "receivable", chequeNumber: "X", issueDate: today, maturityDate: today,
    customerId: customer.id, bankAccountId: bankAccount.id, amount: "1.00",
  }), /This cheque is cleared, so it can’t be changed/);

  // Amount precision is left to the bank account's currency (e.g. KWD 3 decimals).
  const base = { direction: "receivable" as const, chequeNumber: "X", issueDate: today, maturityDate: today, customerId: customer.id, bankAccountId: bankAccount.id };
  assert.equal(pdcInputSchema.safeParse({ ...base, amount: "1.250" }).success, true);
  assert.equal(pdcInputSchema.safeParse({ ...base, amount: "0" }).success, false);
  assert.equal(pdcInputSchema.safeParse({ ...base, amount: "abc" }).success, false);

  // 6. Payable PDC -> held -> cancel.
  const payId = createPdc(businessId, adminId, {
    direction: "payable", chequeNumber: "CHQ-PAY-201", issueDate: today, maturityDate: future,
    supplierId: supplier.id, bankAccountId: bankAccount.id, amount: "800.00",
  });
  assert.equal(getPdcMaturitySummary(businessId, adminId, 30).heldPayableMinor, 80000);
  const payable = { direction: "payable" as const, chequeNumber: "CHQ-PAY-202", issueDate: today, maturityDate: future, supplierId: supplier.id, bankAccountId: bankAccount.id, amount: "800.00" };
  // The other bank is not asked for any more; a name from before is kept.
  const issuedId = createPdc(businessId, adminId, payable);
  sqlite.prepare("UPDATE post_dated_cheques SET cheque_bank_name = 'Old Bank' WHERE id = ?").run(issuedId);
  updatePdc(businessId, adminId, issuedId, { ...payable, amount: "750.00" });
  assert.equal(getPdc(businessId, adminId, issuedId)?.chequeBankName, "Old Bank");
  assert.equal(getPdc(businessId, adminId, issuedId)?.amountMinor, 75000);
  assert.throws(() => updatePdc(businessId, adminId, issuedId, { ...payable, direction: "receivable", customerId: customer.id }), /was issued, which cannot be changed/);
  deletePdc(businessId, adminId, issuedId);
  // Clearing an issued cheque: the payment and the bank account's list name the cheque.
  const paidId = createPdc(businessId, adminId, { ...payable, chequeNumber: "000123", maturityDate: today });
  assert.throws(() => depositPdc(businessId, adminId, paidId, today), /The supplier deposits a cheque you issued/);
  assert.equal(chequeStatus(getPdc(businessId, adminId, paidId)!), "issued");
  clearPdc(businessId, adminId, paidId, today);
  assert.deepEqual([chequeStatus(getPdc(businessId, adminId, paidId)!), getPdc(businessId, adminId, paidId)!.depositedAt], ["paid", null], "one step, never deposited");
  const supplierName = (sqlite.prepare("SELECT name FROM suppliers WHERE id = ?").get(supplier.id) as { name: string }).name;
  const paid = getPdc(businessId, adminId, paidId)!;
  assert.deepEqual(sqlite.prepare("SELECT reference, description FROM supplier_payments WHERE id = ?").get(paid.settlementId),
    { reference: `${paid.pdcNumber} / Cheque 000123`, description: `Cheque 000123 to ${supplierName}` });
  assert.equal(getBankTransactionHistory(businessId, adminId, bankAccount.id).find((row) => row.source_id === paid.settlementId)?.description, `Cheque 000123 to ${supplierName}`);
  // Its payment voided, it is issued again, not deposited.
  voidSupplierPayment(businessId, adminId, paid.settlementId!);
  assert.equal(getPdc(businessId, adminId, paidId)?.status, "held");
  // Returned by the bank, or cancelled: it can be taken up again. One from before that was "deposited" reads as issued.
  bouncePdc(businessId, adminId, paidId, "Signature differs", today);
  assert.equal(chequeStatus(getPdc(businessId, adminId, paidId)!), "returned");
  assert.throws(() => cancelPdc(businessId, adminId, paidId), /This cheque is returned, so it can’t be cancelled/);
  reopenPdc(businessId, adminId, paidId);
  sqlite.prepare("UPDATE post_dated_cheques SET status = 'deposited', deposited_at = ? WHERE id = ?").run(today, paidId);
  assert.equal(chequeStatus(getPdc(businessId, adminId, paidId)!), "issued");
  assert.throws(() => reopenPdc(businessId, adminId, paidId), /This cheque is issued, not cancelled/);
  clearPdc(businessId, adminId, paidId, today);
  assert.throws(() => clearPdc(businessId, adminId, payId), /The bank pays it on that day or later/, "not before its date");
  cancelPdc(businessId, adminId, payId);
  assert.equal(getPdc(businessId, adminId, payId)?.status, "cancelled");
  assert.throws(() => reopenPdc(businessId, "stranger", payId), /BUSINESS_ACCESS_DENIED/);
  const entries = () => sqlite.prepare("SELECT COUNT(*) FROM journal_entries").pluck().get();
  const count = entries();
  reopenPdc(businessId, adminId, payId);
  assert.deepEqual([getPdc(businessId, adminId, payId)?.status, getPdc(businessId, adminId, payId)?.cancelledAt, entries()], ["held", null, count], "nothing of it is in the ledger");

  const recCheck = reconcileBusinessDatabase(sqlite);
  assert.deepEqual(recCheck, {
    unbalancedJournals: 0,
    invalidPostedPayslips: 0,
    invalidPayslipTotals: 0,
    missingDocumentJournals: 0,
    invalidSalaryPayments: 0,
  });
});

test("a cheque booked when it was received (before Nov 2026) is off the ledger once cancelled, and is taken up again like a new one", () => {
  const today = getBusinessTodayIso();
  const pluck = (sql: string, ...params: unknown[]) => sqlite.prepare(sql).pluck().get(...params);
  const id = createPdc(businessId, adminId, {
    direction: "receivable", chequeNumber: "OLD-1", issueDate: addDaysIso(today, -3), maturityDate: today, amount: "90.00",
    customerId: String(pluck("SELECT id FROM customers LIMIT 1")), bankAccountId: String(pluck("SELECT id FROM bank_accounts WHERE currency_code = 'AED' LIMIT 1")),
  });
  const receivable = String(pluck("SELECT accounts_receivable_account_id FROM business_accounting_settings"));
  const onCheques = () => pluck("SELECT COALESCE(SUM(debit_minor - credit_minor), 0) FROM journal_lines WHERE account_id = 'acct-pdc-receivable-1120'");
  postTransaction(sqlite, { sourceType: "pdc_receive", sourceId: id, date: addDaysIso(today, -3), description: "Old", lines: [
    { accountId: "acct-pdc-receivable-1120", description: "Old", debitMinor: 9_000 }, { accountId: receivable, description: "Old", creditMinor: 9_000 },
  ] });
  assert.deepEqual([getPdc(businessId, adminId, id)!.isLegacy, onCheques()], [true, 9_000]);
  cancelPdc(businessId, adminId, id);
  reopenPdc(businessId, adminId, id);
  assert.deepEqual([getPdc(businessId, adminId, id)!.isLegacy, onCheques()], [false, 0]);
  depositPdc(businessId, adminId, id, today);
  bouncePdc(businessId, adminId, id, "No funds", today);
  depositPdc(businessId, adminId, id, today);
  clearPdc(businessId, adminId, id, today);
  assert.ok(getPdc(businessId, adminId, id)!.settlementId, "the money is a receipt");
  assert.equal(onCheques(), 0);
});

test("UAE FTA Audit File (FAF) exports required CompInfo, SuppInfo, CustInfo, PurData, SupData, and GLData sections", () => {
  const faf = generateFtaAuditFile(businessId, adminId, {
    dateFrom: "2000-01-01",
    dateTo: "2099-12-31",
  });
  assert.ok(faf.csvContent.includes("CompInfoStart"));
  assert.ok(faf.csvContent.includes("SuppInfoStart"));
  assert.ok(faf.csvContent.includes("CustInfoStart"));
  assert.ok(faf.csvContent.includes("PurDataStart"));
  assert.ok(faf.csvContent.includes("PurTotals"));
  assert.ok(faf.csvContent.includes("SupDataStart"));
  assert.ok(faf.csvContent.includes("SupTotals"));
  assert.ok(faf.csvContent.includes("GLDataStart"));
  assert.ok(faf.csvContent.includes("GLTotals"));
  assert.equal(faf.totals.glDebitMinor, faf.totals.glCreditMinor);
  assert.ok(faf.totals.glLinesCount > 0);
});

after(() => {
  closeAllBusinessConnections();
});
