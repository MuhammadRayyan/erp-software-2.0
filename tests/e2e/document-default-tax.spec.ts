import { test, expect, type Page } from "@playwright/test";
import { demoBusinessId, openDemoBusiness } from "./helpers/session";
import { selectComboboxByIndex, selectComboboxOption } from "./helpers/combobox";

// Tax codes every business starts with (business baseline).
const NO_VAT = "tax-no-vat";
const VAT_5 = "tax-uae-vat-5";

const totalsRow = (page: Page, label: string | RegExp) => page.locator("dl > div").filter({ has: page.locator("dt", { hasText: label }) }).first();
const defaultTax = (page: Page) => page.getByLabel("Default tax", { exact: true });
const lineTaxCode = (page: Page, line: number) => page.getByRole("combobox", { name: `Line ${line} tax code` });

async function newQuote(page: Page) {
  await page.goto(`/b/${demoBusinessId()}/sales/quotes/new`);
  await selectComboboxByIndex(page, page.getByRole("combobox", { name: "Customer" }), 0);
  const inclusive = page.getByRole("checkbox", { name: "Prices include VAT" });
  if (await inclusive.isChecked()) await inclusive.click();
}

test.describe("Default tax on documents", () => {
  test.beforeEach(async ({ page }) => {
    await openDemoBusiness(page);
  });

  test("a restored draft keeps No VAT: a new line takes it, VAT stays 0.00", async ({ page }) => {
    test.setTimeout(120_000);
    await newQuote(page);
    await selectComboboxOption(page, defaultTax(page), NO_VAT);
    await page.getByLabel("Line 1 description").fill("Annual retainer");
    await page.getByLabel("Line 1 unit price").fill("100");
    await expect(totalsRow(page, /^VAT$/)).toContainText("0.00");
    // The draft is kept a second after the last change.
    await page.waitForTimeout(1_600);

    await page.reload();
    await page.getByRole("button", { name: "Continue", exact: true }).click();
    await expect(page.getByLabel("Line 1 description")).toHaveValue("Annual retainer");
    await expect(defaultTax(page)).toContainText("No VAT");

    await page.getByRole("button", { name: /Add line/i }).first().click();
    await page.getByLabel("Line 2 description").fill("Call-out");
    await page.getByLabel("Line 2 unit price").fill("50");
    await expect(totalsRow(page, /^Total before VAT$/)).toContainText("150.00");
    await expect(totalsRow(page, /^VAT$/)).toContainText("0.00");
    await expect(totalsRow(page, /^Total$/)).toContainText("150.00");
    await expect(defaultTax(page)).toContainText("No VAT");
    // The lines agree, so the Tax code column stays hidden.
    await expect(lineTaxCode(page, 2)).toHaveCount(0);
  });

  test("a restored draft with mixed codes and a line discount brings back the Tax code and Discount columns", async ({ page }) => {
    test.setTimeout(120_000);
    await newQuote(page);
    await selectComboboxOption(page, defaultTax(page), VAT_5);
    await page.getByLabel("Line 1 description").fill("Consulting");
    await page.getByLabel("Line 1 unit price").fill("100");
    await page.getByRole("button", { name: /Add line/i }).first().click();
    await page.getByLabel("Line 2 description").fill("Licence");
    await page.getByLabel("Line 2 unit price").fill("200");
    await page.getByRole("button", { name: "Line columns" }).click();
    for (const name of ["Discount", "Tax code"]) {
      const box = page.getByRole("checkbox", { name, exact: true });
      if (!(await box.isChecked())) await box.click();
    }
    await page.keyboard.press("Escape");
    await selectComboboxOption(page, lineTaxCode(page, 1), NO_VAT);
    await selectComboboxOption(page, page.getByLabel("Line 2 discount type"), "percentage");
    await page.getByLabel("Line 2 discount value").fill("10");
    // 200 − 10% = 180 at 5%.
    await expect(totalsRow(page, /^VAT$/)).toContainText("9.00");
    await page.waitForTimeout(1_600);

    // A fresh page starts with both columns hidden; restoring brings them back.
    await page.reload();
    await expect(lineTaxCode(page, 1)).toHaveCount(0);
    await expect(page.getByLabel("Line 1 discount value")).toHaveCount(0);
    await page.getByRole("button", { name: "Continue", exact: true }).click();
    await expect(lineTaxCode(page, 1)).toContainText("No VAT");
    await expect(lineTaxCode(page, 2)).toContainText("UAE VAT 5%");
    await expect(page.getByLabel("Line 2 discount value")).toHaveValue("10");
    await expect(defaultTax(page)).toContainText("Mixed");
    await expect(totalsRow(page, /^VAT$/)).toContainText("9.00");
  });

  test("mixed lines show Mixed and the Tax code column; choosing No VAT clears VAT on every line", async ({ page }) => {
    test.setTimeout(120_000);
    await newQuote(page);
    await selectComboboxOption(page, defaultTax(page), VAT_5);
    await page.getByLabel("Line 1 description").fill("Consulting");
    await page.getByLabel("Line 1 unit price").fill("100");
    await page.getByRole("button", { name: /Add line/i }).first().click();
    await page.getByLabel("Line 2 description").fill("Licence");
    await page.getByLabel("Line 2 unit price").fill("200");
    await expect(totalsRow(page, /^VAT$/)).toContainText("15.00");

    // Give line 1 its own code through the Tax code column.
    await page.getByRole("button", { name: "Line columns" }).click();
    await page.getByRole("checkbox", { name: "Tax code", exact: true }).click();
    await page.keyboard.press("Escape");
    await selectComboboxOption(page, lineTaxCode(page, 1), NO_VAT);
    await expect(defaultTax(page)).toContainText("Mixed");
    await expect(totalsRow(page, /^VAT$/)).toContainText("10.00");

    // A new line on mixed lines takes the last line's code (5%).
    await page.getByRole("button", { name: /Add line/i }).first().click();
    await expect(lineTaxCode(page, 3)).toContainText("UAE VAT 5%");
    await page.getByLabel("Line 3 description").fill("Support");
    await page.getByLabel("Line 3 unit price").fill("20");
    await expect(totalsRow(page, /^VAT$/)).toContainText("11.00");

    await page.getByRole("button", { name: "Save draft" }).click();
    await expect(page.locator("h1.page-title")).toHaveText(/^DRAFT-SQ-\d+$/);

    // Editing: Default tax says Mixed and the Tax code column is shown without asking.
    await page.getByRole("link", { name: "Edit", exact: true }).click();
    await expect(defaultTax(page)).toContainText("Mixed");
    await expect(lineTaxCode(page, 1)).toContainText("No VAT");
    await expect(lineTaxCode(page, 2)).toContainText("UAE VAT 5%");
    await expect(totalsRow(page, /^VAT$/)).toContainText("11.00");

    // Choosing No VAT puts every line on it.
    await selectComboboxOption(page, defaultTax(page), NO_VAT);
    await expect(defaultTax(page)).toContainText("No VAT");
    for (const line of [1, 2, 3]) await expect(lineTaxCode(page, line)).toContainText("No VAT");
    await expect(totalsRow(page, /^VAT$/)).toContainText("0.00");
    await expect(totalsRow(page, /^Total$/)).toContainText("320.00");

    // And a line added now takes No VAT too.
    await page.getByRole("button", { name: /Add line/i }).first().click();
    await expect(lineTaxCode(page, 4)).toContainText("No VAT");
  });
});
