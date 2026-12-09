import { test, expect } from '@playwright/test';
import { openDemoBusiness } from './helpers/session';

test.describe('Settings Module', () => {
  test.beforeEach(async ({ page }) => {
    await openDemoBusiness(page);
  });

  test('can view settings index and filter by keyword', async ({ page }) => {
    await page.getByRole('link', { name: 'Settings' }).click();
    await expect(page.getByRole('heading', { name: 'Settings' })).toBeVisible();

    // One card per page, grouped
    for (const group of ['Business', 'Accounting & tax', 'Documents & email', 'Account & system']) {
      await expect(page.getByRole('heading', { name: group, exact: true })).toBeVisible();
    }
    await expect(page.locator('main').getByRole('link', { name: 'Email', exact: true })).toBeVisible();
    await expect(page.locator('main').getByRole('link', { name: /Branding/ })).toHaveCount(0);

    // Search reaches tabs inside pages
    const searchInput = page.getByPlaceholder('Search settings', { exact: true });
    await searchInput.fill('numbering');
    await expect(page.getByRole('link', { name: /Document defaults › Document numbering/ })).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Business', exact: true })).not.toBeVisible();

    // Clear search
    await page.locator('button:has(svg.lucide-x)').click();
    await expect(page.getByRole('heading', { name: 'Business', exact: true })).toBeVisible();
  });

  test('can update business profile and branding', async ({ page }) => {
    await page.getByRole('link', { name: 'Settings' }).click();
    await page.getByRole('link', { name: /^Business profile/i }).click();
    await expect(page.getByRole('heading', { name: 'Business profile', exact: true })).toBeVisible();

    // Fill profile fields
    const testTradingName = `Acme Gulf ${Date.now().toString().slice(-4)}`;
    await page.locator('#tradingName').fill(testTradingName);
    await page.locator('#legalName').fill(`${testTradingName} FZ-LLC`);
    await page.getByRole('button', { name: 'Save changes' }).click();
    await expect(page.getByText(/Business profile updated/i)).toBeVisible();

    // Contact & address saves on its own and keeps the details saved above
    await page.getByRole('tab', { name: 'Contact & address' }).click();
    await page.locator('#city').fill('Dubai');
    await page.locator('#addressLine1').fill('Office 802, Business Bay Tower');
    await page.getByRole('button', { name: 'Save changes' }).click();
    await expect(page.getByText(/Business profile updated/i).first()).toBeVisible();

    // Refresh and verify persistence
    await page.reload();
    await expect(page.locator('#tradingName')).toHaveValue(testTradingName);
    await expect(page.locator('#city')).toHaveValue('Dubai');

    // The old single-tab link opens Details
    await page.goto(`${page.url().replace(/\?.*$/, '')}?tab=company`);
    await expect(page).toHaveURL(/\?tab=details$/);
    await expect(page.getByRole('tab', { name: 'Details' })).toHaveAttribute('data-state', 'active');
  });

  test('can update regional and localization settings', async ({ page }) => {
    await page.getByRole('link', { name: 'Settings' }).click();
    await page.getByRole('link', { name: /Regional formats/i }).click();
    await expect(page.getByRole('heading', { name: 'Business profile', exact: true })).toBeVisible();
    await expect(page.getByRole('tab', { name: 'Regional formats' })).toHaveAttribute('data-state', 'active');

    // Select ISO date format and 24-hour time
    await page.getByRole('radio', { name: /^YYYY-MM-DD/ }).click();
    await page.getByRole('radio', { name: /^24-hour clock/i }).click();

    // Save
    await page.getByRole('button', { name: 'Save changes' }).click();
    await expect(page.getByText(/Regional and localization settings updated/i)).toBeVisible();

    // Refresh and check persisted values
    await page.reload();
    await expect(page.getByRole('radio', { name: /^YYYY-MM-DD/ })).toBeChecked();
    await expect(page.getByRole('radio', { name: /^24-hour clock/i })).toBeChecked();
  });

  test('can view and update document numbering sequences', async ({ page }) => {
    await page.getByRole('link', { name: 'Settings' }).click();
    await page.getByRole('link', { name: /Document Numbering/i }).click();
    await expect(page.getByRole('heading', { name: 'Numbering' })).toBeVisible();

    // Groups are tabs; the purchases tab holds the debit note sequence
    for (const tab of ['Sales', 'Purchases', 'Inventory & projects', 'Banking & journals']) {
      await expect(page.getByRole('tab', { name: tab, exact: true })).toBeVisible();
    }
    await expect(page.locator('#salesQuotePrefix')).toBeVisible();
    await page.getByRole('tab', { name: 'Purchases', exact: true }).click();
    await expect(page.locator('#debitNotePrefix')).toBeVisible();
    await page.getByRole('tab', { name: 'Sales', exact: true }).click();

    // Update quote prefix
    await page.locator('#salesQuotePrefix').fill('QUO-');
    await page.getByRole('button', { name: /Save all numbering sequences/i }).click();
    await expect(page.getByText(/Document numbering updated/i)).toBeVisible();
  });

  test('can configure form defaults with line toggles', async ({ page }) => {
    await page.getByRole('link', { name: 'Settings' }).click();
    await page.getByRole('link', { name: /^Form defaults/i }).click();
    await expect(page.getByRole('heading', { name: 'Document defaults', exact: true })).toBeVisible();

    // Verify sections
    await expect(page.getByText('Sales Documents')).toBeVisible();
    await expect(page.getByText('Purchase Documents')).toBeVisible();
    await expect(page.getByText('Inventory & Stock')).toBeVisible();

    // Click on Sales Invoice form default
    await page.locator('main a[href*="form-defaults/sales-invoice"]').click();
    await expect(page.getByRole('heading', { name: /Sales Invoice defaults/i })).toBeVisible();

    // Check payment terms input and toggle
    await page.locator('#defaultPaymentTermsDays').fill('45');
    // Notes and terms come from Settings → Terms & conditions for commercial documents.
    await expect(page.locator('#defaultNotes')).toHaveCount(0);
    await page.getByRole('button', { name: 'Save changes' }).click();
    await expect(page.getByText(/Form defaults saved/i)).toBeVisible();
  });

  test('can view appearance settings', async ({ page }) => {
    await page.getByRole('link', { name: 'Settings' }).click();
    await page.locator('main').getByRole('link', { name: /^My account/i }).click();
    await page.getByRole('tab', { name: 'Appearance' }).click();
    await expect(page.getByRole('heading', { name: 'My account', exact: true })).toBeVisible();
    await expect(page.getByRole('tab', { name: 'Appearance' })).toHaveAttribute('data-state', 'active');

    // Check live preview card and theme controls
    await expect(page.getByText(/Live Interface Preview/i)).toBeVisible();
    await expect(page.getByRole('radio', { name: /^Light\b/i })).toBeVisible();
    await expect(page.getByRole('radio', { name: /^Dark\b/i })).toBeVisible();
  });

  test('can view tax codes settings', async ({ page }) => {
    await page.getByRole('link', { name: 'Settings' }).click();
    await page.getByPlaceholder('Search settings', { exact: true }).fill('tax codes');
    await page.locator('main').getByRole('link', { name: /Tax › Tax codes/ }).click();
    await expect(page.getByRole('heading', { name: /^Tax/ })).toBeVisible();
    await expect(page.getByRole('tab', { name: 'Tax codes' })).toHaveAttribute('data-state', 'active');
  });

  test('can view document templates settings and studio preview', async ({ page }) => {
    await page.getByRole('link', { name: 'Settings' }).click();
    await page.locator('main').getByRole('link', { name: /PDF templates/i }).first().click();
    await expect(page.getByRole('heading', { name: 'PDF templates', exact: true })).toBeVisible();

    // Editor controls and the preview panel
    await expect(page.getByRole('heading', { name: /Sales Invoice design/i })).toBeVisible();
    await expect(page.getByText('Preview', { exact: true })).toBeVisible();

    // Style & Colors tab
    await page.getByRole('tab', { name: /Style & Colors/i }).click();
    await expect(page.getByRole('radio', { name: /minimal/i })).toBeVisible();

    // Verify tabs
    await page.getByRole('tab', { name: /Logo & images/i }).click();
    await expect(page.getByRole('heading', { name: 'Logo', exact: true })).toBeVisible();

    await page.getByRole('tab', { name: /Columns & extras/i }).click();
    await expect(page.getByText(/Columns and sections to show/i)).toBeVisible();
    await expect(page.getByText(/Watermark text/i)).toBeVisible();
  });
});
