import { test, expect, type Locator, type Page } from "@playwright/test";
import { demoBusinessId, login, openDemoBusiness } from "./helpers/session";

// Rows that change place slide there (sorting, dragging, Move up and down), in
// one shared way, and not at all for people who ask for less motion. Every
// drag works the same: grab the handle, the others make room, let go.
// SHOTS=<dir> saves screenshots, some taken while a row is in the hand.

async function shot(page: Page, name: string) {
  if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/${name}.png` });
}

/** Counts the row slides the page starts. */
async function watchMotion(page: Page) {
  await page.addInitScript(() => {
    const animate = Element.prototype.animate;
    (window as unknown as { slides: number }).slides = 0;
    Element.prototype.animate = function (frames, options) {
      if (Array.isArray(frames) && frames.some((frame) => String((frame as Keyframe).transform ?? "").startsWith("translate"))) (window as unknown as { slides: number }).slides += 1;
      return animate.call(this, frames, options);
    };
  });
}
const slides = (page: Page) => page.evaluate(() => (window as unknown as { slides: number }).slides);

/** Drags `grip` until it is past the middle of `over`; `hold` looks at the page before letting go. */
async function drag(page: Page, grip: Locator, over: Locator, hold?: () => Promise<void>, drop = true) {
  const from = (await grip.boundingBox())!;
  const to = (await over.boundingBox())!;
  const x = from.x + from.width / 2;
  await page.mouse.move(x, from.y + from.height / 2);
  await page.mouse.down();
  await page.mouse.move(x, to.y > from.y ? to.y + to.height - 3 : to.y + 3, { steps: 14 });
  await hold?.();
  if (drop) await page.mouse.up();
}

test("sorting a list slides the rows, and not with reduced motion", async ({ page }) => {
  await watchMotion(page);
  await openDemoBusiness(page);
  await page.goto(`/b/${demoBusinessId()}/sales/invoices`);
  const numbers = () => page.locator("tbody tr td:nth-child(2)").allTextContents();
  const before = await numbers();
  await page.getByRole("columnheader", { name: "Total" }).getByRole("button").click();
  await expect.poll(numbers).not.toEqual(before);
  expect(await slides(page)).toBeGreaterThan(0);
  // Nothing is left behind once they arrive.
  await expect(page.locator("[data-moving]")).toHaveCount(0);

  await page.emulateMedia({ reducedMotion: "reduce" });
  const seen = await slides(page);
  const sorted = await numbers();
  await page.getByRole("columnheader", { name: "Total" }).getByRole("button").click();
  await expect.poll(numbers).not.toEqual(sorted);
  expect(await slides(page)).toBe(seen);
});

test("document lines are dragged by their number; Escape puts a line back", async ({ page }) => {
  await openDemoBusiness(page);
  await page.goto(`/b/${demoBusinessId()}/sales/invoices/new`);
  const boxes = page.locator('[data-grid-col-id="description"]');
  for (const [index, text] of ["First", "Second", "Third"].entries()) {
    if (index) await page.getByRole("button", { name: "Add line" }).click();
    await boxes.nth(index).fill(text);
  }
  const texts = () => boxes.evaluateAll((elements) => elements.map((element) => (element as HTMLTextAreaElement).value));
  const grips = page.locator("[data-drag-handle]");
  await drag(page, grips.nth(2), grips.nth(0), async () => {
    await expect(page.locator("[data-dragging]")).toHaveCount(1);
    await shot(page, "drag-line-held");
  });
  expect(await texts()).toEqual(["Third", "First", "Second"]);
  await expect(page.locator("[data-dragging], [data-reordering], [data-dropping]")).toHaveCount(0);

  await drag(page, grips.nth(0), grips.nth(2), async () => page.keyboard.press("Escape"), false);
  await page.mouse.up();
  expect(await texts()).toEqual(["Third", "First", "Second"]);
  // The menu still moves lines, for the keyboard.
  await page.getByRole("button", { name: "Line 1 actions" }).click();
  await page.getByRole("menuitem", { name: "Move down" }).click();
  expect(await texts()).toEqual(["First", "Third", "Second"]);
});

test("custom sections and their rows are dragged", async ({ page }) => {
  await openDemoBusiness(page);
  await page.goto(`/b/${demoBusinessId()}/sales/quotes/new`);
  for (const [index, title] of ["Scope", "Exclusions"].entries()) {
    await page.getByRole("button", { name: "Add section" }).click();
    await page.getByRole("menuitem", { name: "Table" }).click();
    await page.getByRole("textbox", { name: "Section title" }).nth(index).fill(title);
  }
  const titles = () => page.getByRole("textbox", { name: "Section title" }).evaluateAll((elements) => elements.map((element) => (element as HTMLInputElement).value));
  const cards = page.locator("[data-section-kind]");
  await drag(page, cards.nth(1).locator("[data-drag-handle]").first(), cards.nth(0).locator("[data-drag-handle]").first(), () => shot(page, "drag-section-held"));
  expect(await titles()).toEqual(["Exclusions", "Scope"]);

  const table = cards.nth(0);
  await table.getByRole("textbox", { name: /^Row 1, / }).first().fill("one");
  await table.getByRole("textbox", { name: /^Row 2, / }).first().fill("two");
  const rows = table.locator("[role=rowgroup] > [role=row]");
  await rows.nth(1).hover();
  await drag(page, rows.nth(1).locator("[data-drag-handle]"), rows.nth(0));
  await expect(table.getByRole("textbox", { name: /^Row 1, / }).first()).toHaveValue("two");
});

test("my businesses are put in order from their menu, and stay so", async ({ page }) => {
  await login(page);
  const names = () => page.locator("article span.truncate").allTextContents();
  const moveSecondUp = async () => {
    await page.getByRole("button", { name: /^Actions for/ }).nth(1).click();
    await page.getByRole("menuitem", { name: "Move up" }).click();
  };
  const before = await names();
  test.skip(before.length < 2, "needs two businesses");
  await moveSecondUp();
  const swapped = [before[1], before[0], ...before.slice(2)];
  await expect.poll(names).toEqual(swapped);
  await expect.poll(async () => { await page.reload(); return names(); }).toEqual(swapped);
  await moveSecondUp();
  await expect.poll(async () => { await page.reload(); return names(); }).toEqual(before);
});

test("digits are as wide as each other, in lists and boxes", async ({ page }) => {
  await openDemoBusiness(page);
  await page.goto(`/b/${demoBusinessId()}/sales/invoices/new`);
  for (const font of ["inter", "roboto", "opensans", "lato"]) {
    const widths = await page.evaluate((name) => {
      document.documentElement.dataset.font = name;
      const probe = document.createElement("span");
      probe.style.cssText = "position:absolute;white-space:nowrap;font-size:40px";
      document.body.append(probe);
      const width = (text: string) => { probe.textContent = text; return Math.round(probe.getBoundingClientRect().width); };
      const result = [width("1111"), width("8888")];
      probe.remove();
      return result;
    }, font);
    expect(widths[0], font).toBe(widths[1]);
  }
  expect(await page.locator("input").first().evaluate((input) => getComputedStyle(input).fontVariantNumeric)).toBe("tabular-nums");
});
