import { test, expect } from "@playwright/test";
import { selectComboboxOption } from "./helpers/combobox";
import { freshIban } from "./helpers/iban";
import type { Page } from "@playwright/test";
import { demoBusinessId, openDemoBusiness } from "./helpers/session";

/** Opens or collapses the customer/supplier E-invoicing section regardless of its starting state. */
async function setEInvoicingOpen(page: Page, open: boolean) {
  const section = page.locator("details", { has: page.locator("summary", { hasText: "E-invoicing" }) });
  if ((await section.evaluate((node) => (node as HTMLDetailsElement).open)) !== open) {
    await section.locator("summary").click();
  }
}

// Overview, customers/suppliers, quotes and Accounts (banking) clean-up.
test.describe("UX clean-up: overview, parties, quotes, accounts", () => {
  test.beforeEach(async ({ page }) => {
    await openDemoBusiness(page);
  });

  test("overview: no subtitle, no hidden count, no empty box when every card is hidden", async ({ page }) => {
    await expect(page.getByText(/A practical accounting snapshot/)).toHaveCount(0);
    const summary = page.getByRole("region", { name: "Business summary" });
    await expect(summary).toBeVisible();
    await page.getByRole("button", { name: "Customize" }).click();
    const menu = page.getByRole("menu");
    const labels = await menu.getByRole("menuitemcheckbox").allTextContents();
    expect(labels.length).toBeGreaterThan(0);
    // Hide every summary card (they come before the "Sections" label).
    const cards = await menu.locator('[role="menuitemcheckbox"]').count();
    for (let i = 0; i < cards; i += 1) {
      const item = page.getByRole("menu").locator('[role="menuitemcheckbox"]').nth(i);
      const sectionLabel = await page.getByRole("menu").getByText("Sections").boundingBox();
      const box = await item.boundingBox();
      if (sectionLabel && box && box.y > sectionLabel.y) break;
      if ((await item.getAttribute("aria-checked")) === "true") await item.click();
      if (!(await page.getByRole("menu").isVisible())) await page.getByRole("button", { name: "Customize" }).click();
    }
    await page.keyboard.press("Escape");
    await expect(page.getByRole("button", { name: "Customize" })).not.toContainText("hidden");
    await expect(page.getByText("No summary cards visible")).toHaveCount(0);
    await expect(summary).toHaveCount(0);
    // Restore the cards for later specs.
    await page.getByRole("button", { name: "Customize" }).click();
    for (let i = 0; i < cards; i += 1) {
      const item = page.getByRole("menu").locator('[role="menuitemcheckbox"]').nth(i);
      if ((await item.getAttribute("aria-checked")) === "false") await item.click();
      if (!(await page.getByRole("menu").isVisible())) await page.getByRole("button", { name: "Customize" }).click();
    }
    await page.keyboard.press("Escape");
  });

  test("customer form: no legal name, currency or placeholders; TIN and e-invoice delivery replace the scheme pair and never block saving", async ({ page }) => {
    const businessId = demoBusinessId();
    await page.goto(`/b/${businessId}/customers`);
    await expect(page.getByText("The people and companies you sell to.")).toHaveCount(0);
    await page.goto(`/b/${businessId}/customers/new`);
    // Nothing about e-invoicing while it is off.
    await expect(page.locator("details", { has: page.locator("summary", { hasText: "E-invoicing" }) })).toHaveCount(0);
    await expect(page.getByLabel(/Legal name/)).toHaveCount(0);
    // The demo business has other currencies switched on: then the currency belongs to the customer.
    await expect(page.getByLabel(/Currency/)).toHaveCount(1);
    await expect(page.getByLabel(/Electronic address scheme/)).toHaveCount(0);
    const placeholders = await page.locator("form input[placeholder]:visible, form textarea[placeholder]:visible").evaluateAll(
      (nodes) => nodes.map((node) => (node as HTMLInputElement).placeholder).filter(Boolean),
    );
    expect(placeholders).toEqual([]);
    await expect(page.getByText("(UAE PINT AE, optional)")).toHaveCount(0);

    const name = `UX Cleanup Customer ${Date.now()}`;
    await page.getByLabel(/Customer name/).fill(name);
    await page.getByRole("button", { name: "Save", exact: true }).click();
    await expect(page.getByRole("heading", { name })).toBeVisible();

    // The section itself, as a link from an e-invoice opens it.
    await page.goto(`${page.url().replace(/\?.*$/, "")}/edit?section=einvoicing`);
    await expect(page.getByLabel("TIN", { exact: true })).toBeVisible();
    await expect(page.getByRole("button", { name: "About TIN" })).toBeVisible();
    await expect(page.getByLabel("TIN No.", { exact: true })).toHaveCount(0);
    // How e-invoices reach the customer is one select; a Peppol ID sits behind its tick box.
    await expect(page.locator("#einvoiceDelivery")).toContainText("On the UAE network");
    await expect(page.getByRole("button", { name: "Deemed supply" })).toHaveCount(0);
    await expect(page.getByRole("checkbox", { name: "Peppol ID" })).not.toBeChecked();
    // Issuing authority is the app's searchable dropdown: starts collapsed, lists
    // the authorities, and still takes a value that is not listed.
    const authority = page.locator("#legalRegistrationAuthority");
    await expect(authority).toHaveAttribute("role", "combobox");
    await authority.click();
    await page.locator("[cmdk-input]:visible").fill("DMCC");
    await page.getByRole("option", { name: "Dubai Multi Commodities Centre (DMCC)" }).click();
    await expect(authority).toContainText("Dubai Multi Commodities Centre (DMCC)");
    await authority.click();
    await page.locator("[cmdk-input]:visible").fill("Ajman Free Zone Authority X");
    await page.getByRole("button", { name: 'Use: "Ajman Free Zone Authority X"' }).click();
    await expect(authority).toContainText("Ajman Free Zone Authority X");
    // Saving must still work with the TIN left empty.
    await page.getByRole("button", { name: "Save changes" }).click();
    await expect(page.getByRole("heading", { name })).toBeVisible();

    // Detail page: only Edit and Statement, no "· Base" labels.
    await expect(page.getByRole("link", { name: /New invoice/ })).toHaveCount(0);
    await expect(page.getByRole("link", { name: /Record receipt/ })).toHaveCount(0);
    await expect(page.getByRole("link", { name: /New project/ })).toHaveCount(0);
    await expect(page.getByText(/· Base/)).toHaveCount(0);
    await expect(page.getByRole("link", { name: "Edit", exact: true }).first()).toBeVisible();

    // A registration type without a number opens the collapsed section to show the error.
    await page.goto(`${page.url().replace(/\?.*$/, "")}/edit?section=einvoicing`);
    await page.getByLabel("Legal registration number").fill("");
    await selectComboboxOption(page, page.getByLabel(/Registration type/), "TL");
    await setEInvoicingOpen(page, false);
    await page.getByRole("button", { name: "Save changes" }).click();
    await expect(page.getByText("Enter the registration number for the selected type")).toBeVisible();
  });

  test("customer list menu offers Deactivate / Activate, not new documents", async ({ page }) => {
    await page.goto(`/b/${demoBusinessId()}/customers`);
    const firstMenu = page.getByRole("button", { name: /^Actions for / }).first();
    // A click before the list has hydrated does nothing; retry until the menu opens.
    await expect(async () => {
      if (!(await page.getByRole("menu").isVisible())) await firstMenu.click();
      await expect(page.getByRole("menu")).toBeVisible({ timeout: 1_000 });
    }).toPass({ timeout: 15_000 });
    await expect(page.getByRole("menuitem", { name: /New invoice|New quote/ })).toHaveCount(0);
    await expect(page.getByRole("menuitem", { name: /^(Deactivate|Activate)$/ })).toHaveCount(1);
    await page.keyboard.press("Escape");
  });

  test("supplier form matches the customer form width and fields", async ({ page }) => {
    await page.goto(`/b/${demoBusinessId()}/suppliers/new`);
    const form = page.locator("form").first();
    const width = await form.evaluate((node) => node.getBoundingClientRect().width);
    expect(width).toBeLessThanOrEqual(900);
    await expect(page.getByLabel(/Legal name/)).toHaveCount(0);
    await expect(page.getByLabel(/document currency/i)).toHaveCount(0);
  });

  test("sales quote form: no quick-create, no account column, VAT column, Unit Price, Valid until", async ({ page }) => {
    await page.goto(`/b/${demoBusinessId()}/sales/quotes/new`);
    await expect(page.getByText("Sales quotes are operational documents")).toHaveCount(0);
    await expect(page.getByText(/leave it blank for a service line/)).toHaveCount(0);
    await expect(page.getByLabel(/Valid until/)).toBeVisible();
    await expect(page.getByRole("columnheader", { name: "Unit Price" })).toBeVisible();
    await expect(page.getByRole("columnheader", { name: "VAT", exact: true })).toBeVisible();
    await expect(page.getByRole("columnheader", { name: "Account" })).toHaveCount(0);
    await expect(page.getByRole("columnheader", { name: /\(opt\)/ })).toHaveCount(0);
    await page.getByRole("combobox", { name: "Customer" }).click();
    await expect(page.getByText("New Customer")).toHaveCount(0);
    await page.keyboard.press("Escape");
  });

  test("Accounts: renamed screens, bank/cash choice, no GL or code fields, IBAN required", async ({ page }) => {
    const businessId = demoBusinessId();
    await page.goto(`/b/${businessId}/banking/accounts`);
    await expect(page.getByRole("heading", { name: "Bank & cash", exact: true })).toBeVisible();
    await expect(page.getByText("Bank and cash accounts")).toHaveCount(0);
    for (const gone of ["Post-Dated Cheques", "Liquidity Forecast", "Transfer"]) {
      await expect(page.locator("main").getByRole("link", { name: gone, exact: true })).toHaveCount(0);
    }
    await expect(page.getByRole("columnheader", { name: "Account Type" })).toBeVisible();
    await expect(page.getByRole("columnheader", { name: "Bank", exact: true })).toBeVisible();
    await expect(page.getByRole("columnheader", { name: /Mapped GL|Institution/ })).toHaveCount(0);

    await page.getByRole("button", { name: /^Actions for / }).first().click();
    await expect(page.getByRole("menuitem", { name: "New Transaction" })).toHaveCount(0);
    await expect(page.getByRole("menuitem", { name: /^(Deactivate|Activate)$/ })).toHaveCount(1);
    await page.keyboard.press("Escape");

    // Bank account: only the name is needed; no account code / GL / cash checkbox.
    await page.getByRole("button", { name: "New Account" }).click();
    await page.getByRole("menuitem", { name: "Bank account" }).click();
    await expect(page.getByRole("heading", { name: "New Bank Account" })).toBeVisible();
    await expect(page.getByLabel(/Account code/)).toHaveCount(0);
    await expect(page.getByLabel(/Mapped GL/)).toHaveCount(0);
    await expect(page.getByLabel("Cash account")).toHaveCount(0);
    await expect(page.getByLabel("Account number", { exact: false })).toBeVisible();
    const bankName = `UX Bank ${Date.now()}`;
    await page.getByLabel("Account name").fill(bankName);
    await page.getByLabel("IBAN").fill("AE00 0000");
    await page.getByRole("button", { name: "Save", exact: true }).click();
    await expect(page.getByText(/Enter a valid IBAN/)).toBeVisible();
    await page.getByLabel("IBAN").fill(freshIban());
    await page.getByRole("button", { name: "Save", exact: true }).click();
    await expect(page.getByRole("heading", { name: bankName })).toBeVisible();
    await expect(page.getByRole("link", { name: /^Transfer/ })).toBeVisible();

    // Cash account.
    await page.goto(`/b/${businessId}/banking/accounts/new?type=cash`);
    await expect(page.getByRole("heading", { name: "New Cash Account" })).toBeVisible();
    await expect(page.getByLabel("IBAN")).toHaveCount(0);
    const cashName = `UX Cash ${Date.now()}`;
    await page.getByLabel("Account name").fill(cashName);
    await page.getByRole("button", { name: "Save", exact: true }).click();
    await expect(page.getByRole("heading", { name: cashName })).toBeVisible();

    await page.goto(`/b/${businessId}/banking/transfers/new`);
    await expect(page.getByRole("heading", { name: "New Transfer" })).toBeVisible();
  });
});
