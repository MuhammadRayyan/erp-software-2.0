import assert from "node:assert/strict";
import { test } from "node:test";
import { ACCOUNT_STATUS_BADGE, accountStatusOf } from "../../src/app/admin/admin-ui";

test("an account shows one status, the same on the list and the account page", () => {
  const of = (status: "active" | "suspended", invited: boolean, readOnly: boolean, inviteSent = true) =>
    accountStatusOf({ status, invited, inviteSent, plan: { readOnly } });

  assert.equal(of("active", false, false), "active");
  assert.equal(of("active", true, false), "invited");
  // No password and no invite yet (system v13: created without either).
  assert.equal(of("active", true, false, false), "not_invited");
  // A password wins over whether an invite was sent.
  assert.equal(of("active", false, false, false), "active");
  // Read-only (trial ended or set by hand) wins over invited and active.
  assert.equal(of("active", false, true), "read_only");
  assert.equal(of("active", true, true), "read_only");
  assert.equal(of("active", true, true, false), "read_only");
  // Suspended wins over everything.
  assert.equal(of("suspended", false, false), "suspended");
  assert.equal(of("suspended", true, true), "suspended");
  assert.equal(of("suspended", true, false, false), "suspended");

  assert.deepEqual(
    Object.fromEntries(Object.entries(ACCOUNT_STATUS_BADGE).map(([key, badge]) => [key, badge.label])),
    { active: "Active", invited: "Invited", not_invited: "Not invited", read_only: "Read-only", suspended: "Suspended" },
  );
});
