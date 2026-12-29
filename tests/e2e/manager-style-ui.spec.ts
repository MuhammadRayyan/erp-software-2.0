import { test, expect, type Page } from "@playwright/test";
import { demoBusinessId, openDemoBusiness } from "./helpers/session";
import { freshIban } from "./helpers/iban";
import { selectComboboxByIndex, selectComboboxOption } from "./helpers/combobox";
import { documentPaper } from "./helpers/paper";

// Set MANAGER_UI_SHOTS to a folder to save screenshots of each step.
const shotsDir = process.env.MANAGER_UI_SHOTS;
async function shot(page: Page, name: string) {
  if (shotsDir) await page.screenshot({ path: `${shotsDir}/${name}.png`, fullPage: true });
}

/** Every line-grid cell must show all of its content: nothing clipped or squeezed. */
async function expectNoClippedCells(page: Page) {
  const clipped = await page.locator("table.line-item-table").evaluate((table) => {
    const problems: string[] = [];
    // The resize handles sit just past each header edge on purpose; measure without them.
    const handles = [...table.querySelectorAll<HTMLElement>("[data-resize-handle]")];
    for (const handle of handles) handle.style.display = "none";
    for (const th of table.querySelectorAll<HTMLElement>("thead th")) {
      if (th.scrollWidth > th.clientWidth + 1) problems.push(`header ${th.dataset.colId}`);
    }
    for (const handle of handles) handle.style.display = "";
    for (const td of table.querySelectorAll<HTMLElement>("tbody td")) {
      for (const control of td.querySelectorAll<HTMLElement>("input:not([type=hidden]), textarea, button[role=combobox]")) {
        const box = control.getBoundingClientRect();
        const cell = td.getBoundingClientRect();
        if (box.width < 24 || box.right > cell.right + 1) problems.push(`cell ${td.dataset.colId}`);
      }
    }
    return problems;
  });
  expect(clipped).toEqual([]);
}

async function showAllColumns(page: Page) {
  await page.getByRole("button", { name: "Line columns" }).click();
  for (const name of ["Line number", "Description", "Discount", "Tax code", "Project"]) {
    const box = page.getByRole("checkbox", { name: `Column ${name}` });
    if ((await box.count()) && !(await box.isChecked())) await box.click();
  }
  await page.keyboard.press("Escape");
}

test.describe("Manager-style UI", () => {
  test.beforeEach(async ({ page }) => {
    await openDemoBusiness(page);
  });

  test("line grid: every column stays readable, long descriptions grow, the grid scrolls instead of squeezing", async ({ page }) => {
    test.setTimeout(120_000);
    const businessId = demoBusinessId();
    await page.goto(`/b/${businessId}/sales/quotes/new`);
    await selectComboboxByIndex(page, page.getByRole("combobox", { name: "Customer" }), 0);
    await showAllColumns(page);

    // Wide screen: all optional columns on, nothing clipped.
    await expectNoClippedCells(page);
    // Headers keep their plain names (the resize handle is not announced).
    await expect(page.getByRole("columnheader", { name: "VAT", exact: true })).toBeVisible();

    // A long, multi-line description is shown in full: the box grows taller.
    const description = page.getByLabel("Line 1 description");
    const before = (await description.boundingBox())!.height;
    const longText = [
      "Supply and installation of 4x 245/40R18 tyres including balancing, alignment, nitrogen fill, valve replacement and disposal of the old tyres.",
      "Second line: labour",
      "Third line: <b>not bold</b> & 'quotes' — العربية",
    ].join("\n");
    await description.fill(longText);
    await expect(description).toHaveValue(longText);
    const after = (await description.boundingBox())!.height;
    expect(after).toBeGreaterThan(before * 2);
    const fitsContent = await description.evaluate((el: HTMLTextAreaElement) => el.scrollHeight <= el.clientHeight + 2);
    expect(fitsContent).toBe(true);

    // Enter inside the description adds a new line (it does not jump to the next row).
    await description.press("End");
    await description.press("Enter");
    await description.pressSequentially("Fourth");
    await expect(description).toHaveValue(`${longText}\nFourth`);
    await shot(page, "01-grid-wide");

    // Narrow screen: columns keep their width and the grid scrolls sideways.
    await page.setViewportSize({ width: 820, height: 900 });
    await expectNoClippedCells(page);
    const scrolls = await page.locator("table.line-item-table").evaluate((table) => {
      const scroller = table.parentElement!;
      return scroller.scrollWidth > scroller.clientWidth;
    });
    expect(scrolls).toBe(true);
    await shot(page, "02-grid-narrow");

    // Dragging a header edge moves only that edge: the column grows, its right-hand
    // neighbour shrinks by the same amount, its left edge and the table width stay put.
    await page.setViewportSize({ width: 1440, height: 900 });
    const header = (id: string) => page.locator(`table.line-item-table th[data-col-id='${id}']`);
    const box = async (id: string) => (await header(id).boundingBox())!;
    const tableWidth = async () => (await page.locator("table.line-item-table").boundingBox())!.width;
    const dragEdge = async (label: string, dx: number) => {
      const h = (await page.locator(`[data-resize-handle='${label}']`).boundingBox())!;
      await page.mouse.move(h.x + h.width / 2, h.y + h.height / 2);
      await page.mouse.down();
      await page.mouse.move(h.x + h.width / 2 + dx, h.y + h.height / 2, { steps: 8 });
      await page.mouse.up();
    };
    for (const [label, id, next, dx] of [["Description", "description", "quantity", -60], ["Description", "description", "quantity", 40], ["Item", "item", "description", 50]] as const) {
      const [startCol, startNext, startTable] = [await box(id), await box(next), await tableWidth()];
      await dragEdge(label, dx);
      const [endCol, endNext] = [await box(id), await box(next)];
      expect(Math.abs(endCol.x - startCol.x)).toBeLessThan(2); // left edge did not move
      expect(Math.abs(endCol.width - startCol.width - dx)).toBeLessThan(6);
      expect(Math.abs(endNext.width - startNext.width + dx)).toBeLessThan(6);
      expect(Math.abs((await tableWidth()) - startTable)).toBeLessThan(2);
    }
    // Columns can't be dragged to nothing.
    await dragEdge("Qty", -500);
    expect((await box("quantity")).width).toBeGreaterThanOrEqual(46);
    // The layout is remembered after a reload.
    const itemWidth = (await box("item")).width;
    await page.reload();
    await selectComboboxByIndex(page, page.getByRole("combobox", { name: "Customer" }), 0);
    await showAllColumns(page);
    await expect.poll(async () => Math.round((await box("item")).width)).toBe(Math.round(itemWidth));
    await page.getByLabel("Line 1 description").fill(longText);

    // Discount on total: the type list widens so "Amount" fits; the value box keeps its size.
    await page.getByRole("checkbox", { name: "Discount on total" }).click();
    const discountValue = page.getByLabel("Discount on total value");
    const discountType = page.getByLabel("Discount on total type");
    const [valueBefore, typeBefore] = [(await discountValue.boundingBox())!.width, (await discountType.boundingBox())!.width];
    await selectComboboxOption(page, discountType, "fixed");
    await expect.poll(async () => (await discountType.boundingBox())!.width).toBeGreaterThan(typeBefore + 20);
    expect(Math.abs((await discountValue.boundingBox())!.width - valueBefore)).toBeLessThan(2);
    const typeText = await discountType.evaluate((el) => {
      const label = el.querySelector("span") ?? el;
      return label.scrollWidth <= label.clientWidth + 1;
    });
    expect(typeText, "the word Amount is not cut off").toBe(true);
    await discountValue.fill("12,345.67");
    await selectComboboxOption(page, page.getByLabel("Discount on total type"), "percentage");
    await page.getByRole("checkbox", { name: "Discount on total" }).click();

    // Saved multi-line descriptions keep their line breaks on the document.
    await page.getByLabel("Line 1 unit price").fill("100");
    await page.getByRole("button", { name: "Save draft" }).click();
    await expect(page.locator("h1.page-title")).toHaveText(/^DRAFT-SQ-\d+$/);
    const sheet = documentPaper(page);
    await expect(sheet).toContainText("Second line: labour");
    // Each line of the description starts on its own line on the paper.
    const cellText = await sheet.getByText("Second line: labour", { exact: false }).first().evaluate((el) => (el as HTMLElement).innerText);
    expect(cellText).toMatch(/old tyres\.\s*\n\s*Second line: labour\s*\n\s*Third line:/);
    await expect(sheet).toContainText("Third line: <b>not bold</b>"); // HTML in a description is text, not markup
    await expect(sheet.locator("b")).toHaveCount(0);
    await shot(page, "03-saved-document");
  });

  test("tick-box fields: hidden until ticked, cleared when unticked, shown when already filled", async ({ page }) => {
    test.setTimeout(120_000);
    const businessId = demoBusinessId();

    // Bank account: optional details stay hidden until their box is ticked.
    await page.goto(`/b/${businessId}/banking/accounts/new`);
    await expect(page.getByRole("textbox", { name: "Bank name" })).toHaveCount(0);
    await expect(page.getByRole("textbox", { name: "SWIFT/BIC" })).toHaveCount(0);
    await expect(page.getByLabel("IBAN")).toBeVisible(); // required, always shown
    await page.getByRole("checkbox", { name: "SWIFT/BIC" }).click();
    const swift = page.getByRole("textbox", { name: "SWIFT/BIC" });
    await expect(swift).toBeFocused();
    await swift.fill("NBADAEAA");
    // Unticking clears it, so a hidden value is never saved.
    await page.getByRole("checkbox", { name: "SWIFT/BIC" }).click();
    await expect(swift).toHaveCount(0);
    await page.getByRole("checkbox", { name: "SWIFT/BIC" }).click();
    await expect(page.getByRole("textbox", { name: "SWIFT/BIC" })).toHaveValue("");
    await page.getByRole("checkbox", { name: "Bank name" }).click();
    await page.getByRole("textbox", { name: "Bank name" }).fill("Emirates NBD");
    const accountName = `Reveal Bank ${Date.now()}`;
    await page.getByLabel("Account name").fill(accountName);
    await page.getByLabel("IBAN").fill(freshIban());
    await shot(page, "04-bank-form");
    await page.getByRole("button", { name: "Create bank account" }).click();
    await expect(page.getByRole("heading", { name: accountName })).toBeVisible();

    // Editing it: the filled detail opens ticked; the empty ones stay closed.
    await page.getByRole("link", { name: /^Edit$/ }).first().click();
    await expect(page.getByRole("checkbox", { name: "Bank name" })).toBeChecked();
    await expect(page.getByRole("textbox", { name: "Bank name" })).toHaveValue("Emirates NBD");
    await expect(page.getByRole("checkbox", { name: "SWIFT/BIC" })).not.toBeChecked();

    // Customer: credit limit behind a box; payment terms from the list, the default until one is chosen.
    await page.goto(`/b/${businessId}/customers/new`);
    await expect(page.getByRole("combobox", { name: "Payment terms" })).toHaveText("Net 30 (default)");
    await expect(page.getByRole("checkbox", { name: "Credit limit" })).not.toBeChecked();
    await page.getByRole("checkbox", { name: "Credit limit" }).click();
    await page.getByRole("textbox", { name: "Credit limit" }).fill("5000");
    await page.getByRole("combobox", { name: "Payment terms" }).click();
    await page.getByRole("option", { name: "Net 45" }).click();
    const customerName = `Reveal Customer ${Date.now()}`;
    await page.getByLabel("Customer name").fill(customerName);
    await shot(page, "05-customer-form");
    await page.getByRole("button", { name: "Save customer" }).click();
    await expect(page.getByRole("heading", { name: customerName })).toBeVisible();
    await expect(page.getByRole("region", { name: "Details" }).getByText("Net 45", { exact: true })).toBeVisible();

    // No "(optional)" tags left on these forms.
    for (const path of ["/customers/new", "/banking/accounts/new", "/inventory/items/new", "/sales/invoices/new"]) {
      await page.goto(`/b/${businessId}${path}`);
      await expect(page.locator("form")).not.toContainText("(optional)");
    }

    // Settings: every page's sections are listed under it, one click away.
    await page.goto(`/b/${businessId}/settings`);
    for (const name of ["Payment terms", "Units of measure", "Document numbering", "Lock date", "Tax codes"]) {
      await expect(page.getByRole("link", { name, exact: true })).toBeVisible();
    }
    await page.getByRole("link", { name: "Units of measure", exact: true }).click();
    await expect(page).toHaveURL(/tab=units/);

    // Inventory item: HS code only for goods, the service code only for services.
    await page.goto(`/b/${businessId}/inventory/items/new`);
    await expect(page.getByRole("textbox", { name: "Sales price" })).toBeVisible();
    await expect(page.getByRole("textbox", { name: "HS code" })).toBeVisible();
    await selectComboboxOption(page, page.getByRole("combobox", { name: "Item type" }), "Services");
    await expect(page.getByRole("textbox", { name: "HS code" })).toHaveCount(0);
    await expect(page.getByRole("checkbox", { name: "Opening stock" })).toHaveCount(0);
  });

  test("every converted form: each tick box starts unticked on a new record and reveals a focused field", async ({ page }) => {
    test.setTimeout(180_000);
    const businessId = demoBusinessId();
    const forms: Array<[string, string[]]> = [
      ["/sales/delivery-notes/new", ["Sales invoice", "Project", "Customer PO no."]],
      ["/purchases/goods-receipts/new", ["Purchase order", "Purchase invoice", "Project", "Supplier delivery note no."]],
      ["/inventory/items/new", ["Opening stock"]],
      ["/inventory/adjustments/new", ["Account", "Project"]],
      ["/inventory/locations/new", ["Address"]],
      ["/sales/credit-notes/new", ["Reference"]],
      ["/purchases/debit-notes/new", ["Project"]],
      ["/banking/transfers/new", ["Reference", "Description"]],
      ["/banking/transactions/new", ["Name", "Reference"]],
      ["/banking/pdcs/new", ["Invoice", "Drawn on bank", "Notes"]],
      ["/sales/quotes/new", ["Subject"]],
      ["/sales/orders/new", ["Expected date", "Subject"]],
      ["/purchases/orders/new", ["Expected date", "Subject"]],
      ["/sales/receipts/new", ["Description"]],
      ["/purchases/payments/new", ["Description"]],
      ["/sales/invoices/new", ["Subject"]],
      ["/purchases/invoices/new", ["Subject"]],
    ];
    // Quotes keep "Valid until" as a plain date field.
    for (const path of ["/sales/quotes/new", "/purchases/quotes/new"]) {
      await page.goto(`/b/${businessId}${path}`);
      await expect(page.locator("main").getByRole("checkbox", { name: "Valid until" })).toHaveCount(0);
      await expect(page.locator("main input[type=date]").nth(1)).toBeVisible();
      await expect(page.locator("main").getByText("Valid until", { exact: true })).toBeVisible();
    }
    for (const [path, boxes] of forms) {
      await page.goto(`/b/${businessId}${path}`);
      for (const name of boxes) {
        const box = page.locator("main").getByRole("checkbox", { name, exact: true });
        await expect(box, `${path}: ${name}`).toBeVisible();
        await expect(box, `${path}: ${name} starts unticked`).not.toBeChecked();
        await box.click();
        const focused = await page.evaluate(() => {
          const el = document.activeElement as HTMLElement | null;
          return el ? el.getAttribute("aria-label") ?? el.id : "";
        });
        expect(focused, `${path}: ticking ${name} focuses its field`).not.toBe("");
        await box.click();
        await expect(box).not.toBeChecked();
      }
      await expect(page.locator("main form").first()).not.toContainText("(optional)");
    }
  });

  test("Form defaults switch: optional fields always shown when tick boxes are off", async ({ page }) => {
    test.setTimeout(120_000);
    const businessId = demoBusinessId();
    const toggle = async (on: boolean) => {
      await page.goto(`/b/${businessId}/settings/form-defaults?tab=forms`);
      const sw = page.getByRole("switch", { name: "Optional fields as tick boxes" });
      await expect(sw).toBeVisible();
      if ((await sw.isChecked()) !== on) await sw.click();
      await expect(sw).toBeChecked({ checked: on });
      await expect(page.getByText(on ? "Optional fields shown as tick boxes" : "Optional fields always shown")).toBeVisible();
    };
    await toggle(false);
    try {
      await page.goto(`/b/${businessId}/customers/new`);
      await expect(page.getByRole("checkbox", { name: "Credit limit" })).toHaveCount(0);
      await expect(page.getByRole("textbox", { name: "Credit limit" })).toBeVisible();
      await page.goto(`/b/${businessId}/banking/accounts/new`);
      await expect(page.getByRole("textbox", { name: "SWIFT/BIC" })).toBeVisible();
      await page.goto(`/b/${businessId}/sales/invoices/new`);
      await expect(page.getByRole("textbox", { name: "Subject" })).toBeVisible();
      await shot(page, "06-always-shown");
    } finally {
      await toggle(true);
    }
    await page.goto(`/b/${businessId}/customers/new`);
    await expect(page.getByRole("checkbox", { name: "Credit limit" })).toBeVisible();
  });
});
