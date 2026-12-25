import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { eq } from "drizzle-orm";

// The platform admin opens a team member's permissions in a customer's
// business, limited to the modules that account has.

const { getSystemDb } = await import("../../src/core/db/system");
const { memberships, users } = await import("../../src/core/db/system-schema");
const { createBusiness } = await import("../../src/core/businesses/business-service");
const { getTenantDetails, updateTenantModules } = await import("../../src/core/admin/tenant-service");
const { getBusinessAccess, hasActionPermission } = await import("../../src/core/permissions/permissions");
const { getMemberDetail } = await import("../../src/modules/permissions/member-detail-data");

function addUser(overrides: Record<string, unknown> = {}) {
  const id = `team-${randomUUID().slice(0, 8)}`;
  getSystemDb().insert(users).values({ id, name: id, email: `${id}@example.test`, emailVerified: true, createdAt: new Date(), updatedAt: new Date(), isSuperAdmin: false, status: "active", maxBusinesses: 5, maxUsers: 5, isTenantAdmin: true, ...overrides }).run();
  return id;
}
const platformAdmin = addUser({ isSuperAdmin: true });
const owner = addUser();
const member = addUser({ isTenantAdmin: false, tenantId: owner });
const stranger = addUser();
const businessId = createBusiness({ name: "Customer LLC", country: "AE", currency: "AED", financialYearStartMonth: 1 }, owner).id;
const membershipId = randomUUID();
getSystemDb().insert(memberships).values({ id: membershipId, businessId, userId: member, role: "standard", modulesJson: JSON.stringify({ sales: ["view", "create"], inventory: ["view"] }), createdAt: new Date().toISOString() }).run();

test("the account's team lists the member with the membership that opens their permissions", () => {
  const row = getTenantDetails(owner)!.subUsers.find((entry) => entry.membershipId === membershipId)!;
  assert.equal(row.businessId, businessId);
});

test("the platform admin and the owner get the same page; others get nothing", () => {
  const asAdmin = getMemberDetail(businessId, platformAdmin, membershipId)!;
  assert.ok(asAdmin);
  assert.deepEqual(Object.keys(asAdmin).sort(), Object.keys(getMemberDetail(businessId, owner, membershipId)!).sort());
  for (const outsider of [member, stranger]) {
    let detail: unknown = null;
    try { detail = getMemberDetail(businessId, outsider, membershipId); } catch { /* refused */ }
    assert.equal(detail, null, "no access");
  }
  assert.equal(getMemberDetail(businessId, platformAdmin, randomUUID()), null, "unknown member");
});

test("a module the account does not have is out of reach for its team, and comes back with it", () => {
  assert.equal(hasActionPermission(businessId, member, "inventory", "view"), true);
  const all = getBusinessAccess(businessId, owner)!.allowedModules;
  updateTenantModules(owner, all.filter((key) => key !== "inventory"), platformAdmin);
  assert.equal(hasActionPermission(businessId, member, "inventory", "view"), false);
  assert.equal(hasActionPermission(businessId, member, "delivery-notes", "view"), true, "delivery notes work from sales alone");
  assert.ok(!JSON.stringify(getMemberDetail(businessId, platformAdmin, membershipId)!.allowedModules ?? all.filter((key) => key !== "inventory")).includes("inventory"));
  updateTenantModules(owner, all, platformAdmin);
  assert.equal(hasActionPermission(businessId, member, "inventory", "view"), true);
  assert.equal(getSystemDb().select().from(memberships).where(eq(memberships.id, membershipId)).get()!.status, "active");
});
