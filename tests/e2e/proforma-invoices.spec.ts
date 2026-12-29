import { test, expect, type Page } from "@playwright/test";
import { demoBusinessId, openDemoBusiness } from "./helpers/session";
import { selectComboboxByIndex, selectComboboxOption } from "./helpers/combobox";
import { documentPaper, paperField } from "./helpers/paper";

// Set PROFORMA_SHOTS to a folder to save screenshots of each step.
const shotsDir = process.env.PROFORMA_SHOTS;
async function shot(page: Page, name: string) {
  if (shotsDir) await page.screenshot({ path: `${shotsDir}/${name}.png`, fullPage: true });
}

async function openDetails(page: Page) {
  const tab = page.getByRole("tab", { name: "Details" });
  if ((await tab.getAttribute("aria-selected")) !== "true") await tab.click();
}

async function menuItem(page: Page, name: string | RegExp) {
  await page.getByRole("button", { name: "More actions" }).click();
  await page.getByRole("menuitem", { name }).click();
}

async function untickInclusive(page: Page) {
  const inclusive = page.getByRole("checkbox", { name: "Prices include VAT" });
  if (await inclusive.isChecked()) await inclusive.click();
}

test.describe("Pro forma invoices", () => {
  test.beforeEach(async ({ page }) => {
    await openDemoBusiness(page);
  });

  test("sales: a 40% pro forma on an order, no receipt against it, then copied to the tax invoice", async ({ page }) => {
    test.setTimeout(180_000);
    const businessId = demoBusinessId();
    const po = `LPO-PF-${Date.now()}`;

    // An order for 60,000 + VAT.
    await page.goto(`/b/${businessId}/sales/orders/new`);
    await selectComboboxByIndex(page, page.getByRole("combobox", { name: "Customer" }), 0);
    await page.getByLabel("Customer PO no.").fill(po);
    await page.getByLabel("Line 1 description").fill("Project works");
    await page.getByLabel("Line 1 unit price").fill("60000");
    await untickInclusive(page);
    await page.getByRole("button", { name: "Save draft" }).click();
    await page.getByRole("button", { name: "Issue order" }).click();
    await expect(page.locator("h1.page-title")).toHaveText(/^SO-\d+$/);
    const orderUrl = page.url().split("?")[0];

    // New pro forma from the order: its lines and the customer's PO number come with it.
    await menuItem(page, "New pro forma invoice");
    await expect(page).toHaveURL(/\/sales\/proformas\/new\?orderId=/);
    await expect(page.getByLabel("Customer PO no.")).toHaveValue(po);
    await expect(page.getByLabel("Line 1 unit price")).toHaveValue("60000.00");
    const askedFor = page.getByRole("combobox", { name: "Amount asked for" });
    await expect(askedFor).toHaveAttribute("data-value", "full");
    await expect(page.locator("#requestValue")).toHaveCount(0);
    await selectComboboxOption(page, askedFor, "percentage");
    await page.locator("#requestValue").fill("40");
    // Another mode starts empty: 40% must not quietly become 40.00.
    await selectComboboxOption(page, askedFor, "amount");
    await expect(page.locator("#requestValue")).toHaveValue("");
    await selectComboboxOption(page, askedFor, "percentage");
    await page.locator("#requestValue").fill("40");
    await expect(page.locator('[aria-label="Amount asked for"]').last()).toContainText("25,200.00");
    await shot(page, "01-proforma-form");
    await page.getByRole("button", { name: "Save draft" }).click();
    await expect(page.locator("h1.page-title")).toHaveText(/^DRAFT-PF-\d+$/);
    // Editing the draft opens on the saved choice.
    const draftUrl = page.url().split("?")[0];
    await page.goto(`${draftUrl}/edit`);
    await expect(askedFor).toHaveAttribute("data-value", "percentage");
    await expect(page.locator("#requestValue")).toHaveValue("40");
    await page.goto(draftUrl);
    await page.getByRole("button", { name: "Issue pro forma" }).click();
    await expect(page.locator("h1.page-title")).toHaveText(/^PF-\d+$/);
    const proformaUrl = page.url().split("?")[0];
    const sheet = documentPaper(page);
    await expect(sheet).toContainText("PRO FORMA INVOICE");
    await expect(sheet).toContainText("Not a tax invoice");
    await expect(sheet).toContainText("40% advance");
    await expect(sheet).toContainText("25,200.00");
    await expect(paperField(page, "Your PO no.")).toContainText(po);
    await shot(page, "02-proforma-issued");
    const proformaId = proformaUrl.split("/").pop()!;
    for (const kind of ["sales-proforma"]) {
      const pdf = await page.request.get(`/api/businesses/${businessId}/documents/${kind}/${proformaId}/pdf`);
      expect(pdf.status()).toBe(200);
      expect((await pdf.body()).subarray(0, 5).toString()).toBe("%PDF-");
    }

    // The order lists it, and it does not count as invoiced.
    await page.goto(orderUrl);
    await openDetails(page);
    await expect(page.getByRole("region", { name: "Pro forma invoices" }).or(page.locator('section[aria-label="Pro forma invoices"]')).first()).toContainText("40% advance");

    // A pro forma is just a document: no receipt is recorded against it (an advance gets a tax invoice).
    await page.goto(proformaUrl);
    await page.getByRole("button", { name: "More actions" }).click();
    await expect(page.getByRole("menuitem", { name: "Duplicate" })).toBeVisible();
    await expect(page.getByRole("menuitem", { name: /Record receipt/ })).toHaveCount(0);
    await page.keyboard.press("Escape");
    await expect(page.locator(".page-header")).toContainText("25,200.00");
    await openDetails(page);
    await expect(page.locator('section[aria-label="Receipts"]')).toHaveCount(0);

    // Copy to the tax invoice: the dialog opens on what the pro forma asked for.
    await page.getByRole("button", { name: "Copy to invoice" }).click();
    const dialog = page.getByRole("dialog");
    await expect(dialog.getByLabel("Percentage of the order")).toHaveValue("40");
    await dialog.getByRole("radio", { name: "Full" }).or(dialog.getByRole("button", { name: "Full", exact: true })).first().click();
    await dialog.getByRole("button", { name: "Create draft invoice" }).click();
    await expect(page).toHaveURL(new RegExp(`/b/${businessId}/sales/invoices/[a-f0-9-]{36}`));
    await expect(documentPaper(page)).toContainText("63,000.00");
    await shot(page, "03-tax-invoice");

    // The invoice lists the pro forma it was copied from; the pro forma stays issued (it can be copied again) and names the invoice.
    await openDetails(page);
    await expect(page.locator('section[aria-label="Pro forma invoices"]')).toBeVisible();
    await page.goto(proformaUrl);
    // The invoice is named on the Details tab only, not as a button beside Edit.
    await expect(page.getByRole("link", { name: /^Invoice: / })).toHaveCount(0);
    // Copied once, a further copy is under More.
    await page.getByRole("button", { name: "More actions" }).click();
    await expect(page.getByRole("menuitem", { name: "Copy to invoice" })).toBeVisible();
    await page.keyboard.press("Escape");
    await openDetails(page);
    await expect(page.locator('a[href*="/sales/invoices/"]').first()).toBeVisible();
  });

  test("purchases: a supplier's pro forma on a PO, then copied to their purchase invoice", async ({ page }) => {
    test.setTimeout(180_000);
    const businessId = demoBusinessId();

    await page.goto(`/b/${businessId}/purchases/orders/new`);
    await selectComboboxByIndex(page, page.getByRole("combobox", { name: "Supplier" }), 0);
    await page.getByLabel("Line 1 description").fill("Zinc anodes");
    await page.getByLabel("Line 1 quantity").fill("320");
    await page.getByLabel("Line 1 unit price").fill("190");
    await untickInclusive(page);
    await page.getByRole("button", { name: "Save draft" }).click();
    await page.getByRole("button", { name: /issue order/i }).click();
    await expect(page.locator("h1.page-title")).toHaveText(/^PO-\d+$/);

    await menuItem(page, "New supplier pro forma");
    await expect(page).toHaveURL(/\/purchases\/proformas\/new\?orderId=/);
    const supplierNo = `006${Date.now() % 100000}`;
    await page.getByLabel("Supplier pro forma no.").fill(supplierNo);
    await selectComboboxOption(page, page.getByRole("combobox", { name: "Amount asked for" }), "amount");
    await page.locator("#requestValue").fill("15960");
    await page.getByRole("checkbox", { name: "Amount includes VAT" }).click();
    await page.getByRole("button", { name: "Save draft" }).click();
    await page.getByRole("button", { name: "Record pro forma" }).click();
    await expect(page.locator("h1.page-title")).toHaveText(/^PPF-\d+$/);
    await expect(paperField(page, "Supplier pro forma no.")).toContainText(supplierNo);
    await expect(documentPaper(page)).toContainText("15,960.00");
    const proformaUrl = page.url().split("?")[0];
    await shot(page, "04-supplier-proforma");
    const pdf = await page.request.get(`/api/businesses/${businessId}/documents/purchase-proforma/${proformaUrl.split("/").pop()}/pdf`);
    expect(pdf.status()).toBe(200);
    expect((await pdf.body()).subarray(0, 5).toString()).toBe("%PDF-");

    await page.getByRole("button", { name: "Copy to purchase invoice" }).click();
    const dialog = page.getByRole("dialog");
    await dialog.getByRole("radio", { name: "Full" }).or(dialog.getByRole("button", { name: "Full", exact: true })).first().click();
    await dialog.getByRole("button", { name: "Continue" }).click();
    await expect(page).toHaveURL(/\/purchases\/invoices\/new\?proformaId=/);
    await expect(page.getByLabel("Line 1 unit price")).toHaveValue("190.00");
    await page.getByLabel(/^Supplier invoice no\./).fill(`ALICO-${Date.now()}`);
    await page.getByRole("button", { name: "Save draft", exact: true }).click();
    await expect(page).toHaveURL(/\/purchases\/invoices\/[a-f0-9-]{36}/);

    await openDetails(page);
    await expect(page.locator('section[aria-label="Supplier pro formas"]')).toBeVisible();
    await page.goto(proformaUrl);
    await expect(page.getByRole("link", { name: /^Invoice: / })).toHaveCount(0);
    await page.getByRole("button", { name: "More actions" }).click();
    await expect(page.getByRole("menuitem", { name: "Copy to purchase invoice" })).toBeVisible();
    await page.keyboard.press("Escape");
    await openDetails(page);
    await expect(page.locator('a[href*="/purchases/invoices/"]').first()).toBeVisible();
  });
});
