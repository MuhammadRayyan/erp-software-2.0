import { test, expect } from '@playwright/test';
import { openDemoBusiness } from './helpers/session';
import { selectComboboxOption } from './helpers/combobox';

test.describe('Evaluation Suite G: Precision & Edge Cases', () => {
  test.beforeEach(async ({ page }) => {
    await openDemoBusiness(page);
  });

  test('G2: Maximum Quantity Overflow Guard', async ({ page }) => {
    test.setTimeout(90000);
    const ts = Date.now();
    const itemName = `OverflowItem ${ts}`;
    const businessId = page.url().match(/\/b\/([^/]+)/)?.[1];

    // Item
    await page.goto(`/b/${businessId}/inventory/items/new`);
    await page.getByLabel(/item name/i).first().fill(itemName);
    await page.getByRole('checkbox', { name: 'Track stock' }).click();
    await page.locator('button[type="submit"]').click(); await page.waitForTimeout(1500);

    // Adjust Stock with huge quantity
    await page.goto(`/b/${businessId}/inventory/adjustments/new`);
    await selectComboboxOption(page, page.getByLabel(/inventory item/i), itemName);
    await page.locator('#quantityChange').fill('9999999999999'); // huge
    await selectComboboxOption(page, page.getByLabel(/reason/i), 'Opening Balance');
    await page.getByLabel(/unit cost/i).fill('10.00');
    
    await page.getByRole('button', { name: /post adjustment/i }).click();

    // G2 Error
    await expect(page.getByText(/Quantity is too large/i).or(page.getByText(/must be a positive number with up to/i).or(page.getByText(/Quantity must be greater than zero/i).or(page.getByText(/Enter a non-zero quantity/i).or(page.getByText(/Enter a quantity with up to 4 decimals/i)))))).toBeVisible();
  });
});
