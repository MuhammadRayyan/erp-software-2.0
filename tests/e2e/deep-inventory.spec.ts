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
    await page.getByRole('button', { name: /^(Save|Create supplier)$/i }).click();
    await expect(page.getByRole('heading', { name: supplier })).toBeVisible();

    await page.getByRole('link', { name: 'Customers', exact: true }).click();
    await page.getByRole('link', { name: 'New Customer' }).first().click();
    await page.getByLabel(/customer name/i).first().fill(customer);
    await page.getByRole('button', { name: /^(Save|Create customer)$/i }).click();
    await expect(page.getByRole('heading', { name: customer })).toBeVisible();

    // 2. Create an Item
    await page.getByRole('link', { name: 'Inventory items', exact: true }).click();
    await page.getByRole('link', { name: 'New Item' }).first().click();
    await page.getByLabel(/item name/i).first().fill(item);
    await page.getByRole('checkbox', { name: 'Track stock' }).click();
    await page.getByRole('textbox', { name: 'Sales price' }).fill('100.00');
    await page.getByRole('textbox', { name: 'Purchase price' }).fill('50.00');
    await page.getByRole('button', { name: /^(Save|Create item)$/i }).click();
    await expect(page.getByRole('heading', { name: item })).toBeVisible();

    // 3. Goods Receipt (without PO/Invoice)
    await page.getByRole('link', { name: 'Goods receipts', exact: true }).click();
    await page.getByRole('link', { name: 'New Goods Receipt' }).first().click();
    await page.waitForURL(/goods-receipts\/new/);
    await selectComboboxOption(page, page.getByLabel(/supplier/i).first(), supplier);
    await selectComboboxOption(page, page.getByLabel('Line 1 inventory item'), item);
    await page.getByLabel(/Line 1 quantity/i).fill('10');
    await page.getByRole('button', { name: /post goods receipt/i }).click();
    await expect(page.getByText('POSTED').first()).toBeVisible();

    // 4. Stock Adjustment
    await page.getByRole('link', { name: 'Inventory items', exact: true }).click();
    await page.getByRole('link', { name: 'Adjust Stock' }).first().click();
    await selectComboboxOption(page, page.getByLabel(/inventory item/i), item);
    await page.locator('#quantityChange').fill('-2');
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

  test('a purchase invoice from a goods receipt: received quantity at the order price, once', async ({ page }) => {
    test.setTimeout(120000);
    const ts = Date.now();
    const supplier = `Receipt Supp ${ts}`;
    const item = `Receipt Item ${ts}`;
    const businessId = page.url().match(/\/b\/([^/]+)/)?.[1];
    const base = `/b/${businessId}`;

    await page.goto(`${base}/suppliers/new`);
    await page.getByLabel(/supplier name/i).first().fill(supplier);
    await page.getByRole('button', { name: /^(Save|Create supplier)$/i }).click();
    await expect(page.getByRole('heading', { name: supplier })).toBeVisible();
    await page.goto(`${base}/inventory/items/new`);
    await page.getByLabel(/item name/i).first().fill(item);
    await page.getByRole('checkbox', { name: 'Track stock' }).click();
    await page.getByRole('button', { name: /^(Save|Create item)$/i }).click();
    await expect(page.getByRole('heading', { name: item })).toBeVisible();

    // Order 10 at 25.00, receive 6.
    await page.goto(`${base}/purchases/orders/new`);
    await selectComboboxOption(page, page.getByRole('combobox', { name: 'Supplier' }), supplier);
    await selectComboboxOption(page, page.getByLabel('Line 1 inventory item'), item);
    await page.getByLabel('Line 1 quantity').fill('10');
    await page.getByLabel('Line 1 unit price').fill('25');
    await page.getByRole('button', { name: 'Save draft' }).click();
    await page.getByRole('button', { name: /issue order/i }).click();
    await expect(page.locator('h1.page-title')).toHaveText(/^PO-\d+$/);
    const orderId = page.url().match(/orders\/([a-f0-9-]{36})/)![1];
    await page.goto(`${base}/purchases/goods-receipts/new?orderId=${orderId}`);
    // Until the page is ready the box can take the 6 beside the 10 it was filled with.
    await expect(async () => {
      await page.getByLabel('Line 1 quantity').fill('6');
      await expect(page.getByLabel('Line 1 quantity')).toHaveValue('6', { timeout: 300 });
      await expect(page.getByRole('button', { name: /post goods receipt/i })).toBeEnabled();
    }).toPass();
    await page.getByRole('button', { name: /post goods receipt/i }).click();
    await expect(page.getByText('POSTED').first()).toBeVisible();
    const receiptUrl = page.url().split('?')[0];
    const receiptNumber = (await page.locator('h1.page-title').textContent())!.trim();

    // The list's row menu offers it too.
    const newBill = { name: 'Convert to purchase invoice', exact: true };
    await page.goto(`${base}/purchases/goods-receipts?q=${receiptNumber}`);
    await page.getByRole('button', { name: `Actions for ${receiptNumber}` }).click();
    await expect(page.getByRole('menuitem', newBill)).toBeVisible();
    await page.keyboard.press('Escape');

    await page.goto(receiptUrl);
    await page.getByRole('link', newBill).click();
    await expect(page).toHaveURL(/\/purchases\/invoices\/new\?receiptId=/);
    await expect(page.getByLabel('Line 1 quantity')).toHaveValue('6');
    await expect(page.getByLabel('Line 1 unit price')).toHaveValue('25.00');
    await page.getByLabel(/^Supplier invoice no\./).fill(`GR-${ts}`);
    await page.getByRole('button', { name: 'Save draft', exact: true }).click();
    await expect(page).toHaveURL(/\/purchases\/invoices\/[a-f0-9-]{36}/);
    await page.getByRole('button', { name: 'Post purchase invoice' }).click();
    await expect(page.getByText('Posted').first()).toBeVisible();

    // Both pages name each other, and neither offers the same goods again.
    await page.getByRole('tab', { name: 'Details' }).click();
    await expect(page.getByRole('region', { name: 'Goods receipts', exact: true })).toContainText(receiptNumber);
    await page.getByRole('button', { name: 'More actions' }).click();
    await expect(page.getByRole('menuitem', { name: 'Cancel', exact: true })).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(page.getByRole('button', { name: 'Convert', exact: true })).toHaveCount(0);
    await page.goto(receiptUrl);
    await expect(page.getByRole('link', { name: 'Edit', exact: true })).toBeVisible();
    await expect(page.getByRole('link', newBill)).toHaveCount(0);
  });
});
