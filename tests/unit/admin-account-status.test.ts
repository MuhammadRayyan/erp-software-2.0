import assert from "node:assert/strict";
import { test } from "node:test";
import { ACCOUNT_STATUS_BADGE, accountStatusOf } from "../../src/app/admin/admin-ui";

test("an account shows one status, the same on the list and the account page", () => {
  const of = (status: "active" | "suspended", invited: boolean, readOnly: boolean) =>
    accountStatusOf({ status, invited, plan: { readOnly } });

  assert.equal(of("active", false, false), "active");
  assert.equal(of("active", true, false), "invited");
  // Read-only (trial ended or set by hand) wins over invited and active.
  assert.equal(of("active", false, true), "read_only");
  assert.equal(of("active", true, true), "read_only");
  // Suspended wins over everything.
  assert.equal(of("suspended", false, false), "suspended");
  assert.equal(of("suspended", true, true), "suspended");

  assert.deepEqual(
    Object.fromEntries(Object.entries(ACCOUNT_STATUS_BADGE).map(([key, badge]) => [key, badge.label])),
    { active: "Active", invited: "Invited", read_only: "Read-only", suspended: "Suspended" },
  );
});
