import { expect, test } from "@playwright/test";
import { demoBusinessId, login, openDemoBusiness } from "./helpers/session";

// The screen changes the owner picked in December 2026: that they are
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
  // The whole card is the link, for the keyboard too.
  await card.getByRole("link", { name: `Open ${name}` }).focus();
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(/\/b\/[0-9a-f-]{36}/);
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
  // Typing another year loads the list once, not for year 2, 20 and 201.
  const asked: string[] = [];
  page.on("request", (request) => { if (request.url().includes("from=")) asked.push(new URL(request.url()).searchParams.get("from")!); });
  await page.getByLabel("Invoice date from").press("Control+a");
  await page.keyboard.type("31/1/2019");
  await expect(page).toHaveURL(/from=2019-01-31/);
  expect(asked.filter((date) => date < "1000")).toEqual([]);
  await page.getByLabel("Invoice date from").fill("2020-01-31");
  await expect(dates).toHaveText("From 31 Jan 2020");
  await page.keyboard.press("Escape");

  await page.getByRole("button", { name: "Columns", exact: true }).click();
  const height = page.getByRole("radiogroup", { name: "Row height" });
  await height.getByRole("radio", { name: "Small" }).click();
  await expect(page.locator("html")).toHaveAttribute("data-table-density", "compact");
  await height.getByRole("radio", { name: "Normal" }).click();
  await expect(page.locator("html")).toHaveAttribute("data-table-density", "default");
});

test("appearance: a choice applies at once and belongs to the login, not to the browser", async ({ page, browser }) => {
  await openDemoBusiness(page);
  const appearance = `/b/${demoBusinessId()}/settings/profile?tab=appearance`;
  await page.goto(appearance);
  const html = page.locator("html");
  await page.getByRole("radio", { name: "Paper" }).click();
  await page.getByRole("radiogroup", { name: "Sidebar" }).getByRole("radio", { name: "Coloured" }).click();
  await expect(html).toHaveAttribute("data-accent", "paper");
  // The typeface and the text size too, without a Save.
  await page.getByRole("radio", { name: "Lato" }).click();
  await expect(page.locator("body")).toHaveCSS("font-family", /Lato/);
  await expect(page.getByRole("button", { name: "Save changes" })).toHaveCount(0);
  await page.getByRole("radio", { name: "Inter" }).click();
  await expect(page.locator("body")).toHaveCSS("font-family", /Inter/i);
  // How the sidebar was left is remembered too.
  const saved = page.waitForResponse((response) => response.request().method() === "POST" && response.ok());
  await page.getByRole("button", { name: "Collapse sidebar" }).click();
  await saved;

  // The same person in another browser.
  const other = await browser.newContext();
  const elsewhere = await other.newPage();
  await openDemoBusiness(elsewhere);
  await elsewhere.goto(appearance);
  await expect(elsewhere.locator("html")).toHaveAttribute("data-accent", "paper");
  await expect(elsewhere.locator("html")).toHaveAttribute("data-nav", "colour");
  await expect(elsewhere.getByRole("radio", { name: "Paper" })).toBeChecked();
  await expect(elsewhere.locator("aside[data-sidebar-collapsed]").first()).toHaveAttribute("data-sidebar-collapsed", "true");

  // The page leaves the look with this browser once it runs.
  await expect.poll(async () => (await other.cookies()).filter(({ name }) => /^ui-(accent|nav)$/.test(name)).map(({ value }) => value).sort()).toEqual(["colour", "paper"]);

  // Signed out, this browser keeps the last look; someone else who never chose gets the standard one.
  await elsewhere.context().clearCookies({ name: /session/ });
  await elsewhere.goto("/login");
  await expect(elsewhere.locator("html")).toHaveAttribute("data-accent", "paper");
  await login(elsewhere, "standard");
  await elsewhere.goto("/profile?tab=appearance");
  await expect(elsewhere.locator("html")).toHaveAttribute("data-accent", "classic");
  await expect(elsewhere.locator("html")).toHaveAttribute("data-nav", "light");
  await expect(elsewhere.getByRole("radio", { name: "Classic" })).toBeChecked();
  await elsewhere.getByRole("radio", { name: "Plum" }).click();
  await expect(elsewhere.locator("html")).toHaveAttribute("data-accent", "plum");
  await other.close();

  await page.reload();
  await expect(html).toHaveAttribute("data-accent", "paper");
  let saves = 0;
  page.on("response", (response) => { if (response.request().method() === "POST" && response.request().headers()["next-action"] && response.ok()) saves++; });
  await page.getByRole("button", { name: "Expand sidebar" }).click();
  await page.getByRole("radio", { name: "Classic" }).click();
  await page.getByRole("radiogroup", { name: "Sidebar" }).getByRole("radio", { name: "Plain" }).click();
  await expect.poll(() => saves).toBeGreaterThanOrEqual(3);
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
