import { test, expect } from '@playwright/test';
import { openDemoBusiness } from './helpers/session';
import { selectComboboxOption } from './helpers/combobox';

test.describe('Manager.io ERP Features & Interactive Flows', () => {
  test.beforeEach(async ({ page }) => {
    await openDemoBusiness(page);
  });

  test('1. Settings Hub displays new Manager.io modules and filters correctly', async ({ page }) => {
    await page.getByRole('link', { name: 'Settings', exact: true }).click();
    await expect(page.getByRole('heading', { name: 'Settings' })).toBeVisible();

    // One card per page; each page's tabs (Payment terms, Lock date…) are listed under it
    await expect(page.locator('main a[href$="/settings/form-defaults"]')).toBeVisible();
    await expect(page.locator('main a[href$="/settings/email"]')).toBeVisible();
    await expect(page.locator('main a[href$="/settings/opening-balances"]')).toBeVisible();
    await expect(page.locator('main a[href$="/settings/form-defaults?tab=payment-terms"]')).toBeVisible();
    await expect(page.locator('main a[href$="/settings/opening-balances?tab=lock-date"]')).toBeVisible();

    // Search reaches tabs: "Payment" finds Payment terms, not Units
    const searchInput = page.getByPlaceholder('Search settings', { exact: true });
    await searchInput.fill('Payment');
    await expect(page.locator('a[href*="/settings/form-defaults?tab=payment-terms"]')).toBeVisible();
    await expect(page.locator('a[href*="/settings/form-defaults?tab=units"]')).toHaveCount(0);

    // Clear filter
    await page.locator('button:has(svg.lucide-x)').click();
    await expect(page.locator('main a[href$="/settings/form-defaults"]')).toBeVisible();
  });

  test('2. Payment Terms Presets Manager CRUD and calculations', async ({ page }) => {
    await page.getByRole('link', { name: 'Settings', exact: true }).click();
    await page.getByPlaceholder('Search settings', { exact: true }).fill('payment terms');
    await page.locator('a[href*="/settings/form-defaults?tab=payment-terms"]').first().click();
    await expect(page.getByRole('heading', { name: 'Document defaults', exact: true })).toBeVisible();
    await expect(page.getByRole('tab', { name: 'Payment terms' })).toHaveAttribute('data-state', 'active');

    // Verify seeded presets exist
    await expect(page.getByText('Net 30', { exact: true })).toBeVisible();
    await expect(page.getByText('Due on Receipt', { exact: true })).toBeVisible();

    // Create a new custom term: Net 21
    const testTermName = `Net 21 Test ${Date.now().toString().slice(-4)}`;
    await page.getByRole('button', { name: 'Add payment term', exact: true }).click();
    const dialog = page.getByRole('dialog');
    await dialog.locator('#termName').fill(testTermName);
    await dialog.locator('#daysCount').fill('21');
    await dialog.getByRole('button', { name: 'Add payment term', exact: true }).click();

    // Verify created term appears in list
    const termRow = page.locator(`[data-settings-row="${testTermName}"]`);
    await expect(termRow).toBeVisible();
    await expect(termRow.getByText(/21 days from invoice date/i)).toBeVisible();

    // Edit term: the row's own Edit button
    await termRow.getByRole('button', { name: `Edit ${testTermName}`, exact: true }).click();
    await dialog.locator('#daysCount').fill('28');
    await dialog.getByRole('button', { name: 'Save changes', exact: true }).click();
    await expect(termRow.getByText(/28 days from invoice date/i)).toBeVisible();

    // Clean up - delete term with the row's red Delete button
    await termRow.getByRole('button', { name: `Delete ${testTermName}`, exact: true }).click();
    await page.getByRole('alertdialog').getByRole('button', { name: 'Delete payment term' }).click();
    await expect(termRow).toHaveCount(0, { timeout: 5000 });
  });

  test('3. Units of Measure (UOM) Catalog CRUD', async ({ page }) => {
    await page.goto(`${page.url().replace(/\/b\/([^/]+).*/, '/b/$1')}/settings/form-defaults?tab=units`);
    await expect(page.getByRole('heading', { name: 'Document defaults', exact: true })).toBeVisible();
    await expect(page.getByRole('tab', { name: 'Units of measure' })).toHaveAttribute('data-state', 'active');

    // Verify standard seeded units exist
    await expect(page.getByText('Pieces', { exact: true })).toBeVisible();
    await expect(page.getByText('Kilograms', { exact: true })).toBeVisible();

    // Add a new custom UOM
    const testCode = `ctn${Date.now().toString().slice(-4)}`;
    const testName = `Carton Container ${Date.now().toString().slice(-4)}`;
    await page.getByRole('button', { name: 'Add unit', exact: true }).click();
    const dialog = page.getByRole('dialog');
    await dialog.locator('#uom-code').fill(testCode);
    await dialog.locator('#uom-name').fill(testName);
    await selectComboboxOption(page, dialog.locator('#uom-unece'), 'XBX — Box');
    await dialog.getByRole('button', { name: 'Add unit', exact: true }).click();

    // Verify added
    const uomRow = page.locator(`[data-settings-row="${testName}"]`);
    await expect(uomRow).toBeVisible();
    await expect(uomRow.getByText(testCode)).toBeVisible();

    // Delete custom UOM
    await uomRow.getByRole('button', { name: `Delete ${testName}`, exact: true }).click();
    await page.getByRole('alertdialog').getByRole('button', { name: 'Delete unit' }).click();
    await expect(uomRow).toHaveCount(0, { timeout: 5000 });
  });

  test('4. Email Templates Studio with dynamic token insertion and live preview', async ({ page }) => {
    await page.getByRole('link', { name: 'Settings', exact: true }).click();
    await page.getByPlaceholder('Search settings', { exact: true }).fill('email templates');
    await page.locator('a[href*="/settings/email?tab=templates"]').first().click();
    await expect(page.getByRole('heading', { name: 'Email', exact: true })).toBeVisible();
    await expect(page.getByRole('tab', { name: 'Templates' })).toHaveAttribute('data-state', 'active');

    // Switch tabs
    await page.getByRole('radio', { name: /Sales Quote/i }).click();
    await expect(page.getByRole('heading', { name: 'Sales quote email' })).toBeVisible();

    // A mistyped field is refused, and a field is chosen by its name.
    await page.getByLabel('Subject').fill('Quote {{document_nummer}}');
    await page.getByRole('button', { name: /Save Template/i }).click();
    await expect(page.getByText('{{document_nummer}} is not a field').first()).toBeVisible();
    await page.getByLabel('Subject').fill('Quote ');
    await page.getByRole('button', { name: 'Insert field' }).click();
    await page.getByRole('menuitem', { name: 'Number', exact: true }).click();
    await expect(page.getByLabel('Subject')).toHaveValue('Quote {{document_number}}');

    // Verify live preview card shows sample interpolation
    await expect(page.getByText('Preview', { exact: true })).toBeVisible();
    await expect(page.getByText(/Acme Industrial Supplies LLC/i)).toBeVisible();

    // Save template
    await page.getByRole('button', { name: /Save Template/i }).click();
    await expect(page.getByText('Template saved')).toBeVisible();
  });

  test('5. Guided Opening Balances Onboarding Engine', async ({ page }) => {
    await page.getByRole('link', { name: 'Settings', exact: true }).click();
    await page.locator('a[href$="/settings/opening-balances"]').first().click();
    await expect(page.getByRole('heading', { name: 'Books setup', exact: true })).toBeVisible();
    await expect(page.getByRole('tab', { name: 'Opening balances' })).toHaveAttribute('data-state', 'active');

    // Verify self-balancing debit/credit summary banner
    await expect(page.getByText(/Debits:/i)).toBeVisible();
    await expect(page.getByText(/Credits:/i)).toBeVisible();

    // Verify account sections
    await expect(page.getByText(/Assets \(Bank, Cash/i)).toBeVisible();
    await expect(page.getByText(/Liabilities \(Payables/i)).toBeVisible();

    // Date picker field
    const dateInput = page.locator('#opening-date');
    await expect(dateInput).toBeVisible();
  });

  test('6. Global Financial Lock Date period closing controls', async ({ page }) => {
    await page.getByRole('link', { name: 'Settings', exact: true }).click();
    await page.getByPlaceholder('Search settings', { exact: true }).fill('lock date');
    await page.locator('a[href*="/settings/opening-balances?tab=lock-date"]').first().click();
    await expect(page.getByRole('heading', { name: 'Books setup', exact: true })).toBeVisible();
    await expect(page.getByRole('tab', { name: 'Lock date' })).toHaveAttribute('data-state', 'active');

    // Fill lock date
    const lockDateInput = page.locator('#lock-date');
    await lockDateInput.fill('2026-06-30');

    // Save Lock Date
    await page.getByRole('button', { name: 'Close the books', exact: true }).click();
    await expect(page.getByText(/Books are closed up to/i)).toBeVisible();

    // Verify active lock status badge
    await expect(page.getByText(/^Closed up to/i)).toBeVisible();

    // Clear lock date
    await page.getByRole('button', { name: 'Remove lock date', exact: true }).click();
    await page.getByLabel('Reason').fill('Browser check');
    await page.getByRole('dialog').getByRole('button', { name: 'Remove lock date', exact: true }).click();
    await expect(page.getByText(/Books are open again/i)).toBeVisible();
    await expect(page.getByText('Open', { exact: true })).toBeVisible();
  });

  test('7. Chart of Accounts universal clickable balance drill-down', async ({ page }) => {
    await page.getByRole('link', { name: 'Chart of accounts', exact: true }).click();
    await expect(page.getByRole('heading', { name: /Chart of Accounts/i })).toBeVisible();

    // Check account balances are interactive links drilling into the General Ledger
    const balanceLinks = page.locator('tbody tr td a[href*="/reports/general-ledger?accountId="]');
    const count = await balanceLinks.count();
    expect(count).toBeGreaterThan(0);

    // Click the first balance link
    const firstLink = balanceLinks.first();
    await firstLink.click();

    // Verify navigation to General Ledger with filtered account
    await expect(page.getByRole('heading', { name: 'General Ledger' })).toBeVisible();
    expect(page.url()).toContain('/reports/general-ledger');
    expect(page.url()).toContain('accountId=');
  });

  test('8. Profit & Loss reports drill-down and Cash vs Accrual basis toggle', async ({ page }) => {
    await page.getByRole('link', { name: 'Reports', exact: true }).click();
    await page.locator('a[href*="/reports/profit-loss"]').first().click();
    await expect(page.getByRole('heading', { name: 'Profit & loss', exact: true })).toBeVisible();

    // Verify Cash vs Accrual basis select dropdown exists
    const basisSelect = page.getByRole('combobox', { name: 'Basis' });
    await expect(basisSelect).toBeVisible();

    // Switch to Cash Basis and submit form
    await selectComboboxOption(page, basisSelect, 'cash');
    await page.getByRole('button', { name: 'Apply', exact: true }).click();
    await expect(page).toHaveURL(/basis=cash/);

    // Switch back to Accrual Basis
    await selectComboboxOption(page, basisSelect, 'accrual');
    await page.getByRole('button', { name: 'Apply', exact: true }).click();
    await expect(page).not.toHaveURL(/basis=cash/);

    // Verify export CSV button is present
    await expect(page.getByRole('link', { name: /Export CSV/i })).toBeVisible();
  });

  test('9. Commercial register multi-select batch operations bar', async ({ page }) => {
    await page.getByRole('link', { name: 'Sales invoices', exact: true }).click();
    await expect(page.getByRole('heading', { name: 'Sales Invoices' })).toBeVisible();

    // Look for row selection checkboxes in table
    const rowCheckboxes = page.locator('tbody [role="checkbox"], tbody input[type="checkbox"]');
    const rowCount = await rowCheckboxes.count();

    if (rowCount > 0) {
      // Select first row
      await rowCheckboxes.first().click();

      // Verify BatchActionBar floating bar appears at bottom
      const batchBar = page.getByText(/^\d+ selected$/i);
      await expect(batchBar).toBeVisible();
      await expect(page.getByRole('button', { name: /Export CSV/i }).first()).toBeVisible();
      await expect(page.getByRole('button', { name: /^Print$/i })).toHaveCount(0);

      // Click "Clear" button in dock
      await page.getByRole('button', { name: /Clear/i }).click();
      await expect(page.locator('div.fixed.bottom-6')).not.toBeVisible();
    }
  });

  test('10. Commercial forms end with in-page Cancel and Save draft; totals stay in the totals panel', async ({ page }) => {
    await page.getByRole('link', { name: 'Sales invoices', exact: true }).click();
    await page.getByRole('link', { name: 'New Invoice' }).first().click();
    await expect(page.getByRole('heading', { name: 'New Sales Invoice' })).toBeVisible();

    await expect(page.locator('div.sticky.bottom-0')).toHaveCount(0);
    await expect(page.getByText('Total:', { exact: true })).toHaveCount(0);
    await expect(page.getByRole('link', { name: 'Cancel', exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Save draft', exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: /Create & Post/i })).toHaveCount(0);
    await expect(page.locator('dl > div').filter({ has: page.locator('dt', { hasText: /^Total$/ }) })).toBeVisible();
  });
});
