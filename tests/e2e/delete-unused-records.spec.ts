import { expect, test, type Page } from "@playwright/test";
import { demoBusinessId, openDemoBusiness } from "./helpers/session";

// Delete in the row menus: an unused record goes, one in use stays and says why.

const run = Date.now().toString(36);

test.beforeEach(async ({ page }) => {
  await openDemoBusiness(page);
});

async function addCustomer(page: Page, name: string) {
  await page.goto(`/b/${demoBusinessId()}/customers/new`);
  await page.getByLabel(/^Customer name/).fill(name);
  await page.getByRole("button", { name: /^(Create|Save)( customer)?$/ }).click();
  await expect(page).toHaveURL(/\/customers\/[a-f0-9-]{36}/);
}

async function askDelete(page: Page, name: string) {
  const dialog = page.getByRole("alertdialog");
  // The list refreshes once just after it opens, which closes a menu opened before that; retry until the question is asked.
  await expect(async () => {
    if (await dialog.isVisible()) return;
    if (!(await page.getByRole("menu").isVisible())) await page.getByRole("button", { name: `Actions for ${name}`, exact: true }).click({ timeout: 1_000 });
    await page.getByRole("menuitem", { name: "Delete", exact: true }).click({ timeout: 1_000 });
    await expect(dialog).toBeVisible({ timeout: 1_000 });
  }).toPass({ timeout: 15_000 });
  return dialog;
}

test("customers: one from the row menu, several at once, and one in use", async ({ page }) => {
  const names = [1, 2, 3].map((n) => `Delete ${run} ${n}`);
  for (const name of names) await addCustomer(page, name);
  const list = `/b/${demoBusinessId()}/customers?q=`;

  await page.goto(`${list}${run}`);
  await expect(page.locator("tbody tr")).toHaveCount(3);
  let dialog = await askDelete(page, names[0]);
  await dialog.getByRole("button", { name: "Delete customer" }).click();
  await expect(page.getByText("Deleted 1 customer", { exact: true })).toBeVisible();
  await expect(page.locator("tbody tr")).toHaveCount(2);

  for (const name of names.slice(1)) await page.locator("tbody tr", { hasText: name }).getByRole("checkbox").check();
  await page.getByRole("button", { name: "Delete (2)" }).click();
  await page.getByRole("alertdialog").getByRole("button", { name: "Delete customers" }).click();
  await expect(page.getByText("Deleted 2 customers", { exact: true })).toBeVisible();

  await page.goto(`${list}ABC Trading`);
  dialog = await askDelete(page, "ABC Trading LLC");
  await dialog.getByRole("button", { name: "Delete customer" }).click();
  await expect(dialog).toContainText(/ABC Trading LLC is used by .+ can't be deleted\. Make it inactive instead\./);
  await dialog.getByRole("button", { name: "Cancel" }).click();
  await expect(page.locator("tbody tr", { hasText: "ABC Trading LLC" })).toBeVisible();
});

test("suppliers, items and accounts have Delete in the row menu", async ({ page }) => {
  for (const [path, label] of [["suppliers", "Delete supplier"], ["inventory/items", "Delete item"], ["banking/accounts", "Delete account"]]) {
    await page.goto(`/b/${demoBusinessId()}/${path}`);
    const name = (await page.locator("tbody tr").first().getByRole("button", { name: /^Actions for / }).getAttribute("aria-label"))!.replace("Actions for ", "");
    const dialog = await askDelete(page, name);
    await expect(dialog.getByRole("button", { name: label })).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(dialog).toBeHidden();
  }
});
