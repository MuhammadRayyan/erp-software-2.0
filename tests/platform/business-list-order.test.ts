import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";

// My businesses: creation order by default, each person's own Move up / Move down.
const { getSystemDb, getSystemSqlite } = await import("../../src/core/db/system");
const { users } = await import("../../src/core/db/system-schema");
const B = await import("../../src/core/businesses/business-service");
const M = await import("../../src/core/permissions/membership-service");
const Prefs = await import("../../src/modules/preferences/preference-service");

const sqlite = getSystemSqlite();
const basics = (name: string) => ({ name, country: "AE", currency: "AED", financialYearStartMonth: 1 });

function seedOwner(label: string, maxBusinesses = 6) {
  const id = `${label}-${randomUUID().slice(0, 8)}`;
  const now = new Date();
  getSystemDb()
    .insert(users)
    .values({ id, name: label, email: `${id}@order.test`, emailVerified: true, createdAt: now, updatedAt: now, isSuperAdmin: false, status: "active", maxBusinesses, maxUsers: 10, isTenantAdmin: true })
    .run();
  return id;
}

/** Creates businesses with distinct, increasing creation times (the clock can repeat a millisecond). */
function createInOrder(ownerId: string, names: string[]) {
  return names.map((name, index) => {
    const { id } = B.createBusiness(basics(name), ownerId);
    sqlite.prepare("UPDATE businesses SET created_at = ? WHERE id = ?").run(new Date(Date.UTC(2026, 0, 1 + index)).toISOString(), id);
    return id;
  });
}

const names = (userId: string) => B.listBusinessesForUser(userId, false, { isolateForSuperAdmin: true }).map((row) => row.business.name);

test("the list keeps creation order, whatever was opened last", () => {
  const owner = seedOwner("order-owner");
  const [first, , third] = createInOrder(owner, ["Zeta First", "Alpha Second", "Mid Third"]);
  // Opening a business no longer pulls it to the top.
  sqlite.prepare("UPDATE businesses SET last_opened_at = ? WHERE id = ?").run(new Date().toISOString(), third);
  sqlite.prepare("UPDATE businesses SET last_opened_at = NULL WHERE id = ?").run(first);
  assert.deepEqual(names(owner), ["Zeta First", "Alpha Second", "Mid Third"]);
});

test("move up / down rearranges one person's list and saves it", () => {
  const owner = seedOwner("move-owner");
  const [a, b, c] = createInOrder(owner, ["A co", "B co", "C co"]);
  B.moveBusinessInList(c, owner, "up");
  assert.deepEqual(names(owner), ["A co", "C co", "B co"]);
  B.moveBusinessInList(c, owner, "up");
  assert.deepEqual(names(owner), ["C co", "A co", "B co"]);
  // Edges are no-ops, not errors.
  B.moveBusinessInList(c, owner, "up");
  B.moveBusinessInList(b, owner, "down");
  assert.deepEqual(names(owner), ["C co", "A co", "B co"]);
  B.moveBusinessInList(a, owner, "down");
  assert.deepEqual(names(owner), ["C co", "B co", "A co"]);

  // A business created after a move goes to the end, and stays there.
  const [d] = createInOrder(owner, ["D co"]);
  sqlite.prepare("UPDATE businesses SET created_at = ? WHERE id = ?").run("2025-01-01T00:00:00.000Z", d);
  assert.deepEqual(names(owner), ["C co", "B co", "A co", "D co"], "unplaced business goes last even if its created_at is older");

  // Archived businesses leave the list; unarchiving puts them back in their saved place.
  B.archiveBusiness(b, owner);
  assert.deepEqual(names(owner), ["C co", "A co", "D co"]);
  B.moveBusinessInList(d, owner, "up");
  assert.deepEqual(names(owner), ["C co", "D co", "A co"]);
  B.unarchiveBusiness(b, owner);
  assert.ok(names(owner).includes("B co"));
  assert.throws(() => B.moveBusinessInList(b, owner, "sideways" as "up"), /up or down/);
});

test("each person's order is their own; a team member can arrange theirs", async () => {
  const owner = seedOwner("shared-owner");
  const [x, y] = createInOrder(owner, ["X co", "Y co"]);
  const staff = await M.createAndAddBusinessUser(x, owner, { name: "Staff", email: `staff-${randomUUID().slice(0, 6)}@order.test`, password: "password123", modules: ["sales"] });
  await M.createAndAddBusinessUser(y, owner, { name: "Staff", email: staff.email, modules: ["sales"] });
  B.moveBusinessInList(y, staff.userId, "up");
  assert.deepEqual(names(staff.userId), ["Y co", "X co"]);
  assert.deepEqual(names(owner), ["X co", "Y co"], "the owner's list is unchanged");

  // Someone else's business cannot be moved into a list.
  const stranger = seedOwner("stranger");
  assert.throws(() => B.moveBusinessInList(x, stranger, "down"), /not found/);
});

test("Reset display preferences keeps the business order", () => {
  const owner = seedOwner("prefs-owner");
  const [p, q] = createInOrder(owner, ["P co", "Q co"]);
  B.moveBusinessInList(q, owner, "up");
  Prefs.upsertPreferences(p, owner, { "cols.sales-invoices": JSON.stringify({ reference: false }) });
  Prefs.clearPreferences(p, owner);
  assert.deepEqual(names(owner), ["Q co", "P co"]);
  assert.equal(Prefs.listPreferences(p, owner)["cols.sales-invoices"], undefined);
});

test("bad saved positions are ignored", () => {
  const owner = seedOwner("bad-pref-owner");
  const [m, n] = createInOrder(owner, ["M co", "N co"]);
  const now = Date.now();
  sqlite.prepare("INSERT INTO user_business_preferences (user_id, business_id, key, value, updated_at) VALUES (?, ?, 'business.position', 'oops', ?)").run(owner, m, now);
  sqlite.prepare("INSERT INTO user_business_preferences (user_id, business_id, key, value, updated_at) VALUES (?, ?, 'business.position', '-3', ?)").run(owner, n, now);
  assert.deepEqual(names(owner), ["M co", "N co"]);
});
