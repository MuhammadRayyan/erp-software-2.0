import { test, expect, type Page } from "@playwright/test";
import { spawn, type ChildProcess } from "node:child_process";
import { mkdirSync, readFileSync } from "node:fs";
import path from "node:path";
import Database from "better-sqlite3";
import { selectComboboxOption } from "./helpers/combobox";
import { saveDraftThen, showLineColumn } from "./helpers/document-actions";
import { login } from "./helpers/session";
import config from "../../playwright.config";
import { browserServerTmpDir } from "./browser-data-dir";

// The approval process is put away unless the server runs with
// ERP_APPROVALS=on (src/modules/approvals/approvals-switch.ts). The server all
// specs share has it off; the last test starts one of its own with it on.

type Fixture = { businessId: string; databasePath: string; customerId: string; supplierId: string; taxCodeId: string; incomeAccountId: string; expenseAccountId: string };
const fixture = (): Fixture => JSON.parse(readFileSync(process.env.ERP_BROWSER_META!, "utf8"));

function withDatabase<T>(file: string, work: (db: Database.Database) => T): T {
  if (!path.resolve(file).startsWith(path.resolve(process.env.ERP_BROWSER_DATA_DIR!) + path.sep)) throw new Error("Non-fixture database rejected");
  const db = new Database(file, { timeout: 5000 });
  try {
    return work(db);
  } finally {
    db.close();
  }
}
const query = <T>(sql: string, ...args: string[]) => withDatabase(fixture().databasePath, (db) => db.prepare(sql).get(...args) as T);

test.describe("switched off", () => {
  // A rule for every document and a member marked "always needs approval", as an older business has them.
  const mark = (on: 0 | 1) => {
    withDatabase(fixture().databasePath, (db) => db.prepare("UPDATE approval_rules SET is_enabled = ?, threshold_minor = 0").run(on));
    withDatabase(path.join(process.env.ERP_DATA_DIR!, "system", "system.sqlite"), (db) => db.prepare("UPDATE business_memberships SET requires_approval = ? WHERE user_id = (SELECT id FROM user WHERE email = 'standard@demo.local')").run(on));
  };
  test.beforeAll(() => mark(1));
  test.afterAll(() => mark(0));

  const speaksOfNoApproval = async (page: Page) => {
    await expect(page.getByRole("heading", { level: 1 }).first()).toBeVisible();
    await expect(page.locator("body")).not.toContainText(/approv/i);
  };

  for (const role of ["admin", "standard"] as const) {
    test(`${role}: no menu entry, page, setting or filter speaks of approvals`, async ({ page }) => {
      const { businessId } = fixture();
      const at = (address: string) => page.goto(`/b/${businessId}${address}`);
      await login(page, role);

      await at("/approvals");
      await expect(page).toHaveURL(new RegExp(`/b/${businessId}/overview`));
      await speaksOfNoApproval(page);
      await expect(page.getByRole("button", { name: "Notifications" })).toHaveCount(0);
      await page.keyboard.press("Control+K");
      await page.getByRole("dialog").getByRole("combobox").or(page.getByRole("dialog").getByRole("textbox")).first().fill("approval");
      await expect(page.getByRole("dialog").getByRole("option")).toHaveCount(0);
      await page.keyboard.press("Escape");

      const pages = ["/sales/invoices", "/sales/receipts/new", ...(role === "admin"
        ? ["/purchases/invoices", "/purchases/orders", "/sales/receipts", "/purchases/payments", "/purchases/payments/new", "/banking/transactions", "/settings", "/settings/customize", "/settings/users"]
        : [])];
      for (const address of pages) {
        await at(address);
        await speaksOfNoApproval(page);
      }

      if (role === "standard") return;
      await at("/settings/approvals");
      await expect(page).toHaveURL(new RegExp(`/b/${businessId}/settings$`));
      await at("/settings/users");
      await page.getByRole("row", { name: /standard@demo\.local/ }).click();
      await expect(page).toHaveURL(/\/settings\/users\/[^/]+$/);
      await expect(page.getByLabel("Role")).toBeVisible();
      await expect(page.getByRole("tab")).toHaveCount(0);
      await expect(page.locator("body")).not.toContainText(/approval/i);
      await at("/sales/invoices");
      await page.getByRole("combobox", { name: "Filter invoices" }).click();
      await expect(page.getByRole("option", { name: "Draft", exact: true })).toBeVisible();
      await expect(page.getByRole("option", { name: /approv/i })).toHaveCount(0);
    });
  }

  test("a marked member posts an invoice and a receipt at once", async ({ page }) => {
    const f = fixture();
    await login(page, "standard");
    await page.goto(`/b/${f.businessId}/sales/invoices/new`);
    await page.waitForLoadState("networkidle");
    await page.getByLabel("Line 1 description", { exact: true }).fill("Posted without anyone else");
    await page.getByLabel("Line 1 quantity", { exact: true }).fill("1");
    await page.getByLabel("Line 1 unit price", { exact: true }).fill("120.00");
    await showLineColumn(page, "Account");
    await selectComboboxOption(page, page.getByLabel("Line 1 sales account", { exact: true }), f.incomeAccountId);
    await selectComboboxOption(page, page.getByLabel("Default tax", { exact: true }), f.taxCodeId);
    await selectComboboxOption(page, page.getByRole("combobox", { name: "Customer", exact: true }), f.customerId);
    await saveDraftThen(page, "Post invoice");
    await expect(page.getByText(/^(Unpaid|Overdue)$/).first()).toBeVisible();
    await page.getByRole("button", { name: "Record receipt", exact: true }).click();
    await page.getByRole("dialog").getByRole("button", { name: /^(Record|Post) receipt$/ }).click();
    await expect(page.getByText(/^Receipt posted/)).toBeVisible();
    const invoiceId = new URL(page.url()).pathname.split("/").pop()!;
    expect(query<{ s: string }>("SELECT r.document_status AS s FROM receipts r INNER JOIN receipt_allocations a ON a.receipt_id = r.id WHERE a.sales_invoice_id = ?", invoiceId).s).toBe("posted");
  });
});

test.describe("switched on", () => {
  const port = Number(process.env.ERP_BROWSER_PORT ?? 3310) + 100;
  const baseURL = `http://localhost:${port}`;
  const shared = { data: process.env.ERP_BROWSER_DATA_DIR!, meta: process.env.ERP_BROWSER_META! };
  let server: ChildProcess | undefined;
  test.use({ baseURL });

  test.beforeAll(async () => {
    test.setTimeout(180_000);
    const root = path.join(shared.data, "approvals-on");
    mkdirSync(root, { recursive: true });
    process.env.ERP_BROWSER_DATA_DIR = root;
    process.env.ERP_BROWSER_META = path.join(root, "fixture.json");
    // The shared server's own command and settings, on other data and another port.
    const { command, env } = config.webServer as { command: string; env: Record<string, string> };
    server = spawn("sh", ["-c", command.replace(/-p \d+$/, `-p ${port}`)], {
      env: {
        ...process.env, ...env, ERP_APPROVALS: "on",
        ERP_DATA_DIR: root, TMPDIR: browserServerTmpDir(root), ERP_BROWSER_META: process.env.ERP_BROWSER_META,
        APP_DOMAIN: `localhost:${port}`, BETTER_AUTH_URL: baseURL, BETTER_AUTH_TRUSTED_ORIGINS: baseURL,
      },
      stdio: "ignore", detached: true,
    });
    await expect.poll(() => fetch(`${baseURL}/api/health`).then((response) => response.ok, () => false), { timeout: 170_000, intervals: [500] }).toBe(true);
  });
  test.afterAll(() => {
    // The whole group: the shell, npm and the server.
    if (server?.pid) process.kill(-server.pid, "SIGTERM");
    process.env.ERP_BROWSER_DATA_DIR = shared.data;
    process.env.ERP_BROWSER_META = shared.meta;
  });

  test("selectable per-user approval policy, Maker submission, Approver notification & approval, Maker notification back", async ({ page }) => {
    const f = fixture();

    // 1. Standard user initially has "Can proceed without approval": the form saves a draft
    await login(page, "standard");
    await page.goto(`/b/${f.businessId}/sales/invoices/new`);
    await expect(page.getByRole("button", { name: "Save draft", exact: true })).toBeVisible();

    // 2. Admin configures Approval Rule & toggles standard user to "Requires approval before posting"
    await login(page, "admin");
    await page.goto(`/b/${f.businessId}/settings/approvals`);
    await expect(page.getByRole("heading", { name: "Users", exact: true })).toBeVisible();
    await expect(page.getByRole("tab", { name: "Approval rules" })).toHaveAttribute("data-state", "active");
    // Nothing changed yet, so the save bar stays disabled.
    await expect(page.getByRole("button", { name: "Save changes", exact: true })).toBeDisabled();

    await page.goto(`/b/${f.businessId}/settings/users`);
    await page.getByRole("row", { name: /standard@demo\.local/ }).click();
    await expect(page).toHaveURL(new RegExp(`/b/${f.businessId}/settings/users/`));
    await page.getByRole("tab", { name: "Approvals", exact: true }).click();
    const approvalSelect = page.getByLabel("Their documents");
    await expect(approvalSelect).toHaveAttribute("data-value", "rules");
    await selectComboboxOption(page, approvalSelect, "always");
    await page.getByRole("tab", { name: "Permissions", exact: true }).click();
    await page.getByText("Detailed rights", { exact: true }).click();
    await page.getByRole("checkbox", { name: "Purchases: Full access", exact: true }).check();
    await page.getByRole("button", { name: "Save changes", exact: true }).click();
    await expect(page.getByText(/Saved .* access/i)).toBeVisible();

    await page.reload();
    await page.getByRole("tab", { name: "Approvals", exact: true }).click();
    await expect(page.getByLabel("Their documents")).toHaveAttribute("data-value", "always");

    // 3. Maker logs in -> saves a draft, then "Submit for Approval" on the invoice page
    await login(page, "standard");
    await page.goto(`/b/${f.businessId}/sales/invoices/new`);
    await page.waitForLoadState("networkidle");
    await expect(page.getByRole("button", { name: "Save draft", exact: true })).toBeVisible();

    await page.getByLabel("Line 1 description", { exact: true }).fill("Maker Approval E2E Service");
    await page.getByLabel("Line 1 quantity", { exact: true }).fill("1");
    await page.getByLabel("Line 1 unit price", { exact: true }).fill("750.00");
    await showLineColumn(page, "Account");
    await selectComboboxOption(page, page.getByLabel("Line 1 sales account", { exact: true }), f.incomeAccountId);
    await selectComboboxOption(page, page.getByLabel("Default tax", { exact: true }), f.taxCodeId);
    await selectComboboxOption(page, page.getByRole("combobox", { name: "Customer", exact: true }), f.customerId);
    await expect(page.getByLabel("Customer", { exact: true })).toHaveAttribute("data-value", f.customerId);
    await saveDraftThen(page, "Submit for Approval");

    await expect(page).toHaveURL(/\/sales\/invoices\/[a-f0-9-]{36}(?:\?.*)?$/);
    const invoiceId = new URL(page.url()).pathname.split("/").pop()!;
    await expect(page.getByText("Pending Approval").first()).toBeVisible();

    const pendingRow = query<{ document_status: string; invoice_number: string }>(
      "SELECT document_status, invoice_number FROM sales_invoices WHERE id = ?",
      invoiceId,
    );
    expect(pendingRow.document_status).toBe("pending_approval");
    const preApproveJournals = query<{ n: number }>(
      "SELECT COUNT(*) n FROM journal_entries WHERE source_id = ? AND status = 'posted'",
      invoiceId,
    );
    expect(preApproveJournals.n).toBe(0);

    // 4. Approver (Admin) sees NotificationBell badge -> opens notification -> approves on /approvals
    await login(page, "admin");
    await page.goto(`/b/${f.businessId}/overview`);
    const adminBell = page.getByRole("button", { name: "Notifications", exact: true });
    await expect(adminBell).toBeVisible();
    await expect(adminBell.locator("span")).toBeVisible();
    await adminBell.click();
    // Not posted, it has no number of its own yet; the amount tells which one it is.
    const notifItem = page.getByRole("button", { name: /Approval required: sales invoice.*submitted a sales invoice \(AED\s750\.00\) for approval/ });
    await expect(notifItem).toBeVisible();
    await notifItem.click();

    await expect(page).toHaveURL(new RegExp(`/b/${f.businessId}/approvals`));
    const approvalRow = page.locator("table.data-table tbody tr", { has: page.locator(`a[href*="${invoiceId}"]`) });
    await expect(approvalRow).toBeVisible();
    await approvalRow.getByRole("button", { name: "Approve", exact: true }).click();
    await expect(page.getByText(/Submitter notified/i)).toBeVisible();

    await expect
      .poll(() => query<{ document_status: string }>("SELECT document_status FROM sales_invoices WHERE id = ?", invoiceId).document_status)
      .toBe("posted");
    const postApproveJournals = query<{ n: number }>(
      "SELECT COUNT(*) n FROM journal_entries WHERE source_id = ? AND status = 'posted'",
      invoiceId,
    );
    expect(postApproveJournals.n).toBe(1);

    // 5. Maker logs back in -> sees NotificationBell badge for approval decision -> navigates to posted invoice
    await login(page, "standard");
    await page.goto(`/b/${f.businessId}/overview`);
    const makerBell = page.getByRole("button", { name: "Notifications", exact: true });
    await expect(makerBell.locator("span")).toBeVisible();
    await makerBell.click();
    // Approved, it is called by the number that posting gave it.
    const postedNumber = query<{ invoice_number: string }>("SELECT invoice_number FROM sales_invoices WHERE id = ?", invoiceId).invoice_number;
    expect(postedNumber).toMatch(/^INV-/);
    const decisionItem = page.getByRole("button", { name: new RegExp(`Approved: ${postedNumber} `) });
    await expect(decisionItem).toBeVisible();
    await decisionItem.click();

    await expect(page).toHaveURL(new RegExp(`/b/${f.businessId}/sales/invoices/${invoiceId}`));
    await expect(page.getByText(/^(Unpaid|Overdue)$/).first()).toBeVisible();

    // 6. Negative path: Maker submits another invoice -> Admin rejects to draft -> Maker notified & can resubmit from view page
    await page.goto(`/b/${f.businessId}/sales/invoices/new`);
    await page.waitForLoadState("networkidle");
    await page.getByLabel("Line 1 description", { exact: true }).fill("Reject-Resubmit E2E Service");
    await page.getByLabel("Line 1 quantity", { exact: true }).fill("1");
    await page.getByLabel("Line 1 unit price", { exact: true }).fill("250.00");
    await showLineColumn(page, "Account");
    await selectComboboxOption(page, page.getByLabel("Line 1 sales account", { exact: true }), f.incomeAccountId);
    await selectComboboxOption(page, page.getByLabel("Default tax", { exact: true }), f.taxCodeId);
    await selectComboboxOption(page, page.getByRole("combobox", { name: "Customer", exact: true }), f.customerId);
    await expect(page.getByLabel("Customer", { exact: true })).toHaveAttribute("data-value", f.customerId);
    await saveDraftThen(page, "Submit for Approval");
    await expect(page).toHaveURL(/\/sales\/invoices\/[a-f0-9-]{36}(?:\?.*)?$/);
    const rejInvoiceId = new URL(page.url()).pathname.split("/").pop()!;

    await login(page, "admin");
    await page.goto(`/b/${f.businessId}/approvals`);
    const rejApprovalRow = page.locator("table.data-table tbody tr", { has: page.locator(`a[href*="${rejInvoiceId}"]`) });
    await expect(rejApprovalRow).toBeVisible();
    await rejApprovalRow.getByRole("button", { name: "Reject", exact: true }).click();
    const rejectModal = page.getByRole("dialog");
    await rejectModal.getByRole("textbox", { name: "Reason", exact: true }).fill("Clarify delivery terms");
    await rejectModal.getByRole("button", { name: "Reject to draft", exact: true }).click();
    await expect(page.getByText(/Returned .* to draft/i)).toBeVisible();

    await login(page, "standard");
    await page.goto(`/b/${f.businessId}/overview`);
    const makerRejBell = page.getByRole("button", { name: "Notifications", exact: true });
    await expect(makerRejBell.locator("span")).toBeVisible();
    await makerRejBell.click();
    const rejNotifItem = page.getByRole("button", { name: /Rejected: sales invoice.*returned your sales invoice to draft: Clarify delivery terms/ });
    await expect(rejNotifItem).toBeVisible();
    await rejNotifItem.click();
    await expect(page).toHaveURL(new RegExp(`/b/${f.businessId}/sales/invoices/${rejInvoiceId}`));
    await expect(page.getByText(/Returned to Draft/i)).toBeVisible();
    await expect(page.getByText(/Clarify delivery terms/i)).toBeVisible();
    await page.getByRole("button", { name: "Submit for approval", exact: true }).click();
    await expect(page.getByText("Pending Approval").first()).toBeVisible();

    // 7. Batch post from list table when Maker requiresApproval=true shows "Submitted ... for approval" toast
    await page.goto(`/b/${f.businessId}/sales/invoices/new`);
    await page.waitForLoadState("networkidle");
    await page.getByLabel("Line 1 description", { exact: true }).fill("Batch Approval Draft Line");
    await page.getByLabel("Line 1 quantity", { exact: true }).fill("1");
    await page.getByLabel("Line 1 unit price", { exact: true }).fill("150.00");
    await showLineColumn(page, "Account");
    await selectComboboxOption(page, page.getByLabel("Line 1 sales account", { exact: true }), f.incomeAccountId);
    await selectComboboxOption(page, page.getByLabel("Default tax", { exact: true }), f.taxCodeId);
    await selectComboboxOption(page, page.getByRole("combobox", { name: "Customer", exact: true }), f.customerId);
    await page.getByRole("button", { name: "Save draft", exact: true }).click();
    await expect(page).toHaveURL(/\/sales\/invoices\/[a-f0-9-]{36}(?:\?.*)?$/);
    const batchDraftId = new URL(page.url()).pathname.split("/").pop()!;

    await page.goto(`/b/${f.businessId}/sales/invoices`);
    const draftRow = page.locator("table.data-table tbody tr", { has: page.locator(`a[href*="${batchDraftId}"]`) });
    await expect(draftRow).toBeVisible();
    await draftRow.getByRole("checkbox").check();
    const batchBtn = page.getByRole("button", { name: /Submit for Approval \(1\)/i });
    await expect(batchBtn).toBeVisible();
    await batchBtn.click();
    await expect(page.getByText(/Submitted 1 draft invoice for approval/i)).toBeVisible();
    await expect
      .poll(() => query<{ document_status: string }>("SELECT document_status FROM sales_invoices WHERE id = ?", batchDraftId).document_status)
      .toBe("pending_approval");

    // 8. Purchase invoice batch submit from list table when Maker requiresApproval=true shows "Submitted 1 draft purchase invoice for approval"
    await page.goto(`/b/${f.businessId}/purchases/invoices/new`);
    await page.waitForLoadState("networkidle");
    const batchBillNum = `SUP-BATCH-${Date.now()}`;
    await page.getByLabel(/^Supplier invoice no\./).fill(batchBillNum);
    await page.getByLabel("Line 1 description", { exact: true }).fill("Batch Approval Bill Line");
    await page.getByLabel("Line 1 quantity", { exact: true }).fill("1");
    await page.getByLabel("Line 1 unit price", { exact: true }).fill("180.00");
    await selectComboboxOption(page, page.getByLabel("Line 1 expense account", { exact: true }), f.expenseAccountId);
    await selectComboboxOption(page, page.getByLabel("Default tax", { exact: true }), f.taxCodeId);
    await selectComboboxOption(page, page.getByLabel("Supplier", { exact: true }), f.supplierId);
    await page.getByRole("button", { name: "Save draft", exact: true }).click();
    await expect(page).toHaveURL(/\/purchases\/invoices\/[a-f0-9-]{36}(?:\?.*)?$/);
    const batchBillId = new URL(page.url()).pathname.split("/").pop()!;

    await page.goto(`/b/${f.businessId}/purchases/invoices`);
    const billRow = page.locator("table.data-table tbody tr", { hasText: batchBillNum });
    await expect(billRow).toBeVisible();
    await billRow.getByRole("checkbox").check();
    const batchBillBtn = page.getByRole("button", { name: /Submit for Approval \(1\)/i });
    await expect(batchBillBtn).toBeVisible();
    await batchBillBtn.click();
    await expect(page.getByText(/Submitted 1 draft purchase invoice for approval/i)).toBeVisible();
    await expect
      .poll(() => query<{ document_status: string }>("SELECT document_status FROM purchase_invoices WHERE id = ?", batchBillId).document_status)
      .toBe("pending_approval");
  });
});
