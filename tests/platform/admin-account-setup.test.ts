import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

Object.assign(process.env, {
  ERP_DATA_DIR: mkdtempSync(path.join(tmpdir(), "admin-account-setup-")),
  BETTER_AUTH_SECRET: "admin-account-setup-secret-admin-account-setup-0123456789",
  SETUP_KEY: "admin-account-setup-key",
  NODE_ENV: "test",
});

const { getSystemSqlite } = await import("../../src/core/db/system");
const { createRootSuperAdmin } = await import("../../src/core/auth/setup-service");
const T = await import("../../src/core/admin/tenant-service");
const B = await import("../../src/core/businesses/business-service");
const M = await import("../../src/core/permissions/membership-service");
const I = await import("../../src/core/permissions/invitation-service");
const { accountStatusOf } = await import("../../src/app/admin/admin-ui");

const basics = (name: string) => ({ name, country: "AE", currency: "AED", financialYearStartMonth: 1 }) as never;
const sql = () => getSystemSqlite();

type AuditRow = { action: string; target_id: string; actor_kind: string; metadata_json: string | null };
function audits(action: string, targetId: string) {
  return (sql().prepare(`SELECT * FROM audit_events WHERE action = ? AND target_id = ? ORDER BY at`).all(action, targetId) as AuditRow[])
    .map((row) => ({ ...row, metadata: row.metadata_json ? (JSON.parse(row.metadata_json) as Record<string, unknown>) : null }));
}
function userRow(id: string) {
  return sql().prepare(`SELECT * FROM "user" WHERE id = ?`).get(id) as
    | { email: string; name: string; invite_sent_at: string | null; account_features_json: string | null }
    | undefined;
}
function statusOf(id: string) {
  const row = T.listTenantsWithStats().find((r) => r.id === id);
  assert.ok(row, "listed as an account");
  return accountStatusOf(row);
}

const sa = await createRootSuperAdmin({ name: "Root", email: "root@setup.test", password: "password123", setupKey: "admin-account-setup-key" });

test("create: no password and no invite reads as Not invited; email normalised and unique", async () => {
  const created = await T.createTenantAccount({ name: "Mixed Case", email: "  Mixed.Case@Setup.TEST ", plan: "trial", trialDays: 7 }, sa.userId);
  assert.equal(created.email, "mixed.case@setup.test");
  assert.equal(created.invite, undefined, "nothing is emailed");
  assert.equal(I.userHasPassword(created.id), false);
  assert.equal(userRow(created.id)?.invite_sent_at, null);
  const row = T.listTenantsWithStats().find((r) => r.id === created.id)!;
  assert.equal(row.invited, true);
  assert.equal(row.inviteSent, false);
  assert.equal(statusOf(created.id), "not_invited");
  const details = T.getTenantDetails(created.id)!;
  assert.equal(details.user.inviteSent, false);
  assert.equal(details.user.features["email.send_documents"], true, "default features");
  // The trial plan's modules leave payroll out; nothing here belongs to payroll, so every feature is on.
  assert.ok(Object.values(details.user.features).every(Boolean));

  const [event] = audits("account.created", created.id);
  assert.equal(event.metadata?.plan, "trial");
  assert.equal(event.metadata?.invite, false);

  await assert.rejects(T.createTenantAccount({ name: "Dup", email: "MIXED.case@setup.test" }, sa.userId), /DUPLICATE_EMAIL/);
  // A legacy row stored with capitals still counts as taken.
  sql().prepare(`UPDATE "user" SET email = ? WHERE id = ?`).run("Legacy.Caps@Setup.test", created.id);
  await assert.rejects(T.createTenantAccount({ name: "Dup", email: "legacy.caps@setup.test" }, sa.userId), /DUPLICATE_EMAIL/);
  sql().prepare(`UPDATE "user" SET email = ? WHERE id = ?`).run("mixed.case@setup.test", created.id);
});

test("invites: sending sets invite_sent_at and the status becomes Invited; a password makes it Active", async () => {
  const created = await T.createTenantAccount({ name: "Invite Me", email: "invite.me@setup.test" }, sa.userId);
  assert.equal(statusOf(created.id), "not_invited");
  const sent = await T.resendAccountInvite(created.id, sa.userId);
  assert.equal(sent.emailSent, false, "no mailbox in tests: the link is handed back to copy");
  assert.match(sent.link, /\/accept-invite\?token=/);
  assert.ok(userRow(created.id)?.invite_sent_at, "invite_sent_at is set");
  assert.equal(statusOf(created.id), "invited");
  assert.equal(T.getTenantDetails(created.id)!.user.inviteSent, true);
  assert.equal(audits("account.invite_sent", created.id).length, 1);

  // Created with an invite (the service option scripts use).
  const withInvite = await T.createTenantAccount({ name: "Invited At Create", email: "at.create@setup.test", sendInvite: true }, sa.userId);
  assert.ok(userRow(withInvite.id)?.invite_sent_at);
  assert.equal(statusOf(withInvite.id), "invited");

  await T.resetTenantPassword(created.id, "password123", sa.userId);
  assert.equal(statusOf(created.id), "active");
  await assert.rejects(T.resendAccountInvite(created.id, sa.userId), /already set their password/);
  await assert.rejects(T.resendAccountInvite(withInvite.id, withInvite.id), /PERMISSION_DENIED/);
});

test("features: only overrides are stored, only changed keys are audited, no-op writes nothing", async () => {
  const acct = await T.createTenantAccount({ name: "Features", email: "features@setup.test", password: "password123" }, sa.userId);
  const result = T.updateAccountFeatures(
    acct.id,
    { "email.send_documents": false, "pdf.print_fields": true, "made.up.feature": false },
    sa.userId,
  );
  assert.equal(result.changed, true);
  assert.equal(userRow(acct.id)?.account_features_json, JSON.stringify({ "email.send_documents": false }));
  let events = audits("account.features_changed", acct.id);
  assert.equal(events.length, 1);
  assert.equal(events[0].actor_kind, "platform_admin");
  assert.deepEqual(events[0].metadata, {
    targetEmail: "features@setup.test",
    from: { "email.send_documents": true },
    to: { "email.send_documents": false },
  });
  assert.equal(T.getTenantDetails(acct.id)!.user.features["email.send_documents"], false);

  // Same values again (and an unknown key only): nothing written, nothing audited.
  assert.equal(T.updateAccountFeatures(acct.id, { "email.send_documents": false }, sa.userId).changed, false);
  assert.equal(T.updateAccountFeatures(acct.id, { "made.up.feature": true }, sa.userId).changed, false);
  assert.equal(T.updateAccountFeatures(acct.id, {}, sa.userId).changed, false);
  assert.equal(audits("account.features_changed", acct.id).length, 1);

  // Stored JSON with junk (unknown keys, non-boolean values) reads as the valid part and is cleaned on the next change.
  sql().prepare(`UPDATE "user" SET account_features_json = ? WHERE id = ?`)
    .run(JSON.stringify({ bogus: true, "email.send_documents": false, "pdf.print_fields": "no" }), acct.id);
  assert.equal(T.updateAccountFeatures(acct.id, { "email.send_documents": false }, sa.userId).changed, false);
  assert.equal(T.getTenantDetails(acct.id)!.user.features["pdf.print_fields"], true);
  T.updateAccountFeatures(acct.id, { "pdf.advanced_editor": false }, sa.userId);
  assert.deepEqual(JSON.parse(userRow(acct.id)!.account_features_json!), { "email.send_documents": false, "pdf.advanced_editor": false });
  events = audits("account.features_changed", acct.id);
  assert.deepEqual(events.at(-1)!.metadata!.to, { "pdf.advanced_editor": false }, "only the changed key");

  // Back to the defaults stores null.
  T.updateAccountFeatures(acct.id, { "email.send_documents": true, "pdf.advanced_editor": true }, sa.userId);
  assert.equal(userRow(acct.id)?.account_features_json, null);

  // A feature of a module the account doesn't have reads off; its own setting is kept.
  T.updateTenantModules(acct.id, ["sales", "banking"], sa.userId);
  assert.equal(T.getTenantDetails(acct.id)!.user.features["purchases.bill_scanning"], false);
  assert.equal(userRow(acct.id)?.account_features_json, null);
  T.updateTenantModules(acct.id, [...(await import("../../src/core/permissions/module-access")).moduleKeys], sa.userId);
  assert.equal(T.getTenantDetails(acct.id)!.user.features["purchases.bill_scanning"], true);

  // Editable on any plan, not just Custom.
  T.updateAccountPlan(acct.id, { planKey: "solo" }, sa.userId);
  assert.equal(T.updateAccountFeatures(acct.id, { "pdf.print_fields": false }, sa.userId).changed, true);

  // Refusals: not a platform admin, a platform admin's row, a team member.
  assert.throws(() => T.updateAccountFeatures(acct.id, { "pdf.print_fields": true }, acct.id), /PERMISSION_DENIED/);
  assert.throws(() => T.updateAccountFeatures(sa.userId, { "pdf.print_fields": false }, sa.userId), /platform admin/i);
  const biz = B.createBusiness(basics("Features LLC"), acct.id);
  const staff = await M.createAndAddBusinessUser(biz.id, acct.id, { name: "Staff", email: "features.staff@setup.test", password: "password123", role: "standard", modules: ["sales"] });
  assert.throws(() => T.updateAccountFeatures(staff.userId, { "pdf.print_fields": false }, sa.userId), /team member/);
});

test("edit owner: name and email, unique email, old links die, platform admins refused", async () => {
  const other = await T.createTenantAccount({ name: "Other", email: "other@setup.test", password: "password123" }, sa.userId);
  const owner = await T.createTenantAccount({ name: "Old Name", email: "old@setup.test" }, sa.userId);
  const invite = await T.resendAccountInvite(owner.id, sa.userId);
  const token = new URL(invite.link).searchParams.get("token")!;
  assert.equal(I.verifyInvitationToken(token).valid, true);

  // Nothing changed: no write, no audit (email compared case-insensitively).
  assert.equal(T.updateAccountOwner(owner.id, { name: "Old Name", email: " OLD@setup.test " }, sa.userId).changed, false);
  assert.equal(audits("account.owner_updated", owner.id).length, 0);

  // Name only: invite still works and the status stays Invited.
  T.updateAccountOwner(owner.id, { name: "  New Name ", email: "old@setup.test" }, sa.userId);
  assert.equal(userRow(owner.id)?.name, "New Name");
  let [event] = audits("account.owner_updated", owner.id);
  assert.deepEqual(event.metadata, { targetEmail: "old@setup.test", from: { name: "Old Name" }, to: { name: "New Name" } });
  assert.equal(I.verifyInvitationToken(token).valid, true);
  assert.equal(statusOf(owner.id), "invited");

  // Duplicate email (any case) refused; nothing changes.
  assert.throws(() => T.updateAccountOwner(owner.id, { name: "New Name", email: "OTHER@Setup.test" }, sa.userId), /DUPLICATE_EMAIL/);
  assert.throws(() => T.updateAccountOwner(owner.id, { name: "New Name", email: "root@setup.test" }, sa.userId), /DUPLICATE_EMAIL/);
  assert.throws(() => T.updateAccountOwner(owner.id, { name: "New Name", email: "not-an-email" }, sa.userId));
  assert.throws(() => T.updateAccountOwner(owner.id, { name: "N", email: "fine@setup.test" }, sa.userId));
  assert.equal(userRow(owner.id)?.email, "old@setup.test");

  // Email change: stored normalised, invite links to the old address stop working, back to Not invited.
  T.updateAccountOwner(owner.id, { name: "New Name", email: " New.Address@Setup.TEST" }, sa.userId);
  assert.equal(userRow(owner.id)?.email, "new.address@setup.test");
  assert.equal(I.verifyInvitationToken(token).valid, false, "the old invite link is dead");
  assert.equal(userRow(owner.id)?.invite_sent_at, null);
  assert.equal(statusOf(owner.id), "not_invited");
  event = audits("account.owner_updated", owner.id).at(-1)!;
  assert.deepEqual(event.metadata, {
    targetEmail: "new.address@setup.test",
    from: { email: "old@setup.test" },
    to: { email: "new.address@setup.test" },
    signInLinksRevoked: true,
    sessionsRevoked: true,
  });

  // An account with a password: its reset link dies too, it stays Active and can still be found by the new email.
  const { token: resetToken } = I.createPasswordResetToken("other@setup.test");
  assert.equal(I.verifyPasswordResetToken(resetToken).valid, true);
  const signedIn = new Date();
  sql().prepare(`INSERT INTO session (id, expiresAt, token, createdAt, updatedAt, userId) VALUES (?, ?, ?, ?, ?, ?)`)
    .run("other-session", signedIn.getTime() + 86_400_000, "other-session-token", signedIn.getTime(), signedIn.getTime(), other.id);
  T.updateAccountOwner(other.id, { name: "Other renamed", email: "other@setup.test" }, sa.userId);
  assert.equal((sql().prepare(`SELECT COUNT(*) AS n FROM session WHERE userId = ?`).get(other.id) as { n: number }).n, 1, "a name change keeps them signed in");
  T.updateAccountOwner(other.id, { name: "Other", email: "other.new@setup.test" }, sa.userId);
  assert.equal(I.verifyPasswordResetToken(resetToken).valid, false);
  assert.equal((sql().prepare(`SELECT COUNT(*) AS n FROM session WHERE userId = ?`).get(other.id) as { n: number }).n, 0, "an email change signs them out");
  assert.equal(statusOf(other.id), "active");
  const credential = sql().prepare(`SELECT accountId FROM account WHERE userId = ?`).get(other.id) as { accountId: string };
  assert.equal(credential.accountId, other.id, "the credential row is keyed by user id, not email");

  // Refusals.
  assert.throws(() => T.updateAccountOwner(sa.userId, { name: "Root", email: "root2@setup.test" }, sa.userId), /admins page/);
  assert.throws(() => T.updateAccountOwner(owner.id, { name: "Hacker", email: "hacker@setup.test" }, other.id), /PERMISSION_DENIED/);
});

test("delete account: refused while it owns a business; removes it and its orphaned team, keeps shared users", async () => {
  const owner = await T.createTenantAccount({ name: "Leaving", email: "leaving@setup.test", password: "password123", maxBusinesses: 5, maxUsers: 20 }, sa.userId);
  const neighbour = await T.createTenantAccount({ name: "Neighbour", email: "neighbour@setup.test", password: "password123" }, sa.userId);
  const main = B.createBusiness(basics("Leaving Main"), owner.id);
  const second = B.createBusiness(basics("Leaving Second"), owner.id);
  const neighbourBiz = B.createBusiness(basics("Neighbour LLC"), neighbour.id);

  const staff = await M.createAndAddBusinessUser(main.id, owner.id, { name: "Staff", email: "leaving.staff@setup.test", password: "password123", role: "standard", modules: ["sales"] });
  const subAdmin = await M.createAndAddBusinessUser(main.id, owner.id, { name: "Sub Admin", email: "leaving.sub@setup.test", password: "password123", role: "administrator" });
  // Created by the sub-admin, not the owner: still part of this account's team.
  const grandchild = await M.createAndAddBusinessUser(main.id, subAdmin.userId, { name: "Grandchild", email: "leaving.grand@setup.test", password: "password123", role: "standard", modules: ["sales"] });
  // Created by the owner but also works for the neighbour: kept.
  const shared = await M.createAndAddBusinessUser(main.id, owner.id, { name: "Shared", email: "leaving.shared@setup.test", password: "password123", role: "standard", modules: ["sales"] });
  await M.inviteBusinessUser(neighbourBiz.id, neighbour.id, { email: "leaving.shared@setup.test", role: "standard", modules: ["sales"], sendEmail: false });
  // A user the neighbour created (never touched).
  const neighbourStaff = await M.createAndAddBusinessUser(neighbourBiz.id, neighbour.id, { name: "N Staff", email: "neighbour.staff@setup.test", password: "password123", role: "standard", modules: ["sales"] });

  assert.throws(() => T.deleteAccount(owner.id, "leaving@setup.test", sa.userId), /still owns 2 businesses\. Delete them permanently first/);
  B.deleteBusiness(second.id, sa.userId);
  B.archiveBusiness(main.id, owner.id);
  assert.throws(() => T.deleteAccount(owner.id, "leaving@setup.test", sa.userId), /still owns 2 businesses \(1 deleted, kept for restore\)/, "archived and deleted-but-kept still count");
  T.purgeDeletedBusiness(second.id, "Leaving Second", sa.userId);
  assert.throws(() => T.deleteAccount(owner.id, "leaving@setup.test", sa.userId), /still owns 1 business\. Delete it permanently first/, "archived still counts");
  B.deleteBusiness(main.id, sa.userId);
  T.purgeDeletedBusiness(main.id, "Leaving Main", sa.userId);

  // Confirmation and permission refusals.
  assert.throws(() => T.deleteAccount(owner.id, "someone@setup.test", sa.userId), /Type the account's email/);
  assert.throws(() => T.deleteAccount(owner.id, "leaving@setup.test", neighbour.id), /PERMISSION_DENIED/);
  assert.throws(() => T.deleteAccount(sa.userId, "root@setup.test", sa.userId), /your own account/);
  assert.throws(() => T.deleteAccount(neighbourStaff.userId, "neighbour.staff@setup.test", sa.userId), /team member/);
  assert.ok(userRow(owner.id), "nothing deleted by a refused call");

  // Sessions and credentials go with the user rows.
  const now = Date.now();
  sql().prepare(`INSERT INTO session (id, expiresAt, token, createdAt, updatedAt, userId) VALUES (?, ?, ?, ?, ?, ?)`)
    .run("leaving-session", now + 3_600_000, "leaving-session-token", now, now, owner.id);
  const reset = I.createPasswordResetToken("leaving.staff@setup.test");

  const result = T.deleteAccount(owner.id, "  LEAVING@setup.test ", sa.userId);
  assert.equal(result.teamUsersRemoved, 3);
  for (const id of [owner.id, staff.userId, subAdmin.userId, grandchild.userId]) assert.equal(userRow(id), undefined);
  assert.ok(userRow(shared.userId), "a user who still belongs to another business is kept");
  assert.ok(userRow(neighbourStaff.userId));
  assert.ok(userRow(neighbour.id));
  assert.equal((sql().prepare(`SELECT COUNT(*) n FROM session WHERE userId = ?`).get(owner.id) as { n: number }).n, 0);
  assert.equal((sql().prepare(`SELECT COUNT(*) n FROM account WHERE userId = ?`).get(owner.id) as { n: number }).n, 0);
  assert.equal(I.verifyPasswordResetToken(reset.token).valid, false);
  assert.ok(!T.listTenantsWithStats().some((r) => r.id === owner.id));

  const [event] = audits("account.deleted", owner.id);
  assert.equal(event.actor_kind, "platform_admin");
  assert.equal(event.metadata?.targetEmail, "leaving@setup.test");
  assert.equal(event.metadata?.teamUsersRemoved, 3);
  assert.deepEqual(
    [...(event.metadata?.teamUserEmails as string[])].sort(),
    ["leaving.grand@setup.test", "leaving.staff@setup.test", "leaving.sub@setup.test"],
  );
});

test("delete account: a legacy business without an owner blocks it when the account is its first administrator", async () => {
  const owner = await T.createTenantAccount({ name: "Legacy", email: "legacy@setup.test", password: "password123" }, sa.userId);
  const biz = B.createBusiness(basics("Legacy Co"), owner.id);
  sql().prepare(`UPDATE businesses SET owner_user_id = NULL WHERE id = ?`).run(biz.id);
  assert.throws(() => T.deleteAccount(owner.id, "legacy@setup.test", sa.userId), /still owns 1 business/);
  // A deleted business is kept for restore, so it still blocks until purged.
  sql().prepare(`UPDATE businesses SET status = 'trash' WHERE id = ?`).run(biz.id);
  assert.throws(() => T.deleteAccount(owner.id, "legacy@setup.test", sa.userId), /1 deleted, kept for restore/);
  T.purgeDeletedBusiness(biz.id, "Legacy Co", sa.userId);
  assert.equal(T.deleteAccount(owner.id, "legacy@setup.test", sa.userId).teamUsersRemoved, 0);
});
