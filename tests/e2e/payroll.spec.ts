import { expect, test, type Page } from "@playwright/test";
import { selectComboboxOption } from "./helpers/combobox";
import { openDemoBusiness } from "./helpers/session";

// One month of payroll the way an owner does it: a new employee with a new
// department, an advance repaid monthly, the month's payslips, paying them,
// and the WPS file for the bank.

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

/** In an open month picker, which starts at the year of its value or of today. */
async function pickMonth(page: Page, label: string) {
  const month = page.getByRole("button", { name: label, exact: true });
  for (let step = 0; step < 5 && !(await month.isVisible()); step += 1) await page.getByRole("button", { name: "Year before", exact: true }).click();
  await month.click();
}

test("a month of payroll: employee, advance, payslips, payment and WPS file", async ({ page }) => {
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
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page).toHaveURL(/\/payroll\/employees\/[a-f0-9-]{36}/);
  const employeeUrl = page.url().split("?")[0];
  await expect(page.getByText(/EMP-\d+/).first()).toBeVisible();

  // 500 now, 100 back each month from October.
  await page.goto(`${base}/advances/new`);
  await selectComboboxOption(page, page.locator("#employeeId"), "Tariq Mahmood");
  await page.locator("#date").fill("2026-10-05");
  await page.locator("#amount").fill("500");
  await selectComboboxOption(page, page.locator("#bankAccountId"), "Payroll bank");
  await page.locator("#monthly").fill("100");
  await page.getByRole("checkbox", { name: "Start in another month", exact: true }).check();
  await page.locator("#deductFrom").click();
  await pickMonth(page, "October 2026");
  await expect(page.getByText("5 months, October 2026 to February 2027.")).toBeVisible();
  await page.getByRole("button", { name: "Give advance", exact: true }).click();
  await expect(page).toHaveURL(/\/payroll\/advances\/[a-f0-9-]{36}/);
  const advance = await page.request.get((await page.getByRole("link", { name: /PDF/ }).first().getAttribute("href"))!);
  expect(advance.headers()["content-type"]).toContain("application/pdf");

  // The month has the 100 in it by itself. Three days of unpaid leave are typed in the panel.
  await page.goto(`${base}/payslips?month=2026-10`);
  const row = (name: string) => page.getByRole("row").filter({ hasText: name });
  await expect(row("Tariq Mahmood")).toContainText("4,900.00");
  await expect(row("Tariq Mahmood")).toContainText("Not made");
  await row("Tariq Mahmood").getByRole("button", { name: "Tariq Mahmood" }).click();
  const panel = page.getByRole("dialog");
  await expect(panel.getByLabel(/^Advance ADV-/)).toHaveValue("100.00");
  await panel.getByLabel(/^Unpaid leave .*\(days\)/i).fill("3");
  await expect(panel).toContainText("4,400.00");
  await panel.getByRole("button", { name: "Save", exact: true }).click();
  await expect(row("Tariq Mahmood")).toContainText("4,400.00");

  // Eight hours of overtime for both in one go: 5,000 / 240 x 1.25 x 8, and 62.50 of 1,500.
  await page.getByRole("button", { name: "Enter amounts", exact: true }).click();
  await page.getByLabel("Same hours for all").fill("8");
  await page.getByRole("button", { name: "Fill", exact: true }).click();
  await expect(page.getByLabel("Overtime, Tariq Mahmood", { exact: true })).toHaveValue("208.33");
  await expect(page.getByLabel("Overtime, Cash Worker", { exact: true })).toHaveValue("62.50");
  await page.getByRole("dialog").getByRole("button", { name: "Save", exact: true }).click();
  await expect(row("Tariq Mahmood")).toContainText("4,608.33");

  await page.getByRole("button", { name: "Post payslips (2)", exact: true }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Post", exact: true }).click();
  await expect(page.getByText("2 payslips posted", { exact: true })).toBeVisible();

  // WPS and cash are a payment each; the cash is paid another day.
  await page.getByRole("button", { name: "Pay (2)", exact: true }).click();
  await page.getByLabel("Date").fill("2026-10-31");
  await page.getByRole("checkbox", { name: "Pay by Cash" }).click();
  await page.getByRole("dialog").getByRole("button", { name: /^Pay\s*AED 4,608\.33$/ }).click();
  await expect(page).toHaveURL(/\/payroll\/payments\/[a-f0-9-]{36}/);
  await expect(page.locator("main")).toContainText("4,608.33");

  await page.getByRole("button", { name: "WPS file", exact: true }).click();
  const dialog = page.getByRole("dialog");
  const download = dialog.getByRole("link", { name: "Download", exact: true });
  await expect(download).toBeVisible();
  const file = await page.request.get((await download.getAttribute("href"))!);
  expect(file.headers()["content-disposition"]).toMatch(/0000123456789\d{12}\.SIF/);
  const records = (await file.text()).trim().split(/\r?\n/);
  // Overtime is variable pay: a record of its own.
  expect(records.map((record) => record.slice(0, 3))).toEqual(["EDR", "EVP", "SCR"]);
  expect(records[0]).toContain("12345678901234,303100001,AE070331234567890123456,2026-10-01,2026-10-31");

  // What is left of the advance shows on the employee; the cash worker is still to be paid.
  await page.goto(employeeUrl);
  await expect(page.getByRole("region", { name: "Balances" })).toContainText("400.00");
  await page.goto(`${base}/payslips?month=2026-10`);
  await expect(row("Tariq Mahmood")).toContainText("Paid");
  await expect(row("Cash Worker")).toContainText("Unpaid");
});

test("a raise from a month already posted pays the difference with the next payslip, and leave shows what is left", async ({ page }) => {
  await openDemoBusiness(page);
  const base = `/b/${await payrollBusiness()}/payroll`;
  await page.goto(`${base}/payslips?month=2026-10`);
  await page.getByRole("button", { name: "Post payslips (1)", exact: true }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Post", exact: true }).click();
  await expect(page.getByText("1 payslip posted", { exact: true })).toBeVisible();

  await page.goto(`${base}/employees`);
  await page.getByRole("link", { name: "Cash Worker" }).click();
  await page.getByRole("link", { name: "Salary", exact: true }).click();
  await page.getByRole("button", { name: "Change salary", exact: true }).click();
  const dialog = page.getByRole("dialog");
  await dialog.locator("#salary-from").click();
  await pickMonth(page, "October 2026");
  await dialog.getByLabel(/^Basic salary, new amount$/i).fill("1700");
  await expect(dialog.getByText("Pay the difference of AED 200.00 for October 2026 with the next payslip")).toBeVisible();
  await dialog.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page.getByRole("region", { name: "Salary history" })).toContainText("+AED 200.00");
  await expect(page.getByRole("region", { name: "Bonuses and deductions" })).toContainText("Not made");
  await page.goto(`${base}/payslips?month=2026-11`);
  await expect(page.getByRole("row").filter({ hasText: "Cash Worker" })).toContainText("1,900.00");
});

test("a balance of next year counts at once with the leave booked in it, and an unknown one is asked for", async ({ page }) => {
  await openDemoBusiness(page);
  const base = `/b/${await payrollBusiness()}/payroll`;
  const next = new Date().getFullYear() + 1;
  const { getSystemSqlite } = await import("../../src/core/db/system");
  const { saveEmployee } = await import("../../src/modules/payroll/services/employee-service");
  const admin = (getSystemSqlite().prepare("SELECT id FROM user WHERE email = ?").get("admin@demo.local") as { id: string }).id;
  const id = saveEmployee(base.split("/")[2], admin, { name: "Long Here", payMethod: "cash", joiningDate: "2020-01-17" } as never);
  await page.goto(`${base}/employees/${id}?tab=leave`);
  await expect(page.getByLabel("How many days of annual leave are left today?")).toBeVisible();

  // The leave first, with the days left before it.
  await page.getByRole("button", { name: "Add leave", exact: true }).click();
  const dialog = page.getByRole("dialog");
  await dialog.locator("#leave-from").fill(`${next}-02-01`);
  await dialog.locator("#leave-to").fill(`${next}-02-16`);
  await expect(dialog.locator("#leave-days")).toHaveValue("16");
  await dialog.getByLabel("Days left before this leave").fill("30");
  await dialog.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page.getByText("Leave saved", { exact: true })).toBeVisible();
  const panel = page.locator("dl").filter({ hasText: "Annual leave left" });
  await expect(panel).toContainText(`On 01 Feb ${next}30`);
  await expect(panel).toContainText("Booked16");
  await expect(panel).toContainText("Annual leave left14");

  // Maternity leave proposes the days the law gives.
  await page.getByRole("button", { name: "Add leave", exact: true }).click();
  await selectComboboxOption(page, dialog.locator("#leave-type"), "Maternity leave");
  await expect(dialog.locator("#leave-days")).toHaveValue("60");
  await expect(dialog.getByText("60 days: 45 at full pay, 15 at half pay.")).toBeVisible();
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
