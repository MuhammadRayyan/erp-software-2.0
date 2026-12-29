import { expect, test, type Page } from "@playwright/test";
import Database from "better-sqlite3";
import { selectComboboxOption } from "./helpers/combobox";
import { login } from "./helpers/session";

// Going away and coming back (docs/ARCHITECTURE.md, "The way back"), in a business of its own.
let own: { base: string; file: string; customerId: string; customerName: string; invoiceId: string; invoiceNumber: string; quoteId: string; quoteNumber: string };

test.beforeAll(async () => {
  const { createBusiness } = await import("../../src/core/businesses/business-service");
  const { getBusinessDb } = await import("../../src/core/db/business");
  const { getSystemSqlite } = await import("../../src/core/db/system");
  const { createCustomer } = await import("../../src/modules/customers/customer-service");
  const { createInvoice } = await import("../../src/modules/sales-invoices/invoice-service");
  const { saveSalesQuote } = await import("../../src/modules/sales-quotes/quote-service");
  const admin = (getSystemSqlite().prepare("SELECT id FROM user WHERE email = ?").get("admin@demo.local") as { id: string }).id;
  const { id } = createBusiness({ name: `Way back ${Date.now()}`, country: "United Arab Emirates", currency: "AED", financialYearStartMonth: 1 }, admin);
  const { sqlite, paths } = getBusinessDb(id, admin);
  const today = new Date().toISOString().slice(0, 10);
  const customerName = "Way back customer";
  const customerId = createCustomer(id, admin, { name: customerName, isActive: true } as never);
  const line = { itemId: "", description: "Work", quantity: "1", unitPrice: "100.00", taxCodeId: "tax-out-of-scope", projectId: "", discountType: "none", discountValue: "0" };
  const salesAccountId = sqlite.prepare("SELECT id FROM accounts WHERE type = 'income' LIMIT 1").pluck().get();
  const saved = createInvoice(id, admin, { customerId, invoiceDate: today, dueDate: today, lines: [{ ...line, salesAccountId }] } as never, "post") as unknown;
  const invoiceId = typeof saved === "string" ? saved : (saved as { id: string }).id;
  const quoteId = saveSalesQuote(id, admin, { customerId, date: today, expiryDate: today, lines: [line] } as never, "issue");
  own = {
    base: `/b/${id}`, file: paths.database, customerId, customerName, invoiceId, quoteId,
    invoiceNumber: sqlite.prepare("SELECT invoice_number FROM sales_invoices WHERE id = ?").pluck().get(invoiceId) as string,
    quoteNumber: sqlite.prepare("SELECT quote_number FROM sales_quotes WHERE id = ?").pluck().get(quoteId) as string,
  };
});

test.beforeEach(async ({ page }) => login(page));

const read = (sql: string, ...params: unknown[]) => {
  const db = new Database(own.file, { readonly: true });
  try {
    return db.prepare(sql).pluck().get(...params);
  } finally {
    db.close();
  }
};
const at = (page: Page, path: string | RegExp) => expect(page).toHaveURL((url) => (typeof path === "string" ? url.pathname === `${own.base}${path}` : path.test(url.pathname)));
const save = (page: Page) => page.getByRole("button", { name: "Save changes", exact: true }).click();
const cancel = (page: Page) => page.getByRole("main").getByRole("link", { name: "Cancel", exact: true }).click();

test("completing the customer of an invoice comes back to the invoice, on Save and on Cancel", async ({ page }) => {
  for (const leave of ["save", "cancel"] as const) {
    await page.goto(`${own.base}/sales/invoices/${own.invoiceId}`);
    await page.getByRole("main").getByRole("link", { name: own.customerName }).first().click();
    await page.getByRole("link", { name: "Edit", exact: true }).click();
    await at(page, `/customers/${own.customerId}/edit`);
    await expect(page.getByRole("main").getByRole("link", { name: own.invoiceNumber })).toBeVisible();
    if (leave === "cancel") await cancel(page);
    else {
      await page.getByLabel("Phone").fill("04 123 4567");
      await save(page);
      await expect(page.getByText("Changes saved")).toBeVisible();
    }
    await at(page, `/sales/invoices/${own.invoiceId}`);
  }
  expect(read("SELECT phone FROM customers WHERE id = ?", own.customerId)).toBe("04 123 4567");
});

test("a new document from a quote opens itself after Save; Cancel goes back to the quote", async ({ page }) => {
  await page.goto(`${own.base}/sales/quotes/${own.quoteId}`);
  await page.getByRole("button", { name: "More actions" }).click();
  await page.getByRole("menuitem", { name: "New delivery note" }).click();
  await at(page, "/sales/delivery-notes/new");
  await cancel(page);
  await at(page, `/sales/quotes/${own.quoteId}`);
  await page.getByRole("button", { name: "More actions" }).click();
  await page.getByRole("menuitem", { name: "New delivery note" }).click();
  await page.getByRole("button", { name: "Save draft" }).click();
  await at(page, /\/sales\/delivery-notes\/[0-9a-f-]{36}$/);
});

test("Edit from a list goes back to the list with its filters, and an address outside the business goes nowhere", async ({ page }) => {
  await page.goto(`${own.base}/customers?q=back`);
  await page.getByRole("button", { name: `Actions for ${own.customerName}` }).click();
  await page.getByRole("menuitem", { name: "Edit customer" }).click();
  await at(page, `/customers/${own.customerId}/edit`);
  await cancel(page);
  await expect(page).toHaveURL(new RegExp(`${own.base}/customers\\?q=back$`));
  for (const evil of ["https://evil.example", "//evil.example", "/%2e%2e/%2e%2e/businesses", "/%255cevil.example"]) {
    await page.goto(`${own.base}/customers/${own.customerId}/edit?returnTo=${encodeURIComponent(evil)}`);
    await expect(page.getByRole("main").getByRole("link", { name: "Cancel", exact: true })).toHaveAttribute("href", `${own.base}/customers/${own.customerId}`);
  }
});

test("Back loses nothing: the text of a form made from an invoice is offered again", async ({ page }) => {
  await page.goto(`${own.base}/sales/invoices/${own.invoiceId}`);
  await page.getByRole("button", { name: "More actions" }).click();
  await page.getByRole("menuitem", { name: "New credit note" }).click();
  await page.getByLabel("Line 1 description").fill("Typed before Back");
  await page.goBack();
  await at(page, `/sales/invoices/${own.invoiceId}`);
  await page.goForward();
  await expect(page.getByLabel("Line 1 description")).toHaveValue("Work");
  await page.getByRole("button", { name: "Continue", exact: true }).click();
  await expect(page.getByLabel("Line 1 description")).toHaveValue("Typed before Back");
});

test("without a connection or a session a save says so, keeps the text and works again", async ({ page, context }) => {
  const name = `Offline ${Date.now()}`;
  await page.goto(`${own.base}/customers/new`);
  await page.getByLabel("Customer name").fill(name);
  const button = page.getByRole("button", { name: "Save customer" });
  await context.setOffline(true);
  await button.click();
  await expect(page.getByRole("alert").filter({ hasText: "No connection." })).toBeInViewport();
  await context.setOffline(false);

  const cookies = await context.cookies();
  await context.clearCookies();
  await button.click();
  await expect(page.getByRole("alert").filter({ hasText: "You are signed out." })).toBeVisible();
  await expect(page.getByRole("link", { name: "Sign in" })).toBeVisible();
  await expect(page.getByLabel("Customer name")).toHaveValue(name);
  await context.addCookies(cookies);
  await button.click();
  await at(page, /\/customers\/[0-9a-f-]{36}$/);
  await expect(page.getByText("Customer created")).toBeVisible();
});

test("a second tab can't undo the first one's change; both are kept", async ({ page, context }) => {
  const edit = `${own.base}/customers/${own.customerId}/edit`;
  await page.goto(edit);
  await page.getByLabel("Email", { exact: true }).fill("second@tab.test");
  const other = await context.newPage();
  await other.goto(edit);
  await other.getByLabel("City", { exact: true }).fill("Sharjah");
  await other.getByRole("button", { name: "Save changes", exact: true }).click();
  await expect(other.getByText("Changes saved")).toBeVisible();
  await other.close();

  await save(page);
  await expect(page.getByRole("alert").filter({ hasText: "after you opened it" })).toBeInViewport();
  expect(read("SELECT city FROM customers WHERE id = ?", own.customerId)).toBe("Sharjah");
  await page.getByRole("button", { name: "Show the new version" }).click();
  await expect(page.getByLabel("City", { exact: true })).toHaveValue("Sharjah");
  await page.getByRole("button", { name: "Continue", exact: true }).click();
  await expect(page.getByLabel("City", { exact: true })).toHaveValue("Sharjah");
  await save(page);
  await at(page, `/customers/${own.customerId}`);
  expect([read("SELECT city FROM customers WHERE id = ?", own.customerId), read("SELECT email FROM customers WHERE id = ?", own.customerId)]).toEqual(["Sharjah", "second@tab.test"]);
});

test("Back after a save leads to the page before the form, without the message again", async ({ page }) => {
  await page.goto(`${own.base}/customers?q=back`);
  await page.getByRole("main").getByRole("link", { name: own.customerName }).click();
  await page.getByRole("link", { name: "Edit", exact: true }).click();
  await page.getByLabel("Postal code").fill(String(Date.now() % 100_000));
  await save(page);
  const message = page.getByText("Changes saved");
  await expect(message).toBeVisible();
  await expect(message).toBeHidden({ timeout: 10_000 });
  await page.getByLabel("Business modules").getByRole("link", { name: "Suppliers", exact: true }).click();
  await at(page, "/suppliers");
  await page.goBack();
  await at(page, `/customers/${own.customerId}`);
  await page.waitForTimeout(500);
  await expect(message).toBeHidden();
});

test("a window with typed text asks before it closes; what was typed goes along to the full form", async ({ page }) => {
  await page.goto(`${own.base}/banking/accounts/new?type=bank`);
  await page.getByLabel(/^(Account )?name/i).first().fill("Way back bank");
  await page.getByLabel("IBAN").fill("AE070331234567890123456");
  await page.getByRole("button", { name: /^(Save|Create) account$|^Save$/ }).click();
  await at(page, /\/banking\/accounts\/[0-9a-f-]{36}$/);

  await page.goto(`${own.base}/sales/invoices/${own.invoiceId}`);
  await page.getByRole("button", { name: "Record receipt", exact: true }).click();
  const panel = page.getByRole("dialog", { name: "Record receipt" });
  await panel.getByRole("textbox", { name: "Reference" }).fill("TT 99");
  await page.keyboard.press("Escape");
  await expect(page.getByText("Leave without saving?")).toBeVisible();
  await page.getByRole("button", { name: "Stay" }).click();
  await expect(panel.getByRole("textbox", { name: "Reference" })).toHaveValue("TT 99");
  await panel.getByRole("link", { name: "Open full form" }).click();
  await at(page, "/sales/receipts/new");
  await expect(page.getByRole("textbox", { name: "Reference" })).toHaveValue("TT 99");
  await page.getByRole("button", { name: "Post receipt", exact: true }).click();
  await at(page, `/sales/invoices/${own.invoiceId}`);
  await expect(page.getByText("Receipt posted").first()).toBeVisible();
});

test("Duplicate opens the copy's form at once, and signing in leads to the whole address", async ({ page, context }) => {
  await page.goto(`${own.base}/sales/quotes/${own.quoteId}`);
  await page.getByRole("button", { name: "More actions" }).click();
  await page.getByRole("menuitem", { name: "Duplicate", exact: true }).click();
  await at(page, /\/sales\/quotes\/[0-9a-f-]{36}\/edit$/);
  await context.clearCookies();
  await page.goto(`${own.base}/customers/${own.customerId}?tab=statement`);
  await expect(page).toHaveURL((url) => url.pathname === "/login" && url.searchParams.get("redirect") === `${own.base}/customers/${own.customerId}?tab=statement`);
});
