import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { getSystemDb } from "../../src/core/db/system";
import { users } from "../../src/core/db/system-schema";
import { createBusiness } from "../../src/core/businesses/business-service";
import {
  getSetupChecklist,
  remindSetupLater,
  showSetupChecklist,
  skipSetup,
} from "../../src/modules/onboarding/setup-checklist-service";
import { updateBusinessProfile } from "../../src/modules/business-profile/business-profile-service";
import { updateTaxSettings } from "../../src/modules/tax/tax-settings-service";
import { newBusinessInputSchema } from "../../src/app/businesses/new/new-business-input";

function newBusiness() {
  const userId = `setup-user-${randomUUID().slice(0, 8)}`;
  getSystemDb()
    .insert(users)
    .values({ id: userId, name: "Setup Admin", email: `${userId}@example.com`, emailVerified: true, isTenantAdmin: true, createdAt: new Date(), updatedAt: new Date() })
    .run();
  const { id } = createBusiness({ name: "Setup Test LLC", country: "AE", currency: "AED", financialYearStartMonth: 1 }, userId);
  return { businessId: id, userId };
}

test("setup checklist steps tick themselves off from the business's data", () => {
  const { businessId, userId } = newBusiness();
  const start = getSetupChecklist(businessId, userId);
  assert.equal(start.complete, false);
  assert.equal(start.visibility, "visible");
  assert.equal(start.requiredCount, 6, "opening balances is optional and not counted");
  const done = (key: string) => getSetupChecklist(businessId, userId).steps.find((step) => step.key === key)?.done;
  assert.equal(done("company"), false);
  assert.equal(done("vat"), false);

  updateBusinessProfile(businessId, userId, { legalName: "Setup Test LLC", addressLine1: "Office 1", city: "Dubai" });
  assert.equal(done("company"), true);

  // Saying "not registered" also completes the VAT step.
  updateTaxSettings(businessId, userId, { vatRegistered: false });
  assert.equal(done("vat"), true);
  assert.equal(getSetupChecklist(businessId, userId).doneCount, 2);
});

test("the checklist can be put off for a week, skipped, and brought back", () => {
  const { businessId, userId } = newBusiness();
  const now = new Date("2026-12-02T10:00:00Z");
  remindSetupLater(businessId, userId, now);
  assert.equal(getSetupChecklist(businessId, userId, now).visibility, "later");
  assert.equal(getSetupChecklist(businessId, userId, new Date("2026-12-10T10:00:00Z")).visibility, "visible", "back after a week");

  skipSetup(businessId, userId);
  assert.equal(getSetupChecklist(businessId, userId).visibility, "skipped");
  showSetupChecklist(businessId, userId);
  assert.equal(getSetupChecklist(businessId, userId).visibility, "visible");
});

test("new business: address and VAT are optional, but a VAT answer of yes needs its details", () => {
  assert.equal(newBusinessInputSchema.safeParse({ name: "Only A Name" }).success, true);
  assert.equal(newBusinessInputSchema.safeParse({ name: "Not Registered", vatStatus: "no" }).success, true);
  const missing = newBusinessInputSchema.safeParse({ name: "Registered", vatStatus: "yes" });
  assert.equal(missing.success, false);
  const paths = missing.success ? [] : missing.error.issues.map((issue) => issue.path.join("."));
  assert.deepEqual(paths.sort(), ["emirate", "trn", "vatEffectiveDate"]);
});
