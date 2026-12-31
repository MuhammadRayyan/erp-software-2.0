import { test, expect, type Page } from "@playwright/test";
import { selectComboboxOption } from "./helpers/combobox";
import { demoBusinessId, openDemoBusiness } from "./helpers/session";

// One form and one list for all money in and out: a refund from a supplier
// under Receipts, one to a customer under Payments, other money by name.
// SHOTS=<dir> saves a screenshot of each step.

async function shot(page: Page, name: string) {
  if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/${name}.png`, fullPage: true });
}
const date = "2026-12-10";

/** A supplier paid 800 for a bill of 525 and with a debit note of 100, and a customer who paid 1,300 for an invoice of 1,050. */
async function overpaid() {
  const { getBusinessDb } = await import("../../src/core/db/business");
  const { getSystemSqlite } = await import("../../src/core/db/system");
  const { createCustomer } = await import("../../src/modules/customers/customer-service");
  const { createSupplier } = await import("../../src/modules/suppliers/supplier-service");
  const { createInvoice } = await import("../../src/modules/sales-invoices/invoice-service");
  const { createReceipt } = await import("../../src/modules/receipts/receipt-service");
  const { savePurchaseInvoice } = await import("../../src/modules/purchase-invoices/purchase-invoice-service");
  const { createSupplierPayment } = await import("../../src/modules/supplier-payments/supplier-payment-service");
  const { saveDebitNote } = await import("../../src/modules/debit-notes/debit-note-service");
  const businessId = demoBusinessId();
  const admin = (getSystemSqlite().prepare("SELECT id FROM user WHERE email = ?").get("admin@demo.local") as { id: string }).id;
  const { sqlite } = getBusinessDb(businessId, admin);
  const { sales, bank } = sqlite.prepare("SELECT default_sales_account_id AS sales, default_bank_account_id AS bank FROM business_accounting_settings WHERE id = 'default'").get() as { sales: string; bank: string };
  const expense = sqlite.prepare("SELECT id FROM accounts WHERE type = 'expense' AND is_active = 1 LIMIT 1").pluck().get() as string;
  const idOf = (value: unknown) => (typeof value === "string" ? value : (value as { id: string }).id);
  const stamp = Date.now();
  const customer = { id: idOf(createCustomer(businessId, admin, { name: `Refund Customer ${stamp}`, defaultCurrencyCode: "AED" } as never)), name: `Refund Customer ${stamp}` };
  const supplier = { id: idOf(createSupplier(businessId, admin, { name: `Refund Supplier ${stamp}`, defaultCurrencyCode: "AED" } as never)), name: `Refund Supplier ${stamp}` };
  const invoiceId = createInvoice(businessId, admin, {
    customerId: customer.id, invoiceDate: date, taxDate: date, dueDate: date,
    lines: [{ description: "Work", quantity: "1", unitPrice: "1000.00", salesAccountId: sales, taxCodeId: "tax-uae-vat-5" }],
  } as never, "post");
  createReceipt(businessId, admin, { customerId: customer.id, date, bankAccountId: bank, amount: "1300.00", allocations: [{ invoiceId, amount: "1050.00" }] });
  const billId = idOf(savePurchaseInvoice(businessId, admin, {
    supplierId: supplier.id, supplierInvoiceNumber: `S-${stamp}`, invoiceDate: date, dueDate: date,
    lines: [{ description: "Cables", quantity: "1", unitPrice: "500.00", expenseAccountId: expense, taxCodeId: "tax-uae-vat-5" }],
  } as never, "post"));
  createSupplierPayment(businessId, admin, { supplierId: supplier.id, date, bankAccountId: bank, amount: "800.00", allocations: [{ invoiceId: billId, amount: "525.00" }] } as never);
  saveDebitNote(businessId, admin, {
    supplierId: supplier.id, date: "2026-12-11", purchaseInvoiceId: "", reason: "Rebate",
    lines: [{ description: "Rebate", quantity: "1", unitPrice: "100.00", expenseAccountId: expense, taxCodeId: "tax-no-vat" }],
  } as never, "post");
  return { businessId, customer, supplier };
}

const kinds = (page: Page, label: string) => page.getByRole("radiogroup", { name: label }).or(page.getByRole("group", { name: label }));
const kind = (page: Page, label: string, name: string) => kinds(page, label).getByText(name, { exact: true });

test.describe("Money in and out", () => {
  test.beforeEach(async ({ page }) => { await openDemoBusiness(page); });

  test("a supplier sends money back: Receipts takes it from two credits, lists it and prints it", async ({ page }) => {
    test.setTimeout(120_000);
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));
    const { businessId, supplier } = await overpaid();
    const base = `/b/${businessId}`;

    await page.goto(`${base}/sales/receipts/new`);
    await expect(page.getByLabel("Customer", { exact: false }).first()).toBeVisible();
    await page.getByLabel("Reference", { exact: true }).fill("TT-778");
    await page.getByLabel(/^Amount received/).fill("300");
    await shot(page, "receipt-kinds");
    await kind(page, "Received from", "Supplier").click();
    await expect(page).toHaveURL(/from=supplier/);
    // What was typed comes along, without a question about unsaved changes.
    await expect(page.getByLabel(/^Amount received/)).toHaveValue("300");
    await expect(page.getByLabel("Reference", { exact: true })).toHaveValue("TT-778");

    await selectComboboxOption(page, page.locator("#supplierId"), supplier.name);
    const payment = page.getByLabel(/^Amount to refund: PAY-/);
    const note = page.getByLabel(/^Amount to refund: DN-/);
    // Oldest first: the 275.00 left of the payment, then the debit note.
    await expect(payment).toHaveValue("275.00");
    await expect(note).toHaveValue("25.00");
    await shot(page, "supplier-refund-form");
    await note.fill("100");
    await expect(page.getByLabel(/^Amount received/)).toHaveValue("375.00");
    await page.getByLabel(/^Amount received/).fill("400");
    await expect(page.getByText(`is more than ${supplier.name} owes you.`)).toBeVisible();
    await shot(page, "supplier-refund-too-much");
    await expect(page.getByRole("button", { name: "Post refund" })).toBeDisabled();
    await page.getByLabel(/^Amount received/).fill("375");
    await page.getByRole("button", { name: "Post refund" }).click();

    await page.waitForURL(/\/purchases\/refunds\/[0-9a-f-]{36}/);
    await expect(page.locator("h1.page-title")).toHaveText(`Refund from ${supplier.name}`);
    const number = (await page.getByText(/SRF-\d+/).first().textContent())!.match(/SRF-\d+/)![0];
    await expect(page.getByText("AED 375.00").first()).toBeVisible();
    await shot(page, "supplier-refund-page");
    await page.getByRole("tab", { name: "Details", exact: true }).click();
    await shot(page, "supplier-refund-details");

    await page.goto(`${base}/sales/receipts?q=${number}`);
    const row = page.locator("tbody tr", { hasText: number });
    await expect(row).toContainText(supplier.name);
    await shot(page, "receipts-list");
    await row.getByRole("link", { name: supplier.name }).click();
    await page.waitForURL(/\/purchases\/refunds\//);
    expect(errors).toEqual([]);
  });

  test("money back to a customer from Payments, edited and voided", async ({ page }) => {
    test.setTimeout(120_000);
    const { businessId, customer } = await overpaid();
    const base = `/b/${businessId}`;
    await page.goto(`${base}/purchases/payments/new?to=customer`);
    await selectComboboxOption(page, page.locator("#customerId"), customer.name);
    const line = page.getByLabel(/^Amount to refund: REC-/);
    await line.fill("250");
    await expect(page.getByLabel(/^Amount paid/)).toHaveValue("250.00");
    await shot(page, "customer-refund-form");
    await page.getByRole("button", { name: "Post refund" }).click();
    await page.waitForURL(/\/sales\/refunds\/[0-9a-f-]{36}/);
    await expect(page.locator("h1.page-title")).toHaveText(`Refund to ${customer.name}`);
    const number = (await page.getByText(/CRF-\d+/).first().textContent())!.match(/CRF-\d+/)![0];

    await page.getByRole("link", { name: "Edit", exact: true }).click();
    await expect(page.getByLabel(/^Amount to refund: REC-/)).toHaveValue("250.00");
    await page.getByLabel(/^Amount paid/).fill("200");
    await expect(page.getByLabel(/^Amount to refund: REC-/)).toHaveValue("200.00");
    await page.getByRole("button", { name: "Save changes" }).click();
    await page.waitForURL(/\/sales\/refunds\/[0-9a-f-]{36}(\?|$)/);
    await expect(page.getByText("AED 200.00").first()).toBeVisible();

    await page.goto(`${base}/purchases/payments?type=customer&q=${number}`);
    await expect(page.locator("tbody tr", { hasText: number })).toContainText(customer.name);
    await shot(page, "payments-list");

    // The customer's page says what is left of the credit.
    await page.goto(`${base}/customers/${customer.id}?tab=credit`);
    await expect(page.getByRole("region", { name: "Unused" })).toContainText("50.00");
  });

  test("other money carries a name and shows in the list", async ({ page }) => {
    const base = `/b/${demoBusinessId()}`;
    const who = `Owner ${Date.now()}`;
    await page.goto(`${base}/purchases/payments/new?to=other`);
    await page.getByLabel("Name", { exact: true }).fill(who);
    await page.getByLabel("Description", { exact: false }).first().fill("Deposit for the site office");
    await selectComboboxOption(page, page.getByRole("combobox", { name: "Line 1 account" }), "Other Current Assets");
    await page.locator('[name="lines.0.amount"]').fill("150");
    await shot(page, "other-payment-form");
    await page.getByRole("button", { name: "Post payment" }).click();
    await page.waitForURL(/\/banking\/transactions\/[0-9a-f-]{36}/);
    await expect(page.getByText(who).first()).toBeVisible();
    await shot(page, "other-payment-page");
    await page.goto(`${base}/purchases/payments?type=other`);
    await expect(page.locator("tbody tr", { hasText: who })).toBeVisible();
    await shot(page, "payments-list-other");
  });

  test("an employee is paid from Payments, and the payment stays under payroll", async ({ page }) => {
    test.setTimeout(120_000);
    const { getBusinessDb } = await import("../../src/core/db/business");
    const { getSystemSqlite } = await import("../../src/core/db/system");
    const { saveEmployee } = await import("../../src/modules/payroll/services/employee-service");
    const { savePayslip } = await import("../../src/modules/payroll/services/payslip-service");
    const { saveAdvance } = await import("../../src/modules/payroll/services/advance-service");
    const businessId = demoBusinessId();
    const admin = (getSystemSqlite().prepare("SELECT id FROM user WHERE email = ?").get("admin@demo.local") as { id: string }).id;
    const { sqlite } = getBusinessDb(businessId, admin);
    const name = `Paid Worker ${Date.now()}`;
    const BASIC = "item-basic-salary";
    const saved = saveEmployee(businessId, admin, { name, joiningDate: "2024-01-01", payItems: [{ itemId: BASIC, amountMinor: 300_000 }] } as never) as unknown;
    const employeeId = typeof saved === "string" ? saved : (saved as { id: string }).id;
    savePayslip(businessId, admin, { employeeId, period: "2026-11", date: "2026-11-30", autoPost: true, lines: [{ itemId: BASIC, type: "earnings", description: "Basic salary", accountId: sqlite.prepare("SELECT account_id FROM payslip_items WHERE id = ?").pluck().get(BASIC), amountMinor: 300_000 }] } as never);
    const bankAccountId = sqlite.prepare("SELECT id FROM bank_accounts WHERE is_active = 1 AND currency_code = 'AED' ORDER BY is_cash_account LIMIT 1").pluck().get() as string;
    saveAdvance(businessId, admin, { employeeId, date: "2026-12-01", amountMinor: 60_000, bankAccountId, deductFrom: "2027-01" } as never, "post");

    const base = `/b/${businessId}`;
    await page.goto(`${base}/purchases/payments/new`);
    await kind(page, "Paid to", "Employee").click();
    await expect(page).toHaveURL(/to=employee/);
    await page.getByLabel("Search employees").fill(name);
    const box = page.getByRole("checkbox", { name: `Pay ${name}`, exact: false });
    await expect(box).not.toBeChecked();
    await box.click();
    await shot(page, "employee-payment-form");
    await page.getByRole("button", { name: "Post payment" }).click();
    await page.waitForURL(/\/payroll\/payments\/[0-9a-f-]{36}/);
    await expect(page.getByText(name).first()).toBeVisible();
    await page.goto(`${base}/purchases/payments?q=${encodeURIComponent(name)}`);
    await expect(page.locator("tbody tr", { hasText: name })).toHaveCount(0);

    // Part of the advance comes back in cash.
    await page.goto(`${base}/sales/receipts/new?from=employee`);
    await selectComboboxOption(page, page.locator("#employeeId"), name);
    await page.getByLabel(/^Amount received/).fill("250");
    await expect(page.getByLabel(/^Paid back: /)).toHaveValue("250.00");
    await shot(page, "employee-repayment-form");
    await page.getByRole("button", { name: "Post receipt" }).click();
    await page.waitForURL(/\/payroll\/employees\/[0-9a-f-]{36}\?tab=advances/);
    await expect(page.getByText("AED 350.00").first()).toBeVisible();
    await shot(page, "employee-advances");
  });

  test("the dollar account is in the list from the start and brings its currency along", async ({ page }) => {
    const { getBusinessDb } = await import("../../src/core/db/business");
    const { getSystemSqlite } = await import("../../src/core/db/system");
    const { saveBankAccount } = await import("../../src/modules/banking/bank-account-service");
    const businessId = demoBusinessId();
    const admin = getSystemSqlite().prepare("SELECT id FROM user WHERE email = ?").pluck().get("admin@demo.local") as string;
    const id = saveBankAccount(businessId, admin, { name: `Dollars ${Date.now()}`, currencyCode: "USD", isActive: true } as never);
    const dollars = getBusinessDb(businessId, admin).sqlite.prepare("SELECT ledger_account_id FROM bank_accounts WHERE id = ?").pluck().get(id) as string;

    await page.goto(`/b/${businessId}/purchases/payments/new`);
    const [account, currency] = [page.locator("#bankAccountId"), page.locator("#currencyCode")];
    const started = (await account.innerText()).trim();
    await expect(currency).toContainText("AED");
    await selectComboboxOption(page, account, dollars);
    await expect(currency).toContainText("USD");
    await selectComboboxOption(page, account, started);
    await expect(currency).toContainText("AED");

    await page.goto(`/b/${businessId}/banking/transfers/new`);
    await expect(page.locator("#toBankAccountId")).toContainText("Choose destination");
  });
});
