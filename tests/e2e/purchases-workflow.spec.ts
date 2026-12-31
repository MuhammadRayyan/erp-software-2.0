import { test, expect } from '@playwright/test';
import { openDemoBusiness } from './helpers/session';
import { selectComboboxOption } from './helpers/combobox';
import { saveDraftThen } from "./helpers/document-actions";
import { convertTo } from './helpers/convert';

test.describe('Purchases Deep Workflow Testing', () => {
  test.beforeEach(async ({ page }) => {
    await openDemoBusiness(page);
  });

  test('can perform a full purchase quote to payment workflow omitting optional fields', async ({ page }) => {
    test.setTimeout(120000); // 2 minutes timeout for this long workflow
    const ts = Date.now();
    const supplierName = `Workflow Supplier ${ts}`;
    const itemName = `Purchase Item ${ts}`;

    // 1. Create a Supplier
    await page.getByRole('link', { name: 'Suppliers', exact: true }).click();
    await page.getByRole('link', { name: 'New Supplier' }).first().click();
    await page.getByLabel(/supplier name/i).first().fill(supplierName);
    await page.getByRole('button', { name: /^(Save|Create supplier)$/i }).click();
    await expect(page.getByRole('heading', { name: supplierName, exact: true })).toBeVisible();

    // 2. Create an Item
    await page.getByRole('link', { name: 'Inventory items', exact: true }).click();
    await page.getByRole('link', { name: 'New Item' }).first().click();
    await page.getByLabel(/item name/i).first().fill(itemName);
    await page.getByRole('textbox', { name: 'Purchase price' }).fill('50.00');
    await page.getByRole('button', { name: /^(Save|Create item)$/i }).click();
    await expect(page.getByRole('heading', { name: itemName })).toBeVisible();

    // 3. Create a Purchase Quote (omitting Expiry Date)
    await page.getByRole('link', { name: 'Purchase quotes', exact: true }).click();
    await page.getByRole('link', { name: 'New Purchase Quote' }).first().click();
    // The list has a supplier filter too; the form comes a moment later.
    await expect(page.getByRole('heading', { name: 'New purchase quote' })).toBeVisible({ timeout: 15000 });
    await selectComboboxOption(page, page.getByLabel(/supplier/i).first(), supplierName);
    await selectComboboxOption(page, page.getByLabel(/Line 1 inventory item/i), itemName);
    await page.getByLabel(/Line 1 quantity/i).fill('5');
    
    // Save as draft and then record the supplier's offer
    await saveDraftThen(page, 'Record quote');
    await expect(page.getByRole('button', { name: 'Record quote' })).toHaveCount(0);
    
    // Wait for the quote view to render with the convert button

    // 4. Convert to Purchase Order
    await convertTo(page, 'order');
    await page.getByRole('button', { name: 'Save draft', exact: true }).click();
    await expect(page).toHaveURL(/.*\/orders\/[a-f0-9-]{36}/);
    
    // We are now on the Purchase Order view, but it's a Draft. We need to edit to issue it.
    await page.getByRole('link', { name: 'Edit', exact: true }).click();
    await expect(page).toHaveURL(/.*\/orders\/.*\/edit/);
    
    await saveDraftThen(page, /Issue Order/i);
    await expect(page.getByRole('button', { name: /Issue Order/i })).toHaveCount(0);
    
    // 5. Convert to purchase invoice: the form opens with everything that is left.
    await convertTo(page, 'purchase invoice');
    // The supplier's invoice number is required.
    await expect(page).toHaveURL(/.*\/purchases\/invoices\/new\?orderId=/);
    await page.getByLabel(/^Supplier invoice no\./).fill(`SUP-${Date.now()}`);
    
    // On the Purchase Invoice form
    await expect(page.getByRole('button', { name: 'Save draft', exact: true })).toBeVisible({ timeout: 30000 });
    // Intentionally omit Due Date
    await saveDraftThen(page, /Post (purchase )?invoice/i);
    
    // We should see a success marker (like POSTED status)
    await expect(page.getByText('POSTED').first()).toBeVisible();

    // 6. Record Payment
    // "Record Payment" opens the quick side sheet; continue on the full form.
    await page.getByRole('button', { name: 'Record Payment' }).click();
    await page.getByRole('link', { name: 'Open full form' }).click();
    await expect(page.getByRole('heading', { name: /Record payment/i })).toBeVisible();
    await page.getByRole('button', { name: /Post Payment/i }).click();

    // Expect to be back on the payment view
    await expect(page.getByText('POSTED').first()).toBeVisible();
  });
});
