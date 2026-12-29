import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { getSystemDb } from "../../src/core/db/system";
import { users } from "../../src/core/db/system-schema";
import { createBusiness } from "../../src/core/businesses/business-service";
import { completeInvitation, generateInvitationLink } from "../../src/core/permissions/invitation-service";
import { createAndAddBusinessUser, inviteBusinessUser, listBusinessUsers, updateMembership } from "../../src/core/permissions/membership-service";
import { getBusinessAccess } from "../../src/core/permissions/permissions";
import { auth } from "../../src/core/auth/auth";

const PASSWORD = "password123";
const ORIGIN = (process.env.BETTER_AUTH_URL ?? "http://localhost:3000").replace(/\/$/, "");
const db = getSystemDb();

/** The sign-in form's own request, from one address. */
const signIn = (email: string, password: string, ip: string) =>
  auth.handler(new Request(`${ORIGIN}/api/auth/sign-in/email`, {
    method: "POST",
    headers: { "content-type": "application/json", origin: ORIGIN, "x-forwarded-for": ip },
    body: JSON.stringify({ email, password }),
  }));

function owner() {
  const id = `owner-${randomUUID().slice(0, 8)}`;
  // Made like the demo's owner: a login whose email was never marked as confirmed.
  db.insert(users).values({ id, name: "Owner", email: `${id}@example.test`, emailVerified: false, createdAt: new Date(), updatedAt: new Date(), isSuperAdmin: false, isTenantAdmin: true, status: "active", maxBusinesses: 3, maxUsers: 50 }).run();
  return id;
}

const ownerId = owner();
const business = createBusiness({ name: "Twenty People LLC", currency: "AED" } as never, ownerId);
const member = (n: number) => createAndAddBusinessUser(business.id, ownerId, { name: `Person ${n}`, email: `p${n}-${business.id}@example.test`, password: PASSWORD, role: "standard", modules: ["sales"] } as never);
const mail = (n: number) => `p${n}-${business.id}@example.test`;

test("twenty people sign in from one office, and one's wrong passwords stop that account only", async () => {
  for (let n = 1; n <= 20; n += 1) await member(n);
  const office = "203.0.113.7";
  for (let n = 1; n <= 20; n += 1) assert.equal((await signIn(mail(n), PASSWORD, office)).status, 200, `person ${n}`);

  for (let attempt = 1; attempt <= 5; attempt += 1) assert.equal((await signIn(mail(1), "wrong-password", office)).status, 401, `wrong password ${attempt}`);
  const stopped = await signIn(mail(1), PASSWORD, office);
  assert.equal(stopped.status, 429, "also with the right password, for a while");
  assert.match(((await stopped.json()) as { message: string }).message, /^Too many failed sign-in attempts\. Try again in about \d+ minutes?\.$/);
  assert.equal((await signIn(mail(1).toUpperCase(), "wrong-password", office)).status, 429, "capitals and spaces are the same account");

  assert.equal((await signIn(mail(2), PASSWORD, office)).status, 200, "the colleague beside them");
  assert.equal((await signIn(mail(1), PASSWORD, "198.51.100.4")).status, 200, "nobody elsewhere can lock them out");
  // Four slips and then the right one: the count starts again.
  for (let round = 0; round < 2; round += 1) {
    for (let attempt = 0; attempt < 4; attempt += 1) assert.equal((await signIn(mail(3), "wrong-password", office)).status, 401);
    assert.equal((await signIn(mail(3), PASSWORD, office)).status, 200);
  }
});

test("thirty wrong passwords sent at once: five are checked", async () => {
  const at = (statuses: number[], status: number) => statuses.filter((entry) => entry === status).length;
  const burst = (n: number, password: string, ip: string, count = 30) => Promise.all(Array.from({ length: count }, async () => (await signIn(mail(n), password, ip)).status));
  const wrong = await burst(5, "wrong-password", "203.0.113.20");
  assert.equal(at(wrong, 401), 5);
  assert.equal(at(wrong, 429), 25);
  assert.equal((await signIn(mail(5), PASSWORD, "203.0.113.20")).status, 429, "that account is stopped there");
  assert.equal((await signIn(mail(6), PASSWORD, "203.0.113.20")).status, 200, "the refused ones don't count against the colleagues");
  assert.deepEqual(await burst(6, PASSWORD, "203.0.113.20", 3), [200, 200, 200], "a double click with the right one");
  // What fails for another reason is no wrong password.
  for (let n = 0; n < 8; n += 1) assert.equal((await signIn("no-email", PASSWORD, "203.0.113.20")).status, 400);
});

test("one password tried on a list of accounts stops after thirty, and signing in doesn't start that count again", async () => {
  const ip = "203.0.113.21";
  const statuses: number[] = [];
  for (let n = 0; n < 34; n += 1) {
    if (n % 10 === 5) assert.equal((await signIn(mail(7), PASSWORD, ip)).status, 200, `right one after ${n}`);
    statuses.push((await signIn(`somebody-${n}@example.test`, "Summer2026", ip)).status);
  }
  assert.deepEqual(statuses, [...Array(30).fill(401), ...Array(4).fill(429)]);
  assert.equal((await signIn(mail(7), PASSWORD, "203.0.113.22")).status, 200, "another address goes on");
});

test("an address may try about a hundred times in 15 minutes, right or wrong", () => {
  const rule = auth.options.rateLimit.customRules["/sign-in/email"];
  assert.deepEqual(rule, { window: 15 * 60, max: 100 });
});

test("Invited is who has no password yet; the owner and whoever signed in are not", async () => {
  const statusOf = (userId: string) => listBusinessUsers(business.id, ownerId).find((row) => row.user.id === userId)?.invitationStatus;
  assert.equal(statusOf(ownerId), "registered");
  const invited = await inviteBusinessUser(business.id, ownerId, { email: `new-${business.id}@example.test`, role: "standard", modules: ["sales"], sendEmail: false });
  assert.equal(statusOf(invited.userId), "invited");
  // An email that was never confirmed, or a second invitation, doesn't make somebody who signs in "Invited" again.
  const person = await member(21);
  db.update(users).set({ emailVerified: false }).where(eq(users.id, person.userId)).run();
  generateInvitationLink(person.userId, business.id, mail(21));
  assert.equal(statusOf(person.userId), "registered");

  // Name and password chosen once: the page signs in with them, and the business is theirs to open.
  const token = new URL(generateInvitationLink(invited.userId, business.id, `new-${business.id}@example.test`)).searchParams.get("token")!;
  const done = await completeInvitation(token, "Nadia New", PASSWORD);
  assert.equal(done.businessId, business.id);
  assert.equal((await signIn(done.email, PASSWORD, "203.0.113.8")).status, 200);
  assert.equal(statusOf(invited.userId), "registered");
  assert.ok(getBusinessAccess(business.id, invited.userId));
});

test("a changed name renews the session, so the header has it at once", async () => {
  const signedIn = await signIn(mail(4), PASSWORD, "203.0.113.9");
  const cookie = signedIn.headers.getSetCookie().map((entry) => entry.split(";")[0]).join("; ");
  const answer = await auth.api.updateUser({ body: { name: "Person Four" }, headers: new Headers({ cookie, origin: ORIGIN }), asResponse: true });
  const renewed = answer.headers.getSetCookie().map((entry) => entry.split(";")[0]).join("; ");
  assert.match(renewed, /session_data=/);
  assert.equal((await auth.api.getSession({ headers: new Headers({ cookie }) }))?.user.name, "Person 4", "the cookie from before holds the old name for five minutes");
  const session = await auth.api.getSession({ headers: new Headers({ cookie: renewed }) });
  assert.equal(session?.user.name, "Person Four");
  // The rights are read from the database on every call, not from that cookie.
  const membershipId = listBusinessUsers(business.id, ownerId).find((row) => row.user.id === session!.user.id)!.membership.id;
  updateMembership(business.id, ownerId, membershipId, "standard", ["purchases"]);
  assert.deepEqual(getBusinessAccess(business.id, session!.user.id)?.modules, ["purchases"]);
});
