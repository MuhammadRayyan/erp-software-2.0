import { test, expect } from '@playwright/test';
import { selectComboboxOption } from "./helpers/combobox";
import { openDemoBusiness } from './helpers/session';
import { selectComboboxByIndex } from './helpers/combobox';

test.describe('Deep Banking Testing', () => {
  test.beforeEach(async ({ page }) => {
    await openDemoBusiness(page);
  });

  test('can perform a full banking workflow (accounts -> transfer -> receipt -> payment)', async ({ page }) => {
    test.setTimeout(120000); // 2 minutes timeout for this long workflow

    // Navigate to Banking
    await page.getByLabel('Business modules').getByRole('link', { name: 'Accounts', exact: true }).click();

    // 2. Perform a transfer (started from an account page)
    await expect(page.getByRole('heading', { name: 'Accounts', exact: true })).toBeVisible();
    await page.locator('table tbody tr').nth(0).getByRole('link').first().click();
    await page.getByRole('link', { name: 'Transfer', exact: true }).click();
    await selectComboboxByIndex(page, page.getByLabel(/from account/i), 1);
    await selectComboboxByIndex(page, page.getByLabel(/to account/i), 2);
    await page.getByLabel(/amount/i).fill('500.00');
    await page.getByRole('button', { name: /post transfer/i }).click();
    
    await expect(page.getByText('Transfer posted').first()).toBeVisible();
    await expect(page.getByText('Posted').first()).toBeVisible();

    // 3. Perform a manual receipt (Money In)
    await page.getByLabel('Business modules').getByRole('link', { name: 'Accounts', exact: true }).click();
    await expect(page.getByRole('heading', { name: 'Accounts', exact: true })).toBeVisible();
    await page.locator('table tbody tr').nth(0).getByRole('link').first().click();
    await page.getByRole('link', { name: 'New Transaction' }).first().click();
    await page.waitForTimeout(2000);
    await selectComboboxOption(page, page.locator('#type'), 'money_in');
    await page.locator('input#description').fill('Initial deposit');
    await page.locator('input[name="lines.0.description"]').fill('Line deposit');
    await selectComboboxByIndex(page, page.getByLabel('Line 1 account', { exact: true }), 1);
    await page.locator('input[name="lines.0.amount"]').fill('1000.00');
    await page.getByRole('button', { name: /post transaction/i }).click();
    
    // Wait for this transaction's own page, not a toast left over from the step before.
    await expect(page).toHaveURL(/\/banking\/transactions\/[0-9a-f-]{36}/, { timeout: 15000 });
    await expect(page.getByText('Bank transaction posted').first()).toBeVisible();

    // 4. Perform a manual payment (Money Out)
    await page.getByLabel('Business modules').getByRole('link', { name: 'Accounts', exact: true }).click();
    await expect(page.getByRole('heading', { name: 'Accounts', exact: true })).toBeVisible();
    await page.locator('table tbody tr').nth(0).getByRole('link').first().click();
    await page.getByRole('link', { name: 'New Transaction' }).first().click();
    await page.waitForTimeout(2000);
    await selectComboboxOption(page, page.locator('#type'), 'money_out');
    await page.locator('input#description').fill('Office supplies');
    await page.locator('input[name="lines.0.description"]').fill('Line supplies');
    await selectComboboxByIndex(page, page.getByLabel('Line 1 account', { exact: true }), 2);
    await page.locator('input[name="lines.0.amount"]').fill('100.00');
    // The same message again while the first one fades out would be lost.
    await expect(page.getByText('Bank transaction posted')).toHaveCount(0);
    await page.getByRole('button', { name: /post transaction/i }).click();
    
    // Wait for this transaction's own page, not a toast left over from the step before.
    await expect(page).toHaveURL(/\/banking\/transactions\/[0-9a-f-]{36}/, { timeout: 15000 });
    await expect(page.getByText('Bank transaction posted').first()).toBeVisible();
  });
});
