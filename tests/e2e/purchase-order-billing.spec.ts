import { test, expect, type Locator, type Page } from "@playwright/test";
import { demoBusinessId, openDemoBusiness } from "./helpers/session";
import { selectComboboxByIndex } from "./helpers/combobox";
import { paperField } from "./helpers/paper";
import { choosePart, convertTo } from "./helpers/convert";

// Set PO_BILLING_SHOTS to a folder to save screenshots of each step.
const shotsDir = process.env.PO_BILLING_SHOTS;
async function shot(page: Page, name: string) {
  if (shotsDir) await page.screenshot({ path: `${shotsDir}/${name}.png`, fullPage: true });
}

async function openDetails(page: Page) {
  const tab = page.getByRole("tab", { name: "Details" });
  if ((await tab.getAttribute("aria-selected")) !== "true") await tab.click();
}

const overviewRow = (scope: Page | Locator, label: string) => {
  const page = "page" in scope && typeof scope.page === "function" ? (scope as Locator).page() : (scope as Page);
  return scope.locator('table[aria-label="Invoicing of the order"] tr').filter({ has: page.locator("th", { hasText: new RegExp(`^${label}$`) }) }).first();
};

/** "Convert to purchase invoice" on the order: the form, with this part filled in. */
async function billPart(page: Page, mode: "Everything left" | "Percentage" | "Amount", value?: string, price?: string) {
  await convertTo(page, "purchase invoice");
  await expect(page).toHaveURL(/\/purchases\/invoices\/new\?orderId=/);
  await choosePart(page, mode, value, price);
}

async function saveAndPostBill(page: Page, supplierInvoiceNo: string) {
  await page.getByLabel(/^Supplier invoice no\./).fill(supplierInvoiceNo);
  await page.getByRole("button", { name: "Save draft", exact: true }).click();
  await expect(page).toHaveURL(/\/purchases\/invoices\/[a-f0-9-]{36}/);
  await page.getByRole("button", { name: "Post purchase invoice" }).click();
  await expect(page.getByText("Unpaid", { exact: true }).first()).toBeVisible();
}

test.describe("Billing a purchase order in parts", () => {
  test.beforeEach(async ({ page }) => {
    await openDemoBusiness(page);
  });

  test("50% then the rest: the order closes; a closed order is edited and billed again", async ({ page }) => {
    test.setTimeout(180_000);
    const businessId = demoBusinessId();
    const ref = `SQ-SUP-${Date.now()}`;

    await page.goto(`/b/${businessId}/purchases/orders/new`);
    await selectComboboxByIndex(page, page.getByRole("combobox", { name: "Supplier" }), 0);
    await page.getByLabel("Supplier reference").fill(ref);
    await page.getByLabel("Line 1 description").fill("Steel structure");
    await page.getByLabel("Line 1 unit price").fill("40000");
    const inclusive = page.getByRole("checkbox", { name: "Prices include VAT" });
    if (await inclusive.isChecked()) await inclusive.click();
    await page.getByRole("button", { name: "Save draft" }).click();
    await page.getByRole("button", { name: /issue order/i }).click();
    await expect(page.locator("h1.page-title")).toHaveText(/^PO-\d+$/);
    const orderUrl = page.url().split("?")[0];
    const orderNumber = (await page.locator("h1.page-title").textContent())!.trim();
    await expect(paperField(page, "Your ref.")).toContainText(ref);
    // The Details tab shows the flow and what is linked: no bills yet, so no invoice section;
    // a services order has nothing to receive, so no receiving section.
    await openDetails(page);
    await expect(page.getByRole("region", { name: "Invoicing", exact: true })).toBeVisible();
    await expect(page.getByRole("region", { name: "Related purchase invoices", exact: true })).toHaveCount(0);
    await expect(page.getByRole("region", { name: "Receiving", exact: true })).toHaveCount(0);

    // 1. 50%: the bill form opens with half of the order; our PO number is the link, not the reference.
    await billPart(page, "Percentage", "50", "20000.00");
    await expect(page.getByLabel("Line 1 unit price")).toHaveValue("20000.00");
    await expect(page.getByLabel("Line 1 quantity")).toHaveValue("1");
    await shot(page, "01-bill-form-50");
    await saveAndPostBill(page, `INV-A-${Date.now()}`);
    await expect(paperField(page, "PO no.")).toContainText(orderNumber);

    await page.goto(orderUrl);
    await expect(page.getByText("Partly invoiced").first()).toBeVisible();
    await openDetails(page);
    await expect(overviewRow(page, "Invoiced")).toContainText("21,000.00");
    await expect(overviewRow(page, "Remaining")).toContainText("21,000.00");
    await expect(overviewRow(page, "Balance due")).toContainText("21,000.00");

    // 2. The rest: the order closes.
    await billPart(page, "Everything left", undefined, "20000.00");
    await saveAndPostBill(page, `INV-B-${Date.now()}`);
    await page.goto(orderUrl);
    await expect(page.getByText("Completed").first()).toBeVisible();
    await openDetails(page);
    await expect(overviewRow(page, "Invoiced")).toContainText("42,000.00");
    await page.getByRole("button", { name: /2 invoices/ }).click();
    await expect(page.getByRole("menuitem")).toHaveCount(2);
    await page.keyboard.press("Escape");
    await expect(page.getByRole("region", { name: "Related purchase invoices", exact: true }).locator("tbody tr")).toHaveCount(2);
    await shot(page, "02-order-closed");

    // 3. A closed order can be edited: a variation reopens it and the rest is the variation's own line.
    await page.getByRole("link", { name: "Edit", exact: true }).click();
    await page.getByRole("button", { name: /Add line/i }).first().click();
    await page.getByLabel("Line 2 description").fill("Variation: extra bracing");
    await page.getByLabel("Line 2 unit price").fill("3000");
    await page.getByRole("button", { name: "Save changes" }).click();
    await expect(page.getByText("Changes saved").first()).toBeVisible();
    await expect(page.getByText("Partly invoiced").first()).toBeVisible();
    await openDetails(page);
    await expect(overviewRow(page, "Remaining")).toContainText("3,150.00");
    await billPart(page, "Everything left", undefined, "3000.00");
    await expect(page.getByLabel("Line 1 description")).toHaveValue("Variation: extra bracing");
    await expect(page.getByLabel("Line 2 description")).toHaveCount(0);
    await saveAndPostBill(page, `INV-C-${Date.now()}`);
    await page.goto(orderUrl);
    await expect(page.getByText("Completed").first()).toBeVisible();

    // The list shows how much of each order is invoiced.
    await page.goto(`/b/${businessId}/purchases/orders`);
    await expect(page.locator("tr").filter({ hasText: orderNumber }).first()).toContainText("Invoiced");
    await shot(page, "03-order-list");

    // The purchase invoice list can show each bill's order, linked to it.
    await page.goto(`/b/${businessId}/purchases/invoices`);
    await page.getByRole("button", { name: "Columns", exact: true }).click();
    await page.locator("[data-column-chooser]").getByRole("checkbox", { name: "Order" }).click();
    await page.keyboard.press("Escape");
    await expect(page.getByRole("link", { name: orderNumber, exact: true })).toHaveCount(3);
    await page.getByRole("link", { name: orderNumber, exact: true }).first().click();
    await expect(page).toHaveURL(new RegExp(`${orderUrl.split("/").pop()}`));
  });
});
