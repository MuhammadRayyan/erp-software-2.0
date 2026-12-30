import { test, expect, type Page } from "@playwright/test";
import { selectComboboxOption } from "./helpers/combobox";
import { mkdirSync } from "node:fs";
import path from "node:path";
import Database from "better-sqlite3";
import { getBusinessPaths, SYSTEM_DB_PATH } from "../../src/core/db/paths";
import { demoBusinessId, login, openDemoBusiness } from "./helpers/session";

// E-invoicing Phase 1 (mock provider), driven through the e-invoice tab:
// missing data → fix → check again → provider rejection → send again → accepted;
// a rejection after transmission locks the credit note; an unreachable provider
// leaves the invoice "in progress". Leaves the demo business with e-invoicing off.
// EINVOICE_SHOTS=<dir> saves a screenshot of every state for UI review.

function businessDb() {
  const system = new Database(SYSTEM_DB_PATH, { readonly: true });
  const row = system.prepare("SELECT directory_key FROM businesses WHERE id = ?").get(demoBusinessId()) as { directory_key: string };
  system.close();
  const db = new Database(getBusinessPaths(row.directory_key).database);
  db.pragma("busy_timeout = 5000");
  return db;
}

function withDb<T>(run: (db: Database.Database) => T): T {
  const db = businessDb();
  try {
    return run(db);
  } finally {
    db.close();
  }
}

function resetEInvoicing() {
  withDb((db) => {
    db.prepare("UPDATE business_einvoice_settings SET enabled = 0, asp_environment = 'disabled', asp_config_json = NULL").run();
    db.prepare("UPDATE einvoice_documents SET status = 'Ready', environment = 'disabled', rejection_stage = NULL, next_attempt_at = NULL WHERE environment = 'mock' AND status <> 'NotApplicable'").run();
    db.prepare("UPDATE background_jobs SET status = 'dead' WHERE kind LIKE 'einvoice.%' AND status IN ('pending', 'running', 'failed')").run();
  });
}

function setMockScenario(scenario: string) {
  withDb((db) => db.prepare("UPDATE business_einvoice_settings SET asp_config_json = ?").run(JSON.stringify({ mockScenario: scenario })));
}

function idByReference(table: "sales_invoices" | "sales_credit_notes", reference: string) {
  return withDb((db) => (db.prepare(`SELECT id FROM ${table} WHERE reference = ?`).get(reference) as { id: string }).id);
}

async function shot(page: Page, name: string) {
  const dir = process.env.EINVOICE_SHOTS;
  if (!dir) return;
  mkdirSync(dir, { recursive: true });
  await page.screenshot({ path: path.join(dir, `${name}.png`), fullPage: true });
}

const tab = (page: Page) => page.getByRole("tab", { name: /E-invoice/ });

test.describe("E-invoicing (mock provider)", () => {
  test.describe.configure({ mode: "serial" });
  test.afterAll(() => resetEInvoicing());

  test("missing data → fix → provider rejection → send again → accepted", async ({ page }) => {
    test.setTimeout(180_000);
    await openDemoBusiness(page);
    const businessId = demoBusinessId();
    const customerId = withDb((db) => {
      db.prepare(`UPDATE business_profile SET legal_name = COALESCE(NULLIF(legal_name, ''), 'Northstar Technical Services LLC'),
        company_registration_number = '112345678900003', address_line_1 = COALESCE(NULLIF(address_line_1, ''), '1 Sheikh Zayed Road'),
        city = COALESCE(NULLIF(city, ''), 'Dubai'), state_or_emirate = 'dubai', country_code = 'AE'`).run();
      // Earlier specs may change the TRN; e-invoices need one ending in 03 (ibr-132-ae).
      db.prepare("UPDATE business_tax_settings SET vat_registered = 1, trn = '135790246801003'").run();
      db.prepare("UPDATE customers SET legal_registration_type = NULL, legal_registration_authority = NULL WHERE name = 'Emberline Trading LLC'").run();
      return (db.prepare("SELECT id FROM customers WHERE name = 'Emberline Trading LLC'").get() as { id: string }).id;
    });

    await page.goto(`/b/${businessId}/settings/einvoicing`);
    // E-invoicing settings are a tab of Tax.
    await expect(page.getByRole("heading", { name: /^Tax/ })).toBeVisible();
    await expect(page.getByRole("tab", { name: /E-invoicing/ })).toHaveAttribute("data-state", "active");
    await page.getByLabel("Turn on e-invoicing in practice mode").click();
    // A trade licence until another type is chosen; the own emirate's authority comes first.
    await expect(page.locator("#einv-reg-type")).toContainText("trade licence");
    await page.locator("#einv-reg-authority").click();
    await page.getByRole("option").filter({ hasNotText: "Not specified" }).first().click();
    await expect(page.locator("#einv-reg-authority")).toContainText("Dubai Department of Economy and Tourism");
    await selectComboboxOption(page, page.locator("#einv-payment"), "10");
    await page.getByText("Advanced", { exact: true }).click();
    await selectComboboxOption(page, page.locator("#einv-scenario"), "provider_rejected");
    await page.getByRole("button", { name: "Save changes", exact: true }).click();
    await expect(page.getByRole("tab", { name: /E-invoicing/ }).getByLabel("On")).toBeVisible();
    await shot(page, "01-settings");

    // The start date is today, so an invoice posted earlier today is listed by itself: the header badge opens the tab.
    const invoiceId = idByReference("sales_invoices", "DEMO-EINVOICE-INVOICE");
    const invoicePath = `/b/${businessId}/sales/invoices/${invoiceId}`;
    await expect.poll(() => withDb((db) => (db.prepare("SELECT status FROM einvoice_documents WHERE source_id = ?").get(invoiceId) as { status: string } | undefined)?.status), { timeout: 30_000 }).toBe("NeedsData");
    await page.goto(invoicePath);
    await page.getByRole("link", { name: /E-invoice: Needs details/ }).click();
    await expect(page).toHaveURL(/tab=einvoice/);
    await expect(tab(page)).toHaveAttribute("data-state", "active");
    await expect(page.getByRole("heading", { name: "Details are missing" })).toBeVisible();
    // Missing data shows on the tab and its badge only, not as a notice over the invoice.
    await expect(page.getByRole("status").filter({ hasText: "missing information" })).toHaveCount(0);
    await expect(page.getByText("The customer's registration type and issuing authority are missing.")).toBeVisible();
    await shot(page, "03-needs-data");

    // The fix link opens the customer form at the first missing field, and marks what is missing.
    await page.getByRole("link", { name: "Edit customer" }).click();
    await expect(page).toHaveURL(new RegExp(`/customers/${customerId}/edit`));
    await expect(page.locator("#legalRegistrationType")).toBeFocused();
    await expect(page.getByText("Needed for e-invoices.")).toHaveCount(2);
    await selectComboboxOption(page, page.locator("#legalRegistrationType"), "TL");
    await page.locator("#legalRegistrationAuthority").click();
    await page.locator("[cmdk-input]:visible").fill("Dubai DET");
    await page.getByRole("button", { name: 'Use: "Dubai DET"' }).click();
    await expect(page.getByText("Needed for e-invoices.")).toHaveCount(0);
    await page.getByRole("button", { name: /Save/ }).first().click();
    await page.waitForURL((url) => !url.pathname.endsWith("/edit"));

    // Saving the customer checks the e-invoice again in the background; a reload keeps the open tab.
    await expect.poll(() => withDb((db) => (db.prepare("SELECT status FROM einvoice_documents WHERE source_id = ?").get(invoiceId) as { status: string }).status), { timeout: 30_000 }).toBe("Ready");
    await page.goto(`${invoicePath}?tab=einvoice`);
    await expect(page.getByRole("heading", { name: "Ready to send", exact: true })).toBeVisible();
    await expect(page.getByRole("status").filter({ hasText: "missing information" })).toHaveCount(0);
    await shot(page, "04-ready");

    // Refused before transmission: still editable, and can be sent again.
    await page.getByRole("button", { name: "Send e-invoice" }).click();
    await expect(page.getByRole("heading", { name: "Rejected", exact: true })).toBeVisible({ timeout: 60_000 });
    await expect(page.getByText("Correct the invoice and send it again.")).toBeVisible();
    await expect(page.locator(`a[href*="/sales/invoices/${invoiceId}/edit"]`).first()).toBeVisible();
    await shot(page, "05-provider-rejected");

    // The provider returns the same answer for the same file; correct something, check again, send.
    setMockScenario("accepted");
    withDb((db) => db.prepare("UPDATE customers SET buyer_reference = 'EMBER-AP-2' WHERE id = ?").run(customerId));
    await page.getByText("Technical details").click();
    await page.getByRole("button", { name: "Check again" }).click();
    await expect(page.getByRole("heading", { name: "Ready to send", exact: true })).toBeVisible();
    await page.getByRole("button", { name: "Send e-invoice" }).click();
    await expect(page.getByRole("heading", { name: /^Delivered/ })).toBeVisible({ timeout: 60_000 });
    await expect(page.getByRole("link", { name: /E-invoice: Delivered/ })).toBeVisible();
    await expect(page.locator(`a[href*="/sales/invoices/${invoiceId}/edit"]`)).toHaveCount(0);
    if (!await page.getByText("Sending history").isVisible()) await page.getByText("Technical details").click();
    await expect(page.getByText("Sending history")).toBeVisible();
    await expect(page.getByRole("link", { name: "Download XML" })).toBeVisible();
    await shot(page, "06-accepted");

    // The paper and ledger tabs are unchanged.
    await page.getByRole("tab", { name: "Details", exact: true }).click();
    await expect(page).toHaveURL(/tab=operations/);
    await page.getByRole("tab", { name: "Document", exact: true }).click();
    await expect(page).not.toHaveURL(/tab=/);

    // Lists show the e-invoice status and link to the tab. The invoice refreshes itself after sending; leaving in that moment aborts the visit.
    await expect(() => page.goto(`/b/${businessId}/sales/invoices`)).toPass({ timeout: 30_000 });
    const row = page.locator("tbody tr").filter({ has: page.locator(`a[href="${invoicePath}"]`) });
    await expect(row.getByRole("link", { name: "Delivered" })).toBeVisible();
    await shot(page, "07-invoice-list");
    await row.getByRole("link", { name: "Delivered" }).click();
    await expect(page).toHaveURL(/tab=einvoice/);
  });

  test("rejected after transmission locks the credit note; an unreachable provider is in progress", async ({ page }) => {
    test.setTimeout(150_000);
    await openDemoBusiness(page);
    const businessId = demoBusinessId();

    setMockScenario("reporting_rejected");
    const creditId = idByReference("sales_credit_notes", "DEMO-EINVOICE-CREDIT");
    await page.goto(`/b/${businessId}/sales/credit-notes/${creditId}?tab=einvoice`);
    // A credit note from before a reason was asked for (ibr-158-ae): the fix points at the document itself.
    withDb((db) => db.prepare("UPDATE sales_credit_notes SET einvoice_reason_code = NULL WHERE id = ?").run(creditId));
    await page.getByText("Technical details").click();
    await page.getByRole("button", { name: "Check again" }).click();
    await expect(page.getByText("The reason is missing.")).toBeVisible();
    await expect(page.getByRole("listitem").getByRole("link", { name: "Edit", exact: true })).toHaveAttribute("href", new RegExp(`/credit-notes/${creditId}/edit\\?field=einvoiceReasonCode&returnTo=`));
    withDb((db) => db.prepare("UPDATE sales_credit_notes SET einvoice_reason_code = 'DL8.61.1.A' WHERE id = ?").run(creditId));
    await page.getByRole("button", { name: "Check again" }).click();
    await expect(page.getByRole("heading", { name: "Ready to send", exact: true })).toBeVisible();
    await expect(page.getByText("Tax credit note")).toBeVisible();
    await page.getByRole("button", { name: "Send e-invoice" }).click();
    await expect(page.getByRole("heading", { name: "Rejected", exact: true })).toBeVisible({ timeout: 60_000 });
    await expect(page.getByText(/It can't be changed or sent again/)).toBeVisible();
    await expect(page.locator(`a[href*="/sales/credit-notes/${creditId}/edit"]`)).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Send again" })).toHaveCount(0);
    await expect(tab(page).locator(".bg-danger")).toBeVisible();
    await shot(page, "08-credit-note-reporting-rejected");

    setMockScenario("transport_error");
    const partialId = idByReference("sales_invoices", "DEMO-PARTIAL");
    await page.goto(`/b/${businessId}/sales/invoices/${partialId}?tab=einvoice`);
    await page.getByRole("button", { name: "Send e-invoice" }).click();
    await expect(page.getByRole("heading", { name: "Could not reach the provider" })).toBeVisible({ timeout: 60_000 });
    await expect(page.getByText(/Next attempt/)).toBeVisible();
    await expect(page.getByRole("button", { name: "Retry now" })).toBeVisible();
    await shot(page, "09-transport-error");

    // Register: the app's standard list, with counts beside the statuses.
    await page.goto(`/b/${businessId}/einvoicing`);
    await expect(page.getByRole("heading", { name: "E-Invoicing" })).toBeVisible();
    await expect(page.getByText(/Practice mode\./)).toBeVisible();
    const pickStatus = async (name: RegExp) => {
      await page.getByRole("combobox", { name: "Filter by status" }).click();
      await page.getByRole("option", { name }).click();
    };
    await pickStatus(/^Needs attention \(\d+\)/);
    await expect(page).toHaveURL(/status=attention/);
    await expect(page.locator("tbody tr").filter({ hasText: "Rejected" }).first()).toBeVisible();
    await expect(page.getByRole("button", { name: /Status: Needs attention/ })).toBeVisible();
    await shot(page, "10-register-attention");
    await pickStatus(/^Sending/);
    await expect(page.locator("tbody tr").filter({ hasText: "Not sent yet" }).first()).toBeVisible();
    await page.goto(`/b/${businessId}/einvoicing?status=Accepted`);
    await expect(page.locator("tbody tr").first()).toContainText("Delivered");
    // Search, sorting and the reset, as in every list.
    await page.goto(`/b/${businessId}/einvoicing`);
    await page.getByRole("columnheader", { name: "Document" }).getByRole("button").click();
    await expect(page).toHaveURL(/sort=number/);
    await page.getByRole("textbox", { name: "Search e-invoices" }).fill("nothing like this");
    await expect(page.getByText("No e-invoices match")).toBeVisible();
    await page.getByRole("button", { name: "Clear filters" }).click();
    await expect(page.locator("tbody tr").first()).toBeVisible();

    // Dark theme and phone width, for the review screenshots.
    if (process.env.EINVOICE_SHOTS) {
      const invoiceId = idByReference("sales_invoices", "DEMO-EINVOICE-INVOICE");
      await page.emulateMedia({ colorScheme: "dark" });
      await page.goto(`/b/${businessId}/sales/invoices/${invoiceId}?tab=einvoice`);
      await expect(page.getByRole("heading", { name: /^Delivered/ })).toBeVisible();
      await shot(page, "11-accepted-dark");
      await page.emulateMedia({ colorScheme: "light" });
      await page.setViewportSize({ width: 390, height: 844 });
      await page.goto(`/b/${businessId}/sales/invoices/${partialId}?tab=einvoice`);
      await expect(page.getByRole("heading", { name: "Could not reach the provider" })).toBeVisible();
      await shot(page, "12-mobile-failed");
    }
  });

  test("tabs survive bad links, amendments show their history, and users without e-invoicing rights see none of it", async ({ page }) => {
    test.setTimeout(150_000);
    await openDemoBusiness(page);
    const businessId = demoBusinessId();
    const acceptedId = idByReference("sales_invoices", "DEMO-EINVOICE-INVOICE");

    // A junk or stale ?tab= falls back to the paper view instead of breaking the page.
    await page.goto(`/b/${businessId}/sales/invoices/${acceptedId}?tab=nonsense`);
    await expect(page.getByRole("tab", { name: "Document", exact: true })).toHaveAttribute("data-state", "active");
    // A purchase invoice has no e-invoice tab, so ?tab=einvoice also falls back.
    const purchaseId = withDb((db) => (db.prepare("SELECT id FROM purchase_invoices WHERE document_status = 'posted' LIMIT 1").get() as { id: string }).id);
    await page.goto(`/b/${businessId}/purchases/invoices/${purchaseId}?tab=einvoice`);
    await expect(page.getByRole("tab", { name: "Document", exact: true })).toHaveAttribute("data-state", "active");
    await expect(tab(page)).toHaveCount(0);

    // Amend a posted invoice through the form: the header gets an "Amended" badge that opens the history.
    const overdueId = idByReference("sales_invoices", "DEMO-OVERDUE");
    await page.goto(`/b/${businessId}/sales/invoices/${overdueId}/edit`);
    // Only a ledger-affecting change creates an amendment (notes alone are saved in place).
    const rate = page.getByLabel("Line 1 unit price", { exact: true });
    await expect(rate).toHaveValue("800.00"); // the form fills its saved values after it mounts
    await rate.fill("820.00");
    await page.getByRole("button", { name: "Save changes", exact: true }).click();
    await page.waitForURL((url) => url.pathname.endsWith(`/sales/invoices/${overdueId}`));
    await page.getByRole("link", { name: /Amended 1×/ }).click();
    await expect(page).toHaveURL(/tab=operations/);
    await expect(page.getByRole("region", { name: "History" })).toContainText("Changed");
    await shot(page, "13-posting-history");

    // Credit-note list: e-invoice column with a link to the tab.
    await page.goto(`/b/${businessId}/sales/credit-notes`);
    await expect(page.getByRole("columnheader", { name: "E-invoice" })).toBeVisible();
    await expect(page.locator("tbody").getByRole("link", { name: "Rejected" })).toBeVisible();

    // Phone width: the tab bar shortens and the e-invoice tab can still be reached.
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(`/b/${businessId}/sales/invoices/${acceptedId}`);
    await expect(page.getByRole("tab", { name: "Document", exact: true })).toBeVisible();
    await tab(page).scrollIntoViewIfNeeded();
    await tab(page).click();
    await expect(page.getByRole("heading", { name: /^Delivered/ })).toBeVisible();
    await page.setViewportSize({ width: 1280, height: 720 });

    // A user with Sales "view" only: no badge, tab, notice, list column, register or XML.
    await page.context().clearCookies();
    await login(page, "salesviewer");
    await page.goto(`/b/${businessId}/sales/invoices/${acceptedId}?tab=einvoice`);
    await expect(page.getByRole("tab", { name: "Document", exact: true })).toHaveAttribute("data-state", "active");
    await expect(tab(page)).toHaveCount(0);
    await expect(page.getByRole("link", { name: /E-invoice:/ })).toHaveCount(0);
    // Without accounting rights the Details tab links the source invoice but no journal entry.
    await page.goto(`/b/${businessId}/sales/credit-notes/${idByReference("sales_credit_notes", "DEMO-EINVOICE-CREDIT")}?tab=operations`);
    const flow = page.getByRole("navigation", { name: "Document lifecycle flow" });
    await expect(flow.locator('a[href*="/sales/invoices/"]')).toBeVisible();
    await expect(flow.locator('a[href*="/accounting/journal/"]')).toHaveCount(0);
    await page.goto(`/b/${businessId}/sales/invoices`);
    await expect(page.getByRole("columnheader", { name: "Invoice", exact: true })).toBeVisible();
    await expect(page.getByRole("columnheader", { name: "E-invoice" })).toHaveCount(0);
    const xmlDocumentId = withDb((db) => (db.prepare("SELECT id FROM einvoice_documents WHERE source_id = ?").get(acceptedId) as { id: string }).id);
    const xml = await page.request.get(`/api/businesses/${businessId}/einvoicing/${xmlDocumentId}/xml`);
    expect(xml.status()).toBeGreaterThanOrEqual(400);
    await page.goto(`/b/${businessId}/einvoicing`);
    await expect(page).toHaveURL(/forbidden\?module=einvoicing/);
  });
});
