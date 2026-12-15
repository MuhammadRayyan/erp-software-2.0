import { test, expect } from '@playwright/test';
import { openDemoBusiness } from './helpers/session';
import { selectComboboxOption } from './helpers/combobox';
import { saveDraftThen } from "./helpers/document-actions";

test.describe('Deep Workflow Testing', () => {
  test.beforeEach(async ({ page }) => {
    await openDemoBusiness(page);
  });

  test('can perform a full sales quote to invoice workflow', async ({ page }) => {
    test.setTimeout(120000); // 2 minutes timeout for this long workflow
    const ts = Date.now();
    const customerName = `Workflow Customer ${ts}`;
    const itemName = `Workflow Item ${ts}`;

    // 1. Create a Customer
    await page.getByRole('link', { name: 'Customers', exact: true }).click();
    await page.getByRole('link', { name: 'New Customer' }).first().click();
    await page.getByLabel(/customer name/i).first().fill(customerName);
    await page.getByRole('button', { name: /save customer/i }).click();
    await expect(page.getByRole('heading', { name: customerName, exact: true })).toBeVisible();

    // 2. Create an Item
    await page.getByRole('link', { name: 'Inventory items', exact: true }).click();
    await page.getByRole('link', { name: 'New Item' }).first().click();
    await page.getByLabel(/item name/i).first().fill(itemName);
    await page.getByRole('checkbox', { name: 'Sales price' }).click();
    await page.getByRole('textbox', { name: 'Sales price' }).fill('100.00');
    await page.getByRole('button', { name: /create item/i }).click();
    await expect(page.getByRole('heading', { name: itemName })).toBeVisible();

    // 3. Create a Sales Quote
    await page.getByRole('link', { name: 'Sales quotes', exact: true }).click();
    await page.getByRole('link', { name: 'New Quote' }).first().click();
    await selectComboboxOption(page, page.getByLabel(/customer/i).first(), customerName);
    await selectComboboxOption(page, page.getByLabel(/Line 1 inventory item/i), itemName);
    await page.getByLabel(/Line 1 quantity/i).fill('2');
    
    // Save as draft and then issue (or directly issue)
    await saveDraftThen(page, /Issue Quote/i);
    
    // Sometimes there are notifications or direct navigation
    await expect(page).toHaveURL(/.*\/sales\/quotes\/.*/);
    await expect(page.getByRole('button', { name: /convert to order/i })).toBeVisible({ timeout: 15000 });

    // 4. Convert to Sales Order
    await page.getByRole('button', { name: /convert to order/i }).click();
    
    // We are now on the Sales Order view
    await expect(page).toHaveURL(/.*\/sales\/orders\/[a-zA-Z0-9-]{10,}.*/);
    await page.getByRole('link', { name: 'Edit', exact: true }).click();

    // Now on Sales Order edit form
    await expect(page.getByRole('heading', { name: /Edit Sales Order/i })).toBeVisible({ timeout: 15000 });
    await saveDraftThen(page, /Issue Order|Activate Order/i);
    
    // Back to Sales Order view
    await expect(page).toHaveURL(/.*\/sales\/orders\/[a-zA-Z0-9-]{10,}.*/);
    await expect(page.getByRole('button', { name: /convert to invoice/i })).toBeVisible({ timeout: 15000 });

    // 5. Convert to Invoice: the whole order ("Full") in the dialog.
    await page.getByRole('button', { name: /convert to invoice/i }).click();
    await page.getByRole('dialog').getByRole('button', { name: 'Create draft invoice' }).click();
    
    // We are now on the Sales Invoice view
    await expect(page).toHaveURL(/.*\/sales\/invoices\/[a-zA-Z0-9-]{10,}.*/);
    await page.getByRole('link', { name: 'Edit', exact: true }).click();

    // Now on Sales Invoice edit form
    await expect(page.getByRole('heading', { name: /Edit Sales Invoice/i })).toBeVisible({ timeout: 15000 });
    await saveDraftThen(page, /Post Invoice|Post Bill/i);
    
    // Back to Sales Invoice view
    await expect(page).toHaveURL(/.*\/sales\/invoices\/[a-zA-Z0-9-]{10,}.*/);
    
    // We should see a success marker (like Record Payment, or the invoice status)
    await expect(page.getByText('POSTED').first()).toBeVisible({ timeout: 15000 });
  });
});

