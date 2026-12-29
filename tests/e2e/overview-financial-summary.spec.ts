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
    // All time: this year's profit and that of earlier years, when there is any.
    const earlier = await balanceSheet.getByRole("link", { name: /^Profit of earlier years/ }).count() ? await rowAmount(balanceSheet, "Profit of earlier years") : 0;
    expect(await rowAmount(balanceSheet, "Profit this year") + earlier).toBe(netProfit);

    // With no end date the figures run to today, and so does every report they open.
    await expect(balanceSheet.getByRole("link", { name: /^Accounts Receivable/ }))
      .toHaveAttribute("href", new RegExp(`^/b/${businessId}/reports/accounts-receivable\\?asOf=\\d{4}-\\d{2}-\\d{2}$`));
    await expect(balanceSheet.getByRole("link", { name: /^VAT Payable/ })).toHaveAttribute("href", `/b/${businessId}/tax/vat`);
    await profitLoss.getByRole("link", { name: /^Net profit \(loss\)/ }).click();
    await expect(page).toHaveURL(new RegExp(`/b/${businessId}/reports/profit-loss\\?dateTo=\\d{4}-\\d{2}-\\d{2}$`));
  });

  test("the period applies to the summary and the picker stays with it", async ({ page }) => {
    await openDemoBusiness(page);
    const businessId = demoBusinessId();
    // Typed again if the page was not ready for the first time.
    await expect(async () => {
      await page.getByLabel("Period from").fill("");
      await page.getByLabel("Period from").fill("2026-01-01");
      await expect(page).toHaveURL(/from=2026-01-01/, { timeout: 3000 });
    }).toPass({ timeout: 20_000 });
    await page.getByLabel("Period to").fill("2026-01-31");
    await expect(page).toHaveURL(/to=2026-01-31/);
    await expect(page.getByText("As of 31 Jan 2026", { exact: true })).toBeVisible();
    await expect(page.getByText("1 Jan 2026 – 31 Jan 2026", { exact: true })).toBeVisible();
    const profitLoss = page.locator("section", { has: page.getByRole("heading", { name: "Profit & loss", exact: true }) });
    await expect(profitLoss.getByRole("link", { name: /^Net profit \(loss\)/ }))
      .toHaveAttribute("href", `/b/${businessId}/reports/profit-loss?dateFrom=2026-01-01&dateTo=2026-01-31`);
    // Back to all time so other specs see the default range.
    await page.getByRole("radio", { name: "All time" }).click();
    await expect(page).not.toHaveURL(/from=/);
    await expect(profitLoss.getByText("All time", { exact: true })).toBeVisible();
  });
});
