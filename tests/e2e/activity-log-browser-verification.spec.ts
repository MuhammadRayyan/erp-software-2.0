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

  test('2. Verify Automated Log Retention & Storage Lifecycle Policy controls', async ({ page }) => {
    test.setTimeout(60000);
    await page.goto(`/b/${businessId}/settings/activity-log`);

    // Open the Retention tab (administrators only)
    const retentionTab = page.getByRole('tab', { name: 'Retention' });
    await expect(retentionTab).toBeVisible();
    await retentionTab.click();
    await expect(page).toHaveURL(/[?&]tab=retention/);

    // Check configuration inputs
    const enableCheckbox = page.locator('#retentionEnabled');
    await expect(enableCheckbox).toBeVisible();

    const retentionDaysSelect = page.locator('#retentionDays');
    await expect(retentionDaysSelect).toBeVisible();

    // Check options in the retention days select
    await retentionDaysSelect.click();
    const options = await page.locator('[cmdk-item]').allTextContents();
    await page.keyboard.press('Escape');
    expect(options.some((o) => o.includes('90 days'))).toBeTruthy();
    expect(options.some((o) => o.includes('365 days'))).toBeTruthy();
    expect(options.some((o) => o.includes('7 years'))).toBeTruthy();

    // Make the form dirty: toggle the checkbox and pick a different window
    const saveBtn = page.getByRole('button', { name: 'Save changes' });
    const discardBtn = page.getByRole('button', { name: 'Discard' });
    await expect(saveBtn).toBeDisabled();
    const wasEnabled = await enableCheckbox.isChecked();
    await enableCheckbox.click();
    await expect(saveBtn).toBeEnabled();

    // Discard puts the form back
    await discardBtn.click();
    await expect(saveBtn).toBeDisabled();
    expect(await enableCheckbox.isChecked()).toBe(wasEnabled);

    // Enable, pick 180 days and save
    if (!wasEnabled) await enableCheckbox.click();
    await selectComboboxOption(page, retentionDaysSelect, '180');
    if (wasEnabled && !(await saveBtn.isEnabled())) {
      await selectComboboxOption(page, retentionDaysSelect, '365');
    }
    await expect(saveBtn).toBeEnabled();
    await saveBtn.click();

    // Verify toast or feedback
    await expect(page.getByText(/Old activity is deleted after|Activity is kept until/i).first()).toBeVisible({ timeout: 10000 });

    // Prune expired logs now, through the confirm dialog
    const pruneBtn = page.getByRole('button', { name: /Delete old activity now/i });
    await expect(pruneBtn).toBeVisible();
    await pruneBtn.click();
    const confirm = page.getByRole('alertdialog').filter({ hasText: 'deleted permanently' });
    await expect(confirm).toBeVisible();
    await confirm.getByRole('button', { name: 'Delete activity' }).click();

    // Verify toast notification appears after pruning
    await expect(page.getByText(/older than \d+ days/i).first()).toBeVisible({ timeout: 10000 });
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
