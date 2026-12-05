import { test, expect } from "@playwright/test";
import { demoBusinessId, openDemoBusiness } from "./helpers/session";

test.describe("Dropdowns: record pickers search, fixed lists don't", () => {
  test.beforeEach(async ({ page }) => {
    await openDemoBusiness(page);
  });

  test("typing or pasting on a closed record picker opens it filtered; short fixed lists have no search box", async ({ page }) => {
    await page.goto(`/b/${demoBusinessId()}/sales/invoices/new`);
    const customer = page.getByRole("combobox", { name: /^Customer/ }).first();

    // Type: the first letter opens the list with that search.
    await customer.focus();
    await page.keyboard.type("a");
    const search = page.locator("[cmdk-input]");
    await expect(search).toBeVisible();
    await expect(search).toHaveValue("a");
    await page.keyboard.press("Escape");

    // Paste: the clipboard text becomes the search.
    await customer.focus();
    await customer.evaluate((element) => {
      const transfer = new DataTransfer();
      transfer.setData("text/plain", "ABC Trading\nsecond line ignored");
      element.dispatchEvent(new ClipboardEvent("paste", { clipboardData: transfer, bubbles: true, cancelable: true }));
    });
    await expect(search).toHaveValue("ABC Trading");
    await expect(page.locator("[cmdk-item][data-option-value]").filter({ hasText: "ABC Trading" }).first()).toBeVisible();
    await page.keyboard.press("Escape");

    // A short fixed list (discount type) opens without a search box.
    await page.getByText("Discount on total").click();
    await page.getByLabel("Discount on total type").click();
    await expect(page.locator("[cmdk-item]").first()).toBeVisible();
    await expect(page.locator("[cmdk-input]")).toHaveCount(0);
  });
});
