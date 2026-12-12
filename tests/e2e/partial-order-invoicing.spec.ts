import { test, expect, type Page } from "@playwright/test";
import { demoBusinessId, openDemoBusiness } from "./helpers/session";
import { selectComboboxByIndex } from "./helpers/combobox";

// Set PARTIAL_ORDER_SHOTS to a folder to save screenshots of each step.
const shotsDir = process.env.PARTIAL_ORDER_SHOTS;
async function shot(page: Page, name: string) {
  if (shotsDir) await page.screenshot({ path: `${shotsDir}/${name}.png`, fullPage: true });
}

/** The order's figures and invoices are on its Details tab. */
async function openDetails(page: Page) {
  const tab = page.getByRole("tab", { name: "Details" });
  if ((await tab.getAttribute("aria-selected")) !== "true") await tab.click();
}

const summaryRow = (page: Page, label: string) => page.locator("dl > div").filter({ has: page.locator("dt", { hasText: label }) }).first();

async function convert(page: Page, mode: "Full" | "Remaining" | "Percentage" | "Amount", value?: string, expectPreview?: string) {
  await page.getByRole("button", { name: "Convert to invoice" }).click();
  const dialog = page.getByRole("dialog");
  await expect(dialog.getByRole("heading", { name: "Convert to invoice" })).toBeVisible();
  await dialog.getByRole("tab", { name: mode }).or(dialog.getByRole("radio", { name: mode })).or(dialog.getByRole("button", { name: mode, exact: true })).first().click();
  if (mode === "Percentage") await dialog.getByLabel("Percentage of the order").fill(value!);
  if (mode === "Amount") await dialog.getByLabel("Amount excl. VAT").fill(value!);
  if (expectPreview) await expect(summaryRow(page, "This invoice excl. VAT")).toContainText(expectPreview);
  return dialog;
}

test.describe("Partial invoicing of a sales order", () => {
  test.beforeEach(async ({ page }) => {
    await openDemoBusiness(page);
  });

  test("50% advance, 40% midway and the rest: three draft invoices, the order completes at the end", async ({ page }) => {
    test.setTimeout(180_000);
    const businessId = demoBusinessId();
    const po = `LPO-E2E-${Date.now()}`;

    await page.goto(`/b/${businessId}/sales/orders/new`);
    await selectComboboxByIndex(page, page.getByRole("combobox", { name: "Customer" }), 0);
    await page.getByLabel("Customer PO no.").fill(po);
    await page.getByLabel("Line 1 description").fill("Fit-out works");
    await page.getByLabel("Line 1 unit price").fill("50000");
    const inclusive = page.getByRole("checkbox", { name: "Amounts are tax inclusive" });
    if (await inclusive.isChecked()) await inclusive.click();
    await page.getByRole("button", { name: "Save draft" }).click();
    await expect(page.locator("h1.page-title")).toHaveText(/^DRAFT-SO-\d+$/);
    await page.getByRole("button", { name: "Activate order" }).click();
    await expect(page.locator("h1.page-title")).toHaveText(/^SO-\d+$/);
    const orderUrl = page.url().split("?")[0];
    const orderNumber = (await page.locator("h1.page-title").textContent())!.trim();
    await expect(page.locator("#printable-document-sheet")).toContainText(`PO no.: ${po}`);
    await openDetails(page);
    await expect(page.locator("dt", { hasText: "Customer PO no." }).first()).toBeVisible();

    // 1. 50% advance.
    let dialog = await convert(page, "Percentage", "50", "25,000.00");
    await shot(page, "01-convert-dialog-percentage");
    await dialog.getByRole("button", { name: "Create draft invoice" }).click();
    await expect(page).toHaveURL(new RegExp(`/b/${businessId}/sales/invoices/[a-f0-9-]{36}`));
    const sheet = page.locator("#printable-document-sheet");
    await expect(sheet).toContainText("25,000.00");
    await expect(sheet).toContainText("1,250.00");
    await expect(sheet).toContainText(`PO no.: ${po}`);
    await expect(sheet).toContainText(`Order no.: ${orderNumber}`);
    await shot(page, "02-first-invoice");

    await page.goto(orderUrl);
    await expect(page.getByText("Partly invoiced").first()).toBeVisible();
    await openDetails(page);
    await expect(summaryRow(page, "Remaining excl. VAT")).toContainText("25,000.00");
    await expect(page.getByRole("button", { name: "Convert to invoice" })).toBeVisible();

    // 2. An amount above what is left is warned about, then 20,000 is invoiced.
    dialog = await convert(page, "Amount", "30000", "30,000.00");
    await expect(dialog.getByText(/more than the .*25,000\.00 left/)).toBeVisible();
    await dialog.getByLabel("Amount excl. VAT").fill("20000");
    await expect(dialog.getByText(/more than the/)).toHaveCount(0);
    await shot(page, "03-convert-dialog-amount");
    await dialog.getByRole("button", { name: "Create draft invoice" }).click();
    await expect(page).toHaveURL(/\/sales\/invoices\//);
    await expect(page.locator("#printable-document-sheet")).toContainText("20,000.00");

    // 3. The rest.
    await page.goto(orderUrl);
    await openDetails(page);
    await expect(summaryRow(page, "Remaining excl. VAT")).toContainText("5,000.00");
    dialog = await convert(page, "Remaining", undefined, "5,000.00");
    await dialog.getByRole("button", { name: "Create draft invoice" }).click();
    await expect(page).toHaveURL(/\/sales\/invoices\//);
    await expect(page.locator("#printable-document-sheet")).toContainText("5,000.00");

    await page.goto(orderUrl);
    await expect(page.getByText("Completed").first()).toBeVisible();
    await openDetails(page);
    await expect(summaryRow(page, "Remaining excl. VAT")).toContainText("0.00");
    await expect(page.getByRole("button", { name: "Convert to invoice" })).toHaveCount(0);
    const invoices = page.locator("section").filter({ has: page.getByRole("heading", { name: "Related invoices" }) }).locator("tbody tr");
    await expect(invoices).toHaveCount(3);
    await shot(page, "04-order-completed");

    // The list shows how much of each order is invoiced.
    await page.goto(`/b/${businessId}/sales/orders`);
    const row = page.locator("tr").filter({ hasText: orderNumber }).first();
    await expect(row).toContainText("Invoiced");
    await shot(page, "05-order-list");
  });

  test("bad input in the dialog is refused before anything is created", async ({ page }) => {
    const businessId = demoBusinessId();
    await page.goto(`/b/${businessId}/sales/orders/new`);
    await selectComboboxByIndex(page, page.getByRole("combobox", { name: "Customer" }), 0);
    await page.getByLabel("Line 1 description").fill("Small job");
    await page.getByLabel("Line 1 unit price").fill("1000");
    await page.getByRole("button", { name: "Save draft" }).click();
    await page.getByRole("button", { name: "Activate order" }).click();
    await expect(page.locator("h1.page-title")).toHaveText(/^SO-\d+$/);

    const dialog = await convert(page, "Percentage", "150");
    await dialog.getByRole("button", { name: "Create draft invoice" }).click();
    await expect(dialog.getByText("Enter a percentage between 0 and 100.")).toBeVisible();
    await dialog.getByLabel("Percentage of the order").fill("abc");
    await expect(summaryRow(page, "This invoice excl. VAT")).toContainText("—");
    await dialog.getByRole("button", { name: "Cancel" }).click();
    await openDetails(page);
    await expect(page.getByText("No invoices linked yet.")).toBeVisible();
  });
});
