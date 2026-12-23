import { expect, test, type Page } from "@playwright/test";
import { demoBusinessId, openDemoBusiness } from "./helpers/session";

// Import from a CSV file: a file with a bad row imports nothing and says why;
// the corrected one adds its rows and skips the name already there.

const run = Date.now().toString(36);

test.beforeEach(async ({ page }) => {
  await openDemoBusiness(page);
});

async function chooseFile(page: Page, text: string) {
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("CSV file").setInputFiles({ name: "list.csv", mimeType: "text/csv", buffer: Buffer.from(text) });
  await expect(dialog.getByRole("heading", { name: "Match the columns" })).toBeVisible();
  return dialog;
}

test("customers: a bad row keeps every row out until the file is corrected", async ({ page }) => {
  const customers = `/b/${demoBusinessId()}/customers`;
  await page.goto(customers);
  await page.getByRole("button", { name: "Import", exact: true }).click();

  const download = page.waitForEvent("download");
  await page.getByRole("dialog").getByRole("button", { name: "Download template" }).click();
  expect((await download).suggestedFilename()).toBe("customers-template.csv");

  let dialog = await chooseFile(page, `Name,E-mail,TRN\nImport ${run},hello@import.example,\nBroken ${run},hello@import.example,1.00235E+14\n`);
  await expect(dialog.getByRole("combobox", { name: "Email" })).toContainText("E-mail");
  await dialog.getByRole("button", { name: "Continue" }).click();
  await expect(dialog.getByRole("alert")).toContainText("1 row to correct in the file");
  await expect(dialog.locator("tbody tr").first()).toContainText("Excel shortened this number");
  await expect(dialog.getByRole("button", { name: /^Import 1 customer$/ })).toBeDisabled();

  await dialog.getByRole("button", { name: "Back" }).click();
  await dialog.getByRole("button", { name: "Back" }).click();
  dialog = await chooseFile(page, `Name,E-mail\nImport ${run},hello@import.example\nabc  TRADING llc,\n`);
  await dialog.getByRole("button", { name: "Continue" }).click();
  await expect(dialog.getByRole("status")).toContainText("1 customer to add, 1 row skipped.");
  await expect(dialog.locator("tbody tr").first()).toContainText("Customer name is already in your customers");
  await dialog.getByRole("button", { name: "Import 1 customer" }).click();
  await expect(page.getByText("1 customer added, 1 row skipped")).toBeVisible();
  await expect(dialog).toBeHidden();

  await page.goto(`${customers}?q=${run}`);
  await expect(page.locator("tbody tr")).toHaveCount(1);
  await expect(page.locator("tbody tr")).toContainText(`Import ${run}`);
});

test("suppliers, items and opening balances have the same import", async ({ page }) => {
  const base = `/b/${demoBusinessId()}`;
  for (const [path, title] of [["suppliers", "Import suppliers"], ["inventory/items", "Import items"], ["settings/opening-balances", "Import opening balances"]]) {
    await page.goto(`${base}/${path}`);
    await page.getByRole("button", { name: "Import", exact: true }).click();
    await expect(page.getByRole("dialog", { name: title })).toBeVisible();
    await page.keyboard.press("Escape");
  }
});
