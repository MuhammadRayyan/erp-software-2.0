import { test, expect } from "@playwright/test";
import { readFileSync } from "node:fs";
import path from "node:path";
import Database from "better-sqlite3";
import { generateUaeTrnWithChecksum } from "../../src/modules/tax/trn-validation";
import { login } from "./helpers/session";
import { selectComboboxOption, selectComboboxByIndex } from "./helpers/combobox";
import { saveDraftThen, showLineColumn } from "./helpers/document-actions";

type Fixture = {
  businessId: string;
  foreignBusinessId: string;
  databasePath: string;
  customerId: string;
  supplierId: string;
  bankAccountId: string;
  taxCodeId: string;
  incomeAccountId: string;
  expenseAccountId: string;
};

function fixture(): Fixture {
  return JSON.parse(readFileSync(process.env.ERP_BROWSER_META!, "utf8"));
}

function query<T>(sql: string, ...args: string[]): T {
  const dbPath = fixture().databasePath;
  if (!path.resolve(dbPath).startsWith(path.resolve(process.env.ERP_BROWSER_DATA_DIR!) + path.sep)) {
    throw new Error("Non-fixture database rejected");
  }
  const db = new Database(dbPath, { readonly: true });
  try {
    return db.prepare(sql).get(...args) as T;
  } finally {
    db.close();
  }
}

test("Pillar 1: comparative P&L drill-down modal, saved custom report view, and AR/AP drill-down links", async ({ page }) => {
  const f = fixture();
  await login(page, "admin");

  // 1. Comparative P&L + drill-down modal
  await page.goto(`/b/${f.businessId}/reports/profit-loss`);
  await expect(page.getByRole("heading", { name: "Profit & loss", exact: true })).toBeVisible();

  await selectComboboxOption(page, page.getByRole("combobox", { name: "Compare" }), "prior_period");
  await page.getByRole("button", { name: "Apply", exact: true }).click();
  await expect(page).toHaveURL(/compareMode=prior_period/);
  await expect(page.getByRole("columnheader", { name: "Change", exact: true })).toBeVisible();
  await expect(page.getByRole("columnheader", { name: "Change %" })).toBeVisible();
  // The dates it compares stand in the fields.
  await expect(page.getByLabel("From", { exact: true })).toHaveValue(/^01 \w+ \d{4}$/);

  // Custom date inputs toggle immediately client-side before submitting & submit cleanly
  await selectComboboxOption(page, page.getByRole("combobox", { name: "Compare" }), "custom");
  await expect(page.getByLabel("Compare from", { exact: true })).toBeVisible();
  await expect(page.getByLabel("Compare to", { exact: true })).toBeVisible();
  await page.getByLabel("Compare from", { exact: true }).fill("2025-01-01");
  await page.getByLabel("Compare to", { exact: true }).fill("2025-12-31");
  await page.getByRole("button", { name: "Apply", exact: true }).click();
  await expect(page).toHaveURL(/compareMode=custom/);
  await expect(page).toHaveURL(/compareDateFrom=2025-01-01/);
  await expect(page.getByRole("columnheader", { name: "1 Jan to 31 Dec 2025" })).toBeVisible();
  await expect(page.getByRole("columnheader", { name: "Change", exact: true })).toBeVisible();
  await selectComboboxOption(page, page.getByRole("combobox", { name: "Compare" }), "prior_period");
  await expect(page.getByLabel("Compare from", { exact: true })).toHaveCount(0);

  // Balance Sheet custom date input toggles immediately client-side & submits cleanly
  await page.goto(`/b/${f.businessId}/reports/balance-sheet`);
  await expect(page.getByRole("heading", { name: "Balance sheet", exact: true })).toBeVisible();
  await selectComboboxOption(page, page.getByRole("combobox", { name: "Compare" }), "custom");
  await expect(page.getByLabel("Compare as of", { exact: true })).toBeVisible();
  await page.getByLabel("Compare as of", { exact: true }).fill("2025-12-31");
  await page.getByRole("button", { name: "Apply", exact: true }).click();
  await expect(page).toHaveURL(/compareMode=custom/);
  await expect(page).toHaveURL(/compareThroughDate=2025-12-31/);
  await expect(page.getByRole("columnheader", { name: "As of 31 Dec 2025" })).toBeVisible();
  await expect(page.getByRole("columnheader", { name: "Change", exact: true })).toBeVisible();
  await page.goto(`/b/${f.businessId}/reports/profit-loss?compareMode=prior_period`);

  // Click first non-zero balance to open drill-down modal
  const drillBtn = page.locator("table td.money button").first();
  await expect(drillBtn).toBeVisible();
  await drillBtn.click();
  await expect(page.getByRole("dialog")).toBeVisible();
  await expect(page.getByRole("columnheader", { name: "Document", exact: true })).toBeVisible();
  await expect(page.getByRole("columnheader", { name: "Amount", exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Close", exact: true }).first().click();
  await expect(page.getByRole("dialog")).toHaveCount(0);

  // 2. Save custom report view & reopen it from clean P&L URL
  await page.getByRole("button", { name: "Save view", exact: true }).click();
  await page.getByLabel(/^View name/).fill("E2E Comparative View");
  await page.getByLabel(/Description/i).fill("Automated E2E verification view");
  await page.getByRole("dialog").getByRole("button", { name: "Save view", exact: true }).click();
  await expect(page).toHaveURL(/viewId=/);

  await page.goto(`/b/${f.businessId}/reports/profit-loss`);
  const savedSelect = page.getByLabel("Load saved report view");
  await expect(savedSelect).toBeVisible();
  await selectComboboxOption(page, savedSelect, "E2E Comparative View");
  await expect(page).toHaveURL(/compareMode=prior_period/);
  await expect(page.getByRole("columnheader", { name: "Change", exact: true })).toBeVisible();

  // 3. Create an unpaid Purchase Invoice so both AR & AP reports have live rows, then verify drill-down links
  await page.goto(`/b/${f.businessId}/purchases/invoices/new`);
  await page.waitForLoadState("networkidle");
  await page.getByLabel(/^Supplier invoice no\./).fill(`SUP-E2E-${Date.now()}`);
  await page.getByLabel("Line 1 description", { exact: true }).fill("AP Drilldown Expense");
  await page.getByLabel("Line 1 quantity", { exact: true }).fill("1");
  await page.getByLabel("Line 1 unit price", { exact: true }).fill("200.00");
  await selectComboboxOption(page, page.getByLabel("Line 1 expense account", { exact: true }), f.expenseAccountId);
  await selectComboboxOption(page, page.getByLabel("Default tax", { exact: true }), f.taxCodeId);
  await selectComboboxOption(page, page.getByLabel("Supplier", { exact: true }), f.supplierId);
  await expect(page.getByLabel("Supplier", { exact: true })).toHaveAttribute("data-value", f.supplierId);
  await saveDraftThen(page, "Post purchase invoice");
  await expect(page).toHaveURL(/\/purchases\/invoices\/[a-f0-9-]{36}(?:\?.*)?$/);

  await page.goto(`/b/${f.businessId}/reports/accounts-payable`);
  await expect(page.getByRole("heading", { name: "Accounts payable", exact: true })).toBeVisible();
  const apDocLink = page.locator('table.data-table tbody a[href*="/purchases/invoices/"]').first();
  await expect(apDocLink).toBeVisible();
  await expect(page.locator('table.data-table tbody a[href*="/reports/supplier-statement?supplierId="]').first()).toBeVisible();
  await apDocLink.click();
  await expect(page).toHaveURL(/\/purchases\/invoices\/[a-f0-9-]{36}/);
});

test("Pillar 1: line-level custom fields in Document Grid & PDF filter", async ({ page }) => {
  const f = fixture();
  await login(page, "admin");

  await page.goto(`/b/${f.businessId}/settings/custom-fields`);
  await page.getByRole("radio", { name: /Line fields/i }).click();

  // Create showOnPdf = true line custom field on sales_invoice_line
  await page.getByRole("button", { name: "New custom field", exact: true }).first().click();
  await selectComboboxOption(page, page.getByLabel("Applies to"), "sales_invoice_line");
  await page.getByLabel(/^Name\*?$/).fill("Serial E2E");
  await page.getByRole("button", { name: "Create field", exact: true }).click();
  await expect(page.getByText("Serial E2E", { exact: true })).toBeVisible();

  // Create showOnPdf = false (internal only) line custom field on sales_invoice_line
  await page.getByRole("button", { name: "New custom field", exact: true }).first().click();
  await selectComboboxOption(page, page.getByLabel("Applies to"), "sales_invoice_line");
  await page.getByLabel(/^Name\*?$/).fill("Internal Cost E2E");
  await page.getByLabel(/Show on printed PDFs/i).uncheck();
  await page.getByRole("button", { name: "Create field", exact: true }).click();
  await expect(page.getByText("Internal Cost E2E", { exact: true })).toBeVisible();

  // Fill both columns in DocumentGrid on new sales invoice
  await page.goto(`/b/${f.businessId}/sales/invoices/new`);
  await page.waitForLoadState("networkidle");
  await page.getByLabel("Line 1 description", { exact: true }).fill("Line CF Equipment");
  await page.getByLabel("Line 1 quantity", { exact: true }).fill("1");
  await page.getByLabel("Line 1 unit price", { exact: true }).fill("300.00");
  await showLineColumn(page, "Account");
  await selectComboboxOption(page, page.getByLabel("Line 1 sales account", { exact: true }), f.incomeAccountId);
  await selectComboboxOption(page, page.getByLabel("Default tax", { exact: true }), f.taxCodeId);
  await page.getByLabel("Line 1 Serial E2E", { exact: true }).fill("SN-E2E-777");
  await page.getByLabel("Line 1 Internal Cost E2E", { exact: true }).fill("SECRET-MARGIN-99");
  await selectComboboxOption(page, page.getByRole("combobox", { name: "Customer", exact: true }), f.customerId);
  await expect(page.getByLabel("Customer", { exact: true })).toHaveAttribute("data-value", f.customerId);
  await saveDraftThen(page, "Post Invoice");

  await expect(page).toHaveURL(/\/sales\/invoices\/[a-f0-9-]{36}(?:\?.*)?$/);
  const invoiceId = new URL(page.url()).pathname.split("/").pop()!;

  // Printed preview filters out showOnPdf=false while keeping showOnPdf=true
  // (the paper view is the PDF's own HTML in a frame)
  const paper = page.frameLocator("iframe[title='Document']").locator("body");
  await expect(paper.getByText("SN-E2E-777")).toBeVisible();
  await expect(paper.getByText("SECRET-MARGIN-99")).toHaveCount(0);

  // Both values are persisted in DB for internal line tracking
  const lineIdRow = query<{ id: string }>("SELECT id FROM sales_invoice_lines WHERE invoice_id = ? LIMIT 1", invoiceId);
  const storedCount = query<{ n: number }>("SELECT COUNT(*) n FROM custom_field_values WHERE entity_id = ? AND value IN ('SN-E2E-777', 'SECRET-MARGIN-99')", lineIdRow.id);
  expect(storedCount.n).toBe(2);

  // PDF generation endpoint succeeds
  const pdfRes = await page.request.get(`/api/businesses/${f.businessId}/documents/sales-invoice/${invoiceId}/pdf`);
  expect(pdfRes.status()).toBe(200);
  expect((await pdfRes.body()).subarray(0, 5).toString()).toBe("%PDF-");

  // AR report links directly to the newly posted invoice and customer statement
  await page.goto(`/b/${f.businessId}/reports/accounts-receivable`);
  const arDocLink = page.locator(`table.data-table tbody a[href$="/sales/invoices/${invoiceId}"]`).first();
  await expect(arDocLink).toBeVisible();
  await expect(page.locator(`table.data-table tbody a[href*="/reports/customer-statement?customerId=${f.customerId}"]`).first()).toBeVisible();
  await arDocLink.click();
  await expect(page).toHaveURL(new RegExp(`/sales/invoices/${invoiceId}`));
});

test("Pillar 2: PDC lifecycle + Overview widget, VAT TRN checksum + FAF export", async ({ page }) => {
  const f = fixture();
  await login(page, "admin");

  // 1. Cheque register page -> overview tracker -> deposit -> money arrived
  async function registerCheque(chequeNumber: string, amount: string) {
    await page.goto(`/b/${f.businessId}/banking/pdcs`);
    await expect(page.getByRole("heading", { name: "Cheques", exact: true })).toBeVisible();
    await page.getByRole("button", { name: "Register cheque", exact: true }).first().click();
    await page.getByRole("menuitem", { name: "Receive", exact: true }).click();
    await expect(page).toHaveURL(/\/banking\/pdcs\/new\?direction=receivable/);
    await selectComboboxByIndex(page, page.getByLabel(/^Paid into/), 1);
    await selectComboboxOption(page, page.getByRole("combobox", { name: "Customer", exact: true }), f.customerId);
    await page.getByLabel(/^Amount/).fill(amount);
    await page.getByLabel(/^Cheque number/).fill(chequeNumber);
    await page.getByRole("button", { name: "Register cheque", exact: true }).click();
    await expect(page).toHaveURL(/\/banking\/pdcs\/[0-9a-f-]{36}$/);
    await expect(page.getByText(chequeNumber, { exact: true })).toBeVisible();
  }

  await registerCheque("CHQ-E2E-101", "1500.00");
  await expect(page.getByText("Held", { exact: true }).first()).toBeVisible();
  // Money arrived and Bounced only appear once the cheque is deposited.
  await expect(page.getByRole("button", { name: "Money arrived", exact: true })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Bounced", exact: true })).toHaveCount(0);
  // A held cheque can be edited.
  await page.getByRole("button", { name: "Edit", exact: true }).click();
  await expect(page).toHaveURL(/\/edit$/);
  await page.getByLabel(/^Cheque number/).fill("CHQ-E2E-101");
  await page.getByRole("button", { name: "Save cheque", exact: true }).click();
  await expect(page).toHaveURL(/\/banking\/pdcs\/[0-9a-f-]{36}$/);

  // Overview widget reflects the maturing cheque
  const chequeUrl = page.url();
  await page.goto(`/b/${f.businessId}/overview`);
  await expect(page.getByRole("heading", { name: "Post-dated cheques", exact: true })).toBeVisible();
  await expect(page.getByText(/1,500\.00/).first()).toBeVisible();

  // Deposit -> Money arrived from the list's row menu
  await page.goto(`/b/${f.businessId}/banking/pdcs`);
  const pdcRow = page.locator("table.data-table tbody tr", { hasText: "CHQ-E2E-101" });
  await pdcRow.getByRole("button", { name: /Actions for/i }).click();
  await expect(page.getByRole("menuitem", { name: "Money arrived", exact: true })).toHaveCount(0);
  await page.getByRole("menuitem", { name: "Deposit", exact: true }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Deposit", exact: true }).click();
  await expect(pdcRow).toContainText("Deposited");
  await pdcRow.getByRole("button", { name: /Actions for/i }).click();
  await page.getByRole("menuitem", { name: "Money arrived", exact: true }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Money arrived", exact: true }).click();
  await expect(pdcRow).toContainText("Cleared");

  // A held cheque is off-ledger; clearing it records a real customer receipt, linked from the cheque.
  const pdcJournals = query<{ n: number }>(
    "SELECT COUNT(*) n FROM journal_entries je INNER JOIN post_dated_cheques p ON p.receipt_id = je.source_id WHERE je.source_type = 'receipt' AND je.status = 'posted' AND p.cheque_number = 'CHQ-E2E-101'",
  );
  expect(pdcJournals.n).toBe(1);
  await page.goto(chequeUrl);
  await expect(page.locator('main a[href*="/sales/receipts/"]')).toHaveCount(1);

  // Second cheque: deposit then bounce from the detail page
  await registerCheque("CHQ-BOUNCE-202", "500.00");
  await page.getByRole("button", { name: "Deposit", exact: true }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Deposit", exact: true }).click();
  await page.getByRole("button", { name: "Bounced", exact: true }).click();
  const bounceModal = page.getByRole("dialog");
  await bounceModal.getByLabel(/^Reason\*?$/).fill("Insufficient funds E2E");
  await bounceModal.getByRole("button", { name: "Bounced", exact: true }).click();
  await expect(page.getByText("Insufficient funds E2E")).toBeVisible();
  await expect(page.getByText("Bounced", { exact: true }).first()).toBeVisible();
  await page.getByRole("button", { name: "Deposit again", exact: true }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Deposit again", exact: true }).click();
  await expect(page.getByRole("button", { name: "Money arrived", exact: true })).toBeVisible();

  // 2. Tax TRN checksum verification badge & FAF export endpoint
  // Ends with 03 as every UAE TRN does; another ending says "Check this TRN".
  const verifiedTrn = generateUaeTrnWithChecksum("10023456789000");
  await page.goto(`/b/${f.businessId}/settings/tax`);
  await page.getByLabel("TRN (15 digits)").fill(verifiedTrn);
  await expect(page.getByText("Valid TRN", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Save changes", exact: true }).click();
  await expect(page.getByText("Changes saved").first()).toBeVisible();

  await page.goto(`/b/${f.businessId}/tax/vat`);
  await expect(page.getByText("Valid TRN", { exact: true }).first()).toBeVisible();
  const fafHref = await page.getByRole("link", { name: /Export FTA Audit File/i }).getAttribute("href");
  expect(fafHref).toBeTruthy();
  const fafRes = await page.request.get(fafHref!);
  expect(fafRes.status()).toBe(200);
  expect(fafRes.headers()["content-disposition"]).toContain(".csv");
  const fafCsv = await fafRes.text();
  expect(fafCsv).toContain("CompanyName");
  expect(fafCsv).toContain(verifiedTrn);
});
