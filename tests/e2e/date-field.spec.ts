import { test, expect, type Locator, type Page } from "@playwright/test";
import { readFileSync } from "node:fs";
import { login } from "./helpers/session";

const { businessId } = JSON.parse(readFileSync(process.env.ERP_BROWSER_META!, "utf8")) as { businessId: string };

test.use({ locale: "en-US" });

/** An employee of its own: the demo business has none until another test adds one. */
async function newEmployee() {
  const { getSystemSqlite } = await import("../../src/core/db/system");
  const { saveEmployee } = await import("../../src/modules/payroll/services/employee-service");
  const admin = (getSystemSqlite().prepare("SELECT id FROM user WHERE email = ?").get("admin@demo.local") as { id: string }).id;
  const saved = saveEmployee(businessId, admin, { name: `Leave ${Date.now()}`, joiningDate: "2024-01-01", payItems: [{ itemId: "item-basic-salary", amountMinor: 300_000 }] } as never) as unknown;
  return typeof saved === "string" ? saved : (saved as { id: string }).id;
}

/** A person's click into the field, once the page runs: the calendar opens. */
async function clickInto(page: Page, date: Locator) {
  await expect(async () => {
    await date.blur();
    await date.click();
    await expect(page.getByRole("dialog", { name: "Choose a date" })).toBeVisible({ timeout: 1_000 });
  }).toPass();
}
const marked = (date: Locator) => date.evaluate((input: HTMLInputElement) => input.value.slice(input.selectionStart!, input.selectionEnd!));

test("a date is typed day first, chosen in the calendar with the keyboard, and refused in words", async ({ page }) => {
  await login(page);
  await page.goto(`/b/${businessId}/sales/invoices/new`);
  const date = page.locator("#invoiceDate");
  const type = async (text: string) => {
    await date.press("Control+a");
    await page.keyboard.type(text);
    await date.press("Tab");
  };
  await expect(date).toHaveValue(/^\d{2} \w+ \d{4}$/);
  const year = (await date.inputValue()).slice(-4);
  await type("3/4");
  await expect(date).toHaveValue(`03 Apr ${year}`);
  await type("03042025");
  await expect(date).toHaveValue("03 Apr 2025");
  await date.fill("2026-12-29");
  await date.blur();
  await expect(date).toHaveValue("29 Dec 2026");

  await date.press("ArrowDown");
  const calendar = page.getByRole("dialog", { name: "Choose a date" });
  await expect(calendar.getByRole("button", { name: /29 December 2026/ })).toBeFocused();
  await page.keyboard.press("ArrowRight");
  await page.keyboard.press("ArrowDown");
  await expect(calendar.getByRole("button", { name: "Wednesday, 6 January 2027" })).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(calendar).toHaveCount(0);
  await expect(date).toBeFocused();
  await expect(date).toHaveValue("06 Jan 2027");

  await type("12/29/2026");
  await expect(page.getByText("This is not a date. Type it like 29/12/2026.")).toBeVisible();
  await expect(date).toHaveValue("12/29/2026");
  await page.getByRole("button", { name: "Save draft", exact: true }).click();
  await expect(date).toBeFocused();
  await expect(page).toHaveURL(/invoices\/new/);
  await type("29/12/2026");
  await expect(page.getByText("This is not a date.")).toHaveCount(0);
});

test("reaching a date marks all of it, so typing replaces it; a second click sets the cursor", async ({ page }) => {
  await login(page);
  await page.goto(`/b/${businessId}/sales/invoices/new`);
  const date = page.locator("#invoiceDate");
  await clickInto(page, date);
  const whole = await date.inputValue();
  expect(whole).toMatch(/^\d{2} \w+ \d{4}$/);
  expect(await marked(date)).toBe(whole);
  await page.keyboard.type("3/4/2025");
  await date.press("Tab");
  await expect(date).toHaveValue("03 Apr 2025");

  // The second click is for a correction in the middle.
  await clickInto(page, date);
  expect(await marked(date)).toBe("03 Apr 2025");
  await page.waitForTimeout(600); // Not a double click, which marks a word.
  await date.click({ position: { x: 14, y: 12 } });
  expect(await marked(date)).toBe("");
  await expect(date).toHaveValue("03 Apr 2025");

  // By keyboard, forwards and back.
  await date.press("Tab");
  await page.keyboard.press("Shift+Tab");
  await expect(date).toBeFocused();
  expect(await marked(date)).toBe("03 Apr 2025");
  await page.keyboard.type("5/4/2025");
  await date.press("Tab");
  await expect(date).toHaveValue("05 Apr 2025");
});

for (const [name, path, open] of [
  ["a cheque", "/banking/pdcs/new", null],
  ["a customer's receipt", "/sales/receipts/new", null],
  ["an employee's leave", null, "leave"],
] as const) {
  test(`a wrong date holds the save of ${name}`, async ({ page }) => {
    await login(page);
    if (path) await page.goto(`/b/${businessId}${path}`);
    else {
      await page.goto(`/b/${businessId}/payroll/employees/${await newEmployee()}?tab=leave`);
      await page.getByRole("button", { name: "Add leave" }).click();
    }
    const place = open ? page.getByRole("dialog") : page.locator("main");
    const date = place.locator("input[data-date]").first();
    await clickInto(page, date);
    await page.keyboard.type("31/2/2026");
    await date.blur();
    await expect(date).toHaveValue("31/2/2026");
    await expect(place.getByText("This is not a date.")).toBeVisible();
    const sent: string[] = [];
    page.on("request", (request) => { if (request.method() === "POST" && request.headers()["next-action"]) sent.push(request.url()); });
    await place.locator("button[data-saves], button[type=submit]").last().click();
    await expect(date).toBeFocused();
    await expect(date).toHaveValue("31/2/2026");
    expect(sent).toEqual([]);
  });
}
