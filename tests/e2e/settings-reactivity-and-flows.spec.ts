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
    await page.locator('#termName').fill(termName);
    await page.locator('#daysCount').fill('75');
    await page.getByRole('button', { name: /add term/i }).click();
    await expect(page.getByText(termName).first()).toBeVisible({ timeout: 10000 });

    // ── D. Units of Measure Catalog CRUD ───────────────────────────────────
    await page.goto(`/b/${businessId}/settings/units-of-measure`);
    await expect(page.getByRole('heading', { name: 'Document defaults', exact: true })).toBeVisible();
    await expect(page.getByRole('tab', { name: 'Units of measure' })).toHaveAttribute('data-state', 'active');

    const uomCode = `bx${Date.now().toString().slice(-4)}`;
    await page.locator('#uom-code').fill(uomCode);
    await page.locator('#uom-name').fill('Master Carton of 50');
    await selectComboboxOption(page, page.locator('#uom-unece'), 'XBX — Box');
    await page.getByRole('button', { name: /add unit/i }).click();
    await expect(page.getByText(uomCode).first()).toBeVisible({ timeout: 10000 });
  });

  test('2. System Health Dashboard, Live Metrics & Diagnostic Trace Trigger', async ({ page }) => {
    test.setTimeout(60000);
    const businessId = page.url().match(/\/b\/([^/]+)/)?.[1] || 'demo';

    await page.goto(`/b/${businessId}/settings`);
    const healthCard = page.locator(`a[href*="/settings/system-health"]`);
    if ((await healthCard.count()) === 0) {
      // Non-super-admin users must not see or access System Health
      const res = await page.request.get(`/b/${businessId}/settings/system-health`);
      expect(res.status()).toBe(404);
      return;
    }

    await page.goto(`/b/${businessId}/settings/system-health`);
    await expect(page.getByRole('heading', { name: /System Health & Diagnostics/i })).toBeVisible();

    // Verify key telemetry elements are rendered
    await expect(page.getByText(/Business DB \(SQLite\)/i).first()).toBeVisible();
    await expect(page.getByText(/System DB & Logs/i).first()).toBeVisible();
    await expect(page.getByText(/Hardened Pragmas/i).first()).toBeVisible();
    await expect(page.getByText(/Heap Memory/i).first()).toBeVisible();

    // Click "Trigger Sample Sentry Trace"
    const triggerBtn = page.getByRole('button', { name: /trigger sample sentry trace/i });
    await expect(triggerBtn).toBeVisible();
    await triggerBtn.click();

    // Verify confirmation toast
    await expect(page.getByText(/Sample Sentry trace & error logged successfully/i).first()).toBeVisible({ timeout: 10000 });

    // Verify trace is visible in recent traces table
    await expect(page.getByText(/Diagnostic test error triggered by admin/i).first()).toBeVisible({ timeout: 10000 });
  });

  test('3. Document Templates Studio & PDF Route Generation', async ({ page }) => {
    test.setTimeout(90000);
    const businessId = page.url().match(/\/b\/([^/]+)/)?.[1] || 'demo';

    // Verify templates studio UI
    await page.goto(`/b/${businessId}/settings/document-templates`);
    await expect(page.getByRole('heading', { name: 'PDF templates', exact: true })).toBeVisible();

    // Switch to Style & Colors tab where template layout presets live
    await page.getByRole('tab', { name: /Style & Colors/i }).click();
    await expect(page.getByText(/Classic/i).first()).toBeVisible();
    await expect(page.getByText(/Minimal/i).first()).toBeVisible();
    await expect(page.getByText(/Modern/i).first()).toBeVisible();

    // Check preview PDF endpoint directly
    const previewRes = await page.request.post(`/api/businesses/${businessId}/document-templates/preview-pdf`, {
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
