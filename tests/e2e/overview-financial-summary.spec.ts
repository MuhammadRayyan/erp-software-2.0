import { test, expect, type Locator } from "@playwright/test";
import { demoBusinessId, openDemoBusiness } from "./helpers/session";

/** "AED 1,234.56" / "-AED 60.00" / "—" in minor units. */
function toMinor(text: string) {
  const cleaned = text.replace(/[^\d.-]/g, "");
  if (!cleaned || cleaned === "-") return 0;
  return Math.round(Number(cleaned) * 100);
}

async function rowAmount(card: Locator, label: string) {
  const row = card.getByRole("link", { name: new RegExp(`^${label}(?:\\s|$)`) }).first();
  return toMinor((await row.locator("span").last().textContent()) ?? "");
}

test.describe("Overview financial summary", () => {
  test("balance sheet balances with the profit to date, P&L ends in net profit, amounts drill down", async ({ page }) => {
    await openDemoBusiness(page);
    const businessId = demoBusinessId();
    const balanceSheet = page.locator("section", { has: page.getByRole("heading", { name: "Balance sheet", exact: true }) });
    const profitLoss = page.locator("section", { has: page.getByRole("heading", { name: "Profit & loss", exact: true }) });
    await expect(page.getByText("No balance sheet activity yet.")).toHaveCount(0);
    await expect(page.getByText("No income or expense activity yet.")).toHaveCount(0);

    for (const heading of ["Assets", "Liabilities", "Equity"]) {
      await expect(balanceSheet.getByRole("heading", { name: heading, exact: true })).toBeVisible();
    }
    await expect(balanceSheet.getByRole("link", { name: /^Profit this year/ })).toBeVisible();
    // Zero-balance accounts are listed too (the demo never uses Fixed Assets).
    await expect(balanceSheet.getByRole("link", { name: /^Fixed Assets/ })).toContainText("—");
    const assets = await rowAmount(balanceSheet, "Total assets");
    const liabilities = await rowAmount(balanceSheet, "Total liabilities");
    const equity = await rowAmount(balanceSheet, "Total equity");
    expect(assets).toBe(liabilities + equity);

    for (const heading of ["Income", "Less: Expenses"]) {
      await expect(profitLoss.getByRole("heading", { name: heading, exact: true })).toBeVisible();
    }
    const netProfit = await rowAmount(profitLoss, "Net profit \\(loss\\)");
    const income = await rowAmount(profitLoss, "Total income");
    const expenses = await rowAmount(profitLoss, "Total expenses");
    const costOfSales = await profitLoss.getByRole("link", { name: /^Total cost of sales/ }).count()
      ? await rowAmount(profitLoss, "Total cost of sales")
      : 0;
    expect(netProfit).toBe(income - costOfSales - expenses);
    // Both open on this year.
    expect(await rowAmount(balanceSheet, "Profit this year")).toBe(netProfit);

    // With no end date the figures run to today, and so does every report they open.
    await expect(balanceSheet.getByRole("link", { name: /^Accounts Receivable/ }))
      .toHaveAttribute("href", new RegExp(`^/b/${businessId}/reports/accounts-receivable\\?asOf=\\d{4}-\\d{2}-\\d{2}$`));
    await expect(balanceSheet.getByRole("link", { name: /^VAT charged on sales/ })).toHaveAttribute("href", `/b/${businessId}/tax/vat`);
    await profitLoss.getByRole("link", { name: /^Net profit \(loss\)/ }).click();
    await expect(page).toHaveURL(new RegExp(`/b/${businessId}/reports/profit-loss\\?dateFrom=\\d{4}-\\d{2}-\\d{2}&dateTo=\\d{4}-\\d{2}-\\d{2}$`));
  });

  test("the period applies to the summary and the picker stays with it", async ({ page }) => {
    await openDemoBusiness(page);
    const businessId = demoBusinessId();
    const period = page.getByRole("button", { name: /^Filter by date/ });
    const quick = page.getByRole("radiogroup", { name: "Quick period" });
    await expect(quick.getByRole("radio", { name: "This year" })).toBeChecked();
    await period.click();
    await page.getByLabel("Period from").fill("2026-01-01");
    await page.getByLabel("Period to").fill("2026-01-31");
    await page.getByRole("button", { name: "Apply", exact: true }).click();
    await expect(page).toHaveURL(/from=2026-01-01/);
    await expect(page).toHaveURL(/to=2026-01-31/);
    await expect(page.getByText("As of 31 Jan 2026", { exact: true })).toBeVisible();
    await expect(page.locator("span", { hasText: /^1 Jan 2026 – 31 Jan 2026$/ }).last()).toBeVisible();
    const profitLoss = page.locator("section", { has: page.getByRole("heading", { name: "Profit & loss", exact: true }) });
    await expect(profitLoss.getByRole("link", { name: /^Net profit \(loss\)/ }))
      .toHaveAttribute("href", `/b/${businessId}/reports/profit-loss?dateFrom=2026-01-01&dateTo=2026-01-31`);
    // The choice is there on the next visit; back to this year for the other specs.
    await page.goto(`/b/${businessId}/overview`);
    await expect(page.getByText("As of 31 Jan 2026", { exact: true })).toBeVisible();
    // Typed dates are none of the quick ones.
    await expect(quick.getByRole("radio", { checked: true })).toHaveCount(0);
    await quick.getByRole("radio", { name: "Last month" }).click();
    await expect(page.getByText("As of 31 Jan 2026", { exact: true })).toHaveCount(0);
    await expect(quick.getByRole("radio", { name: "Last month" })).toBeChecked();
    await quick.getByRole("radio", { name: "This year" }).click();
    await expect(quick.getByRole("radio", { name: "This year" })).toBeChecked();
    await expect(page).toHaveURL(new RegExp(`from=${new Date().getFullYear()}-01-01`));
  });
});
