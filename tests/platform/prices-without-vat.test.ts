import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { useForm } from "react-hook-form";

// A business that isn't registered for VAT is not asked whether prices include it, and a new document doesn't say so.
Object.assign(process.env, { ERP_DATA_DIR: mkdtempSync(path.join(tmpdir(), "modern-erp-no-vat-")), BETTER_AUTH_SECRET: "no-vat-test-secret", NODE_ENV: "test" });

const { seedDemoData } = await import("../../src/core/db/seed");
const { getBusinessDb } = await import("../../src/core/db/business");
const { getBusinessTodayIso } = await import("../../src/core/format");
const { pricesIncludeVatByDefault } = await import("../../src/modules/tax/tax-settings-service");
const { VatRegisteredProvider } = await import("../../src/components/vat-registered-provider");
const { DocumentPricingOptions } = await import("../../src/components/documents/document-column-toggles");

function Options({ amountsIncludeTax }: { amountsIncludeTax: boolean }) {
  const { control } = useForm({ defaultValues: { amountsIncludeTax, lines: [] } });
  return createElement(DocumentPricingOptions as never, { control, showAmountsIncludeTaxToggle: true } as never);
}
const asks = (registered: boolean, amountsIncludeTax: boolean) =>
  renderToStaticMarkup(createElement(VatRegisteredProvider, { registered } as never, createElement(Options, { amountsIncludeTax }))).includes("Prices include VAT");

test("the tick is there while registered, and on a document that uses it already", () => {
  assert.deepEqual([asks(true, false), asks(true, true), asks(false, false), asks(false, true)], [true, true, false, true]);
});

test("a new document starts without VAT in its prices until the business is registered", async () => {
  const { business, admin } = await seedDemoData();
  const { sqlite } = getBusinessDb(business.id, admin.id);
  const starts = (vatRegistered: number, from: string | null, until: string | null, amountsIncludeTax = true) => {
    sqlite.prepare("UPDATE business_tax_settings SET vat_registered = ?, vat_registration_effective_date = ?, vat_deregistration_date = ?").run(vatRegistered, from, until);
    return pricesIncludeVatByDefault(business.id, admin.id, { amountsIncludeTax });
  };
  const today = getBusinessTodayIso();
  assert.deepEqual([starts(1, null, null), starts(1, null, null, false), starts(0, null, null), starts(1, "2099-01-01", null), starts(1, today, null), starts(0, "2020-01-01", today)], [true, false, false, false, true, false]);
});
