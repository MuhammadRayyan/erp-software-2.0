import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import Database from "better-sqlite3";

// Account features (system v13): the registry, the stored overrides, the
// migration, and how business access carries them.
Object.assign(process.env, {
  ERP_DATA_DIR: mkdtempSync(path.join(tmpdir(), "account-features-")),
  BETTER_AUTH_SECRET: "account-features-secret-account-features-secret-0123456789",
  SETUP_KEY: "account-features-key",
  GEMINI_API_KEY: "test-key",
  NODE_ENV: "test",
});

const { getSystemSqlite } = await import("../../src/core/db/system");
const { systemMigrations } = await import("../../src/core/db/migrations/system");
const { createRootSuperAdmin } = await import("../../src/core/auth/setup-service");
const T = await import("../../src/core/admin/tenant-service");
const B = await import("../../src/core/businesses/business-service");
const M = await import("../../src/core/permissions/membership-service");
const P = await import("../../src/core/permissions/permissions");
const F = await import("../../src/core/permissions/account-features");

const basics = (name: string) => ({ name, country: "AE", currency: "AED", financialYearStartMonth: 1 }) as never;
const setFeatures = (userId: string, json: string | null) =>
  getSystemSqlite().prepare(`UPDATE "user" SET account_features_json = ? WHERE id = ?`).run(json, userId);

test("registry: defaults, overrides, unknown keys, modules", () => {
  const defaults = F.defaultAccountFeatures();
  for (const feature of F.ACCOUNT_FEATURES) assert.equal(defaults[feature.key], feature.defaultOn);
  // Everything that exists today defaults to on, so no account changes.
  assert.ok(Object.values(defaults).every(Boolean));

  assert.deepEqual(F.parseAccountFeatureOverrides(null), {});
  assert.deepEqual(F.parseAccountFeatureOverrides("not json"), {});
  assert.deepEqual(F.parseAccountFeatureOverrides("[1,2]"), {});
  assert.deepEqual(
    F.parseAccountFeatureOverrides(JSON.stringify({ "email.send_documents": false, "vertical.unknown": true, "pdf.print_fields": "no" })),
    { "email.send_documents": false },
    "unknown keys and non-boolean values are ignored",
  );

  const resolved = F.resolveAccountFeatures(JSON.stringify({ "email.send_documents": false }));
  assert.equal(resolved["email.send_documents"], false);
  assert.equal(resolved["pdf.print_fields"], true);

  // A feature of a module the account does not have is off.
  assert.equal(F.resolveAccountFeatures(null, ["sales", "settings"])["purchases.bill_scanning"], false);
  assert.equal(F.resolveAccountFeatures(null, ["sales", "purchases", "settings"])["purchases.bill_scanning"], true);

  // Attachments (2026-12-18): one switch per module, on by default, off with its module.
  for (const [key, module] of [["sales.attachments", "sales"], ["purchases.attachments", "purchases"], ["inventory.attachments", "inventory"], ["accounting.attachments", "accounting"]] as const) {
    const definition = F.getAccountFeatureDefinition(key);
    assert.deepEqual([definition.module, definition.label, definition.defaultOn], [module, "Attachments", true], key);
    assert.equal(F.resolveAccountFeatures(null, ["settings"])[key], false, `${key} is off without its module`);
    assert.equal(F.resolveAccountFeatures(JSON.stringify({ [key]: false }))[key], false);
  }
  const salesOnly = F.resolveAccountFeatures(JSON.stringify({ "sales.attachments": false }));
  assert.deepEqual([salesOnly["sales.attachments"], salesOnly["purchases.attachments"], salesOnly["inventory.attachments"]], [false, true, true]);

  // Only differences from the defaults are stored.
  assert.equal(F.accountFeatureOverridesJson(F.defaultAccountFeatures()), null);
  assert.equal(F.accountFeatureOverridesJson({ "pdf.advanced_editor": false, "made.up": false }), JSON.stringify({ "pdf.advanced_editor": false }));
});

test("v13: existing accounts keep every feature; account holders without a password still read as invited", () => {
  const db = new Database(":memory:");
  for (const migration of systemMigrations.filter((m) => m.version <= 12)) migration.up(db);
  const created = Date.UTC(2026, 10, 1, 8, 30);
  const add = (id: string, tenant: number) =>
    db.prepare(`INSERT INTO "user" (id, name, email, emailVerified, createdAt, updatedAt, is_tenant_admin) VALUES (?, ?, ?, 1, ?, ?, ?)`)
      .run(id, id, `${id}@v13.test`, created, created, tenant);
  const password = (userId: string, value: string | null) =>
    db.prepare(`INSERT INTO "account" (id, accountId, providerId, userId, password, createdAt, updatedAt) VALUES (?, ?, 'credential', ?, ?, ?, ?)`)
      .run(`${userId}-acc`, userId, userId, value, created, created);
  add("with-password", 1);
  password("with-password", "hash");
  add("invited", 1);
  add("member-invited", 0);
  add("empty-password", 1);
  password("empty-password", "");
  systemMigrations.find((m) => m.version === 13)!.up(db);
  // Idempotent.
  systemMigrations.find((m) => m.version === 13)!.up(db);
  const rows = Object.fromEntries(
    (db.prepare(`SELECT id, account_features_json, invite_sent_at FROM "user"`).all() as { id: string; account_features_json: string | null; invite_sent_at: string | null }[])
      .map((r) => [r.id, r]),
  );
  for (const row of Object.values(rows)) assert.equal(row.account_features_json, null);
  assert.equal(rows["with-password"].invite_sent_at, null);
  assert.equal(rows["invited"].invite_sent_at, "2026-11-01T08:30:00.000Z");
  assert.equal(rows["member-invited"].invite_sent_at, "2026-11-01T08:30:00.000Z");
  assert.equal(rows["empty-password"].invite_sent_at, "2026-11-01T08:30:00.000Z");
  db.close();
});

test("business access carries the account's features for everyone, and the server check refuses", async () => {
  const sa = await createRootSuperAdmin({ name: "Root", email: "root@features.test", password: "password123", setupKey: "account-features-key" });
  const t1 = await T.createTenantAccount({ name: "One", email: "one@features.test", password: "password123", maxBusinesses: 3, maxUsers: 10 }, sa.userId);
  const t2 = await T.createTenantAccount({ name: "Two", email: "two@features.test", password: "password123", maxBusinesses: 3, maxUsers: 10 }, sa.userId);
  const b1 = B.createBusiness(basics("One Main"), t1.id);
  const b1b = B.createBusiness(basics("One Branch"), t1.id);
  const b2 = B.createBusiness(basics("Two Main"), t2.id);
  const saOwn = B.createBusiness(basics("Platform own"), sa.userId);
  const staff = await M.createAndAddBusinessUser(b1.id, t1.id, { name: "Staff", email: "staff@features.test", password: "password123", role: "standard", modules: ["sales"] });
  const admin = await M.createAndAddBusinessUser(b1.id, t1.id, { name: "Admin", email: "admin@features.test", password: "password123", role: "administrator" });

  // Defaults: everything on.
  assert.deepEqual(P.getBusinessAccess(b1.id, t1.id)!.features, F.defaultAccountFeatures());

  setFeatures(t1.id, JSON.stringify({ "email.send_documents": false }));
  for (const [businessId, userId] of [[b1.id, t1.id], [b1b.id, t1.id], [b1.id, staff.userId], [b1.id, admin.userId], [b1.id, sa.userId]]) {
    // getBusinessAccess is cached per request in React; outside a request it reads fresh.
    assert.equal(P.getBusinessAccess(businessId, userId)!.features["email.send_documents"], false, `${userId} in ${businessId}`);
    assert.equal(P.hasAccountFeature(businessId, userId, "email.send_documents"), false);
    assert.throws(() => P.assertAccountFeature(businessId, userId, "email.send_documents"), /FEATURE_NOT_ENABLED/);
    assert.doesNotThrow(() => P.assertAccountFeature(businessId, userId, "pdf.print_fields"));
  }
  // Other accounts and the platform admin's own businesses are untouched.
  assert.equal(P.hasAccountFeature(b2.id, t2.id, "email.send_documents"), true);
  assert.equal(P.hasAccountFeature(saOwn.id, sa.userId, "email.send_documents"), true);
  // No access, no feature.
  assert.equal(P.hasAccountFeature(b2.id, t1.id, "pdf.print_fields"), false);

  // A module switched off takes its features with it.
  T.updateTenantModules(t1.id, ["sales", "settings"], sa.userId);
  assert.equal(P.hasAccountFeature(b1.id, t1.id, "purchases.bill_scanning"), false);
  T.updateTenantModules(t1.id, [...P.moduleKeys], sa.userId);
  assert.equal(P.hasAccountFeature(b1.id, t1.id, "purchases.bill_scanning"), true);

  // Junk in the column never breaks access.
  setFeatures(t1.id, "{oops");
  assert.deepEqual(P.getBusinessAccess(b1.id, t1.id)!.features, F.defaultAccountFeatures());
});
