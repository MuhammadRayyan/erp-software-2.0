import { test, expect } from "@playwright/test";
import { readFileSync } from "node:fs";
import { login } from "./helpers/session";

const { businessId } = JSON.parse(readFileSync(process.env.ERP_BROWSER_META!, "utf8")) as { businessId: string };

test.use({ locale: "en-US" });

test("a date is typed day first, chosen in the calendar with the keyboard, and refused in words", async ({ page }) => {
  await login(page);
  await page.goto(`/b/${businessId}/sales/invoices/new`);
  const date = page.locator("#invoiceDate");
  const type = async (text: string) => {
    await date.press("Control+a");
    await page.keyboard.type(text);
    await date.press("Tab");
  };
  await expect(date).toHaveValue(/^\d{2} \w+ \d{4}$/);
  const year = (await date.inputValue()).slice(-4);
  await type("3/4");
  await expect(date).toHaveValue(`03 Apr ${year}`);
  await type("03042025");
  await expect(date).toHaveValue("03 Apr 2025");
  await date.fill("2026-12-29");
  await date.blur();
  await expect(date).toHaveValue("29 Dec 2026");

  await date.press("ArrowDown");
  const calendar = page.getByRole("dialog", { name: "Choose a date" });
  await expect(calendar.getByRole("button", { name: /29 December 2026/ })).toBeFocused();
  await page.keyboard.press("ArrowRight");
  await page.keyboard.press("ArrowDown");
  await expect(calendar.getByRole("button", { name: /6 January 2027/ })).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(calendar).toHaveCount(0);
  await expect(date).toBeFocused();
  await expect(date).toHaveValue("06 Jan 2027");

  await type("12/29/2026");
  await expect(page.getByText("This is not a date. Type it like 29/12/2026.")).toBeVisible();
  await expect(date).toHaveValue("12/29/2026");
  await page.getByRole("button", { name: "Save draft", exact: true }).click();
  await expect(date).toBeFocused();
  await expect(page).toHaveURL(/invoices\/new/);
  await type("29/12/2026");
  await expect(page.getByText("This is not a date.")).toHaveCount(0);
});
