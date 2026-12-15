import { test, expect, type Page } from "@playwright/test";
import { demoBusinessId, openDemoBusiness } from "./helpers/session";
import { selectComboboxByIndex } from "./helpers/combobox";

// Set QUOTE_SECTIONS_SHOTS to a folder to save screenshots of each step.
const shotsDir = process.env.QUOTE_SECTIONS_SHOTS;
async function shot(page: Page, name: string) {
  if (shotsDir) await page.screenshot({ path: `${shotsDir}/${name}.png`, fullPage: true });
}

/** Pastes tab-separated cells (as copied from Excel) into a focused field. */
async function pasteCells(page: Page, label: string, text: string) {
  const target = page.getByLabel(label, { exact: true });
  await target.focus();
  await target.evaluate((element, data) => {
    const transfer = new DataTransfer();
    transfer.setData("text/plain", data);
    element.dispatchEvent(new ClipboardEvent("paste", { clipboardData: transfer, bubbles: true, cancelable: true }));
  }, text);
}

test.describe("Quote custom sections and terms & conditions", () => {
  test.beforeEach(async ({ page }) => {
    await openDemoBusiness(page);
  });

  test("tables, text and terms on a quote, shown on the document and the PDF", async ({ page }) => {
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
    await dialog.getByText("Include on new sales documents").click();
    await shot(page, "01-settings-dialog");
    await dialog.getByRole("button", { name: "Add section" }).click();
    await expect(page.locator("[data-settings-row='Retention']")).toContainText("Default");
    await shot(page, "02-settings-list");

    await page.goto(`/b/${businessId}/sales/quotes/new`);
    await selectComboboxByIndex(page, page.getByRole("combobox", { name: "Customer" }), 0);
    await page.getByLabel("Line 1 description").fill("Leak detection panel");
    await page.getByLabel("Line 1 unit price").fill("21580");
    await shot(page, "03-new-quote");

    // Terms: the default section is already ticked with its text.
    await expect(page.locator("[data-terms-section='Retention']")).toBeVisible();
    await expect(page.getByRole("textbox", { name: "Retention text" })).toContainText("10% retention");

    // A table, Word-style: name the columns, add one, paste rows from Excel, number and total.
    await page.getByRole("button", { name: "Add section" }).click();
    await page.getByRole("menuitem", { name: "Table" }).click();
    await expect(page.getByLabel("Section title", { exact: true })).toBeFocused();
    await page.getByLabel("Section title", { exact: true }).fill("Sensing Cable BOQ");
    await page.getByLabel("Column 1 name", { exact: true }).fill("Sensing cable route as per drawing");
    await page.getByLabel("Column 2 name", { exact: true }).fill("Length (m)");
    await page.getByRole("button", { name: "Add column" }).click();
    await expect(page.getByLabel("Column 3 name", { exact: true })).toBeFocused();
    await page.keyboard.type("Cable Quantity (pcs)");
    await pasteCells(page, "Row 1, Sensing cable route as per drawing", "Upper-left overhead pipe tray\t15\t1\nUpper room under raised floor\t30\t2\nLower room under raised floor\t45\t3\n");
    await expect(page.getByLabel("Row 3, Cable Quantity (pcs)")).toHaveValue("3");
    // Enter on the last row adds a row.
    await page.getByLabel("Row 3, Length (m)").click();
    await page.keyboard.press("Enter");
    await expect(page.getByLabel("Row 4, Length (m)")).toBeFocused();
    await page.keyboard.type("30");
    await page.getByLabel("Row 4, Sensing cable route as per drawing").fill("Overhead pipe tray to the right-hand room");
    await page.getByLabel("Row 4, Cable Quantity (pcs)").fill("2");
    await page.getByLabel("Number rows").check();
    await page.getByLabel("Total row").check();
    await expect(page.getByRole("row", { name: "Total row" })).toContainText("120");
    await expect(page.getByRole("row", { name: "Total row" })).toContainText("8");

    // A text block, then a two-column table with no column names.
    await page.getByRole("button", { name: "Add section" }).click();
    await page.getByRole("menuitem", { name: "Text" }).click();
    await page.getByLabel("Section title", { exact: true }).last().fill("OmniLeak Features");
    const features = page.locator("[data-section-kind='text']");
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
    await page.getByRole("menuitem", { name: "Table" }).click();
    await page.getByLabel("Section title", { exact: true }).last().fill("Product Detail");
    await page.getByLabel("Row 1, Column 1").last().fill("Make");
    await page.getByLabel("Row 1, Column 2").last().fill("OmniLeak");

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
    await expect(page.locator("h1.page-title")).toHaveText(/^DRAFT-SQ-\d+$/);
    const quoteUrl = page.url();

    // The document view shows the sections and terms.
    const sheet = page.locator("#printable-document-sheet");
    await expect(sheet.locator("[data-paper-section='OmniLeak Features']")).toContainText("Leak location accuracy +/- 1m");
    await expect(sheet.locator("[data-paper-section='OmniLeak Features'] th").first()).toHaveText("#");
    await expect(sheet.locator("[data-paper-section='OmniLeak Features'] li", { hasText: "Protocol Modbus" })).toBeVisible();
    await expect(sheet.locator("[data-paper-section='Sensing Cable BOQ']")).toContainText("Overhead pipe tray to the right-hand room");
    await expect(sheet.locator("[data-paper-section='Sensing Cable BOQ'] tr").last()).toContainText("120");
    await expect(sheet.locator("[data-paper-terms]")).toContainText("Payment Terms");
    await expect(sheet.locator("[data-paper-terms]")).toContainText("Client arranges access permits");
    await expect(sheet.locator("[data-paper-terms]")).toContainText("10% retention");
    await shot(page, "05-quote-view");

    // The PDF downloads.
    const pdfHref = await page.getByRole("link", { name: "PDF", exact: true }).first().getAttribute("href");
    const pdf = await page.request.get(pdfHref!);
    expect(pdf.status()).toBe(200);
    expect((await pdf.body()).subarray(0, 4).toString()).toBe("%PDF");

    // Editing keeps everything; a section can move below the line items and be hidden.
    await page.goto(`${quoteUrl}/edit`);
    await expect(page.getByLabel("Row 4, Length (m)")).toHaveValue("30");
    await page.getByRole("button", { name: "Product Detail section options" }).click();
    await page.getByRole("menuitem", { name: "Move below line items" }).click();
    await page.getByRole("button", { name: "Product Detail section options" }).click();
    await page.getByRole("menuitem", { name: "Hide on PDF" }).click();
    await expect(page.getByText("Not on PDF")).toBeVisible();
    await page.getByRole("button", { name: "Remove Retention" }).click();
    await expect(page.getByRole("textbox", { name: "Retention text" })).toHaveCount(0);
    await shot(page, "06-quote-edit");
    await page.getByRole("button", { name: "Save draft" }).click();
    await expect(page).toHaveURL(quoteUrl);
    await expect(sheet.locator("[data-paper-section='Product Detail']")).toHaveCount(0);
    await expect(sheet.locator("[data-paper-terms]")).not.toContainText("10% retention");
  });
});
