import { expect, test } from "@playwright/test";
import { demoBusinessId, openDemoBusiness } from "./helpers/session";

test("a posted receipt is edited in place: new amount and date, same number, with its posting history", async ({ page }) => {
  await openDemoBusiness(page);
  const business = `/b/${demoBusinessId()}`;
  await page.goto(`${business}/customers/new`);
  const name = `Edit receipt ${Date.now()}`;
  await page.getByLabel(/^Customer name/).fill(name);
  await page.getByRole("button", { name: /^(Create|Save) customer$/ }).click();
  await expect(page).toHaveURL(/\/customers\/[a-f0-9-]{36}/);
  const customerId = new URL(page.url()).pathname.split("/").pop()!;

  await page.goto(`${business}/sales/receipts/new?customerId=${customerId}&amount=100`);
  await page.getByRole("button", { name: "Post receipt", exact: true }).click();
  await expect(page).toHaveURL(/\/sales\/receipts\/[a-f0-9-]{36}/);
  const number = (await page.getByRole("heading", { level: 1 }).innerText()).trim();

  await page.getByRole("link", { name: "Edit", exact: true }).click();
  await expect(page.getByRole("heading", { name: `Edit receipt ${number}` })).toBeVisible();
  await expect(page.getByLabel(/^Amount received/)).toHaveValue("100.00");
  await page.getByLabel(/^Amount received/).fill("80.50");
  await page.getByLabel(/^Receipt date/).fill("2026-12-01");
  await page.getByRole("button", { name: "Save changes", exact: true }).click();

  await expect(page).toHaveURL(new RegExp(`/sales/receipts/[a-f0-9-]{36}(\\?.*)?$`));
  await expect(page.getByRole("heading", { level: 1, name: number })).toBeVisible();
  await expect(page.locator("header, main").getByText("AED 80.50").first()).toBeVisible();
  await page.getByRole("link", { name: /Amended 1×/ }).click();
  await page.getByText("Posting history", { exact: true }).click();
  await expect(page.getByText("Earlier posting (replaced)")).toBeVisible();
  await expect(page.getByText("Reversal of an earlier posting")).toBeVisible();
});
