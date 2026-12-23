import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";

Object.assign(process.env, {
  ERP_DATA_DIR: mkdtempSync(path.join(tmpdir(), "modern-erp-nav-customization-")),
  BETTER_AUTH_SECRET: "nav-customization-secret-nav-customization-0123456789",
  NODE_ENV: "test",
});

const { seedDemoData } = await import("../../src/core/db/seed");
const { getBusinessDb } = await import("../../src/core/db/business");
const { completeNavGroups, getAllConfigurableNavPaths } = await import("../../src/components/app-shell/nav-customization");
const { getNavCustomization, saveNavCustomization } = await import("../../src/modules/preferences/nav-customization-service");

const seeded = await seedDemoData();
const businessId = seeded.business.id;
const adminId = seeded.admin.id;
const { sqlite } = getBusinessDb(businessId, adminId);
const stored = () => (sqlite.prepare("SELECT payload_json FROM form_defaults WHERE form_type = 'nav-customization'").get() as { payload_json: string } | undefined)?.payload_json;
const store = (payload: string) => sqlite.prepare("UPDATE form_defaults SET payload_json = ? WHERE form_type = 'nav-customization'").run(payload);

test("the menu's order, own groups and hidden items are saved, and Reset stores the default again", () => {
  assert.deepEqual(getNavCustomization(businessId, adminId), { hiddenPaths: [], groups: null });

  const groups = [{ key: "custom-1", label: "Daily", items: ["/sales/invoices", "/overview"] }, ...completeNavGroups(null)];
  const saved = saveNavCustomization(businessId, adminId, { hiddenPaths: ["/customers", "/nope"], groups });
  assert.deepEqual(saved.hiddenPaths, ["/customers"]);
  assert.deepEqual(saved.groups![0], groups[0]);
  assert.deepEqual(getNavCustomization(businessId, adminId), saved);

  const everything = [...getAllConfigurableNavPaths()];
  assert.deepEqual(saveNavCustomization(businessId, adminId, { hiddenPaths: everything, groups: completeNavGroups(null) }), { hiddenPaths: everything, groups: null });
  saveNavCustomization(businessId, adminId, { hiddenPaths: [], groups: null });
  assert.equal(stored(), JSON.stringify({ hiddenPaths: [], groups: null }));
});

test("a payload from before groups existed, or a broken one, still opens", () => {
  store(JSON.stringify({ hiddenPaths: ["/projects"] }));
  assert.deepEqual(getNavCustomization(businessId, adminId), { hiddenPaths: ["/projects"], groups: null });
  for (const broken of ["not json", "null", "[]", "5", JSON.stringify({ hiddenPaths: "x", groups: { a: 1 } })]) {
    store(broken);
    assert.deepEqual(getNavCustomization(businessId, adminId), { hiddenPaths: [], groups: null }, broken);
  }
});

test("only someone who may edit settings can save the menu", () => {
  assert.throws(() => saveNavCustomization(businessId, "someone-else", { hiddenPaths: [], groups: null }));
});
