import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { getSystemDb } from "../../src/core/db/system";
import { users } from "../../src/core/db/system-schema";
import { createBusiness } from "../../src/core/businesses/business-service";
import {
  getSetupChecklist,
  getStartedFor,
  hideGetStarted,
  showGetStarted,
} from "../../src/modules/onboarding/setup-checklist-service";
import { updateBusinessProfile } from "../../src/modules/business-profile/business-profile-service";
import { updateTaxSettings } from "../../src/modules/tax/tax-settings-service";
import { getBusinessDb } from "../../src/core/db/business";
import { saveBankAccount } from "../../src/modules/banking/bank-account-service";
import { createCustomer } from "../../src/modules/customers/customer-service";

function newBusiness() {
  const userId = `setup-user-${randomUUID().slice(0, 8)}`;
  getSystemDb()
    .insert(users)
    .values({ id: userId, name: "Setup Admin", email: `${userId}@example.com`, emailVerified: true, isTenantAdmin: true, createdAt: new Date(), updatedAt: new Date() })
    .run();
  const { id } = createBusiness({ name: "Setup Test LLC", country: "AE", currency: "AED", financialYearStartMonth: 1 }, userId);
  return { businessId: id, userId };
}

test("Get started: six steps that tick themselves off, gone when all are done or it is hidden", () => {
  const { businessId, userId } = newBusiness();
  const { sqlite } = getBusinessDb(businessId, userId);
  const done = () => getSetupChecklist(businessId, userId).steps.filter((step) => step.done).map((step) => step.key);
  assert.deepEqual(getSetupChecklist(businessId, userId).steps.map((step) => step.key), ["company", "bank", "customer", "invoice", "email", "logo"]);
  assert.deepEqual(done(), [], "the ready-made bank account nobody touched doesn't count");
  assert.ok(getStartedFor(businessId, userId));

  updateBusinessProfile(businessId, userId, { legalName: "Setup Test LLC", addressLine1: "Office 1", city: "Dubai" });
  assert.deepEqual(done(), [], "the question about VAT is part of the first step");
  updateTaxSettings(businessId, userId, { vatRegistered: false });
  assert.deepEqual(done(), ["company"]);

  saveBankAccount(businessId, userId, { name: "Main account", currencyCode: "AED", isCashAccount: false });
  createCustomer(businessId, userId, { name: "First Customer LLC" });
  assert.deepEqual(done(), ["company", "bank", "customer"]);

  hideGetStarted(businessId, userId);
  assert.equal(getStartedFor(businessId, userId), null);
  showGetStarted(businessId, userId);
  assert.equal(getStartedFor(businessId, userId)?.doneCount, 3);

  sqlite.prepare("UPDATE business_profile SET logo_url = '/logo.png'").run();
  sqlite.prepare("INSERT INTO email_settings (id, smtp_host, is_active, created_at, updated_at) VALUES ('default', 'smtp.example.com', 1, '', '') ON CONFLICT(id) DO UPDATE SET smtp_host = excluded.smtp_host, is_active = 1").run();
  assert.deepEqual(getStartedFor(businessId, userId)?.steps.filter((step) => !step.done).map((step) => step.key), ["invoice"]);
});
