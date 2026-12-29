/**
 * Data for the speed check (check.mjs): the demo business, which has a bit of
 * everything and one quote that is as full as they get, and a large one
 * (5,000 invoices, 1,667 bills, 2,500 receipts, 150 employees paid for two
 * years), in the disposable folder ERP_DATA_DIR. Writes their ids to SPEED_META.
 */
import { writeFileSync } from "node:fs";

if (!process.env.ERP_DATA_DIR?.includes("erp-speed-") || !process.env.SPEED_META) throw new Error("The speed fixture needs its own disposable folder.");
Object.assign(process.env, { ERP_MIGRATION_MODE: "auto", NODE_ENV: "test" });
const { closeAllBusinessConnections, getBusinessDb } = await import("../../src/core/db/business");
const { getSystemSqlite } = await import("../../src/core/db/system");
const { seedDemoData } = await import("../../src/core/db/seed");
const { importManagerBackupToNewBusiness } = await import("../../src/modules/migration/manager-importer");
const { buildSyntheticManagerBackup } = await import("../../tests/support/synthetic-manager-backup");
const { saveAdvance } = await import("../../src/modules/payroll/services/advance-service");
const { createDepartment } = await import("../../src/modules/payroll/services/department-service");
const { saveEmployee } = await import("../../src/modules/payroll/services/employee-service");
const { getPayrollMonth, savePayrollMonth } = await import("../../src/modules/payroll/services/payroll-month-service");
const { listUnpaidPayslips, saveSalaryPayment } = await import("../../src/modules/payroll/services/salary-payment-service");
const { importBankStatement } = await import("../../src/modules/banking/statement-service");
const { createBankRule } = await import("../../src/modules/banking/bank-rule-service");

const { business, admin } = await seedDemoData();
const { fullQuote } = await import("../../tests/support/full-quote");
const full = await fullQuote(business.id, admin.id);
getSystemSqlite().prepare("UPDATE user SET max_businesses = 50 WHERE id = ?").run(admin.id);
const large = await importManagerBackupToNewBusiness(
  buildSyntheticManagerBackup({ invoices: 5_000, customers: 400, suppliers: 150 }),
  admin.id,
  { documentStatus: "posted" },
);
payStaff(large.businessId, admin.id);
const statements = { small: bankStatement(business.id, admin.id, 20), large: bankStatement(large.businessId, admin.id, 1_500) };
closeAllBusinessConnections();
writeFileSync(process.env.SPEED_META, JSON.stringify({ small: business.id, full, large: large.businessId, statements, email: "admin@demo.local", password: "demo12345" }));

/** 150 employees with 24 monthly payslips each, all but the last month paid, and an advance for every third. */
function payStaff(businessId: string, userId: string) {
  const { sqlite } = getBusinessDb(businessId, userId);
  const { id: bankAccountId } = sqlite.prepare("SELECT id FROM bank_accounts WHERE is_active = 1 AND currency_code = (SELECT code FROM currencies WHERE is_base = 1) LIMIT 1").get() as { id: string };
  sqlite.transaction(() => {
    const departments = ["Office", "Projects", "Site"].map((name) => createDepartment(businessId, userId, name));
    Array.from({ length: 150 }, (_, index) => saveEmployee(businessId, userId, {
      name: `Employee ${index + 1}`, departmentId: departments[index % 3], joiningDate: "2022-01-01", payMethod: "wps",
      payItems: [{ itemId: "item-basic-salary", amountMinor: 300_000 }, { itemId: "item-housing-allowance", amountMinor: 100_000 }],
    } as never)).filter((_, index) => index % 3 === 0).forEach((employeeId) => saveAdvance(businessId, userId, { employeeId, date: "2024-01-02", amountMinor: 200_000, monthlyDeductionMinor: 10_000, deductFrom: "2024-01", bankAccountId } as never, "post"));
    for (let month = 0; month < 24; month += 1) {
      const period = `${2024 + Math.floor(month / 12)}-${String(month % 12 + 1).padStart(2, "0")}`;
      const rows = getPayrollMonth(businessId, userId, period).rows.map(({ employeeId, netMinor }) => ({ employeeId, netMinor }));
      savePayrollMonth(businessId, userId, { period, date: `${period}-28`, rows });
      if (month === 23) break;
      saveSalaryPayment(businessId, userId, { date: `${period}-28`, bankAccountId, lines: listUnpaidPayslips(businessId, userId).map((payslip) => ({ payslipId: payslip.id, amountMinor: payslip.balanceMinor })) } as never, "post");
    }
  }).immediate();
}

/** A year of a bank's statement, a third of its lines with an entry in the books of the same amount. Returns the account. */
function bankStatement(businessId: string, userId: string, lines: number) {
  const { sqlite } = getBusinessDb(businessId, userId);
  const account = sqlite.prepare(`
    SELECT ba.id, (SELECT COUNT(*) FROM receipts r WHERE r.bank_account_id = ba.ledger_account_id AND r.document_status = 'posted') AS receipts, ba.ledger_account_id AS ledger
    FROM bank_accounts ba WHERE ba.is_active = 1 AND ba.is_cash_account = 0 AND ba.currency_code = (SELECT code FROM currencies WHERE is_base = 1) ORDER BY receipts DESC LIMIT 1
  `).get() as { id: string; ledger: string };
  const amounts = sqlite.prepare("SELECT base_amount_minor FROM receipts WHERE bank_account_id = ? AND document_status = 'posted' ORDER BY date LIMIT ?").pluck().all(account.ledger, lines) as number[];
  const rows = Array.from({ length: lines }, (_, index) => {
    const amount = index % 3 === 0 && amounts[index] ? (amounts[index] / 100).toFixed(2) : `-${(100 + index / 100).toFixed(2)}`;
    return `2026-${String(index % 12 + 1).padStart(2, "0")}-${String(index % 28 + 1).padStart(2, "0")},Statement line ${index + 1},${amount}`;
  });
  importBankStatement(businessId, userId, account.id, "speed.csv", ["Date,Description,Amount", ...rows].join("\n"), { date: "Date", description: "Description", amount: "Amount" });
  createBankRule(businessId, userId, { name: "Speed", direction: "money_out", matchField: "description", matchType: "contains", matchText: "line 1", targetAccountId: sqlite.prepare("SELECT id FROM accounts WHERE type = 'expense' AND is_active = 1 LIMIT 1").pluck().get() as string } as never);
  return account.id;
}
