import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import path from "node:path";
import JSZip from "jszip";

// Deleting a business from My businesses only marks it deleted: the platform
// admin can restore it (within the owner's limits), back it up, or purge it.
const { getSystemDb, getSystemSqlite } = await import("../../src/core/db/system");
const { users } = await import("../../src/core/db/system-schema");
const { BUSINESSES_DIRECTORY } = await import("../../src/core/db/paths");
const DB = await import("../../src/core/db/business");
const B = await import("../../src/core/businesses/business-service");
const Backup = await import("../../src/core/businesses/backup-service");
const T = await import("../../src/core/admin/tenant-service");
const M = await import("../../src/core/permissions/membership-service");
const P = await import("../../src/core/permissions/permissions");
const { collectStreamToBuffer } = await import("../../src/lib/streaming-zip");

const sqlite = getSystemSqlite();
const basics = (name: string) => ({ name, country: "AE", currency: "AED", financialYearStartMonth: 1 });

function seedUser(label: string, options: { owner?: boolean; superAdmin?: boolean; maxBusinesses?: number; maxUsers?: number } = {}) {
  const id = `${label}-${randomUUID().slice(0, 8)}`;
  const now = new Date();
  getSystemDb()
    .insert(users)
    .values({
      id,
      name: label,
      email: `${id}@soft-delete.test`,
      emailVerified: true,
      createdAt: now,
      updatedAt: now,
      isSuperAdmin: Boolean(options.superAdmin),
      status: "active",
      maxBusinesses: options.maxBusinesses ?? 3,
      maxUsers: options.maxUsers ?? 10,
      isTenantAdmin: Boolean(options.owner),
    })
    .run();
  return id;
}

const superAdmin = seedUser("platform", { superAdmin: true });
const row = (id: string) => sqlite.prepare("SELECT status, archived, deleted_at, deleted_by_user_id FROM businesses WHERE id = ?").get(id) as
  | { status: string; archived: number; deleted_at: string | null; deleted_by_user_id: string | null }
  | undefined;
const directoryOf = (id: string) => path.join(BUSINESSES_DIRECTORY, (sqlite.prepare("SELECT directory_key FROM businesses WHERE id = ?").get(id) as { directory_key: string }).directory_key);
const auditActions = (businessId: string) =>
  (sqlite.prepare(`SELECT action, actor_kind AS actorKind FROM audit_events WHERE business_id = ? ORDER BY at, rowid`).all(businessId) as { action: string; actorKind: string }[]);

test("limit 3: delete one, create another, restore refused until the limit is raised", () => {
  const owner = seedUser("limit-owner", { owner: true, maxBusinesses: 3 });
  const [a, b, c] = ["One LLC", "Two LLC", "Three LLC"].map((name) => B.createBusiness(basics(name), owner));
  assert.throws(() => B.createBusiness(basics("Four LLC"), owner), /limit of 3/);

  B.deleteBusiness(b.id, owner);
  const deleted = row(b.id)!;
  assert.equal(deleted.status, "trash");
  assert.ok(deleted.deleted_at);
  assert.equal(deleted.deleted_by_user_id, owner);
  assert.ok(existsSync(directoryOf(b.id)), "nothing removed from disk");
  assert.equal(B.getAccountUsage(owner)?.businesses, 2, "the owner sees a free slot");

  const d = B.createBusiness(basics("Replacement LLC"), owner);
  assert.equal(B.getAccountUsage(owner)?.businesses, 3);

  assert.throws(() => T.restoreDeletedBusiness(b.id, superAdmin), /already has 3 of 3 businesses\. Raise the business limit to 4, then restore\./);
  assert.equal(row(b.id)!.status, "trash", "a refused restore changes nothing");

  T.updateTenantQuotas(owner, { maxBusinesses: 4, maxUsers: 10 }, superAdmin);
  assert.deepEqual(T.restoreDeletedBusiness(b.id, superAdmin), { archived: false, einvoicesHeld: 0 });
  const restored = row(b.id)!;
  assert.equal(restored.status, "active");
  assert.equal(restored.deleted_at, null);
  assert.equal(restored.deleted_by_user_id, null);
  assert.ok(P.getBusinessAccess(b.id, owner), "the owner can open it again");
  assert.equal(B.getAccountUsage(owner)?.businesses, 4);
  assert.deepEqual(
    B.listBusinessesForUser(owner, false, { isolateForSuperAdmin: true }).map((r) => r.business.id).sort(),
    [a.id, b.id, c.id, d.id].sort(),
  );

  // Its own activity log records the restore.
  const ctx = DB.openBusinessDatabase((sqlite.prepare("SELECT directory_key FROM businesses WHERE id = ?").get(b.id) as { directory_key: string }).directory_key);
  const entry = ctx.sqlite.prepare("SELECT action, entity_type FROM activity_logs WHERE action = 'restored'").get() as { action: string; entity_type: string } | undefined;
  assert.deepEqual(entry && { ...entry }, { action: "restored", entity_type: "business" });

  const trail = auditActions(b.id).map((e) => e.action);
  assert.deepEqual(trail.slice(-2), ["business.deleted", "business.restored"]);
  assert.equal(auditActions(b.id).at(-1)!.actorKind, "platform_admin");
});

test("a deleted business is closed to everyone and gone from every list", async () => {
  const owner = seedUser("closed-owner", { owner: true });
  const biz = B.createBusiness(basics("Closed LLC"), owner);
  const staff = await M.createAndAddBusinessUser(biz.id, owner, { name: "Staff", email: `staff-${randomUUID().slice(0, 6)}@soft-delete.test`, password: "password123", modules: ["sales"] });
  B.moveBusinessInList(biz.id, owner, "up");
  sqlite.prepare("INSERT INTO user_business_preferences (user_id, business_id, key, value, updated_at) VALUES (?, ?, 'cols.sales', '{}', ?)").run(owner, biz.id, Date.now());

  B.deleteBusiness(biz.id, owner);

  for (const who of [owner, staff.userId, superAdmin]) {
    assert.equal(P.getBusinessAccess(biz.id, who), null, `no access for ${who}`);
    assert.equal(B.getBusinessForUser(biz.id, who), undefined);
    assert.throws(() => DB.getBusinessDb(biz.id, who), /BUSINESS_ACCESS_DENIED/);
  }
  assert.throws(() => DB.getBusinessDbForSystem(biz.id), /BUSINESS_NOT_FOUND/);
  for (const who of [owner, staff.userId]) {
    assert.ok(!B.listBusinessesForUser(who).some((r) => r.business.id === biz.id));
  }
  assert.ok(!B.listBusinessesForUser(superAdmin).some((r) => r.business.id === biz.id), "the platform admin's open list skips it too");
  assert.deepEqual(B.listArchivedBusinessesForOwner(owner), []);
  assert.equal(B.getAccountUsage(owner)?.teamMembers, 0, "its team no longer counts");
  assert.ok(T.getTenantDetails(owner)!.subUsers.every((u) => u.businessId !== biz.id));
  assert.ok(T.getTenantDetails(owner)!.businesses.some((b) => b.id === biz.id && b.status === "trash"), "the admin still sees it");
  assert.equal(T.listBusinessesWithStats({ includeStorageBytes: false }).find((b) => b.id === biz.id)?.deletedAt?.slice(0, 4), new Date().toISOString().slice(0, 4));

  const prefs = sqlite.prepare("SELECT key FROM user_business_preferences WHERE business_id = ? ORDER BY key").all(biz.id) as { key: string }[];
  assert.deepEqual(prefs.map((p) => p.key), ["cols.sales"], "list position cleared, display settings kept for a restore");

  // Owner actions on a deleted business are refused.
  assert.throws(() => B.deleteBusiness(biz.id, owner), /not found/);
  assert.throws(() => B.archiveBusiness(biz.id, owner));
  assert.throws(() => B.unarchiveBusiness(biz.id, owner), /not found/);
  assert.throws(() => B.renameBusiness(biz.id, owner, "Sneaky"));
  assert.throws(() => B.moveBusinessInList(biz.id, owner, "up"), /not found/);

  // The team comes back with it, counted again.
  T.restoreDeletedBusiness(biz.id, superAdmin);
  assert.ok(P.getBusinessAccess(biz.id, staff.userId));
  assert.equal(B.getAccountUsage(owner)?.teamMembers, 1);
});

test("restore refused at the team limit; returning members already in the account don't count twice", async () => {
  const owner = seedUser("team-owner", { owner: true, maxUsers: 2 });
  const keep = B.createBusiness(basics("Keep LLC"), owner);
  const gone = B.createBusiness(basics("Gone LLC"), owner);
  const shared = await M.createAndAddBusinessUser(gone.id, owner, { name: "Shared", email: `shared-${randomUUID().slice(0, 6)}@soft-delete.test`, password: "password123", modules: ["sales"] });
  await M.createAndAddBusinessUser(keep.id, owner, { name: "Shared", email: shared.email, modules: ["sales"] });
  await M.createAndAddBusinessUser(gone.id, owner, { name: "Only Gone", email: `only-${randomUUID().slice(0, 6)}@soft-delete.test`, password: "password123", modules: ["sales"] });
  assert.equal(B.getAccountUsage(owner)?.teamMembers, 2);

  B.deleteBusiness(gone.id, owner);
  assert.equal(B.getAccountUsage(owner)?.teamMembers, 1);
  await M.createAndAddBusinessUser(keep.id, owner, { name: "New Hire", email: `hire-${randomUUID().slice(0, 6)}@soft-delete.test`, password: "password123", modules: ["sales"] });
  assert.throws(() => T.restoreDeletedBusiness(gone.id, superAdmin), /brings back 1 team member, and team-owner has 2 of 2\. Raise the team member limit to 3, then restore\./);
  T.updateTenantQuotas(owner, { maxBusinesses: 3, maxUsers: 3 }, superAdmin);
  T.restoreDeletedBusiness(gone.id, superAdmin);
  assert.equal(B.getAccountUsage(owner)?.teamMembers, 3);
});

test("an archived business deleted comes back archived; the admin's delete of an archived one is soft too", () => {
  const owner = seedUser("arch-owner", { owner: true });
  const own = B.createBusiness(basics("Shelved LLC"), owner);
  B.archiveBusiness(own.id, owner);
  B.deleteBusiness(own.id, owner);
  assert.deepEqual(B.listArchivedBusinessesForOwner(owner), [], "gone from Archived too");
  assert.deepEqual(T.restoreDeletedBusiness(own.id, superAdmin), { archived: true, einvoicesHeld: 0 });
  assert.deepEqual(B.listArchivedBusinessesForOwner(owner).map((b) => b.id), [own.id]);

  B.deleteBusiness(own.id, superAdmin);
  assert.equal(row(own.id)!.status, "trash");
  assert.equal(row(own.id)!.deleted_by_user_id, superAdmin);
  assert.equal(auditActions(own.id).at(-1)!.actorKind, "platform_admin");
});

test("the platform admin can back up a deleted (or archived) business; nobody else can", async () => {
  const owner = seedUser("backup-owner", { owner: true });
  const biz = B.createBusiness(basics("Backed Up LLC"), owner);
  B.deleteBusiness(biz.id, owner);

  await assert.rejects(() => Backup.createBusinessBackupStream(biz.id, owner), /PERMISSION_DENIED|BUSINESS_ACCESS_DENIED/, "the owner's own route is closed");
  await assert.rejects(() => Backup.createBusinessBackupStreamForPlatformAdmin(biz.id, owner), /PERMISSION_DENIED/);

  const { stream, filename } = await Backup.createBusinessBackupStreamForPlatformAdmin(biz.id, superAdmin);
  assert.match(filename, /^backed-up-llc-\d{4}-\d{2}-\d{2}\.erpbackup$/);
  const zip = await JSZip.loadAsync(await collectStreamToBuffer(stream));
  const manifest = JSON.parse(await zip.file("manifest.json")!.async("string"));
  assert.equal(manifest.originalBusinessName, "Backed Up LLC");
  assert.ok(zip.file("business.sqlite"));
  const backupEvent = sqlite.prepare("SELECT actor_kind AS actorKind, metadata_json AS meta FROM audit_events WHERE business_id = ? AND action = 'business.backup_downloaded'").get(biz.id) as { actorKind: string; meta: string };
  assert.equal(backupEvent.actorKind, "platform_admin");
  assert.equal(JSON.parse(backupEvent.meta).deleted, true);
  assert.equal(row(biz.id)!.status, "trash", "a backup restores nothing");

  await assert.rejects(() => Backup.createBusinessBackupStreamForPlatformAdmin("no-such-business", superAdmin), /Business not found/);
});

test("purge: platform admin only, only from Deleted, typed name, files removed", () => {
  const owner = seedUser("purge-owner", { owner: true });
  const biz = B.createBusiness(basics("Purge Me LLC"), owner);
  assert.throws(() => T.purgeDeletedBusiness(biz.id, "Purge Me LLC", superAdmin), /not deleted/, "never straight from active");
  B.deleteBusiness(biz.id, owner);
  const dir = directoryOf(biz.id);
  assert.throws(() => T.purgeDeletedBusiness(biz.id, "Purge Me LLC", owner), /PERMISSION_DENIED/);
  assert.throws(() => T.restoreDeletedBusiness(biz.id, owner), /PERMISSION_DENIED/);
  assert.throws(() => T.purgeDeletedBusiness(biz.id, "purge me llc", superAdmin), /Type the business name exactly/);
  assert.ok(existsSync(dir));
  T.purgeDeletedBusiness(biz.id, "  Purge Me LLC ", superAdmin);
  assert.equal(row(biz.id), undefined);
  assert.equal(existsSync(dir), false);
  assert.deepEqual(auditActions(biz.id).map((e) => e.action).slice(-2), ["business.deleted", "business.purged"]);
  assert.throws(() => T.restoreDeletedBusiness(biz.id, superAdmin), /not found/);
  assert.throws(() => T.restoreDeletedBusiness(B.createBusiness(basics("Live LLC"), owner).id, superAdmin), /not deleted/);
});

test("a team member suspended while the business was deleted stays suspended after the restore", async () => {
  const owner = seedUser("susp-member-owner", { owner: true });
  const a = B.createBusiness(basics("Stays LLC"), owner);
  const b = B.createBusiness(basics("Comes Back LLC"), owner);
  const staff = await M.createAndAddBusinessUser(a.id, owner, { name: "Staff", email: `susp-${randomUUID().slice(0, 6)}@soft-delete.test`, password: "password123", modules: ["sales"] });
  await M.createAndAddBusinessUser(b.id, owner, { name: "Staff", email: staff.email, modules: ["sales"] });
  B.deleteBusiness(b.id, owner);
  M.toggleUserSuspension(a.id, owner, staff.userId, "suspended");
  T.restoreDeletedBusiness(b.id, superAdmin);
  assert.equal(P.getBusinessAccess(b.id, staff.userId), null, "the restore hands no access back");
  assert.equal(P.getBusinessAccess(a.id, staff.userId), null);
  // Reactivating reaches it again.
  M.toggleUserSuspension(a.id, owner, staff.userId, "active");
  assert.ok(P.getBusinessAccess(b.id, staff.userId));
});

test("a suspended business can't be deleted, even by the platform admin, so a restore never lifts a suspension", () => {
  const owner = seedUser("susp-biz-owner", { owner: true });
  const biz = B.createBusiness(basics("Suspended LLC"), owner);
  B.archiveBusiness(biz.id, owner);
  T.setBusinessSuspension(biz.id, "suspended", superAdmin);
  assert.throws(() => B.deleteBusiness(biz.id, superAdmin), /Reactivate this business before deleting it/);
  assert.equal(row(biz.id)!.status, "suspended");
  T.setBusinessSuspension(biz.id, "active", superAdmin);
  B.deleteBusiness(biz.id, superAdmin);
  T.restoreDeletedBusiness(biz.id, superAdmin);
  assert.equal(row(biz.id)!.status, "active");
});

test("delete is written to the business's own activity log", () => {
  const owner = seedUser("log-owner", { owner: true });
  const biz = B.createBusiness(basics("Logged LLC"), owner);
  B.deleteBusiness(biz.id, owner);
  const ctx = DB.openBusinessDatabase((sqlite.prepare("SELECT directory_key FROM businesses WHERE id = ?").get(biz.id) as { directory_key: string }).directory_key);
  const entry = ctx.sqlite.prepare("SELECT action, summary, user_id AS userId FROM activity_logs WHERE action = 'deleted' AND entity_type = 'business'").get() as { action: string; summary: string; userId: string } | undefined;
  assert.deepEqual(entry && { ...entry }, { action: "deleted", summary: "Business deleted", userId: owner });
});
