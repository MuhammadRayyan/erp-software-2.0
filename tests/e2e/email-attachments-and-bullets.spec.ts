import { test, expect } from "@playwright/test";
import { withEmailConnected } from "./helpers/email";
import { demoBusinessId, openDemoBusiness } from "./helpers/session";

test.describe("Bullet styles and email attachments", () => {
  test.beforeEach(async ({ page }) => {
    await openDemoBusiness(page);
  });

  test("the section editor turns a list into arrow, square or dash bullets", async ({ page }) => {
    const businessId = demoBusinessId();
    await page.goto(`/b/${businessId}/settings/form-defaults?tab=terms`);
    await page.getByRole("tab", { name: "Terms & conditions" }).click();
    await page.getByRole("button", { name: "Add section" }).click();
    const dialog = page.getByRole("dialog");
    const editor = dialog.getByRole("textbox", { name: "Default text" });
    await editor.click();
    await page.keyboard.type("50% advance");
    await dialog.getByRole("button", { name: "Bullet style" }).click();
    await page.getByRole("menuitem", { name: "Arrow bullets" }).click();
    await expect(editor.locator("ul[data-bullet-style='arrow'] li")).toHaveText("50% advance");
    await dialog.getByRole("button", { name: "Bullet style" }).click();
    await page.getByRole("menuitem", { name: "Square bullets" }).click();
    await expect(editor.locator("ul[data-bullet-style='square']")).toHaveCount(1);
    await dialog.getByRole("button", { name: "Bullet style" }).click();
    await page.getByRole("menuitem", { name: "Round bullets" }).click();
    await expect(editor.locator("ul:not([data-bullet-style])")).toHaveCount(1);
    await page.keyboard.press("Escape");
  });

  test("files are added to an email with their sizes, within the limit; programs are refused", async ({ page }) => {
    await withEmailConnected(async () => {
      const businessId = demoBusinessId();
      await page.goto(`/b/${businessId}/sales/invoices`);
      await page.locator("tbody tr").first().click();
      await page.waitForURL(/\/sales\/invoices\/[0-9a-f-]{36}/);
      await page.goto(`${page.url().split("?")[0]}?composeEmail=1`);
      const dialog = page.getByRole("dialog");
      await expect(dialog.getByText("Attachments", { exact: true })).toBeVisible();
      // The mail server there says nothing: the default limit.
      await expect(dialog.getByText(/of 20 MB$/)).toBeVisible();

      await dialog.getByLabel("Add attachments").setInputFiles([
        { name: "drawings.zip", mimeType: "application/zip", buffer: Buffer.alloc(300 * 1024, 1) },
        { name: "setup.exe", mimeType: "application/octet-stream", buffer: Buffer.alloc(10, 1) },
      ]);
      await expect(dialog.getByText("drawings.zip")).toBeVisible();
      await expect(dialog.getByText("300 KB", { exact: true })).toBeVisible();
      await expect(dialog.getByText("setup.exe")).toHaveCount(0);
      await expect(page.getByText("A file wasn't attached")).toBeVisible();

      // Too big for what is left of the limit.
      await dialog.getByLabel("Add attachments").setInputFiles([{ name: "survey.zip", mimeType: "application/zip", buffer: Buffer.alloc(21 * 1024 * 1024, 1) }]);
      await expect(dialog.getByText("survey.zip")).toHaveCount(0);

      await dialog.getByRole("button", { name: "Remove drawings.zip" }).click();
      await expect(dialog.getByText("drawings.zip")).toHaveCount(0);
    });
  });
});
