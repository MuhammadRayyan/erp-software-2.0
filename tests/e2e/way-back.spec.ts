import { expect, test, type Page } from "@playwright/test";
import Database from "better-sqlite3";
import { login } from "./helpers/session";
import { convertTo } from "./helpers/convert";

// Going away and coming back (docs/ARCHITECTURE.md, "The way back"), in a business of its own.
let own: { base: string; file: string; customerId: string; customerName: string; invoiceId: string; invoiceNumber: string; quoteId: string; quoteNumber: string };

test.beforeAll(async () => {
  const { createBusiness } = await import("../../src/core/businesses/business-service");
  const { getBusinessDb } = await import("../../src/core/db/business");
  const { getSystemSqlite } = await import("../../src/core/db/system");
  const { saveBankAccount } = await import("../../src/modules/banking/bank-account-service");
  const { createCustomer } = await import("../../src/modules/customers/customer-service");
  const { createInvoice } = await import("../../src/modules/sales-invoices/invoice-service");
  const { saveSalesQuote } = await import("../../src/modules/sales-quotes/quote-service");
  const admin = (getSystemSqlite().prepare("SELECT id FROM user WHERE email = ?").get("admin@demo.local") as { id: string }).id;
  const { id } = createBusiness({ name: `Way back ${Date.now()}`, country: "United Arab Emirates", currency: "AED", financialYearStartMonth: 1 }, admin);
  // A new business has no account to be paid into.
  saveBankAccount(id, admin, { name: "Way back bank", currencyCode: "AED" } as never);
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
    // The invoice has an Edit of its own.
    await at(page, `/customers/${own.customerId}`);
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
  await convertTo(page, "delivery note");
  await at(page, "/sales/delivery-notes/new");
  await cancel(page);
  await at(page, `/sales/quotes/${own.quoteId}`);
  await convertTo(page, "delivery note");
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
  await page.getByRole("menuitem", { name: "Refund or cancel" }).click();
  await page.getByRole("dialog").getByRole("radio", { name: "Goods came back" }).click();
  await page.getByRole("dialog").getByRole("link", { name: "Open full form" }).click();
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
  const button = page.getByRole("button", { name: "Save", exact: true });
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

test("two tabs on one invoice: each cell is kept, and what both changed is named and can be chosen", async ({ page, context }) => {
  const edit = `${own.base}/sales/invoices/${own.invoiceId}/edit`;
  const cell = (tab: Page, name: string) => tab.getByLabel(`Line 1 ${name}`, { exact: true });
  // A cell is entered first: the grid moves the cursor in it.
  const type = async (tab: Page, name: string, value: string) => {
    await cell(tab, name).click();
    await cell(tab, name).fill(value);
    await expect(cell(tab, name)).toHaveValue(value);
  };
  const stored = () => read("SELECT (quantity_micros / 10000) || ' x ' || unit_price_minor || ' ' || description FROM sales_invoice_lines WHERE invoice_id = ?", own.invoiceId);
  await page.goto(edit);
  await type(page, "quantity", "9");
  await type(page, "description", "Mine");
  const other = await context.newPage();
  await other.goto(edit);
  await type(other, "description", "Theirs");
  await type(other, "unit price", "777");
  await save(other);
  await expect(other.getByText("Changes saved")).toBeVisible();
  await other.close();

  await save(page);
  await page.getByRole("button", { name: "Show the new version" }).click();
  await page.getByRole("button", { name: "Continue", exact: true }).click();
  const choice = page.getByRole("alert").filter({ hasText: "Line 1 description" });
  await expect(choice).toBeVisible();
  await expect(cell(page, "quantity")).toHaveValue("9");
  await expect(cell(page, "unit price")).toHaveValue(/^777/);
  await expect(cell(page, "description")).toHaveValue("Theirs");
  await choice.getByRole("button", { name: "Use mine" }).click();
  await expect(cell(page, "description")).toHaveValue("Mine");
  await expect(cell(page, "unit price")).toHaveValue(/^777/);
  await save(page);
  await at(page, `/sales/invoices/${own.invoiceId}`);
  expect(stored()).toBe("9 x 77700 Mine");
});

test("the first Back after a save or Cancel leads to the page before the one the form was opened from", async ({ page }) => {
  for (const leave of [save, cancel]) {
    await page.goto(`${own.base}/customers?q=back`);
    await page.getByRole("main").getByRole("link", { name: own.customerName }).click();
    await page.getByRole("link", { name: "Edit", exact: true }).click();
    const code = String(Date.now() % 100_000);
    if (leave === save) await page.getByLabel("Postal code").fill(code);
    await expect(page.getByLabel("Postal code")).toBeVisible();
    await leave(page);
    await at(page, `/customers/${own.customerId}`);
    if (leave === save) await expect(page.getByRole("main").getByText(code)).toBeVisible();
    await page.waitForTimeout(500);
    await page.goBack();
    await expect(page).toHaveURL(new RegExp(`${own.base}/customers\\?q=back$`));
  }
});

test("saving an edit opened by its address stays on the record, never a page further back", async ({ page }) => {
  const record = `/customers/${own.customerId}`;
  // A full page load takes long enough for a second step back to come in between.
  await page.route(`**${own.base}${record}`, async (route) => { await new Promise((resolve) => setTimeout(resolve, 400)); await route.continue(); });
  await page.goto(`${own.base}/suppliers`);
  await page.goto(`${own.base}${record}`);
  await page.goto(`${own.base}${record}/edit`);
  await page.getByLabel("Postal code").fill(String(Date.now() % 100_000));
  await save(page);
  await at(page, record);
  await page.waitForTimeout(2_000);
  await at(page, record);
});

test("Back after a save leads to the page before the form, without the message again", async ({ page }) => {
  await page.goto(`${own.base}/customers?q=back`);
  await page.getByRole("main").getByRole("link", { name: own.customerName }).click();
  await page.getByRole("link", { name: "Edit", exact: true }).click();
  await page.getByLabel("Postal code").fill(String(Date.now() % 100_000));
  await save(page);
  const message = page.getByText("Changes saved");
  await expect(message).toBeVisible();
  // A message under the pointer stays.
  await page.mouse.move(400, 200);
  await expect(message).toBeHidden({ timeout: 10_000 });
  await page.getByLabel("Business modules").getByRole("link", { name: "Suppliers", exact: true }).click();
  await at(page, "/suppliers");
  await page.goBack();
  await at(page, `/customers/${own.customerId}`);
  await page.waitForTimeout(500);
  await expect(message).toBeHidden();
});

test("a window with typed text asks before it closes; what was typed goes along to the full form", async ({ page }) => {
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

test("what follows the supplier and the rate by itself leaves text alone that is put back", async ({ page }) => {
  const { getSystemSqlite } = await import("../../src/core/db/system");
  const { setOtherCurrencies } = await import("../../src/modules/currency/exchange-rate");
  const { createSupplier } = await import("../../src/modules/suppliers/supplier-service");
  const { updateTaxSettings } = await import("../../src/modules/tax/tax-settings-service");
  const admin = (getSystemSqlite().prepare("SELECT id FROM user WHERE email = ?").get("admin@demo.local") as { id: string }).id;
  const business = own.base.replace("/b/", "");
  setOtherCurrencies(business, admin, true);
  updateTaxSettings(business, admin, { vatRegistered: true, trn: "100000000000003", vatRegistrationEffectiveDate: "2020-01-01", defaultSupplyEmirate: "dubai" } as never);
  createSupplier(business, admin, { name: "Abroad supplier", countryCode: "US", isActive: true } as never);

  await page.goto(`${own.base}/purchases/invoices/new`);
  const tax = page.getByRole("combobox", { name: "Default tax" });
  await expect(tax).toContainText("5%");
  const standard = (await tax.textContent())!.trim();
  await page.getByRole("combobox", { name: "Supplier", exact: true }).click();
  await page.getByRole("option", { name: "Abroad supplier" }).click();
  // The form follows the supplier.
  await expect(tax).toContainText(/reverse/i);
  await page.getByLabel("Line 1 description", { exact: true }).fill("Parts");
  await page.getByLabel("Line 1 unit price", { exact: true }).fill("100");
  // The person knows better: 5% and the rate of the paper.
  await tax.click();
  await page.getByRole("option", { name: standard, exact: true }).click();
  await page.getByRole("combobox", { name: "Currency" }).click();
  await page.getByRole("option", { name: /USD/ }).click();
  await page.getByLabel("Exchange rate, AED for 1 USD").fill("3.7");
  await page.goBack();
  await page.goto(`${own.base}/purchases/invoices/new`);
  await page.getByRole("button", { name: "Continue", exact: true }).click();
  await expect(page.getByLabel("Line 1 description", { exact: true })).toHaveValue("Parts");
  await expect(page.getByLabel("Exchange rate, AED for 1 USD")).toHaveValue("3.7");
  await expect(page.getByLabel("Line 1 unit price", { exact: true })).toHaveValue(/^100/);
  await expect(tax).toHaveText(standard);
});

test("what arrived in the bank, typed beside an invoice, goes along to the full form", async ({ page }) => {
  const { getSystemSqlite } = await import("../../src/core/db/system");
  const { setOtherCurrencies } = await import("../../src/modules/currency/exchange-rate");
  const { createInvoice } = await import("../../src/modules/sales-invoices/invoice-service");
  const admin = (getSystemSqlite().prepare("SELECT id FROM user WHERE email = ?").get("admin@demo.local") as { id: string }).id;
  const today = new Date().toISOString().slice(0, 10);
  const line = { itemId: "", description: "Dollars", quantity: "1", unitPrice: "100.00", taxCodeId: "tax-out-of-scope", projectId: "", discountType: "none", discountValue: "0", salesAccountId: read("SELECT id FROM accounts WHERE type = 'income' LIMIT 1") };
  setOtherCurrencies(own.base.replace("/b/", ""), admin, true);
  createInvoice(own.base.replace("/b/", ""), admin, { customerId: own.customerId, invoiceDate: today, dueDate: today, currencyCode: "USD", lines: [line] } as never, "post");
  await page.goto(`${own.base}/sales/invoices/${read("SELECT id FROM sales_invoices WHERE currency_code = 'USD'")}`);
  await page.getByRole("button", { name: "Record receipt", exact: true }).click();
  const panel = page.getByRole("dialog", { name: "Record receipt" });
  // The bank statement says dirhams; the rate follows from them.
  const arrived = "Arrived in Way back bank (AED)";
  await expect(panel.getByLabel(arrived)).toHaveValue("367.25");
  await expect(panel.getByText("1 USD = 3.6725 AED")).toBeVisible();
  await panel.getByLabel(arrived).fill("365");
  await expect(panel.getByText("1 USD = 3.65 AED")).toBeVisible();
  await panel.getByRole("link", { name: "Open full form" }).click();
  await at(page, "/sales/receipts/new");
  await expect(page.getByLabel(arrived)).toHaveValue(/^365(\.00)?$/);
  await expect(page.getByText("1 USD = 3.65 AED")).toBeVisible();
  // A slip is asked about before anything is saved.
  await page.getByLabel(arrived).fill("3650");
  await page.getByRole("button", { name: "Post receipt", exact: true }).click();
  const question = page.getByRole("alertdialog", { name: "1 USD = 36.5 AED?" });
  await expect(question).toContainText("The last rate was 3.6725 (Central Bank).");
  await question.getByRole("button", { name: "Change it" }).click();
  await expect(page.getByLabel(arrived)).toBeFocused();
  await page.getByLabel(arrived).fill("365");
  await page.getByRole("button", { name: "Post receipt", exact: true }).click();
  await expect(page.getByText("Receipt posted").first()).toBeVisible();
  expect(Number(read("SELECT exchange_rate_to_base FROM receipts WHERE currency_code = 'USD'"))).toBe(3.65);
});

test("a rate typed by hand is a change of the form; one the app fills in is not", async ({ page }) => {
  const { getSystemSqlite } = await import("../../src/core/db/system");
  const { createInvoice } = await import("../../src/modules/sales-invoices/invoice-service");
  const { savePurchaseInvoice } = await import("../../src/modules/purchase-invoices/purchase-invoice-service");
  const { saveSalesQuote } = await import("../../src/modules/sales-quotes/quote-service");
  const { createSupplier } = await import("../../src/modules/suppliers/supplier-service");
  const { saveCurrency, saveExchangeRate } = await import("../../src/modules/currency/exchange-rate");
  const admin = (getSystemSqlite().prepare("SELECT id FROM user WHERE email = ?").get("admin@demo.local") as { id: string }).id;
  const business = own.base.replace("/b/", "");
  const today = new Date().toISOString().slice(0, 10);
  saveCurrency(business, admin, { code: "EUR", name: "Euro", symbol: "", minorUnit: 2, isActive: true });
  const supplierId = createSupplier(business, admin, { name: "Euro supplier", isActive: true } as never) as unknown as string | { id: string };
  const line = { itemId: "", description: "Euros", quantity: "1", unitPrice: "100.00", taxCodeId: "tax-out-of-scope", projectId: "", discountType: "none", discountValue: "0" };
  const euro = { customerId: own.customerId, currencyCode: "EUR", date: today, invoiceDate: today, dueDate: today };
  const idOf = (saved: unknown) => (typeof saved === "string" ? saved : (saved as { id: string }).id);
  const drafts = {
    "sales/invoices": idOf(createInvoice(business, admin, { ...euro, lines: [{ ...line, salesAccountId: read("SELECT id FROM accounts WHERE type = 'income' LIMIT 1") }] } as never, "draft")),
    "sales/quotes": idOf(saveSalesQuote(business, admin, { ...euro, lines: [line] } as never, "draft")),
    "purchases/invoices": idOf(savePurchaseInvoice(business, admin, { ...euro, supplierId: idOf(supplierId), supplierInvoiceNumber: "EUR-1", lines: [{ ...line, expenseAccountId: read("SELECT id FROM accounts WHERE type = 'expense' LIMIT 1") }] } as never, "draft")),
  };
  // Drafts saved without a rate; the form fills this one in.
  saveExchangeRate(business, admin, { currencyCode: "EUR", rateDate: today, rateToBase: "4.30", source: "CBUAE" });
  const rate = page.getByLabel("Exchange rate, AED for 1 EUR");
  const question = page.getByText("Leave without saving?");
  const list = (path: string) => page.getByRole("navigation", { name: "Business modules" }).locator(`a[href="${own.base}/${path}"]`).click();
  const forms = [...Object.entries(drafts).map(([path, id]) => [path, `${path}/${id}/edit`]), ["sales/receipts", `sales/receipts/new?customerId=${own.customerId}&currency=EUR`]];
  for (const [path, form] of forms) {
    // Money goes by what arrived in the bank: the rate of the day stands under that field.
    const money = path === "sales/receipts";
    const field = money ? page.getByLabel("Arrived in Way back bank (AED)") : rate;
    const filledIn = async () => {
      if (money) await expect(page.getByText("1 EUR = 4.3 AED")).toBeVisible();
      else await expect(rate).toHaveValue("4.30");
    };
    await page.goto(`${own.base}/${form}`);
    await filledIn();
    await list(path);
    await at(page, `/${path}`);
    await page.goto(`${own.base}/${form}`);
    await filledIn();
    await field.fill("43.0");
    await list(path);
    await expect(question, path).toBeVisible();
    await page.getByRole("button", { name: "Leave", exact: true }).click();
    await at(page, `/${path}`);
    await page.goto(`${own.base}/${form}`);
    await page.getByRole("button", { name: "Continue", exact: true }).click();
    await expect(field).toHaveValue("43.0");
  }
});

test("a business opened twice by its address is not loaded a third time by itself", async ({ page }) => {
  const loads: string[] = [];
  page.on("request", (request) => { if (request.isNavigationRequest() && request.frame() === page.mainFrame()) loads.push(request.url()); });
  await page.goto(`${own.base}/overview`);
  await page.goto(own.base);
  await at(page, "/overview");
  await page.waitForTimeout(1_500);
  // The overview, the business's address and the overview it leads to.
  expect(loads).toHaveLength(3);
});

test("a list opened while a new form is still starting stays open", async ({ page }) => {
  const cdp = await page.context().newCDPSession(page);
  for (const rate of [1, 4]) {
    await cdp.send("Emulation.setCPUThrottlingRate", { rate });
    for (let round = 0; round < 3; round++) {
      await page.goto(`${own.base}/sales/invoices/new`, { waitUntil: "domcontentloaded" });
      const tax = page.getByLabel("Default tax", { exact: true });
      await tax.click();
      await expect(tax).toHaveAttribute("aria-expanded", "true");
      await page.waitForTimeout(1_000);
      await expect(tax).toHaveAttribute("aria-expanded", "true");
    }
  }
});
