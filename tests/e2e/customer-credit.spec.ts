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

  test("unused money: on the customer, refunded, taken off an invoice and put back in one step", async ({ page }) => {
    test.setTimeout(120_000);
    const { businessId, customerId, invoiceId, receiptId, receiptNumber } = await overpaidCustomer();

    // The Credits tab of the customer: each receipt or note with what is left of it.
    await page.goto(`/b/${businessId}/customers/${customerId}?tab=credits`);
    const figures = page.getByRole("region", { name: "Customer accounting summary" });
    await expect(figures).toContainText(/Owes you\s*AED\s0\.00/);
    await expect(figures).not.toContainText("Unused");
    const credit = page.getByRole("region", { name: "Credits" });
    await expect(credit).toContainText(receiptNumber);
    await expect(credit).toContainText("2,000.00");
    await shot(page, "01-customer-unused");

    // The receipt says what is left on top; where the money went stands in Details.
    await page.goto(`/b/${businessId}/sales/receipts/${receiptId}`);
    const unused = page.getByRole("region", { name: "Unused" });
    await expect(unused).toContainText("2,000.00");
    await shot(page, "02-receipt");

    // Refund 500 of it.
    await unused.getByRole("button", { name: "Refund" }).click();
    const refundDialog = page.getByRole("dialog");
    await refundDialog.getByLabel(/^Amount/).fill("500");
    await refundDialog.getByRole("button", { name: "Refund", exact: true }).click();
    await expect(unused).toContainText("1,500.00");
    await page.getByRole("tab", { name: "Details" }).click();
    await expect(page.getByRole("region", { name: "Used for" })).toContainText(/Refund PAY-\d+/);
    await shot(page, "03-receipt-details");

    // The refund is in the way of deleting it: named and linked, without a button that would be refused.
    await page.getByRole("button", { name: "More actions" }).click();
    await page.getByRole("menuitem", { name: "Delete" }).click();
    const refusal = page.getByRole("alertdialog").or(page.getByRole("dialog"));
    await expect(refusal).toContainText("Delete the refund first");
    await expect(refusal.getByRole("link", { name: /^PAY-/ })).toBeVisible();
    await expect(refusal.getByRole("button", { name: "Delete" })).toHaveCount(0);
    await shot(page, "04-delete-refused");
    await refusal.getByRole("button", { name: "Close" }).first().click();

    // The invoice lists what paid it, each with Remove.
    await page.goto(`/b/${businessId}/sales/invoices/${invoiceId}`);
    await page.getByRole("tab", { name: "Details" }).click();
    const paidWith = page.getByRole("region", { name: "Paid with" });
    await expect(paidWith.getByRole("row")).toHaveCount(3);
    await paidWith.getByRole("button", { name: new RegExp(`^Remove ${receiptNumber} `) }).click();
    await expect(page.getByRole("alertdialog").or(page.getByRole("dialog"))).toContainText("opens again");
    await page.getByRole("button", { name: "Remove", exact: true }).last().click();
    await expect(paidWith.getByRole("row")).toHaveCount(2);

    // Everything unused goes on it with one click, and Undo takes it off again.
    await expect(page.getByText(/has AED\s4,500\.00 unused/)).toBeVisible();
    await shot(page, "05-invoice-unused");
    await page.getByRole("button", { name: "Use it here" }).click();
    await expect(page.getByText(new RegExp(`AED\\s3,000\\.00 of ${receiptNumber} used on INV-`))).toBeVisible();
    await expect(paidWith).toContainText(receiptNumber);
    await shot(page, "06-used");
    await page.getByRole("button", { name: "Undo" }).click();
    await expect(page.getByRole("button", { name: "Use it here" })).toBeVisible();
    await expect(paidWith).not.toContainText(receiptNumber);

    // The balance sheet shows customer credit balances as a liability.
    await page.goto(`/b/${businessId}/reports/balance-sheet`);
    await expect(page.getByRole("link", { name: "Customer credits" })).toBeVisible();
  });

  test("Record receipt takes more than is due, and the menu of its row does what its page does", async ({ page }) => {
    const { businessId, invoiceId, receiptId, receiptNumber } = await overpaidCustomer();
    await page.goto(`/b/${businessId}/sales/receipts?q=${receiptNumber}`);
    await page.getByRole("button", { name: `Actions for ${receiptNumber}` }).click();
    await expect(page.getByRole("menuitem")).toHaveText([/Edit/, /Email/, /Download PDF/, /Came back from the bank/, /Delete/]);
    await shot(page, "07-row-menu");
    await page.getByRole("menuitem", { name: "Delete" }).click();
    await page.getByRole("button", { name: "Delete", exact: true }).last().click();
    await expect(page.getByText("Receipt deleted")).toBeVisible();
    expect((await page.request.get(`/b/${businessId}/sales/receipts/${receiptId}`)).status()).toBe(404);

    await page.goto(`/b/${businessId}/sales/invoices/${invoiceId}`);
    await page.getByRole("button", { name: "Record receipt" }).click();
    const sheet = page.getByRole("dialog");
    await sheet.getByLabel(/^Amount/).fill("3250");
    await expect(sheet).toContainText(/AED\s250\.00 more than is due\. It stays unused with Overpay/);
    await shot(page, "08-more-than-due");
    await sheet.getByRole("button", { name: "Post receipt" }).click();
    await expect(sheet).toBeHidden();
    await expect(page.getByText(/^Paid$/i).first()).toBeVisible();
  });
});
