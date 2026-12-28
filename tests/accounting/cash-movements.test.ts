import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";

// Account transfers: every bank transaction and transfer of every account in one
// list, a transfer once, amounts in the currency of the account they left.

Object.assign(process.env, {
  ERP_DATA_DIR: mkdtempSync(path.join(tmpdir(), "modern-erp-cash-movements-")),
  BETTER_AUTH_SECRET: "cash-movements-test-secret",
  NODE_ENV: "test",
});

const { seedDemoData } = await import("../../src/core/db/seed");
const { getBusinessDb } = await import("../../src/core/db/business");
const { listCashMovements } = await import("../../src/modules/banking/cash-movement-service");

const seeded = await seedDemoData();
const b = seeded.business.id;
const owner = seeded.admin.id;
const { sqlite } = getBusinessDb(b, owner);

test("lists every bank transaction and transfer once, newest first, with its own page", () => {
  const rows = listCashMovements(b, owner);
  const count = (table: string) => (sqlite.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number }).n;
  assert.ok(count("bank_transactions") > 0 && count("bank_transfers") > 0, "the demo data has both");
  assert.equal(rows.length, count("bank_transactions") + count("bank_transfers"));
  assert.equal(new Set(rows.map((row) => row.id)).size, rows.length);
  assert.deepEqual(rows.map((row) => row.date), rows.map((row) => row.date).toSorted().toReversed());

  const transfer = rows.find((row) => row.kind === "transfer")!;
  const stored = sqlite.prepare("SELECT * FROM bank_transfers WHERE id = ?").get(transfer.id) as { from_bank_account_id: string; to_bank_account_id: string; amount_minor: number };
  assert.deepEqual([transfer.accountId, transfer.toAccountId, transfer.amountMinor, transfer.path], [stored.from_bank_account_id, stored.to_bank_account_id, stored.amount_minor, `/banking/transfers/${transfer.id}`]);
  const other = rows.find((row) => row.kind !== "transfer")!;
  assert.deepEqual([other.toAccount, other.path], [null, `/banking/transactions/${other.id}`]);
  assert.ok(rows.every((row) => row.currency && Number.isInteger(row.currencyMinorUnit) && row.status));
});

test("someone outside the business gets nothing", () => {
  assert.throws(() => listCashMovements(b, "stranger"), /ACCESS_DENIED/);
});
