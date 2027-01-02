import { test, expect } from '@playwright/test';
import { openDemoBusiness } from './helpers/session';
import { selectComboboxOption } from './helpers/combobox';

test.describe('Settings Module', () => {
  test.beforeEach(async ({ page }) => {
    await openDemoBusiness(page);
  });

  test('can view settings index and filter by keyword', async ({ page }) => {
    await page.getByRole('link', { name: 'Settings' }).click();
    await expect(page.getByRole('heading', { name: 'Settings' })).toBeVisible();

    // One card per page, grouped
    for (const group of ['Business', 'Documents', 'Money and tax', 'Payroll']) {
      await expect(page.getByRole('heading', { name: group, exact: true })).toBeVisible();
    }
    await expect(page.locator('main').getByRole('link', { name: 'Email', exact: true })).toBeVisible();

    // Search reaches tabs inside pages, and knows the old names
    const searchInput = page.getByPlaceholder('Search settings', { exact: true });
    await searchInput.fill('logo');
    await expect(page.locator('main').getByRole('link', { name: 'Business details', exact: true })).toHaveAttribute('href', /business-profile/);
    await searchInput.fill('books setup');
    await expect(page.locator('main').getByRole('link', { name: 'Close the books', exact: true })).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Business', exact: true })).not.toBeVisible();

    // Clear search
    await page.locator('button:has(svg.lucide-x)').click();
    await expect(page.getByRole('heading', { name: 'Business', exact: true })).toBeVisible();
  });

  test('can update business profile and branding', async ({ page }) => {
    await page.getByRole('link', { name: 'Settings' }).click();
    await page.getByRole('link', { name: 'Business details', exact: true }).click();
    await expect(page.getByRole('heading', { name: 'Business details', exact: true })).toBeVisible();

    // Fill profile fields
    const testTradingName = `Acme Gulf ${Date.now().toString().slice(-4)}`;
    await page.locator('#tradingName').fill(testTradingName);
    await page.locator('#legalName').fill(`${testTradingName} FZ-LLC`);
    await page.getByRole('button', { name: 'Save changes' }).click();
    await expect(page.getByText("Changes saved")).toBeVisible();

    // Contact & address saves on its own and keeps the details saved above
    await page.getByRole('tab', { name: 'Contact & address' }).click();
    await page.locator('#city').fill('Dubai');
    await page.locator('#addressLine1').fill('Office 802, Business Bay Tower');
    await page.getByRole('button', { name: 'Save changes' }).click();
    await expect(page.getByText("Changes saved").first()).toBeVisible();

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
    await page.getByPlaceholder('Search settings', { exact: true }).fill('regional');
    await page.locator('main').getByRole('link', { name: /Business details › Regional formats/ }).click();
    await expect(page.getByRole('heading', { name: 'Business details', exact: true })).toBeVisible();
    await expect(page.getByRole('tab', { name: 'Regional formats' })).toHaveAttribute('data-state', 'active');

    await page.getByRole('radio', { name: '2026-12-31' }).click();

    // Save
    await page.getByRole('button', { name: 'Save changes' }).click();
    await expect(page.getByText("Changes saved")).toBeVisible();

    // Refresh and check persisted values
    await page.reload();
    await expect(page.getByRole('radio', { name: '2026-12-31' })).toBeChecked();

    // Back to the usual one: other specs read the dates on this business's documents.
    await page.getByRole('radio', { name: '31 Dec 2026' }).click();
    await page.getByRole('button', { name: 'Save changes' }).click();
    await expect(page.getByRole('button', { name: 'Save changes' })).toBeDisabled();
  });

  test('can view and update document numbering sequences', async ({ page }) => {
    await page.getByRole('link', { name: 'Settings' }).click();
    await page.getByPlaceholder('Search settings', { exact: true }).fill('numbering');
    await page.locator('main').getByRole('link', { name: 'Numbering', exact: true }).click();
    await expect(page.getByRole('heading', { name: 'Numbering', exact: true })).toBeVisible();

    // Groups are tabs; the purchases tab holds the debit note sequence
    for (const tab of ['Sales', 'Purchases', 'Inventory & projects', 'Banking & journals']) {
      await expect(page.getByRole('tab', { name: tab, exact: true })).toBeVisible();
    }
    await expect(page.locator('#salesQuotePrefix')).toBeVisible();
    await page.getByRole('tab', { name: 'Purchases', exact: true }).click();
    await expect(page.locator('#debitNotePrefix')).toBeVisible();
    await expect(page).toHaveURL(/tab=purchases$/);
    await page.getByRole('tab', { name: 'Sales', exact: true }).click();

    // Update quote prefix
    await page.locator('#salesQuotePrefix').fill('QUO-');
    await page.getByRole('button', { name: 'Save changes', exact: true }).click();
    await expect(page.getByText("Changes saved")).toBeVisible();
  });

  test('defaults: one page with a block for sales and one for purchases', async ({ page }) => {
    await page.getByRole('link', { name: 'Settings' }).click();
    await page.locator('main').getByRole('link', { name: 'Defaults', exact: true }).click();
    await expect(page.getByRole('heading', { name: 'Defaults', exact: true })).toBeVisible();
    for (const block of ['Sales', 'Purchases']) await expect(page.getByRole('region', { name: block, exact: true }).getByRole('switch', { name: 'Prices include VAT' })).toBeVisible();

    await selectComboboxOption(page, page.locator('#sales-paymentTermId'), 'Net 45');
    await page.getByRole('button', { name: 'Save changes' }).click();
    await expect(page.getByText("Changes saved")).toBeVisible();
    await page.reload();
    await expect(page.locator('#sales-paymentTermId')).toContainText('Net 45');
    await expect(page.locator('#purchases-paymentTermId')).not.toContainText('Net 45');

    // A document's old page leads here
    await page.goto(`${page.url()}/sales-invoice`);
    await expect(page).toHaveURL(/\/settings\/form-defaults$/);
  });

  test('can view appearance settings', async ({ page }) => {
    await page.getByRole('link', { name: 'Settings' }).click();
    // It belongs to the login, not to the business: the search leads there.
    await page.getByPlaceholder('Search settings', { exact: true }).fill('appearance');
    await page.locator('main').getByRole('link', { name: /Appearance/ }).first().click();
    await expect(page.getByRole('heading', { name: 'My account', exact: true })).toBeVisible();
    await expect(page.getByRole('tab', { name: 'Appearance' })).toHaveAttribute('data-state', 'active');

    // Each choice is saved by the click: no Save
    await expect(page.getByRole('radiogroup', { name: 'Text size' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Save changes' })).toHaveCount(0);
    await expect(page.getByRole('radio', { name: /^Light\b/i })).toBeVisible();
    await expect(page.getByRole('radio', { name: /^Dark\b/i })).toBeVisible();
  });

  test('can view tax codes settings', async ({ page }) => {
    await page.getByRole('link', { name: 'Settings' }).click();
    await page.getByPlaceholder('Search settings', { exact: true }).fill('tax codes');
    await page.locator('main').getByRole('link', { name: /VAT › Tax codes/ }).click();
    await expect(page.getByRole('heading', { name: /^VAT/ })).toBeVisible();
    await expect(page.getByRole('tab', { name: 'Tax codes' })).toHaveAttribute('data-state', 'active');
  });

  test('can view document templates settings and studio preview', async ({ page }) => {
    await page.getByRole('link', { name: 'Settings' }).click();
    await page.locator('main').getByRole('link', { name: /PDF templates/i }).first().click();
    await expect(page.getByRole('heading', { name: 'PDF templates', exact: true })).toBeVisible();

    // The list: the locked built-in Standard template and a Defaults tab
    await expect(page.locator('[data-settings-row="Standard"]')).toBeVisible();
    await expect(page.getByRole('tab', { name: 'Defaults' })).toBeVisible();

    // A new template opens in the one editor: starting designs, Simple / Advanced, the Page panel, Preview PDF
    await page.getByRole('button', { name: 'New template' }).click();
    await page.locator('#template-name').fill(`E2E template ${Date.now()}`);
    await page.getByRole('button', { name: 'Create and edit' }).click();
    await expect(page.getByRole('heading', { name: /^E2E template/ })).toBeVisible({ timeout: 20_000 });
    const designs = page.getByRole('radiogroup', { name: 'Starting designs' });
    await expect(designs.getByRole('radio', { name: /Classic/ })).toBeVisible();
    await expect(designs.getByRole('radio', { name: /Modern/ })).toHaveAttribute('aria-checked', 'true');
    await expect(page.getByRole('radio', { name: 'Simple' })).toBeVisible();
    await expect(page.getByRole('radio', { name: 'Advanced' })).toBeVisible();
    await expect(page.getByTestId('template-page')).toBeVisible();

    // Page panel (nothing selected): look, letterhead, margins, watermark
    const options = page.getByRole('complementary', { name: 'Options' });
    await expect(options.getByRole('heading', { name: 'Page', exact: true })).toBeVisible();
    await expect(options.getByText('Letterhead', { exact: true }).first()).toBeVisible();
    await expect(options.getByLabel('Watermark')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Preview PDF' })).toBeVisible();
  });
});
