import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { z } from "zod";

// Trial accounts (owner decisions 2026-12-18): an account is Full or Trial,
// chosen on New account or the account page, with a length of 2, 5, 10, 15 or
// 30 days from today (Asia/Dubai). A trial has the admin's own limits and no
// document cap; it ends read-only, shows a bar in the app and can be extended
// or made Full. Runs on the isolated data directory from scripts/test-isolation.mjs.
const { getSystemDb, getSystemSqlite } = await import("../../src/core/db/system");
const { users } = await import("../../src/core/db/system-schema");
const Plans = await import("../../src/core/admin/plans");
const T = await import("../../src/core/admin/tenant-service");
const Audit = await import("../../src/core/admin/audit-service");
const Admins = await import("../../src/core/admin/platform-admin-service");
const B = await import("../../src/core/businesses/business-service");
const P = await import("../../src/core/permissions/permissions");
const AccountState = await import("../../src/core/permissions/account-state");
const customers = await import("../../src/modules/customers/customer-service");
const { addDaysIso } = await import("../../src/core/dates");
const { getBusinessDateIso } = await import("../../src/core/format");

const sys = getSystemSqlite();
const basics = (name: string) => ({ name, country: "AE", currency: "AED", financialYearStartMonth: 1 });
const READ_ONLY = /ACCOUNT_READ_ONLY: This account is read-only\./;
const DAY = 86_400_000;

function seedUser(label: string, options: { owner?: boolean; superAdmin?: boolean } = {}) {
  const id = `${label}-${randomUUID().slice(0, 8)}`;
  const now = new Date();
  getSystemDb().insert(users).values({
    id, name: label, email: `${id}@trial-accounts.test`, emailVerified: true, createdAt: now, updatedAt: now,
    isSuperAdmin: Boolean(options.superAdmin), status: "active", maxBusinesses: 3, maxUsers: 10, isTenantAdmin: Boolean(options.owner),
  }).run();
  return id;
}

const platformAdmin = seedUser("platform", { superAdmin: true });
const rowOf = (id: string) => getSystemDb().select().from(users).all().find((u) => u.id === id)!;
const audits = (action: string, targetId: string) =>
  Audit.listAuditEvents({ action, pageSize: 200 }).rows.filter((r) => r.targetId === targetId);
const email = (label: string) => `${label}-${randomUUID().slice(0, 6)}@trial-accounts.test`;
/** Midnight (Dubai) after the last day of a trial of `days` days starting on the Dubai day of `now`. */
const endsAtFor = (days: number, now = Date.now()) =>
  new Date(`${addDaysIso(getBusinessDateIso(new Date(now)), days)}T00:00:00.000+04:00`).toISOString();

async function newAccount(label: string, input: Record<string, unknown> = {}) {
  return T.createTenantAccount({ name: label, email: email(label), maxBusinesses: 4, maxUsers: 6, ...input } as never, platformAdmin);
}

// ------------------------------------------------------------------ helpers and clock

test("trial dates: today is day one; the end is midnight after the last day in Dubai, across Dubai midnight and the year", () => {
  assert.deepEqual([...Plans.TRIAL_LENGTHS], [2, 5, 10, 15, 30]);
  assert.equal(Plans.DEFAULT_TRIAL_DAYS, 15);
  // 18 Dec 23:59:59 in Dubai is 19:59:59 UTC; a second later it is 19 Dec in Dubai.
  assert.equal(Plans.trialLastDayForLength(5, Date.parse("2026-12-18T19:59:59.999Z")), "2026-12-22");
  assert.equal(Plans.trialLastDayForLength(5, Date.parse("2026-12-18T20:00:00.000Z")), "2026-12-23");
  assert.equal(Plans.trialLastDayForLength(2, Date.parse("2026-12-18T00:00:00.000Z")), "2026-12-19");
  assert.equal(Plans.trialLastDayForLength(30, Date.parse("2026-12-18T08:00:00.000Z")), "2027-01-16", "into next year");
  assert.equal(Plans.trialEndsAtForLastDay("2026-12-22"), "2026-12-22T20:00:00.000Z");
  assert.equal(Plans.trialEndsAtForLastDay("2026-12-31"), "2026-12-31T20:00:00.000Z");
  assert.equal(Plans.trialLastDay(Plans.trialEndsAtForLastDay("2027-02-28")), "2027-02-28", "round trip");
  for (const bad of [0, 1, 3, 7, 14, 31, -5, 2.5, Number.NaN]) {
    assert.throws(() => Plans.trialLastDayForLength(bad as never), /A trial lasts/, String(bad));
    assert.equal(Plans.isTrialLength(bad), false);
  }
  assert.equal(Plans.isTrialLength("5"), false, "strings are not lengths");
  assert.equal(Plans.accountTypeOf("trial"), "trial");
  for (const key of ["custom", "solo", null, undefined, "mystery"]) assert.equal(Plans.accountTypeOf(key), "full");
});

test("the bar: days left, last day, ended, read-only; nothing for Full", () => {
  const endsAt = Plans.trialEndsAtForLastDay("2026-12-23"); // 23 Dec 20:00 UTC = 24 Dec 00:00 Dubai
  const at = (iso: string, accountStatus = "trialing") =>
    Plans.resolveAccountState({ planKey: "trial", accountStatus, trialEndsAt: endsAt }, Date.parse(iso));
  assert.equal(Plans.accountBannerText(at("2026-12-19T06:00:00Z")), "Trial account · ends 23 Dec 2026 · 5 days left");
  assert.equal(Plans.accountBannerText(at("2026-12-22T06:00:00Z")), "Trial account · ends 23 Dec 2026 · 2 days left");
  // 22 Dec 20:30 UTC is already 23 Dec in Dubai: the last day.
  assert.equal(Plans.accountBannerText(at("2026-12-22T20:30:00Z")), "Trial account · ends 23 Dec 2026 · Last day");
  assert.equal(Plans.accountBannerText(at("2026-12-23T19:59:59.999Z")), "Trial account · ends 23 Dec 2026 · Last day");
  const ended = at("2026-12-23T20:00:00.000Z");
  assert.deepEqual([ended.readOnly, ended.readOnlyReason, ended.trialDaysLeft], [true, "trial_ended", 0]);
  assert.equal(Plans.accountBannerText(ended), "Trial ended 23 Dec 2026 · read-only");
  assert.equal(Plans.accountReadOnlyMessage(ended), "This account is read-only. Your trial ended on 23 Dec 2026.");
  // The platform admin's switch wins over a running trial.
  assert.equal(Plans.accountBannerText(at("2026-12-19T06:00:00Z", "read_only")), "Read-only");
  assert.equal(Plans.accountBannerText(Plans.resolveAccountState({ planKey: "custom", accountStatus: "active" })), null);
  assert.equal(Plans.accountBannerText(Plans.resolveAccountState({ planKey: "trial", accountStatus: "trialing", trialEndsAt: null })), "Trial account");
  assert.equal(Plans.accountBannerText(Plans.UNRESTRICTED_ACCOUNT), null);
});

// ------------------------------------------------------------------ creating

test("create: Full by default; Trial with each allowed length keeps the limits given; bad lengths refused", async () => {
  const full = await newAccount("full");
  assert.deepEqual([rowOf(full.id).planKey, rowOf(full.id).trialEndsAt, rowOf(full.id).accountStatus], ["custom", null, "active"]);
  assert.deepEqual([full.accountType, full.trialEndsAt], ["full", null]);
  // Full with a stray length is still Full.
  const fullWithDays = await newAccount("full-days", { accountType: "full", trialDays: 5 });
  assert.deepEqual([rowOf(fullWithDays.id).planKey, rowOf(fullWithDays.id).trialEndsAt], ["custom", null]);

  for (const days of Plans.TRIAL_LENGTHS) {
    const before = Date.now();
    const created = await newAccount(`trial-${days}`, { accountType: "trial", trialDays: days });
    const row = rowOf(created.id);
    assert.equal(row.planKey, "trial", `${days}`);
    assert.equal(row.accountStatus, "trialing");
    assert.ok([endsAtFor(days, before), endsAtFor(days)].includes(row.trialEndsAt!), `${days} days: ${row.trialEndsAt}`);
    assert.deepEqual([row.maxBusinesses, row.maxUsers, row.allowedModulesJson], [4, 6, null], "the admin's limits, every module");
    const state = AccountState.accountStateForOwnerId(created.id);
    assert.deepEqual([state.isTrial, state.readOnly, state.trialDaysLeft, state.documentCap], [true, false, days, null]);
    const [event] = audits("account.created", created.id);
    assert.deepEqual([event.metadata?.type, event.metadata?.trialDays, event.metadata?.trialEndsAt], ["trial", days, row.trialEndsAt]);
  }

  const defaulted = await newAccount("trial-default", { accountType: "trial" });
  assert.equal(AccountState.accountStateForOwnerId(defaulted.id).trialDaysLeft, 15, "15 days when no length is given");

  for (const trialDays of [0, 1, 3, 7, 31, 365, -2, 2.5, "5", null]) {
    const address = email("bad");
    await assert.rejects(
      T.createTenantAccount({ name: "Bad Length", email: address, accountType: "trial", trialDays } as never, platformAdmin),
      (err: unknown) => err instanceof z.ZodError,
      `trialDays ${String(trialDays)}`,
    );
    assert.equal(sys.prepare(`SELECT 1 FROM "user" WHERE email = ?`).get(address), undefined, "nothing created");
  }
  await assert.rejects(T.createTenantAccount({ name: "Bad Type", email: email("type"), accountType: "demo" } as never, platformAdmin), z.ZodError);
});

// ------------------------------------------------------------------ the account page

test("an ended trial is read-only for the team, not for the platform admin; extending makes it writable", async () => {
  const account = await newAccount("ending", { accountType: "trial", trialDays: 2 });
  const business = B.createBusiness(basics("Ending Trial LLC"), account.id);
  assert.ok(customers.createCustomer(business.id, account.id, { name: "While open", isActive: true }));
  // Two days from ten days ago: ended.
  T.setAccountType(account.id, { accountType: "trial", trialDays: 2 }, platformAdmin, Date.now() - 10 * DAY);
  const access = P.getBusinessAccess(business.id, account.id)!;
  assert.deepEqual([access.readOnly, access.account.readOnlyReason], [true, "trial_ended"]);
  assert.throws(() => customers.createCustomer(business.id, account.id, { name: "Late", isActive: true }), READ_ONLY);
  assert.match(Plans.accountBannerText(access.account) ?? "", /^Trial ended \d{2} \w{3} \d{4} · read-only$/);

  // The platform admin is never held back.
  const adminAccess = P.getBusinessAccess(business.id, platformAdmin)!;
  assert.equal(adminAccess.readOnly, false);
  assert.ok(customers.createCustomer(business.id, platformAdmin, { name: "By admin", isActive: true }));

  // Listed as an ended trial.
  const listed = T.listTenantsWithStats().find((r) => r.id === account.id)!;
  assert.deepEqual([listed.plan.isTrial, listed.plan.readOnly, listed.plan.trialDaysLeft], [true, true, 0]);

  // A new length from today extends it.
  const extended = T.setAccountType(account.id, { accountType: "trial", trialDays: 5 }, platformAdmin);
  assert.deepEqual([extended.changed, extended.state.readOnly, extended.state.trialDaysLeft], [true, false, 5]);
  assert.equal(rowOf(account.id).accountStatus, "trialing");
  assert.ok(customers.createCustomer(business.id, account.id, { name: "Extended", isActive: true }), "writable again");
  const [event] = audits("account.trial_changed", account.id);
  assert.equal((event.metadata?.from as { type: string }).type, "trial");
  assert.equal((event.metadata?.to as { trialEndsAt: string }).trialEndsAt, rowOf(account.id).trialEndsAt);
  assert.equal(event.metadata?.trialDays, 5);
  assert.equal(event.actorKind, "platform_admin");
});

test("Trial → Full clears the end; Full → Trial sets one; an ended trial made Full is writable", async () => {
  const account = await newAccount("switch", { accountType: "trial", trialDays: 10 });
  const business = B.createBusiness(basics("Switch LLC"), account.id);
  T.setAccountType(account.id, { accountType: "trial", trialDays: 2 }, platformAdmin, Date.now() - 5 * DAY);
  assert.equal(AccountState.accountStateForBusiness(business.id).readOnly, true);

  const full = T.setAccountType(account.id, { accountType: "full" }, platformAdmin);
  assert.deepEqual([rowOf(account.id).planKey, rowOf(account.id).trialEndsAt, rowOf(account.id).accountStatus], ["custom", null, "active"]);
  assert.deepEqual([full.state.isTrial, full.state.readOnly], [false, false]);
  assert.ok(customers.createCustomer(business.id, account.id, { name: "Full now", isActive: true }));
  assert.equal(Plans.accountBannerText(P.getBusinessAccess(business.id, account.id)!.account), null, "no bar on Full");
  const [toFull] = audits("account.type_changed", account.id);
  assert.deepEqual([(toFull.metadata?.from as { type: string }).type, (toFull.metadata?.to as { type: string }).type], ["trial", "full"]);
  assert.equal((toFull.metadata?.to as { trialEndsAt?: string }).trialEndsAt, undefined);

  // Nothing changes, nothing is written.
  const again = T.setAccountType(account.id, { accountType: "full", trialDays: 5 }, platformAdmin);
  assert.equal(again.changed, false);
  assert.equal(audits("account.type_changed", account.id).length, 1);

  const trial = T.setAccountType(account.id, { accountType: "trial", trialDays: 30 }, platformAdmin);
  assert.deepEqual([rowOf(account.id).planKey, rowOf(account.id).accountStatus, trial.state.trialDaysLeft], ["trial", "trialing", 30]);
  assert.equal(audits("account.type_changed", account.id).length, 2);
  // Limits and modules are untouched by any of it, and stay editable.
  assert.deepEqual([rowOf(account.id).maxBusinesses, rowOf(account.id).maxUsers], [4, 6]);
  T.updateTenantQuotas(account.id, { maxBusinesses: 40, maxUsers: 100 }, platformAdmin);
  T.updateTenantModules(account.id, ["sales"], platformAdmin);
  assert.equal(rowOf(account.id).maxBusinesses, 40);
  assert.equal(rowOf(account.id).planKey, "trial");

  // Bad input refused, nothing changed.
  for (const input of [{ accountType: "trial", trialDays: 7 }, { accountType: "trial", trialDays: "5" }, { accountType: "demo" }]) {
    assert.throws(() => T.setAccountType(account.id, input as never, platformAdmin), z.ZodError, JSON.stringify(input));
  }
  assert.equal(AccountState.accountStateForOwnerId(account.id).trialDaysLeft, 30);
});

test("the read-only switch stays on through every change of type", async () => {
  const account = await newAccount("locked", { accountType: "trial", trialDays: 15 });
  T.setAccountReadOnly(account.id, true, platformAdmin);
  const state = () => AccountState.accountStateForOwnerId(account.id);
  assert.deepEqual([state().readOnly, state().readOnlyReason], [true, "read_only"]);

  T.setAccountType(account.id, { accountType: "trial", trialDays: 30 }, platformAdmin);
  assert.deepEqual([rowOf(account.id).accountStatus, state().readOnlyReason, state().trialDaysLeft], ["read_only", "read_only", 30]);
  T.setAccountType(account.id, { accountType: "full" }, platformAdmin);
  assert.deepEqual([rowOf(account.id).accountStatus, state().readOnly], ["read_only", true]);
  T.setAccountType(account.id, { accountType: "trial", trialDays: 2 }, platformAdmin);
  assert.equal(rowOf(account.id).accountStatus, "read_only");

  // Switched back: a running trial is "trialing" again; on an ended one it stays read-only until extended.
  T.setAccountReadOnly(account.id, false, platformAdmin);
  assert.deepEqual([rowOf(account.id).accountStatus, state().readOnly], ["trialing", false]);
  T.setAccountType(account.id, { accountType: "trial", trialDays: 2 }, platformAdmin, Date.now() - 9 * DAY);
  T.setAccountReadOnly(account.id, true, platformAdmin);
  const back = T.setAccountReadOnly(account.id, false, platformAdmin);
  assert.deepEqual([back.readOnly, back.readOnlyReason], [true, "trial_ended"]);
});

test("refusals: a platform admin's own account, a team member, a caller who is not a platform admin", async () => {
  assert.throws(() => T.setAccountType(platformAdmin, { accountType: "trial", trialDays: 5 }, platformAdmin), /platform admin's own account can't be a trial/);
  assert.throws(() => T.setAccountType(platformAdmin, { accountType: "full" }, platformAdmin), /platform admin's own account/);
  const member = seedUser("member");
  assert.throws(() => T.setAccountType(member, { accountType: "trial", trialDays: 5 }, platformAdmin), /team member/);
  const account = await newAccount("refused", { accountType: "trial", trialDays: 5 });
  assert.throws(() => T.setAccountType(account.id, { accountType: "full" }, account.id), /PERMISSION_DENIED/);
  assert.equal(rowOf(account.id).planKey, "trial", "unchanged");

  // A trial account's holder promoted to platform admin is no longer on a trial.
  const promoted = await newAccount("promoted", { accountType: "trial", trialDays: 2 });
  await Admins.addPlatformAdmin({ name: "Promoted", email: rowOf(promoted.id).email }, platformAdmin);
  assert.deepEqual([rowOf(promoted.id).isSuperAdmin, rowOf(promoted.id).planKey, rowOf(promoted.id).trialEndsAt, rowOf(promoted.id).accountStatus], [true, "custom", null, "active"]);
});

test("the business picker's bar reads the signed-in person's own account", async () => {
  const account = await newAccount("picker", { accountType: "trial", trialDays: 10 });
  assert.match(Plans.accountBannerText(AccountState.accountStateForOwnerId(account.id)) ?? "", /^Trial account · ends .+ · 10 days left$/);
  assert.equal(Plans.accountBannerText(AccountState.accountStateForOwnerId(platformAdmin)), null);
  assert.equal(Plans.accountBannerText(AccountState.accountStateForOwnerId(seedUser("plain", { owner: true }))), null);
});
