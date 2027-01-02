import { test, expect, type Page } from "@playwright/test";
import { documentPaper } from "./helpers/paper";
import { demoBusinessId, openDemoBusiness } from "./helpers/session";

// The tester changes of December 2026 in the browser: a delivery note made
// from a sales invoice's More menu, without items or amounts; a payment under
// its new name; a journal entry made by hand; and Settings › Backups with a
// restore. SHOTS=<dir> saves a screenshot of each step.

async function shot(page: Page, name: string) {
  if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/${name}.png`, fullPage: true });
}

test.beforeEach(async ({ page }) => {
  await openDemoBusiness(page);
});

test("a delivery note from a sales invoice: free text, its link on the page and the paper, no amounts", async ({ page }) => {
  const businessId = demoBusinessId();
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.goto(`/b/${businessId}/sales/invoices`);
  const invoice = page.locator("tbody tr", { hasText: "Unpaid" }).first().getByRole("link").first();
  const invoiceNumber = (await invoice.textContent())!.trim();
  await invoice.click();
  await page.waitForURL(/\/sales\/invoices\/[^/]+$/);
  await page.getByRole("button", { name: "Convert", exact: true }).click();
  await shot(page, "invoice-convert-menu");
  await page.getByRole("menuitem", { name: "Delivery note", exact: true }).click();
  await page.waitForURL(/\/sales\/delivery-notes\/new\?invoiceId=/);
  await expect(page.locator("main").getByRole("checkbox", { name: "Sales invoice", exact: true })).toBeChecked();
  await expect(page.locator("main")).not.toContainText("Unit price");
  await shot(page, "delivery-note-form");

  await page.getByRole("button", { name: "Add line", exact: true }).first().click();
  const lines = page.locator("[aria-label^='Line '][aria-label$=' description']");
  await lines.last().click();
  await page.keyboard.type("Handover of keys");
  const updateStock = page.getByRole("checkbox", { name: "Update stock" });
  if (await updateStock.isVisible()) await updateStock.uncheck();
  await page.getByRole("button", { name: "Post delivery note" }).click();
  await page.waitForURL(/\/sales\/delivery-notes\/[0-9a-f-]{36}/);
  const paper = documentPaper(page);
  await expect(paper.locator(".l-title").first()).toHaveText("DELIVERY NOTE");
  await expect(paper).toContainText("Handover of keys");
  await expect(paper).toContainText(invoiceNumber);
  await expect(paper).not.toContainText("Unit price");
  await shot(page, "delivery-note");
  await page.getByRole("tab", { name: "Details", exact: true }).click();
  await expect(page.getByRole("link", { name: new RegExp(invoiceNumber) }).first()).toBeVisible();
  expect(errors).toEqual([]);
});

test("Payments and journal entries: the names and the new entry form", async ({ page }) => {
  const businessId = demoBusinessId();
  await page.goto(`/b/${businessId}/purchases/payments`);
  await expect(page.getByRole("heading", { name: "Payments", exact: true })).toBeVisible();
  await expect(page.locator("body")).not.toContainText(/supplier payment/i);
  await page.goto(`/b/${businessId}/accounting/journal/new`);
  await expect(page.getByRole("heading", { name: /journal entry/i }).first()).toBeVisible();
  await shot(page, "journal-entry-form");
  await page.goto(`/b/${businessId}/sales/invoices`);
  await page.locator("tbody tr", { hasText: /Paid|Unpaid|Overdue|Partial/ }).first().getByRole("link").first().click();
  await page.getByRole("tab", { name: "Details", exact: true }).click();
  await expect(page.getByText(/^JE-/).first()).toBeVisible();
  await shot(page, "invoice-details");
});

test("Backups: back up, change something, restore, and the change is gone", async ({ page }) => {
  const businessId = demoBusinessId();
  await page.goto(`/b/${businessId}/settings/backups`);
  await page.getByRole("button", { name: "Back up now" }).click();
  await expect(page.locator("tbody tr").first()).toContainText("Manual");
  await shot(page, "backups");

  await page.goto(`/b/${businessId}/customers/new`);
  await page.getByLabel(/customer name/i).first().fill("Added after the backup");
  await page.locator('main button[type="submit"]').first().click();
  await expect(page.getByRole("heading", { name: "Added after the backup" })).toBeVisible();

  await page.goto(`/b/${businessId}/settings/backups`);
  const row = page.locator("tbody tr", { hasText: "Manual" }).first();
  await row.getByRole("button", { name: /More|actions/i }).first().click();
  await page.getByRole("menuitem", { name: "Restore" }).click();
  await expect(page.getByRole("alertdialog")).toContainText("A backup of the business as it is now is made first");
  await shot(page, "restore-confirm");
  await page.getByRole("alertdialog").getByRole("button", { name: "Restore", exact: true }).click();
  await expect(page.getByText(/^Restored/).first()).toBeVisible({ timeout: 60_000 });
  await expect(page.locator("tbody tr", { hasText: "Before a restore" })).toHaveCount(1);
  await page.goto(`/b/${businessId}/customers?q=Added%20after`);
  await expect(page.getByText("Added after the backup")).toHaveCount(0);
});
