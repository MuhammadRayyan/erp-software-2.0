import { test, expect } from '@playwright/test';
import { openDemoBusiness } from './helpers/session';

test.describe('Evaluation Suite F: Banking & Reconciliation', () => {
  test.beforeEach(async ({ page }) => {
    await openDemoBusiness(page);
  });

  test('F1: Bank Transaction — AR/AP Counter Account Rejected', async ({ page }) => {
    test.setTimeout(90000);
    
    // Record receipt > Other income
    const businessId = page.url().match(/\/b\/([^/]+)/)?.[1];
    await page.goto(`/b/${businessId}/sales/receipts/new?from=other`);
    await page.waitForTimeout(2000);

    // Open counter-account combobox and verify AR/AP control accounts are excluded
    const accountTrigger = page.getByLabel('Line 1 account', { exact: true });
    await expect(accountTrigger).toBeVisible();
    await accountTrigger.click();
    const popover = page.locator('[data-state="open"] [cmdk-root]:visible').last();
    await expect(popover).toBeVisible();
    await expect(popover.locator('[cmdk-item]').first()).toBeVisible();
    const optionTexts = await popover.locator('[cmdk-item]').allInnerTexts();
    expect(optionTexts.join('\n')).not.toContain('Accounts Receivable');
    expect(optionTexts.join('\n')).not.toContain('Accounts Payable');
  });
});
