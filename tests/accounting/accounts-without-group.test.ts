import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";

Object.assign(process.env, {
  ERP_DATA_DIR: mkdtempSync(path.join(tmpdir(), "modern-erp-account-groups-migration-")),
  BETTER_AUTH_SECRET: "account-groups-migration-test-secret",
  NODE_ENV: "test",
});

const { seedDemoData } = await import("../../src/core/db/seed");
const { getBusinessDb } = await import("../../src/core/db/business");
const { listAccountsWithBalances, updateAccount, createAccount } = await import("../../src/modules/accounting/services/account-service");
const { getChartLayout } = await import("../../src/modules/accounting/services/account-group-service");
const { arrangeByGroups } = await import("../../src/modules/accounting/chart-layout");

const seeded = await seedDemoData();
const businessId = seeded.business.id;
const userId = seeded.admin.id;
const { sqlite } = getBusinessDb(businessId, userId);

const accountRow = (id: string) => sqlite.prepare("SELECT * FROM accounts WHERE id = ?").get(id) as {
  id: string; name: string; type: string; subtype: string; group_id: string | null; sort_order: number;
};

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
