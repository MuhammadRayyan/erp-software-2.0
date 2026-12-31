import { expect, test, type Locator, type Page } from "@playwright/test";
import Database from "better-sqlite3";
import { randomUUID } from "node:crypto";
import { selectComboboxByIndex, selectComboboxOption } from "./helpers/combobox";
import { login } from "./helpers/session";

// A save answers in about 100 ms, but the next page takes a moment longer, and a dialog fades
// out. A second click in between must not save again (src/hooks/use-save-form.ts and the
// `usePanelGuard` of src/components/ui/dialog.tsx).

// The specs of a run share the demo business, and some count what is in it: these records go in a business of their own.
let own: { businessId: string; databasePath: string; customerId: string; supplierId: string; bankAccountId: string; taxCodeId: string; employeeId: string; employeeName: string };

// Named, because payroll refuses entries on the accounts it keeps, and one of those can come first in a list.
const OPERATING_EXPENSES = "acct-operating-expenses-6000";
const GENERAL_PURCHASES = "acct-purchases-6100";

test.beforeAll(async () => {
  const { createBusiness } = await import("../../src/core/businesses/business-service");
  const { getBusinessDb } = await import("../../src/core/db/business");
  const { getSystemSqlite } = await import("../../src/core/db/system");
  const { settlementAccounts } = await import("../../src/modules/banking/money-accounts");
  const { saveBankAccount } = await import("../../src/modules/banking/bank-account-service");
  const { createCustomer } = await import("../../src/modules/customers/customer-service");
  const { createSupplier } = await import("../../src/modules/suppliers/supplier-service");
  const { createSupplierPayment } = await import("../../src/modules/supplier-payments/supplier-payment-service");
  const { saveEmployee } = await import("../../src/modules/payroll/services/employee-service");
  const { savePayslip } = await import("../../src/modules/payroll/services/payslip-service");
  const { saveAdvance } = await import("../../src/modules/payroll/services/advance-service");
  const admin = (getSystemSqlite().prepare("SELECT id FROM user WHERE email = ?").get("admin@demo.local") as { id: string }).id;
  const { id: businessId } = createBusiness({ name: `Double click ${Date.now()}`, country: "United Arab Emirates", currency: "AED", financialYearStartMonth: 1 }, admin);
  // A transfer needs two accounts; a new business has none.
  saveBankAccount(businessId, admin, { name: "Current account", currencyCode: "AED" } as never);
  saveBankAccount(businessId, admin, { name: "Petty cash", currencyCode: "AED", isCashAccount: true } as never);
  const { sqlite, paths } = getBusinessDb(businessId, admin);
  const today = new Date().toISOString().slice(0, 10);
  const BASIC = "item-basic-salary";
  const employeeName = "Double click employee";
  const savedEmployee = saveEmployee(businessId, admin, { name: employeeName, joiningDate: "2024-01-01", payItems: [{ itemId: BASIC, amountMinor: 900_000 }] } as never) as unknown;
  const employeeId = typeof savedEmployee === "string" ? savedEmployee : (savedEmployee as { id: string }).id;
  own = {
    employeeId,
    employeeName,
    businessId,
    databasePath: paths.database,
    customerId: createCustomer(businessId, admin, { name: "Double click customer", isActive: true }),
    supplierId: createSupplier(businessId, admin, { name: "Double click supplier", isActive: true }),
    bankAccountId: settlementAccounts(getBusinessDb(businessId, admin).sqlite)[0].id,
    taxCodeId: "tax-out-of-scope",
  };
  // Money to pay back, a payslip to pay and an advance to hand back, each enough for a second time.
  createSupplierPayment(businessId, admin, { supplierId: own.supplierId, date: today, bankAccountId: own.bankAccountId, amount: "9000.00", allocations: [] } as never);
  savePayslip(businessId, admin, { employeeId, period: today.slice(0, 7), date: today, autoPost: true, lines: [{ itemId: BASIC, type: "earnings", description: "Basic salary", accountId: sqlite.prepare("SELECT account_id FROM payslip_items WHERE id = ?").pluck().get(BASIC), amountMinor: 900_000 }] } as never);
  saveAdvance(businessId, admin, { employeeId, date: today, amountMinor: 100_000, bankAccountId: sqlite.prepare("SELECT id FROM bank_accounts ORDER BY is_cash_account LIMIT 1").pluck().get(), deductFrom: "2035-01" } as never, "post");
});

function count(sql: string, mark: string) {
  const db = new Database(own.databasePath, { readonly: true });
  try {
    return (db.prepare(sql).get(mark) as { n: number }).n;
  } finally {
    db.close();
  }
}

type Form = {
  name: string;
  path: string | (() => string);
  /** Fills a form that can be saved; `mark` is a text only this record has. */
  fill: (page: Page, mark: string) => Promise<void>;
  button: string;
  /** Counts the records that carry the mark. */
  saved: string;
};

async function showAndFill(page: Page, label: string, value: string) {
  await page.getByRole("checkbox", { name: label, exact: true }).click();
  await page.getByRole("textbox", { name: label, exact: true }).fill(value);
}

const settlement = (party: "customer" | "supplier") => async (page: Page, mark: string) => {
  await selectComboboxOption(page, page.locator(party === "customer" ? "#customerId" : "#supplierId"), party === "customer" ? own.customerId : own.supplierId);
  await selectComboboxOption(page, page.locator("#bankAccountId"), own.bankAccountId);
  await page.locator("#amount").fill("75");
  await page.locator("#reference").fill(mark);
};

const RECEIPT: Form = {
  name: "receipt",
  path: "/sales/receipts/new",
  fill: settlement("customer"),
  button: "Post receipt",
  saved: "SELECT count(*) AS n FROM receipts WHERE reference = ?",
};
const TRANSFER: Form = {
  name: "bank transfer",
  path: "/banking/transfers/new",
  fill: async (page, mark) => {
    await selectComboboxByIndex(page, page.locator("#fromBankAccountId"), 1);
    await selectComboboxByIndex(page, page.locator("#toBankAccountId"), 2);
    await page.locator("#amount").fill("12.50");
    await showAndFill(page, "Reference", mark);
  },
  button: "Post transfer",
  saved: "SELECT count(*) AS n FROM bank_transfers WHERE reference = ?",
};
const SALES_INVOICE: Form = {
  name: "sales invoice",
  path: () => `/sales/invoices/new?customerId=${own.customerId}`,
  fill: async (page, mark) => {
    await page.getByLabel("Line 1 description", { exact: true }).fill(mark);
    await page.getByLabel("Line 1 unit price", { exact: true }).fill("100");
    await selectComboboxOption(page, page.getByLabel("Default tax", { exact: true }), own.taxCodeId);
  },
  button: "Save draft",
  saved: "SELECT count(DISTINCT invoice_id) AS n FROM sales_invoice_lines WHERE description = ?",
};
const CUSTOMER: Form = {
  name: "customer",
  path: "/customers/new",
  fill: (page, mark) => page.getByLabel("Customer name").fill(mark),
  button: "Save customer",
  saved: "SELECT count(*) AS n FROM customers WHERE name = ?",
};
const OTHERS: Form[] = [
  {
    name: "supplier payment",
    path: "/purchases/payments/new",
    fill: settlement("supplier"),
    button: "Post payment",
    saved: "SELECT count(*) AS n FROM supplier_payments WHERE reference = ?",
  },
  {
    name: "supplier",
    path: "/suppliers/new",
    fill: (page, mark) => page.getByLabel("Supplier name").fill(mark),
    button: "Save supplier",
    saved: "SELECT count(*) AS n FROM suppliers WHERE name = ?",
  },
  {
    name: "sales quote",
    path: "/sales/quotes/new",
    fill: async (page, mark) => {
      await selectComboboxOption(page, page.getByLabel("Customer", { exact: true }), own.customerId);
      await page.getByLabel("Line 1 description", { exact: true }).fill(mark);
      await page.getByLabel("Line 1 unit price", { exact: true }).fill("100");
    },
    button: "Save draft",
    saved: "SELECT count(DISTINCT quote_id) AS n FROM sales_quote_lines WHERE description = ?",
  },
  {
    name: "project",
    path: "/projects/new",
    fill: (page, mark) => page.getByLabel("Project name").fill(mark),
    button: "Create project",
    saved: "SELECT count(*) AS n FROM projects WHERE name = ?",
  },
  {
    name: "cash account",
    path: "/banking/accounts/new?type=cash",
    fill: (page, mark) => page.getByLabel("Account name").fill(mark),
    button: "Create cash account",
    saved: "SELECT count(*) AS n FROM bank_accounts WHERE name = ?",
  },
  {
    name: "purchase invoice",
    path: () => `/purchases/invoices/new?supplierId=${own.supplierId}`,
    fill: async (page, mark) => {
      await page.getByLabel(/^Supplier invoice no\./).fill(mark);
      await page.getByLabel("Line 1 description", { exact: true }).fill(mark);
      await page.getByLabel("Line 1 unit price", { exact: true }).fill("100");
      await selectComboboxOption(page, page.getByLabel("Default tax", { exact: true }), own.taxCodeId);
    },
    button: "Save draft",
    saved: "SELECT count(DISTINCT purchase_invoice_id) AS n FROM purchase_invoice_lines WHERE description = ?",
  },
  {
    name: "expense",
    path: "/purchases/payments/new?to=other",
    fill: async (page, mark) => {
      await page.locator("#description").fill(mark);
      await selectComboboxByIndex(page, page.locator("#bankAccountId"), 1);
      await selectComboboxOption(page, page.getByLabel("Line 1 account", { exact: true }), OPERATING_EXPENSES);
      await page.locator('[name="lines.0.amount"]').fill("10");
    },
    button: "Post payment",
    saved: "SELECT count(*) AS n FROM bank_transactions WHERE description = ?",
  },
  {
    name: "refund from a supplier",
    path: "/sales/receipts/new?from=supplier",
    fill: async (page, mark) => {
      await selectComboboxOption(page, page.locator("#supplierId"), own.supplierId);
      await selectComboboxOption(page, page.locator("#bankAccountId"), own.bankAccountId);
      await page.locator("#amount").fill("5");
      await page.locator("#reference").fill(mark);
    },
    button: "Post receipt",
    saved: "SELECT count(*) AS n FROM supplier_refunds WHERE reference = ?",
  },
  {
    name: "payment to an employee",
    path: "/purchases/payments/new?to=employee",
    fill: async (page, mark) => {
      await selectComboboxByIndex(page, page.locator("#bankAccountId"), 0);
      await page.getByLabel(`Amount for ${own.employeeName}`).fill("5");
      await showAndFill(page, "Reference", mark);
    },
    button: "Post payment",
    saved: "SELECT count(*) AS n FROM salary_payments WHERE reference = ?",
  },
  {
    name: "advance paid back by an employee",
    path: "/sales/receipts/new?from=employee",
    fill: async (page, mark) => {
      await selectComboboxOption(page, page.locator("#employeeId"), own.employeeId);
      await page.locator("#amount").fill("5");
      await page.locator("#reference").fill(mark);
    },
    button: "Post receipt",
    saved: "SELECT count(*) AS n FROM employee_advance_repayments WHERE reference = ?",
  },
  {
    name: "stock location",
    path: "/inventory/locations/new",
    fill: async (page, mark) => {
      await page.getByLabel("Code").fill(`L${Date.now()}`);
      await page.getByLabel("Name").fill(mark);
    },
    button: "Create location",
    saved: "SELECT count(*) AS n FROM inventory_locations WHERE name = ?",
  },
  {
    name: "item",
    path: "/inventory/items/new",
    fill: (page, mark) => page.getByLabel(/^Item name/).fill(mark),
    button: "Create item",
    saved: "SELECT count(*) AS n FROM inventory_items WHERE name = ?",
  },
  {
    name: "journal entry",
    path: "/accounting/journal/new",
    fill: async (page, mark) => {
      await page.locator("#narration").fill(mark);
      await selectComboboxOption(page, page.getByLabel("Line 1 account"), OPERATING_EXPENSES);
      await page.getByLabel("Line 1 debit").fill("10");
      await selectComboboxOption(page, page.getByLabel("Line 2 account"), GENERAL_PURCHASES);
      await page.getByLabel("Line 2 credit").fill("10");
    },
    button: "Post",
    saved: "SELECT count(*) AS n FROM manual_journals WHERE narration = ?",
  },
];

async function open(page: Page, form: Form, mark: string) {
  const path = typeof form.path === "string" ? form.path : form.path();
  await page.goto(`/b/${own.businessId}${path}`);
  await form.fill(page, mark);
  return page.getByRole("button", { name: form.button, exact: true });
}

/** Two clicks with an exact gap. A click on a button that is busy or gone does nothing, as with a mouse. */
const doubleClick = (button: Locator, gap: number) =>
  button.evaluate((element: HTMLButtonElement, ms) => {
    element.click();
    setTimeout(() => element.click(), ms);
  }, gap);

/** Clicks every 10 ms for a second, or until the page is left: finds any moment the button works again. */
const keepClicking = (button: Locator) =>
  button.evaluate((element: HTMLButtonElement) => {
    let clicks = 0;
    element.click();
    const timer = setInterval(() => (element.isConnected && ++clicks < 100 ? element.click() : clearInterval(timer)), 10);
  });

/** Long enough for a second save to arrive, had there been one. */
const SECOND_SAVE_MS = 600;

/** The saved record's own page is open, and there is one of it. */
async function expectSavedOnce(page: Page, form: Form, mark: string, what: string) {
  await expect(page).toHaveURL(/\/[a-f0-9-]{36}(?:\?.*)?$/);
  await page.waitForTimeout(SECOND_SAVE_MS);
  expect.soft(count(form.saved, mark), what).toBe(1);
}

test.beforeEach(async ({ page }) => {
  await login(page);
});

for (const form of [RECEIPT, TRANSFER, SALES_INVOICE, CUSTOMER]) {
  test(`${form.name}: a double click saves one record`, async ({ page }) => {
    for (const gap of [40, 150, 250, 350]) {
      const mark = `Double ${form.name} ${gap} ${Date.now()}`;
      await doubleClick(await open(page, form, mark), gap);
      await expectSavedOnce(page, form, mark, `${form.name}, second click after ${gap} ms`);
    }
  });
}

test("every form: clicking until the next page opens saves one record", async ({ page }) => {
  test.setTimeout(240_000);
  for (const form of [RECEIPT, TRANSFER, SALES_INVOICE, CUSTOMER, ...OTHERS]) {
    await test.step(form.name, async () => {
      const mark = `Repeat ${form.name} ${Date.now()}`;
      await keepClicking(await open(page, form, mark));
      await expectSavedOnce(page, form, mark, `${form.name}, clicked until the page was left`);
    });
  }
});

test("record receipt on an invoice: clicking until the panel is gone records one receipt", async ({ page }) => {
  const mark = `Repeat panel ${Date.now()}`;
  await (await open(page, SALES_INVOICE, mark)).click();
  await page.getByRole("button", { name: "Post invoice", exact: true }).click();
  await page.getByRole("button", { name: "Record receipt", exact: true }).click();
  const panel = page.getByRole("dialog", { name: "Record receipt" });
  // Part of the balance, so a second receipt would not be refused for its amount.
  await panel.locator("#record-payment-amount").fill("10");
  await panel.locator("#record-payment-reference").fill(mark);
  await keepClicking(panel.getByRole("button", { name: "Post receipt", exact: true }));
  await expect(panel).toBeHidden();
  await page.waitForTimeout(SECOND_SAVE_MS);
  expect(count(RECEIPT.saved, mark)).toBe(1);
});

test("refund of a receipt: clicking until the dialog is gone posts one refund", async ({ page }) => {
  const mark = `Repeat refund ${Date.now()}`;
  const post = await open(page, RECEIPT, mark);
  // The amount goes on the open invoices by itself; taken off them, the money is unused.
  const ticked = page.getByRole("checkbox", { name: /^Pay /, checked: true });
  while (await ticked.count()) await ticked.first().click();
  await expect(page.locator("#amount")).toHaveValue(/^75(\.00)?$/);
  await post.click();
  await page.getByRole("region", { name: "Unused" }).getByRole("button", { name: "Refund", exact: true }).click();
  const dialog = page.getByRole("dialog");
  // Part of the receipt, so a second refund would not be refused for its amount.
  await dialog.getByLabel(/^Amount/).fill("5");
  await dialog.getByLabel("Reference").fill(mark);
  await keepClicking(dialog.getByRole("button", { name: "Refund", exact: true }));
  await expect(dialog).toBeHidden();
  await page.waitForTimeout(SECOND_SAVE_MS);
  expect(count("SELECT count(*) AS n FROM customer_refunds WHERE reference = ?", mark)).toBe(1);
});

for (const form of [SALES_INVOICE, OTHERS.find((other) => other.name === "sales quote")!]) {
  test(`duplicate of a ${form.name}: clicking until the copy opens makes one copy`, async ({ page }) => {
    const mark = `Repeat duplicate ${Date.now()}`;
    await (await open(page, form, mark)).click();
    // The second time on the copy: its own page has working buttons again.
    for (const records of [2, 3]) {
      await expect(page).toHaveURL(/\/[a-f0-9-]{36}(?:\?.*)?$/);
      const original = new URL(page.url()).pathname;
      await page.getByRole("button", { name: "More actions" }).click();
      // Asks nothing: the copy opens in its form.
      await keepClicking(page.getByRole("menuitem", { name: "Duplicate", exact: true }));
      await expect(page).toHaveURL((url) => url.pathname.endsWith("/edit") && !url.pathname.startsWith(original));
      await page.waitForTimeout(SECOND_SAVE_MS);
      expect(count(form.saved, mark)).toBe(records);
      await page.goto(new URL(page.url()).pathname.replace(/\/edit$/, ""));
    }
  });
}

test("add supplier on an uploaded bill: clicking until the dialog is gone adds one supplier", async ({ page }) => {
  const mark = `Repeat dialog ${Date.now()}`;
  const scanId = randomUUID(), now = new Date().toISOString();
  const extraction = { documentKind: "invoice", supplier: { name: mark }, lines: [{ description: "Cable", quantity: 1, unitPrice: 10 }] };
  const db = new Database(own.databasePath);
  db.prepare("INSERT INTO bill_scans (id, original_name, storage_path, mime_type, size_bytes, status, extracted_json, uploaded_by, created_at, updated_at) VALUES (?, 'bill.pdf', ?, 'application/pdf', 1, 'read', ?, 'test', ?, ?)")
    .run(scanId, `bill-scans/${scanId}`, JSON.stringify(extraction), now, now);
  db.close();
  await page.goto(`/b/${own.businessId}/purchases/invoices/new?scanId=${scanId}`);
  await page.getByRole("button", { name: "Add supplier", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "New supplier" });
  await keepClicking(dialog.getByRole("button", { name: "Save supplier", exact: true }));
  await expect(dialog).toBeHidden();
  await page.waitForTimeout(SECOND_SAVE_MS);
  expect(count("SELECT count(*) AS n FROM suppliers WHERE name = ?", mark)).toBe(1);
});

test("a refused save can be corrected and saved", async ({ page }) => {
  const code = `R${Date.now()}`;
  for (const [name, savedAs] of [["Refused first", code], ["Refused second", `${code}B`]]) {
    await page.goto(`/b/${own.businessId}/inventory/locations/new`);
    await page.getByLabel("Name").fill(`${name} ${code}`);
    await page.getByLabel("Code").fill(code);
    const create = page.getByRole("button", { name: "Create location", exact: true });
    await create.click();
    if (savedAs !== code) {
      await expect(page.getByText(`Location code ${code} is already used`)).toBeVisible();
      await expect(create).toBeEnabled();
      await page.getByLabel("Code").fill(savedAs);
      await create.click();
    }
    await expect(page).toHaveURL(/\/[a-f0-9-]{36}(?:\?.*)?$/);
    expect(count("SELECT count(*) AS n FROM inventory_locations WHERE code = ?", savedAs)).toBe(1);
  }
});

test("a save that never reached the server can be tried again", async ({ page }) => {
  const mark = `Lost ${Date.now()}`;
  const save = await open(page, CUSTOMER, mark);
  let lost = false;
  await page.route("**/*", (route) => {
    if (lost || route.request().method() !== "POST" || !route.request().headers()["next-action"]) return route.fallback();
    lost = true;
    return route.abort();
  });
  await save.click();
  await expect.poll(() => lost).toBe(true);
  await expect(save).toBeEnabled();
  await save.click();
  await expectSavedOnce(page, CUSTOMER, mark, "customer, second try");
});
