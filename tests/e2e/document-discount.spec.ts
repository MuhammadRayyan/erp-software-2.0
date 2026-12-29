import { test, expect, type Page } from "@playwright/test";
import { demoBusinessId, openDemoBusiness } from "./helpers/session";
import { selectComboboxByIndex, selectComboboxOption } from "./helpers/combobox";
import { documentPaper } from "./helpers/paper";

// Set DOCUMENT_DISCOUNT_SHOTS to a folder to save screenshots of each step.
const shotsDir = process.env.DOCUMENT_DISCOUNT_SHOTS;
async function shot(page: Page, name: string) {
  if (shotsDir) await page.screenshot({ path: `${shotsDir}/${name}.png`, fullPage: true });
}

const totalsRow = (page: Page, label: string | RegExp) => page.locator("dl > div").filter({ has: page.locator("dt", { hasText: label }) }).first();

test.describe("Discount on total", () => {
  test.beforeEach(async ({ page }) => {
    await openDemoBusiness(page);
  });

  test("sales quote: percentage and amount, tax-inclusive and exclusive, saved and shown on the document", async ({ page }) => {
    test.setTimeout(120_000);
    const businessId = demoBusinessId();
    await page.goto(`/b/${businessId}/sales/quotes/new`);
    await selectComboboxByIndex(page, page.getByRole("combobox", { name: "Customer" }), 0);
    await page.getByLabel("Line 1 description").fill("Panel");
    await page.getByLabel("Line 1 unit price").fill("105");

    // Tax-exclusive first: 105 net + 5% VAT.
    const inclusive = page.getByRole("checkbox", { name: "Amounts are tax inclusive" });
    if (await inclusive.isChecked()) await inclusive.click();
    await expect(page.getByLabel("Discount on total value")).toHaveCount(0);
    await page.getByRole("checkbox", { name: "Discount on total" }).click();
    await expect(page.getByLabel("Discount on total value")).toBeFocused();
    await page.keyboard.type("10");
    await expect(totalsRow(page, /^Total before discount$/)).toContainText("105.00");
    await expect(totalsRow(page, "Discount (10%)")).toContainText("-");
    await expect(totalsRow(page, "Discount (10%)")).toContainText("10.50");
    await expect(totalsRow(page, "Total before VAT")).toContainText("94.50");
    await expect(totalsRow(page, /^VAT$/)).toContainText("4.73"); // 5% of 94.50 = 4.725 → 4.73
    await expect(totalsRow(page, /^Total$/)).toContainText("99.23");
    await shot(page, "01-exclusive-percentage");

    // A percentage over 100 is flagged on the field.
    await page.getByLabel("Discount on total value").fill("120");
    await expect(page.getByText("A percentage can't be more than 100.")).toBeVisible();

    // Tax-inclusive with a fixed amount: the total drops by exactly that amount.
    await inclusive.click();
    await selectComboboxOption(page, page.getByLabel("Discount on total type"), "fixed");
    await page.getByLabel("Discount on total value").fill("10.50");
    await expect(totalsRow(page, "Discount")).toContainText("10.00"); // net value of 10.50 gross
    await expect(totalsRow(page, "Total before VAT")).toContainText("90.00");
    await expect(totalsRow(page, /^VAT$/)).toContainText("4.50");
    await expect(totalsRow(page, /^Total$/)).toContainText("94.50");
    await shot(page, "02-inclusive-amount");

    await page.getByRole("button", { name: "Save draft" }).click();
    await expect(page.locator("h1.page-title")).toHaveText(/^DRAFT-SQ-\d+$/);
    const sheet = documentPaper(page);
    await expect(sheet).toContainText("Total before VAT");
    await expect(sheet).toContainText("90.00");
    await expect(sheet).toContainText("4.50");
    await expect(sheet).toContainText("94.50");
    await shot(page, "03-document");

    // Editing keeps the discount; unticking removes it.
    await page.getByRole("link", { name: "Edit", exact: true }).click();
    await expect(page.getByRole("checkbox", { name: "Discount on total" })).toBeChecked();
    await expect(page.getByLabel("Discount on total value")).toHaveValue("10.50");
    await page.getByRole("checkbox", { name: "Discount on total" }).click();
    await expect(totalsRow(page, /^Total$/)).toContainText("105.00");
    await expect(page.getByText("Total before discount")).toHaveCount(0);
  });

  test("purchase order: discount on total over two lines", async ({ page }) => {
    test.setTimeout(120_000);
    const businessId = demoBusinessId();
    await page.goto(`/b/${businessId}/purchases/orders/new`);
    await selectComboboxByIndex(page, page.getByRole("combobox", { name: "Supplier" }), 0);
    const inclusive = page.getByRole("checkbox", { name: "Amounts are tax inclusive" });
    if (await inclusive.isChecked()) await inclusive.click();
    await page.getByLabel("Line 1 description").fill("Cable");
    await page.getByLabel("Line 1 unit price").fill("200");
    await page.getByRole("button", { name: /Add line/i }).first().click();
    await page.getByLabel("Line 2 description").fill("Fittings");
    await page.getByLabel("Line 2 unit price").fill("100");
    await page.getByRole("checkbox", { name: "Discount on total" }).click();
    await selectComboboxOption(page, page.getByLabel("Discount on total type"), "fixed");
    await page.getByLabel("Discount on total value").fill("30");
    await expect(totalsRow(page, "Total before VAT")).toContainText("270.00");
    await expect(totalsRow(page, /^VAT$/)).toContainText("13.50");
    await expect(totalsRow(page, /^Total$/)).toContainText("283.50");
    await page.getByRole("button", { name: "Save draft" }).click();
    await expect(page.locator("h1.page-title")).toHaveText(/^DRAFT-PO-\d+$/);
    const sheet = documentPaper(page);
    await expect(sheet).toContainText("Total before VAT");
    await expect(sheet).toContainText("270.00");
    await expect(sheet).toContainText("13.50");
    await expect(sheet).toContainText("283.50");
    await shot(page, "04-purchase-order");
  });
});
