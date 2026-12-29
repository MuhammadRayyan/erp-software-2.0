import { test, expect } from "@playwright/test";
import { demoBusinessId, openDemoBusiness } from "./helpers/session";

// Settings lists show Edit and a red Delete on every row, with the rest in the
// row "⋯" menu. A PDF template is renamed from the pencil next to its title.

const stamp = () => Date.now().toString().slice(-6);

test.describe("Settings row actions", () => {
  test.beforeEach(async ({ page }) => {
    await openDemoBusiness(page);
  });

  test("payment terms: Edit and Delete on the row, Make default in the menu", async ({ page }) => {
    const businessId = demoBusinessId();
    const name = `Row actions term ${stamp()}`;
    await page.goto(`/b/${businessId}/settings/form-defaults?tab=payment-terms`);
    await page.getByRole("button", { name: "Add payment term", exact: true }).click();
    const dialog = page.getByRole("dialog");
    await dialog.locator("#termName").fill(name);
    await dialog.locator("#daysCount").fill("0");
    await dialog.getByRole("button", { name: "Add payment term", exact: true }).click();

    const row = page.locator(`[data-settings-row="${name}"]`);
    await expect(row).toContainText("0 days from invoice date");

    // Clicking the row opens the same dialog as its Edit button.
    await row.getByText(name, { exact: true }).click();
    await expect(dialog.getByRole("heading", { name: "Edit payment term" })).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(dialog).toBeHidden();

    await row.getByRole("button", { name: `Edit ${name}`, exact: true }).click();
    await dialog.locator("#daysCount").fill("45");
    await dialog.getByRole("button", { name: "Save changes", exact: true }).click();
    await expect(row).toContainText("45 days from invoice date");

    await row.getByRole("button", { name: `Actions for ${name}`, exact: true }).click();
    const menu = page.getByRole("menu");
    await expect(menu.getByRole("menuitem", { name: "Make default", exact: true })).toBeVisible();
    await expect(menu.getByRole("menuitem", { name: "Edit", exact: true })).toHaveCount(0);
    await expect(menu.getByRole("menuitem", { name: "Delete", exact: true })).toHaveCount(0);
    await page.keyboard.press("Escape");

    // Cancelling the confirmation keeps the row.
    await row.getByRole("button", { name: `Delete ${name}`, exact: true }).click();
    await page.getByRole("alertdialog").getByRole("button", { name: "Cancel" }).click();
    await expect(row).toBeVisible();
    await row.getByRole("button", { name: `Delete ${name}`, exact: true }).click();
    await page.getByRole("alertdialog").getByRole("button", { name: "Delete payment term" }).click();
    await expect(row).toHaveCount(0);
  });

  test("PDF templates: Standard can only be cloned; a template is edited, renamed in place and deleted", async ({ page }) => {
    const businessId = demoBusinessId();
    const name = `Row actions template ${stamp()}`;
    const renamed = `${name} renamed`;
    await page.goto(`/b/${businessId}/settings/document-templates`);

    const standard = page.locator('[data-settings-row="Standard"]');
    await expect(standard).toBeVisible();
    await expect(standard.getByRole("link", { name: "Edit Standard", exact: true })).toHaveCount(0);
    await expect(standard.getByRole("button", { name: "Delete Standard", exact: true })).toHaveCount(0);
    await standard.getByRole("button", { name: "Actions for Standard", exact: true }).click();
    await expect(page.getByRole("menuitem", { name: "Duplicate", exact: true })).toBeVisible();
    await expect(page.getByRole("menuitem", { name: "Rename", exact: true })).toHaveCount(0);
    await page.getByRole("menuitem", { name: "Duplicate", exact: true }).click();
    await page.locator("#template-name").fill(name);
    await page.getByRole("button", { name: "Create and edit" }).click();

    // The edit page: the pencil turns the title into a text box.
    await expect(page.getByRole("heading", { name, exact: true })).toBeVisible({ timeout: 20_000 });
    await page.getByRole("button", { name: `Rename ${name}`, exact: true }).click();
    const box = page.getByRole("textbox", { name: "Template name" });
    await expect(box).toBeFocused();
    // Esc leaves the name as it was.
    await box.fill("Thrown away");
    await box.press("Escape");
    await expect(page.getByRole("heading", { name, exact: true })).toBeVisible();
    await expect(page.getByRole("button", { name: `Rename ${name}`, exact: true })).toBeFocused();
    // An empty name is refused and the box stays open.
    await page.getByRole("button", { name: `Rename ${name}`, exact: true }).click();
    await box.fill("   ");
    await box.press("Enter");
    await expect(page.getByText("Enter a name for the template.")).toBeVisible();
    await expect(box).toBeVisible();
    await box.fill(renamed);
    await box.press("Enter");
    await expect(page.getByText("Template renamed")).toBeVisible();
    await expect(page.getByRole("heading", { name: renamed, exact: true })).toBeVisible();

    // Back on the list: the renamed template has Edit (a link to its page) and Delete.
    await page.goto(`/b/${businessId}/settings/document-templates`);
    const row = page.locator(`[data-settings-row="${renamed}"]`);
    await expect(row.getByRole("link", { name: `Edit ${renamed}`, exact: true })).toHaveAttribute("href", /\/settings\/document-templates\/[^/]+$/);
    await row.getByRole("button", { name: `Actions for ${renamed}`, exact: true }).click();
    await expect(page.getByRole("menuitem", { name: "Rename", exact: true })).toBeVisible();
    await page.keyboard.press("Escape");
    await row.getByRole("button", { name: `Delete ${renamed}`, exact: true }).click();
    await page.getByRole("alertdialog").getByRole("button", { name: "Delete template" }).click();
    await expect(row).toHaveCount(0);
  });
});
