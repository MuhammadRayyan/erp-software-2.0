import { test, expect, type Page } from '@playwright/test';
import { openDemoBusiness } from './helpers/session';

test.describe('Every page', () => {
  let businessId = '';

  // Attached error tracker for zero-error policy
  function attachZeroErrorListeners(page: Page, capturedErrors: string[]) {
    page.on('console', (msg) => {
      if (msg.type() === 'error') {
        const text = msg.text();
        // Ignore harmless favicon or external extension messages if any
        if (!text.includes('favicon.ico') && !text.includes('chrome-extension')) {
          capturedErrors.push(`[Console Error] ${text}`);
        }
      }
    });

    page.on('pageerror', (err) => {
      capturedErrors.push(`[Page Error] ${err.message}`);
    });

    page.on('response', (res) => {
      const status = res.status();
      const url = res.url();
      if (status >= 400 && !url.includes('favicon.ico') && !url.includes('/api/auth/session')) {
        capturedErrors.push(`[HTTP ${status}] ${url}`);
      }
    });
  }

  test.beforeEach(async ({ page }) => {
    await openDemoBusiness(page);

    const url = page.url();
    const match = url.match(/\/b\/([^/]+)/);
    if (match) {
      businessId = match[1];
    }
  });

  test('opens without an error in the browser or from the server', async ({ page }) => {
    test.setTimeout(300000); // 5 minutes to accommodate Next.js on-demand route compilation
    const capturedErrors: string[] = [];
    attachZeroErrorListeners(page, capturedErrors);

    const routesToCrawl = [
      // Overview
      `/b/${businessId}`,
      `/b/${businessId}/overview`,
      // Customers & Suppliers
      `/b/${businessId}/customers`,
      `/b/${businessId}/customers/new`,
      `/b/${businessId}/suppliers`,
      `/b/${businessId}/suppliers/new`,
      // Sales
      `/b/${businessId}/sales/quotes`,
      `/b/${businessId}/sales/quotes/new`,
      `/b/${businessId}/sales/orders/new`,
      `/b/${businessId}/sales/invoices/new`,
      `/b/${businessId}/sales/receipts/new`,
      `/b/${businessId}/sales/credit-notes/new`,
      `/b/${businessId}/sales/delivery-notes/new`,
      `/b/${businessId}/sales/orders`,
      `/b/${businessId}/sales/invoices`,
      `/b/${businessId}/sales/delivery-notes`,
      `/b/${businessId}/sales/credit-notes`,
      `/b/${businessId}/sales/receipts`,
      // Purchases
      `/b/${businessId}/purchases/quotes`,
      `/b/${businessId}/purchases/orders/new`,
      `/b/${businessId}/purchases/invoices/new`,
      `/b/${businessId}/purchases/debit-notes/new`,
      `/b/${businessId}/purchases/goods-receipts/new`,
      `/b/${businessId}/purchases/orders`,
      `/b/${businessId}/purchases/invoices`,
      `/b/${businessId}/purchases/goods-receipts`,
      `/b/${businessId}/purchases/debit-notes`,
      `/b/${businessId}/purchases/payments`,
      // Inventory
      `/b/${businessId}/inventory/items`,
      `/b/${businessId}/inventory/items/new`,
      `/b/${businessId}/banking/accounts/new`,
      `/b/${businessId}/payroll/employees`,
      `/b/${businessId}/payroll/payslips`,
      `/b/${businessId}/payroll/end-of-service`,
      `/b/${businessId}/tax/vat`,
      `/b/${businessId}/inventory/locations`,
      `/b/${businessId}/inventory/adjustments`,
      // Projects
      `/b/${businessId}/projects`,
      // Banking
      `/b/${businessId}/banking`,
      `/b/${businessId}/banking/accounts`,
      `/b/${businessId}/purchases/payments/new?to=other`,
      `/b/${businessId}/banking/transfers/new`,
      // Accounting
      `/b/${businessId}/accounting/chart-of-accounts`,
      `/b/${businessId}/accounting/journal`,
      `/b/${businessId}/accounting/find-and-recode`,
      // Reports
      `/b/${businessId}/reports`,
      `/b/${businessId}/reports/general-ledger`,
      `/b/${businessId}/reports/trial-balance`,
      `/b/${businessId}/reports/profit-loss`,
      `/b/${businessId}/reports/balance-sheet`,
      `/b/${businessId}/reports/cash-flow-forecast`,
      `/b/${businessId}/reports/accounts-receivable`,
      `/b/${businessId}/reports/accounts-payable`,
      `/b/${businessId}/reports/stock-on-hand`,
      `/b/${businessId}/reports/vat-transactions`,
      `/b/${businessId}/reports/customer-statement`,
      `/b/${businessId}/reports/supplier-statement`,
      // Settings
      `/b/${businessId}/settings`,
      `/b/${businessId}/settings/business-profile`,
      `/b/${businessId}/settings/currencies`,
      `/b/${businessId}/settings/tax-codes`,
      `/b/${businessId}/settings/payment-terms`,
      `/b/${businessId}/settings/document-templates`,
      `/b/${businessId}/settings/custom-fields`,
      `/b/${businessId}/settings/bank-rules`,
      `/b/${businessId}/settings/opening-balances`,
      `/b/${businessId}/settings/lock-date`,
      `/b/${businessId}/settings/customize`,
      `/b/${businessId}/settings/appearance`,
      `/b/${businessId}/settings/preferences`,
    ];

    for (const route of routesToCrawl) {
      const response = await page.goto(route);
      expect(response?.ok(), `Failed to load route ${route} - HTTP ${response?.status()}`).toBeTruthy();

      // Check no Next.js error boundary / crash display
      const errorBoundary = page.locator('text=Application error: a client-side exception has occurred');
      await expect(errorBoundary).not.toBeVisible();

      const nextOverlay = page.locator('div[data-nextjs-dialog-overlay]');
      await expect(nextOverlay).not.toBeVisible();

      // Check that a page heading or container rendered
      const heading = page.locator('h1, h2, .page-title, .page-container').first();
      await expect(heading).toBeVisible({ timeout: 15000 });
    }

    // Zero-error assertion
    expect(capturedErrors, `Expected zero console errors and zero failed network responses across all routes. Found:\n${capturedErrors.join('\n')}`).toEqual([]);

    // The Error log is for platform admins
    const healthRes = await page.request.get(`/b/${businessId}/settings/logs`);
    expect([200, 404]).toContain(healthRes.status());
  });
});
