import { test, expect } from '@playwright/test';
import { openDemoBusiness } from './helpers/session';
import { selectComboboxOption } from './helpers/combobox';

test.describe('Deep Inventory Testing', () => {
  test.beforeEach(async ({ page }) => {
    await openDemoBusiness(page);
  });

  test('can perform inventory workflows (goods receipt -> stock adjustment -> delivery note)', async ({ page }) => {
    test.setTimeout(120000);
    const ts = Date.now();
    const customer = `Cust ${ts}`;
    const supplier = `Supp ${ts}`;
    const item = `Item ${ts}`;
    const businessId = page.url().match(/\/b\/([^/]+)/)?.[1];

    // 1. Create a supplier and customer
    await page.getByRole('link', { name: 'Suppliers', exact: true }).click();
    await page.getByRole('link', { name: 'New Supplier' }).first().click();
    await page.getByLabel(/supplier name/i).first().fill(supplier);
    await page.getByRole('button', { name: /save supplier/i }).click();
    await expect(page.getByRole('heading', { name: supplier })).toBeVisible();

    await page.getByRole('link', { name: 'Customers', exact: true }).click();
    await page.getByRole('link', { name: 'New Customer' }).first().click();
    await page.getByLabel(/customer name/i).first().fill(customer);
    await page.getByRole('button', { name: /save customer/i }).click();
    await expect(page.getByRole('heading', { name: customer })).toBeVisible();

    // 2. Create an Item
    await page.getByRole('link', { name: 'Inventory items', exact: true }).click();
    await page.getByRole('link', { name: 'New Item' }).first().click();
    await page.getByLabel(/item name/i).first().fill(item);
    await page.getByRole('checkbox', { name: 'Sales price' }).click();
    await page.getByRole('textbox', { name: 'Sales price' }).fill('100.00');
    await page.getByRole('checkbox', { name: 'Purchase price' }).click();
    await page.getByRole('textbox', { name: 'Purchase price' }).fill('50.00');
    await page.getByRole('button', { name: /create item/i }).click();
    await expect(page.getByRole('heading', { name: item })).toBeVisible();

    // 3. Goods Receipt (without PO/Invoice)
    await page.getByRole('link', { name: 'Goods receipts', exact: true }).click();
    await page.getByRole('link', { name: 'New Goods Receipt' }).first().click();
    await page.waitForURL(/goods-receipts\/new/);
    await selectComboboxOption(page, page.getByLabel(/supplier/i).first(), supplier);
    await selectComboboxOption(page, page.getByLabel('Line 1 inventory item'), item);
    await page.getByLabel(/Line 1 quantity/i).fill('10');
    await page.getByRole('button', { name: /post receipt/i }).click();
    await expect(page.getByText('POSTED').first()).toBeVisible();

    // 4. Stock Adjustment
    await page.getByRole('link', { name: 'Inventory items', exact: true }).click();
    await page.getByRole('link', { name: 'Adjust Stock' }).first().click();
    await selectComboboxOption(page, page.getByLabel(/inventory item/i), item);
    await page.getByRole('textbox', { name: /quantity change/i }).fill('-2');
    await selectComboboxOption(page, page.getByLabel(/reason/i), 'Damaged');
    await page.getByRole('button', { name: /post adjustment/i }).click();
    await expect(page.getByText('POSTED').first()).toBeVisible();

    // 5. Delivery Note
    await page.goto(`/b/${businessId}/sales/delivery-notes/new`);
    await page.waitForTimeout(2000);
    await selectComboboxOption(page, page.getByLabel(/customer/i).first(), customer);
    await selectComboboxOption(page, page.getByLabel('Line 1 inventory item'), item);
    await page.getByLabel(/Line 1 quantity/i).fill('5');
    await page.getByRole('button', { name: /Post Delivery/i }).click();
    await expect(page.getByText('POSTED').first()).toBeVisible({ timeout: 15000 });
  });
});
