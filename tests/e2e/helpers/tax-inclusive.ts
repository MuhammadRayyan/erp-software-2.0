import { expect, type Page } from "@playwright/test";

/**
 * New documents start VAT-inclusive (the built-in form default). Specs that
 * check "price + 5% VAT" arithmetic switch the form to VAT-exclusive first.
 */
export async function enterPricesExcludingVat(page: Page) {
  const toggle = page.getByRole("checkbox", { name: "Amounts are tax inclusive" });
  await expect(toggle).toBeVisible();
  if ((await toggle.getAttribute("aria-checked")) === "true") await toggle.click();
  await expect(toggle).toHaveAttribute("aria-checked", "false");
}
