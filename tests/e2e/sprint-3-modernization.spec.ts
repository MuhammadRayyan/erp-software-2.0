import { expect, test } from "@playwright/test";
import { readFileSync } from "node:fs";
import { login } from "./helpers/session";
import { selectComboboxByIndex, selectComboboxOption } from "./helpers/combobox";
import { saveDraftThen, showLineColumn } from "./helpers/document-actions";

type Fixture = {
  businessId: string;
  secondaryBusinessId: string;
};

function fixture(): Fixture {
  return JSON.parse(readFileSync(process.env.ERP_BROWSER_META!, "utf8"));
}

test.describe("Sprint 3 UI & Workflow Modernization", () => {
  test("Ctrl+K CommandPalette navigates, Sales Invoice uses Combobox + Z-pattern + in-page form actions", async ({ page }) => {
    const errors: string[] = [];
    page.on("pageerror", (err) => errors.push(err.message));

    const f = fixture();
    await login(page);
    await page.goto(`/b/${f.businessId}/overview`);
    await expect(page.getByRole("heading", { name: "Overview", exact: true })).toBeVisible();

    // 1. Open cmdk CommandPalette with Ctrl+K and jump to New Invoice
    await page.keyboard.press("Control+k");
    const cmdInput = page.locator("[cmdk-input]");
    await expect(cmdInput).toBeVisible();
    await cmdInput.fill("New Invoice");
    await page.locator("[cmdk-item]").filter({ hasText: "New Invoice" }).first().click();
    await expect(page).toHaveURL(new RegExp(`/b/${f.businessId}/sales/invoices/new$`));

    // 2. Combobox selections & isolated live totals calculation
    await selectComboboxByIndex(page, page.getByLabel("Customer", { exact: true }), 1);
    await expect(page.getByLabel("Customer", { exact: true })).not.toHaveAttribute("data-value", "");

    await page.getByLabel("Line 1 description", { exact: true }).fill("Sprint 3 Ergonomics Service");
    await page.getByLabel("Line 1 quantity", { exact: true }).fill("2");
    await page.getByLabel("Line 1 unit price", { exact: true }).fill("100.00");
    await showLineColumn(page, "Account");
    await selectComboboxByIndex(page, page.getByLabel("Line 1 sales account", { exact: true }), 1);
    await selectComboboxByIndex(page, page.getByLabel("Default tax", { exact: true }), 2);

    // Totals live in the totals panel; the form ends with Cancel + Save draft, no sticky bar or repeated total.
    const totalsSummary = page.locator("dl", { hasText: "Total before VAT" });
    await expect(totalsSummary).toBeVisible();
    await expect(totalsSummary).toContainText("200.00");
    await expect(page.locator("div.sticky.bottom-0")).toHaveCount(0);
    await expect(page.getByText(/^Total:$/)).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Save draft", exact: true })).toBeVisible();

    // Toggle "Prices include VAT" Radix Checkbox and verify it stays interactive
    const taxIncl = page.getByRole("checkbox", { name: "Prices include VAT" });
    await expect(taxIncl).toBeVisible();
    // New documents start VAT-inclusive (built-in form default).
    await expect(taxIncl).toHaveAttribute("aria-checked", "true");
    await taxIncl.click();
    await expect(taxIncl).toHaveAttribute("aria-checked", "false");
    await taxIncl.click();
    await expect(taxIncl).toHaveAttribute("aria-checked", "true");

    // 3. Combobox Tab inside line grid closes popover and advances focus to next column
    await showLineColumn(page, "Account");
    const lineAccountTrigger = page.getByLabel("Line 1 sales account", { exact: true });
    await lineAccountTrigger.click();
    await expect(page.locator("[cmdk-root]:visible")).toHaveCount(1);
    await page.keyboard.press("Tab");
    await expect(page.locator("[cmdk-root]:visible")).toHaveCount(0);
    await expect(page.getByLabel("Line 1 tax code", { exact: true })).toBeFocused();

    // 4. allowClear Combobox with active value skips its tabIndex=-1 Clear button on Tab
    const projectTrigger = page.getByLabel("Project", { exact: true });
    await selectComboboxByIndex(page, projectTrigger, 1);
    await expect(page.getByRole("button", { name: "No project", exact: true })).toBeVisible();
    await projectTrigger.click();
    await expect(page.locator("[cmdk-root]:visible")).toHaveCount(1);
    await page.keyboard.press("Tab");
    await expect(page.locator("[cmdk-root]:visible")).toHaveCount(0);
    await expect(page.locator("#reference")).toBeFocused();

    expect(errors).toEqual([]);
  });

  test("Quotes & Orders save drafts, issue from the page, and support FIFO receipt settlement", async ({ page }) => {
    const errors: string[] = [];
    page.on("pageerror", (err) => errors.push(err.message));

    const f = fixture();
    await login(page);

    // 1. Sales Quote: Save draft only on the form; Issue Quote on the page
    await page.goto(`/b/${f.businessId}/sales/quotes/new`);
    await expect(page.getByRole("button", { name: "Save draft", exact: true })).toBeVisible();
    await expect(page.getByRole("button", { name: "Save & Issue", exact: true })).toHaveCount(0);

    await selectComboboxByIndex(page, page.getByLabel("Customer", { exact: true }), 1);
    await page.getByLabel("Line 1 description", { exact: true }).fill("Quote Line Sprint 3");
    await page.getByLabel("Line 1 quantity", { exact: true }).fill("1");
    await page.getByLabel("Line 1 unit price", { exact: true }).fill("200.00");
    await expect(page.getByLabel("Line 1 sales account", { exact: true })).toHaveCount(0);
    await saveDraftThen(page, "Issue Quote");
    await expect(page).toHaveURL(new RegExp(`/b/${f.businessId}/sales/quotes/[a-f0-9-]{36}(?:\\?.*)?$`));
    await expect(page.getByText(/Issued/i).first()).toBeVisible();

    // 2. Sales Order: Save draft only
    await page.goto(`/b/${f.businessId}/sales/orders/new`);
    await expect(page.getByRole("button", { name: "Save draft", exact: true })).toBeVisible();
    await expect(page.getByRole("button", { name: "Save & Issue", exact: true })).toHaveCount(0);

    // 3. Create 2 posted invoices for Customer 1 and verify SettlementAllocationForm Auto-Allocate FIFO
    for (const [desc, rate, dueDate] of [
      ["FIFO Invoice Older Due", "100.00", "2026-01-10"],
      ["FIFO Invoice Later Due", "150.00", "2026-02-20"],
    ]) {
      await page.goto(`/b/${f.businessId}/sales/invoices/new`);
      await selectComboboxByIndex(page, page.getByLabel("Customer", { exact: true }), 1);
      await page.locator("#invoiceDate").fill("2026-01-01");
      await page.locator("#dueDate").fill(dueDate);
      await page.getByLabel("Line 1 description", { exact: true }).fill(desc);
      await page.getByLabel("Line 1 quantity", { exact: true }).fill("1");
      await page.getByLabel("Line 1 unit price", { exact: true }).fill(rate);
      await showLineColumn(page, "Account");
      await selectComboboxByIndex(page, page.getByLabel("Line 1 sales account", { exact: true }), 1);
      await saveDraftThen(page, "Post Invoice");
      await expect(page).toHaveURL(new RegExp(`/b/${f.businessId}/sales/invoices/[a-f0-9-]{36}(?:\\?.*)?$`));
    }

    await page.goto(`/b/${f.businessId}/sales/receipts/new`);
    await selectComboboxByIndex(page, page.getByLabel(/^Customer\*?$/), 1);
    await page.getByLabel(/^Amount received/).fill("140.00");
    // The amount fills the oldest invoice by itself, until a row is changed by hand.
    await expect(page.getByLabel(/^For this invoice: /).first()).toHaveValue(/^(100|140)\.00$/);
    await expect(page.getByRole("button", { name: "Pay oldest first" })).toHaveCount(0);

    await expect(page.getByText("Used on invoices")).toBeVisible();
    await expect(page.locator("text=140.00").first()).toBeVisible();

    // Verify purchase payment route uses unified Supplier settlement view cleanly
    await page.goto(`/b/${f.businessId}/purchases/payments/new`);
    await expect(page.getByRole("heading", { name: "Record payment" })).toBeVisible();
    await expect(page.getByLabel(/^Supplier\*?$/)).toHaveAttribute("role", "combobox");

    expect(errors).toEqual([]);
  });

  test("AppShell Active Business, persisted 64px Icon Rail & Collapsible Nav, Settings Hub & Customize, /admin tabs, and zero mobile overflow", async ({ page }) => {
    const errors: string[] = [];
    page.on("pageerror", (err) => errors.push(err.message));

    const f = fixture();
    await login(page);
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.goto(`/b/${f.businessId}/overview`);

    // 1. Desktop 64px collapsible rail + reload persistence
    const rail = page.locator("aside[data-sidebar-collapsed]").first();
    await expect(rail).toHaveAttribute("data-sidebar-collapsed", "false");
    await page.getByRole("button", { name: "Collapse sidebar", exact: true }).click();
    await expect(rail).toHaveAttribute("data-sidebar-collapsed", "true");
    await expect(async () => {
      const collapsedBox = await rail.boundingBox();
      expect(collapsedBox?.width).toBeLessThanOrEqual(70);
    }).toPass({ timeout: 5000 });

    await page.reload();
    await expect(rail).toHaveAttribute("data-sidebar-collapsed", "true");
    await page.getByRole("button", { name: "Expand sidebar", exact: true }).click();
    await expect(rail).toHaveAttribute("data-sidebar-collapsed", "false");

    // 2. Collapsible nav group persists across reload
    const bankingToggle = page.locator("aside nav button", { hasText: "Bank & cash" }).first();
    await expect(bankingToggle).toHaveAttribute("aria-expanded", "true");
    await bankingToggle.click();
    await expect(bankingToggle).toHaveAttribute("aria-expanded", "false");
    await page.reload();
    await expect(page.locator("aside nav button", { hasText: "Bank & cash" }).first()).toHaveAttribute(
      "aria-expanded",
      "false",
    );
    await page.locator("aside nav button", { hasText: "Bank & cash" }).first().click();

    // 3. Static active business label on top-left (no Switcher popover; switch lives in profile menu) & no Flow & Audit Guide
    await expect(rail.getByLabel(/Active business:/i)).toBeVisible();
    await expect(rail.getByRole("button", { name: "Switch business", exact: true })).toHaveCount(0);
    await expect(page.getByRole("button", { name: /Audit Guide/i })).toHaveCount(0);

    // 4. Left sidebar footer shows only Settings (Customize and System Health live inside Settings even for Super Admin)
    await expect(rail.getByRole("link", { name: "Settings", exact: true })).toBeVisible();
    await expect(rail.getByRole("link", { name: "Customize", exact: true })).toHaveCount(0);
    await expect(rail.getByRole("link", { name: "System Health", exact: true })).toHaveCount(0);

    // Clean single-column Settings layout (left settings rail removed) + Customize/System Health tiles in Hub
    await rail.getByRole("link", { name: "Settings", exact: true }).click();
    await expect(page).toHaveURL(new RegExp(`/b/${f.businessId}/settings$`));
    await expect(page.getByLabel("Settings navigation")).toHaveCount(0);
    // Neither stands on the page any more; the search finds both.
    await expect(page.locator("main").getByRole("link", { name: /Error log|My account/ })).toHaveCount(0);
    await page.getByPlaceholder("Search settings", { exact: true }).fill("error log");
    await expect(page.locator("main").getByRole("link", { name: "Error log", exact: true })).toBeVisible();
    await page.getByPlaceholder("Search settings", { exact: true }).fill("my account");
    await page.locator("main").getByRole("link", { name: "My account", exact: true }).click();
    await expect(page).toHaveURL(new RegExp(`/b/${f.businessId}/settings/profile`));
    await expect(page.getByLabel("Settings navigation")).toHaveCount(0);
    await page.locator("main").getByRole("link", { name: "Settings", exact: true }).click();
    await expect(page).toHaveURL(new RegExp(`/b/${f.businessId}/settings$`));

    // 4b. Customize navigation toggles via Settings Hub (hide EOSB Calculator, then hide HR group, then restore)
    await page.locator("main").getByRole("link", { name: "Menu", exact: true }).click();
    await expect(page).toHaveURL(new RegExp(`/b/${f.businessId}/settings/customize`));
    await page.getByLabel("End of service", { exact: true }).uncheck();
    await page.getByRole("button", { name: "Save changes", exact: true }).click();
    await expect(rail.getByRole("link", { name: "End of service", exact: true })).toHaveCount(0);
    await expect(rail.getByRole("link", { name: "Employees", exact: true })).toBeVisible();

    await page.getByLabel("HR & payroll", { exact: true }).click(); // part-checked ("mixed") group: one click hides it all
    await expect(page.getByLabel("HR & payroll", { exact: true })).toHaveAttribute("aria-checked", "false");
    await page.getByRole("button", { name: "Save changes", exact: true }).click();
    await expect(rail.getByRole("link", { name: "Employees", exact: true })).toHaveCount(0);

    await page.getByRole("button", { name: "Show all", exact: true }).click();
    await page.getByRole("button", { name: "Save changes", exact: true }).click();
    await expect(rail.getByRole("link", { name: "End of service", exact: true })).toBeVisible();

    // 5. Platform admin sidebar navigation
    await page.goto("/admin");
    const adminNav = page.getByRole("navigation", { name: "Platform admin" }).last();
    await expect(adminNav).toBeVisible();
    await adminNav.getByRole("link", { name: "Businesses", exact: true }).click();
    await expect(page).toHaveURL(/\/admin\/businesses$/);
    await expect(page.getByRole("heading", { name: "Businesses", exact: true })).toBeVisible();
    await expect(page.getByRole("columnheader", { name: "Owner", exact: true })).toBeVisible();
    await adminNav.getByRole("link", { name: "Audit log", exact: true }).click();
    await expect(page).toHaveURL(/\/admin\/audit/);
    await adminNav.getByRole("link", { name: "System health", exact: true }).click();
    await expect(page).toHaveURL(/\/admin\/engine-health/);
    await expect(adminNav).toBeVisible();

    // 6. Mobile viewport top-header Search (no floating bottom-right FAB) & zero horizontal overflow
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(`/b/${f.businessId}/sales/invoices`);
    const mobileSearch = page.getByRole("button", { name: "Search or jump to (Ctrl K)" }).first();
    await expect(mobileSearch).toBeVisible();
    await expect(page.locator('button.fixed.bottom-5.right-5')).toHaveCount(0);

    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth - window.innerWidth,
    );
    expect(overflow).toBeLessThanOrEqual(1);

    expect(errors).toEqual([]);
  });

  test("Regression checks: CommandPalette ranking, GL drill-downs, Settings tab cleanup, Appearance viewer save, virtualized Combobox, line checkbox keyboard, and Template Studio CSP", async ({ page }) => {
    const errors: string[] = [];
    page.on("pageerror", (err) => errors.push(err.message));

    await page.addInitScript(() => {
      const win = window as typeof window & {
        __cspViolations?: Array<{ directive: string; blockedURI: string }>;
      };
      win.__cspViolations = [];
      window.addEventListener("securitypolicyviolation", (event) => {
        win.__cspViolations?.push({
          directive: event.violatedDirective,
          blockedURI: event.blockedURI,
        });
      });
    });

    const f = fixture();
    await login(page);
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.goto(`/b/${f.businessId}/overview`);

    // 1. CommandPalette ranks exact/prefix navigation ("Reports", "Suppliers") above Create items and navigates on Enter
    await page.keyboard.press("Control+k");
    const cmdInput = page.locator("[cmdk-input]");
    await expect(cmdInput).toBeVisible();
    await cmdInput.fill("supplier");
    await expect(page.locator("[cmdk-item]").first()).toContainText("Suppliers");
    await cmdInput.fill("Reports");
    await expect(page.locator("[cmdk-item]").first()).toContainText("Reports");
    await cmdInput.press("Enter");
    await expect(page).toHaveURL(new RegExp(`/b/${f.businessId}/reports$`));
    await expect(page.getByRole("heading", { name: "Reports", exact: true })).toBeVisible();

    // 2. Trial Balance, P&L, and Balance Sheet account links point to /reports/general-ledger?accountId=... (no 404 chart-of-accounts links)
    for (const reportPath of ["trial-balance", "profit-loss", "balance-sheet"]) {
      await page.goto(`/b/${f.businessId}/reports/${reportPath}`);
      await expect(page.locator('a[href*="/accounting/chart-of-accounts/"]')).toHaveCount(0);
    }

    await page.goto(`/b/${f.businessId}/reports/trial-balance`);
    const glLink = page.locator(`a[href^="/b/${f.businessId}/reports/general-ledger?accountId="]`).first();
    await expect(glLink).toBeVisible();
    await glLink.click();
    await expect(page).toHaveURL(new RegExp(`/b/${f.businessId}/reports/general-ledger\\?accountId=`));
    await expect(page.getByRole("heading", { name: "General ledger", exact: true })).toBeVisible();

    // 3. Settings Hub removes legacy tab UI (renders unified grid without tabs) and preserves ?q= search filtering
    await page.goto(`/b/${f.businessId}/settings?tab=security&q=appearance`);
    await expect(page.getByRole("tab")).toHaveCount(0);
    await expect(page.getByPlaceholder("Search settings", { exact: true })).toHaveValue("appearance");
    await expect(page.locator("main").getByRole("link", { name: /My account › Appearance/ })).toBeVisible();

    // 4. Virtualized Combobox (>40 options) and DocumentLineTable checkbox onKeyDown on secondary business
    await page.goto(`/b/${f.secondaryBusinessId}/settings/custom-fields`);
    await page.getByRole("radio", { name: /Line fields/i }).click();
    await page.getByRole("button", { name: /New Custom Field/i }).first().click();
    await selectComboboxOption(page, page.locator("#custom-field-entity"), "sales_invoice_line");
    await selectComboboxOption(page, page.locator("#custom-field-type"), "checkbox");
    await page.locator("#custom-field-name").fill("Tax Exempt Line");
    await page.getByRole("button", { name: "Save", exact: true }).click();
    await expect(page.getByText("Tax Exempt Line")).toBeVisible();

    await page.goto(`/b/${f.secondaryBusinessId}/sales/invoices/new`);
    await showLineColumn(page, "Account");
    const virtualAccountTrigger = page.getByLabel("Line 1 sales account", { exact: true });
    await virtualAccountTrigger.click();
    const virtualOptionCount = await page.locator("[cmdk-item][data-option-value]").count();
    expect(virtualOptionCount).toBeGreaterThan(0);
    expect(virtualOptionCount).toBeLessThan(40);
    const comboboxSearch = page.locator('[cmdk-input]:visible');
    await comboboxSearch.fill("no-such-account-zzz");
    await expect(page.getByText("No accounts found.", { exact: true })).toBeVisible();
    await comboboxSearch.fill("VAcct 40");
    await page.locator('[cmdk-item][data-option-value]', { hasText: "VAcct 40" }).first().click();
    await expect(virtualAccountTrigger).toContainText("VAcct 40");

    const lineCheckbox = page.getByRole("checkbox", { name: "Line 1 Tax Exempt Line", exact: true });
    await lineCheckbox.focus();
    await expect(lineCheckbox).toBeFocused();
    await page.keyboard.press("Space");
    await expect(lineCheckbox).toHaveAttribute("aria-checked", "true");
    await page.keyboard.press("Enter");
    await expect(page).toHaveURL(new RegExp(`/b/${f.secondaryBusinessId}/sales/invoices/new$`));
    await expect(lineCheckbox).toHaveAttribute("aria-checked", "true");
    await page.keyboard.press("Tab");
    await expect(lineCheckbox).not.toBeFocused();

    // 5. Read-only settings:view user can save personal Appearance Settings without permission="save" lock or Zod JIT errors
    await login(page, "settingsviewer");
    await page.goto(`/b/${f.businessId}/settings/appearance`);
    const appearanceSaved = page.waitForResponse((response) => (response.request().postData() ?? "").includes("roboto") && response.ok());
    await page.getByRole("radio", { name: /^Roboto/ }).click();
    await appearanceSaved;
    await page.reload();
    await expect(page.getByRole("radio", { name: /^Roboto/ })).toBeChecked();

    // 6. Template Studio blob: PDF <object> preview loads under production CSP (object-src 'self' blob:)
    await login(page, "admin");
    await page.goto(`/b/${f.businessId}/settings/document-templates`);
    await page.getByRole("button", { name: "New template" }).click();
    await page.locator("#template-name").fill(`CSP template ${Date.now()}`);
    await page.getByRole("button", { name: "Create and edit" }).click();
    // Preview PDF opens a new tab and fills it with the real PDF (headless Chromium has no PDF viewer,
    // so the tab itself is not inspected: the PDF request and the new tab are).
    const [preview, pdf] = await Promise.all([
      page.waitForEvent("popup"),
      page.waitForResponse((response) => response.url().includes("/document-templates/preview-pdf"), { timeout: 20_000 }),
      page.getByRole("button", { name: "Preview PDF" }).click(),
    ]);
    expect(pdf.status()).toBe(200);
    expect(pdf.headers()["content-type"]).toContain("application/pdf");
    await preview.close();

    const cspViolations = await page.evaluate(
      () => (window as typeof window & { __cspViolations?: unknown[] }).__cspViolations ?? [],
    );
    expect(cspViolations).toEqual([]);
    expect(errors).toEqual([]);
  });

  test("Standardized module list pages expose uniform search toolbar, density/column controls, and pagination footer", async ({ page }) => {
    const errors: string[] = [];
    page.on("pageerror", (err) => errors.push(err.message));

    const f = fixture();
    await login(page);
    await page.setViewportSize({ width: 1280, height: 800 });

    const listPaths = [
      "customers",
      "sales/quotes",
      "sales/orders",
      "sales/invoices",
      "sales/receipts",
      "sales/credit-notes",
      "sales/delivery-notes",
      "suppliers",
      "purchases/quotes",
      "purchases/orders",
      "purchases/invoices",
      "purchases/payments",
      "purchases/debit-notes",
      "purchases/goods-receipts",
      "banking/accounts",
      "banking/pdcs",
      "payroll/employees",
      "payroll/payslips",
      "payroll/payments",
      "payroll/advances",
    ];

    let populatedTablesVerified = 0;
    for (const rel of listPaths) {
      await page.goto(`/b/${f.businessId}/${rel}`);
      await expect(page.locator("h1.page-title")).toBeVisible();
      const rowCount = await page.locator("tbody tr").count();
      const columns = page.getByRole("button", { name: "Columns", exact: true });
      const hasToolbar = (await columns.count()) > 0;

      if (rowCount > 0 || hasToolbar) {
        await expect(columns.first()).toBeVisible();
        if (rowCount > 0) {
          populatedTablesVerified += 1;
          // A list that fits on one page says its count only; with more rows the pages count.
          await expect(page.getByLabel("Table totals and summary").or(page.getByRole("navigation", { name: "Pagination" })).first()).toBeVisible();
        }
      } else {
        await expect(page.getByText(/No .+ yet/i)).toBeVisible();
      }
    }
    expect(populatedTablesVerified).toBeGreaterThanOrEqual(10);

    expect(errors).toEqual([]);
  });
});

test.describe("Phase 3 UX Unification", () => {
  test("Overview decluttered (no QuickActionsBar) and Settings Hub + QuickSwitcher keep single-column layout", async ({ page }) => {
    const errors: string[] = [];
    page.on("pageerror", (err) => errors.push(err.message));

    const f = fixture();
    await login(page);
    await page.setViewportSize({ width: 1280, height: 800 });

    // 1. Overview decluttered — Quick daily actions bar removed
    await page.goto(`/b/${f.businessId}/overview`);
    const quickBar = page.getByRole("navigation", { name: "Quick daily actions", exact: true });
    await expect(quickBar).toHaveCount(0);

    // 2. Settings hub: one plain card per page, no subtitles, no quick switcher; search reaches tabs
    await page.goto(`/b/${f.businessId}/settings`);
    await expect(page.getByLabel("Settings navigation")).toHaveCount(0);
    await expect(page.getByText("Legal name, tax number and registration")).toHaveCount(0);
    await page.getByPlaceholder("Search settings", { exact: true }).fill("logo");
    await page.locator("main").getByRole("link", { name: /Business details › Branding/ }).click();
    await expect(page).toHaveURL(new RegExp(`/b/${f.businessId}/settings/business-profile\\?tab=branding$`));
    await expect(page.getByLabel("Jump to setting", { exact: true })).toHaveCount(0);

    expect(errors).toEqual([]);
  });

  test("Customer picker has no quick-create, and a saved draft invoice posts from its page", async ({ page }) => {
    const errors: string[] = [];
    page.on("pageerror", (err) => errors.push(err.message));

    const f = fixture();
    await login(page);
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.goto(`/b/${f.businessId}/sales/invoices/new`);

    const customerTrigger = page.getByLabel("Customer", { exact: true });
    await customerTrigger.click();
    const popover = page.locator('[data-state="open"] [cmdk-root]:visible').last();
    await expect(popover).toBeVisible();
    await popover.locator("[cmdk-input]").fill("No such customer");
    await expect(page.getByRole("button", { name: /New Customer/i })).toHaveCount(0);
    await page.keyboard.press("Escape");
    await selectComboboxByIndex(page, customerTrigger, 1);

    await page.locator("#invoiceDate").fill("2026-02-01");
    await page.locator("#dueDate").fill("2026-02-15");
    await page.getByLabel("Line 1 description", { exact: true }).fill("Phase 3 Split Action Line");
    await page.getByLabel("Line 1 quantity", { exact: true }).fill("1");
    await page.getByLabel("Line 1 unit price", { exact: true }).fill("150.00");
    await showLineColumn(page, "Account");
    await selectComboboxByIndex(page, page.getByLabel("Line 1 sales account", { exact: true }), 1);
    await selectComboboxByIndex(page, page.getByLabel("Default tax", { exact: true }), 2);

    await expect(page.getByRole("button", { name: "More save options", exact: true })).toHaveCount(0);
    await saveDraftThen(page, "Post Invoice");
    await expect(page.locator("[data-sonner-toast]").first()).toBeVisible();
    await expect(page.getByText("POSTED").first()).toBeVisible();
    expect(errors).toEqual([]);
  });

  test("DataTable keyboard sort, URL filter persistence across Back navigation, and clickable row navigation", async ({ page }) => {
    const errors: string[] = [];
    page.on("pageerror", (err) => errors.push(err.message));

    const f = fixture();
    await login(page);
    await page.setViewportSize({ width: 1280, height: 800 });

    await page.goto(`/b/${f.businessId}/sales/quotes`);
    await expect(page.locator("h1.page-title")).toBeVisible();

    // Ensure at least one quote exists; grab its quote number from first row link
    const firstRow = page.locator("tbody tr").first();
    await expect(firstRow).toBeVisible();
    const firstQuoteNumber = (await firstRow.locator("a").first().innerText()).trim();
    expect(firstQuoteNumber.length).toBeGreaterThan(0);

    // 1. Keyboard sort on Date column header
    const dateTh = page.locator('thead th[scope="col"]', { hasText: "Date" }).first();
    await expect(dateTh).toHaveAttribute("aria-sort", "none");
    const sortBtn = dateTh.getByRole("button").first();
    await sortBtn.focus();
    await page.keyboard.press("Enter");
    await expect(dateTh).toHaveAttribute("aria-sort", /ascending|descending/);

    // 2. Filter via Search input -> URL updates -> click non-link row cell -> goBack keeps filter
    const searchInput = page.getByLabel("Search sales quotes", { exact: true });
    await searchInput.fill(firstQuoteNumber);
    await expect(async () => {
      expect(new URL(page.url()).searchParams.get("q")).toBe(firstQuoteNumber);
    }).toPass({ timeout: 5000 });

    const filteredRow = page.locator("tbody tr").first();
    await expect(filteredRow).toContainText(firstQuoteNumber);
    await filteredRow.locator("td:not(:has(a)):not(:has(button))").first().click();

    await expect(page).toHaveURL(new RegExp(`/b/${f.businessId}/sales/quotes/[a-f0-9-]{36}(?:\\?.*)?$`));
    await expect(page.locator("h1").first()).toBeVisible();

    await page.goBack();
    await expect(page).toHaveURL(new RegExp(`/b/${f.businessId}/sales/quotes`));
    await expect(async () => {
      expect(new URL(page.url()).searchParams.get("q")).toBe(firstQuoteNumber);
    }).toPass({ timeout: 5000 });
    await expect(page.getByLabel("Search sales quotes", { exact: true })).toHaveValue(firstQuoteNumber);

    expect(errors).toEqual([]);
  });
});
