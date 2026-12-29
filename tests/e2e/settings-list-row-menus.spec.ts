import { test, expect, type Page } from "@playwright/test";
import { readFileSync } from "node:fs";
import { demoBusinessId, openDemoBusiness } from "./helpers/session";

// Tax codes, custom fields, bank rules and the chart of accounts open a row on
// click. Settings lists show Edit and Delete on the row and keep the rest in
// the row "⋯" menu.
// Payroll lists with no records show the shared empty state; a filter that
// matches nothing keeps the table's no-match card.

const stamp = () => Date.now().toString().slice(-6);

async function adminId() {
  const { getSystemSqlite } = await import("../../src/core/db/system");
  return (getSystemSqlite().prepare("SELECT id FROM user WHERE email = ?").get("admin@demo.local") as { id: string }).id;
}

async function openRowMenu(page: Page, name: string) {
  const trigger = page.getByRole("button", { name: `Actions for ${name}`, exact: true });
  // A click before the list has hydrated does nothing; retry until the menu opens.
  await expect(async () => {
    if (!(await page.getByRole("menu").isVisible())) await trigger.click();
    await expect(page.getByRole("menu")).toBeVisible({ timeout: 1_000 });
  }).toPass({ timeout: 15_000 });
  return page.getByRole("menu");
}

test.describe("Settings lists: row click and row menu", () => {
  test.beforeEach(async ({ page }) => {
    await openDemoBusiness(page);
  });

  test("tax codes: row and its Edit button open the editor; menu holds one Activate / Deactivate toggle", async ({ page }) => {
    const businessId = demoBusinessId();
    const name = `Row menu tax ${stamp()}`;
    await page.goto(`/b/${businessId}/settings/tax?tab=codes`);
    await page.getByRole("button", { name: "New tax code", exact: true }).click();
    const create = page.getByRole("dialog");
    await create.getByLabel(/^Name/).fill(name);
    await create.getByRole("button", { name: "Create tax code", exact: true }).click();
    await expect(create).toBeHidden();

    const row = page.locator("tr", { hasText: name });
    await expect(row).toContainText("Active");
    // One that is used can't be deleted; this one is not used yet.
    await expect(row.getByRole("button", { name: `Delete ${name}`, exact: true })).toBeVisible();

    // Clicking the row opens the same dialog the menu's Edit opens.
    await row.getByText(name, { exact: true }).click();
    await expect(page.getByRole("dialog").getByRole("heading", { name: "Edit tax code" })).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(page.getByRole("dialog")).toBeHidden();

    await row.getByRole("button", { name: `Edit ${name}`, exact: true }).click();
    await expect(page.getByRole("dialog").getByRole("heading", { name: "Edit tax code" })).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(page.getByRole("dialog")).toBeHidden();

    let menu = await openRowMenu(page, name);
    await expect(menu.getByRole("menuitem", { name: "Edit", exact: true })).toHaveCount(0);
    await expect(menu.getByRole("menuitem", { name: "Activate", exact: true })).toHaveCount(0);
    // Choosing a menu item must not also open the row's editor.
    await menu.getByRole("menuitem", { name: "Deactivate", exact: true }).click();
    await expect(page.getByText("Deactivated 1 tax code")).toBeVisible();
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await expect(row).toContainText("Inactive");

    menu = await openRowMenu(page, name);
    await expect(menu.getByRole("menuitem", { name: "Deactivate", exact: true })).toHaveCount(0);
    await menu.getByRole("menuitem", { name: "Activate", exact: true }).click();
    await expect(page.getByText("Activated 1 tax code", { exact: true })).toBeVisible();
    await expect(row.getByText("Inactive", { exact: true })).toHaveCount(0);
  });

  test("custom fields: row opens the editor; Move up / Move down live in the menu, Delete on the row", async ({ page }) => {
    const businessId = demoBusinessId();
    const { createCustomFieldDefinition } = await import("../../src/modules/custom-fields/custom-field-service");
    const admin = await adminId();
    const first = `Row menu A ${stamp()}`;
    const second = `Row menu B ${stamp()}`;
    for (const name of [first, second]) {
      createCustomFieldDefinition(businessId, admin, { entityType: "customer", name, fieldType: "text", selectOptions: [], isRequired: false, showInList: false, showOnPdf: false });
    }
    await page.goto(`/b/${businessId}/settings/custom-fields`);
    const customers = page.locator("section", { has: page.getByRole("heading", { name: /^Customers/ }) });
    const names = () => customers.locator("tbody tr td:first-child").allInnerTexts();
    await expect(customers.locator("tr", { hasText: second })).toBeVisible();
    await expect(customers.getByRole("button", { name: `Move ${first} up` })).toHaveCount(0);

    // Moving the last-but-one field down puts it after the other.
    let menu = await openRowMenu(page, first);
    await expect(menu.getByRole("menuitem", { name: "Move up", exact: true })).toBeVisible();
    await menu.getByRole("menuitem", { name: "Move down", exact: true }).click();
    await expect.poll(async () => {
      const order = await names();
      return order.findIndex((text) => text.startsWith(second)) < order.findIndex((text) => text.startsWith(first));
    }).toBe(true);
    menu = await openRowMenu(page, first);
    await expect(menu.getByRole("menuitem", { name: "Move down", exact: true })).toHaveAttribute("data-disabled", "");
    await page.keyboard.press("Escape");

    await customers.locator("tr", { hasText: second }).getByRole("cell").nth(1).click();
    const dialog = page.getByRole("dialog");
    await expect(dialog.getByRole("heading", { name: "Edit custom field" })).toBeVisible();
    await expect(dialog.getByLabel(/^Name/)).toHaveValue(second);
    await page.keyboard.press("Escape");

    for (const name of [first, second]) {
      await customers.getByRole("button", { name: `Delete ${name}`, exact: true }).click();
      await page.getByRole("dialog").getByRole("button", { name: "Delete field" }).click();
      await expect(customers.locator("tr", { hasText: name })).toHaveCount(0);
    }
  });

  test("bank rules: row opens the editor and the table uses the standard list styling", async ({ page }) => {
    const businessId = demoBusinessId();
    const { createBankRule } = await import("../../src/modules/banking/bank-rule-service");
    const { getBusinessDb } = await import("../../src/core/db/business");
    const admin = await adminId();
    const expense = (getBusinessDb(businessId, admin).sqlite.prepare("SELECT id FROM accounts WHERE type = 'expense' AND is_active = 1 LIMIT 1").get() as { id: string }).id;
    const name = `Row click rule ${stamp()}`;
    createBankRule(businessId, admin, { name, matchText: "ROWCLICK", targetAccountId: expense });

    await page.goto(`/b/${businessId}/settings/bank-rules`);
    const table = page.locator("table.data-table");
    await expect(table).not.toHaveClass(/text-xs/);
    const row = page.locator("tr", { hasText: name });
    await row.getByText("ROWCLICK").click();
    const dialog = page.getByRole("dialog");
    await expect(dialog.getByRole("heading", { name: "Edit bank rule" })).toBeVisible();
    await page.keyboard.press("Escape");

    await expect(row.getByRole("button", { name: `Edit ${name}`, exact: true })).toBeVisible();
    await expect(row.getByRole("button", { name: `Delete ${name}`, exact: true })).toBeVisible();
    const menu = await openRowMenu(page, name);
    await expect(menu.getByRole("menuitem", { name: "Deactivate", exact: true })).toBeVisible();
    await expect(menu.getByRole("menuitem", { name: "Delete", exact: true })).toHaveCount(0);
    await page.keyboard.press("Escape");
    await expect(page.getByRole("dialog")).toHaveCount(0);
  });

  test("chart of accounts: the pencil opens the editor; the row and the balance open the ledger", async ({ page }) => {
    const businessId = demoBusinessId();
    await page.goto(`/b/${businessId}/accounting/chart-of-accounts`);
    const row = page.locator("table.data-table tbody tr[data-account-row]").first();
    const accountName = (await row.getAttribute("data-account-row"))!;
    const name = row.locator("td").first().getByText(accountName, { exact: true });
    await expect(name).toHaveClass(/text-primary/);
    await name.click();
    await expect(page.getByRole("heading", { name: "General ledger", level: 1 })).toBeVisible();
    await page.goBack();
    await row.getByRole("button", { name: `Edit ${accountName}`, exact: true }).click();
    const dialog = page.getByRole("dialog");
    await expect(dialog.getByRole("heading", { name: "Edit account" })).toBeVisible();
    await expect(dialog.getByLabel(/^Name/)).toHaveValue(accountName);
    await page.keyboard.press("Escape");
    await expect(dialog).toBeHidden();

    await row.getByRole("link", { name: /\d/ }).click();
    await expect(page).toHaveURL(/\/reports\/general-ledger\?accountId=/);
    await expect(page.getByRole("dialog")).toHaveCount(0);
  });
});

test.describe("Payroll lists: empty state vs no match", () => {
  test.beforeEach(async ({ page }) => {
    await openDemoBusiness(page);
  });

  test("a business with no payroll records shows the shared empty state with its create button", async ({ page }) => {
    const { createBusiness } = await import("../../src/core/businesses/business-service");
    const admin = await adminId();
    const business = createBusiness({ name: `Empty payroll ${stamp()}`, country: "United Arab Emirates", currency: "AED", financialYearStartMonth: 1 }, admin);

    for (const [path, title, button] of [
      ["employees", "No employees yet", "New employee"],
      ["payments", "No salary payments yet", "New salary payment"],
      ["advances", "No advances yet", "Give advance"],
    ] as const) {
      await page.goto(`/b/${business.id}/payroll/${path}`);
      const empty = page.getByText(title, { exact: true });
      await expect(empty).toBeVisible();
      // Title and action only: no instructional text, no filter toolbar.
      await expect(page.getByText("Try a different search or status.")).toHaveCount(0);
      await expect(page.getByRole("button", { name: "Columns", exact: true })).toHaveCount(0);
      const main = page.locator("main");
      await expect(main.getByRole("link", { name: button, exact: true })).toHaveCount(2);
    }
    // Payslips open on a month: what is missing there is somebody to pay.
    await page.goto(`/b/${business.id}/payroll/payslips?month=2026-10`);
    await expect(page.getByText("No employees in October 2026", { exact: true })).toBeVisible();
    await expect(page.locator("main").getByRole("link", { name: "New employee", exact: true })).toBeVisible();
    await expect(page.locator("main").getByRole("button", { name: /Post payslips|Pay \(/ })).toHaveCount(0);
  });

  test("a search that matches nothing keeps the table's no-match card", async ({ page }) => {
    const meta = JSON.parse(readFileSync(process.env.ERP_BROWSER_META!, "utf8")) as { foreignBusinessId: string };
    await page.goto(`/b/${meta.foreignBusinessId}/payroll/employees?q=zz-no-such-employee`);
    await expect(page.getByText("No employees match these filters", { exact: true })).toBeVisible();
    await expect(page.getByRole("button", { name: "Clear filters", exact: true })).toBeVisible();
    await expect(page.getByText("No employees yet", { exact: true })).toHaveCount(0);
  });
});
