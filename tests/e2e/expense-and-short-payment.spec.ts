import { expect, test } from "@playwright/test";
import { demoBusinessId, openDemoBusiness } from "./helpers/session";

test("Expense is one of the choices of Record payment, found by the search, and asks for a TRN only with VAT", async ({ page }) => {
  await openDemoBusiness(page);
  const base = `/b/${demoBusinessId()}`;
  await page.goto(`${base}/purchases/payments/new`);
  await page.getByText("Expense", { exact: true }).click();
  await expect(page).toHaveURL(/to=other/);
  await expect(page.locator("#contactTrn")).toHaveCount(0);
  await page.locator("#bankAccountId").click();
  await expect(page.getByRole("option", { name: "Owner's own money" })).toBeVisible();
  await page.keyboard.press("Escape");
  await page.keyboard.press("Control+k");
  await page.keyboard.type("petrol");
  await expect(page.getByText("Record expense", { exact: true })).toBeVisible();
});

test("a reconciliation starts without a bank file", async ({ page }) => {
  await openDemoBusiness(page);
  const base = `/b/${demoBusinessId()}/banking/accounts`;
  await page.goto(`${base}/new?type=bank`);
  await page.getByLabel(/^Account name/).fill(`Paper ${Date.now()}`);
  await page.getByRole("button", { name: /^(Save|Create bank account)$/ }).click();
  await page.waitForURL(/\/banking\/accounts\/[0-9a-f-]{36}/);
  await page.getByRole("link", { name: "Reconcile" }).click();
  await expect(page.getByRole("heading", { name: "Start reconciliation" })).toBeVisible();
  await expect(page.getByText("Import the statement first")).toHaveCount(0);
});
