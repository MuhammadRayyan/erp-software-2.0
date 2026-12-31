import { test, expect, type Page } from "@playwright/test";
import { demoBusinessId, openDemoBusiness } from "./helpers/session";
import { selectComboboxOption } from "./helpers/combobox";

// Every report's PDF button prints the report on screen, filters included; and
// Ctrl+K finds documents, customers and items. SHOTS=<dir> saves screenshots.

async function shot(page: Page, name: string) {
  if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/${name}.png` });
}

test.beforeEach(async ({ page }) => {
  await openDemoBusiness(page);
});

test("every report has a PDF and a CSV of what is on screen", async ({ page }) => {
  const base = `/b/${demoBusinessId()}/reports`;
  const reports = ["profit-loss?basis=cash", "balance-sheet", "trial-balance", "general-ledger?dateFrom=2026-01-01", "accounts-receivable", "accounts-payable", "cash-flow-forecast?horizon=60", "cash-flow-statement?dateFrom=2026-01-01", "sales-by-customer?dateFrom=2026-01-01", "sales-by-item?sort=quantityMicros&dir=asc", "purchases-by-supplier", "project-profitability", "stock-on-hand", "inventory-movement", "items-to-deliver", "items-to-receive", "bank-transactions", "reconciliation-summary", "vat-transactions"];
  for (const report of reports) {
    const [name] = report.split("?");
    await page.goto(`${base}/${report}`);
    const button = page.getByRole("link", { name: "PDF", exact: true });
    await expect(button, name).toBeVisible();
    const href = (await button.getAttribute("href"))!;
    expect(href).toBe(`/api/businesses/${demoBusinessId()}/reports/${name}/pdf${new URL(page.url()).search}`);
    const pdf = await page.request.get(href);
    expect(pdf.status(), name).toBe(200);
    expect(pdf.headers()["content-type"]).toBe("application/pdf");
    // CSV beside it: the page's own, or the same tables as the PDF.
    await expect(page.getByRole("link", { name: "Export", exact: true }).or(page.getByRole("button", { name: /^Export/ })).first(), name).toBeVisible();
    if (["profit-loss", "general-ledger", "stock-on-hand"].includes(name)) await shot(page, `report-${name}`);
  }
});

test("sales by customer sorts from its headings and opens the documents of a row", async ({ page }) => {
  await page.goto(`/b/${demoBusinessId()}/reports/sales-by-customer`);
  await page.getByRole("link", { name: "Customer", exact: true }).click();
  await page.waitForURL(/sort=name&dir=asc/);
  await expect(page.getByRole("columnheader", { name: "Customer" })).toHaveAttribute("aria-sort", "ascending");
  await page.getByRole("button", { name: /^AED/ }).first().click();
  const dialog = page.getByRole("dialog");
  await expect(dialog.getByRole("columnheader", { name: "VAT" })).toBeVisible();
  await expect(dialog.getByRole("link", { name: "Open invoices" })).toBeVisible();
  await shot(page, "report-sales-by-customer");
});

test("Ctrl+K finds a customer, a document by its number, and opens it", async ({ page }) => {
  await page.goto(`/b/${demoBusinessId()}/sales/invoices`);
  const number = (await page.locator("tbody tr", { hasText: /Posted|Paid|Unpaid/ }).first().getByRole("link").first().textContent())!.trim();
  await page.keyboard.press("Control+k");
  const input = page.getByRole("combobox", { name: "Search" });
  await input.fill(number);
  const found = page.getByRole("option", { name: new RegExp(`^${number}.*Sales invoice$`) });
  await expect(found).toBeVisible();
  await shot(page, "search-document");
  await found.click();
  await page.waitForURL(/\/sales\/invoices\/[0-9a-f-]{36}/);
  await expect(page.getByRole("heading", { name: number })).toBeVisible();

  await page.keyboard.press("Control+k");
  await input.fill("ABC");
  await expect(page.getByRole("option", { name: /ABC Trading LLC.*Customer$/ })).toBeVisible();
  await shot(page, "search-customer");
  await input.fill("zzzz nothing");
  await expect(page.getByRole("dialog")).toContainText("Nothing found for “zzzz nothing”.");
  // Pages are still found.
  await input.fill("balance sheet");
  await expect(page.getByRole("dialog")).not.toContainText("Nothing found");
});

test("Ctrl+K: records of the same name are separate choices, and a failed search says so", async ({ page }) => {
  const result = (key: string) => ({ id: `customers/${key}`, kind: "Customer", label: "Same Name", detail: "", path: `/customers?twin=${key}` });
  await page.route("**/api/businesses/*/search?q=*", (route) => (route.request().url().includes("broken") ? route.fulfill({ status: 500, body: "" }) : route.fulfill({ json: { results: [result("one"), result("two")] } })));
  await page.goto(`/b/${demoBusinessId()}/sales/invoices`);
  await page.keyboard.press("Control+k");
  const input = page.getByRole("combobox", { name: "Search" });
  await input.fill("zzzz broken");
  await expect(page.getByRole("dialog")).toContainText("Search did not answer. Try again.");
  await input.fill("Same Name");
  const twins = page.getByRole("option", { name: /^Same Name/ });
  await expect(twins).toHaveCount(2);
  await expect(twins.nth(0)).toHaveAttribute("aria-selected", "true");
  await input.press("ArrowDown");
  await expect(twins.nth(1)).toHaveAttribute("aria-selected", "true");
  await expect(twins.nth(0)).toHaveAttribute("aria-selected", "false");
  await input.press("Enter");
  await page.waitForURL(/twin=two/);
});

test("after Back, a report's dates are those of its figures", async ({ page }) => {
  const from = page.locator('input[name="dateFrom"]');
  const to = page.locator('input[name="dateTo"]');
  const period = page.getByRole("button", { name: /^Filter by date/ });
  const choose = async (name: string) => { await period.click(); await page.getByRole("button", { name, exact: true }).click(); };
  const showsAddress = async () => {
    const query = new URL(page.url()).searchParams;
    await expect(from).toHaveValue(query.get("dateFrom")!);
    await expect(to).toHaveValue(query.get("dateTo")!);
  };
  await page.goto(`/b/${demoBusinessId()}/reports/profit-loss?dateFrom=2025-01-15&dateTo=2025-02-20&basis=cash`);
  await expect(period).toContainText("15 Jan 2025");

  // A period with one click keeps the other filters.
  await choose("Last year");
  await expect(page).not.toHaveURL(/2025-01-15/);
  await expect(page).toHaveURL(/basis=cash/);
  await expect(period).toContainText("Last year");
  await showsAddress();
  await choose("Last month");
  await expect(period).toContainText("Last month");
  await showsAddress();
  await page.goBack();
  await expect(period).toContainText("Last year");
  await showsAddress();

  // Dates typed by hand and Apply.
  const lastYear = page.url();
  await period.click();
  await page.getByLabel("Period from").fill("2024-03-01");
  await page.getByLabel("Period to").fill("2024-03-31");
  await page.getByRole("dialog").getByRole("button", { name: "Apply", exact: true }).click();
  await expect(page).toHaveURL(/dateFrom=2024-03-01/);
  await page.goBack();
  await expect(page).toHaveURL(lastYear);
  await expect(period).toContainText("Last year");
  await showsAddress();
});
