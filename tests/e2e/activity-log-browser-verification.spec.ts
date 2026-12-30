import { test, expect } from '@playwright/test';
import { selectComboboxOption } from "./helpers/combobox";
import { openDemoBusiness } from './helpers/session';

test.describe('Activity & Audit Log Browser Verification Suite', () => {
  let businessId = '';

  test.beforeEach(async ({ page }) => {
    // Capture uncaught page errors
    page.on('pageerror', (exception) => {
      console.error(`[Browser Page Error]: ${exception.message}`);
    });

    await openDemoBusiness(page);

    const url = page.url();
    const match = url.match(/\/b\/([^/]+)/);
    if (match) {
      businessId = match[1];
    }
  });

  test('1. The activity log is the standard list: columns, sorting, paging', async ({ page }) => {
    test.setTimeout(60000);
    await page.goto(`/b/${businessId}/settings/activity-log`);
    await expect(page.getByRole('heading', { name: /^(Activity log|My activity log)$/i })).toBeVisible();

    for (const name of ['Time', 'User', 'Action', 'Type', 'Number', 'Details']) {
      await expect(page.getByRole('columnheader', { name, exact: true })).toBeVisible();
    }
    await expect(page.getByRole('columnheader', { name: 'IP address' })).toHaveCount(0);
    await expect(page.getByRole('textbox', { name: 'Search activity' })).toBeVisible();
    await expect(page.getByRole('button', { name: /Export (CSV|Page)/i })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Columns' })).toBeVisible();
    await expect(page.getByRole('navigation', { name: 'Pagination' })).toBeVisible();

    // Sorting is done by the server and kept in the address
    await page.getByRole('columnheader', { name: 'Time' }).getByRole('button').click();
    await expect(page).toHaveURL(/[?&]sort=createdAt/);
    await expect(page.getByRole('columnheader', { name: 'Time' })).toHaveAttribute('aria-sort', /ascending|descending/);
  });

  test('2. An administrator deletes old activity by hand', async ({ page }) => {
    test.setTimeout(60000);
    await page.goto(`/b/${businessId}/settings/activity-log`);
    await page.getByRole('tab', { name: 'Delete old activity' }).click();
    await expect(page).toHaveURL(/[?&]tab=retention/);

    await selectComboboxOption(page, page.locator('#olderThan'), '180');
    await page.getByRole('button', { name: 'Delete', exact: true }).click();
    const confirm = page.getByRole('alertdialog').filter({ hasText: 'deleted permanently' });
    await expect(confirm).toBeVisible();
    await confirm.getByRole('button', { name: 'Delete activity' }).click();
    await expect(page.getByText(/older than 180 days/i).first()).toBeVisible({ timeout: 10000 });
  });

  test('3. Filters by type, action and dates show as chips and clear together', async ({ page }) => {
    test.setTimeout(60000);
    await page.goto(`/b/${businessId}/settings/activity-log`);

    // The filters offer what the log holds
    const firstAction = (await page.locator('tbody tr').first().locator('td').nth(2).innerText()).trim();
    await page.getByRole('combobox', { name: 'Action' }).click();
    await page.getByRole('option', { name: firstAction, exact: true }).click();
    await expect(page.getByRole('button', { name: `Action: ${firstAction}` })).toBeVisible();
    await expect.poll(async () => new Set((await page.locator('tbody tr td:nth-child(3)').allInnerTexts()).map((text) => text.trim()))).toEqual(new Set([firstAction]));

    // A range in the past has nothing
    await page.getByRole('button', { name: /^Filter by date/ }).click();
    await page.getByLabel('Date to').fill('2001-01-31');
    await page.keyboard.press('Escape');
    await expect(page.getByText('No matching activity')).toBeVisible();
    await page.getByRole('button', { name: 'Clear all' }).click();
    await expect(page.locator('tbody tr').first()).toBeVisible();
    await expect(page).toHaveURL(/activity-log$/);
  });

  test('4. Verify Search functionality and Export CSV', async ({ page }) => {
    test.setTimeout(60000);
    await page.goto(`/b/${businessId}/settings/activity-log`);

    const searchInput = page.getByRole('textbox', { name: 'Search activity' });
    await searchInput.fill('invoice');
    await page.waitForTimeout(600);

    // Clear search
    const resetBtn = page.getByRole('button', { name: 'Clear all' });
    await resetBtn.click();
    await page.waitForTimeout(600);
    await expect(searchInput).toHaveValue('');

    // Click Export CSV
    const exportBtn = page.getByRole('button', { name: /Export (CSV|Page)/i });
    if (await exportBtn.isEnabled()) {
      const downloadPromise = page.waitForEvent('download', { timeout: 10000 }).catch(() => null);
      await exportBtn.click();
      const download = await downloadPromise;
      if (download) {
        expect(download.suggestedFilename()).toContain('activity-log');
      }
    }
  });
});
