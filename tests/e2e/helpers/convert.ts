import { expect, type Page } from "@playwright/test";

type Next = "order" | "invoice" | "purchase invoice" | "pro forma" | "supplier pro forma" | "delivery note" | "goods receipt";
const anyCase = (text: string) => new RegExp(`^${text}$`, "i");

/**
 * "Convert" on a document's page opens the next one's filled-in form: the blue
 * button (a list, or straight there when there is one thing to make), or, once
 * nothing is left, an entry under More.
 */
export async function convertTo(page: Page, noun: Next) {
  const list = page.getByRole("button", { name: "Convert", exact: true });
  const direct = page.getByRole("link", { name: `Convert to ${noun}`, exact: true });
  await expect(page.getByRole("button", { name: "More actions" })).toBeVisible();
  // Right after issuing, the page still shows the draft's buttons for a moment.
  await direct.or(list).first().waitFor({ timeout: 6_000 }).catch(() => undefined);
  if (await direct.isVisible()) await direct.click();
  else if (await list.isVisible()) {
    await list.click();
    await page.getByRole("menuitem", { name: anyCase(noun) }).click();
  } else {
    await page.getByRole("button", { name: "More actions" }).click();
    await page.getByRole("menuitem", { name: `Convert to ${noun}`, exact: true }).click();
  }
  await expect(page).toHaveURL(/\/new\?/);
}

/** On top of a new invoice: everything that is left, a percentage or an amount. `price`: line 1's unit price once the lines are filled in. */
export async function choosePart(page: Page, mode: "Everything left" | "Percentage" | "Amount", value?: string, price?: string) {
  const bar = page.getByRole("region", { name: /^How much of the/ });
  await bar.getByRole("radio", { name: mode }).click();
  if (value !== undefined) {
    await bar.locator("#invoice-part").fill(value);
    await bar.locator("#invoice-part").press("Enter");
  }
  if (price) await expect(page.getByLabel("Line 1 unit price")).toHaveValue(price);
  return bar;
}
