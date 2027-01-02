import { expect, test } from "@playwright/test";
import { login } from "./helpers/session";
import { businessDay } from "../support/business-day";

// Settings → Currencies has one switch. Off, as every business starts, no form
// offers a currency; a dollar invoice from before still says what it is in.

test("the switch hides currencies everywhere and brings them back; a dollar invoice keeps its own", async ({ page }) => {
  const { createBusiness } = await import("../../src/core/businesses/business-service");
  const { getSystemSqlite } = await import("../../src/core/db/system");
  const { createCustomer } = await import("../../src/modules/customers/customer-service");
  const { createInvoice } = await import("../../src/modules/sales-invoices/invoice-service");
  const { setOtherCurrencies } = await import("../../src/modules/currency/exchange-rate");
  const admin = getSystemSqlite().prepare("SELECT id FROM user WHERE email = ?").pluck().get("admin@demo.local") as string;
  const { id } = createBusiness({ name: `One currency ${Date.now()}`, country: "United Arab Emirates", currency: "AED", financialYearStartMonth: 1 }, admin);
  setOtherCurrencies(id, admin, true);
  const customerId = createCustomer(id, admin, { name: "Dollar Customer", isActive: true, defaultCurrencyCode: "USD" });
  const today = businessDay();
  const line = { itemId: "", description: "Works", quantity: "1", unitPrice: "100.00", taxCodeId: "tax-out-of-scope", projectId: "", discountType: "none", discountValue: "0", salesAccountId: "acct-sales-4000" };
  const invoice = createInvoice(id, admin, { customerId, invoiceDate: today, dueDate: today, currencyCode: "USD", lines: [line] } as never, "post");
  setOtherCurrencies(id, admin, false);

  await login(page);
  const currency = page.getByRole("combobox", { name: "Currency" });
  await page.goto(`/b/${id}/sales/invoices/new?customerId=${customerId}`);
  await expect(page.getByLabel("Line 1 unit price", { exact: true })).toBeVisible();
  await expect(currency).toHaveCount(0);
  await page.goto(`/b/${id}/banking/accounts/new`);
  await expect(page.getByLabel("Account name")).toBeVisible();
  await expect(currency).toHaveCount(0);
  await page.goto(`/b/${id}/sales/invoices/${invoice}/edit`);
  await expect(currency).toContainText("USD");

  await page.goto(`/b/${id}/settings/currencies`);
  const toggle = page.getByRole("switch", { name: "Other currencies" });
  await expect(page.getByRole("tab", { name: "Exchange rates" })).toHaveCount(0);
  await toggle.click();
  await expect(page.getByRole("tab", { name: "Exchange rates" })).toBeVisible();
  await page.goto(`/b/${id}/sales/invoices/new?customerId=${customerId}`);
  await expect(currency).toContainText("USD");
});
