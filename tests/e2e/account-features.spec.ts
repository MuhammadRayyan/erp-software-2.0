import { test, expect, type Page } from "@playwright/test";
import { demoBusinessId, login } from "./helpers/session";
import { selectComboboxOption } from "./helpers/combobox";

// Platform admin: a new account is created without a password or modules,
// waits as "Not invited" until an invite is sent, and is edited and deleted
// from its own page. Features the platform admin switches off for an account
// disappear from every business it owns (platform admin visiting included),
// and come back when switched on. The users page draws permissions as a table.
//
// The e2e server has no platform SMTP, so "Send invite" never sends mail: it
// shows the link to copy instead (and the account counts as invited).

const toast = (page: Page, text: string | RegExp) => page.locator("[data-sonner-toast]").filter({ hasText: text });

async function superAdminId() {
  const { getSystemSqlite } = await import("../../src/core/db/system");
  return (getSystemSqlite().prepare("SELECT id FROM user WHERE email = ?").get("admin@demo.local") as { id: string }).id;
}

/**
 * An account owned by an ordinary (non platform-admin) owner, with one business
 * and one posted sales invoice. The demo businesses all belong to the platform
 * admin, whose own businesses always have every feature.
 */
async function accountWithInvoice() {
  const { createTenantAccount } = await import("../../src/core/admin/tenant-service");
  const { createBusiness } = await import("../../src/core/businesses/business-service");
  const { getBusinessDb } = await import("../../src/core/db/business");
  const { createCustomer } = await import("../../src/modules/customers/customer-service");
  const { createInvoice } = await import("../../src/modules/sales-invoices/invoice-service");
  const stamp = Date.now();
  const owner = await createTenantAccount(
    { name: `Feature Owner ${stamp}`, email: `feature-owner-${stamp}@example.invalid`, maxBusinesses: 2, maxUsers: 2 },
    await superAdminId(),
  );
  const business = createBusiness({ name: `Feature Gate Trading ${stamp}`, country: "United Arab Emirates", currency: "AED", financialYearStartMonth: 1 }, owner.id);
  const { sqlite } = getBusinessDb(business.id, owner.id);
  const settings = sqlite.prepare("SELECT default_sales_account_id AS sales FROM business_accounting_settings WHERE id = 'default'").get() as { sales: string };
  const customerId = createCustomer(business.id, owner.id, { name: `Gate customer ${stamp}`, email: "gate.customer@example.invalid", defaultCurrencyCode: "AED" } as never) as unknown as string;
  const date = "2026-12-01";
  const invoiceId = createInvoice(business.id, owner.id, {
    customerId, invoiceDate: date, taxDate: date, dueDate: date,
    lines: [{ description: "Gate work", quantity: "1", unitPrice: "250.00", salesAccountId: settings.sales, taxCodeId: "tax-out-of-scope" }],
  }, "post");
  return { ownerId: owner.id, businessId: business.id, invoiceId: invoiceId as unknown as string };
}

async function openFeaturesTab(page: Page, accountId: string) {
  await page.goto(`/admin/tenants/${accountId}?tab=features`);
  await expect(page.getByRole("tab", { name: "Features" })).toHaveAttribute("aria-selected", "true");
}

/** Sets features on the open Features tab and saves (when anything changed). */
async function setFeatures(page: Page, wanted: Record<string, boolean>) {
  let changed = false;
  for (const [label, on] of Object.entries(wanted)) {
    const box = page.getByRole("checkbox", { name: label, exact: true });
    if ((await box.isChecked()) !== on) {
      await box.click();
      changed = true;
    }
    await expect(box).toBeChecked({ checked: on });
  }
  if (!changed) return;
  const featuresCard = page.locator("section").filter({ has: page.getByRole("heading", { name: "Features", exact: true }) });
  await featuresCard.getByRole("button", { name: "Save", exact: true }).click();
  await expect(toast(page, "Features saved")).toBeVisible();
}

test.describe("Platform admin: accounts and features", () => {
  test("create an account, send the invite, set features, edit the owner and delete it", async ({ page }) => {
    test.setTimeout(150_000);
    await login(page, "admin");
    const stamp = Date.now();
    const email = `new-account-${stamp}@example.invalid`;
    const name = `New Account ${stamp}`;

    // The New account dialog: owner, account type (Full or Trial, with its length) and limits; nothing else.
    await page.goto("/admin");
    await expect(page.getByRole("heading", { name: "Accounts", exact: true })).toBeVisible();
    await page.getByRole("button", { name: "New account" }).click();
    const dialog = page.getByRole("dialog", { name: "New account" });
    await expect(dialog).toBeVisible();
    await expect(dialog.getByLabel("Owner name")).toBeVisible();
    await expect(dialog.getByLabel("Email")).toBeVisible();
    await expect(dialog.getByLabel("Plan")).toHaveCount(0);
    await expect(dialog.getByLabel("Businesses")).toBeVisible();
    await expect(dialog.getByLabel("Users")).toBeVisible();
    await expect(dialog.getByLabel("Trial days")).toHaveCount(0);
    await expect(dialog.getByLabel("Account type")).toContainText("Full");
    await expect(dialog.getByLabel("Trial length")).toHaveCount(0);
    await selectComboboxOption(page, dialog.getByLabel("Account type"), "Trial");
    await expect(dialog.getByLabel("Trial length")).toContainText("15 days");
    await selectComboboxOption(page, dialog.getByLabel("Account type"), "Full");
    await expect(dialog.getByLabel("Trial length")).toHaveCount(0);
    await expect(dialog.getByRole("checkbox")).toHaveCount(0);
    await expect(dialog.getByText(/password/i)).toHaveCount(0);
    await expect(dialog.getByText(/modules/i)).toHaveCount(0);
    await expect(dialog.getByText(/invite/i)).toHaveCount(0);

    // Validation before anything is sent.
    await dialog.getByRole("button", { name: "Create account" }).click();
    await expect(dialog.getByText("Enter at least 2 characters.")).toBeVisible();
    await expect(dialog.getByText("Enter a valid email address.")).toBeVisible();

    await dialog.getByLabel("Owner name").fill(name);
    await dialog.getByLabel("Email").fill(email.toUpperCase());
    await dialog.getByLabel("Businesses").fill("2");
    await dialog.getByLabel("Users").fill("4");
    await dialog.getByRole("button", { name: "Create account" }).click();

    await expect(page).toHaveURL(/\/admin\/tenants\/[^/?]+$/);
    const accountId = new URL(page.url()).pathname.split("/").pop()!;
    await expect(page.getByRole("heading", { name, exact: true })).toBeVisible();
    // The email is stored in lower case.
    await expect(page.getByText(`${email} · Created`)).toBeVisible();
    await expect(page.getByText("Not invited", { exact: true })).toBeVisible();

    // Tabs.
    const tabs = page.getByRole("tablist", { name: "Account sections" });
    await expect(tabs.getByRole("tab", { name: "Limits" })).toBeVisible();
    await expect(tabs.getByRole("tab", { name: "Features" })).toBeVisible();
    await expect(tabs.getByRole("tab", { name: /^Businesses/ })).toBeVisible();
    await expect(tabs.getByRole("tab", { name: /^Team/ })).toBeVisible();
    await expect(page.getByRole("textbox", { name: "Businesses" })).toHaveValue("2");
    await expect(page.getByRole("textbox", { name: "Users" })).toHaveValue("4");
    await expect(page.getByLabel("Account type")).toContainText("Full");

    // Actions menu.
    const actions = page.getByRole("button", { name: "Actions" });
    await actions.click();
    const menu = page.getByRole("menu");
    await expect(menu.getByRole("menuitem", { name: "Send invite" })).toBeVisible();
    await expect(menu.getByRole("menuitem", { name: "Edit owner" })).toBeVisible();
    await expect(menu.getByRole("menuitem", { name: "Delete account" })).toBeVisible();

    // No platform email here: the link is shown instead, and the account is now invited.
    await menu.getByRole("menuitem", { name: "Send invite" }).click();
    const linkDialog = page.getByRole("dialog", { name: "Email not sent" });
    await expect(linkDialog).toBeVisible();
    await expect(linkDialog.getByLabel("Link")).toHaveValue(/token=/);
    await linkDialog.getByRole("button", { name: "Done" }).click();
    await page.reload();
    await expect(page.getByText("Invited", { exact: true })).toBeVisible();
    await expect(page.getByText("Not invited", { exact: true })).toHaveCount(0);
    await actions.click();
    await expect(page.getByRole("menu").getByRole("menuitem", { name: "Resend invite" })).toBeVisible();
    await page.keyboard.press("Escape");

    // Features tab: modules checklist and grouped features.
    await page.getByRole("tab", { name: "Features" }).click();
    await expect(page).toHaveURL(/[?&]tab=features/);
    const modulesCard = page.locator("section").filter({ has: page.getByRole("heading", { name: "Modules", exact: true }) });
    await expect(modulesCard.getByRole("checkbox", { name: "Sales & invoicing" })).toBeChecked();
    await expect(modulesCard.getByRole("checkbox", { name: /^Settings/ })).toBeDisabled();
    const featuresCard = page.locator("section").filter({ has: page.getByRole("heading", { name: "Features", exact: true }) });
    for (const [group, labels] of [
      ["PDFs", ["Print fields on each document", "Advanced PDF editor and HTML templates"]],
      ["Email", ["Email documents"]],
      ["Purchases", ["Scan bills with AI"]],
    ] as const) {
      const groupBlock = featuresCard.locator("div.space-y-2").filter({ has: page.getByText(group, { exact: true }) });
      for (const label of labels) await expect(groupBlock.getByRole("checkbox", { name: label, exact: true })).toBeChecked();
    }
    const save = featuresCard.getByRole("button", { name: "Save", exact: true });
    await expect(save).toBeDisabled();
    await featuresCard.getByRole("checkbox", { name: "Email documents", exact: true }).click();
    await expect(save).toBeEnabled();
    await save.click();
    await expect(toast(page, "Features saved")).toBeVisible();
    await page.reload();
    await expect(page.getByRole("tab", { name: "Features" })).toHaveAttribute("aria-selected", "true");
    await expect(page.getByRole("checkbox", { name: "Email documents", exact: true })).not.toBeChecked();
    await expect(page.getByRole("checkbox", { name: "Print fields on each document", exact: true })).toBeChecked();

    // A module switched off takes its feature with it (greyed and off).
    await modulesCard.getByRole("checkbox", { name: "Purchases" }).click();
    await modulesCard.getByRole("button", { name: "Save", exact: true }).click();
    await expect(toast(page, "Modules saved")).toBeVisible();
    await expect(page.getByRole("checkbox", { name: "Scan bills with AI", exact: true })).not.toBeChecked();
    await expect(page.getByRole("checkbox", { name: "Scan bills with AI", exact: true })).toBeDisabled();

    // Edit owner.
    const newName = `Renamed Owner ${stamp}`;
    await actions.click();
    await page.getByRole("menuitem", { name: "Edit owner" }).click();
    const ownerDialog = page.getByRole("dialog", { name: "Edit owner" });
    await expect(ownerDialog.getByLabel("Owner name")).toHaveValue(name);
    await expect(ownerDialog.getByLabel("Email")).toHaveValue(email);
    await ownerDialog.getByLabel("Owner name").fill("X");
    await ownerDialog.getByRole("button", { name: "Save" }).click();
    await expect(ownerDialog.getByText("Enter at least 2 characters.")).toBeVisible();
    await ownerDialog.getByLabel("Owner name").fill(newName);
    await ownerDialog.getByRole("button", { name: "Save" }).click();
    await expect(toast(page, "Owner saved")).toBeVisible();
    await expect(ownerDialog).toBeHidden();
    await expect(page.getByRole("heading", { name: newName, exact: true })).toBeVisible();

    // Delete: only once the email is typed; then back on the accounts list without it.
    await actions.click();
    await page.getByRole("menuitem", { name: "Delete account" }).click();
    const deleteDialog = page.getByRole("alertdialog", { name: `Delete ${newName}?` });
    await expect(deleteDialog).toBeVisible();
    const confirm = deleteDialog.getByRole("button", { name: "Delete account" });
    await expect(confirm).toBeDisabled();
    await deleteDialog.getByLabel("Type the account email to confirm").fill("someone-else@example.invalid");
    await expect(confirm).toBeDisabled();
    await deleteDialog.getByLabel("Type the account email to confirm").fill(email.toUpperCase());
    await expect(confirm).toBeEnabled();
    await confirm.click();
    await expect(page).toHaveURL(/\/admin$/);
    await expect(toast(page, `${newName} deleted`)).toBeVisible();
    await expect(page.getByRole("heading", { name: "Accounts", exact: true })).toBeVisible();
    await expect(page.getByText(email)).toHaveCount(0);
    await expect(page.getByText(newName)).toHaveCount(0);
    await page.goto(`/admin/tenants/${accountId}`);
    await expect(page.getByRole("heading", { name: newName, exact: true })).toHaveCount(0);
  });

  test("features switched off disappear from the account's businesses and come back when switched on", async ({ page }) => {
    test.setTimeout(150_000);
    const { ownerId, businessId, invoiceId } = await accountWithInvoice();
    await login(page, "admin");
    await page.setViewportSize({ width: 1600, height: 1000 });
    const invoiceUrl = `/b/${businessId}/sales/invoices/${invoiceId}`;
    const emailButton = page.getByRole("button", { name: "Email", exact: true });
    const fieldsButton = page.getByRole("button", { name: /^Fields/ });
    const emailSetting = page.getByRole("link", { name: "Email", exact: true });

    // Everything on to begin with.
    await page.goto(invoiceUrl);
    await expect(page.locator("iframe[title='Document']")).toBeVisible();
    await expect(emailButton).toBeVisible();
    await expect(fieldsButton).toBeVisible();
    await page.goto(`/b/${businessId}/settings`);
    await expect(emailSetting).toBeVisible();

    try {
      await openFeaturesTab(page, ownerId);
      await setFeatures(page, { "Email documents": false, "Print fields on each document": false });

      await page.goto(invoiceUrl);
      await expect(page.locator("iframe[title='Document']")).toBeVisible();
      await expect(page.getByRole("link", { name: /PDF/ }).first()).toBeVisible();
      await expect(emailButton).toHaveCount(0);
      await expect(fieldsButton).toHaveCount(0);
      // The ?composeEmail=1 deep link does not open the compose dialog either.
      await page.goto(`${invoiceUrl}?composeEmail=1`);
      await expect(page.locator("iframe[title='Document']")).toBeVisible();
      await expect(page.getByRole("dialog")).toHaveCount(0);

      // Email stays in Settings for its Sent emails history: the page shows only that (no tab bar).
      await page.goto(`/b/${businessId}/settings/email`);
      await expect(page.getByText("No sent emails yet")).toBeVisible();
      for (const name of ["Connection", "Style & signature", "Templates", "Sent emails"]) await expect(page.getByRole("tab", { name })).toHaveCount(0);
    } finally {
      await openFeaturesTab(page, ownerId);
      await setFeatures(page, { "Email documents": true, "Print fields on each document": true });
    }

    await page.goto(invoiceUrl);
    await expect(emailButton).toBeVisible();
    await expect(fieldsButton).toBeVisible();
    await page.goto(`/b/${businessId}/settings`);
    await expect(emailSetting).toBeVisible();
  });
});

test("users and permissions: a standard member's rights as a table; Full access ticks the row", async ({ page }) => {
  await login(page, "admin");
  const businessId = demoBusinessId();
  await page.goto(`/b/${businessId}/settings/users`);
  await page.getByRole("link", { name: "Demo Standard User", exact: true }).click();
  await expect(page).toHaveURL(/\/settings\/users\/[^/?]+/);

  const table = page.locator("table").filter({ has: page.getByRole("columnheader", { name: /Full access/ }) });
  await expect(table).toBeHidden();
  await page.getByText("Detailed rights", { exact: true }).click();
  await expect(table).toBeVisible();
  for (const column of ["Module", "Full access", "View", "Create", "Edit", "Delete", "Post", "Export"]) {
    await expect(table.getByRole("columnheader", { name: new RegExp(`^${column}`) })).toBeVisible();
  }

  const row = "Inventory";
  const full = page.getByRole("checkbox", { name: `${row}: Full access`, exact: true });
  await expect(full).toBeVisible();
  await expect(full).not.toBeChecked();
  await full.click();
  await expect(full).toBeChecked();
  for (const right of ["View", "Create", "Edit", "Delete", "Export"]) {
    await expect(page.getByRole("checkbox", { name: `${row}: ${right}`, exact: true })).toBeChecked();
  }
  // Clearing one right leaves the row partly ticked.
  await page.getByRole("checkbox", { name: `${row}: Delete`, exact: true }).click();
  await expect(full).not.toBeChecked();
  await expect(page.getByRole("checkbox", { name: `${row}: View`, exact: true })).toBeChecked();
  // Nothing is saved: the test ends without the Save button.
});
