import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import type Database from "better-sqlite3";

Object.assign(process.env, {
  ERP_DATA_DIR: mkdtempSync(path.join(tmpdir(), "modern-erp-account-groups-migration-")),
  BETTER_AUTH_SECRET: "account-groups-migration-test-secret",
  NODE_ENV: "test",
});

const { seedDemoData } = await import("../../src/core/db/seed");
const { getBusinessDb } = await import("../../src/core/db/business");
const { migrateAccountGroups, migrateBusinessDatabase } = await import("../../src/core/db/business-migrations");
const { BUSINESS_BASELINE_VERSION } = await import("../../src/core/db/business-baseline.generated");
const { getTrialBalance, getProfitAndLoss } = await import("../../src/modules/reports/report-service");
const { listAccounts, listAccountsWithBalances, updateAccount, createAccount } = await import("../../src/modules/accounting/services/account-service");
const { getChartLayout } = await import("../../src/modules/accounting/services/account-group-service");
const { arrangeByGroups } = await import("../../src/modules/accounting/chart-layout");

const seeded = await seedDemoData();
const businessId = seeded.business.id;
const userId = seeded.admin.id;
const { sqlite } = getBusinessDb(businessId, userId);

const CODED: [string, string, string][] = [
  ["acct-salaries-expense-6100", "6100 - Salaries & Wages Expense", "Salaries & Wages Expense"],
  ["acct-payroll-payable-2200", "2200 - Payroll Payable", "Payroll Payable"],
  ["acct-employee-advances-1220", "1220 - Employee Advances & Loans", "Employee Advances & Loans"],
  ["acct-payroll-deductions-4200", "4200 - Payroll Deductions Recovery", "Payroll Deductions Recovery"],
  ["acct-gratuity-expense-6150", "6150 - End of Service Gratuity Expense", "End of Service Gratuity Expense"],
  ["acct-eosb-provision-2250", "2250 - End of Service Benefits Provision", "End of Service Benefits Provision"],
];

/** Puts the business database back to its v81 shape: no groups, no group or order columns, coded names. */
function downgradeToV81(db: Database.Database) {
  db.pragma("foreign_keys = OFF");
  db.exec(`
    CREATE TABLE accounts_v81 (
      id TEXT PRIMARY KEY NOT NULL,
      name TEXT NOT NULL,
      type TEXT NOT NULL CHECK (type IN ('asset', 'liability', 'equity', 'income', 'expense')),
      subtype TEXT NOT NULL,
      is_system INTEGER NOT NULL DEFAULT 0,
      is_active INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    INSERT INTO accounts_v81 SELECT id, name, type, subtype, is_system, is_active, created_at, updated_at FROM accounts;
    DROP TABLE accounts;
    ALTER TABLE accounts_v81 RENAME TO accounts;
    DROP TABLE account_groups;
    DELETE FROM schema_migrations WHERE version >= 82;
  `);
  db.pragma("foreign_keys = ON");
  const now = new Date().toISOString();
  const insert = db.prepare("INSERT OR IGNORE INTO accounts (id, name, type, subtype, is_system, is_active, created_at, updated_at) VALUES (?, ?, ?, ?, 1, 1, ?, ?)");
  for (const [id, coded] of CODED) {
    insert.run(id, coded, id.includes("expense") ? "expense" : id.includes("advances") ? "asset" : id.includes("deductions") ? "income" : "liability",
      id.includes("expense") ? "operating_expense" : id.includes("advances") ? "current_asset" : id.includes("deductions") ? "other_income" : "current_liability", now, now);
    db.prepare("UPDATE accounts SET name = ? WHERE id = ?").run(coded, id);
  }
}

/** Net profit of all time from the P&L rows. */
const netProfit = () => getProfitAndLoss(businessId, userId)
  .reduce((total, row) => total + (row.type === "income" ? row.net_minor : -row.net_minor), 0);
const accountsSnapshot = () => sqlite.prepare("SELECT * FROM accounts ORDER BY id").all();
const groupsSnapshot = () => sqlite.prepare("SELECT * FROM account_groups ORDER BY id").all();
const accountRow = (id: string) => sqlite.prepare("SELECT * FROM accounts WHERE id = ?").get(id) as {
  id: string; name: string; type: string; subtype: string; group_id: string | null; sort_order: number;
};

test("a v81 business migrates to groups, keeps its ledger, and the migration can run again", () => {
  const trialBefore = getTrialBalance(businessId, userId);
  const netBefore = netProfit();
  assert.ok(trialBefore.accounts.length > 3, "the demo business has a ledger");

  downgradeToV81(sqlite);
  // Accounts an import or older release could leave behind.
  const now = new Date().toISOString();
  const add = sqlite.prepare("INSERT INTO accounts (id, name, type, subtype, is_system, is_active, created_at, updated_at) VALUES (?, ?, ?, ?, 0, 1, ?, ?)");
  add.run("acct-manager-revenue", "Consulting revenue", "income", "operating_revenue", now, now);
  add.run("acct-manager-capital", "Capital", "equity", "equity_capital", now, now);
  add.run("acct-odd-liability", "Odd liability", "liability", "something_else", now, now);
  add.run("acct-mismatched", "Mismatched income", "income", "current_asset", now, now);
  // The user renamed one coded account: it stays theirs.
  sqlite.prepare("UPDATE accounts SET name = '4200 - Payroll Deductions (ours)' WHERE id = 'acct-payroll-deductions-4200'").run();
  // A balanced entry on the imported revenue account (amounts must survive the migration).
  sqlite.prepare("INSERT INTO journal_entries (id, entry_number, date, source_type, source_id, description, status, created_at, posted_at) VALUES ('je-mig-1', 'JE-MIG-1', '2026-01-15', 'manual', 'mig-1', 'Imported', 'posted', ?, ?)").run(now, now);
  const line = sqlite.prepare("INSERT INTO journal_lines (id, journal_entry_id, account_id, description, debit_minor, credit_minor, position) VALUES (?, 'je-mig-1', ?, 'Imported', ?, ?, ?)");
  line.run("jl-mig-1", "acct-bank-1010", 12_345, 0, 1);
  line.run("jl-mig-2", "acct-manager-revenue", 0, 12_345, 2);
  const trialV81 = getTrialBalance(businessId, userId);

  migrateBusinessDatabase(sqlite, "v81 business");
  assert.equal((sqlite.prepare("SELECT MAX(version) AS v FROM schema_migrations").get() as { v: number }).v, BUSINESS_BASELINE_VERSION);

  // Ledger totals identical, per account (only the subtypes outside the list changed).
  const amounts = (trial: typeof trialV81) => ({
    debitMinor: trial.debitMinor, creditMinor: trial.creditMinor,
    accounts: trial.accounts.map((row) => [row.id, row.type, row.debitMinor, row.creditMinor]).sort(),
  });
  assert.deepEqual(amounts(getTrialBalance(businessId, userId)), amounts(trialV81));
  assert.equal(netProfit(), netBefore + 12_345);

  // Groups seeded; every account grouped in its own section.
  assert.equal((groupsSnapshot() as unknown[]).length, 13);
  const ungrouped = sqlite.prepare("SELECT id FROM accounts WHERE group_id IS NULL").all();
  assert.deepEqual(ungrouped, []);
  const layout = getChartLayout(businessId, userId);
  const arranged = arrangeByGroups(listAccounts(businessId, userId), layout.groups);
  assert.ok(arranged.every((group) => group.id !== null), "no account under Other");

  // Out-of-list subtypes normalised (and logged); the accounts are editable.
  assert.equal(accountRow("acct-manager-revenue").subtype, "sales");
  assert.equal(accountRow("acct-manager-revenue").group_id, "grp-sales");
  assert.equal(accountRow("acct-manager-capital").subtype, "equity");
  assert.equal(accountRow("acct-odd-liability").subtype, "current_liability");
  assert.equal(accountRow("acct-odd-liability").group_id, "grp-current-liabilities");
  assert.equal(accountRow("acct-mismatched").subtype, "sales");
  const logged = sqlite.prepare("SELECT entity_id, kept_value, dropped_value FROM data_migration_log WHERE migration_version = 82 ORDER BY entity_id").all();
  assert.deepEqual(logged, [
    { entity_id: "acct-manager-capital", kept_value: "equity", dropped_value: "equity_capital" },
    { entity_id: "acct-manager-revenue", kept_value: "sales", dropped_value: "operating_revenue" },
    { entity_id: "acct-mismatched", kept_value: "sales", dropped_value: "current_asset" },
    { entity_id: "acct-odd-liability", kept_value: "current_liability", dropped_value: "something_else" },
  ]);
  updateAccount(businessId, userId, "acct-manager-revenue", { name: "Consulting fees", groupId: "grp-other-income", isActive: true });
  assert.equal(accountRow("acct-manager-revenue").subtype, "other_income", "an account with entries moves within its type");

  // Codes out of the names, only where the id and the exact old name match.
  for (const [id, , plain] of CODED.filter(([id]) => id !== "acct-payroll-deductions-4200")) assert.equal(accountRow(id).name, plain);
  assert.equal(accountRow("acct-payroll-deductions-4200").name, "4200 - Payroll Deductions (ours)");

  // Alphabetical order within each group, by the new names.
  const current = (sqlite.prepare("SELECT name FROM accounts WHERE group_id = 'grp-current-assets' ORDER BY sort_order").all() as { name: string }[]).map((r) => r.name);
  assert.deepEqual(current, [...current].sort((a, b) => a.localeCompare(b, undefined, { sensitivity: "base" })));
  assert.equal(current[0], "Employee Advances & Loans");

  // Running it again changes nothing.
  const accounts = accountsSnapshot();
  const groups = groupsSnapshot();
  migrateAccountGroups(sqlite);
  migrateAccountGroups(sqlite);
  assert.deepEqual(accountsSnapshot(), accounts);
  assert.deepEqual(groupsSnapshot(), groups);
});

test("an order already set is kept when the migration runs again", () => {
  sqlite.prepare("UPDATE accounts SET sort_order = CASE id WHEN 'acct-sales-4000' THEN 2 ELSE 1 END WHERE group_id = 'grp-sales'").run();
  const before = accountsSnapshot();
  migrateAccountGroups(sqlite);
  assert.deepEqual(accountsSnapshot(), before);
});

test("accounts with no group, or a group that is gone, still list (under Other) and the chart still works", () => {
  sqlite.prepare("UPDATE accounts SET group_id = NULL WHERE id = 'acct-other-income-4100'").run();
  sqlite.pragma("foreign_keys = OFF");
  sqlite.prepare("UPDATE accounts SET group_id = 'grp-deleted-somehow' WHERE id = 'acct-fixed-assets-1500'").run();
  sqlite.pragma("foreign_keys = ON");
  const listed = listAccountsWithBalances(businessId, userId);
  assert.ok(listed.some((account) => account.id === "acct-other-income-4100"));
  assert.ok(listed.some((account) => account.id === "acct-fixed-assets-1500"));
  const arranged = arrangeByGroups(listed, getChartLayout(businessId, userId).groups);
  const other = (section: string) => arranged.find((group) => group.id === null && group.section === section)?.rows.map((row) => row.id);
  assert.deepEqual(other("income"), ["acct-other-income-4100"]);
  assert.deepEqual(other("asset"), ["acct-fixed-assets-1500"]);
  // Listed last in its section: after every group of Assets, before Liabilities.
  const ids = listed.map((account) => account.id);
  assert.ok(ids.indexOf("acct-fixed-assets-1500") > ids.indexOf("acct-current-assets-1200"));
  assert.ok(ids.indexOf("acct-fixed-assets-1500") < ids.indexOf("acct-ap-2000"));
  // Saving puts it back in a group; new accounts still work.
  updateAccount(businessId, userId, "acct-fixed-assets-1500", { name: "Fixed Assets", groupId: "grp-fixed-assets", isActive: true });
  assert.equal(accountRow("acct-fixed-assets-1500").group_id, "grp-fixed-assets");
  const id = createAccount(businessId, userId, { name: "Grants received", groupId: "grp-other-income" });
  assert.equal(accountRow(id).group_id, "grp-other-income");
});
