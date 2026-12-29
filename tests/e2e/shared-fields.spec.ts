import { expect, test } from "@playwright/test";
import { demoBusinessId, openDemoBusiness } from "./helpers/session";

test.describe("Fields and lists that every page shares", () => {
  test.beforeEach(async ({ page }) => {
    await openDemoBusiness(page);
  });

  test("a click marks the number, the wheel leaves it alone, and a copied amount is read", async ({ page, context, browserName, hasTouch }) => {
    await page.goto(`/b/${demoBusinessId()}/sales/quotes/new`);
    // The cursor waits in the first field; not on a touch screen, where it would bring up the keyboard.
    const customer = page.getByRole("combobox", { name: /^Customer/ }).first();
    if (!hasTouch) await expect(customer).toBeFocused();
    const quantity = page.getByLabel("Line 1 quantity");
    const price = page.getByLabel("Line 1 unit price");
    await quantity.click();
    await page.keyboard.type("3");
    await expect(quantity).toHaveValue("3");
    await price.click();
    await page.keyboard.type("1,850.75");
    await expect(price).toHaveValue("1850.75");
    if (!hasTouch) {
      await price.hover();
      await page.mouse.wheel(0, 120);
      await expect(price).toHaveValue("1850.75");
    }
    // Only Chromium lets a test write to the clipboard.
    if (browserName !== "chromium") return;
    await context.grantPermissions(["clipboard-read", "clipboard-write"]);
    await page.evaluate(() => navigator.clipboard.writeText("AED 8,665.25"));
    await quantity.click();
    await price.click();
    await page.keyboard.press("ControlOrMeta+v");
    await expect(price).toHaveValue("8665.25");
  });

  test("a whole number keeps its point, and Enter in a dropdown takes a real match", async ({ page }) => {
    await page.goto(`/b/${demoBusinessId()}/settings/form-defaults?tab=payment-terms`);
    await page.getByRole("button", { name: "Add payment term" }).click();
    const days = page.getByLabel("Days", { exact: true });
    await days.selectText();
    await page.keyboard.type("30.00");
    await expect(days).toHaveValue("30.00");
    await page.keyboard.press("Tab");
    await expect(days).toHaveValue("30");
    await days.click();
    await page.keyboard.type("30.5");
    await page.keyboard.press("Tab");
    await expect(days).toHaveValue("30.5");

    await page.goto(`/b/${demoBusinessId()}/banking/pdcs/new`);
    const customer = page.getByRole("combobox", { name: "Customer", exact: true });
    await customer.click();
    const real = page.getByRole("option").nth(1);
    const name = (await real.innerText()).trim();
    await page.keyboard.type("select");
    await expect(page.getByRole("option", { name: "Select customer…" })).toHaveCount(0);
    await page.keyboard.press("ControlOrMeta+a");
    await page.keyboard.type(name);
    await page.keyboard.press("Enter");
    await expect(customer).toContainText(name);
  });

  test("Escape closes the list first and then the window", async ({ page }) => {
    await page.goto(`/b/${demoBusinessId()}/accounting/chart-of-accounts`);
    await page.getByRole("button", { name: "New account" }).click();
    const dialog = page.getByRole("dialog", { name: "New account" });
    await dialog.getByRole("combobox", { name: "Group" }).click();
    await expect(page.locator("[cmdk-list]")).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(page.locator("[cmdk-list]")).toHaveCount(0);
    await expect(dialog).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(dialog).toHaveCount(0);
  });

  test("on a phone a list shows name, amount, status and menu without pushing it sideways", async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 760 });
    await page.goto(`/b/${demoBusinessId()}/sales/invoices`);
    const row = page.locator(".phone-rows tbody tr").first();
    for (const place of ["name", "amount", "status", "actions"]) await expect(row.locator(`[data-place="${place}"]`)).toBeInViewport({ ratio: 1 });
    await expect(page).toHaveTitle("Sales invoices · UAE Manager");
  });
});
