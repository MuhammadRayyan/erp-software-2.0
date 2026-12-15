import { test, expect, type Page } from "@playwright/test";
import { demoBusinessId, openDemoBusiness } from "./helpers/session";

// Set CUSTOMER_CREDIT_SHOTS to a folder to save screenshots of each step.
const shotsDir = process.env.CUSTOMER_CREDIT_SHOTS;
async function shot(page: Page, name: string) {
  if (shotsDir) await page.screenshot({ path: `${shotsDir}/${name}.png`, fullPage: true });
}

/** An invoice of 6,000 paid 3,000 + 5,000: the second receipt keeps 2,000 as customer credit. */
async function overpaidCustomer() {
  const { getBusinessDb } = await import("../../src/core/db/business");
  const { getSystemSqlite } = await import("../../src/core/db/system");
  const { createCustomer } = await import("../../src/modules/customers/customer-service");
  const { createInvoice } = await import("../../src/modules/sales-invoices/invoice-service");
  const { createReceipt } = await import("../../src/modules/receipts/receipt-service");
  const businessId = demoBusinessId();
  const admin = (getSystemSqlite().prepare("SELECT id FROM user WHERE email = ?").get("admin@demo.local") as { id: string }).id;
  const { sqlite } = getBusinessDb(businessId, admin);
  const settings = sqlite.prepare("SELECT default_sales_account_id AS sales, default_bank_account_id AS bank FROM business_accounting_settings WHERE id = 'default'").get() as { sales: string; bank: string };
  const customerId = createCustomer(businessId, admin, { name: `Overpay ${Date.now()}`, defaultCurrencyCode: "AED" } as never) as unknown as string;
  const date = "2026-12-01";
  const invoiceId = createInvoice(businessId, admin, {
    customerId, invoiceDate: date, taxDate: date, dueDate: date,
    lines: [{ description: "Work", quantity: "1", unitPrice: "6000.00", salesAccountId: settings.sales, taxCodeId: "tax-out-of-scope" }],
  }, "post");
  createReceipt(businessId, admin, { customerId, date, bankAccountId: settings.bank, amount: "3000.00", allocations: [{ invoiceId, amount: "3000.00" }] });
  const receipt = createReceipt(businessId, admin, { customerId, date, bankAccountId: settings.bank, amount: "5000.00", allocations: [{ invoiceId, amount: "3000.00" }] });
  return { businessId, customerId, invoiceId, receiptId: receipt.id, receiptNumber: receipt.paymentNumber };
}

test.describe("Customer credit", () => {
  test.beforeEach(async ({ page }) => {
    await openDemoBusiness(page);
  });

  test("an overpayment shows on the customer, can be refunded, and an allocation can be removed", async ({ page }) => {
    test.setTimeout(120_000);
    const { businessId, customerId, invoiceId, receiptId, receiptNumber } = await overpaidCustomer();

    // The customer page lists the credit by source.
    await page.goto(`/b/${businessId}/customers/${customerId}?tab=credit`);
    const credit = page.getByRole("region", { name: "Customer credit" });
    await expect(credit).toContainText(receiptNumber);
    await expect(credit).toContainText("2,000.00");
    await shot(page, "01-customer-credit");

    // The receipt shows where its money went, with the unallocated part.
    await page.goto(`/b/${businessId}/sales/receipts/${receiptId}`);
    const allocations = page.getByRole("region", { name: "Allocations" });
    await expect(allocations).toContainText("Unallocated");
    await expect(allocations).toContainText("2,000.00");
    await shot(page, "02-receipt-allocations");

    // Refund 500 of it.
    await allocations.getByRole("button", { name: "Refund" }).click();
    const refundDialog = page.getByRole("dialog");
    await refundDialog.getByLabel(/^Amount/).fill("500");
    await shot(page, "03-refund-dialog");
    await refundDialog.getByRole("button", { name: "Post refund" }).click();
    await expect(allocations).toContainText(/Refund CRF-\d+/);
    await expect(allocations).toContainText("1,500.00");

    // Remove the allocation: the invoice opens again by 3,000.
    await allocations.getByRole("button", { name: "Remove" }).click();
    await expect(page.getByRole("alertdialog").or(page.getByRole("dialog"))).toContainText("opens again");
    await page.getByRole("button", { name: "Remove", exact: true }).last().click();
    await expect(allocations).toContainText("Removed from");
    await expect(allocations).toContainText("4,500.00");
    await shot(page, "04-allocation-removed");

    // The invoice offers the credit back.
    await page.goto(`/b/${businessId}/sales/invoices/${invoiceId}`);
    await expect(page.getByText("Customer credit available")).toBeVisible();
    await shot(page, "05-invoice-credit-banner");

    // The balance sheet shows customer credit balances as a liability.
    await page.goto(`/b/${businessId}/reports/balance-sheet`);
    await expect(page.getByRole("link", { name: "Customer credits" })).toBeVisible();
    await shot(page, "06-balance-sheet");
  });
});
