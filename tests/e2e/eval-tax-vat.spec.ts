import { test, expect } from '@playwright/test';
import { openDemoBusiness } from './helpers/session';
import { selectComboboxOption } from './helpers/combobox';
import { enterPricesExcludingVat } from "./helpers/tax-inclusive";

test.describe('Evaluation Suite B: Tax & VAT Calculations', () => {
  test.beforeEach(async ({ page }) => {
    await openDemoBusiness(page);
  });

  test('B1: UAE VAT Arithmetic (5% Standard + Zero Rated)', async ({ page }) => {
    test.setTimeout(90000);
    const ts = Date.now();
    const customerName = `VatCust ${ts}`;
    const item1 = `Item Standard ${ts}`;
    const item2 = `Item Zero ${ts}`;
    const businessId = page.url().match(/\/b\/([^/]+)/)?.[1];

    // Create customer
    await page.goto(`/b/${businessId}/customers/new`);
    await page.getByLabel(/customer name/i).first().fill(customerName);
    await page.locator('button[type="submit"]').click(); await page.waitForTimeout(1500);

    // Create Items
    await page.goto(`/b/${businessId}/inventory/items/new`);
    await page.getByLabel(/item name/i).first().fill(item1);
    await page.getByRole('checkbox', { name: 'Sales price' }).click();
    await page.getByRole('textbox', { name: 'Sales price' }).fill('100.00');
    await page.locator('button[type="submit"]').click(); await page.waitForTimeout(1500);
    
    await page.goto(`/b/${businessId}/inventory/items/new`);
    await page.getByLabel(/item name/i).first().fill(item2);
    await page.getByRole('checkbox', { name: 'Sales price' }).click();
    await page.getByRole('textbox', { name: 'Sales price' }).fill('50.00');
    await page.locator('button[type="submit"]').click(); await page.waitForTimeout(1500);

    // Create Invoice
    await page.goto(`/b/${businessId}/sales/invoices/new`);
    await enterPricesExcludingVat(page);
    
    await selectComboboxOption(page, page.getByLabel(/customer/i).first(), customerName);

    // Line 1: Standard
    await selectComboboxOption(page, page.getByLabel(/Line 1 inventory item/i), item1);
        
    // Add line 2: Zero
    await page.getByRole('button', { name: /add line/i }).click();
    await selectComboboxOption(page, page.getByLabel(/Line 2 inventory item/i), item2);
    await page.getByLabel(/Line 2 quantity/i).fill('2'); // 50 * 2 = 100
    await selectComboboxOption(page, page.getByLabel(/Line 2 tax code/i), /Zero/i);

    // Assert UI totals
    const totalsRow = (label: string) => page.locator('dl > div').filter({ has: page.locator('dt', { hasText: new RegExp(`^${label}$`) }) }).first();
    await expect(totalsRow('Subtotal')).toContainText('200.00');
    await expect(totalsRow('VAT')).toContainText('5.00');
    await expect(totalsRow('Total')).toContainText('205.00');
  });

    test('B3: Standard-Rated Sale Missing Emirate', async ({ page }) => {
    test.setTimeout(90000);
    const businessId = page.url().match(/\/b\/([^/]+)/)?.[1] || "demo";

    // Ensure VAT is registered in settings
    await page.goto(`/b/${businessId}/settings/tax`);
    
    const vatCheckbox = page.getByLabel(/vat registered/i);
    const isChecked = await vatCheckbox.isChecked();
    if (!isChecked) {
      await vatCheckbox.check();
    }
    
    // Attempt to clear default supply emirate while VAT is registered
    await selectComboboxOption(page, page.getByLabel("Emirate", { exact: true }), "Choose emirate"); // none
    await page.getByRole('button', { name: 'Save changes', exact: true }).click();

    // Assert that the settings page itself prevents this
    await expect(page.getByText(/Check the VAT registration settings/i)).toBeVisible();
  });
});
