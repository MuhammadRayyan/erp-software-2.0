import { test, expect } from '@playwright/test';
import { openDemoBusiness } from './helpers/session';
import { selectComboboxOption } from './helpers/combobox';
import { saveDraftThen } from "./helpers/document-actions";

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
    await page.getByRole('button', { name: /save supplier/i }).click();
    await expect(page.getByRole('heading', { name: supplierName, exact: true })).toBeVisible();

    // 2. Create an Item
    await page.getByRole('link', { name: 'Inventory items', exact: true }).click();
    await page.getByRole('link', { name: 'New Item' }).first().click();
    await page.getByLabel(/item name/i).first().fill(itemName);
    await page.getByRole('checkbox', { name: 'Purchase price' }).click();
    await page.getByRole('textbox', { name: 'Purchase price' }).fill('50.00');
    await page.getByRole('button', { name: /create item/i }).click();
    await expect(page.getByRole('heading', { name: itemName })).toBeVisible();

    // 3. Create a Purchase Quote (omitting Expiry Date)
    await page.getByRole('link', { name: 'Purchase quotes', exact: true }).click();
    await page.getByRole('link', { name: 'New Purchase Quote' }).first().click();
    await selectComboboxOption(page, page.getByLabel(/supplier/i).first(), supplierName);
    await selectComboboxOption(page, page.getByLabel(/Line 1 inventory item/i), itemName);
    await page.getByLabel(/Line 1 quantity/i).fill('5');
    
    // Save as draft and then issue (or directly issue)
    await saveDraftThen(page, /Issue Quote/i);
    
    // Wait for the quote view to render with the convert button
    await expect(page.getByRole('button', { name: /convert to order/i })).toBeVisible();

    // 4. Convert to Purchase Order
    await page.getByRole('button', { name: /convert to order/i }).click();
    await expect(page).toHaveURL(/.*\/orders\/.*/);
    
    // We are now on the Purchase Order view, but it's a Draft. We need to edit to issue it.
    await page.getByRole('link', { name: 'Edit', exact: true }).click();
    await expect(page).toHaveURL(/.*\/orders\/.*\/edit/);
    
    await saveDraftThen(page, /Issue Order/i);
    
    await expect(page.getByRole('button', { name: 'Convert to invoice' })).toBeVisible({ timeout: 30000 });

    // 5. Convert to Purchase Invoice: the whole order (Full), then the bill form opens prefilled.
    await page.getByRole('button', { name: 'Convert to invoice' }).click();
    await page.getByRole('dialog').getByRole('button', { name: 'Continue' }).click();
    // The supplier's invoice number is required.
    await expect(page).toHaveURL(/.*\/purchases\/invoices\/new\?orderId=/);
    await page.getByLabel(/^Supplier invoice no\./).fill(`SUP-${Date.now()}`);
    
    // On the Purchase Invoice form
    await expect(page.getByRole('button', { name: 'Save draft', exact: true })).toBeVisible({ timeout: 30000 });
    // Intentionally omit Due Date
    await saveDraftThen(page, /Post Invoice|Post Bill/i);
    
    // We should see a success marker (like POSTED status)
    await expect(page.getByText('POSTED').first()).toBeVisible();

    // 6. Record Payment
    // "Record Payment" opens the quick side sheet; continue on the full form.
    await page.getByRole('button', { name: 'Record Payment' }).click();
    await page.getByRole('link', { name: 'Open full form' }).click();
    await expect(page.getByRole('heading', { name: /Record Supplier Payment|New Supplier Payment/i })).toBeVisible();
    await page.getByRole('button', { name: /Post Payment/i }).click();

    // Expect to be back on the payment view
    await expect(page.getByText('POSTED').first()).toBeVisible();
  });
});
