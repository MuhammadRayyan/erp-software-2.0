import { expect, test, type Locator, type Page } from "@playwright/test";
import { demoBusinessId, openDemoBusiness } from "./helpers/session";
import { selectComboboxByIndex } from "./helpers/combobox";

// Pictures in the sections of a document: added under the line items or from a
// section's toolbar, named, each sized and put in its place, printed.
// Set SECTION_IMAGES_SHOTS to a folder to save screenshots.
const shotsDir = process.env.SECTION_IMAGES_SHOTS;
async function shot(page: Page, name: string, fullPage = false) {
  if (shotsDir) await page.screenshot({ path: `${shotsDir}/${name}.png`, fullPage });
}

/** A real picture of this size, as a file. */
async function picture(page: Page, name: string, width: number, height: number, color: string) {
  const type = name.endsWith(".png") ? "image/png" : "image/jpeg";
  const base64 = await page.evaluate(({ type, width, height, color }) => {
    const canvas = Object.assign(document.createElement("canvas"), { width, height });
    const context = canvas.getContext("2d")!;
    context.fillStyle = color;
    context.fillRect(0, 0, width, height);
    context.fillStyle = "#ffffff";
    context.font = `${Math.min(width, height) / 5}px sans-serif`;
    context.fillText(`${width}×${height}`, width / 10, height / 2);
    return canvas.toDataURL(type, 0.9).split(",")[1];
  }, { type, width, height, color });
  return { name, mimeType: type, buffer: Buffer.from(base64, "base64") };
}
const names = (scope: Page | Locator) => scope.getByRole("textbox", { name: /^Name of image/ }).evaluateAll((inputs) => inputs.map((input) => (input as HTMLInputElement).value));
/** How many pictures stand in each row. */
const rows = (section: Locator) => section.locator("figure").evaluateAll((figures) => {
  const tops = figures.map((figure) => Math.round(figure.getBoundingClientRect().top));
  return [...new Set(tops)].map((top) => tops.filter((entry) => entry === top).length);
});
const choose = async (page: Page, button: Locator, files: Awaited<ReturnType<typeof picture>>[]) => {
  const chooser = page.waitForEvent("filechooser");
  await button.click();
  await (await chooser).setFiles(files);
};
const pick = async (page: Page, menu: string, item: string) => {
  await page.getByRole("button", { name: menu, exact: true }).click();
  await page.getByRole("menuitem", { name: item, exact: true }).click();
};

/** Dragged as by hand, to this share of the target's width. */
async function drag(page: Page, from: Locator, to: Locator, across = 0.5) {
  // Both stand still: a section slides to its new place.
  await to.hover({ trial: true });
  await from.hover({ trial: true });
  const start = (await from.boundingBox())!;
  const end = (await to.boundingBox())!;
  await page.mouse.move(start.x + start.width / 2, start.y + start.height / 2);
  await page.mouse.down();
  await page.mouse.move(start.x + start.width / 2 + 10, start.y + start.height / 2 + 10, { steps: 3 });
  await page.mouse.move(end.x + end.width * across, end.y + end.height / 2, { steps: 12 });
  // A hand is never still: the last places are the ones that count.
  for (const by of [1, 0, 1, 0]) await page.mouse.move(end.x + end.width * across, end.y + end.height / 2 + by);
  await page.mouse.up();
  // Playwright's Safari doesn't tell the page of the first press after a drag, on any page.
  await page.locator("h1").first().click();
}

test("pictures are added, named, sized one by one, moved and printed", async ({ page, context, browserName }) => {
  test.setTimeout(150_000);
  const errors: string[] = [];
  // Firefox also tells of Next's own redirect after signing in.
  page.on("pageerror", (error) => error.message !== "NEXT_REDIRECT" && errors.push(error.message));
  // Tall enough to drag from one picture to any other.
  await page.setViewportSize({ width: 1280, height: 2600 });
  await openDemoBusiness(page);
  await page.goto(`/b/${demoBusinessId()}/sales/quotes/new`);
  await selectComboboxByIndex(page, page.getByRole("combobox", { name: "Customer" }), 0);
  await page.getByLabel("Line 1 description").fill("Reception counter, see the drawing below");
  await page.getByLabel("Line 1 unit price").fill("8500");

  // The files are chosen first; the section with them stands where it will print, under the line items.
  await choose(page, page.getByRole("button", { name: "Add image section" }), [
    await picture(page, "Reception_counter.jpg", 3200, 2400, "#0f766e"),
    await picture(page, "IMG_0042.jpg", 1200, 1600, "#b45309"),
    await picture(page, "Facade.png", 900, 600, "#2563eb"),
  ]);
  const added = page.locator("[data-section-kind='text']").first();
  await expect(added.locator("figure")).toHaveCount(3);
  await expect(added.getByRole("toolbar")).toHaveCount(0);
  // Named after the file; a camera's number is no name. Nothing is numbered.
  expect(await names(page)).toEqual(["Reception counter", "", "Facade"]);
  await expect(added.getByText(/^Image \d/)).toHaveCount(0);
  // Large files are made smaller before they are stored.
  await expect.poll(() => added.locator("img").first().evaluate((image) => (image as HTMLImageElement).naturalWidth)).toBe(1600);
  await added.getByRole("textbox", { name: "Section title" }).fill("Past works");
  const works = page.locator("[data-section-kind='text'][aria-label='Past works']");
  await works.getByRole("textbox", { name: "Name of image 2" }).fill("Brass handle");

  // Each has its own size; the rows are as they will print.
  expect(await rows(works)).toEqual([2, 1]);
  const all = works.getByRole("radiogroup", { name: "Size of all images" });
  const size = (name: string, value: string) => works.getByRole("radiogroup", { name: `Size of ${name}` }).getByRole("radio", { name: value }).click();
  await size("Reception counter", "Large");
  await size("Facade", "Small");
  expect(await rows(works)).toEqual([1, 2]);
  await expect(all.getByRole("radio", { checked: true })).toHaveCount(0);
  await shot(page, "01-sizes", true);
  await pick(page, "Options for Facade", "Start a new row");
  expect(await rows(works)).toEqual([1, 1, 1]);
  await pick(page, "Options for Facade", "Beside the one before");
  expect(await rows(works)).toEqual([1, 2]);
  await all.getByRole("radio", { name: "Small" }).click();
  expect(await rows(works)).toEqual([3]);
  // By keyboard too: the picture changes rows and the size control keeps the focus.
  const last = works.getByRole("radiogroup", { name: "Size of Facade" });
  await last.getByRole("radio", { name: "Small" }).focus();
  for (const [value, expected] of [["Medium", [2, 1]], ["Large", [2, 1]]] as const) {
    await page.keyboard.press("ArrowRight");
    await expect(last.getByRole("radio", { name: value })).toBeFocused();
    expect(await rows(works)).toEqual(expected);
  }
  await last.getByRole("radio", { name: "Small" }).click();
  const middle = works.getByRole("radiogroup", { name: "Size of Brass handle" });
  await middle.getByRole("radio", { name: "Small" }).focus();
  await page.keyboard.press("ArrowRight");
  await page.keyboard.press("ArrowRight");
  await expect(middle.getByRole("radio", { name: "Large" })).toBeFocused();
  expect(await rows(works)).toEqual([1, 1, 1]);
  await middle.getByRole("radio", { name: "Small" }).click();
  await size("Reception counter", "Large");

  // A document isn't saved without the pictures still on their way; what is done to the section meanwhile stays.
  await page.route("**/document-images", async (route) => {
    await new Promise((resolve) => setTimeout(resolve, 1_200));
    await route.continue();
  });
  await choose(page, works.getByRole("button", { name: "Add images" }), [await picture(page, "Late one.jpg", 400, 300, "#4d7c0f"), await picture(page, "Late two.jpg", 400, 300, "#4d7c0f")]);
  await page.getByRole("button", { name: "Save draft" }).click();
  await expect(page.getByText("Images are still being added. Save again when they are in.")).toBeVisible();
  // Refused is not saved: what was typed can still be brought back.
  await expect.poll(() => page.evaluate(() => Object.values(sessionStorage).some((value) => value.includes("Reception counter, see the drawing below")))).toBe(true);
  await expect(page).toHaveURL(/\/quotes\/new/);
  await pick(page, "Past works section options", "Move above line items");
  await works.getByRole("textbox", { name: "Name of image 2" }).fill("Handle in brass");
  await expect(works.locator("figure")).toHaveCount(5);
  expect(await names(page)).toEqual(["Reception counter", "Handle in brass", "Facade", "Late one", "Late two"]);
  await page.unroute("**/document-images");
  for (const late of ["Late one", "Late two"]) await pick(page, `Options for ${late}`, "Remove");
  await works.getByRole("textbox", { name: "Name of image 2" }).fill("Brass handle");
  await pick(page, "Past works section options", "Move below line items");

  // In order by dragging, or from the menu: on the left half of a picture it goes before it, on the right half after.
  const img = (name: string) => page.getByRole("img", { name, exact: true });
  await drag(page, img("Facade"), img("Reception counter"), 0.1);
  await expect.poll(() => names(page)).toEqual(["Facade", "Reception counter", "Brass handle"]);
  await drag(page, img("Facade"), img("Reception counter"), 0.9);
  await expect.poll(() => names(page)).toEqual(["Reception counter", "Facade", "Brass handle"]);
  // In the gap, where the line stands.
  const [left, right] = [(await img("Facade").boundingBox())!, (await img("Brass handle").boundingBox())!];
  await drag(page, img("Reception counter"), img("Facade"), (right.x - left.x - 4) / left.width);
  await expect.poll(() => names(page)).toEqual(["Facade", "Reception counter", "Brass handle"]);
  await expect(works.locator("figure > .bg-primary")).toHaveCount(0);
  await drag(page, img("Reception counter"), img("Facade"), 0.1);
  await expect.poll(() => names(page)).toEqual(["Reception counter", "Facade", "Brass handle"]);
  await pick(page, "Options for Facade", "Move on");
  await expect.poll(() => names(page)).toEqual(["Reception counter", "Brass handle", "Facade"]);
  await pick(page, "Options for Facade", "Move back");
  await expect.poll(() => names(page)).toEqual(["Reception counter", "Facade", "Brass handle"]);

  // Pictures alone can be shown as a table too; there is no text to number.
  await works.getByRole("checkbox", { name: "Show as table" }).click();
  await expect(works.getByRole("checkbox", { name: "Number rows" })).toHaveCount(0);

  // Into a section with text, from its toolbar; a picture can be dragged there and back.
  await page.getByRole("button", { name: "Add section" }).click();
  await page.keyboard.type("Site today");
  const above = page.locator("[data-section-kind='text']").first();
  const text = above.getByRole("textbox", { name: "Site today text" });
  await text.click();
  await page.keyboard.type("Photo taken during the survey.");
  await choose(page, above.getByRole("button", { name: "Add images", exact: true }), [await picture(page, "Entrance.jpg", 1600, 900, "#334155")]);
  await expect(above.locator("figure")).toHaveCount(1);
  await drag(page, img("Brass handle"), text);
  await expect.poll(() => names(above)).toEqual(["Entrance", "Brass handle"]);
  await expect(works.locator("figure")).toHaveCount(2);
  await drag(page, img("Brass handle"), img("Facade"), 0.1);
  await expect.poll(() => names(page)).toEqual(["Entrance", "Reception counter", "Brass handle", "Facade"]);
  await expect(page.locator("[data-dragged]")).toHaveCount(0);
  // The text is still there, and still takes text.
  await expect(text).toHaveText("Photo taken during the survey.");

  // What isn't a picture is refused by name.
  const drop = (name: string, type: string) => works.getByRole("textbox").last().evaluate((element, file) => {
    const transfer = new DataTransfer();
    transfer.items.add(new File([new Uint8Array([1, 2, 3])], file.name, { type: file.type }));
    element.dispatchEvent(new DragEvent("drop", { dataTransfer: transfer, bubbles: true, cancelable: true }));
  }, { name, type });
  await drop("Terms.pdf", "application/pdf");
  await expect(page.getByText("Only images can be dropped here.")).toBeVisible();
  await drop("Site.heic", "image/heic");
  await expect(page.getByText(/Site\.heic is in the iPhone format \(HEIC\)/)).toBeVisible();
  // Copied for real (only Chromium's test clipboard holds pictures): with the text it is a picture of (Word, Excel) the text is pasted; alone, the picture.
  if (browserName === "chromium") {
    await context.grantPermissions(["clipboard-read", "clipboard-write"]);
    const small = await picture(page, "image.png", 120, 90, "#dc2626");
    const paste = async (into: Locator, types: Record<string, string>) => {
      await into.click();
      await page.evaluate(async ({ types, base64 }) => {
        const png = new Blob([Uint8Array.from(atob(base64), (char) => char.charCodeAt(0))], { type: "image/png" });
        await navigator.clipboard.write([new ClipboardItem({ "image/png": png, ...Object.fromEntries(Object.entries(types).map(([type, text]) => [type, new Blob([text], { type })])) })]);
      }, { types, base64: small.buffer.toString("base64") });
      await page.keyboard.press("ControlOrMeta+v");
    };
    await paste(works.getByRole("textbox", { name: "Name of image 3" }), { "text/plain": " east" });
    await paste(works.getByRole("textbox", { name: "Section title" }), { "text/html": "<img src='https://example.com/a.png'>" });
    await expect.poll(() => names(works)).toEqual(["Reception counter", "Brass handle", "Facade east", ""]);
    await works.getByRole("textbox", { name: "Name of image 3" }).fill("Facade");
    await pick(page, "Options for image 4", "Remove");
  }
  await expect(works.locator("figure")).toHaveCount(3);
  await shot(page, "02-form", true);

  await page.getByRole("button", { name: "Save draft" }).click();
  await expect(page.locator("h1.page-title")).toHaveText(/^SQ-\d+/);
  const paper = page.frameLocator("iframe[title='Document']").locator("body");
  await expect(paper.locator(".l-image-name")).toHaveText(["Entrance", "Reception counter", "Brass handle", "Facade"]);
  await expect.poll(() => paper.locator(".l-image img").evaluateAll((images) => images.map((image) => (image as HTMLImageElement).naturalWidth))).toEqual([1600, 1600, 1200, 900]);
  await expect(paper.locator("[data-section='Past works'] .l-merged .l-image-row")).toHaveCount(2);
  await shot(page, "03-paper", true);
  const pdf = await page.request.get((await page.getByRole("link", { name: "PDF", exact: true }).first().getAttribute("href"))!);
  expect(pdf.status()).toBe(200);
  expect((await pdf.body()).toString("latin1").match(/\/DCTDecode/g)?.length).toBeGreaterThanOrEqual(3);

  // Opened again it is the same. A section moved across the line items keeps its pictures, once.
  const quoteUrl = page.url().split("?")[0];
  await page.goto(`${quoteUrl}/edit`);
  await expect.poll(() => names(page)).toEqual(["Entrance", "Reception counter", "Brass handle", "Facade"]);
  expect(await rows(works)).toEqual([1, 2]);
  await pick(page, "Past works section options", "Move above line items");
  await expect(page.locator("figure")).toHaveCount(4);

  // An order made from the quote has them, sizes included, and takes more.
  await page.goto(`/b/${demoBusinessId()}/sales/orders/new?quoteId=${quoteUrl.split("/").pop()}`);
  await expect(page.locator("figure")).toHaveCount(4);
  await expect(page.getByRole("radiogroup", { name: "Size of Reception counter" }).getByRole("radio", { name: "Large" })).toBeChecked();
  await expect(page.getByRole("button", { name: "Add image section" })).toBeVisible();
  expect(errors).toEqual([]);
});

const FORMS: [string, string][] = [
  ["sales order", "sales/orders/new"], ["pro forma", "sales/proformas/new"], ["sales invoice", "sales/invoices/new"], ["credit note", "sales/credit-notes/new"], ["delivery note", "sales/delivery-notes/new"],
  ["supplier quote", "purchases/quotes/new"], ["purchase order", "purchases/orders/new"], ["supplier pro forma", "purchases/proformas/new"], ["purchase invoice", "purchases/invoices/new"], ["debit note", "purchases/debit-notes/new"], ["goods receipt", "purchases/goods-receipts/new"],
];
test("every other document takes pictures as well", async ({ page }) => {
  test.setTimeout(150_000);
  await openDemoBusiness(page);
  const file = await picture(page, "Site photo one.jpg", 800, 600, "#0f766e");
  for (const [document, path] of FORMS) {
    await page.goto(`/b/${demoBusinessId()}/${path}`);
    // Behind "More" on the papers we only record.
    if (path.startsWith("purchases/invoices") || path.startsWith("purchases/goods-receipts")) await page.getByRole("button", { name: "More", exact: true }).click();
    await choose(page, page.getByRole("button", { name: "Add image section" }), [file]);
    await expect(page.locator("figure"), document).toHaveCount(1);
    await expect(page.getByRole("img", { name: "Site photo one" }), document).toBeVisible();
  }
});
