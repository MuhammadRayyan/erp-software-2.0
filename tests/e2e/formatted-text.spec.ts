import { expect, test, type Locator, type Page } from "@playwright/test";
import { demoBusinessId, openDemoBusiness } from "./helpers/session";
import { selectComboboxByIndex } from "./helpers/combobox";

// Formatted text on every document: one kind of section whose text can hold
// tables, the same tools in the terms, and lists and bold text in line
// descriptions. Set FORMATTED_TEXT_SHOTS to a folder to save screenshots.
const shotsDir = process.env.FORMATTED_TEXT_SHOTS;
async function shot(page: Page, name: string, fullPage = false) {
  if (shotsDir) await page.screenshot({ path: `${shotsDir}/${name}.png`, fullPage });
}

async function paste(target: Locator, html: string, text: string) {
  await target.evaluate((element, data) => {
    const transfer = new DataTransfer();
    if (data.html) transfer.setData("text/html", data.html);
    transfer.setData("text/plain", data.text);
    element.dispatchEvent(new ClipboardEvent("paste", { clipboardData: transfer, bubbles: true, cancelable: true }));
  }, { html, text });
}

/**
 * Lets the page finish drawing: in the moment after a button turns plain text
 * into formatted text (about 100 ms here) the caret does not follow the keys.
 * No hand is that fast. Letters typed in it are kept ("- delivery" below).
 */
const settle = (page: Page) => page.waitForTimeout(250);

async function newQuote(page: Page) {
  await page.goto(`/b/${demoBusinessId()}/sales/quotes/new`);
  await selectComboboxByIndex(page, page.getByRole("combobox", { name: "Customer" }), 0);
  await page.getByLabel("Line 1 description").fill("Leak detection panel");
  await page.getByLabel("Line 1 unit price").fill("21580");
}
const paper = (page: Page) => page.frameLocator("iframe[title='Document']").locator("body");
async function saveDraft(page: Page) {
  await page.getByRole("button", { name: "Save draft" }).click();
  await expect(page.locator("h1.page-title")).toHaveText(/^SQ-\d+/);
}
/** The text of a table's cells, row by row, as the editor shows them. */
const grid = (table: Locator) => table.locator("tbody > tr").evaluateAll((rows) => rows.map((row) => Array.from(row.querySelectorAll(":scope > th, :scope > td"), (cell) => cell.textContent ?? "")));

test.beforeEach(async ({ page }) => {
  await openDemoBusiness(page);
});

test("a section's text holds headings, colours, lists and a table with its own menus", async ({ page }) => {
  test.setTimeout(120_000);
  await newQuote(page);

  // One kind of section: the button adds it at once.
  await page.getByRole("button", { name: "Add section" }).click();
  await expect(page.getByLabel("Section title", { exact: true })).toBeFocused();
  await page.keyboard.type("Scope of work");
  const card = page.locator("[data-section-kind='text']").first();
  const text = card.getByRole("textbox", { name: "Scope of work text" });
  const tools = card.getByRole("toolbar");
  await text.click();
  // The style's name stays on one line, in every font of Appearance.
  for (const font of ["inter", "roboto", "opensans", "lato"]) {
    await page.evaluate((name) => { document.documentElement.dataset.font = name; }, font);
    expect((await tools.getByRole("button", { name: "Text style" }).boundingBox())!.height).toBeLessThan(26);
    expect((await tools.boundingBox())!.height).toBeLessThan(34);
  }
  await tools.getByRole("button", { name: "Text style" }).click();
  await page.getByRole("menuitemcheckbox", { name: "Heading", exact: true }).click();
  await page.keyboard.type("Supply and installation");
  await page.keyboard.press("Enter");
  await page.keyboard.type("Prices are valid for ");
  await tools.getByRole("button", { name: "Bold" }).click();
  await page.keyboard.type("30 days");
  await tools.getByRole("button", { name: "Bold" }).click();
  await tools.getByRole("button", { name: "Colour" }).click();
  await page.getByRole("menuitem", { name: "Text: blue" }).click();
  await page.keyboard.type(" from the date above");
  await expect(text.locator("h2")).toHaveText("Supply and installation");
  await expect(text.locator("[data-accent='blue']")).toHaveText(" from the date above");
  await page.keyboard.press("Enter");
  await tools.getByRole("button", { name: "Colour" }).click();
  await page.getByRole("menuitem", { name: "Text: none" }).click();
  await tools.getByRole("button", { name: "Numbered list" }).click();
  await page.keyboard.type("Site survey");
  await page.keyboard.press("Enter");
  await page.keyboard.type("Drawings");
  await tools.getByRole("button", { name: "Increase indent" }).click();
  await expect(text.locator("ol ol li")).toHaveText("Drawings");
  await tools.getByRole("button", { name: "Number style" }).click();
  await page.getByRole("menuitem", { name: "a. b. c.", exact: true }).click();
  await expect(text.locator("ol ol")).toHaveCSS("list-style-type", "lower-alpha");
  await page.keyboard.press("Enter");
  await page.keyboard.press("Enter");
  await page.keyboard.press("Enter");

  // A table of the size picked, typed cell by cell; Tab in the last cell adds a row.
  await tools.getByRole("button", { name: "Table", exact: true }).click();
  await page.locator("[data-size='3x2']").hover();
  await shot(page, "01-table-size");
  await page.locator("[data-size='3x2']").click();
  const table = text.locator("table");
  await expect(table.locator("tbody > tr")).toHaveCount(2);
  // It takes the place of the empty line the caret was on.
  await expect(text.locator("ol + .tableWrapper")).toHaveCount(1);
  for (const value of ["Part", "Qty", "Weight", "Butterfly valve", "10", "4.5", "Gate valve", "6", "3.25"]) {
    await page.keyboard.type(value);
    if (value !== "3.25") await page.keyboard.press("Tab");
  }
  expect(await grid(table)).toEqual([["Part", "Qty", "Weight"], ["Butterfly valve", "10", "4.5"], ["Gate valve", "6", "3.25"]]);
  await shot(page, "02-table-typed");

  // The caret's column and row each have a menu on the table; the rest is under the table button.
  await card.getByRole("button", { name: "Column options" }).click();
  await shot(page, "03-column-menu");
  await page.getByRole("menuitem", { name: "Align column right" }).click();
  await expect(table.locator("tr:last-child td").last()).toHaveCSS("text-align", "right");
  await card.getByRole("button", { name: "Column options" }).click();
  await page.getByRole("menuitem", { name: "Move left" }).click();
  expect((await grid(table))[0]).toEqual(["Part", "Weight", "Qty"]);
  await card.getByRole("button", { name: "Row options" }).click();
  await page.getByRole("menuitem", { name: "Move up" }).click();
  expect((await grid(table)).map((row) => row[0])).toEqual(["Part", "Gate valve", "Butterfly valve"]);
  for (const option of ["Number rows", "Total row"]) {
    await tools.getByRole("button", { name: "Table", exact: true }).click();
    await page.getByRole("menuitemcheckbox", { name: option }).click();
  }
  await expect(card.getByRole("row", { name: "Total row" })).toHaveText("Total7.7516");
  await tools.getByRole("button", { name: "Table", exact: true }).click();
  await shot(page, "04-table-menu");
  await page.keyboard.press("Escape");

  // A new row is aligned like the one above it; "+" grows the table from outside.
  // Changes less than half a second apart are one step to undo: no hand clicks through the menus above that fast.
  await page.waitForTimeout(600);
  await card.getByRole("button", { name: "Add row at the end" }).click();
  await expect(table.locator("tr:nth-child(4) td:nth-child(2)")).toHaveCSS("text-align", "right");
  // One step to undo, and the caret is in the new row.
  await page.keyboard.press("Control+z");
  await expect(table.locator("tbody > tr")).toHaveCount(3);
  await card.getByRole("button", { name: "Add row at the end" }).click();
  await page.keyboard.type("Fittings");
  await page.waitForTimeout(600);
  await card.getByRole("button", { name: "Add column at the end" }).click();
  await expect(table.locator("tr").first().locator("th")).toHaveCount(4);
  await page.keyboard.press("Control+z");
  await expect(table.locator("tr").first().locator("th")).toHaveCount(3);
  expect((await grid(table))[0]).toEqual(["Part", "Weight", "Qty"]);

  // Formatting inside cells, a list too.
  await table.getByText("Fittings").click();
  await page.keyboard.press("End");
  await page.keyboard.press("Enter");
  await tools.getByRole("button", { name: "Bulleted list" }).click();
  await page.keyboard.type("bolts");
  await page.keyboard.press("Enter");
  await page.keyboard.type("gaskets");
  await expect(table.locator("td li")).toHaveText(["bolts", "gaskets"]);

  // Dragging a border changes the two columns beside it, once to undo.
  const widths = () => table.locator("col").evaluateAll((columns) => columns.map((column) => Math.round(Number.parseFloat((column as HTMLElement).style.width))));
  const before = await widths();
  const border = card.getByRole("separator", { name: "Resize column 1" });
  const box = (await border.boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, box.y + 10);
  await page.mouse.down();
  await page.mouse.move(box.x - 100, box.y + 10, { steps: 5 });
  await page.mouse.up();
  const after = await widths();
  expect(after[1]).toBeLessThan(before[1]);
  expect(Math.abs(after[1] + after[2] - before[1] - before[2])).toBeLessThanOrEqual(1);
  await shot(page, "05-table-done", true);

  await saveDraft(page);
  const section = paper(page).locator("[data-section='Scope of work']");
  await expect(section.locator(".l-h2")).toHaveText("Supply and installation");
  await expect(section).toContainText("a.Drawings");
  await expect(section.locator("thead")).toHaveText("#PartWeightQty");
  await expect(section.locator("tbody tr")).toHaveCount(4);
  await expect(section.locator("tbody tr").last()).toHaveText("Total7.7516");
  await expect(section.locator("tbody td .l-li")).toHaveCount(2);
  await shot(page, "06-paper", true);

  // Opened again it is the same, and looking at it is not a change.
  const quoteUrl = page.url().split("?")[0];
  await page.goto(`${quoteUrl}/edit`);
  const again = page.getByRole("textbox", { name: "Scope of work text" });
  await expect(again.locator("table li")).toHaveText(["bolts", "gaskets"]);
  expect(await again.locator("col").evaluateAll((columns) => columns.map((column) => Math.round(Number.parseFloat((column as HTMLElement).style.width))))).toEqual(after);
  await again.locator("td").first().click();
  await page.goto(quoteUrl);
  await expect(page.locator("h1.page-title")).toHaveText(/^SQ-\d+/);
});

test("cells and lists are pasted from Excel and Word, and a table can be merged, shaded and deleted", async ({ page }) => {
  await newQuote(page);
  await page.getByRole("button", { name: "Add section" }).click();
  await page.keyboard.type("Pasted");
  const card = page.locator("[data-section-kind='text']").first();
  const text = card.getByRole("textbox", { name: "Pasted text" });
  const tools = card.getByRole("toolbar");
  const table = text.locator("table");
  await text.click();
  // Excel: widths and alignment stay, a merged cell too.
  await paste(text, "<table><col width=300><col width=100><tr><td>Pipe</td><td align=right>12</td></tr><tr><td colspan=2>Subject to survey</td></tr></table>", "Pipe\t12\nSubject to survey");
  await expect(table).toHaveCount(1);
  expect(await table.locator("col").evaluateAll((columns) => columns.map((column) => (column as HTMLElement).style.width))).toEqual(["75%", "25%"]);
  await expect(table.locator("td[colspan='2']")).toHaveText("Subject to survey");
  await expect(table.getByRole("cell", { name: "12" })).toHaveCSS("text-align", "right");

  // Merged cells pasted into a table fill plain ones instead of breaking it.
  await table.locator("td").first().click();
  await paste(text, "<table><tr><td rowspan=2>A</td><td>1</td></tr><tr><td>2</td></tr></table>", "A\t1\n\t2");
  await expect(table).toHaveCount(1);
  expect((await grid(table)).flat()).toEqual(expect.arrayContaining(["A", "1", "2"]));
  // A table inside a cell's text goes in as lines.
  await paste(text, "<p>Note</p><table><tr><td>x</td><td>y</td></tr></table>", "Note\nx\ty");
  await expect(table).toHaveCount(1);
  await expect(table).toContainText("x y");
  // Plain tab-separated text is a table as well; one Excel cell is just text.
  await text.locator("p").last().click();
  await paste(text, "", "M\t1\nN\t2\n");
  await expect(table).toHaveCount(2);
  await text.locator("p").last().click();
  await paste(text, "<table><tr><td>Only this</td></tr></table>", "Only this");
  await expect(table).toHaveCount(2);

  // A click in the blank part of a tall cell goes to that cell, not to the nearest text.
  const tall = table.first().locator("td").nth(1);
  await table.first().locator("td").first().locator("p").last().click();
  for (const letter of ["a", "b", "c"]) {
    await page.keyboard.press("Enter");
    await page.keyboard.type(letter);
  }
  const height = (await tall.boundingBox())!.height;
  for (const y of [height / 2 + 14, height - 6]) {
    await table.first().locator("td").first().locator("p").first().click();
    await tall.click({ position: { x: 30, y } });
    await page.keyboard.type("!");
  }
  await expect(tall.locator("p").last()).toHaveText(/!!$/);

  // Several cells: merged, split and shaded together, and each gets its own list.
  const second = table.nth(1);
  const cells = second.locator("td");
  await cells.nth(0).click();
  await cells.nth(3).click({ modifiers: ["Shift"] });
  await expect(second.locator(".selectedCell")).toHaveCount(4);
  await tools.getByRole("button", { name: "Bulleted list" }).click();
  await expect(second.locator("td > ul")).toHaveCount(4);
  await page.keyboard.press("Control+z");
  await expect(second.locator("td > ul")).toHaveCount(0);
  await page.keyboard.press("Control+y");
  await expect(second.locator("td > ul")).toHaveCount(4);
  await settle(page);
  await cells.nth(0).click();
  await cells.nth(3).click({ modifiers: ["Shift"] });
  await tools.getByRole("button", { name: "Bulleted list" }).click();
  await expect(second.locator("td > ul")).toHaveCount(0);
  await tools.getByRole("button", { name: "Table", exact: true }).click();
  await page.getByRole("menuitem", { name: "Cell colour: blue" }).click();
  await expect(second.locator("td[data-fill='blue']")).toHaveCount(4);
  await tools.getByRole("button", { name: "Table", exact: true }).click();
  await page.getByRole("menuitem", { name: "Merge cells" }).click();
  await expect(cells).toHaveCount(1);
  await tools.getByRole("button", { name: "Table", exact: true }).click();
  await page.getByRole("menuitem", { name: "Split cell" }).click();
  await expect(cells).toHaveCount(4);
  // A cell has one alignment: the last one chosen. "+" adds after the last column even when its cells are merged.
  await settle(page);
  await cells.nth(1).click();
  for (const align of ["Justify", "Align right"]) {
    await tools.getByRole("button", { name: "Alignment" }).click();
    await page.getByRole("menuitemcheckbox", { name: align }).click();
  }
  await expect(cells.nth(1).locator("p").first()).toHaveCSS("text-align", "right");
  await settle(page);
  await cells.nth(3).click({ modifiers: ["Shift"] });
  await tools.getByRole("button", { name: "Table", exact: true }).click();
  await page.getByRole("menuitem", { name: "Merge cells" }).click();
  await expect(cells).toHaveCount(3);
  // The handles are those of the table under the pointer. A click on a border, without dragging, leaves it where it is.
  await cells.nth(0).hover();
  await expect.poll(async () => Math.round((await card.getByRole("button", { name: "Add column at the end" }).boundingBox())!.y - (await second.boundingBox())!.y)).toBe(0);
  const border = card.getByRole("separator", { name: "Resize column 1" });
  const at = (await border.boundingBox())!;
  await page.mouse.click(at.x + at.width / 2, at.y + 8);
  expect((await border.boundingBox())!.x).toBeCloseTo(at.x, 0);
  await card.getByRole("button", { name: "Add column at the end" }).click();
  await expect(second.locator("tr").first().locator("td").nth(1)).toHaveAttribute("rowspan", "2");
  await expect(second.locator("tr").first().locator("td").nth(2)).toHaveText("");
  await tools.getByRole("button", { name: "Table", exact: true }).click();
  await page.getByRole("menuitem", { name: "Delete table" }).click();
  await expect(table).toHaveCount(1);
  await shot(page, "07-pasted", true);
});

test("the terms have the same tools; an order made from a quote keeps its tables", async ({ page }) => {
  test.setTimeout(120_000);
  await newQuote(page);
  await page.getByRole("button", { name: "Add terms section" }).click();
  await page.getByRole("menuitem", { name: "Other" }).click();
  await page.keyboard.type("Payment plan");
  const terms = page.locator("[data-terms-section='Payment plan']");
  await terms.getByRole("textbox", { name: "Payment plan text" }).click();
  await terms.getByRole("button", { name: "Table", exact: true }).click();
  // The size by keyboard: two columns, two rows.
  await page.keyboard.press("ArrowDown");
  const picker = page.getByRole("menuitem", { name: /^Insert table/ });
  await expect(picker).toBeFocused();
  await page.keyboard.press("ArrowLeft");
  await expect(picker).toHaveAccessibleName("Insert table, 2 × 3");
  await page.keyboard.press("Enter");
  for (const value of ["Stage", "Share", "Advance", "50%", "Delivery", "50%"]) {
    await page.keyboard.type(value);
    if (value !== "50%" || (await terms.locator("td").last().textContent()) === "") await page.keyboard.press("Tab");
  }
  await shot(page, "08-terms", true);
  await saveDraft(page);
  await expect(paper(page).locator("[data-terms] thead")).toHaveText("StageShare");
  await expect(paper(page).locator("[data-terms] tbody tr")).toHaveText(["Advance50%", "Delivery50%"]);

  // An order made from the quote opens with the table, and saves it.
  const quoteId = page.url().match(/quotes\/([0-9a-f-]{36})/)![1];
  await page.goto(`/b/${demoBusinessId()}/sales/orders/new?quoteId=${quoteId}`);
  const onOrder = page.locator("[data-terms-section='Payment plan']");
  await expect(onOrder.locator("td")).toHaveText(["Advance", "50%", "Delivery", "50%"]);
  await expect(onOrder.getByRole("button", { name: "Table", exact: true })).toHaveCount(1);
  await page.getByRole("button", { name: "Save draft" }).click();
  await expect(page.locator("h1.page-title")).toHaveText(/^SO-\d+/);
  await expect(paper(page).locator("[data-terms] tbody tr")).toHaveCount(2);
});

test("a line description takes bullets and bold text; plain lines stay plain", async ({ page }) => {
  /** The description once it is a plain box again: toHaveValue doesn't wait for one. */
  const plain = (line: number) => page.locator(`textarea[aria-label='Line ${line} description']`);
  test.setTimeout(120_000);
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await newQuote(page);
  const first = page.getByRole("textbox", { name: "Line 1 description" });
  await first.fill("Butterfly valve DN100\nBody: ductile iron\nSeat: EPDM");
  await expect(first).toHaveValue(/^Butterfly/);
  // The buttons stand in one place and work on the description being edited.
  const bar = page.getByRole("toolbar", { name: "Description formatting" });
  await expect(bar).toHaveCount(1);
  await expect(bar.getByRole("button", { name: "Bold" })).toBeEnabled();
  await shot(page, "09-line-plain");
  // The two lower lines selected, then a button: the text becomes formatted with the same selection.
  await first.evaluate((element) => (element as HTMLTextAreaElement).setSelectionRange(23, 52));
  await bar.getByRole("button", { name: "Bulleted list" }).click();
  await expect(first.locator("li")).toHaveText(["Body: ductile iron", "Seat: EPDM"]);
  await expect(first).toBeFocused();
  await settle(page);
  await page.keyboard.press("Control+Home");
  await page.keyboard.press("Shift+End");
  await bar.getByRole("button", { name: "Bold" }).click();
  await expect(first.locator("strong")).toHaveText("Butterfly valve DN100");
  await shot(page, "10-line-formatted");

  // Tab goes on to the quantity, as from a plain description; the line reads formatted and opens again on focus.
  await page.keyboard.press("Tab");
  await expect(page.getByLabel("Line 1 quantity")).toBeFocused();
  await expect(bar.getByRole("button", { name: "Bold" })).toBeDisabled();
  await expect(first.locator("li")).toHaveCount(2);
  await expect(page.locator(".ProseMirror")).toHaveCount(await page.locator("[data-terms-section] .ProseMirror").count());
  await page.keyboard.press("Shift+Tab");
  await expect(first).toBeFocused();
  await page.keyboard.press("Control+End");
  await page.keyboard.press("Enter");
  await page.keyboard.type("Rating: PN16");
  await expect(first.locator("li")).toHaveCount(3);

  // Typing "- " starts a list; a Word list is pasted as one and not as new lines; Excel cells still fill the grid.
  await page.getByRole("button", { name: "Add line" }).click();
  const second = page.getByRole("textbox", { name: "Line 2 description" });
  // Straight from one description to the next: nothing stands in the way of the click.
  await first.click();
  await second.click({ position: { x: 20, y: 10 } });
  await expect(second).toBeFocused();
  await expect(first.locator("li")).toHaveCount(3);
  await page.keyboard.type("Includes");
  await page.keyboard.press("Enter");
  await page.keyboard.type("- delivery");
  await expect(second.locator("li")).toHaveText("delivery");
  await page.keyboard.press("Enter");
  await paste(second, "<p class=MsoListParagraph style='mso-list:l0 level1 lfo1'><span style='mso-list:Ignore'>·<span>&nbsp;</span></span>offloading</p>", "·\toffloading");
  await expect(second.locator("li").last()).toHaveText("offloading");
  // Pasted after text, a list starts on a line of its own.
  await page.getByRole("button", { name: "Add line" }).click();
  const after = page.getByRole("textbox", { name: "Line 3 description" });
  await after.click();
  await page.keyboard.type("Pump includes:");
  await paste(after, "<ul><li>motor</li><li>base</li></ul>", "motor\nbase");
  await expect(after.locator("li")).toHaveText(["motor", "base"]);
  await expect(after.locator("p").first()).toHaveText("Pump includes:");
  await page.getByRole("button", { name: "Line 3 actions" }).click();
  await page.getByRole("menuitem", { name: "Delete line" }).click();
  await second.click();
  await expect(page.locator("[data-grid-row='1'][contenteditable='true']")).toBeFocused();
  await expect(page.getByRole("textbox", { name: /^Line \d+ description$/ })).toHaveCount(2);
  await paste(second, "", "Pump\t2\t100\nMotor\t1\t50");
  await expect(plain(2)).toHaveValue("Pump");
  const third = page.getByRole("textbox", { name: "Line 3 description" });
  await expect(third).toHaveValue("Motor");
  // A Word table with a numbered column is cells, not a list.
  await third.focus();
  await paste(third, "<table><tr><td><p class=MsoListParagraph style='mso-list:l0'>1.</p></td><td>Fan</td></tr></table>", "Motor\t1\t50\nFan\t2\t30");
  await expect(page.getByRole("textbox", { name: "Line 4 description" })).toHaveValue("Fan");
  await page.getByRole("button", { name: "Line 4 actions" }).click();
  await page.getByRole("menuitem", { name: "Delete line" }).click();
  // Formatting the words lost does not come back when they happen to match again.
  await second.focus();
  await page.keyboard.press("Control+a");
  await page.keyboard.press("Control+b");
  await expect(second.locator("strong")).toHaveText("Pump");
  await paste(second, "", "Pump set\t2\t100");
  await expect(plain(2)).toHaveValue("Pump set");
  // Not the End key: on a Mac it scrolls.
  await expect(second).toBeFocused();
  await second.evaluate((box) => (box as HTMLTextAreaElement).setSelectionRange(8, 8));
  for (let index = 0; index < 4; index += 1) await page.keyboard.press("Backspace");
  await expect(second).toHaveValue("Pump");
  await page.keyboard.type("s *new*");
  await expect(second).toHaveValue("Pumps *new*");
  await second.fill("Pump");
  expect(errors).toEqual([]);

  await shot(page, "11-lines", true);
  await saveDraft(page);
  const cell = paper(page).locator("table.l-table tbody tr").first();
  await expect(cell.locator("strong")).toHaveText("Butterfly valve DN100");
  await expect(cell.locator(".l-li")).toHaveCount(3);
  // The numbers of a tall row stand in its middle, unless the document's own Row alignment says otherwise.
  await expect(cell.locator("td").nth(2)).toHaveCSS("vertical-align", "middle");
  await shot(page, "12-lines-paper", true);

  // Saved again unchanged, and with the formatting taken off the plain text is what stays.
  await page.goto(`${page.url().split("?")[0]}/edit`);
  await expect(page.getByRole("textbox", { name: "Line 1 description" }).locator("li")).toHaveCount(3);
  await expect(plain(2)).toHaveValue("Pump");
  await page.getByRole("textbox", { name: "Line 1 description" }).click();
  await expect(page.locator("[data-grid-col-id='description'][contenteditable='true']")).toBeFocused();
  await page.keyboard.press("Control+a");
  await page.getByRole("toolbar", { name: "Description formatting" }).getByRole("button", { name: "Clear formatting" }).click();
  await page.keyboard.press("Tab");
  await expect(plain(1)).toHaveValue("Butterfly valve DN100\nBody: ductile iron\nSeat: EPDM\nRating: PN16");
  await saveDraft(page);
  await expect(paper(page).locator("table.l-table tbody tr").first().locator(".l-li")).toHaveCount(0);
});

test("the account transfers list is where money in and out was", async ({ page }) => {
  await page.goto(`/b/${demoBusinessId()}/overview`);
  await page.getByRole("link", { name: "Account transfers" }).click();
  await expect(page.locator("h1.page-title")).toHaveText("Account transfers");
  await expect(page.getByText("Money in & out")).toHaveCount(0);
});

test("a text shown as a table is one table with the tables in it", async ({ page }) => {
  await newQuote(page);
  await page.getByRole("button", { name: "Add section" }).click();
  await page.keyboard.type("Scope");
  const card = page.locator("[data-section-kind='text']").first();
  const text = card.getByRole("textbox", { name: "Scope text" });
  await text.click();
  await page.keyboard.type("As agreed on site");
  // Without a table: a title row and a row of text, numbered if wanted.
  await card.getByLabel("Show as table").check();
  await card.getByLabel("Number rows").check();
  await saveDraft(page);
  const section = paper(page).locator("[data-section='Scope']");
  await expect(section.locator("table")).toHaveCount(2);
  await expect(section.locator("tr")).toHaveText(["Scope", "1As agreed on site"]);

  // With a table: text above it and below it are rows of the same frame, as wide as the table; the table has numbers of its own.
  await page.goto(`${page.url().split("?")[0]}/edit`);
  await text.click();
  await page.keyboard.press("Control+End");
  await page.keyboard.press("Enter");
  await card.getByRole("button", { name: "Table", exact: true }).click();
  await page.locator("[data-size='2x2']").click();
  await expect(card.getByLabel("Number rows")).toHaveCount(0);
  for (const value of ["Area", "Work", "Roof", "Pipework"]) {
    await page.keyboard.type(value);
    if (value !== "Pipework") await page.keyboard.press("Tab");
  }
  await text.locator(":scope > p").last().click();
  await page.keyboard.type("Hours are estimates");
  // In the editor the table reaches the sides of its box, as it will on the paper.
  const box = (await text.boundingBox())!;
  const inside = (await text.locator("table").boundingBox())!;
  expect(Math.abs(inside.x - box.x) + Math.abs(inside.width - box.width)).toBeLessThan(4);
  await shot(page, "13-as-table-editor");
  await saveDraft(page);
  await expect(section.locator("tr")).toHaveText(["Scope", "As agreed on site", "AreaWork", "RoofPipework", "Hours are estimates"]);
  const frames = await section.locator("table").evaluateAll((tables) => tables.map((table) => { const { left, right, top, bottom } = table.getBoundingClientRect(); return { left, right, top, bottom }; }));
  for (const [index, frame] of frames.entries()) {
    expect(frame.left).toBeCloseTo(frames[0].left, 0);
    expect(frame.right).toBeCloseTo(frames[0].right, 0);
    if (index) expect(Math.abs(frame.top - frames[index - 1].bottom)).toBeLessThan(1.6);
  }
  await shot(page, "14-as-table-paper", true);
});

test("a list typed on a slow connection, before the editor is there", async ({ page }) => {
  await page.goto(`/b/${demoBusinessId()}/sales/quotes/new`);
  const line = page.getByRole("textbox", { name: "Line 1 description" });
  await expect(line).toBeVisible();
  await page.waitForLoadState("networkidle");
  await page.route(/\/_next\/static\/chunks\//, async (route) => {
    await new Promise((resolve) => setTimeout(resolve, 2_000));
    await route.continue();
  });
  await line.click();
  await page.keyboard.type("Includes");
  await page.keyboard.press("Enter");
  await page.keyboard.type("- pump");
  await page.keyboard.press("Enter");
  await page.keyboard.type("- motor");
  // Typed while the editor loads: still the plain box.
  await expect(line).toHaveValue("Includes\n- pump\n- motor");
  await expect(line.locator("li")).toHaveText(["pump", "motor"]);
  await expect(line.locator("p").first()).toHaveText("Includes");
  await settle(page);
  await page.keyboard.type(" 5 kW");
  await expect(line.locator("li")).toHaveText(["pump", "motor 5 kW"]);
});

test("every document with line items has the same tools", async ({ page }) => {
  test.setTimeout(150_000);
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  for (const form of ["sales/quotes", "sales/orders", "sales/proformas", "sales/invoices", "sales/credit-notes", "sales/delivery-notes", "purchases/quotes", "purchases/orders", "purchases/proformas", "purchases/invoices", "purchases/debit-notes", "purchases/goods-receipts"]) {
    await page.goto(`/b/${demoBusinessId()}/${form}/new`);
    const line = page.getByRole("textbox", { name: "Line 1 description" });
    await line.click();
    await line.pressSequentially("- pump");
    await expect(line.locator("li"), form).toHaveText("pump");
    await expect(page.getByRole("toolbar", { name: "Description formatting" }), form).toHaveCount(1);
    // Behind "More" on the papers we only record.
    if (["purchases/invoices", "purchases/goods-receipts"].includes(form)) await page.getByRole("button", { name: "More", exact: true }).click();
    await page.getByRole("button", { name: "Add section" }).click();
    const card = page.locator("[data-section-kind='text']").last();
    await expect(card.getByRole("button", { name: "Table", exact: true }), form).toBeVisible();
    await expect(card.getByRole("button", { name: "Text style" }), form).toBeVisible();
    await page.getByRole("button", { name: "Add terms section" }).click();
    await page.getByRole("menuitem", { name: "Other" }).click();
    await expect(page.locator("[data-terms-section]").last().getByRole("button", { name: "Table", exact: true }), form).toBeVisible();
    await shot(page, `form-${form.replace("/", "-")}`);
  }
  // Safari says this of a request that was cut off by leaving the page.
  expect(errors.filter((error) => !error.includes("access control checks"))).toEqual([]);
});
