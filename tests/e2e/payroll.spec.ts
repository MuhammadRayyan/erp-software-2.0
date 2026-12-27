import { expect, test } from "@playwright/test";
import { selectComboboxOption } from "./helpers/combobox";
import { openDemoBusiness } from "./helpers/session";

// One month of payroll the way an owner does it: a new employee with a new
// department, an advance repaid monthly, the pay run, one payment for
// everyone, and the WPS file for the bank.

const stamp = () => Date.now().toString().slice(-6);

async function payrollBusiness() {
  const { createBusiness } = await import("../../src/core/businesses/business-service");
  const { getSystemSqlite } = await import("../../src/core/db/system");
  const { saveBankAccount } = await import("../../src/modules/banking/bank-account-service");
  const { updateBusinessProfile } = await import("../../src/modules/business-profile/business-profile-service");
  const { saveEmployee } = await import("../../src/modules/payroll/services/employee-service");
  const admin = (getSystemSqlite().prepare("SELECT id FROM user WHERE email = ?").get("admin@demo.local") as { id: string }).id;
  const { id } = createBusiness({ name: `Payroll ${stamp()}`, country: "United Arab Emirates", currency: "AED", financialYearStartMonth: 1 }, admin);
  updateBusinessProfile(id, admin, { legalName: "Payroll Browser LLC", tradingName: "Payroll Browser", molEstablishmentId: "0000123456789", wpsBankRoutingCode: "303100001", country: "United Arab Emirates", countryCode: "AE" } as never);
  saveBankAccount(id, admin, { name: "Payroll bank", currencyCode: "AED", isActive: true } as never);
  saveEmployee(id, admin, { name: "Cash Worker", payMethod: "cash", joiningDate: "2025-01-01", payItems: [{ itemId: "item-basic-salary", amountMinor: 150_000 }] } as never);
  return id;
}

test("a month of payroll: employee, advance, pay run, payment and WPS file", async ({ page }) => {
  await openDemoBusiness(page);
  const base = `/b/${await payrollBusiness()}/payroll`;

  // The employee: automatic ID, a department typed as new, pay and WPS details.
  await page.goto(`${base}/employees/new`);
  await page.locator("#name").fill("Tariq Mahmood");
  await page.locator("#departmentId").click();
  await page.locator("[cmdk-input]:visible").fill("Night shift");
  await page.getByText(/New department/).click();
  await expect(page.locator("#departmentId")).toContainText("Night shift");
  await page.locator("#joiningDate").fill("2025-03-01");
  await page.getByLabel("Amount, Basic salary").fill("5000");
  await page.locator("#iban").fill("AE070331234567890123456");
  await page.locator("#bankRoutingCode").fill("303100001");
  await page.locator("#molPersonId").fill("12345678901234");
  await page.getByRole("button", { name: "Save employee", exact: true }).click();
  await expect(page).toHaveURL(/\/payroll\/employees\/[a-f0-9-]{36}/);
  const employeeUrl = page.url().split("?")[0];
  await expect(page.getByText(/EMP-\d+/).first()).toBeVisible();

  // 500 now, 100 back each month from October.
  await page.goto(`${base}/advances/new`);
  await selectComboboxOption(page, page.locator("#employeeId"), "Tariq Mahmood");
  await page.locator("#date").fill("2026-10-05");
  await page.locator("#amount").fill("500");
  await selectComboboxOption(page, page.locator("#bankAccountId"), "Payroll bank");
  await page.getByRole("radio", { name: "Every month" }).click();
  await page.locator("#monthly").fill("100");
  await page.locator("#deductFrom").click();
  await page.getByRole("button", { name: "October 2026", exact: true }).click();
  await expect(page.getByText("5 months, until February 2027.")).toBeVisible();
  await page.getByRole("button", { name: "Record advance", exact: true }).click();
  await expect(page).toHaveURL(/\/payroll\/advances\/[a-f0-9-]{36}/);
  const advance = await page.request.get((await page.getByRole("link", { name: /PDF/ }).first().getAttribute("href"))!);
  expect(advance.headers()["content-type"]).toContain("application/pdf");

  // The pay run takes the 100 by itself; two days of unpaid leave are typed in.
  await page.goto(`${base}/run?month=2026-10`);
  const row = page.locator('[data-pay-run-row="Tariq Mahmood"]');
  await expect(row.getByLabel(/^Advance /)).toHaveValue("100.00");
  await expect(row).toContainText("4,900.00");
  await row.getByLabel(/days, Tariq Mahmood$/).fill("3");
  await expect(row).toContainText("4,400.00");
  await page.getByRole("button", { name: "Post payslips (2)", exact: true }).click();
  await expect(page.getByText("2 payslips posted", { exact: true })).toBeVisible();

  // Everyone is ticked and full amounts are filled in; pay only the WPS employee here.
  await page.goto(`${base}/payments/new?month=2026-10`);
  await selectComboboxOption(page, page.locator("#bankAccountId"), "Payroll bank");
  await page.locator("#date").fill("2026-10-31");
  await page.getByLabel("Pay Cash Worker, October 2026").click();
  await page.getByRole("button", { name: /^Record payment/ }).click();
  await expect(page).toHaveURL(/\/payroll\/payments\/[a-f0-9-]{36}/);
  await expect(page.locator("main")).toContainText("4,400.00");

  await page.getByRole("button", { name: "WPS file", exact: true }).click();
  const dialog = page.getByRole("dialog");
  const download = dialog.getByRole("link", { name: "Download", exact: true });
  await expect(download).toBeVisible();
  const file = await page.request.get((await download.getAttribute("href"))!);
  expect(file.headers()["content-disposition"]).toMatch(/0000123456789\d{12}\.SIF/);
  const records = (await file.text()).trim().split(/\r?\n/);
  expect(records.map((record) => record.slice(0, 3))).toEqual(["EDR", "SCR"]);
  expect(records[0]).toContain("12345678901234,303100001,AE070331234567890123456,2026-10-01,2026-10-31");

  // What is left of the advance shows on the employee; the cash worker is still to be paid.
  await page.goto(employeeUrl);
  await expect(page.locator("main")).toContainText("400.00");
  await page.goto(`${base}/run?month=2026-10`);
  await expect(page.locator('[data-pay-run-row="Tariq Mahmood"]')).toContainText("Paid");
  await expect(page.locator('[data-pay-run-row="Cash Worker"]')).toContainText("Unpaid");
});

test("a payslip needs an employee and keeps what was typed", async ({ page }) => {
  await openDemoBusiness(page);
  await page.goto(`/b/${await payrollBusiness()}/payroll/payslips/new`);
  await page.getByRole("checkbox", { name: "Notes", exact: true }).check();
  await page.getByRole("textbox", { name: "Notes", exact: true }).fill("Keep this");
  await page.getByRole("button", { name: "Save draft", exact: true }).click();
  await expect(page.getByRole("alert").filter({ hasText: "Choose an employee" })).toBeInViewport();
  await expect(page.getByRole("textbox", { name: "Notes", exact: true })).toHaveValue("Keep this");
});
