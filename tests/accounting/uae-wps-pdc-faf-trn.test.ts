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
const { updateBusinessProfile } = await import("../../src/modules/business-profile/business-profile-service");
const { saveEmployee, savePayslip, postPayslipToLedger } = await import("../../src/modules/payroll/services/payroll-service");
const { generateWpsSifFile } = await import("../../src/modules/payroll/services/wps-service");
const { createPdc, depositPdc, clearPdc, bouncePdc, cancelPdc, getPdc, getPdcMaturitySummary, updatePdc, deletePdc } = await import("../../src/modules/banking/pdc-service");
const { getBusinessTodayIso } = await import("../../src/core/format");
const { addDaysIso } = await import("../../src/core/dates");
const { voidReceipt } = await import("../../src/modules/receipts/receipt-service");
const { getBankTransactionHistory } = await import("../../src/modules/banking/banking-report-service");
const { pdcInputSchema } = await import("../../src/modules/banking/pdc-input");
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

test("UAE WPS (.SIF) generator validates MOHRE/IBAN fields and produces accurate EDR & SCR rows", () => {
  const salaryExpense = sqlite.prepare("SELECT id FROM accounts WHERE type = 'expense' AND is_active = 1 LIMIT 1").get() as { id: string };
  const empId = saveEmployee(businessId, adminId, {
    name: "Tariq Al Mansoori",
    code: "EMP-WPS-1",
    basicSalaryMinor: 1000000,
    molPersonId: "12345678901234",
    bankRoutingCode: "303100001",
    iban: "AE070331234567890123456",
    wpsEnabled: true,
    isActive: true,
  });

  const payDate = "2026-11-28";
  const payslipId = savePayslip(businessId, adminId, {
    employeeId: empId,
    date: payDate,
    periodDescription: "November 2026",
    lines: [
      { type: "earnings", description: "Basic Salary", accountId: salaryExpense.id, amountMinor: 1000000 },
      { type: "earnings", description: "Overtime Bonus", accountId: salaryExpense.id, amountMinor: 150000 },
    ],
  });
  postPayslipToLedger(businessId, adminId, payslipId);

  // Missing employer MOL & routing initially -> invalid=false with clear employer error
  const beforeProfile = generateWpsSifFile(businessId, adminId, { salaryMonth: "2026-11" });
  assert.equal(beforeProfile.valid, false);
  assert.ok(beforeProfile.errors.some((e) => e.scope === "employer"));

  updateBusinessProfile(businessId, adminId, {
    legalName: "Emberline Technical LLC",
    tradingName: "Emberline",
    molEstablishmentId: "9988776655443",
    wpsBankRoutingCode: "303100001",
    country: "United Arab Emirates",
    countryCode: "AE",
  });

  const sif = generateWpsSifFile(businessId, adminId, {
    salaryMonth: "2026-11",
    employerReference: "NOV2026",
  });
  assert.equal(sif.valid, true, sif.errors.map((e) => e.message).join("; "));
  assert.equal(sif.summary.edrCount, 1);
  assert.equal(sif.summary.totalFixedMinor, 1000000);
  assert.equal(sif.summary.totalVariableMinor, 150000);
  assert.equal(sif.summary.totalSalaryMinor, 1150000);
  assert.ok(sif.filename.endsWith(".SIF"));

  const lines = sif.sifContent.trim().split(/\r?\n/);
  assert.equal(lines.length, 2);
  assert.ok(lines[0].startsWith("EDR,12345678901234,303100001,AE070331234567890123456,2026-11-01,2026-11-30,30,10000.00,1500.00,0"));
  assert.ok(lines[1].startsWith("SCR,9988776655443,303100001,"));
  assert.ok(lines[1].includes(",112026,1,11500.00,AED,NOV2026"));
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
    direction: "receivable", chequeNumber: "CHQ-REC-101", chequeBankName: "Emirates NBD",
    issueDate: past, maturityDate: addDaysIso(today, -3), customerId: customer.id, bankAccountId: bankAccount.id, amount: "2500.00",
  });
  assert.equal(getPdc(businessId, adminId, recId)?.chequeType, "post_dated");
  const before = bankBalance();
  assert.throws(() => clearPdc(businessId, adminId, recId), /Deposit the cheque before clearing/);
  assert.throws(() => bouncePdc(businessId, adminId, recId, "No funds"), /Only a deposited cheque can bounce/);
  assert.throws(() => depositPdc(businessId, adminId, recId, future), /cannot be in the future/);
  depositPdc(businessId, adminId, recId, addDaysIso(today, -2));
  assert.equal(bankBalance(), before, "depositing does not touch the ledger");
  assert.throws(() => clearPdc(businessId, adminId, recId, addDaysIso(today, -4)), /before its cheque date/);
  assert.throws(() => clearPdc(businessId, adminId, recId, addDaysIso(today, -3)), /before the deposit date/);
  assert.throws(() => clearPdc(businessId, adminId, recId, future), /cannot be in the future/);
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
  assert.throws(() => clearPdc(businessId, adminId, recId), /Cannot clear a cheque in "cleared" status/);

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

  // 3. Current cheque: dated before it was handed over is fine.
  const currentId = createPdc(businessId, adminId, {
    chequeType: "current", direction: "receivable", chequeNumber: "CHQ-CUR-1", issueDate: today, maturityDate: addDaysIso(today, -1),
    customerId: customer.id, bankAccountId: bankAccount.id, amount: "300.00",
  });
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
  assert.throws(() => deletePdc(businessId, adminId, bounceId), /Only held cheques/);
  assert.throws(() => updatePdc(businessId, adminId, recId, {
    direction: "receivable", chequeNumber: "X", issueDate: today, maturityDate: today,
    customerId: customer.id, bankAccountId: bankAccount.id, amount: "1.00",
  }), /Only held cheques/);

  // Amount precision is left to the bank account's currency (e.g. KWD 3 decimals).
  const base = { direction: "receivable" as const, chequeNumber: "X", issueDate: today, maturityDate: today, customerId: customer.id, bankAccountId: bankAccount.id };
  assert.equal(pdcInputSchema.safeParse({ ...base, amount: "1.250" }).success, true);
  assert.equal(pdcInputSchema.safeParse({ ...base, amount: "0" }).success, false);
  assert.equal(pdcInputSchema.safeParse({ ...base, amount: "abc" }).success, false);
  assert.equal(pdcInputSchema.safeParse({ ...base, chequeType: "current", maturityDate: future, amount: "1" }).success, false);

  // 6. Payable PDC -> held -> cancel.
  const payId = createPdc(businessId, adminId, {
    direction: "payable", chequeNumber: "CHQ-PAY-201", issueDate: today, maturityDate: future,
    supplierId: supplier.id, bankAccountId: bankAccount.id, amount: "800.00",
  });
  assert.equal(getPdcMaturitySummary(businessId, adminId, 30).heldPayableMinor, 80000);
  const payable = { direction: "payable" as const, chequeNumber: "CHQ-PAY-202", issueDate: today, maturityDate: future, supplierId: supplier.id, bankAccountId: bankAccount.id, amount: "800.00" };
  // The bank of an issued cheque is our own: a name sent anyway is not stored, one from before is kept.
  const issuedId = createPdc(businessId, adminId, { ...payable, chequeBankName: "Some Bank" });
  assert.equal(getPdc(businessId, adminId, issuedId)?.chequeBankName, null);
  sqlite.prepare("UPDATE post_dated_cheques SET cheque_bank_name = 'Old Bank' WHERE id = ?").run(issuedId);
  updatePdc(businessId, adminId, issuedId, { ...payable, amount: "750.00" });
  assert.equal(getPdc(businessId, adminId, issuedId)?.chequeBankName, "Old Bank");
  assert.equal(getPdc(businessId, adminId, issuedId)?.amountMinor, 75000);
  assert.throws(() => updatePdc(businessId, adminId, issuedId, { ...payable, direction: "receivable", customerId: customer.id }), /was issued, which cannot be changed/);
  deletePdc(businessId, adminId, issuedId);
  // Clearing an issued cheque: the payment and the bank account's list name the cheque.
  const paidId = createPdc(businessId, adminId, { ...payable, chequeNumber: "000123", maturityDate: today });
  depositPdc(businessId, adminId, paidId, today);
  clearPdc(businessId, adminId, paidId, today);
  const supplierName = (sqlite.prepare("SELECT name FROM suppliers WHERE id = ?").get(supplier.id) as { name: string }).name;
  const paid = getPdc(businessId, adminId, paidId)!;
  assert.deepEqual(sqlite.prepare("SELECT reference, description FROM supplier_payments WHERE id = ?").get(paid.settlementId),
    { reference: `${paid.pdcNumber} / Cheque 000123`, description: `Cheque 000123 to ${supplierName}` });
  assert.equal(getBankTransactionHistory(businessId, adminId, bankAccount.id).find((row) => row.source_id === paid.settlementId)?.description, `Cheque 000123 to ${supplierName}`);
  cancelPdc(businessId, adminId, payId);
  assert.equal(getPdc(businessId, adminId, payId)?.status, "cancelled");

  const recCheck = reconcileBusinessDatabase(sqlite);
  assert.deepEqual(recCheck, {
    unbalancedJournals: 0,
    invalidPostedPayslips: 0,
    invalidPayslipTotals: 0,
    missingDocumentJournals: 0,
  });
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
