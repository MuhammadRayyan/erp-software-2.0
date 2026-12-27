import { expect, test } from "@playwright/test";
import { demoBusinessId, login, openDemoBusiness } from "./helpers/session";

// The parts taken over from the two redesigns in December 2026: that they are
// there, that what they replaced is gone, and that a choice survives a reload.

test("signed-out pages: the button and the link stand side by side", async ({ page }) => {
  for (const [path, button, link] of [["/login", "Sign in", "Forgot password?"], ["/forgot-password", "Send reset link", "Back to sign in"]] as const) {
    await page.goto(path);
    const [left, right] = await Promise.all([page.getByRole("button", { name: button, exact: true }).boundingBox(), page.getByRole("link", { name: link }).boundingBox()]);
    expect(left!.x + left!.width, path).toBeLessThan(right!.x);
    expect(Math.abs(left!.y + left!.height / 2 - (right!.y + right!.height / 2)), path).toBeLessThan(3);
  }
  await expect(page.getByText("stays private")).toHaveCount(0);
});

test("my businesses: first letters, no search and no drag dots", async ({ page }) => {
  await login(page);
  await expect(page.locator("article").first()).toBeVisible();
  await expect(page.getByPlaceholder("Search businesses…")).toHaveCount(0);
  await expect(page.locator("article [data-drag-handle]")).toHaveCount(0);
  const card = page.locator("article").first();
  const name = await card.locator("span.truncate").innerText();
  await expect(card.locator("span").first()).toHaveText(name[0].toUpperCase());
});

test("a list: dates on one button, columns and row height behind one icon", async ({ page }) => {
  await openDemoBusiness(page);
  await page.goto(`/b/${demoBusinessId()}/sales/invoices`);
  const dates = page.getByRole("button", { name: /^Filter by date/ });
  await expect(dates).toHaveText("Any date");
  await dates.click();
  await page.getByRole("button", { name: "Last year", exact: true }).click();
  await expect(page).toHaveURL(/from=\d{4}-01-01&to=\d{4}-12-31/);
  await expect(dates).toHaveText("Last year");
  await expect(page.getByText("Active filters")).toHaveCount(0);
  await page.getByRole("button", { name: "Clear all" }).click();
  await expect(page).not.toHaveURL(/from=/);
  await expect(dates).toHaveText("Any date");

  // One date alone is a range too.
  await dates.click();
  await page.getByLabel("Invoice date from").fill("2020-01-31");
  await expect(page).toHaveURL(/from=2020-01-31/);
  await expect(dates).toHaveText("From 31 Jan 2020");
  await page.keyboard.press("Escape");

  await page.getByRole("button", { name: "Columns", exact: true }).click();
  const height = page.getByRole("radiogroup", { name: "Row height" });
  await height.getByRole("radio", { name: "Small" }).click();
  await expect(page.locator("html")).toHaveAttribute("data-table-density", "compact");
  await height.getByRole("radio", { name: "Normal" }).click();
  await expect(page.locator("html")).toHaveAttribute("data-table-density", "default");
});

test("appearance: a colour style and the sidebar apply at once and are there after a reload", async ({ page }) => {
  await openDemoBusiness(page);
  await page.goto(`/b/${demoBusinessId()}/settings/profile?tab=appearance`);
  const html = page.locator("html");
  await page.getByRole("radio", { name: "Paper" }).click();
  await page.getByRole("radiogroup", { name: "Sidebar" }).getByRole("radio", { name: "Coloured" }).click();
  await expect(html).toHaveAttribute("data-accent", "paper");
  await page.reload();
  await expect(html).toHaveAttribute("data-accent", "paper");
  await expect(html).toHaveAttribute("data-nav", "colour");
  await expect(page.getByRole("radio", { name: "Paper" })).toBeChecked();
  // The sample follows the typeface before anything is saved.
  await page.getByRole("radio", { name: "Lato" }).click();
  await expect(page.getByRole("group", { name: "Sample" })).toHaveCSS("font-family", /Lato/);
  await page.getByRole("button", { name: "Discard" }).click();
  await page.getByRole("radio", { name: "Classic" }).click();
  await page.getByRole("radiogroup", { name: "Sidebar" }).getByRole("radio", { name: "Plain" }).click();
  await page.reload();
  await expect(html).toHaveAttribute("data-accent", "classic");
  await expect(html).toHaveAttribute("data-nav", "light");
});

test("branding has no letterhead preview; the overview tabs are Summary and Charts", async ({ page }) => {
  await openDemoBusiness(page);
  await page.goto(`/b/${demoBusinessId()}/settings/business-profile?tab=branding`);
  await expect(page.getByText("Company logo")).toBeVisible();
  await expect(page.getByText(/Letterhead/i)).toHaveCount(0);
  await page.goto(`/b/${demoBusinessId()}/overview`);
  await expect(page.getByRole("tab")).toHaveText(["Summary", "Charts"]);
});
