import { test, expect } from '@playwright/test';
import { openDemoBusiness } from './helpers/session';
import { selectComboboxOption } from './helpers/combobox';

test.describe('Settings pages, reports and registers', () => {
  test.beforeEach(async ({ page }) => {
    await openDemoBusiness(page);
  });

  test('Units of Measure (UOM) Catalog CRUD', async ({ page }) => {
    await page.goto(`${page.url().replace(/\/b\/([^/]+).*/, '/b/$1')}/settings/form-defaults?tab=units`);
    // The old address leads on
    await expect(page).toHaveURL(/\/settings\/units-of-measure$/);
    await expect(page.getByRole('heading', { name: 'Units', exact: true })).toBeVisible();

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
    await dialog.getByRole('button', { name: /^(Save|Add unit)$/ }).click();

    // Verify added
    const uomRow = page.locator(`[data-settings-row="${testName}"]`);
    await expect(uomRow).toBeVisible();
    await expect(uomRow.getByText(testCode)).toBeVisible();

    // Delete custom UOM
    await uomRow.getByRole('button', { name: `Delete ${testName}`, exact: true }).click();
    await page.getByRole('alertdialog').getByRole('button', { name: 'Delete unit' }).click();
    await expect(uomRow).toHaveCount(0, { timeout: 5000 });
  });

  test('Email Templates Studio with dynamic token insertion and live preview', async ({ page }) => {
    await page.getByRole('link', { name: 'Settings', exact: true }).click();
    await page.getByPlaceholder('Search settings', { exact: true }).fill('email templates');
    await page.locator('a[href*="/settings/email?tab=templates"]').first().click();
    await expect(page.getByRole('heading', { name: 'Email', exact: true })).toBeVisible();
    await expect(page.getByRole('tab', { name: 'Templates' })).toHaveAttribute('data-state', 'active');

    // Another document's text
    await page.getByRole('combobox', { name: 'Email template' }).click();
    await page.getByRole('option', { name: 'Sales quote', exact: true }).click();
    const preview = page.getByRole('region', { name: 'Preview', exact: true });
    await expect(preview).toContainText('SQ-0042.pdf');

    // A mistyped field is refused, and a field is chosen by its name.
    await page.getByLabel('Subject').fill('Quote {{document_nummer}}');
    await page.getByRole('button', { name: /Save Template/i }).click();
    await expect(page.getByText('{{document_nummer}} is not a field').first()).toBeVisible();
    await page.getByLabel('Subject').fill('Quote ');
    await page.getByRole('button', { name: 'Insert field' }).click();
    await page.getByRole('menuitem', { name: 'Number', exact: true }).click();
    await expect(page.getByLabel('Subject')).toHaveValue('Quote {{document_number}}');

    // The preview is the email as it will arrive: the example's data, the signature, and the look that is chosen.
    await expect(preview.locator('[data-email-subject]')).toHaveText('Quote SQ-0042');
    const mail = page.frameLocator('iframe[title="Email preview"]').locator('body');
    await expect(mail).toContainText('Acme Industrial Supplies LLC');
    await expect(mail).toContainText('Best regards');
    await page.getByRole('radio', { name: 'Branded' }).click();
    await expect(mail).toContainText('Reply to this email to contact us');
    await page.getByRole('radio', { name: 'Plain' }).click();
    await expect(mail).not.toContainText('Reply to this email to contact us');

    // Save template
    await page.getByRole('button', { name: /Save Template/i }).click();
    await expect(page.getByText('Template saved')).toBeVisible();
  });

  test('Guided Opening Balances Onboarding Engine', async ({ page }) => {
    await page.getByRole('link', { name: 'Settings', exact: true }).click();
    await page.locator('a[href$="/settings/opening-balances"]').first().click();
    await expect(page.getByRole('heading', { name: 'Opening balances', exact: true }).first()).toBeVisible();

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

  test('Global Financial Lock Date period closing controls', async ({ page }) => {
    await page.getByRole('link', { name: 'Settings', exact: true }).click();
    await page.getByPlaceholder('Search settings', { exact: true }).fill('lock date');
    await page.locator('a[href$="/settings/lock-date"]').first().click();
    await expect(page.getByRole('heading', { name: 'Close the books', exact: true })).toBeVisible();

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

  test('Chart of Accounts universal clickable balance drill-down', async ({ page }) => {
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

  test('Profit & Loss reports drill-down and Cash vs Accrual basis toggle', async ({ page }) => {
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
    await expect(page.getByRole('link', { name: /^Export$/ })).toBeVisible();
  });

  test('Commercial register multi-select batch operations bar', async ({ page }) => {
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
      await expect(page.getByRole('button', { name: /^Export$/ }).first()).toBeVisible();
      await expect(page.getByRole('button', { name: /^Print$/i })).toHaveCount(0);

      // Click "Clear" button in dock
      await page.getByRole('button', { name: /Clear/i }).click();
      await expect(page.locator('div.fixed.bottom-6')).not.toBeVisible();
    }
  });
});
