import { test, expect } from "@playwright/test";
import { readFileSync } from "node:fs";
import { login } from "./helpers/session";

function businessId() { return (JSON.parse(readFileSync(process.env.ERP_BROWSER_META!, "utf8")) as { businessId: string }).businessId; }

test("warehouse users see a useful permission state and no financial data", async ({ page }) => {
  await login(page, "warehouse");
  await page.goto(`/b/${businessId()}/overview`);
  await expect(page.getByRole("heading", { name: "Overview", exact: true })).toBeVisible();
  await expect(page.getByRole("heading", { name: "You can't open this page" })).toBeVisible();
  await expect(page.getByText("Posted sales", { exact: true })).toHaveCount(0);
  await expect(page.getByText("Bank & cash", { exact: true })).toHaveCount(0);
  await expect(page.getByRole("heading", { name: "Recent Invoices" })).toHaveCount(0);
});

test("view-only sales users cannot open create forms or export invoices", async ({ page }) => {
  await login(page, "salesviewer");
  await page.goto(`/b/${businessId()}/sales/invoices/new`);
  await expect(page.getByRole("heading", { name: "You can't open this page" })).toBeVisible();
  await expect(page.getByRole("button", { name: /save|post/i })).toHaveCount(0);
  const response = await page.request.get(`/api/businesses/${businessId()}/documents/sales-invoice/not-a-document/pdf`);
  expect(response.status()).toBe(403);
});

test("create-only sales users can save a draft but are not offered posting", async ({ page }) => {
  await login(page, "creator");
  await page.goto(`/b/${businessId()}/sales/invoices/new`);
  await expect(page.getByRole("button", { name: /save.*draft/i })).toBeVisible();
  await expect(page.getByRole("button", { name: /save.*post|post invoice/i })).toHaveCount(0);
});

test("administrator payroll uses the shared footer and preserves input after validation", async ({ page }) => {
  await login(page, "admin");
  await page.goto(`/b/${businessId()}/payroll/payslips/new`);
  await expect(page.getByRole("heading", { name: "New payslip", exact: true })).toBeVisible();
  await page.getByRole("checkbox", { name: "Notes", exact: true }).check();
  const notes = page.getByRole("textbox", { name: "Notes", exact: true });
  await notes.fill("Synthetic monthly payroll");
  await page.getByRole("button", { name: "Save draft", exact: true }).click();
  await expect(page.getByRole("alert").filter({ hasText: "Choose an employee" })).toBeVisible();
  await expect(notes).toHaveValue("Synthetic monthly payroll");
  await expect(page.getByRole("link", { name: "Cancel", exact: true })).toBeVisible();
});

test("mobile restricted overview stays within the viewport", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await login(page, "warehouse");
  await page.goto(`/b/${businessId()}/overview`);
  await expect(page.getByRole("heading", { name: "You can't open this page" })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1)).toBe(true);
});
