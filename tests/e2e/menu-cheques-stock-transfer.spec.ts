import { test, expect, type Page } from "@playwright/test";
import { demoBusinessId, openDemoBusiness } from "./helpers/session";
import { selectComboboxByIndex, selectComboboxOption } from "./helpers/combobox";

// Set MENU_SHOTS to a folder to save screenshots of each step.
const shotsDir = process.env.MENU_SHOTS;
async function shot(page: Page, name: string) {
  if (shotsDir) await page.screenshot({ path: `${shotsDir}/${name}.png`, fullPage: true });
}

test.beforeEach(async ({ page }) => {
  await openDemoBusiness(page);
});

test("Customize menu: own group, move between groups, keyboard order, Reset; sidebar arrows say Expand / Collapse", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  const businessId = demoBusinessId();
  await page.goto(`/b/${businessId}/settings/customize`);
  const rail = page.locator("aside[data-sidebar-collapsed]").first();
  const group = (name: string) => page.locator(`[data-nav-group="${name}"]`);
  const save = async () => {
    await page.getByRole("button", { name: "Save changes", exact: true }).click();
    await expect(page.getByText("Menu saved").first()).toBeVisible();
    await expect(page.getByRole("button", { name: "Save changes", exact: true })).toBeDisabled();
  };
  const defaultLinks = await rail.getByRole("link").allTextContents();
  await shot(page, "customize-default");

  await page.getByRole("button", { name: "New group", exact: true }).click();
  await page.getByRole("dialog").getByLabel(/^Name/).fill("sales");
  await page.getByRole("dialog").getByRole("button", { name: /^(Save|Add group)$/ }).click();
  await expect(page.getByRole("dialog")).toContainText("Another group has this name");
  await page.getByRole("dialog").getByLabel(/^Name/).fill("Daily work");
  await page.getByRole("dialog").getByRole("button", { name: /^(Save|Add group)$/ }).click();
  await expect(group("Daily work")).toContainText("0/0");

  for (const item of ["Sales invoices", "Cheques"]) {
    await page.getByRole("button", { name: `Move ${item} to another group`, exact: true }).click();
    await page.getByRole("menuitem", { name: "Daily work", exact: true }).click();
    await expect(group("Daily work").getByRole("checkbox", { name: item, exact: true })).toBeVisible();
    await expect(page.getByRole("button", { name: `Move ${item} to another group`, exact: true })).toBeFocused();
  }
  // Alt+Up on the item, then the group's own arrow button by keyboard.
  await page.keyboard.press("Alt+ArrowUp");
  for (let i = 0; i < 9; i += 1) {
    const up = page.getByRole("button", { name: "Move Daily work up", exact: true });
    if (await up.isDisabled()) break;
    await up.focus();
    await page.keyboard.press("Enter");
  }
  await shot(page, "customize-own-group");
  await save();
  await expect(rail.locator("nav button").first()).toContainText("Daily work");
  await expect(rail.getByRole("link").nth(0)).toHaveText("Cheques");
  await expect(rail.getByRole("link").nth(1)).toHaveText("Sales invoices");

  // The arrow names what it does; a collapsed group stays collapsed after a reload.
  const heading = rail.locator("nav button", { hasText: "Daily work" });
  await heading.locator("svg").hover();
  await expect(page.getByRole("tooltip")).toHaveText("Collapse");
  await shot(page, "sidebar-tooltip");
  await heading.click();
  await expect(rail.getByRole("link", { name: "Cheques", exact: true })).toHaveCount(0);
  await page.mouse.move(700, 400);
  await heading.locator("svg").hover();
  await expect(page.getByRole("tooltip")).toHaveText("Expand");
  await page.reload();
  await expect(heading).toHaveAttribute("aria-expanded", "false");
  // The page you are on still shows in its collapsed group.
  await page.goto(`/b/${businessId}/banking/pdcs`);
  await expect(rail.getByRole("link", { name: "Cheques", exact: true })).toBeVisible();
  await expect(rail.getByRole("link", { name: "Sales invoices", exact: true })).toHaveCount(0);
  await heading.click();

  await page.goto(`/b/${businessId}/settings/customize`);
  await page.getByRole("button", { name: "Edit Daily work", exact: true }).click();
  await page.getByRole("dialog").getByLabel(/^Name/).fill("Every day");
  await page.getByRole("dialog").getByRole("button", { name: /^(Save|Rename group)$/ }).click();
  await page.getByRole("button", { name: "Delete Every day", exact: true }).click();
  await expect(group("Sales").getByRole("checkbox", { name: "Sales invoices", exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Discard", exact: true }).click();
  await expect(group("Daily work")).toBeVisible();
  await page.getByRole("button", { name: "Reset", exact: true }).click();
  await save();
  await expect(rail.getByRole("link")).toHaveText(defaultLinks);
  expect(errors).toEqual([]);
});

test("An issued cheque: one step to paid, the rest under More, and back from cancelled", async ({ page }) => {
  const businessId = demoBusinessId();
  await page.goto(`/b/${businessId}/banking/pdcs`);
  await page.getByRole("button", { name: "Register cheque", exact: true }).first().click();
  await shot(page, "cheque-menu");
  await page.getByRole("menuitem", { name: "Issue", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Issue cheque", exact: true })).toBeVisible();
  await expect(page.getByText(/Drawn on bank|Cheque type/)).toHaveCount(0);
  await selectComboboxByIndex(page, page.getByRole("combobox", { name: "Supplier", exact: true }), 1);
  await page.getByLabel(/^Amount/).fill("125.00");
  await page.getByLabel(/^Cheque number/).fill("000123");
  await shot(page, "cheque-issue");
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page).toHaveURL(/\/banking\/pdcs\/[0-9a-f-]{36}$/);
  await expect(page.getByText("Issued", { exact: true }).first()).toBeVisible();
  await expect(page.getByRole("button", { name: "Paid by the bank", exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: /^(Deposit|Cancel cheque|Delete)$/ })).toHaveCount(0);
  await page.getByRole("button", { name: "More actions", exact: true }).click();
  await page.getByRole("menuitem", { name: "Cancel cheque", exact: true }).click();
  await page.getByRole("alertdialog").getByRole("button", { name: "Cancel cheque", exact: true }).click();
  await page.getByRole("button", { name: "Back to issued", exact: true }).click();
  await expect(page.getByRole("button", { name: "Paid by the bank", exact: true })).toBeVisible();
  await page.goto(`/b/${businessId}/banking/pdcs`);
  const arrow = page.locator("table.data-table tbody tr", { hasText: "000123" }).locator("svg.text-warning");
  await expect(arrow).toBeVisible();
  await shot(page, "cheque-list");
});

test("Without a second location no stock screen names one; a new item takes opening stock", async ({ page }) => {
  const businessId = demoBusinessId();
  await page.goto(`/b/${businessId}/inventory/locations`);
  await expect(page.getByText("No locations yet", { exact: true })).toBeVisible();
  for (const path of ["sales/delivery-notes/new", "purchases/goods-receipts/new", "inventory/adjustments/new"]) {
    await page.goto(`/b/${businessId}/${path}`);
    await expect(page.locator("#date")).toBeVisible();
    await expect(page.locator("#locationId"), path).toHaveCount(0);
  }
  // The demo's movements may be of last year, and the report opens on this one.
  for (const report of ["stock-on-hand", "inventory-movement?dateFrom=2026-01-01"]) {
    await page.goto(`/b/${businessId}/reports/${report}`);
    await expect(page.locator("table.data-table")).toBeVisible();
    await expect(page.getByRole("columnheader", { name: "Location", exact: true }), report).toHaveCount(0);
    await expect(page.getByRole("combobox", { name: "Location", exact: true }), report).toHaveCount(0);
  }

  await page.goto(`/b/${businessId}/inventory/items/new`);
  await page.getByLabel(/^Item name/).fill("Opening stock item");
  await page.getByRole("checkbox", { name: "Track stock", exact: true }).click();
  await page.getByRole("checkbox", { name: "Opening stock", exact: true }).click();
  await expect(page.locator("#openingQuantity")).toBeFocused();
  await expect(page.locator("#openingLocationId")).toHaveCount(0);
  await page.locator("#openingQuantity").fill("7");
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page.getByText("Enter a unit cost greater than zero")).toBeVisible();
  await page.locator("#openingUnitCost").fill("3.00");
  await shot(page, "opening-stock");
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Opening stock item", exact: true })).toBeVisible();
  await expect(page.locator("table.data-table tbody tr", { hasText: "Opening balance" })).toContainText("7");
  const heads = await page.locator("table.data-table", { hasText: "Unit value" }).getByRole("columnheader").allInnerTexts();
  await expect(page.locator("table.data-table tbody tr", { hasText: "Opening balance" }).getByRole("cell").nth(heads.indexOf("Unit value"))).toHaveText(/^AED\s3\.00$/);
  await expect(page.getByRole("heading", { name: "Stock by location" })).toHaveCount(0);
  // With one location there is nowhere to transfer to.
  await page.getByRole("button", { name: "Stock", exact: true }).click();
  await expect(page.getByRole("menuitem", { name: "Adjust", exact: true })).toBeVisible();
  await expect(page.getByRole("menuitem", { name: "Transfer", exact: true })).toHaveCount(0);
});

test("Stock moves between locations from the item and the location page, and a transfer can be deleted", async ({ page }) => {
  const businessId = demoBusinessId();
  await page.goto(`/b/${businessId}/inventory/locations/new`);
  await page.getByLabel(/^Code/).fill("E2E2");
  await page.getByLabel(/^Name/).fill("Second store");
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Second store", exact: true })).toBeVisible();

  // An opening balance at the new location, reached from the location itself.
  await page.getByRole("link", { name: "Adjust stock", exact: true }).click();
  await expect(page.locator("#locationId")).toContainText("Second store");
  await selectComboboxByIndex(page, page.locator("#itemId"), 0);
  await page.locator("#quantityChange").fill("5");
  await selectComboboxOption(page, page.getByRole("combobox", { name: "Reason" }), "Opening Balance");
  await page.getByLabel(/^Unit cost/).fill("3.00");
  await page.getByRole("button", { name: "Post adjustment", exact: true }).click();
  await expect(page).toHaveURL(/\/inventory\/adjustments\/[0-9a-f-]{36}/);

  await page.goto(`/b/${businessId}/inventory/locations`);
  await page.getByRole("link", { name: "Second store", exact: true }).click();
  const stockRow = page.locator("table.data-table tbody tr").first();
  await expect(stockRow).toContainText("5");
  await stockRow.getByRole("button", { name: /^Transfer / }).click();
  const dialog = page.getByRole("dialog");
  await selectComboboxByIndex(page, dialog.getByRole("combobox", { name: "To", exact: true }), 0);
  await dialog.getByLabel(/^Quantity/).fill("9");
  await dialog.getByRole("button", { name: "Transfer stock", exact: true }).click();
  await expect(dialog).toContainText(/Only 5 .* are available/);
  await shot(page, "transfer-dialog");
  await dialog.getByLabel(/^Quantity/).fill("2");
  await dialog.getByRole("button", { name: "Transfer stock", exact: true }).click();
  await expect(dialog).toHaveCount(0);
  await expect(stockRow).toContainText("3");

  await stockRow.getByRole("link").first().click();
  await page.getByRole("button", { name: "Stock", exact: true }).click();
  for (const name of ["Receive", "Deliver", "Adjust", "Transfer"]) await expect(page.getByRole("menuitem", { name, exact: true })).toBeVisible();
  await page.keyboard.press("Escape");
  const transfers = page.locator("table.data-table tbody tr", { hasText: "Transfer" });
  await expect(transfers).toHaveCount(2);
  await shot(page, "item-page");
  await transfers.first().getByRole("button", { name: /^Delete transfer/ }).click();
  await page.getByRole("alertdialog").getByRole("button", { name: "Delete transfer", exact: true }).click();
  await expect(transfers).toHaveCount(0);
  await expect(page.getByRole("heading", { name: "Stock by location" })).toBeVisible();

  // Location now shows, prefilled with the default one.
  await page.goto(`/b/${businessId}/sales/delivery-notes/new`);
  await expect(page.getByRole("checkbox", { name: "Update stock" })).toHaveCount(0); // not before an item is in stock
  await selectComboboxOption(page, page.getByLabel("Line 1 inventory item"), "Opening stock item");
  await expect(page.locator("#locationId")).toContainText("Main Warehouse");
  await page.goto(`/b/${businessId}/inventory/items/new`);
  await page.getByRole("checkbox", { name: "Track stock", exact: true }).click();
  await page.getByRole("checkbox", { name: "Opening stock", exact: true }).click();
  await expect(page.locator("#openingLocationId")).toContainText("Main Warehouse");

  // Only a location nothing was kept at can be deleted.
  await page.goto(`/b/${businessId}/inventory/locations/new`);
  await page.getByLabel(/^Code/).fill("E2E3");
  await page.getByLabel(/^Name/).fill("Unused store");
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Unused store", exact: true })).toBeVisible();
  await page.goto(`/b/${businessId}/inventory/locations`);
  await expect(page.getByRole("button", { name: "Delete Second store", exact: true })).toHaveCount(0);
  await page.getByRole("button", { name: "Delete Unused store", exact: true }).click();
  await page.getByRole("alertdialog").getByRole("button", { name: "Delete location", exact: true }).click();
  await expect(page.getByRole("link", { name: "Unused store", exact: true })).toHaveCount(0);
});
