import { test, expect, type Locator, type Page } from "@playwright/test";
import { demoBusinessId, openDemoBusiness } from "./helpers/session";
import { selectComboboxOption } from "./helpers/combobox";

// The chart of accounts in two panes (balance sheet, profit and loss): group
// rows with subtotals, accounts under them, section totals; groups created,
// renamed, arranged and deleted; accounts moved between groups in Edit.

// Set CHART_OF_ACCOUNTS_SHOT to a file path to save a screenshot of the page.
const shotPath = process.env.CHART_OF_ACCOUNTS_SHOT;

const stamp = () => Date.now().toString().slice(-6);
const chartUrl = () => `/b/${demoBusinessId()}/accounting/chart-of-accounts`;

/** Money text ("AED 1,234.50", "-AED 3.00") in minor units. */
const toMinor = (text: string) => Math.round(Number.parseFloat(text.replace(/[^\d.-]/g, "") || "0") * 100);

const groupRow = (page: Page, name: string) => page.locator(`tr[data-group-row="${name}"]`);
const accountRow = (page: Page, name: string) => page.locator(`tr[data-account-row="${name}"]`);

/** The account rows listed right under a group's row, in screen order. */
async function accountsUnder(page: Page, group: string) {
  return page.locator(`tr[data-group-row="${group}"]`).evaluate((row) => {
    const names: string[] = [];
    for (let next = row.nextElementSibling; next && next.hasAttribute("data-account-row"); next = next.nextElementSibling) {
      names.push(next.getAttribute("data-account-row") ?? "");
    }
    return names;
  });
}

/** The groups of one section, in screen order. */
async function groupsOf(page: Page, section: string) {
  return page.locator(`tbody[data-section="${section}"] tr[data-group-row]`).evaluateAll((rows) => rows.map((row) => row.getAttribute("data-group-row") ?? ""));
}

async function openRowMenu(page: Page, row: Locator, name: string) {
  const trigger = row.getByRole("button", { name: `Actions for ${name}`, exact: true });
  // A click before the page has hydrated does nothing; retry until the menu opens.
  await expect(async () => {
    if (!(await page.getByRole("menu").isVisible())) await trigger.click();
    await expect(page.getByRole("menu")).toBeVisible({ timeout: 1_000 });
  }).toPass({ timeout: 15_000 });
  return page.getByRole("menu");
}

async function createGroup(page: Page, name: string, section: string) {
  await page.getByRole("button", { name: "New group", exact: true }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel(/^Name/).fill(name);
  await selectComboboxOption(page, dialog.getByRole("combobox", { name: "Section" }), section);
  await dialog.getByRole("button", { name: "Create group", exact: true }).click();
  await expect(dialog).toBeHidden();
  await expect(groupRow(page, name)).toBeVisible();
}

async function createAccount(page: Page, name: string, group?: string) {
  await page.getByRole("button", { name: "New account", exact: true }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel(/^Name/).fill(name);
  if (group) await selectComboboxOption(page, dialog.getByRole("combobox", { name: "Group" }), group);
  await dialog.getByRole("button", { name: "Create account", exact: true }).click();
  await expect(dialog).toBeHidden();
  await expect(accountRow(page, name)).toBeVisible();
}

async function deleteRow(page: Page, row: Locator, name: string) {
  await row.getByRole("button", { name: `Delete ${name}`, exact: true }).click();
  const dialog = page.getByRole("alertdialog");
  await dialog.getByRole("button", { name: /^Delete (account|group)$/ }).click();
  await expect(dialog).toBeHidden();
  await expect(row).toHaveCount(0);
}

test.describe("Chart of accounts: groups", () => {
  test.beforeEach(async ({ page }) => {
    await openDemoBusiness(page);
  });

  test("two panes; each group's subtotal adds up its accounts and each section total its groups", async ({ page }) => {
    await page.goto(chartUrl());
    await expect(page.getByRole("heading", { name: "Balance sheet", exact: true })).toBeVisible();
    await expect(page.getByRole("heading", { name: "Profit and loss", exact: true })).toBeVisible();
    await expect(page.locator('tbody[data-section] th[scope="rowgroup"]')).toHaveText(["Assets", "Liabilities", "Equity", "Income", "Cost of sales", "Expenses"]);
    // No Subtype / Group column any more: grouping is the layout.
    await expect(page.getByRole("columnheader", { name: "Group" })).toHaveCount(0);

    const sections = await page.locator("tbody[data-section]").evaluateAll((bodies) => bodies.map((body) => {
      const groups: { name: string; subtotal: string; accounts: string[] }[] = [];
      let total = "";
      for (const row of Array.from(body.querySelectorAll("tr"))) {
        const money = row.querySelector("td.money")?.textContent ?? "";
        if (row.hasAttribute("data-group-row")) groups.push({ name: row.getAttribute("data-group-row") ?? "", subtotal: money, accounts: [] });
        else if (row.hasAttribute("data-account-row")) groups[groups.length - 1].accounts.push(money);
        else if (row.hasAttribute("data-section-total")) total = money;
      }
      return { section: body.getAttribute("data-section"), groups, total };
    }));
    expect(sections.map((entry) => entry.section)).toEqual(["asset", "liability", "equity", "income", "cost_of_sales", "expense"]);
    let nonZero = 0;
    for (const section of sections) {
      for (const group of section.groups) {
        const sum = group.accounts.reduce((total, text) => total + toMinor(text), 0);
        expect(toMinor(group.subtotal), `${section.section} › ${group.name}`).toBe(sum);
        if (sum !== 0) nonZero += 1;
      }
      expect(toMinor(section.total), `${section.section} total`).toBe(section.groups.reduce((total, group) => total + toMinor(group.subtotal), 0));
    }
    // The demo business has postings, so some subtotals are not zero.
    expect(nonZero).toBeGreaterThan(0);
    if (shotPath) await page.screenshot({ path: shotPath, fullPage: true });
  });

  test("create and rename a group, move accounts in by Edit, reorder by menu and Arrange, delete it once empty, hide zero balances", async ({ page }) => {
    test.setTimeout(150_000);
    const id = stamp();
    const group = `Marketing ${id}`;
    const renamed = `Marketing costs ${id}`;
    const spare = `Spare ${id}`;
    const ads = `Ads ${id}`;
    const print = `Print ${id}`;
    await page.goto(chartUrl());

    // A new group is listed (empty, subtotal zero) at the end of its section.
    await createGroup(page, group, "Expenses");
    await expect(groupRow(page, group).locator("td.money")).toHaveText(/0\.00/);
    expect((await groupsOf(page, "expense")).at(-1)).toBe(group);

    // Rename from the group's menu.
    let menu = await openRowMenu(page, groupRow(page, group), group);
    await menu.getByRole("menuitem", { name: "Rename", exact: true }).click();
    const renameDialog = page.getByRole("dialog");
    await expect(renameDialog.getByRole("heading", { name: "Rename group" })).toBeVisible();
    await expect(renameDialog.getByRole("combobox", { name: "Section" })).toHaveCount(0);
    await renameDialog.getByLabel(/^Name/).fill(renamed);
    await renameDialog.getByRole("button", { name: "Save changes", exact: true }).click();
    await expect(groupRow(page, renamed)).toBeVisible();
    await expect(groupRow(page, group)).toHaveCount(0);

    // An account created elsewhere moves into the group through Edit; another is created in it.
    await createAccount(page, ads);
    expect(await accountsUnder(page, renamed)).toEqual([]);
    await accountRow(page, ads).getByRole("button", { name: `Edit ${ads}`, exact: true }).click();
    const edit = page.getByRole("dialog");
    await selectComboboxOption(page, edit.getByRole("combobox", { name: "Group" }), renamed);
    await edit.getByRole("button", { name: "Save changes", exact: true }).click();
    await expect(edit).toBeHidden();
    await expect.poll(() => accountsUnder(page, renamed)).toEqual([ads]);
    await createAccount(page, print, renamed);
    await expect.poll(() => accountsUnder(page, renamed)).toEqual([ads, print]);

    // A group with accounts offers no Delete.
    await expect(groupRow(page, renamed).getByRole("button", { name: `Delete ${renamed}` })).toHaveCount(0);

    // Row menu: Move up within the group; the first account cannot move up.
    menu = await openRowMenu(page, accountRow(page, print), print);
    await menu.getByRole("menuitem", { name: "Move up", exact: true }).click();
    await expect.poll(() => accountsUnder(page, renamed)).toEqual([print, ads]);
    menu = await openRowMenu(page, accountRow(page, print), print);
    await expect(menu.getByRole("menuitem", { name: "Move up", exact: true })).toHaveAttribute("data-disabled", "");
    await page.keyboard.press("Escape");

    // Arrange: put the accounts back, move the group up one place (arrow button and Alt+↑), save.
    const before = await groupsOf(page, "expense");
    expect(before.at(-1)).toBe(renamed);
    const previous = before.at(-2)!;
    await page.getByRole("button", { name: "Arrange", exact: true }).click();
    const arrange = page.getByRole("dialog");
    await expect(arrange.getByRole("heading", { name: "Arrange" })).toBeVisible();
    const adsItem = arrange.locator(`[data-arrange-account="${ads}"]`);
    await adsItem.hover();
    await adsItem.getByRole("button", { name: `Move ${ads} up`, exact: true }).click();
    await expect(adsItem.getByRole("button", { name: `Move ${ads} up`, exact: true })).toBeDisabled();
    // Escape during a drag cancels the drag, not the dialog.
    const printAccounts = () => arrange.locator(`[aria-label="${renamed} accounts"] > li`).evaluateAll((items) => items.map((item) => item.getAttribute("data-arrange-account")));
    expect(await printAccounts()).toEqual([ads, print]);
    // The rows slide to their new places: hover waits until they stand still, so they are measured where they end up.
    const handle = arrange.locator(`[data-arrange-account="${print}"] [data-drag-handle]`);
    await handle.hover();
    const grip = (await handle.boundingBox())!;
    const top = (await adsItem.boundingBox())!;
    await page.mouse.move(grip.x + grip.width / 2, grip.y + grip.height / 2);
    await page.mouse.down();
    await page.mouse.move(top.x + 10, top.y + 2, { steps: 8 });
    // While it is held, the other row has made room under it.
    await expect.poll(async () => (await arrange.locator(`[data-arrange-account="${print}"]`).boundingBox())!.y < (await adsItem.boundingBox())!.y).toBe(true);
    await page.keyboard.press("Escape");
    await page.mouse.up();
    await expect(arrange).toBeVisible();
    expect(await printAccounts()).toEqual([ads, print]);

    const groupItem = arrange.locator(`[data-arrange-group="${renamed}"]`);
    await groupItem.getByRole("button", { name: `Move ${renamed} up`, exact: true }).focus();
    await page.keyboard.press("Alt+ArrowUp");
    // The group moved with its accounts.
    const arranged = () => arrange.locator('[aria-label="Expenses groups"] > li').evaluateAll((items) => items.map((item) => item.getAttribute("data-arrange-group")));
    await expect.poll(async () => (await arranged()).slice(-2)).toEqual([renamed, previous]);
    await expect(groupItem.locator('[data-arrange-account]')).toHaveCount(2);
    await arrange.getByRole("button", { name: "Save changes", exact: true }).click();
    await expect(arrange).toBeHidden();

    await page.reload();
    await expect.poll(() => accountsUnder(page, renamed)).toEqual([ads, print]);
    const after = await groupsOf(page, "expense");
    expect(after.slice(-2)).toEqual([renamed, previous]);

    // Hide zero balances: the new group (all zero) and its accounts go; accounts with balances stay.
    const nonZeroAccount = await page.locator("tr[data-account-row]").evaluateAll((rows) =>
      rows.find((row) => /[1-9]/.test(row.querySelector("td.money")?.textContent ?? ""))?.getAttribute("data-account-row") ?? "");
    expect(nonZeroAccount).not.toBe("");
    await page.getByRole("checkbox", { name: "Hide zero balances" }).check();
    await expect(groupRow(page, renamed)).toHaveCount(0);
    await expect(accountRow(page, ads)).toHaveCount(0);
    await expect(accountRow(page, nonZeroAccount)).toBeVisible();
    await page.getByRole("checkbox", { name: "Hide zero balances" }).uncheck();
    await expect(accountRow(page, ads)).toBeVisible();

    // An empty group can be deleted at once; this one once its accounts are gone.
    await createGroup(page, spare, "Assets");
    await deleteRow(page, groupRow(page, spare), spare);
    await deleteRow(page, accountRow(page, ads), ads);
    await deleteRow(page, accountRow(page, print), print);
    await deleteRow(page, groupRow(page, renamed), renamed);
    await page.reload();
    await expect(groupRow(page, renamed)).toHaveCount(0);
    await expect(groupRow(page, spare)).toHaveCount(0);
  });
});
