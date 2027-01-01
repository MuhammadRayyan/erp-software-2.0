import { test, expect, type Page } from "@playwright/test";
import { selectComboboxByIndex } from "./helpers/combobox";
import { documentPaper } from "./helpers/paper";
import { demoBusinessId, login, openDemoBusiness } from "./helpers/session";

// A sales invoice made from a delivery note in the browser: the button on the
// note and in the list's row menu, the delivered quantity at the order's price,
// and nothing offered twice. A storekeeper never sees it. SHOTS=<dir> saves a
// screenshot of each step.

async function shot(page: Page, name: string) {
  if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/${name}.png`, fullPage: true });
}

const title = async (page: Page) => (await page.locator("h1.page-title").textContent())!.trim();
const newInvoice = { name: "Convert to invoice", exact: true };

test("6 of 10 delivered, invoiced at the order's price, once", async ({ page }) => {
  test.setTimeout(120_000);
  const base = `/b/${demoBusinessId()}`;
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await openDemoBusiness(page);

  await page.goto(`${base}/sales/orders/new`);
  await selectComboboxByIndex(page, page.getByRole("combobox", { name: "Customer" }), 0);
  await page.getByLabel("Line 1 description").fill("Ceiling lamp");
  await page.getByLabel("Line 1 quantity").fill("10");
  await page.getByLabel("Line 1 unit price").fill("25");
  await page.getByRole("button", { name: "Save draft" }).click();
  await page.getByRole("button", { name: "Issue order" }).click();
  await expect(page.locator("h1.page-title")).toHaveText(/^SO-\d+$/);
  const orderId = page.url().match(/orders\/([a-f0-9-]{36})/)![1];

  await page.goto(`${base}/sales/delivery-notes/new?orderId=${orderId}`);
  // Until the page is ready the box can take the 6 beside the 10 it was filled with.
  await expect(async () => {
    await page.getByLabel("Line 1 quantity").fill("6");
    await expect(page.getByLabel("Line 1 quantity")).toHaveValue("6", { timeout: 300 });
    await expect(page.getByRole("button", { name: "Post delivery note" })).toBeEnabled();
  }).toPass();
  await page.getByRole("button", { name: "Post delivery note" }).click();
  await page.waitForURL(/\/sales\/delivery-notes\/[0-9a-f-]{36}/);
  const noteUrl = page.url().split("?")[0];
  const noteNumber = await title(page);
  await expect(page.getByRole("link", newInvoice)).toBeVisible();
  await shot(page, "delivery-note-button");

  await page.goto(`${base}/sales/delivery-notes?q=${noteNumber}`);
  await page.getByRole("button", { name: `Actions for ${noteNumber}` }).click();
  await shot(page, "delivery-note-row-menu");
  await page.getByRole("menuitem", newInvoice).click();
  await expect(page).toHaveURL(/\/sales\/invoices\/new\?deliveryId=/);
  await expect(page.locator("main").getByRole("link", { name: "Delivery notes", exact: true })).toHaveAttribute("href", `${base}/sales/delivery-notes?q=${noteNumber}`);
  await expect(page.getByLabel("Line 1 quantity")).toHaveValue("6");
  await expect(page.getByLabel("Line 1 unit price")).toHaveValue("25.00");
  await shot(page, "invoice-form");
  await page.getByRole("button", { name: "Save draft", exact: true }).click();
  await expect(page).toHaveURL(/\/sales\/invoices\/[a-f0-9-]{36}/);
  await expect(page.locator("h1.page-title")).toHaveText("Draft invoice");

  // While that is a draft the note is taken, and its paper names no invoice.
  await page.goto(noteUrl);
  await expect(page.getByRole("link", { name: "Edit", exact: true })).toBeVisible();
  await expect(page.getByRole("link", newInvoice)).toHaveCount(0);
  await expect(documentPaper(page)).not.toContainText("Invoice no.");
  await page.goto(`${base}/sales/invoices/new?deliveryId=${noteUrl.split("/").at(-1)}`);
  await expect(page.getByText(`Delivery note ${noteNumber} is already on a draft sales invoice. Delete that draft to invoice it again.`)).toBeVisible();

  await page.goto(noteUrl);
  await page.getByRole("tab", { name: "Details", exact: true }).click();
  await page.getByRole("link", { name: "Draft", exact: true }).first().click();
  await page.waitForURL(/\/sales\/invoices\/[a-f0-9-]{36}/);
  await page.getByRole("button", { name: "Post invoice", exact: true }).click();
  await expect(page.locator("h1.page-title")).toHaveText(/^INV-\d+$/);
  const invoiceNumber = await title(page);

  // Everything on it is delivered: no new delivery note; it can still be edited and voided.
  await expect(page.getByRole("link", { name: "Edit", exact: true })).toBeVisible();
  await page.getByRole("button", { name: /^More/ }).first().click();
  await expect(page.getByRole("menuitem", { name: "Cancel", exact: true })).toBeVisible();
  await expect(page.getByRole("menuitem", { name: "Convert to delivery note" })).toHaveCount(0);
  await page.keyboard.press("Escape");
  await page.getByRole("tab", { name: "Details", exact: true }).click();
  await expect(page.getByRole("region", { name: "Delivery notes", exact: true })).toContainText(noteNumber);
  await shot(page, "invoice-details");
  await page.goto(noteUrl);
  await expect(documentPaper(page)).toContainText(invoiceNumber);
  expect(errors).toEqual([]);
});

test("a storekeeper sees the note, not the invoice", async ({ page }) => {
  const base = `/b/${demoBusinessId()}`;
  await login(page, "warehouse");
  await page.goto(`${base}/sales/delivery-notes`);
  await page.locator("tbody tr", { hasText: "Posted" }).first().getByRole("link").first().click();
  await page.waitForURL(/\/sales\/delivery-notes\/[0-9a-f-]{36}/);
  await expect(page.locator("h1.page-title")).toBeVisible();
  await expect(page.getByRole("link", newInvoice)).toHaveCount(0);
  await page.goto(`${base}/sales/invoices/new?deliveryId=${page.url().match(/[0-9a-f-]{36}(?=\?|$)/)![0]}`);
  await expect(page.getByRole("heading", { name: "You can't open this page" })).toBeVisible();
  await expect(page.getByRole("button", { name: /save|post/i })).toHaveCount(0);
});
