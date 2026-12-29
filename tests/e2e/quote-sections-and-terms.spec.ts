import { test, expect, type Locator, type Page } from "@playwright/test";
import { demoBusinessId, openDemoBusiness } from "./helpers/session";
import { selectComboboxByIndex } from "./helpers/combobox";

// On an order: the sections and terms every document shares (their tools: formatted-text.spec.ts).
// Set QUOTE_SECTIONS_SHOTS to a folder to save screenshots of each step.
const shotsDir = process.env.QUOTE_SECTIONS_SHOTS;
async function shot(page: Page, name: string) {
  if (shotsDir) await page.screenshot({ path: `${shotsDir}/${name}.png`, fullPage: true });
}

/** Pastes tab-separated cells (as copied from Excel) into a focused field. */
async function pasteCells(target: Locator, text: string) {
  await target.evaluate((element, data) => {
    const transfer = new DataTransfer();
    transfer.setData("text/plain", data);
    element.dispatchEvent(new ClipboardEvent("paste", { clipboardData: transfer, bubbles: true, cancelable: true }));
  }, text);
}

test.describe("Custom sections and terms & conditions", () => {
  test.beforeEach(async ({ page }) => {
    await openDemoBusiness(page);
  });

  test("tables, text and terms on an order, shown on the document and the PDF", async ({ page }) => {
    test.setTimeout(150_000);
    const businessId = demoBusinessId();

    // Settings: a business-specific section, included on new quotes.
    await page.goto(`/b/${businessId}/settings/form-defaults?tab=terms`);
    await page.getByRole("tab", { name: "Terms & conditions" }).click();
    await expect(page.locator("[data-settings-row='Payment Terms']")).toBeVisible();
    await page.getByRole("button", { name: "Add section" }).click();
    const dialog = page.getByRole("dialog");
    await dialog.getByLabel("Name").fill("Retention");
    await dialog.getByRole("textbox", { name: "Default text" }).click();
    await page.keyboard.type("10% retention released after handover");
    for (const kind of ["Quotes and pro forma invoices", "Orders", "Invoices"]) await dialog.getByText(kind, { exact: true }).click();
    await shot(page, "01-settings-dialog");
    await dialog.getByRole("button", { name: "Add section" }).click();
    await expect(page.locator("[data-settings-row='Retention']")).toContainText("Orders");
    await shot(page, "02-settings-list");

    await page.goto(`/b/${businessId}/sales/orders/new`);
    await selectComboboxByIndex(page, page.getByRole("combobox", { name: "Customer" }), 0);
    await page.getByLabel("Line 1 description").fill("Leak detection panel");
    await page.getByLabel("Line 1 unit price").fill("21580");
    await shot(page, "03-new-order");

    // Terms: the default section is already ticked with its text.
    await expect(page.locator("[data-terms-section='Retention']")).toBeVisible();
    await expect(page.getByRole("textbox", { name: "Retention text" })).toContainText("10% retention");

    // A table pasted from Excel into a section's text, one row more, numbered, with a total.
    await page.getByRole("button", { name: "Add section" }).click();
    await expect(page.getByLabel("Section title", { exact: true })).toBeFocused();
    await page.keyboard.type("Sensing Cable BOQ");
    const boq = page.locator("[data-section-kind='text']").first();
    const boqText = boq.getByRole("textbox", { name: "Sensing Cable BOQ text" });
    await boqText.click();
    await pasteCells(boqText, "Sensing cable route as per drawing\tLength (m)\tCable Quantity (pcs)\nUpper-left overhead pipe tray\t15\t1\nUpper room under raised floor\t30\t2\nLower room under raised floor\t45\t3\n");
    const table = boqText.locator("table");
    await expect(table.locator("tbody > tr")).toHaveCount(4);
    // Tab in the last cell adds a row.
    await table.locator("td, th").last().click();
    await page.keyboard.press("Tab");
    for (const value of ["Overhead pipe tray to the right-hand room", "30", "2"]) {
      await page.keyboard.type(value);
      if (value !== "2") await page.keyboard.press("Tab");
    }
    for (const option of ["Header row", "Number rows", "Total row"]) {
      if (option === "Header row") await table.locator("td, th").first().click();
      await boq.getByRole("button", { name: "Table", exact: true }).click();
      const choice = page.getByRole("menuitemcheckbox", { name: option });
      if ((await choice.getAttribute("aria-checked")) === "true") await page.keyboard.press("Escape");
      else await choice.click();
    }
    await expect(boq.getByRole("row", { name: "Total row" })).toContainText("120");
    await expect(boq.getByRole("row", { name: "Total row" })).toContainText("8");

    // A text printed as a table, then a table with no column names.
    await page.getByRole("button", { name: "Add section" }).click();
    await page.getByLabel("Section title", { exact: true }).last().fill("OmniLeak Features");
    const features = page.locator("[data-section-kind='text']").nth(1);
    await features.getByRole("textbox", { name: "OmniLeak Features text" }).click();
    await features.getByRole("button", { name: "Bulleted list" }).click();
    await page.keyboard.type("Redundancy loop back");
    await page.keyboard.press("Enter");
    await page.keyboard.type("Leak location accuracy +/- 1m");
    await page.keyboard.press("Enter");
    await page.keyboard.press("Enter");
    // Bullets pasted from Word arrive as real list items, not "·" text.
    await page.getByRole("textbox", { name: "OmniLeak Features text" }).evaluate((element) => {
      const transfer = new DataTransfer();
      transfer.setData("text/html", `<p class=MsoListParagraph style='mso-list:l0 level1 lfo1'><span style='mso-list:Ignore'>·<span>&nbsp;&nbsp;&nbsp;</span></span>Protocol Modbus, in our controller</p>`);
      transfer.setData("text/plain", "·   Protocol Modbus, in our controller");
      element.dispatchEvent(new ClipboardEvent("paste", { clipboardData: transfer, bubbles: true, cancelable: true }));
    });
    await expect(features.locator("li", { hasText: "Protocol Modbus, in our controller" })).toBeVisible();
    await expect(features.getByRole("textbox", { name: "OmniLeak Features text" })).not.toContainText("·");
    // Printed as a table: title row, then the text, numbered.
    await features.getByLabel("Show as table").check();
    await features.getByLabel("Number rows").check();
    await page.getByRole("button", { name: "Add section" }).click();
    await page.getByLabel("Section title", { exact: true }).last().fill("Product Detail");
    await page.getByRole("textbox", { name: "Product Detail text" }).click();
    await pasteCells(page.getByRole("textbox", { name: "Product Detail text" }), "Make\tOmniLeak\nOrigin\tFrance\n");

    // Move the features above the BOQ.
    await page.getByRole("button", { name: "OmniLeak Features section options" }).click();
    await page.getByRole("menuitem", { name: "Move up" }).click();
    await expect(page.locator("[data-section-kind]").first()).toHaveAttribute("aria-label", "OmniLeak Features");

    // Terms: tick Payment Terms and write it; add a one-off section.
    await page.getByRole("button", { name: "Add terms section" }).click();
    await expect(page.getByRole("menuitem", { name: "Retention" })).toBeDisabled();
    await page.getByRole("menuitem", { name: "Payment Terms" }).click();
    await expect(page.getByRole("textbox", { name: "Payment Terms text" })).toBeFocused();
    await page.keyboard.type("50% Advance with PO");
    await page.getByRole("button", { name: "Add terms section" }).click();
    await page.getByRole("menuitem", { name: "Other" }).click();
    await page.keyboard.type("Site Access");
    await page.getByRole("textbox", { name: "Site Access text" }).click();
    await page.keyboard.type("Client arranges access permits");
    await shot(page, "04-quote-filled");

    await page.getByRole("button", { name: "Save draft" }).click();
    await expect(page.locator("h1.page-title")).toHaveText(/^DRAFT-SO-\d+$/);
    const orderUrl = page.url();

    // The document view shows the sections and terms (the paper view is the PDF's own HTML in a frame).
    const sheet = page.frameLocator("iframe[title='Document']").locator("body");
    await expect(sheet.locator("[data-section='OmniLeak Features']")).toContainText("Leak location accuracy +/- 1m");
    await expect(sheet.locator("[data-section='OmniLeak Features']")).toContainText("Protocol Modbus");
    await expect(sheet.locator("[data-section='Sensing Cable BOQ']")).toContainText("Overhead pipe tray to the right-hand room");
    await expect(sheet.locator("[data-section='Sensing Cable BOQ'] tr").last()).toContainText("120");
    await expect(sheet.locator("[data-terms]")).toContainText("Payment Terms");
    await expect(sheet.locator("[data-terms]")).toContainText("Client arranges access permits");
    await expect(sheet.locator("[data-terms]")).toContainText("10% retention");
    await shot(page, "05-quote-view");

    // The PDF downloads.
    const pdfHref = await page.getByRole("link", { name: "PDF", exact: true }).first().getAttribute("href");
    const pdf = await page.request.get(pdfHref!);
    expect(pdf.status()).toBe(200);
    expect((await pdf.body()).subarray(0, 4).toString()).toBe("%PDF");

    // Editing keeps everything; a section can move below the line items and be hidden.
    await page.goto(`${orderUrl}/edit`);
    await expect(page.getByRole("textbox", { name: "Sensing Cable BOQ text" }).locator("tbody > tr").last()).toContainText("Overhead pipe tray to the right-hand room");
    await page.getByRole("button", { name: "Product Detail section options" }).click();
    await page.getByRole("menuitem", { name: "Move below line items" }).click();
    await page.getByRole("button", { name: "Product Detail section options" }).click();
    await page.getByRole("menuitem", { name: "Hide on PDF" }).click();
    await expect(page.getByText("Not on PDF")).toBeVisible();
    await page.getByRole("button", { name: "Remove Retention" }).click();
    await expect(page.getByRole("textbox", { name: "Retention text" })).toHaveCount(0);
    await shot(page, "06-quote-edit");
    await page.getByRole("button", { name: "Save draft" }).click();
    await expect(page).toHaveURL(orderUrl);
    await expect(sheet.locator("[data-section='Product Detail']")).toHaveCount(0);
    await expect(sheet.locator("[data-terms]")).not.toContainText("10% retention");
  });
});
