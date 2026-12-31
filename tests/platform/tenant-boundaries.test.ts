import test from "node:test";
import { withApprovals } from "../support/approvals";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

Object.assign(process.env, {
  ERP_DATA_DIR: mkdtempSync(path.join(tmpdir(), "tenant-boundaries-")),
  BETTER_AUTH_SECRET: "tenant-boundaries-secret-tenant-boundaries-secret-0123456789",
  SETUP_KEY: "tenant-boundaries-key",
  NODE_ENV: "test",
});

const { getSystemSqlite } = await import("../../src/core/db/system");
const { createRootSuperAdmin } = await import("../../src/core/auth/setup-service");
const T = await import("../../src/core/admin/tenant-service");
const B = await import("../../src/core/businesses/business-service");
const M = await import("../../src/core/permissions/membership-service");
const P = await import("../../src/core/permissions/permissions");
const I = await import("../../src/core/permissions/invitation-service");
const A = await import("../../src/core/admin/platform-admin-service");
const E = await import("../../src/core/admin/platform-email-service");
const Store = await import("../../src/modules/email/platform-email-store");
const Presets = await import("../../src/core/permissions/permission-presets");

const basics = (name: string) => ({ name, country: "AE", currency: "AED", financialYearStartMonth: 1 }) as never;

test("Tenant boundaries: business creation, suspension, archive, module limits, multi-business invites", async (t) => {
  const sa = await createRootSuperAdmin({ name: "Root", email: "root@x.test", password: "password123", setupKey: "tenant-boundaries-key" });
  const t1 = await T.createTenantAccount({ name: "Tenant One", email: "t1@x.test", password: "password123", maxBusinesses: 3, maxUsers: 10 }, sa.userId);
  const t2 = await T.createTenantAccount({ name: "Tenant Two", email: "t2@x.test", password: "password123", maxBusinesses: 2, maxUsers: 5 }, sa.userId);
  const b1 = B.createBusiness(basics("T1 Main"), t1.id);
  const b1b = B.createBusiness(basics("T1 Branch"), t1.id);
  const b1c = B.createBusiness(basics("T1 Third"), t1.id);
  const b2 = B.createBusiness(basics("T2 Main"), t2.id);
  const staff = await M.createAndAddBusinessUser(b1.id, t1.id, { name: "Staff", email: "staff@x.test", password: "password123", role: "standard", modules: ["sales", "payroll"] });
  const subAdmin = await M.createAndAddBusinessUser(b1.id, t1.id, { name: "Sub Admin", email: "sub@x.test", password: "password123", role: "administrator" });

  await t.test("schema v8 adds allowed_modules_json", () => {
    const cols = (getSystemSqlite().prepare(`PRAGMA table_info("user")`).all() as { name: string }[]).map((c) => c.name);
    assert.ok(cols.includes("allowed_modules_json"));
  });

  await t.test("team members cannot create or import businesses; owners and platform admin can", () => {
    assert.throws(() => B.createBusiness(basics("Side"), staff.userId), /Only the account owner/);
    assert.throws(() => B.createBusiness(basics("Side"), subAdmin.userId), /Only the account owner/);
    assert.throws(() => B.assertBusinessQuota(staff.userId), /Only the account owner/);
    assert.doesNotThrow(() => B.assertBusinessQuota(sa.userId));
    const row = getSystemSqlite().prepare("select is_tenant_admin from user where id=?").get(staff.userId) as { is_tenant_admin: number };
    assert.equal(row.is_tenant_admin, 0, "a failed attempt must not promote the user");
  });

  await t.test("platform admin's own account is listed first, flagged, and not counted as a client", () => {
    const rows = T.listTenantsWithStats();
    assert.equal(rows[0].email, "root@x.test");
    assert.equal(rows[0].isSuperAdmin, true);
    assert.equal(rows[0].plan.readOnly, false);
    assert.ok(rows.some((r) => r.email === "t1@x.test" && !r.isSuperAdmin));
    assert.equal(T.getAdminOverviewStats().clientTenantsCount, rows.filter((r) => !r.isSuperAdmin).length);
  });

  await t.test("suspending an account locks its whole team out of its businesses", async () => {
    T.toggleTenantSuspension(t1.id, "suspended", sa.userId);
    const staffAccess = P.getBusinessAccess(b1.id, staff.userId);
    assert.equal(staffAccess?.business.status, "suspended");
    assert.equal(staffAccess?.ownerSuspended, true);
    assert.equal(P.hasActionPermission(b1.id, staff.userId, "sales", "create"), false);
    assert.equal(P.hasActionPermission(b1.id, staff.userId, "sales", "view"), false);
    await assert.rejects(M.inviteBusinessUser(b1.id, subAdmin.userId, { email: "late@x.test", sendEmail: false }), /BUSINESS_SUSPENDED/);
    assert.equal(P.hasActionPermission(b1.id, sa.userId, "sales", "create"), true, "platform admin keeps access");
    T.toggleTenantSuspension(t1.id, "active", sa.userId);
    assert.equal(P.hasActionPermission(b1.id, staff.userId, "sales", "create"), true);
  });

  await t.test("a suspended business refuses rename, archive and team changes", async () => {
    getSystemSqlite().prepare("update businesses set status='suspended' where id=?").run(b1c.id);
    assert.throws(() => B.renameBusiness(b1c.id, t1.id, "Renamed"), /BUSINESS_SUSPENDED/);
    assert.throws(() => B.archiveBusiness(b1c.id, t1.id), /BUSINESS_SUSPENDED/);
    await assert.rejects(M.inviteBusinessUser(b1c.id, t1.id, { email: "x1@x.test", sendEmail: false }), /BUSINESS_SUSPENDED/);
    assert.doesNotThrow(() => B.renameBusiness(b1c.id, sa.userId, "Renamed by admin"));
    getSystemSqlite().prepare("update businesses set status='active' where id=?").run(b1c.id);
  });

  // Changed with audit fix 1: owners can now see and unarchive their archived businesses
  // (before, only the platform admin could, and the owner lost track of them).
  await t.test("only the owner (or the platform admin) archives and unarchives", () => {
    assert.throws(() => B.archiveBusiness(b1.id, subAdmin.userId), /Only the business owner/);
    B.archiveBusiness(b1c.id, t1.id);
    assert.equal(P.getBusinessAccess(b1c.id, t1.id), null);
    assert.deepEqual(B.listArchivedBusinessesForOwner(t1.id).map((b) => b.id), [b1c.id]);
    assert.throws(() => B.unarchiveBusiness(b1c.id, subAdmin.userId), /Only the business owner/);
    assert.throws(() => B.unarchiveBusiness(b1c.id, t2.id), /Only the business owner/);
    B.unarchiveBusiness(b1c.id, t1.id);
    assert.ok(P.getBusinessAccess(b1c.id, t1.id));
    B.archiveBusiness(b1c.id, t1.id);
    B.unarchiveBusiness(b1c.id, sa.userId);
    assert.ok(P.getBusinessAccess(b1c.id, t1.id));
  });

  await t.test("module limits apply to owners, admins and staff; settings always stays", () => {
    T.updateTenantModules(t1.id, ["sales", "purchases"], sa.userId);
    const owner = P.getBusinessAccess(b1.id, t1.id)!;
    assert.deepEqual(owner.modules, ["sales", "purchases", "settings"]);
    assert.deepEqual(owner.capabilities.payroll, []);
    assert.equal(P.hasActionPermission(b1.id, t1.id, "payroll", "view"), false);
    assert.equal(P.hasActionPermission(b1.id, subAdmin.userId, "payroll", "view"), false);
    assert.equal(P.hasActionPermission(b1.id, staff.userId, "payroll", "view"), false);
    assert.equal(P.hasActionPermission(b1.id, staff.userId, "sales", "create"), true);
    assert.equal(P.hasActionPermission(b1.id, t1.id, "settings", "edit"), true);
    // other tenants are unaffected
    assert.equal(P.hasActionPermission(b2.id, t2.id, "payroll", "view"), true);
    assert.equal(T.getTenantDetails(t1.id)?.user.allowedModules?.length, 3);
    // selecting everything clears the limit
    T.updateTenantModules(t1.id, [...P.moduleKeys], sa.userId);
    assert.equal(T.getTenantDetails(t1.id)?.user.allowedModules, null);
    assert.equal(P.hasActionPermission(b1.id, t1.id, "payroll", "view"), true);
    assert.throws(() => T.updateTenantModules(t1.id, ["sales"], t1.id), /PERMISSION_DENIED/);
  });

  await t.test("modules can be limited when the account is created", async () => {
    const t3 = await T.createTenantAccount({ name: "Car Co", email: "car@x.test", password: "password123", maxBusinesses: 1, maxUsers: 2, modules: ["sales", "inventory"] }, sa.userId);
    const b3 = B.createBusiness(basics("Cars"), t3.id);
    assert.deepEqual(P.getBusinessAccess(b3.id, t3.id)!.modules, ["sales", "inventory", "settings"]);
  });

  await t.test("a new team member can be given several businesses of the same account", async () => {
    const choices = M.listAccountBusinessesForInvite(b1.id, t1.id).map((b) => b.id);
    assert.deepEqual(new Set(choices), new Set([b1.id, b1b.id, b1c.id]));
    assert.equal(choices[0], b1.id, "current business is listed first");
    const res = await M.inviteBusinessUser(b1.id, t1.id, { email: "multi@x.test", role: "standard", modules: ["sales"], sendEmail: false, businessIds: [b1b.id] });
    assert.ok(P.getBusinessAccess(b1.id, res.userId));
    assert.ok(P.getBusinessAccess(b1b.id, res.userId));
    assert.equal(P.getBusinessAccess(b1c.id, res.userId), null, "unticked business stays hidden");
    assert.deepEqual(P.getBusinessAccess(b1b.id, res.userId)!.modules, ["sales"]);
  });

  await t.test("businesses of another account cannot be granted", async () => {
    await assert.rejects(
      M.inviteBusinessUser(b1.id, t1.id, { email: "sneak@x.test", sendEmail: false, businessIds: [b2.id] }),
      /only give access to businesses you administer/,
    );
    const created = getSystemSqlite().prepare("select 1 from user where email='sneak@x.test'").get();
    assert.equal(created, undefined, "nothing is created when a business is refused");
  });

  // Changed with audit fix 10: the reply no longer reveals that the email belongs to a
  // platform admin (it used to throw "can't be added"); the admin is still never added.
  await t.test("the platform admin's email is never added to a business, and the reply doesn't say why", async () => {
    const res = await M.inviteBusinessUser(b2.id, t2.id, { email: "root@x.test", sendEmail: false });
    assert.equal(res.status, "invited");
    assert.ok(!res.inviteUrl?.includes("token="));
    assert.equal(P.getBusinessAccess(b2.id, sa.userId)?.membership.id.startsWith("super-admin-"), true, "no membership row");
    const memberships = getSystemSqlite().prepare("select count(*) n from business_memberships where user_id=?").get(sa.userId) as { n: number };
    assert.equal(memberships.n, 0);
  });

  await t.test("new account by invite: no password until they accept the link", async () => {
    const created = await T.createTenantAccount({ name: "Invitee", email: "invitee@x.test", sendInvite: true, maxBusinesses: 1, maxUsers: 1 }, sa.userId);
    assert.ok(created.invite?.link.includes("/accept-invite?token="));
    assert.equal(created.invite?.emailSent, false, "no mailbox in tests, so the link is handed back");
    const row = T.listTenantsWithStats().find((r) => r.email === "invitee@x.test");
    assert.equal(row?.invited, true);
    const token = new URL(created.invite!.link).searchParams.get("token")!;
    const check = I.verifyInvitationToken(token);
    assert.equal(check.valid, true);
    assert.equal(check.data?.businessId, null);
    await I.completeInvitation(token, "Invitee Owner", "password123");
    assert.equal(T.listTenantsWithStats().find((r) => r.email === "invitee@x.test")?.invited, false);
    assert.equal(I.verifyInvitationToken(token).valid, false, "the link works once");
    // Since system v13 an account can be created with neither: it is "Not invited" until an invite goes out.
    const bare = await T.createTenantAccount({ name: "No pw", email: "nopw@x.test", sendInvite: false }, sa.userId);
    const bareRow = T.listTenantsWithStats().find((r) => r.id === bare.id);
    assert.equal(bareRow?.invited, true);
    assert.equal(bareRow?.inviteSent, false);
    await assert.rejects(T.createTenantAccount({ name: "Short pw", email: "shortpw@x.test", password: "short" }, sa.userId), /at least 8/);
  });

  await t.test("platform admin can email a reset link or resend an invite", async () => {
    const reset = await T.sendAccountPasswordReset(t2.id, sa.userId);
    assert.equal(reset.kind, "reset");
    assert.ok(reset.link.includes("/reset-password?token="));
    await assert.rejects(T.sendAccountPasswordReset(t2.id, t1.id), /PERMISSION_DENIED/);
  });

  await t.test("platform admins: add new, promote existing, never remove the last one or yourself", async () => {
    const invited = await A.addPlatformAdmin({ name: "Ops Person", email: "ops@x.test" }, sa.userId);
    assert.equal(invited.promoted, false);
    const promoted = await A.addPlatformAdmin({ name: "Tenant Two", email: "t2@x.test" }, sa.userId);
    assert.equal(promoted.promoted, true);
    assert.equal(A.listPlatformAdmins().length, 3);
    assert.ok(T.listTenantsWithStats().some((r) => r.email === "t2@x.test" && r.isSuperAdmin), "admins are listed as their own account, flagged");
    await assert.rejects(A.addPlatformAdmin({ name: "x", email: "y@x.test" }, t1.id), /PERMISSION_DENIED/);
    assert.throws(() => A.removePlatformAdmin(sa.userId, sa.userId), /your own/);
    A.removePlatformAdmin(promoted.id, sa.userId);
    A.removePlatformAdmin(invited.id, sa.userId);
    assert.equal(A.listPlatformAdmins().length, 1);
    assert.ok(T.listTenantsWithStats().some((r) => r.email === "t2@x.test" && !r.isSuperAdmin), "demoted owner is a client account again");
  });

  await t.test("platform email: saved sealed, password never returned, off means not used", () => {
    assert.throws(() => E.savePlatformEmail({ smtpHost: "smtp.example.com", smtpPort: 587, smtpSecure: false, senderName: "UAE Manager", senderEmail: "no-reply@example.com", smtpPass: "pw" }, t1.id), /PERMISSION_DENIED/);
    const view = E.savePlatformEmail(
      { providerId: "other", smtpHost: "smtp.example.com", smtpPort: 587, smtpSecure: false, smtpUser: "no-reply@example.com", smtpPass: "s3cret-pass", senderName: "UAE Manager", senderEmail: "no-reply@example.com", isActive: true },
      sa.userId,
    );
    assert.equal(view.hasPassword, true);
    assert.ok(!JSON.stringify(view).includes("s3cret-pass"));
    const raw = getSystemSqlite().prepare("select value from platform_settings where key='email'").get() as { value: string };
    assert.ok(!raw.value.includes("s3cret-pass"), "stored sealed");
    assert.equal(Store.getPlatformSmtpConfig()?.smtpPass, "s3cret-pass");
    // saving again without a password (same server) keeps the old one
    E.savePlatformEmail({ smtpHost: "smtp.example.com", smtpPort: 587, smtpSecure: false, smtpUser: "no-reply@example.com", senderName: "UAE Manager", senderEmail: "no-reply@example.com", isActive: false }, sa.userId);
    assert.equal(Store.getPlatformSmtpConfig(), null, "switched off");
    assert.equal(E.getPlatformEmailView().hasPassword, true);
  });

  await t.test("switching a user to Administrator and back keeps their Standard permissions", () => withApprovals(() => {
    const member = M.listBusinessUsers(b1.id, t1.id).find((r) => r.user.id === staff.userId)!;
    M.updateMembership(b1.id, t1.id, member.membership.id, "standard", { sales: ["view", "create"], banking: ["view"] }, true);
    M.updateMembership(b1.id, t1.id, member.membership.id, "administrator", [...P.moduleKeys]);
    const asAdmin = M.listBusinessUsers(b1.id, t1.id).find((r) => r.user.id === staff.userId)!;
    assert.equal(asAdmin.membership.role, "administrator");
    assert.deepEqual(asAdmin.standardCapabilities.sales, ["view", "create"]);
    assert.equal(asAdmin.standardRequiresApproval, true);
    assert.equal(P.hasActionPermission(b1.id, staff.userId, "payroll", "post"), true, "admins still get everything");
    assert.equal(P.getBusinessAccess(b1.id, staff.userId)?.requiresApproval, false, "admins never need approval");
    // switch back with the kept permissions
    M.updateMembership(b1.id, t1.id, member.membership.id, "standard", asAdmin.standardCapabilities, asAdmin.standardRequiresApproval);
    assert.equal(P.hasActionPermission(b1.id, staff.userId, "sales", "create"), true);
    assert.equal(P.hasActionPermission(b1.id, staff.userId, "sales", "delete"), false);
    assert.equal(P.getBusinessAccess(b1.id, staff.userId)?.requiresApproval, true);
  }));

  await t.test("permission presets fill sensible defaults within the allowed modules", () => {
    const all = [...P.moduleKeys];
    const accountant = Presets.capabilitiesForPreset("accountant", all);
    assert.ok(accountant.accounting.includes("post"));
    assert.deepEqual(accountant.payroll, []);
    assert.deepEqual(accountant.einvoicing, ["view", "submit"]);
    const viewOnly = Presets.capabilitiesForPreset("view_only", all);
    assert.deepEqual(viewOnly.sales, ["view", "export"]);
    assert.deepEqual(viewOnly.payroll, []);
    assert.deepEqual(viewOnly.settings, []);
    const hrWithoutPayroll = Presets.capabilitiesForPreset("hr", ["sales", "reports", "settings"]);
    assert.deepEqual(hrWithoutPayroll.payroll, [], "a module the account can't use stays off");
    assert.deepEqual(hrWithoutPayroll.reports, []);
  });
});

test("Audit regressions: account takeover paths, invite links, owner suspension, archive and quota", async (t) => {
  const { auth } = await import("../../src/core/auth/auth");
  const { getBusinessDb } = await import("../../src/core/db/business");
  const signIn = (email: string, password: string) =>
    auth.api.signInEmail({ body: { email, password } }).then(() => true, () => false);

  const root = getSystemSqlite().prepare("select id from user where is_super_admin=1 limit 1").get() as { id: string };
  const ownerA = await T.createTenantAccount({ name: "Owner A", email: "rega@x.test", password: "password123", maxBusinesses: 2, maxUsers: 5 }, root.id);
  const bizA = B.createBusiness(basics("Reg A"), ownerA.id);
  const newOwner = await T.createTenantAccount({ name: "New Owner", email: "newowner@x.test", sendInvite: true, maxBusinesses: 1, maxUsers: 1 }, root.id);

  // Changed with audit fix 5: suspension by a business admin is now per membership, so
  // suspending another account's owner here is allowed and only closes this business.
  await t.test("another account can't get a sign-in link for an account owner, nor suspend their account", async () => {
    const res = await M.inviteBusinessUser(bizA.id, ownerA.id, { email: "newowner@x.test", sendEmail: false });
    assert.ok(!res.inviteUrl?.includes("token="), "setup link for an account owner is email-only");
    assert.throws(() => M.createInvitationLinkForUser(bizA.id, ownerA.id, newOwner.id), /email address/);
    M.toggleUserSuspension(bizA.id, ownerA.id, newOwner.id, "suspended");
    const status = getSystemSqlite().prepare("select status from user where id=?").get(newOwner.id) as { status: string };
    assert.equal(status.status, "active", "their account stays active");
    assert.equal(P.getBusinessAccess(bizA.id, newOwner.id), null, "but this business is closed to them");
    M.toggleUserSuspension(bizA.id, ownerA.id, newOwner.id, "active");
    assert.ok(P.getBusinessAccess(bizA.id, newOwner.id));
  });

  await t.test("set a password works for an invited account and kills its invite link", async () => {
    const token = new URL(newOwner.invite!.link).searchParams.get("token")!;
    await T.resetTenantPassword(newOwner.id, "newpass123", root.id);
    assert.equal(await signIn("newowner@x.test", "newpass123"), true);
    assert.equal(T.listTenantsWithStats().find((r) => r.id === newOwner.id)?.invited, false);
    assert.equal(I.verifyInvitationToken(token).valid, false, "old invite link is revoked");
    await assert.rejects(I.completeInvitation(token, "Hijack", "hijack123"));
  });

  await t.test("an invite link issued before a promotion can't open a platform admin account", async () => {
    const pending = await M.inviteBusinessUser(bizA.id, ownerA.id, { email: "pending@x.test", sendEmail: false });
    const token = new URL(pending.inviteUrl!).searchParams.get("token")!;
    const promoted = await A.addPlatformAdmin({ name: "Pending", email: "pending@x.test" }, root.id);
    assert.equal(promoted.promoted, true);
    assert.ok(promoted.link, "a fresh admin invite is issued because they have no password");
    assert.equal(I.verifyInvitationToken(token).valid, false, "the tenant's old link is dead");
    const resent = await A.resendPlatformAdminInvite(promoted.id, root.id);
    assert.ok(resent.link.includes("/accept-invite"));
    A.removePlatformAdmin(promoted.id, root.id);
  });

  await t.test("an invite link can't overwrite an existing password and works once", async () => {
    const fresh = await M.inviteBusinessUser(bizA.id, ownerA.id, { email: "once@x.test", sendEmail: false });
    const token = new URL(fresh.inviteUrl!).searchParams.get("token")!;
    await I.completeInvitation(token, "Once User", "oncepass1");
    await assert.rejects(I.completeInvitation(token, "Again", "againpass1"));
    assert.equal(await signIn("once@x.test", "oncepass1"), true);
  });

  await t.test("a suspended owner also closes direct database access for the team", async () => {
    const admin = await M.createAndAddBusinessUser(bizA.id, ownerA.id, { name: "Reg Admin", email: "regadmin@x.test", password: "password123", role: "administrator" });
    assert.doesNotThrow(() => getBusinessDb(bizA.id, admin.userId));
    T.toggleTenantSuspension(ownerA.id, "suspended", root.id);
    // React cache() memoises per request; in tests each call recomputes only outside cache, so use a fresh id pair
    assert.throws(() => getBusinessDb(bizA.id, admin.userId), /BUSINESS_SUSPENDED/);
    T.toggleTenantSuspension(ownerA.id, "active", root.id);
  });

  await t.test("legacy business without an owner can only be archived by the platform admin", () => {
    const legacy = B.createBusiness(basics("Legacy"), ownerA.id);
    getSystemSqlite().prepare("update businesses set owner_user_id=NULL where id=?").run(legacy.id);
    assert.throws(() => B.archiveBusiness(legacy.id, ownerA.id), /Only the business owner/);
    B.archiveBusiness(legacy.id, root.id);
  });

  // Reversed with audit fix 1: archiving used to free a slot, so the limit could be bypassed.
  await t.test("archived businesses still count against the business limit", () => {
    const usage = B.getAccountUsage(ownerA.id)!;
    assert.equal(usage.businesses, 1);
    B.archiveBusiness(bizA.id, ownerA.id);
    assert.equal(B.getAccountUsage(ownerA.id)!.businesses, 1);
    assert.equal(B.getAccountUsage(ownerA.id)!.archivedBusinesses, 1);
    B.unarchiveBusiness(bizA.id, ownerA.id);
  });

  await t.test("administrator invites store no Standard permissions; Standard needs a module", async () => {
    const adm = await M.inviteBusinessUser(bizA.id, ownerA.id, { email: "admininv@x.test", role: "administrator", modules: [...P.moduleKeys], sendEmail: false });
    const row = M.listBusinessUsers(bizA.id, ownerA.id).find((r) => r.user.id === adm.userId)!;
    assert.ok(P.moduleKeys.every((m) => row.standardCapabilities[m].length === 0));
    assert.throws(() => M.updateMembership(bizA.id, ownerA.id, row.membership.id, "standard", {}), /at least one module/);
    await assert.rejects(M.inviteBusinessUser(bizA.id, ownerA.id, { email: "nomod@x.test", role: "standard", capabilities: {}, sendEmail: false }), /at least one module/);
  });

  await t.test("the saved SMTP password is never reused for a different server", () => {
    E.savePlatformEmail({ smtpHost: "smtp.example.com", smtpPort: 587, smtpSecure: false, smtpUser: "a@example.com", smtpPass: "pw-1", senderName: "X", senderEmail: "a@example.com", isActive: true }, root.id);
    assert.throws(
      () => E.savePlatformEmail({ smtpHost: "evil.example.net", smtpPort: 587, smtpSecure: false, smtpUser: "a@example.com", senderName: "X", senderEmail: "a@example.com", isActive: true }, root.id),
      /password again/,
    );
    assert.doesNotThrow(() => E.savePlatformEmail({ smtpHost: "smtp.example.com", smtpPort: 587, smtpSecure: false, smtpUser: "a@example.com", senderName: "Y", senderEmail: "a@example.com", isActive: true }, root.id));
  });
});
