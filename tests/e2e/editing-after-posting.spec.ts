import { test, expect, type Page } from "@playwright/test";
import { demoBusinessId, openDemoBusiness } from "./helpers/session";

// Editing after posting: the one question of an emailed invoice, a paid one
// that is lowered, and a receipt the bank took back.

const day = (offset: number) => new Date(Date.now() + offset * 86_400_000).toISOString().slice(0, 10);

async function services() {
  const { getBusinessDb } = await import("../../src/core/db/business");
  const { getSystemSqlite } = await import("../../src/core/db/system");
  const { createCustomer } = await import("../../src/modules/customers/customer-service");
  const { createInvoice } = await import("../../src/modules/sales-invoices/invoice-service");
  const { createReceipt } = await import("../../src/modules/receipts/receipt-service");
  const businessId = demoBusinessId();
  const admin = (getSystemSqlite().prepare("SELECT id FROM user WHERE email = ?").get("admin@demo.local") as { id: string }).id;
  const { sqlite } = getBusinessDb(businessId, admin);
  const { sales, bank } = sqlite.prepare("SELECT default_sales_account_id AS sales, default_bank_account_id AS bank FROM business_accounting_settings WHERE id = 'default'").get() as { sales: string; bank: string };
  const customer = createCustomer(businessId, admin, { name: `Editing Customer ${Date.now()}`, defaultCurrencyCode: "AED" } as never) as unknown;
  const customerId = typeof customer === "string" ? customer : (customer as { id: string }).id;
  return {
    base: `/b/${businessId}`,
    invoice: () => createInvoice(businessId, admin, { customerId, invoiceDate: day(-1), dueDate: day(20), lines: [{ description: "AC maintenance", quantity: "1", unitPrice: "1000.00", salesAccountId: sales, taxCodeId: "tax-uae-vat-5-sales" }] } as never, "post") as string,
    receipt: (invoiceId: string) => createReceipt(businessId, admin, { customerId, date: day(-1), bankAccountId: bank, amount: "1050.00", allocations: [{ invoiceId, amount: "1050.00" }] } as never).id,
    emailed: (invoiceId: string) => sqlite.prepare("INSERT INTO sent_emails (id, message_id, from_address, to_addresses, subject, body_html, body_text, status, related_entity_type, related_entity_id, created_by, created_at) VALUES (?, 'm', 'a@example.com', 'd@example.com', 's', '', '', 'sent', 'sales_invoice', ?, ?, ?)").run(`mail-${invoiceId}`, invoiceId, admin, new Date().toISOString()),
    total: (invoiceId: string) => sqlite.prepare("SELECT total_minor FROM sales_invoices WHERE id = ?").pluck().get(invoiceId),
    copyOf: (invoiceId: string) => sqlite.prepare("SELECT total_minor FROM sales_invoices WHERE replaces_invoice_id = ? AND document_status = 'draft'").pluck().get(invoiceId),
  };
}

async function changePrice(page: Page, base: string, id: string, price: string) {
  await page.goto(`${base}/sales/invoices/${id}/edit`);
  // Typed again when the page was still starting.
  await expect(async () => { await page.getByLabel("Line 1 unit price").fill(price); await expect(page.getByLabel("Line 1 unit price")).toHaveValue(price, { timeout: 1_000 }); }).toPass();
  await page.getByRole("button", { name: "Save changes" }).first().click();
}

test.describe("Editing after posting", () => {
  test.beforeEach(async ({ page }) => { await openDemoBusiness(page); });

  test("an emailed invoice asks once: just change it, or a credit note and a corrected copy", async ({ page }) => {
    const s = await services();
    const id = s.invoice();
    s.emailed(id);
    await changePrice(page, s.base, id, "900");
    const dialog = page.getByRole("alertdialog");
    await expect(dialog).toContainText("The customer already has this invoice");
    await page.keyboard.press("Escape");
    await expect(dialog).toHaveCount(0);
    expect(s.total(id)).toBe(105_000);
    await page.getByRole("button", { name: "Save changes" }).first().click();
    await dialog.getByRole("button", { name: "Just change it and email it again" }).click();
    await expect(page).toHaveURL(new RegExp(`/sales/invoices/${id}`));
    expect(s.total(id)).toBe(94_500);

    await changePrice(page, s.base, id, "800");
    await dialog.getByRole("button", { name: "Correct it with a credit note" }).click();
    await expect(page.getByText(/issued. Check the corrected invoice and post it/)).toBeVisible();
    expect(s.total(id)).toBe(94_500);
    expect(s.copyOf(id)).toBe(84_000);
  });

  test("a paid invoice is lowered, and its receipt comes back from the bank", async ({ page }) => {
    const s = await services();
    const id = s.invoice();
    const receipt = s.receipt(id);
    await changePrice(page, s.base, id, "800");
    await expect(page.getByText(/AED 210.00 is unused now/)).toBeVisible();

    await page.goto(`${s.base}/sales/receipts/${receipt}`);
    await page.getByRole("button", { name: /^More/ }).first().click();
    await page.getByRole("menuitem", { name: "Came back from the bank" }).click();
    const dialog = page.getByRole("alertdialog");
    await expect(dialog.getByLabel("Came back on")).toHaveValue(/^\d{1,2} [A-Z][a-z]{2} \d{4}$/);
    await dialog.getByRole("button", { name: "Save" }).click();
    await expect(page.getByText(/It came back on/)).toBeVisible();
    await expect(page.getByText("Cancelled", { exact: true }).first()).toBeVisible();
  });
});
