import { test, expect, type Page } from "@playwright/test";
import { saveDraftThen } from "./helpers/document-actions";
import { demoBusinessId, openDemoBusiness } from "./helpers/session";

// Cancel a posted invoice, credit a part of it and give the money back, and
// delivery notes linked from the invoice. SHOTS=<dir> saves a screenshot of each step.

async function shot(page: Page, name: string) {
  if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/${name}.png`, fullPage: true });
}
const date = new Date(Date.now() - 86_400_000).toISOString().slice(0, 10);

async function services() {
  const { getBusinessDb } = await import("../../src/core/db/business");
  const { getSystemSqlite } = await import("../../src/core/db/system");
  const { createCustomer } = await import("../../src/modules/customers/customer-service");
  const { createSupplier } = await import("../../src/modules/suppliers/supplier-service");
  const { createInvoice } = await import("../../src/modules/sales-invoices/invoice-service");
  const { createReceipt } = await import("../../src/modules/receipts/receipt-service");
  const { savePurchaseInvoice } = await import("../../src/modules/purchase-invoices/purchase-invoice-service");
  const { createSupplierPayment } = await import("../../src/modules/supplier-payments/supplier-payment-service");
  const { saveDeliveryNote } = await import("../../src/modules/inventory/delivery-note-service");
  const { cancelOrCorrectInvoice } = await import("../../src/modules/documents/engine/cancel-or-correct");
  const businessId = demoBusinessId();
  const admin = (getSystemSqlite().prepare("SELECT id FROM user WHERE email = ?").get("admin@demo.local") as { id: string }).id;
  const { sqlite } = getBusinessDb(businessId, admin);
  const { sales, bank } = sqlite.prepare("SELECT default_sales_account_id AS sales, default_bank_account_id AS bank FROM business_accounting_settings WHERE id = 'default'").get() as { sales: string; bank: string };
  const expense = sqlite.prepare("SELECT id FROM accounts WHERE type = 'expense' AND is_active = 1 LIMIT 1").pluck().get() as string;
  const idOf = (value: unknown) => (typeof value === "string" ? value : (value as { id: string }).id);
  const stamp = Date.now();
  const customerId = idOf(createCustomer(businessId, admin, { name: `Cancel Customer ${stamp}`, defaultCurrencyCode: "AED" } as never));
  const supplierId = idOf(createSupplier(businessId, admin, { name: `Cancel Supplier ${stamp}`, defaultCurrencyCode: "AED" } as never));
  return {
    base: `/b/${businessId}`,
    customerName: `Cancel Customer ${stamp}`,
    invoice: () => createInvoice(businessId, admin, { customerId, invoiceDate: date, taxDate: date, dueDate: date, lines: [{ description: "AC maintenance", quantity: "1", unitPrice: "1000.00", salesAccountId: sales, taxCodeId: "tax-uae-vat-5" }] } as never, "post"),
    receipt: (invoiceId: string) => createReceipt(businessId, admin, { customerId, date, bankAccountId: bank, amount: "1050.00", allocations: [{ invoiceId, amount: "1050.00" }] }),
    bill: () => idOf(savePurchaseInvoice(businessId, admin, { supplierId, supplierInvoiceNumber: `B-${stamp}`, invoiceDate: date, dueDate: date, lines: [{ description: "Cables", quantity: "1", unitPrice: "500.00", expenseAccountId: expense, taxCodeId: "tax-uae-vat-5" }] } as never, "post")),
    payment: (billId: string) => createSupplierPayment(businessId, admin, { supplierId, date, bankAccountId: bank, amount: "525.00", allocations: [{ invoiceId: billId, amount: "525.00" }] } as never),
    /** The account of the money recorded last. */
    lastAccount: (table: string) => sqlite.prepare(`SELECT ba.name FROM ${table} m INNER JOIN bank_accounts ba ON ba.ledger_account_id = m.bank_account_id ORDER BY m.rowid DESC LIMIT 1`).pluck().get(),
    cancelWithNote: (id: string) => {
      cancelOrCorrectInvoice(businessId, admin, "sales", id, { choice: "cancel", way: "note", reason: "Not needed" });
      return sqlite.prepare("SELECT invoice_number FROM sales_invoices WHERE id = ?").pluck().get(id) as string;
    },
    note: (n: number) => idOf(saveDeliveryNote(businessId, admin, { customerId, date, updatesStock: false, lines: [{ description: `Visit ${n}`, quantity: "1" }] } as never, "post")),
  };
}

async function openDialog(page: Page, item = "Cancel") {
  await page.getByRole("button", { name: /^More/ }).first().click();
  await page.getByRole("menuitem", { name: item, exact: true }).click();
  const dialog = page.getByRole("dialog");
  await expect(dialog.getByRole("heading")).toContainText(/^Cancel|corrected copy/);
  await expect(dialog.getByLabel("Loading")).toHaveCount(0);
  return dialog;
}

test.describe("Cancel, credit note and refund", () => {
  test.beforeEach(async ({ page }) => { await openDemoBusiness(page); });

  test("an unpaid invoice asks whether the customer has it, and is voided when not", async ({ page }) => {
    const s = await services();
    await page.goto(`${s.base}/sales/invoices/${s.invoice()}`);
    const dialog = await openDialog(page);
    await expect(dialog.getByText("Does the customer have this invoice?")).toBeVisible();
    await shot(page, "cancel-unpaid");
    const question = dialog.getByRole("radiogroup", { name: "Does the customer have this invoice?" }).or(dialog.getByRole("group", { name: "Does the customer have this invoice?" }));
    await question.getByText("Yes", { exact: true }).click();
    await expect(dialog).toContainText("A credit note for the full AED 1,050.00 is issued");
    await dialog.getByRole("button", { name: "Cancel with credit note" }).click();
    await expect(dialog.getByText("Enter a reason.")).toBeVisible();
    await dialog.getByLabel("Reason").fill("Job cancelled");
    await question.getByText("No", { exact: true }).click();
    await expect(dialog).toContainText("is cancelled");
    await dialog.getByRole("button", { name: "Cancel invoice" }).click();
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await expect(page.getByText("Cancelled", { exact: true }).first()).toBeVisible();
  });

  test("a paid invoice gets a credit note, where its money is refunded, and then a corrected copy", async ({ page }) => {
    test.setTimeout(120_000);
    const s = await services();
    const id = s.invoice();
    s.receipt(id);
    await page.goto(`${s.base}/sales/invoices/${id}`);
    const number = (await page.locator("h1.page-title").textContent())!.trim();
    let dialog = await openDialog(page);
    await expect(dialog).toContainText("receipts or credit are applied to it");
    await expect(dialog.getByText("Does the customer have this invoice?")).toHaveCount(0);
    await shot(page, "cancel-paid");
    await dialog.getByLabel("Reason").fill("Ordered twice");
    await dialog.getByRole("button", { name: "Cancel with credit note" }).click();
    // The credit note opens, because its money is unused.
    await page.waitForURL(/\/sales\/credit-notes\/[0-9a-f-]{36}/);
    await expect(page.getByRole("button", { name: "Refund", exact: true })).toBeVisible();
    await shot(page, "cancel-credit-note");
    await page.getByRole("button", { name: "Refund", exact: true }).click();
    await page.getByRole("dialog").getByRole("button", { name: "Refund", exact: true }).click();
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Refund", exact: true })).toHaveCount(0);

    await page.goto(`${s.base}/sales/invoices/${id}`);
    await expect(page.getByText(/^Cancelled with credit note/)).toContainText("paid back on");
    await shot(page, "cancelled-invoice");
    await page.getByRole("button", { name: /^More/ }).first().click();
    for (const name of ["Cancel", "Credit note"]) await expect(page.getByRole("menuitem", { name, exact: true })).toHaveCount(0);
    await page.keyboard.press("Escape");
    dialog = await openDialog(page, "Make a corrected copy");
    await shot(page, "cancelled-copy-only");
    await dialog.getByLabel("Reason").fill("Wrong price");
    await dialog.getByRole("button", { name: "Make a corrected copy" }).click();
    await page.waitForURL((url) => /\/sales\/invoices\/[0-9a-f-]{36}/.test(url.pathname) && url.pathname.endsWith("/edit") && !url.pathname.includes(id));
    // Its form opens; Cancel there leads to the copy's own page.
    await page.getByRole("link", { name: "Cancel", exact: true }).click();
    await expect(page.getByText(/^Corrects /)).toBeVisible();
    await expect(page.getByRole("link", { name: number })).toBeVisible();
    await shot(page, "corrected-copy");
  });

  test("goods that came back: the credit note opens filled in from the invoice, and the money is refunded from it", async ({ page }) => {
    const s = await services();
    const id = s.invoice();
    s.receipt(id);
    await page.goto(`${s.base}/sales/invoices/${id}`);
    await page.getByRole("button", { name: /^More/ }).first().click();
    await page.getByRole("menuitem", { name: "Credit note", exact: true }).click();
    await page.waitForURL(/\/sales\/credit-notes\/new\?invoiceId=/);
    await expect(page.getByLabel("Line 1 description")).toHaveValue("AC maintenance");
    await page.getByLabel("Line 1 quantity").fill("0.5");
    await page.getByRole("combobox", { name: "Reason" }).click();
    await page.getByRole("option").first().click();
    await shot(page, "goods-back");
    await saveDraftThen(page, "Post credit note");
    await expect(page.getByText(/525\.00/).first()).toBeVisible();
    await expect(page.getByRole("button", { name: "Refund", exact: true })).toBeVisible();
  });

  test("a paid bill is voided and its payment stays as credit", async ({ page }) => {
    const s = await services();
    const id = s.bill();
    s.payment(id);
    await page.goto(`${s.base}/purchases/invoices/${id}`);
    const dialog = await openDialog(page);
    await expect(dialog).toContainText("525.00 is unused afterwards");
    await shot(page, "cancel-paid-bill");
    await dialog.getByRole("button", { name: "Cancel invoice" }).click();
    await expect(page.getByRole("dialog")).toHaveCount(0);
    // Its payment opens, with the money that is unused now.
    await page.waitForURL(/\/purchases\/payments\/[0-9a-f-]{36}/);
    await expect(page.getByRole("button", { name: "Refund", exact: true })).toBeVisible();
  });

  test("delivery notes are added to an invoice together and taken off again", async ({ page }) => {
    test.setTimeout(120_000);
    const s = await services();
    for (const n of [1, 2, 3, 4]) s.note(n);
    await page.goto(`${s.base}/sales/invoices/${s.invoice()}`);
    await page.getByRole("button", { name: /^More/ }).first().click();
    await shot(page, "invoice-more-menu");
    await page.getByRole("menuitem", { name: "Add delivery notes" }).click();
    const dialog = page.getByRole("dialog");
    await expect(dialog.getByRole("checkbox")).toHaveCount(4);
    for (const box of await dialog.getByRole("checkbox").all()) await box.click();
    await shot(page, "add-delivery-notes");
    await dialog.getByRole("button", { name: "Save" }).click();
    await expect(dialog).toHaveCount(0);
    await page.getByRole("tab", { name: "Details", exact: true }).click();
    const linked = page.getByRole("region", { name: "Delivery notes", exact: true });
    await expect(linked.locator("tbody tr")).toHaveCount(4);
    await shot(page, "linked-delivery-notes");
    await linked.getByRole("button", { name: /^Remove / }).first().click();
    await page.getByRole("button", { name: "Remove", exact: true }).last().click();
    await expect(linked.locator("tbody tr")).toHaveCount(3);
  });

  test("money recorded beside an invoice goes to the account that was chosen", async ({ page }) => {
    const s = await services();
    for (const side of [
      { path: `/sales/invoices/${s.invoice()}`, button: "Record receipt", field: "Paid into", table: "receipts", post: "Post receipt" },
      { path: `/purchases/invoices/${s.bill()}`, button: "Record payment", field: "Paid from", table: "supplier_payments", post: "Post payment" },
    ]) {
      await page.goto(`${s.base}${side.path}`);
      await page.getByRole("button", { name: side.button }).click();
      const sheet = page.getByRole("dialog");
      await sheet.getByRole("combobox", { name: side.field }).click();
      await page.getByRole("option", { name: "Petty Cash" }).click();
      await expect(sheet.getByRole("combobox", { name: side.field })).toContainText("Petty Cash");
      await sheet.getByRole("button", { name: side.post }).click();
      await expect(page.getByRole("dialog")).toHaveCount(0);
      expect(s.lastAccount(side.table)).toBe("Petty Cash");
    }
  });

  test("the row of an invoice cancelled with a credit note offers what its page offers", async ({ page }) => {
    const s = await services();
    const id = s.invoice();
    const number = s.cancelWithNote(id);
    await page.goto(`${s.base}/sales/invoices?q=${number}`);
    await page.getByRole("button", { name: `Actions for ${number}` }).click();
    await expect(page.getByRole("menuitem", { name: "Make a corrected copy" })).toBeVisible();
    for (const name of ["Edit", "Email", "Credit note", "Cancel"]) await expect(page.getByRole("menuitem", { name, exact: true })).toHaveCount(0);
    await page.goto(`${s.base}/sales/invoices/${id}?composeEmail=1`);
    await expect(page.getByText(`${number} is cancelled with a credit note. Email the credit note instead.`)).toBeVisible();
    await expect(page).not.toHaveURL(/composeEmail/);
  });

  test("an amount typed while the invoices are on their way still pays the oldest one, and a failed read can be tried again", async ({ page }) => {
    const s = await services();
    s.invoice();
    await page.goto(`${s.base}/sales/receipts/new`);
    let refuse = true;
    await page.route("**/sales/receipts/new**", async (route) => {
      if (route.request().method() !== "POST") return route.continue();
      if (refuse) return route.abort();
      await new Promise((resolve) => setTimeout(resolve, 1500));
      await route.continue();
    });
    const customer = page.getByLabel(/^Customer\*?$/);
    await customer.click();
    await page.locator("[cmdk-input]:visible").fill(s.customerName);
    await page.locator("[cmdk-item]:visible", { hasText: s.customerName }).first().click();
    await expect(page.getByRole("button", { name: "Try again" })).toBeVisible();
    await expect(page.getByRole("button", { name: "Post receipt" })).toBeDisabled();
    refuse = false;
    await page.getByRole("button", { name: "Try again" }).click();
    await page.getByLabel(/^Amount received/).fill("500.00");
    await expect(page.getByLabel(/^For this invoice: /).first()).toHaveValue("500.00");
    await expect(page.getByLabel(/^Amount received/)).toHaveValue("500.00");
    await expect(page.getByRole("button", { name: "Post receipt" })).toBeEnabled();
  });
});
