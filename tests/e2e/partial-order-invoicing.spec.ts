import { test, expect, type Locator, type Page } from "@playwright/test";
import { demoBusinessId, openDemoBusiness } from "./helpers/session";
import { selectComboboxByIndex } from "./helpers/combobox";
import { documentPaper, paperField } from "./helpers/paper";

// Set PARTIAL_ORDER_SHOTS to a folder to save screenshots of each step.
const shotsDir = process.env.PARTIAL_ORDER_SHOTS;
async function shot(page: Page, name: string) {
  if (shotsDir) await page.screenshot({ path: `${shotsDir}/${name}.png`, fullPage: true });
}

/** Posts the draft invoice open on the page. */
async function postInvoice(page: Page) {
  await page.getByRole("button", { name: "Post invoice", exact: true }).click();
  await expect(page.getByText("Unpaid", { exact: true }).first()).toBeVisible();
}

/** The order's figures and invoices are on its Details tab. */
async function openDetails(page: Page) {
  const tab = page.getByRole("tab", { name: "Details" });
  if ((await tab.getAttribute("aria-selected")) !== "true") await tab.click();
}

/** A row of the invoicing overview (dialog or order page): Order, Invoiced, In draft, Remaining, This invoice… */
const overviewRow = (scope: Page | Locator, label: string) => {
  const page = "page" in scope && typeof scope.page === "function" ? (scope as Locator).page() : (scope as Page);
  return scope.locator('table[aria-label="Invoicing of the order"] tr').filter({ has: page.locator("th", { hasText: new RegExp(`^${label}$`) }) }).first();
};

async function convert(page: Page, mode: "Full" | "Remaining" | "Percentage" | "Amount", value?: string, expectPreview?: string) {
  // The blue button while something is left to invoice; on a completed order under More.
  const button = page.getByRole("button", { name: "Convert to invoice" });
  if (!(await button.isVisible())) await page.getByRole("button", { name: "More actions" }).click();
  await button.or(page.getByRole("menuitem", { name: "Convert to invoice" })).click();
  const dialog = page.getByRole("dialog");
  await expect(dialog.getByRole("heading", { name: "Convert to invoice" })).toBeVisible();
  await dialog.getByRole("tab", { name: mode }).or(dialog.getByRole("radio", { name: mode })).or(dialog.getByRole("button", { name: mode, exact: true })).first().click();
  if (mode === "Percentage") await dialog.getByLabel("Percentage of the order").fill(value!);
  if (mode === "Amount") await dialog.locator("#convert-amount").fill(value!);
  if (expectPreview) await expect(overviewRow(dialog, "This invoice")).toContainText(expectPreview);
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
    const inclusive = page.getByRole("checkbox", { name: "Prices include VAT" });
    if (await inclusive.isChecked()) await inclusive.click();
    await page.getByRole("button", { name: "Save draft" }).click();
    await expect(page.locator("h1.page-title")).toHaveText(/^DRAFT-SO-\d+$/);
    await page.getByRole("button", { name: "Issue order" }).click();
    await expect(page.locator("h1.page-title")).toHaveText(/^SO-\d+$/);
    const orderUrl = page.url().split("?")[0];
    const orderNumber = (await page.locator("h1.page-title").textContent())!.trim();
    await expect(paperField(page, "PO no.")).toContainText(po);
    // The Details tab shows the flow and what is linked: no invoices yet, so no invoice section;
    // a services order has nothing to deliver, so no delivery section.
    await openDetails(page);
    await expect(page.getByRole("region", { name: "Invoicing", exact: true })).toBeVisible();
    await expect(page.getByRole("region", { name: "Related invoices", exact: true })).toHaveCount(0);
    await expect(page.getByRole("region", { name: "Delivery", exact: true })).toHaveCount(0);

    // 1. 50% advance, posted.
    let dialog = await convert(page, "Percentage", "50", "25,000.00");
    await shot(page, "01-convert-dialog-percentage");
    await dialog.getByRole("button", { name: "Create draft invoice" }).click();
    await expect(page).toHaveURL(new RegExp(`/b/${businessId}/sales/invoices/[a-f0-9-]{36}`));
    const sheet = documentPaper(page);
    await expect(sheet).toContainText("25,000.00");
    await expect(sheet).toContainText("1,250.00");
    await expect(paperField(page, "PO no.")).toContainText(po);
    await expect(paperField(page, "Order no.")).toContainText(orderNumber);
    await shot(page, "02-first-invoice");
    await postInvoice(page);

    await page.goto(orderUrl);
    await expect(page.getByText("Partly invoiced").first()).toBeVisible();
    await openDetails(page);
    await expect(overviewRow(page, "Invoiced")).toContainText("25,000.00");
    await expect(overviewRow(page, "Remaining")).toContainText("25,000.00");

    // 2. An amount above what is left is warned about; then 21,000 including VAT (20,000 + 1,000), left as a draft.
    dialog = await convert(page, "Amount", "30000", "30,000.00");
    await expect(dialog.getByText("This is more than what is left on the order.")).toBeVisible();
    await dialog.getByRole("checkbox", { name: "Amount includes VAT" }).click();
    await dialog.locator("#convert-amount").fill("21000");
    await expect(overviewRow(page.getByRole("dialog"), "This invoice")).toContainText("20,000.00");
    await expect(dialog.getByText(/more than the/)).toHaveCount(0);
    await shot(page, "03-convert-dialog-amount-with-vat");
    await dialog.getByRole("button", { name: "Create draft invoice" }).click();
    await expect(page).toHaveURL(/\/sales\/invoices\//);
    await expect(documentPaper(page)).toContainText("21,000.00");
    const secondUrl = page.url().split("?")[0];

    // 3. The rest, also a draft: nothing is left, but the order is not completed by drafts.
    await page.goto(orderUrl);
    await openDetails(page);
    await expect(overviewRow(page, "In draft")).toContainText("20,000.00");
    await expect(overviewRow(page, "Remaining")).toContainText("5,000.00");
    dialog = await convert(page, "Remaining", undefined, "5,000.00");
    await dialog.getByRole("button", { name: "Create draft invoice" }).click();
    await expect(page).toHaveURL(/\/sales\/invoices\//);
    await expect(documentPaper(page)).toContainText("5,000.00");
    const thirdUrl = page.url().split("?")[0];
    await page.goto(orderUrl);
    await expect(page.getByText("Partly invoiced").first()).toBeVisible();
    await openDetails(page);
    await expect(overviewRow(page, "In draft")).toContainText("25,000.00");
    await expect(overviewRow(page, "Remaining")).toContainText("0.00");
    await shot(page, "04-order-drafts-pending");

    // 4. Posting the drafts completes the order.
    for (const url of [secondUrl, thirdUrl]) {
      await page.goto(url);
      await postInvoice(page);
    }
    await page.goto(orderUrl);
    await expect(page.getByText("Completed").first()).toBeVisible();
    await openDetails(page);
    await expect(overviewRow(page, "Invoiced")).toContainText("50,000.00");
    await expect(overviewRow(page, "Invoiced")).toContainText("2,500.00");
    await expect(overviewRow(page, "Invoiced")).toContainText("52,500.00");
    await expect(overviewRow(page, "Remaining")).toContainText("0.00");
    await expect(overviewRow(page, "Balance due")).toContainText("52,500.00");
    // "3 invoices" in the flow strip lists them.
    await page.getByRole("button", { name: /3 invoices/ }).click();
    await expect(page.getByRole("menuitem")).toHaveCount(3);
    await shot(page, "05b-flow-invoices-menu");
    await page.keyboard.press("Escape");
    const invoices = page.getByRole("region", { name: "Related invoices", exact: true }).locator("tbody tr");
    await expect(invoices).toHaveCount(3);
    await shot(page, "05-order-completed");

    // A completed order can still be invoiced above its amount (as in Manager): the dialog starts on Amount.
    dialog = await convert(page, "Amount", "3000", "3,000.00");
    await expect(dialog.getByText("The order is fully invoiced: this invoice is above the order.")).toBeVisible();
    await dialog.getByRole("button", { name: "Cancel" }).click();
    // Something was typed in it.
    await page.getByRole("button", { name: "Leave", exact: true }).click();

    // A completed order can still be edited: a variation reopens it, and the rest is the variation's own line.
    await page.getByRole("link", { name: "Edit", exact: true }).click();
    await page.getByRole("button", { name: /Add line/i }).first().click();
    await page.getByLabel("Line 2 description").fill("Variation: extra partitions");
    await page.getByLabel("Line 2 unit price").fill("4000");
    await page.getByRole("button", { name: "Save changes" }).click();
    await expect(page).toHaveURL(new RegExp(`${orderUrl.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(\\?|$)`));
    await expect(page.getByText("Changes saved").first()).toBeVisible();
    await expect(page.getByText("Partly invoiced").first()).toBeVisible();
    await openDetails(page);
    await expect(overviewRow(page, "Remaining")).toContainText("4,200.00");
    dialog = await convert(page, "Remaining", undefined, "4,000.00");
    await dialog.getByRole("button", { name: "Create draft invoice" }).click();
    await expect(page).toHaveURL(/\/sales\/invoices\//);
    const variationSheet = documentPaper(page);
    await expect(variationSheet).toContainText("Variation: extra partitions");
    await expect(variationSheet).not.toContainText("Fit-out works");
    await postInvoice(page);
    await page.goto(orderUrl);
    await expect(page.getByText("Completed").first()).toBeVisible();

    // The list shows how much of each order is invoiced.
    await page.goto(`/b/${businessId}/sales/orders`);
    const row = page.locator("tr").filter({ hasText: orderNumber }).first();
    await expect(row).toContainText("Invoiced");
    await shot(page, "06-order-list");

    // The invoice list can show each invoice's order, linked to it.
    await page.goto(`/b/${businessId}/sales/invoices`);
    await page.getByRole("button", { name: "Columns", exact: true }).click();
    await page.locator("[data-column-chooser]").getByRole("checkbox", { name: "Order" }).click();
    await page.keyboard.press("Escape");
    const orderLink = page.getByRole("link", { name: orderNumber, exact: true }).first();
    await expect(orderLink).toBeVisible();
    await orderLink.click();
    await expect(page).toHaveURL(new RegExp(orderUrl.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")));
  });

  test("bad input in the dialog is refused before anything is created", async ({ page }) => {
    const businessId = demoBusinessId();
    await page.goto(`/b/${businessId}/sales/orders/new`);
    await selectComboboxByIndex(page, page.getByRole("combobox", { name: "Customer" }), 0);
    await page.getByLabel("Line 1 description").fill("Small job");
    await page.getByLabel("Line 1 unit price").fill("1000");
    await page.getByRole("button", { name: "Save draft" }).click();
    await page.getByRole("button", { name: "Issue order" }).click();
    await expect(page.locator("h1.page-title")).toHaveText(/^SO-\d+$/);

    const dialog = await convert(page, "Percentage", "150");
    await dialog.getByRole("button", { name: "Create draft invoice" }).click();
    await expect(dialog.getByText("Enter a percentage between 0 and 100.")).toBeVisible();
    await dialog.getByLabel("Percentage of the order").fill("abc");
    await expect(overviewRow(page.getByRole("dialog"), "This invoice")).toContainText("—");
    await dialog.getByRole("button", { name: "Cancel" }).click();
    // Something was typed in it.
    await page.getByRole("button", { name: "Leave", exact: true }).click();
    await openDetails(page);
    await expect(page.getByRole("region", { name: "Related invoices", exact: true })).toHaveCount(0);
  });
});
