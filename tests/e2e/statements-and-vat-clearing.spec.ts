import { test, expect, type Page } from "@playwright/test";
import Database from "better-sqlite3";
import { getBusinessPaths, SYSTEM_DB_PATH } from "../../src/core/db/paths";
import { withEmailConnected } from "./helpers/email";
import { demoBusinessId, openDemoBusiness } from "./helpers/session";

// Statements of account (one view, a period, the PDF, the email window and the
// default template they print with), and clearing a VAT period with a journal entry. SHOTS=<dir> saves a screenshot of each step.

async function shot(page: Page, name: string) {
  if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/${name}.png`, fullPage: true });
}

function inBusinessDb(run: (db: Database.Database) => unknown) {
  const system = new Database(SYSTEM_DB_PATH, { readonly: true });
  const { directory_key } = system.prepare("SELECT directory_key FROM businesses WHERE id = ?").get(demoBusinessId()) as { directory_key: string };
  system.close();
  const db = new Database(getBusinessPaths(directory_key).database);
  db.pragma("busy_timeout = 5000");
  run(db);
  db.close();
}

// The specs share one database: a finalized period would refuse what the next ones post.
test.afterAll(() => {
  inBusinessDb((db) => db.exec("UPDATE vat_periods SET status = 'reopened' WHERE status = 'finalized'; UPDATE business_tax_settings SET tax_lock_date = NULL;"));
});

/** The page of the first customer or supplier with something outstanding, on its Statement tab. */
async function openStatement(page: Page, side: "customer" | "supplier") {
  await page.goto(`/b/${demoBusinessId()}/reports/accounts-${side === "customer" ? "receivable" : "payable"}`);
  const href = (await page.locator(`table.data-table tbody a[href*="${side}-statement?${side}Id="]`).first().getAttribute("href"))!;
  const partyId = new URL(href, "http://x").searchParams.get(`${side}Id`)!;
  await page.goto(`/b/${demoBusinessId()}/${side}s/${partyId}?tab=statement`);
  return partyId;
}

test.beforeEach(async ({ page }) => {
  await openDemoBusiness(page);
});

test("a customer statement: one view, a period, PDF and email", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  const customerId = await openStatement(page, "customer");
  const table = page.getByRole("region", { name: "Statement" });
  await expect(table).toContainText("Period total");
  // Its look is the default statement template's: no second view, template or fields here, and no aging.
  await expect(page.getByRole("tab", { name: "Document", exact: true })).toHaveCount(0);
  await expect(page.getByRole("button", { name: /^Fields/ })).toHaveCount(0);
  await expect(page.locator("main")).not.toContainText("Aging");
  await shot(page, "statement");

  const period = page.getByRole("button", { name: /^Filter by date/ });
  await period.click();
  await page.getByRole("button", { name: "This year", exact: true }).click();
  // It keeps the tab, and ends today: the end date prints on the statement.
  await expect(page).toHaveURL(/tab=statement/);
  await expect(page).toHaveURL(/from=\d{4}-01-01&to=\d{4}-\d{2}-\d{2}/);
  const today = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Dubai" }).format(new Date());
  expect(new URL(page.url()).searchParams.get("to")).toBe(today);
  await expect(period).toHaveText("This year");
  await expect(table).toContainText("Period total");
  // The PDF is of the period on screen, so its link changes with the table.
  const pdfLink = page.getByRole("link", { name: "PDF", exact: true });
  await expect(pdfLink).toHaveAttribute("href", new RegExp(`/documents/customer-statement/${customerId}/pdf\\?from=`));
  const pdfHref = (await pdfLink.getAttribute("href"))!;
  const pdf = await page.request.get(pdfHref);
  expect(pdf.status()).toBe(200);
  expect(pdf.headers()["content-type"]).toBe("application/pdf");

  // Without a mail account the window says so and offers the PDF.
  await page.getByRole("button", { name: "Email", exact: true }).click();
  await expect(page.getByRole("dialog")).toContainText("Email isn't connected yet.");
  await expect(page.getByRole("dialog").getByRole("link", { name: "Download PDF" })).toHaveAttribute("href", pdfHref);
  await page.keyboard.press("Escape");
  await withEmailConnected(async () => {
    await page.reload();
    await page.getByRole("button", { name: "Email", exact: true }).click();
    await expect(page.getByRole("dialog").getByLabel("Subject")).toHaveValue(/^Account Statement from/);
  });
  await shot(page, "statement-email");
  expect(errors).toEqual([]);
});

test("a supplier statement, and the statement reports show the same statement", async ({ page }) => {
  const supplierId = await openStatement(page, "supplier");
  await expect(page.getByRole("region", { name: "Statement" })).toContainText("You owe");
  await page.goto(`/b/${demoBusinessId()}/reports/supplier-statement?supplierId=${supplierId}`);
  await expect(page.getByRole("region", { name: "Statement" })).toContainText("Period total");
  await expect(page.getByRole("link", { name: "PDF", exact: true })).toBeVisible();
  await shot(page, "statement-report");
});

test("statements have a template of their own: previewed and worded as a statement, chosen under Defaults", async ({ page }) => {
  await page.goto(`/b/${demoBusinessId()}/settings/document-templates`);
  await page.getByRole("button", { name: "New template" }).click();
  await page.getByLabel("Name").fill("Statement look");
  await page.getByRole("button", { name: "Create and edit" }).click();
  await page.waitForURL(/\/settings\/document-templates\/[0-9a-f-]{36}/);
  await page.getByRole("combobox", { name: /Preview as/i }).click();
  await page.getByRole("option", { name: "Customer statement" }).click();
  await expect(page.getByText("STATEMENT OF ACCOUNT").first()).toBeVisible();
  await expect(page.getByText("Closing balance").first()).toBeVisible();
  // Nothing of a document it cannot have: no empty subject, sections, notes or terms.
  await expect(page.getByTestId("template-page")).not.toContainText("on this document");
  await shot(page, "statement-template");
  await page.goto(`/b/${demoBusinessId()}/settings/document-templates`);
  await page.getByRole("tab", { name: "Defaults" }).click();
  await expect(page.getByText("Customer statement", { exact: true }).first()).toBeVisible();
  await shot(page, "statement-template-defaults");
});

test("Clear VAT on a finalized period opens a journal entry with the VAT accounts filled in", async ({ page }) => {
  const businessId = demoBusinessId();
  // The demo data leaves items to review, which hold a period back; that is not what this checks.
  inBusinessDb((db) => db.prepare("UPDATE vat_data_review SET status = 'resolved', resolved_at = ? WHERE status = 'open'").run(new Date().toISOString()));
  await page.goto(`/b/${businessId}/tax/vat`);
  const opened = page.locator("tbody tr").filter({ has: page.getByRole("link") }).first();
  if (!(await opened.isVisible())) {
    const year = new Date().getFullYear();
    await page.locator("#vat-period-reference").fill("Whole year");
    await page.locator("#vat-period-start").fill(`${year}-01-01`);
    await page.locator("#vat-period-end").fill(`${year}-12-31`);
    await page.getByRole("button", { name: "Create period" }).click();
  } else {
    await opened.getByRole("link").first().click();
  }
  await page.waitForURL(/\/tax\/vat\/periods\/[0-9a-f-]{36}/);
  const period = page.url();
  await expect(page.getByRole("link", { name: "Clear VAT" })).toHaveCount(0);
  await page.getByRole("button", { name: "Finalize period" }).click();
  // The year is not over, so it asks first.
  await expect(page.getByRole("alertdialog")).toContainText("Until then nothing with VAT dated up to");
  await page.getByRole("alertdialog").getByRole("button", { name: "Finalize", exact: true }).click();
  await page.getByRole("link", { name: "Clear VAT" }).click();
  await page.waitForURL(/journal\/new\?vatPeriod=/);
  await expect(page.locator("#narration")).toHaveValue(/^VAT for /);
  const account = (line: number) => page.getByRole("combobox", { name: `Line ${line} account` });
  await expect(account(1)).toContainText(/VAT/);
  await expect(account(3)).toContainText("Select account");
  await shot(page, "vat-clearing-entry");
  // Against an expense it is refused, with what to do instead; to an asset or liability it posts.
  const choose = async (name: RegExp) => {
    await account(3).click();
    await page.getByRole("option", { name }).first().click();
  };
  await choose(/^(Bank charges|Rent|Office|Salaries|Purchases)/i);
  await page.getByRole("button", { name: "Post", exact: true }).click();
  await expect(page.locator("main")).toContainText("can only be cleared to an asset or liability account");
  await shot(page, "vat-clearing-refused");
  await choose(/^Other current assets/i);
  await page.getByRole("button", { name: "Post", exact: true }).click();
  await page.waitForURL(/\/accounting\/journal\/[0-9a-f-]{36}/);
  await expect(page.locator("main")).toContainText("Posted");
  await shot(page, "vat-clearing-posted");
  // Once per period: the period names its entry instead of offering another.
  await page.goto(period);
  await expect(page.getByRole("link", { name: "Clear VAT" })).toHaveCount(0);
  await expect(page.getByRole("link", { name: /^Cleared in MJ-/ })).toBeVisible();
});
