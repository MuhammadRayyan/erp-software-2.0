import { test, expect, type Page } from "@playwright/test";
import Database from "better-sqlite3";
import { getBusinessPaths, SYSTEM_DB_PATH } from "../../src/core/db/paths";
import { demoBusinessId, openDemoBusiness } from "./helpers/session";

// E-invoicing Phase 1 (mock provider): enable → readiness warning → fix the
// customer → re-check → submit → accepted. Leaves the demo business with
// e-invoicing off again so later specs can still edit the invoice.

function businessDb() {
  const system = new Database(SYSTEM_DB_PATH, { readonly: true });
  const row = system.prepare("SELECT directory_key FROM businesses WHERE id = ?").get(demoBusinessId()) as { directory_key: string };
  system.close();
  const db = new Database(getBusinessPaths(row.directory_key).database);
  db.pragma("busy_timeout = 5000");
  return db;
}

function resetEInvoicing() {
  const db = businessDb();
  try {
    db.prepare("UPDATE business_einvoice_settings SET enabled = 0, asp_environment = 'disabled'").run();
    db.prepare("UPDATE einvoice_documents SET status = 'Ready', environment = 'disabled' WHERE environment = 'mock' AND status <> 'NotApplicable'").run();
    db.prepare("UPDATE background_jobs SET status = 'dead' WHERE kind LIKE 'einvoice.%' AND status IN ('pending', 'running', 'failed')").run();
  } finally {
    db.close();
  }
}

async function openEInvoiceDemoInvoice(page: Page, businessId: string) {
  const db = businessDb();
  const invoice = db.prepare("SELECT id FROM sales_invoices WHERE reference = 'DEMO-EINVOICE-INVOICE'").get() as { id: string };
  db.close();
  await page.goto(`/b/${businessId}/sales/invoices/${invoice.id}`);
  return invoice.id;
}

test.describe("E-invoicing (mock provider)", () => {
  test.afterAll(() => resetEInvoicing());

  test("readiness warning → fix → submit → accepted", async ({ page }) => {
    test.setTimeout(150_000);
    await openDemoBusiness(page);
    const businessId = demoBusinessId();
    // Seller data the e-invoice needs (registration number, address, IBAN).
    const db = businessDb();
    db.prepare(`UPDATE business_profile SET legal_name = COALESCE(NULLIF(legal_name, ''), 'Northstar Technical Services LLC'),
      company_registration_number = '112345678900003', address_line_1 = COALESCE(NULLIF(address_line_1, ''), '1 Sheikh Zayed Road'),
      city = COALESCE(NULLIF(city, ''), 'Dubai'), state_or_emirate = 'dubai', country_code = 'AE'`).run();
    // Earlier specs may change the TRN; e-invoices need one ending in 03 (ibr-132-ae).
    db.prepare("UPDATE business_tax_settings SET vat_registered = 1, trn = '135790246801003'").run();
    db.prepare("UPDATE customers SET legal_registration_type = NULL, legal_registration_authority = NULL WHERE name = 'Emberline Trading LLC'").run();
    const customerId = (db.prepare("SELECT id FROM customers WHERE name = 'Emberline Trading LLC'").get() as { id: string }).id;
    db.close();

    await page.goto(`/b/${businessId}/settings/einvoicing`);
    await expect(page.getByRole("heading", { name: /E-invoicing/ })).toBeVisible();
    await page.getByLabel("Enable e-invoicing").click();
    await page.locator("#einv-reg-type").selectOption("TL");
    await page.locator("#einv-reg-authority").fill("Dubai Department of Economy and Tourism");
    await page.locator("#einv-payment").selectOption("10");
    await page.getByRole("button", { name: "Save e-invoicing settings" }).click();
    await expect(page.getByText("On · mock")).toBeVisible();

    // The invoice was posted before e-invoicing was enabled: prepare its e-invoice.
    const invoiceId = await openEInvoiceDemoInvoice(page, businessId);
    const panel = page.getByRole("region", { name: "E-invoice" });
    await expect(panel).toBeVisible();
    await panel.getByRole("button", { name: "Prepare e-invoice" }).click();
    await expect(panel.getByText("Needs data").first()).toBeVisible();
    await expect(panel.getByText(/Customer registration type is missing/)).toBeVisible();

    // Fix the customer; the form shows the same readiness rules live.
    await page.goto(`/b/${businessId}/customers/${customerId}/edit`);
    await expect(page.getByText(/Customer registration type is missing/)).toBeVisible();
    await page.locator("#legalRegistrationType").selectOption("TL");
    await page.locator("#legalRegistrationAuthority").fill("Dubai DET");
    await expect(page.getByText("Ready for e-invoices.")).toBeVisible();
    await page.getByRole("button", { name: /Save/ }).first().click();
    await page.waitForURL((url) => !url.pathname.endsWith("/edit"));

    await page.goto(`/b/${businessId}/sales/invoices/${invoiceId}`);
    await panel.getByRole("button", { name: "Re-check" }).click();
    await expect(panel.getByText("Ready", { exact: true }).first()).toBeVisible();
    await panel.getByRole("button", { name: "Submit e-invoice" }).click();
    await expect(panel.getByText("Accepted", { exact: true }).first()).toBeVisible({ timeout: 60_000 });
    await expect(panel.getByRole("link", { name: "XML" })).toBeVisible();

    // The register lists it as accepted.
    await page.goto(`/b/${businessId}/einvoicing?status=Accepted`);
    await expect(page.getByRole("heading", { name: "E-Invoicing" })).toBeVisible();
    await expect(page.locator("tbody tr").first()).toContainText("Accepted");
  });
});
