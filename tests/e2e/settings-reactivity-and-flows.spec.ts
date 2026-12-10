import { test, expect } from '@playwright/test';
import { openDemoBusiness } from './helpers/session';
import { selectComboboxOption } from './helpers/combobox';

test.describe('Settings Reactivity, PDF Generations, and System Health Flows', () => {
  test.beforeEach(async ({ page }) => {
    await openDemoBusiness(page);
  });

  test('1. Settings Reactivity: Numbering, Business Profile, UOM, and Payment Terms', async ({ page }) => {
    test.setTimeout(90000);
    const businessId = page.url().match(/\/b\/([^/]+)/)?.[1] || 'demo';

    // ── A. Document Numbering Reactivity ───────────────────────────────────
    await page.goto(`/b/${businessId}/settings/numbering`);
    await expect(page).toHaveURL(/\/settings\/form-defaults\?tab=numbering$/);
    await expect(page.getByRole('tab', { name: 'Numbering' })).toHaveAttribute('data-state', 'active');
    
    // Fill custom invoice prefix and padding
    await page.locator('#prefix').fill('AUTOINV-');
    await page.locator('#padding').fill('5');
    await page.getByRole('button', { name: /save all numbering sequences/i }).click();
    await expect(page.getByText(/document numbering updated/i).first()).toBeVisible({ timeout: 10000 });

    // ── B. Business Profile & Branding Reactivity ───────────────────────────
    await page.goto(`/b/${businessId}/settings/business-profile`);
    await expect(page.getByRole('heading', { name: 'Business profile', exact: true })).toBeVisible();

    const uniqueLegalName = `Enterprise Horizons LLC ${Date.now()}`;
    await page.locator('#legalName').fill(uniqueLegalName);
    await page.locator('#taxId').fill('100999888777003');
    await page.getByRole('button', { name: 'Save changes' }).filter({ visible: true }).click();
    await expect(page.getByText(/business profile updated/i).first()).toBeVisible({ timeout: 10000 });

    // ── C. Payment Terms Presets CRUD ───────────────────────────────────────
    await page.goto(`/b/${businessId}/settings/payment-terms`);
    await expect(page.getByRole('heading', { name: 'Document defaults', exact: true })).toBeVisible();
    await expect(page.getByRole('tab', { name: 'Payment terms' })).toHaveAttribute('data-state', 'active');

    const termName = `E2E Net 75 Days ${Date.now()}`;
    await page.getByRole('button', { name: 'Add payment term', exact: true }).click();
    await page.getByRole('dialog').locator('#termName').fill(termName);
    await page.getByRole('dialog').locator('#daysCount').fill('75');
    await page.getByRole('dialog').getByRole('button', { name: 'Add payment term', exact: true }).click();
    await expect(page.getByText(termName).first()).toBeVisible({ timeout: 10000 });

    // ── D. Units of Measure Catalog CRUD ───────────────────────────────────
    await page.goto(`/b/${businessId}/settings/units-of-measure`);
    await expect(page.getByRole('heading', { name: 'Document defaults', exact: true })).toBeVisible();
    await expect(page.getByRole('tab', { name: 'Units of measure' })).toHaveAttribute('data-state', 'active');

    const uomCode = `bx${Date.now().toString().slice(-4)}`;
    await page.getByRole('button', { name: 'Add unit', exact: true }).click();
    await page.getByRole('dialog').locator('#uom-code').fill(uomCode);
    await page.getByRole('dialog').locator('#uom-name').fill('Master Carton of 50');
    await selectComboboxOption(page, page.getByRole('dialog').locator('#uom-unece'), 'XBX — Box');
    await page.getByRole('dialog').getByRole('button', { name: 'Add unit', exact: true }).click();
    await expect(page.getByText(uomCode).first()).toBeVisible({ timeout: 10000 });
  });

  test('2. Error log for admins; system health only for platform admins', async ({ page }) => {
    test.setTimeout(60000);
    const businessId = page.url().match(/\/b\/([^/]+)/)?.[1] || 'demo';

    // The old address opens the Error log page
    await page.goto(`/b/${businessId}/settings/system-health`);
    await expect(page).toHaveURL(/\/settings\/logs\?tab=health$/);
    await expect(page.getByRole('heading', { name: 'Error log', exact: true })).toBeVisible();

    const healthTab = page.getByRole('tab', { name: 'System health' });
    if ((await healthTab.count()) === 0) return; // a business admin sees the log only

    await healthTab.click();
    await expect(page.getByText(/Heap memory/i).first()).toBeVisible();
    await page.getByRole('button', { name: /trigger sample sentry trace/i }).click();
    await expect(page.getByText(/Sample Sentry trace & error logged successfully/i).first()).toBeVisible({ timeout: 10000 });

    // The diagnostic error shows in the Error log tab
    await page.goto(`/b/${businessId}/settings/logs`);
    await expect(page.getByText(/Diagnostic test error triggered by admin/i).first()).toBeVisible({ timeout: 10000 });
  });

  test('3. Document Templates Studio & PDF Route Generation', async ({ page }) => {
    test.setTimeout(90000);
    const businessId = page.url().match(/\/b\/([^/]+)/)?.[1] || 'demo';

    // Verify templates studio UI
    await page.goto(`/b/${businessId}/settings/document-templates`);
    await expect(page.getByRole('heading', { name: 'PDF templates', exact: true })).toBeVisible();

    // Templates open in the editor from the list; layout presets live on its Style & Colors tab
    await page.getByRole('button', { name: 'New template' }).click();
    await page.locator('#template-name').fill(`Flow template ${Date.now()}`);
    await page.getByRole('button', { name: 'Create and edit' }).click();
    await expect(page.getByRole('heading', { name: /^Flow template/ })).toBeVisible({ timeout: 20_000 });
    await page.getByRole('tab', { name: /Style & Colors/i }).click();
    await expect(page.getByText(/Classic/i).first()).toBeVisible();
    await expect(page.getByText(/Minimal/i).first()).toBeVisible();
    await expect(page.getByText(/Modern/i).first()).toBeVisible();

    // Check preview PDF endpoint directly
    const previewRes = await page.request.post(`/api/businesses/${businessId}/document-templates/preview-pdf`, {
      // State-changing API routes accept only the app's own origin (a browser fetch sends it).
      headers: { origin: new URL(page.url()).origin },
      data: {
        documentType: 'sales-invoice',
        variant: 'modern',
        settings: {
          templateLayout: 'modern',
          primaryColor: '#2563eb',
          fontSize: 'normal',
          showSignatureBlock: true,
          signatureLabel: 'Authorized Signatory',
        },
      },
    });

    expect(previewRes.status()).toBe(200);
    expect(previewRes.headers()['content-type']).toContain('application/pdf');
    const pdfBytes = await previewRes.body();
    expect(pdfBytes.length).toBeGreaterThan(2000);
    expect(pdfBytes.subarray(0, 4).toString()).toBe('%PDF');
  });
});
