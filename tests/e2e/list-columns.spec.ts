import { test, expect, type Page } from "@playwright/test";
import { demoBusinessId, openDemoBusiness } from "./helpers/session";
import { selectComboboxByIndex } from "./helpers/combobox";

// Set LIST_COLUMNS_SHOTS to a folder to save screenshots of each step.
const shotsDir = process.env.LIST_COLUMNS_SHOTS;
async function shot(page: Page, name: string) {
  if (shotsDir) await page.screenshot({ path: `${shotsDir}/${name}.png`, fullPage: true });
}

/** The list's column headers in screen order (row checkbox and actions left out). */
async function headers(page: Page) {
  const texts = await page.locator("table.data-table thead th").allInnerTexts();
  return texts.map((text) => text.trim()).filter((text) => text && text !== "Actions");
}

type SavedChoices = Record<string, boolean | string[]>;

/** The next save of a list's column choices to the server (optionally one that `matches`). */
function nextSave(page: Page, matches?: (choices: SavedChoices) => boolean) {
  return page.waitForResponse((response) => {
    if (!response.url().includes("/preferences") || response.request().method() !== "PUT" || !response.ok()) return false;
    if (!matches) return true;
    const body = JSON.parse(response.request().postData() ?? "{}") as { preferences?: Record<string, string> };
    return Object.entries(body.preferences ?? {}).some(([key, value]) => key.startsWith("cols.") && matches(JSON.parse(value) as SavedChoices));
  });
}

async function openChooser(page: Page) {
  await page.getByRole("button", { name: "Columns", exact: true }).click();
  const chooser = page.locator("[data-column-chooser]");
  await expect(chooser).toBeVisible();
  return chooser;
}

async function ensureSalesOrder(page: Page, businessId: string) {
  await page.goto(`/b/${businessId}/sales/orders`);
  if ((await page.locator("table.data-table tbody tr").count()) > 0) return;
  await page.goto(`/b/${businessId}/sales/orders/new`);
  await selectComboboxByIndex(page, page.getByRole("combobox", { name: "Customer" }), 0);
  await page.getByLabel("Line 1 description").fill("Column chooser check");
  await page.getByLabel("Line 1 unit price").fill("100");
  await page.getByRole("button", { name: "Save draft" }).click();
  await expect(page.locator("h1.page-title")).toHaveText(/^DRAFT-SO-\d+$/);
  await page.goto(`/b/${businessId}/sales/orders`);
}

const DEFAULT_ORDER_HEADERS = ["Order", "Customer", "Date", "Expected", "Total", "Invoiced", "Status", "Invoicing"];

test.describe("List columns chooser", () => {
  test.beforeEach(async ({ page }) => {
    await openDemoBusiness(page);
  });

  test("sales orders: every column listed (Invoicing too), hide and reorder survive a reload and another device, Reset restores", async ({ page, browser }) => {
    test.setTimeout(150_000);
    const businessId = demoBusinessId();
    await ensureSalesOrder(page, businessId);
    const listUrl = `/b/${businessId}/sales/orders`;

    // Start from the defaults whatever an earlier run left behind.
    let chooser = await openChooser(page);
    const reset = chooser.page().getByRole("button", { name: "Reset columns", exact: true });
    if (await reset.isEnabled()) {
      const saved = nextSave(page, (choices) => Object.keys(choices).length === 0);
      await reset.click();
      await saved;
    }
    await expect(reset).toBeDisabled();
    expect(await headers(page)).toEqual(DEFAULT_ORDER_HEADERS);

    // Entries come from the table's columns: the newer Invoicing column is there.
    await expect(chooser.getByRole("listitem")).toHaveText(DEFAULT_ORDER_HEADERS.flatMap((name) => name === "Expected" ? [name, "Customer PO no."] : [name]).map((name) => new RegExp(`^${name}$`)));
    // The order number names the record: always shown.
    await expect(chooser.getByRole("checkbox", { name: "Order" })).toBeDisabled();
    await expect(chooser.getByRole("checkbox", { name: "Invoicing" })).toBeChecked();
    await shot(page, "01-chooser-open");

    // Hide a column, move one with the keyboard buttons, drag another.
    // Changes are saved together a moment after the last one.
    const saved = nextSave(page, (choices) => Array.isArray(choices.$order) && choices.$order[1] === "invoicing_status");
    await chooser.getByRole("checkbox", { name: "Expected" }).click();
    await expect(page.getByRole("columnheader", { name: "Expected" })).toHaveCount(0);

    const total = chooser.locator('[data-column-id="total_minor"]');
    await total.hover();
    // Past the hidden Customer PO no. and Expected, then past Date.
    for (let step = 0; step < 3; step++) await total.getByRole("button", { name: "Move Total up" }).click();
    // Focus stays on the moved row's button, so Alt+↓ / Enter keep working from the keyboard.
    await expect(total.getByRole("button", { name: "Move Total up" })).toBeFocused();
    expect(await headers(page)).toEqual(["Order", "Customer", "Total", "Date", "Invoiced", "Status", "Invoicing"]);

    const handle = chooser.locator('[data-column-id="invoicing_status"] [data-drag-handle]');
    const target = chooser.locator('[data-column-id="customer_name"]');
    const from = (await handle.boundingBox())!;
    const to = (await target.boundingBox())!;
    await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2);
    await page.mouse.down();
    await page.mouse.move(to.x + to.width / 2, to.y + 2, { steps: 12 });
    await page.mouse.up();
    expect(await headers(page)).toEqual(["Order", "Invoicing", "Customer", "Total", "Date", "Invoiced", "Status"]);
    await shot(page, "02-reordered");
    await saved;

    // Same browser after a reload.
    await page.reload();
    await expect.poll(() => headers(page)).toEqual(["Order", "Invoicing", "Customer", "Total", "Date", "Invoiced", "Status"]);
    chooser = await openChooser(page);
    await expect(chooser.getByRole("checkbox", { name: "Expected" })).not.toBeChecked();
    await expect(chooser.getByRole("listitem").first()).toHaveText("Order");
    await page.keyboard.press("Escape");

    // Another device (no browser copy): the server copy applies from the first render.
    const other = await browser.newContext({ baseURL: new URL(page.url()).origin });
    await other.addCookies(await page.context().cookies());
    const otherPage = await other.newPage();
    await otherPage.goto(listUrl);
    expect(await headers(otherPage)).toEqual(["Order", "Invoicing", "Customer", "Total", "Date", "Invoiced", "Status"]);
    await other.close();

    // Reset brings back the default columns and order, and that is saved too.
    chooser = await openChooser(page);
    const resetSaved = nextSave(page, (choices) => Object.keys(choices).length === 0);
    await page.getByRole("button", { name: "Reset columns", exact: true }).click();
    expect(await headers(page)).toEqual(DEFAULT_ORDER_HEADERS);
    await resetSaved;
    await page.reload();
    expect(await headers(page)).toEqual(DEFAULT_ORDER_HEADERS);
  });

  test("Alt+arrow keys move the focused column", async ({ page }) => {
    const businessId = demoBusinessId();
    await page.goto(`/b/${businessId}/customers`);
    const before = await headers(page);
    expect(before.length).toBeGreaterThan(2);
    const chooser = await openChooser(page);
    const second = chooser.getByRole("listitem").nth(1);
    const name = (await second.innerText()).trim();
    const saved = nextSave(page);
    await second.getByRole("checkbox").focus();
    await page.keyboard.press("Alt+ArrowDown");
    const after = await headers(page);
    expect(after.indexOf(name)).toBe(before.indexOf(name) + 1);
    await saved;
    // Leave the list as it was.
    const resetSaved = nextSave(page, (choices) => Object.keys(choices).length === 0);
    await page.getByRole("button", { name: "Reset columns", exact: true }).click();
    await resetSaved;
    expect(await headers(page)).toEqual(before);
  });

  test("every list page offers the same chooser", async ({ page }) => {
    test.setTimeout(150_000);
    const businessId = demoBusinessId();
    const lists = [
      "sales/quotes",
      "sales/invoices",
      "sales/receipts",
      "purchases/orders",
      "purchases/invoices",
      "purchases/payments",
      "customers",
      "suppliers",
      "accounting/journal",
      "banking/accounts",
      "banking/transactions",
      "einvoicing",
      "inventory/items",
      "settings/users",
      "settings/bank-rules",
    ];
    for (const path of lists) {
      await page.goto(`/b/${businessId}/${path}`);
      const button = page.getByRole("button", { name: "Columns", exact: true });
      if ((await button.count()) === 0) {
        // Empty lists show no table, so no chooser.
        await expect(page.locator("table.data-table tbody tr")).toHaveCount(0);
        continue;
      }
      const chooser = await openChooser(page);
      expect(await chooser.getByRole("listitem").count(), path).toBeGreaterThan(1);
      await expect(page.getByRole("button", { name: "Reset columns", exact: true })).toBeVisible();
      await page.keyboard.press("Escape");
      await expect(chooser).toBeHidden();
    }
  });
});
