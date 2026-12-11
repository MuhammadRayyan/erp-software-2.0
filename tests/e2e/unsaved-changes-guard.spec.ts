import { test, expect } from "@playwright/test";
import { demoBusinessId, openDemoBusiness } from "./helpers/session";

test.describe("Unsaved changes guard", () => {
  test.beforeEach(async ({ page }) => {
    await openDemoBusiness(page);
  });

  test("a form with unsaved changes warns before leaving, and keeps warning until answered", async ({ page }) => {
    await page.goto(`/b/${demoBusinessId()}/customers/new`);
    await page.getByLabel("Customer name").fill(`Guard check ${Date.now()}`);
    await page.getByLabel("Business modules").getByRole("link", { name: "Customers", exact: true }).click();
    const leave = page.getByText(/Leave (this page|with unsaved changes)\?/);
    await expect(leave).toBeVisible();
    await page.waitForTimeout(1500);
    await expect(leave, "stays open while the form is still unsaved").toBeVisible();
    await page.getByRole("button", { name: "Stay" }).click();
    await expect(page).toHaveURL(/\/customers\/new$/);
    await expect(page.getByLabel("Customer name")).not.toHaveValue("");
  });

  test("clicking away while a save is still running: once it is saved, the warning closes by itself", async ({ page }) => {
    test.setTimeout(60_000);
    const name = `Guard slow save ${Date.now()}`;
    await page.goto(`/b/${demoBusinessId()}/customers/new`);
    await page.getByLabel("Customer name").fill(name);
    // Hold the save on the way to the server so there is time to click away mid-save.
    let held = false;
    await page.route("**/*", async (route) => {
      const request = route.request();
      if (!held && request.method() === "POST" && request.headers()["next-action"]) {
        held = true;
        await new Promise((resolve) => setTimeout(resolve, 2500));
      }
      await route.continue();
    });
    await page.getByRole("button", { name: "Save customer" }).click();
    await page.getByLabel("Business modules").getByRole("link", { name: "Sales invoices", exact: true }).click();
    const leave = page.getByText(/Leave (this page|with unsaved changes)\?/);
    await expect(leave).toBeVisible();
    // The save finishes and opens the new customer; the out-of-date warning goes away.
    await expect(page.getByRole("heading", { name })).toBeVisible({ timeout: 15_000 });
    await expect(leave).toBeHidden();
    expect(held).toBe(true);
  });
});
