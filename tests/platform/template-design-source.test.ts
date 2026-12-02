import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { getSystemDb } from "../../src/core/db/system";
import { users } from "../../src/core/db/system-schema";
import { createBusiness } from "../../src/core/businesses/business-service";
import {
  applyInvoiceDesignToAll,
  getTemplateSettings,
  getTemplateSource,
  listCustomizedTemplateTypes,
  revertToSharedTemplate,
  saveTemplateSettings,
} from "../../src/modules/document-templates/template-service";

test("document types follow the Sales invoice design until they get their own", () => {
  const userId = `tpl-user-${randomUUID().slice(0, 8)}`;
  getSystemDb()
    .insert(users)
    .values({ id: userId, name: "Template Admin", email: `${userId}@example.com`, emailVerified: true, createdAt: new Date(), updatedAt: new Date() })
    .run();
  const { id: businessId } = createBusiness({ name: "Template Source LLC", country: "AE", currency: "AED", financialYearStartMonth: 1 }, userId);

  assert.equal(getTemplateSource(businessId, userId, "sales-invoice"), "default");
  assert.equal(getTemplateSource(businessId, userId, "sales-quote"), "default");

  saveTemplateSettings(businessId, userId, "sales-invoice", { primaryColor: "#7c3aed", customDocumentTitle: "TAX INVOICE" });
  assert.equal(getTemplateSource(businessId, userId, "sales-invoice"), "own");
  assert.equal(getTemplateSource(businessId, userId, "sales-quote"), "shared");
  // Shared design: branding carries over, wording does not.
  assert.equal(getTemplateSettings(businessId, userId, "sales-quote").primaryColor, "#7c3aed");
  assert.equal(getTemplateSettings(businessId, userId, "sales-quote").customDocumentTitle, "");

  saveTemplateSettings(businessId, userId, "sales-quote", { primaryColor: "#065f46" });
  saveTemplateSettings(businessId, userId, "delivery-note", { primaryColor: "#991b1b" });
  assert.equal(getTemplateSource(businessId, userId, "sales-quote"), "own");
  assert.deepEqual(listCustomizedTemplateTypes(businessId, userId).sort(), ["delivery-note", "sales-invoice", "sales-quote"]);

  // Going back to the shared design for one type.
  revertToSharedTemplate(businessId, userId, "sales-quote");
  assert.equal(getTemplateSource(businessId, userId, "sales-quote"), "shared");
  assert.equal(getTemplateSettings(businessId, userId, "sales-quote").primaryColor, "#7c3aed");
  assert.throws(() => revertToSharedTemplate(businessId, userId, "sales-invoice"), /shared design/);

  // Applying the invoice design to all document types.
  assert.equal(applyInvoiceDesignToAll(businessId, userId), 1);
  assert.deepEqual(listCustomizedTemplateTypes(businessId, userId), ["sales-invoice"]);
  assert.equal(getTemplateSettings(businessId, userId, "delivery-note").primaryColor, "#7c3aed");
});
