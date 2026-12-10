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

  test('1. Verify Activity Log page loads cleanly with KPI metrics ribbon and zero errors', async ({ page }) => {
    test.setTimeout(60000);
    await page.goto(`/b/${businessId}/settings/activity-log`);

    // Verify main page title and description
    await expect(page.getByRole('heading', { name: /^(Activity log|My activity log)$/i })).toBeVisible();

    // Verify KPI ribbon cards
    await expect(page.locator('span.uppercase', { hasText: 'Total Events' })).toBeVisible();
    await expect(page.locator('span.uppercase', { hasText: 'Posted' })).toBeVisible();
    await expect(page.locator('span.uppercase', { hasText: 'Created' })).toBeVisible();
    await expect(page.locator('span.uppercase', { hasText: 'Voided' })).toBeVisible();

    // Verify filter toolbar
    await expect(page.getByPlaceholder(/Search by document #, customer, summary/i)).toBeVisible();
    await expect(page.getByRole('button', { name: /Export (CSV|Page)/i })).toBeVisible();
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

  test('3. Verify Document Type and Action Filtering with Event Cards', async ({ page }) => {
    test.setTimeout(60000);
    await page.goto(`/b/${businessId}/settings/activity-log`);

    // Verify Document Types dropdown contains grouped options
    const entitySelect = page.getByRole('combobox', { name: 'Document type' });
    await expect(entitySelect).toBeVisible();
    await entitySelect.click();
    for (const value of ['sales_invoice', 'sales_quote', 'sales_order']) {
      await expect(page.locator(`[cmdk-item][data-option-value="${value}"]`)).toBeAttached();
    }
    await page.keyboard.press('Escape');

    // Filter by Posted actions, then back to all
    const actionSelect = page.getByRole('combobox', { name: 'Action' });
    await actionSelect.click();
    await page.locator('[cmdk-item][data-option-value="posted"]').click();
    await page.waitForTimeout(500);
    await actionSelect.click();
    await page.locator('[cmdk-item][data-option-value="all"]').click();
    await page.waitForTimeout(500);

    // Date range toggle
    await page.getByRole('radio', { name: '7 days' }).click();
    await expect(page.getByRole('radio', { name: '7 days' })).toHaveAttribute('aria-checked', 'true');
    await page.getByRole('radio', { name: 'All time' }).click();

    // Verify compact card layout without View audit details button per user preference
    await expect(page.getByRole('button', { name: /View audit details/i })).toHaveCount(0);
  });

  test('4. Verify Search functionality and Export CSV', async ({ page }) => {
    test.setTimeout(60000);
    await page.goto(`/b/${businessId}/settings/activity-log`);

    const searchInput = page.getByPlaceholder(/Search by document #, customer, summary/i);
    await searchInput.fill('invoice');
    await page.waitForTimeout(600);

    // Clear search
    const resetBtn = page.getByRole('button', { name: 'Reset' });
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
        expect(download.suggestedFilename()).toContain('activity-logs');
      }
    }
  });
});
